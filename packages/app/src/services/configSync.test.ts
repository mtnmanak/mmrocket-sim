// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import * as design from '../model/design.js';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import type { MountMotor, SavedConfig } from '../model/design.js';
import type { OrkMotorRef } from './orkFile.js';
import { designFingerprint, type DesignSnapshot } from './dirtyState.js';
import { LEGACY_PAD_MASS_KEY } from './hardwareMass.js';
import {
  adoptsRefPadMass, assignMotorRecord, migrateLegacyPadMass, padMassSetKey, restoreUnmatchedRefs, stripPadMass,
  stripRefPadMass, syncActiveConfig, withActiveConfigSynced, withActiveConfigTreeSynced, withoutStoredRef,
  createLoadedConfig, duplicateActiveConfig, renameConfig, deleteConfig,
} from './configSync.js';
import { exportOrk, importOrk } from './orkFile.js';
import { orkMotorSet } from './orkExportMotors.js';
import { encodeShareFragment, decodeShareFragment } from './shareLink.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { motorMounts } from '../tree/treeModel.js';
import { planConfigSwitch, planImport, resolveImportMotors } from './importApply.js';
import { ownStatedNozzles, scaleConfigStageMass } from './configSync.js';
import { scaleRocket } from '../tree/scaleRocket.js';
import { IMPERIAL_UNITS, INITIAL_UNITS } from '../prefs/units.js';

it('formats scale diagnostics once per configuration and tree', () => {
  const mounts: ComponentNode[] = Array.from({ length: 32 }, (_, i) => ({
    type: 'innertube', id: `mount-${i}`, name: `Mount ${i}`, motorMount: true,
    outerRadius: 0.02, thickness: 0.001, length: 0.2,
  }));
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [
    { type: 'bodytube', outerRadius: 0.05, length: 0.4, children: mounts },
  ] }] };
  const wide = motor('Test');
  const config: SavedConfig = { ...cfg('B', Object.fromEntries(mounts.map(m => [m.id!, {
    ...wide, spec: { ...wide.spec, diameter: 0.035 },
  }]))), name: null };
  const label = vi.spyOn(design, 'savedConfigLabel');
  try {
    const fit = { notes: [] as string[], needsAttention: false };
    scaleConfigStageMass([config], null, tree, 0.8, fit);
    expect(fit.notes.filter(note => note.includes('no longer fits'))).toHaveLength(32);
    expect.soft(label).toHaveBeenCalledTimes(1);

    label.mockClear();
    const mass = { notes: [] as string[], needsAttention: false };
    const weighed = { ...config, stageMassOverrides: { s: { overrideCGX: 15, overrideMass: 0.5 } } };
    scaleConfigStageMass([weighed], null, tree, 100, mass);
    expect(mass.notes).toHaveLength(2);
    expect(mass.notes.some(note => note.includes('re-weigh'))).toBe(true);
    expect.soft(label).toHaveBeenCalledTimes(1);
  } finally {
    label.mockRestore();
  }
});

it.each([[1.05, false], [0.98, true]] as const)(
  'Dec21:S13b-g1 checks the inactive motor against an assumed-bore tube’s scaled outside diameter (%s ×)',
  (factor, warns) => {
    const tree: RocketTree = { components: [{ type: 'bodytube', id: 'mount', name: 'Motor tube',
      outerRadius: 0.027, thickness: 0.002, motorMount: true, boreAssumed: true }] };
    const testMotor = motor('Test');
    const configs = [cfg('A', {}), cfg('B', { mount: { ...testMotor, spec: { ...testMotor.spec, diameter: 0.054 } } })];
    const diagnostics = { notes: [] as string[], needsAttention: false };
    scaleConfigStageMass(configs, 'A', tree, factor, diagnostics);
    expect(diagnostics.needsAttention).toBe(warns);
    expect(diagnostics.notes).toEqual(warns ? [expect.stringMatching(/Configuration B.*no longer fits.*outside diameter/)] : []);
  },
);

it('Dec21:S13b-g1 judges an inactive motor against the bore chosen in Scale for an estimated tube', () => {
  const tree: RocketTree = { components: [{ type: 'bodytube', outerRadius: 0.04, thickness: 0.002, length: 0.4, children: [
    { type: 'innertube', id: 'mount', name: 'Motor tube', outerRadius: 0.02, thickness: 0.002, length: 0.2,
      motorMount: true, boreAssumed: true },
  ] }] };
  const wide = { ...motor('Test'), spec: { ...motor('Test').spec, diameter: 0.04 } };
  const warnings = (options: Parameters<typeof scaleRocket>[2]) => {
    const diagnostics = { notes: [] as string[], needsAttention: false };
    scaleConfigStageMass([cfg('A', {}), cfg('B', { mount: wide })], 'A', tree, 1.05, diagnostics, scaleRocket(tree, 1.05, options).tree);
    return diagnostics.notes;
  };
  // The scaled tube is 42 mm outside: a 40 mm motor could fit while the bore is an estimate, never in a chosen 38 mm bore.
  expect(warnings({})).toEqual([]);
  expect(warnings({ mountChoices: { mount: { boreMm: 38 } } })).toEqual([expect.stringMatching(/Configuration B.*40 mm.*no longer fits the 38 mm .*bore/)]);
});

it.each([false, true])('warns when only an inactive configuration motor is too wide, resized=%s', resized => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [
    { type: 'bodytube', outerRadius: 0.03, length: 0.4, children: [
      { type: 'innertube', id: 'mount', name: 'Mount', motorMount: true,
        outerRadius: 0.02, thickness: 0.001, length: 0.2 },
    ] },
  ] }] };
  const record = (diameter: number): MountMotor => ({ ...motor('Test'), spec: { ...motor('Test').spec, diameter } });
  const configs = [cfg('A', { mount: record(0.029) }), cfg('B', { mount: record(0.038) })];
  const scaled = scaleRocket(tree, 0.8, resized ? { mountChoices: { mount: { boreMm: 29 } } } : {}).tree;
  const diagnostics = { notes: [] as string[], needsAttention: false };
  scaleConfigStageMass(configs, 'A', tree, 0.8, diagnostics, scaled);
  expect(diagnostics.needsAttention).toBe(true);
  expect(diagnostics.notes.join(' ')).toContain(`the 38 mm (1.496 in) motor no longer fits the ${resized ? '29 mm (1.142 in)' : '30.4 mm (1.197 in)'} bore`);
  expect(diagnostics.notes.join(' ')).toContain('Configuration B');
  expect(diagnostics.notes.join(' ')).not.toContain('Configuration A');
  const fits = { notes: [] as string[], needsAttention: false };
  scaleConfigStageMass(configs, 'A', tree, 0.8, fits,
    scaleRocket(tree, 0.8, { mountChoices: { mount: { boreMm: 38 } } }).tree);
  expect(fits).toEqual({ notes: [], needsAttention: false });
});

it.each([
  [INITIAL_UNITS, '38 mm (1.496 in)', '30.4 mm (1.197 in)'],
  [IMPERIAL_UNITS, '1.496 in (38 mm)', '1.197 in (30.4 mm)'],
] as const)('names an inactive configuration\'s lost motor in the preferred unit first (%j)', (units, motorText, bore) => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [
    { type: 'bodytube', outerRadius: 0.03, length: 0.4, children: [
      { type: 'innertube', id: 'mount', name: 'Mount', motorMount: true,
        outerRadius: 0.02, thickness: 0.001, length: 0.2 },
    ] },
  ] }] };
  const record = (diameter: number): MountMotor => ({ ...motor('Test'), spec: { ...motor('Test').spec, diameter } });
  const configs = [cfg('A', { mount: record(0.029) }), cfg('B', { mount: record(0.038) })];
  const scaled = scaleRocket(tree, 0.8, { units });
  const diagnostics = { notes: [] as string[], needsAttention: false };
  scaleConfigStageMass(configs, 'A', tree, 0.8, diagnostics, scaled.tree, units);
  expect(diagnostics.notes).toEqual([`Configuration B: Mount: the ${motorText} motor no longer fits the ${bore} bore. Choose another motor on Motors & Configuration before flying.`]);
  // One formatter for the live-tree note and the inactive line (one value, one rendering).
  const live = scaleRocket({ ...tree, components: tree.components }, 0.8, { units, assignedMotorDiameters: { mount: 0.038 } });
  expect(live.notes.join(' ')).toContain(`the ${motorText} motor loaded in it no longer fits the ${bore} bore`);
  // The final tree built inside is units-consistent too: no scaled tree passed.
  const own = { notes: [] as string[], needsAttention: false };
  scaleConfigStageMass(configs, 'A', tree, 0.8, own, undefined, units);
  expect(own.notes).toEqual(diagnostics.notes);
});

it.each([
  [INITIAL_UNITS, 'is over the limit of 1000000 mm (39370.1 in)'],
  [IMPERIAL_UNITS, 'is over the limit of 39370.1 in (1000000 mm)'],
] as const)('forwards an inactive configuration\'s clamp note in the preferred unit first (%j)', (units, clamp) => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', name: 'Real stage' }] };
  const configs: SavedConfig[] = [{ id: 'B', name: 'Inactive', isDefault: false, motors: {},
    stageMassOverrides: { s: { overrideCGX: 15, overrideMass: 0.5 } } }];
  const diagnostics = { notes: [] as string[], needsAttention: false };
  scaleConfigStageMass(configs, null, tree, 100, diagnostics, undefined, units);
  const clampNote = diagnostics.notes.find(note => note.includes('over the limit'));
  expect(clampNote).toMatch(/^Configuration Inactive: /);
  expect(clampNote).toContain(clamp);
  expect(diagnostics.notes.join(' ')).toMatch(/re-weigh/);
  expect(diagnostics.needsAttention).toBe(true);
});

it('reports inactive snapshot clamps and pinned-mass advice after scaling', () => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', name: 'Real stage' }] };
  const configs: SavedConfig[] = [{ id: 'B', name: 'Inactive', isDefault: false, motors: {},
    stageMassOverrides: { s: { overrideCGX: 15, overrideMass: 0.5 } } }];
  const diagnostics = { notes: [] as string[], needsAttention: false };
  const scaled = scaleConfigStageMass(configs, null, tree, 100, diagnostics);
  expect(scaled[0]!.stageMassOverrides!.s!.overrideCGX).toBe(1000);
  expect(diagnostics.notes.join(' ')).toMatch(/Inactive.*CG|Inactive.*centre/i);
  expect(diagnostics.notes.join(' ')).toMatch(/re-weigh/);
  expect(diagnostics.needsAttention).toBe(true);
  expect(diagnostics.notes.join(' ')).toContain('Real stage');
  // The clamp quotes the length in the selected units with its counterpart (units lane).
  expect(diagnostics.notes.join(' ')).toContain('is over the limit of 1000000 mm (39370.1 in)');
  // A bare zero length, not the trailing zeros of the clamp's 1000000 mm.
  expect(diagnostics.notes.join(' ')).not.toMatch(/no fin set|(?<![\d.])0 mm|Scaled the whole|Ctrl\+Z|simulator cannot scale/);
  const active = { notes: [] as string[], needsAttention: false };
  scaleConfigStageMass(configs, 'B', { components: [{ ...tree.components[0]!, overrideMass: 0.5 }] }, 100, active);
  expect(active).toEqual({ notes: [], needsAttention: false });
  const empty = { notes: [] as string[], needsAttention: false };
  scaleConfigStageMass([{ ...configs[0]!, stageMassOverrides: { s: {} } }], null, tree, 2, empty);
  expect(empty).toEqual({ notes: [], needsAttention: false });
});

it('drops inputs-only stated launch figures in the live and saved scaled trees', () => {
  const figures = { motor: 'Rejected', launchKg: 10, launchCgM: 0.5 };
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', statedStageFigures: figures }] };
  expect(scaleRocket(tree, 2).tree.components[0]!['statedStageFigures']).toBeUndefined();
  const configs: SavedConfig[] = [{ id: 'B', name: null, isDefault: false, motors: {},
    stageMassOverrides: { s: { statedStageFigures: figures } } }];
  expect(scaleConfigStageMass(configs, null, tree, 2)[0]!.stageMassOverrides!.s!.statedStageFigures).toBeUndefined();
});

it.each(['constructor', 'toString', '__proto__'])('restores an unmatched reference at id %s', id => {
  const stored = Object.fromEntries([[id, ref('Missing')]]);
  const restored = restoreUnmatchedRefs([], null, {}, stored);
  expect(Object.hasOwn(restored, id)).toBe(true);
  expect(restored[id]?.designation).toBe('Missing');
});
it.each(['__proto__', 'constructor', 'toString'])('keeps every own id while clearing a weighing: %s', id => {
  const motors = Object.fromEntries([[id, { ...motor('C6'), padMassKg: 1 }]]);
  const refs = Object.fromEntries([[id, { ...ref('Missing'), padMassKg: 1 }]]);
  expect(Object.hasOwn(stripPadMass(motors), id)).toBe(true);
  expect(Object.hasOwn(stripRefPadMass(refs), id)).toBe(true);
  const tree: RocketTree = { components: [{ type: 'stage', id, nozzleExitDiameter: 0.02 }] };
  const configs = [{ ...cfg('c', {}), nozzles: Object.fromEntries([[id, 0.01]]) }];
  expect(withActiveConfigTreeSynced(configs, 'c', tree)[0]!.nozzles![id]).toBe(0.02);
});

it('Dec21:A0922:34 a stated exit goes to the open configuration only with its own motor', () => {
  const stage = (exit: number | undefined): RocketTree => ({ components: [{ type: 'stage', id: 's', nozzleExitDiameter: exit, children: [
    { type: 'bodytube', outerRadius: 0.03, length: 0.4, children: [
      { type: 'innertube', id: 'mount', motorMount: true, outerRadius: 0.02, thickness: 0.001, length: 0.2 }] }] }] });
  const own = { mount: motor('Own') };
  const configs = [cfg('A', own), cfg('B', { mount: motor('Other') })];
  const nozzles = (c = configs, id: string | null = 'A', exit: number | undefined = 0.012, motors: Record<string, MountMotor> = own) =>
    ownStatedNozzles(c, id, stage(exit), motors).map(row => row.nozzles);
  expect(nozzles()).toEqual([{ s: 0.012 }, undefined]);
  // None, a blank exit, 0 (which every motor shares), no motor, and an entry of its own.
  for (const same of [ownStatedNozzles(configs, null, stage(0.012), own), ownStatedNozzles(configs, 'A', stage(undefined), own),
    ownStatedNozzles(configs, 'A', stage(0), own)]) expect(same).toBe(configs);
  // The exit of a replacement motor: A's own motor stays automatic, and leaving A stores the replacement with its exit.
  const replacement = { mount: motor('Replacement') };
  expect(nozzles(configs, 'A', 0.009, replacement)).toEqual([{ s: null }, undefined]);
  const left = syncActiveConfig(ownStatedNozzles(configs, 'A', stage(0.009), replacement), 'A', { motors: replacement, unmatchedRefs: {}, tree: stage(0.009) });
  expect([left[0]!.motors.mount!.label, left[0]!.nozzles]).toEqual([replacement.mount.label, { s: 0.009 }]);
  expect(nozzles([cfg('A', {})], 'A', 0.012, {})).toEqual([undefined]);
  expect(nozzles([{ ...cfg('A', own), nozzles: { s: null } }])).toEqual([{ s: null }]);
});

it('Dec21:A0922:34 Scale does not give a configuration the exit of a replacement motor', () => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.018, children: [
    { type: 'bodytube', outerRadius: 0.03, length: 0.4, children: [
      { type: 'innertube', id: 'mount', motorMount: true, outerRadius: 0.02, thickness: 0.001, length: 0.2 }] }] }] };
  const own = { mount: motor('Own') };
  const configs = [{ ...cfg('A', own), nozzles: { s: 0.012 } }];
  const scaled = (motors: Record<string, MountMotor>) => scaleConfigStageMass(configs, 'A', tree, 2, undefined, undefined, undefined, motors)[0]!.nozzles;
  expect(scaled({ mount: motor('Replacement') })).toEqual({ s: 0.012 });
  expect(scaled(own)).toEqual({ s: 0.018 });
});

describe('configuration editing', () => {
  it('retains owned __proto__ entries while updating configuration mass and nozzle maps', () => {
    const tree: RocketTree = { components: [{ type: 'stage', id: '__proto__', overrideMass: 2, nozzleExitDiameter: 0.02 }] };
    const configs: SavedConfig[] = [{ id: 'A', name: null, isDefault: true, motors: {},
      stageMassOverrides: { ['__proto__']: {} }, nozzles: { ['__proto__']: null } }];
    const updated = withActiveConfigTreeSynced(configs, 'A', tree)[0]!;
    expect(updated.stageMassOverrides).toEqual({ ['__proto__']: { overrideMass: 2 } });
    expect(updated.nozzles).toEqual({ ['__proto__']: 0.02 });
  });
  it.each(['constructor', 'toString', 'valueOf', '__proto__'])('restores an unmatched %s reference with no owned motor', id => {
    const reference = ref('Missing');
    expect(restoreUnmatchedRefs([], null, {}, { [id]: reference })).toEqual({ [id]: reference });
  });
  it('retains __proto__ motors and unmatched references when clearing pad mass', () => {
    const loaded = motor('C6', 5);
    const reference = ref('Missing');
    const motors = stripPadMass({ ['__proto__']: loaded, other: { ...loaded, padMassKg: 1 } });
    const refs = stripRefPadMass({ ['__proto__']: reference, other: { ...reference, padMassKg: 1 } });
    expect(Object.hasOwn(motors, '__proto__')).toBe(true);
    expect(Object.hasOwn(refs, '__proto__')).toBe(true);
    expect(motors['__proto__']).toEqual(loaded);
    expect(refs['__proto__']).toEqual(reference);
  });
  it.each(['constructor', 'toString', 'valueOf', '__proto__'])('does not create an empty loaded configuration for inherited mount %s', id => {
    const tree: RocketTree = { components: [{ type: 'stage', children: [{ type: 'innertube', id, motorMount: true }] }] };
    expect(createLoadedConfig({ tree, savedConfigs: [], activeConfigId: null, mountMotors: {}, unmatchedRefs: {} })).toBeNull();
  });
  const working = () => {
    const tree = twoStage();
    Object.assign(tree.components[0]!, { nozzleExitDiameter: 0.012, overrideMass: 2.5, overrideCGX: 0.4 });
    Object.assign(tree.components[1]!, { separationEvent: 'burnout', separationDelay: 1.5, nozzleExitDiameter: 0 });
    tree.components[0]!.children!.push({ type: 'parachute', id: 'chute', diameter: 0.5,
      deployEvent: 'altitude', deployAltitude: 150, deployDelay: 0.5 });
    return { ...snapshot({ 's-mmt': { ...motor('F67W', 6), ignition: { event: 'launch' as const, delay: 0.5 },
      padMassKg: 3, padMassWeighedWith: 'measured-set' } },
    [cfg('A', { 's-mmt': motor('F67C') }, { stageActiveness: { s2: false }, stageMassOverrides: { s1: {}, s2: {} },
      nozzles: { s1: null, s2: null }, deployments: { chute: { deployEvent: 'apogee' } },
      separations: { s1: { separationEvent: 'ejection' }, s2: { separationEvent: 'ejection' } } })], 'A'),
    tree, unmatchedRefs: { 'b-mmt': ref('Missing') } };
  };

  it('Dec21:S7c-1 switches a stage on only when a motor is loaded where the configuration held none', () => {
    const tree = twoStage();
    const off = { s1: true, s2: false };
    const f67 = motor('F67W');
    const marks = (config: Partial<SavedConfig>, motors: SavedConfig['motors']) =>
      withActiveConfigSynced([cfg('A', {}, { stageActiveness: off, ...config })], 'A', motors, {}, tree)[0]!.stageActiveness;
    expect(marks({}, { 'b-mmt': f67 })).toEqual({ s1: true, s2: true });
    expect(marks({}, { 's-mmt': f67 })).toEqual(off);
    // The file switched the stage off with this motor in it: another pick does not overrule that.
    expect(marks({ motors: { 'b-mmt': motor('F67C') } }, { 'b-mmt': f67 })).toEqual(off);
    // Nor does finding the motor it names. Picking another by hand drops the file's reference, and the stage is on.
    const named = cfg('A', {}, { stageActiveness: off, unmatchedRefs: { 'b-mmt': ref('Missing') } });
    expect(marks(named, { 'b-mmt': f67 })).toEqual(off);
    expect(withActiveConfigSynced(withoutStoredRef([named], 'A', 'b-mmt'), 'A', { 'b-mmt': f67 }, {}, tree)[0]!.stageActiveness)
      .toEqual({ s1: true, s2: true });
  });

  it('CFG-1 duplicates the live active configuration exactly, deep-copies all families and activates a new id', () => {
    const state = working();
    state.savedConfigs[0]!.ignitions = { removed: { event: 'never', delay: 3 } };
    const before = structuredClone(state);
    const synced = syncActiveConfig(state.savedConfigs, state.activeConfigId,
      { tree: state.tree, motors: state.mountMotors, unmatchedRefs: state.unmatchedRefs });
    const next = duplicateActiveConfig(state)!;
    const copy = next.savedConfigs.at(-1)!;
    expect(copy).toEqual({ ...synced[0], id: next.activeConfigId, name: 'A copy', isDefault: false });
    expect(copy.id).not.toBe(state.activeConfigId);
    expect(copy.motors).not.toBe(state.mountMotors);
    expect(copy.deployments).not.toBe(synced[0]!.deployments);
    expect(copy.ignitions).not.toBe(synced[0]!.ignitions);
    expect(copy.nozzles).not.toBe(synced[0]!.nozzles);
    expect(copy.stageMassOverrides).not.toBe(synced[0]!.stageMassOverrides);
    expect(state).toEqual(before);
  });

  it('CFG-1 Duplicate permits motorless owners and the 256th, refuses detached/unknown/257th', () => {
    const state: Parameters<typeof duplicateActiveConfig>[0] = working();
    state.mountMotors = {};
    state.unmatchedRefs = {};
    state.savedConfigs[0]!.name = null;
    expect(duplicateActiveConfig(state)!.savedConfigs.at(-1)!.name).toBe('No motors copy');
    expect(duplicateActiveConfig({ ...state, activeConfigId: null })).toBeNull();
    expect(duplicateActiveConfig({ ...state, activeConfigId: 'missing' })).toBeNull();
    state.savedConfigs = Array.from({ length: 255 }, (_, i) => ({ ...state.savedConfigs[0]!, id: String(i) }));
    state.activeConfigId = '0';
    expect(duplicateActiveConfig(state)!.savedConfigs).toHaveLength(256);
    state.savedConfigs.push({ ...state.savedConfigs[0]!, id: '255' });
    expect(duplicateActiveConfig(state)).toBeNull();
  });

  it('copies effective sparse layers and snapshots ancillary fields, activates it, and leaves the previous active unchanged', () => {
    const state = working();
    const before = structuredClone(state);
    const next = createLoadedConfig(state)!;
    const created = next.savedConfigs[1]!;
    expect(next.savedConfigs[0]).toBe(state.savedConfigs[0]);
    expect(state).toEqual(before);
    expect(created).toEqual({ id: next.activeConfigId, name: null, isDefault: false,
      motors: state.mountMotors, unmatchedRefs: state.unmatchedRefs, unmatched: ['Missing'],
      stageActiveness: { s2: false }, stageMassOverrides: { s1: { overrideMass: 2.5, overrideCGX: 0.4 }, s2: {} },
      nozzles: { s1: 0.012, s2: 0 },
      deployments: { chute: { deployEvent: 'apogee', deployAltitude: 150, deployDelay: 0.5 } },
      ignitions: {},
      separations: { s2: { separationEvent: 'ejection', separationDelay: 1.5, separationAltitude: 200 } } });
    expect(created.id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
    expect(created.motors).not.toBe(state.mountMotors);
    expect(createLoadedConfig(state)!.activeConfigId).not.toBe(created.id);
  });

  it('refuses no motors, orphaned motors, and 256 configurations; permits the 256th', () => {
    const state = working();
    expect(createLoadedConfig({ ...state, mountMotors: {} })).toBeNull();
    expect(createLoadedConfig({ ...state, mountMotors: { deleted: motor('F67W') } })).toBeNull();
    const configs = Array.from({ length: 256 }, (_, i) => cfg(String(i), {}));
    expect(createLoadedConfig({ ...state, savedConfigs: configs })).toBeNull();
    expect(createLoadedConfig({ ...state, savedConfigs: configs.slice(1) })!.savedConfigs).toHaveLength(256);
  });

  it('captures automatic nozzles and inherits the component separation fallback', () => {
    for (const value of [undefined, NaN, Infinity, -0.01]) {
      const state = working();
      state.tree.components[0]!['nozzleExitDiameter'] = value;
      state.tree.components[0]!['separationEvent'] = 7;
      const created = createLoadedConfig(state)!.savedConfigs[1]!;
      expect(created.nozzles?.['s1']).toBeNull();
      expect(created.separations?.['s1']).toBeUndefined();
    }
  });

  it('rename trims and caps names, and empty means unnamed', () => {
    const state = working();
    expect(renameConfig(state.savedConfigs, 'A', '  Club field  ')[0]!.name).toBe('Club field');
    expect(renameConfig(state.savedConfigs, 'A', ' '.repeat(3))[0]!.name).toBeNull();
    expect(renameConfig(state.savedConfigs, 'A', 'x'.repeat(101))[0]!.name).toHaveLength(100);
  });

  it('unchanged names preserve identity and the dirty fingerprint, including untouched imported names', () => {
    for (const name of [null, 'Club field', '  padded  ', 'x'.repeat(120)]) {
      const state = working();
      state.savedConfigs[0]!.name = name;
      const next = renameConfig(state.savedConfigs, 'A', name ?? '');
      expect(next).toBe(state.savedConfigs);
      expect(designFingerprint({ ...state, savedConfigs: next })).toBe(designFingerprint(state));
    }
    const configs = [cfg('A', {}, { name: null })];
    expect(renameConfig(configs, 'A', '   ')).toBe(configs);
    configs[0]!.name = 'Club';
    expect(renameConfig(configs, 'A', ' Club ')).toBe(configs);
  });

  it('plain stage mass stays design-wide through Create, Apply A, edit, Apply C, Apply A', () => {
    let state: DesignSnapshot & { unmatchedRefs: Record<string, OrkMotorRef> } = working();
    delete state.savedConfigs[0]!.stageMassOverrides;
    state = { ...state, ...createLoadedConfig(state)! };
    const createdId = state.activeConfigId!;
    const apply = (id: string) => {
      const plan = planConfigSwitch(state, state.savedConfigs.find(c => c.id === id)!,
        { mass: kg => `${kg} kg`, length: m => `${m} m` });
      state = { ...state, ...plan };
    };
    apply('A');
    state.tree = structuredClone(state.tree);
    state.tree.components[0]!.overrideMass = 1.2;
    apply(createdId);
    expect(state.tree.components[0]!.overrideMass).toBe(1.2);
    apply('A');
    expect(state.tree.components[0]!.overrideMass).toBe(1.2);
    expect(state.savedConfigs.every(c => c.stageMassOverrides === undefined)).toBe(true);
  });

  it.each(['nozzles', 'deployments', 'separations'] as const)(
    'unowned %s stay design-wide through Create, Apply A, edit, Apply C, Apply A (starting blank for nozzles)', (family) => {
      for (const empty of [undefined, {}]) {
        let state: DesignSnapshot & { unmatchedRefs: Record<string, OrkMotorRef> } = working();
        state.savedConfigs[0]![family] = empty;
        if (family === 'nozzles') state.tree.components.forEach(stage => { delete stage['nozzleExitDiameter']; });
        state = { ...state, ...createLoadedConfig(state)! };
        const createdId = state.activeConfigId!;
        const apply = (id: string) => {
          state = { ...state, ...planConfigSwitch(state, state.savedConfigs.find(c => c.id === id)!,
            { mass: kg => `${kg} kg`, length: m => `${m} m` }) };
        };
        const settings = (tree: RocketTree) => family === 'deployments'
          ? tree.components[0]!.children!.find(n => n.id === 'chute')!
          : tree.components[family === 'separations' ? 1 : 0]!;
        const edit = family === 'nozzles' ? { nozzleExitDiameter: 0.02 }
          : family === 'deployments' ? { deployEvent: 'altitude', deployAltitude: 300, deployDelay: 2 }
          : { separationEvent: 'apogee', separationDelay: 3, separationAltitude: 400 };
        apply('A');
        state.tree = structuredClone(state.tree);
        Object.assign(settings(state.tree), edit);
        apply(createdId);
        expect(settings(state.tree)).toMatchObject(edit);
        apply('A');
        expect(settings(state.tree)).toMatchObject(edit);
        expect(state.savedConfigs.every(c => Object.keys(c[family] ?? {}).length === 0)).toBe(true);
      }
    });

  it.each(['nozzles', 'deployments', 'separations'] as const)(
    'new components keep shared %s through Create, Apply A, edit, Apply C, Apply A', (family) => {
      for (const firstCreated of [false, true]) {
        let state: DesignSnapshot & { unmatchedRefs: Record<string, OrkMotorRef> } = working();
        if (firstCreated) {
          state.savedConfigs = [];
          state.activeConfigId = null;
          state = { ...state, ...createLoadedConfig(state)! };
        }
        const originalId = state.activeConfigId!;
        const newId = family === 'deployments' ? 'ch2' : 's3';
        if (family === 'deployments') state.tree.components[0]!.children!.push({
          type: 'parachute', id: newId, deployEvent: 'apogee', deployAltitude: 200,
        });
        else state.tree.components.push({ type: 'stage', id: newId, children: [],
          separationEvent: 'burnout', separationDelay: 1,
          overrideMass: 2, overrideCGX: 0.4 });
        state = { ...state, ...createLoadedConfig(state)! };
        const createdId = state.activeConfigId!;
        const apply = (id: string) => {
          state = { ...state, ...planConfigSwitch(state, state.savedConfigs.find(c => c.id === id)!,
            { mass: kg => `${kg} kg`, length: m => `${m} m` }) };
        };
        const added = () => family === 'deployments'
          ? state.tree.components[0]!.children!.find(n => n.id === newId)!
          : state.tree.components.find(n => n.id === newId)!;
        const edit = family === 'deployments' ? { deployEvent: 'altitude', deployAltitude: 300, deployDelay: 2 }
          : family === 'separations' ? { separationEvent: 'apogee', separationDelay: 3, separationAltitude: 400 }
            : { nozzleExitDiameter: 0.02 };
        apply(originalId);
        state.tree = structuredClone(state.tree);
        Object.assign(added(), edit);
        apply(createdId);
        expect(added()).toMatchObject(edit);
        apply(originalId);
        expect(added()).toMatchObject(edit);
        expect(state.savedConfigs.every(c => !Object.hasOwn(c[family] ?? {}, newId))).toBe(true);
      }
    });

  it('Dec21:A0922:34 captures only stated or owned stage exits in New, including strap-ons and OFF', () => {
    const state = working();
    state.savedConfigs[0]!.nozzles = { removed: 0.005 };
    state.tree.components[1]!.children!.push(
      { type: 'parallelstage', id: 'strap-on', nozzleExitDiameter: 0.009 },
      { type: 'parallelstage', id: 'blank' },
    );
    const created = createLoadedConfig(state)!;
    expect(created.savedConfigs[0]!.nozzles).toEqual({ removed: 0.005 });
    expect(created.savedConfigs[1]!.nozzles).toEqual({ s1: 0.012, s2: 0, 'strap-on': 0.009 });
  });

  it.each(['nozzles', 'deployments', 'separations'] as const)(
    'Create retains nozzle ownership but snapshots effective sparse flight tuples for %s', (family) => {
      const state = working();
      state.tree.components[0]!.children!.push({ type: 'streamer', id: 'ch2', deployAltitude: 300 });
      const b = cfg('B', {}, { nozzles: { s2: 0 }, separations: { s2: { separationEvent: 'burnout' } },
        stageMassOverrides: { s2: {} }, deployments: { ch2: { deployEvent: 'apogee' } } });
      state.savedConfigs[0]!.nozzles = { s1: null };
      state.savedConfigs[0]!.separations = { s1: { separationEvent: 'ejection' } };
      state.savedConfigs[0]!.stageMassOverrides = { s1: {} };
      state.savedConfigs.push(b);
      const created = createLoadedConfig(state)!.savedConfigs[2]!;
      expect(Object.keys(created[family]!).sort()).toEqual(family === 'deployments' ? ['chute'] : family === 'separations' ? [] : ['s1', 's2']);
    });

  it('round 5: Create snapshots every stage when an existing stage-mass map is empty', () => {
    const state = working();
    state.savedConfigs[0]!.stageMassOverrides = {};
    const created = createLoadedConfig(state)!.savedConfigs[1]!;
    expect(created.stageMassOverrides).toEqual({ s1: { overrideMass: 2.5, overrideCGX: 0.4 }, s2: {} });
    expect(state.savedConfigs[0]!.stageMassOverrides).toEqual({});
  });

  it.each(['nozzles', 'deployments', 'separations', 'stageMassOverrides'] as const)(
    'Create keeps ancillary %s ownership and inherits unowned flight settings', (family) => {
      const state = working();
      const expected = createLoadedConfig(state)!.savedConfigs[1]![family];
      const owner = { ...state.savedConfigs[0]!, id: 'B' };
      delete state.savedConfigs[0]![family];
      state.savedConfigs.push(owner);
      const created = createLoadedConfig(state)!.savedConfigs[2]!;
      expect(Object.keys(expected ?? {}).length).toBeGreaterThan(0);
      expect(created[family]).toEqual(family === 'deployments' || family === 'separations' ? {} : expected);
      expect(state.savedConfigs[0]![family]).toBeUndefined();
    });

  it('the first Create inherits recovery and separation, snapshots nozzles, and keeps stage mass design-wide', () => {
    const state = { ...working(), savedConfigs: [], activeConfigId: null };
    const created = createLoadedConfig(state)!.savedConfigs[0]!;
    expect(created.deployments).toEqual({});
    expect(created.separations).toEqual({});
    expect(created.nozzles).toEqual({ s1: 0.012, s2: 0 });
    expect(created.stageMassOverrides).toBeUndefined();
  });

  it('Create on a plain design writes no stage-mass extension or warning', () => {
    const state = { ...working(), tree: twoStage(), savedConfigs: [], activeConfigId: null };
    const next = createLoadedConfig(state)!;
    const notes: string[] = [];
    const xml = exportOrk({ name: 'Plain', tree: state.tree, launch: DEFAULT_CONDITIONS,
      configs: next.savedConfigs.map(c => ({ ...c, motors: {} })), activeConfigId: next.activeConfigId, notes });
    expect(next.savedConfigs[0]!.stageMassOverrides).toBeUndefined();
    expect(xml).not.toContain('stagemassconfiguration');
    expect(notes.join(' ')).not.toContain('Per-configuration stage mass');
  });

  it('create, rename, and delete each change the unsaved-work fingerprint', () => {
    const state = working();
    for (const next of [createLoadedConfig(state)!,
      { savedConfigs: renameConfig(state.savedConfigs, 'A', 'Club field') },
      deleteConfig(state.savedConfigs, state.activeConfigId, 'A')]) {
      expect(designFingerprint({ ...state, ...next })).not.toBe(designFingerprint(state));
    }
  });

  const write = (state: ReturnType<typeof working>) => {
    const map = (motors: Record<string, MountMotor>, refs = {}) => orkMotorSet({ records: motors,
      refs, tree: state.tree, flown: {}, configKey: '', exLibrary: () => [], first: 'records' });
    return exportOrk({ name: 'Configs', tree: state.tree, launch: DEFAULT_CONDITIONS,
      activeConfigId: state.activeConfigId, motors: map(state.mountMotors, state.unmatchedRefs),
      configs: state.savedConfigs.map(c => ({ ...c, motors: map(c.motors, c.unmatchedRefs) })) });
  };

  it('two creates with different motors survive save and a share link with names, IDs, and active default', async () => {
    let state = { ...working(), savedConfigs: [] as SavedConfig[], activeConfigId: null as string | null };
    state.mountMotors = { 's-mmt': motor('F67C') };
    state = { ...state, ...createLoadedConfig(state)! };
    const firstId = state.activeConfigId;
    state.mountMotors = { 's-mmt': motor('F67W') };
    state = { ...state, ...createLoadedConfig(state)! };
    const name = 'Club <field> & "Été"';
    state.savedConfigs = renameConfig(state.savedConfigs, state.activeConfigId!, name);
    const xml = write(state as ReturnType<typeof working>);
    for (const payload of [xml, await decodeShareFragment(await encodeShareFragment(xml))]) {
      const reopened = importOrk(payload);
      expect(reopened.configs.map(c => c.id)).toEqual([firstId, state.activeConfigId]);
      expect(reopened.configs.map(c => c.name)).toEqual([null, name]);
      expect(reopened.configs.map(c => c.isDefault)).toEqual([false, true]);
      expect(Object.values(reopened.configs[0]!.motors).map(m => m.designation)).toContain('F67C');
      expect(Object.values(reopened.configs[1]!.motors).map(m => m.designation)).toContain('F67W');
    }
  });

  it('round 7: opening an app-written dry file then creating two motor sets keeps exactly two configurations', async () => {
    const launch = { ...DEFAULT_CONDITIONS, launchRodLengthM: 2.4, windAverage: 4, launchAltitudeM: 1350 };
    const dry = exportOrk({ name: 'Dry', tree: twoStage(), motors: {}, launch });
    expect(dry.match(/<motorconfiguration /g)).toHaveLength(1);
    expect(dry.match(/<simulation /g)).toHaveLength(1);
    const imported = importOrk(dry);
    const plan = planImport(imported, await resolveImportMotors(imported), { launch: DEFAULT_CONDITIONS,
      text: { mass: n => `${n} kg`, length: n => `${n} m` } });
    let state = { ...plan.snapshot, unmatchedRefs: plan.unmatchedRefs };
    expect(state.savedConfigs).toEqual([]);
    expect(state.activeConfigId).toBeNull();
    expect(state.launch).toMatchObject({ launchRodLengthM: 2.4, windAverage: 4, launchAltitudeM: 1350 });
    const mountId = motorMounts(state.tree)[0]!.id!;
    for (const designation of ['F67C', 'F67W']) {
      state = { ...state, mountMotors: { [mountId]: motor(designation) } };
      state = { ...state, ...createLoadedConfig(state)! };
    }
    expect(state.savedConfigs).toHaveLength(2);
    const reopened = importOrk(write(state as ReturnType<typeof working>));
    expect(reopened.configs.map(c => Object.values(c.motors).map(m => m.designation)))
      .toEqual([['F67C'], ['F67W']]);
    expect(reopened.configs.map(c => c.id)).toEqual(state.savedConfigs.map(c => c.id));
    expect(reopened.chosenConfigId).toBe(state.activeConfigId);
  });

  it('deletes the active default without touching working settings; save appends an unnamed default', () => {
    const state = working();
    const before = structuredClone(state);
    const survivor = cfg('B', { 's-mmt': motor('F67C') });
    state.savedConfigs.push(survivor);
    const next = deleteConfig(state.savedConfigs, 'A', 'A');
    expect(next).toEqual({ savedConfigs: [survivor], activeConfigId: null,
      detachedOverrides: { deployments: state.savedConfigs[0]!.deployments, separations: state.savedConfigs[0]!.separations } });
    expect(survivor.isDefault).toBe(false);
    const result = { ...state, ...next };
    expect(result.mountMotors).toEqual(before.mountMotors);
    expect(result.tree).toEqual(before.tree);
    expect(result.unmatchedRefs).toEqual(before.unmatchedRefs);
    const reopened = importOrk(write(result as ReturnType<typeof working>));
    expect(reopened.configs).toHaveLength(2);
    expect(reopened.configs.map(c => c.id)).not.toContain('A');
    expect(reopened.configs.find(c => c.isDefault)?.name).toBeNull();
    const unloaded = importOrk(write({ ...result, mountMotors: {}, unmatchedRefs: {} } as ReturnType<typeof working>));
    expect(unloaded.configs).toMatchObject([{ id: 'B', isDefault: true }]);
    expect(deleteConfig(state.savedConfigs, 'A', 'B').activeConfigId).toBe('A');
  });
});

/**
 * The working motor set written back into its flight configuration (v0.118).
 * Until now `savedConfigs` was written only at init / New / import, so a
 * delay edit — and now the weighed pad mass — was lost on A→B→A and reached
 * the file only when saved with its own configuration on screen; and the
 * working set's unmatched references were not persisted, so a reload's only
 * copy was the configuration's. Every case here is one of those lifecycles.
 */

const motor = (designation: string, delay = 10): MountMotor => ({
  label: `${designation}-${delay}`,
  spec: {
    designation, diameter: 0.054, length: 0.41, cgX: 0.2, ejectionDelay: delay,
    times: [0, 1], thrusts: [0, 0], masses: [1.084, 0.6],
  },
  meta: { label: designation, manufacturer: 'AeroTech' },
  ignition: { event: 'automatic', delay: 0 },
});

const ref = (designation: string): OrkMotorRef => ({
  designation, manufacturer: 'Loki', diameter: 0.075, length: 0.6, delay: 0, digest: `d-${designation}`,
});

const matchingRef = (designation: string): OrkMotorRef => ({
  ...ref(designation), manufacturer: 'AT', diameter: motor(designation).spec.diameter, length: motor(designation).spec.length,
});

const cfg = (id: string, motors: Record<string, MountMotor>, extra: Partial<SavedConfig> = {}): SavedConfig => ({
  id, name: id, isDefault: id === 'A', motors, ...extra,
});

/** Two stages: sustainer mount 's-mmt' (stage 0), booster mount 'b-mmt' (stage 1). */
const twoStage = (): RocketTree => ({
  name: 'two',
  components: [
    {
      type: 'stage', id: 's1', name: 'Sustainer',
      children: [{
        type: 'bodytube', id: 'b1', length: 0.4, outerRadius: 0.025, thickness: 0.0005,
        children: [{
          type: 'innertube', id: 's-mmt', length: 0.4, outerRadius: 0.038, thickness: 0.0005, motorMount: true,
        } as ComponentNode],
      } as ComponentNode],
    } as ComponentNode,
    {
      type: 'stage', id: 's2', name: 'Booster',
      children: [{
        type: 'bodytube', id: 'b2', length: 0.5, outerRadius: 0.025, thickness: 0.0005,
        children: [{
          type: 'innertube', id: 'b-mmt', length: 0.4, outerRadius: 0.038, thickness: 0.0005, motorMount: true,
        } as ComponentNode],
      } as ComponentNode],
    } as ComponentNode,
  ],
});

const snapshot = (
  mountMotors: Record<string, MountMotor>, savedConfigs: SavedConfig[], activeConfigId: string | null,
): DesignSnapshot => ({
  tree: twoStage(),
  mountMotors,
  launch: { windAvg: 3, timeStepS: 0.01 } as unknown as DesignSnapshot['launch'],
  maxMotorLengthByStage: {},
  savedConfigs,
  activeConfigId,
  measured: { massKg: null, cgM: null },
});

const KEY = '[["s-mmt","AeroTech/J540R",1]]';

describe('withActiveConfigSynced', () => {
  it('writes the working set into the active configuration and leaves the others by identity', () => {
    const A = cfg('A', { 's-mmt': motor('J540R') }, {
      separations: { s2: { event: 'launch', delay: 0 } } as unknown as SavedConfig['separations'],
      deployments: { chute: { event: 'apogee' } } as unknown as SavedConfig['deployments'],
      nozzles: { s1: 0.05 },
    });
    const B = cfg('B', { 's-mmt': motor('I284W') });
    const configs = [A, B];
    // A delay edit and a pad mass typed on A.
    const working: Record<string, MountMotor> = {
      's-mmt': { ...motor('J540R', 7), padMassKg: 10.574, padMassWeighedWith: KEY },
    };
    const out = withActiveConfigSynced(configs, 'A', working, {});
    expect(out).not.toBe(configs);
    expect(out[0]!.motors).toBe(working);             // verbatim, not copied
    expect(out[0]!.motors['s-mmt']!.spec.ejectionDelay).toBe(7);
    expect(out[0]!.motors['s-mmt']!.padMassKg).toBe(10.574);
    // Everything else on the row survives: id, name, default, separations, deployments, nozzles.
    expect(out[0]).toMatchObject({ id: 'A', name: 'A', isDefault: true });
    expect(out[0]!.separations).toBe(A.separations);
    expect(out[0]!.deployments).toBe(A.deployments);
    expect(out[0]!.nozzles).toBe(A.nozzles);
    // The other row is the SAME object, and the input array is untouched.
    expect(out[1]).toBe(B);
    expect(configs[0]).toBe(A);
    expect(A.motors['s-mmt']!.spec.ejectionDelay).toBe(10);
    // A record for a mount the tree no longer has rides along verbatim — an
    // undo-restored mount keeps its motor; the export gate ignores it.
    const withStale = { ...working, gone: motor('G80') };
    expect(withActiveConfigSynced(configs, 'A', withStale, {})[0]!.motors).toBe(withStale);
  });

  it('returns the input by identity when the active configuration already equals the working set (designFingerprint equality)', () => {
    const A = cfg('A', { 's-mmt': motor('J540R'), 'b-mmt': motor('I284W') });
    const configs = [A, cfg('B', { 's-mmt': motor('I284W') })];
    // A structurally equal working set built in the OTHER key order — an
    // import writes file order, editing writes click order.
    const working: Record<string, MountMotor> = {};
    working['b-mmt'] = { ...motor('I284W') };
    working['s-mmt'] = { ...motor('J540R') };
    expect(Object.keys(working).join()).not.toBe(Object.keys(A.motors).join());
    expect(withActiveConfigSynced(configs, 'A', working, {})).toBe(configs);
    expect(designFingerprint(snapshot(working, withActiveConfigSynced(configs, 'A', working, {}), 'A')))
      .toBe(designFingerprint(snapshot(working, configs, 'A')));
    // Stored refs equal to the working refs: identity too.
    const withRefs = [cfg('A', { 's-mmt': motor('J540R') }, { unmatched: ['K1100T'], unmatchedRefs: { 'b-mmt': ref('K1100T') } })];
    expect(withActiveConfigSynced(withRefs, 'A', { 's-mmt': motor('J540R') }, { 'b-mmt': { ...ref('K1100T') } })).toBe(withRefs);
    // A row imported with `unmatched: []` and no refs is "already equal" to an
    // empty working set: absent and empty are the same stored fact.
    const emptyList = [cfg('A', { 's-mmt': motor('J540R') }, { unmatched: [] })];
    expect(withActiveConfigSynced(emptyList, 'A', { 's-mmt': motor('J540R') }, {})).toBe(emptyList);
  });

  it('replaces unmatched/unmatchedRefs: deletes both when the working refs are empty, derives unmatched in insertion order otherwise', () => {
    const A = cfg('A', { 's-mmt': motor('J540R') }, { unmatched: ['K1100T'], unmatchedRefs: { 'b-mmt': ref('K1100T') } });
    // The K1100T was loaded since: the working refs are empty, so BOTH keys
    // go — a `...c` spread alone would have left `unmatched: ['K1100T']`
    // beside nothing, and the applied note would still name it.
    const loaded = withActiveConfigSynced([A], 'A', { 's-mmt': motor('J540R'), 'b-mmt': motor('K1100T') }, {});
    expect('unmatched' in loaded[0]!).toBe(false);
    expect('unmatchedRefs' in loaded[0]!).toBe(false);
    // Two working refs, written booster-first: `unmatched` follows that order,
    // the order applyImported wrote them.
    const refs: Record<string, OrkMotorRef> = {};
    refs['b-mmt'] = ref('K1100T');
    refs['a-mmt'] = ref('J350W');
    const two = withActiveConfigSynced([A], 'A', { 's-mmt': motor('J540R') }, refs);
    expect(two[0]!.unmatched).toEqual(['K1100T', 'J350W']);
    expect(two[0]!.unmatchedRefs).toBe(refs);
  });

  it('a reload does not cost a configuration its unmatched references (restoreUnmatchedRefs + sync round trip)', () => {
    const A = cfg('A', { 's-mmt': motor('J540R') }, { unmatched: ['K1100T'], unmatchedRefs: { 'b-mmt': ref('K1100T') } });
    const configs = [A];
    // v0.117: the working refs were `useState({})` after a reload. Syncing THAT
    // back would have wiped the stored references — the file's only copy of
    // the K1100T and its <digest>.
    const wiped = withActiveConfigSynced(configs, 'A', A.motors, {});
    expect(wiped[0]!.unmatchedRefs).toBeUndefined();
    // v0.118: the working set is seeded from the active configuration, so the
    // write-back is a no-op and the configuration keeps its references.
    const restored = restoreUnmatchedRefs(configs, 'A', A.motors);
    expect(restored).toEqual({ 'b-mmt': ref('K1100T') });
    expect(withActiveConfigSynced(configs, 'A', A.motors, restored)).toBe(configs);
    // A mount that has a record now is not restored as unmatched: the motor
    // assigned after the import superseded the reference.
    expect(restoreUnmatchedRefs(configs, 'A', { ...A.motors, 'b-mmt': motor('K1100T') })).toEqual({});
    // Nothing to restore from: no configs, no active id, an id that names none, no refs.
    expect(restoreUnmatchedRefs(undefined, 'A', {})).toEqual({});
    expect(restoreUnmatchedRefs(configs, null, {})).toEqual({});
    expect(restoreUnmatchedRefs(configs, undefined, {})).toEqual({});
    expect(restoreUnmatchedRefs(configs, 'Z', {})).toEqual({});
    expect(restoreUnmatchedRefs([cfg('C', {})], 'C', {})).toEqual({});
  });

  /**
   * Audit 2026-09-22. A configuration-less import (a .rkt naming a motor the
   * catalogue lacks) has no configuration to hold its unresolved references,
   * so the working set was their only copy and a reload lost them — Save then
   * wrote the mount empty. The session now carries them, and its copy wins.
   */
  it('restores the session’s own copy of the working references when it carries one', () => {
    const rkt = { 'b-mmt': { ...ref('K1100T'), delay: Infinity } };
    // No configurations at all: the fallback has nothing to read.
    expect(restoreUnmatchedRefs(undefined, null, {})).toEqual({});
    expect(restoreUnmatchedRefs(undefined, null, {}, rkt)).toEqual(rkt);
    // Still minus a mount that has a record now.
    expect(restoreUnmatchedRefs(undefined, null, { 'b-mmt': motor('K1100T') }, rkt)).toEqual({});
    // The session's copy is the working set's truth, even with an active
    // configuration that still stores a reference the user has since removed.
    const A = cfg('A', { 's-mmt': motor('J540R') }, { unmatched: ['K1100T'], unmatchedRefs: { 'b-mmt': ref('K1100T') } });
    expect(restoreUnmatchedRefs([A], 'A', A.motors, {})).toEqual({});
    // A session written before the field: the active configuration's, as v0.118.
    expect(restoreUnmatchedRefs([A], 'A', A.motors, undefined)).toEqual({ 'b-mmt': ref('K1100T') });
  });

  it('returns the input by identity when there is no active configuration', () => {
    const configs = [cfg('A', { 's-mmt': motor('J540R') })];
    const working = { 's-mmt': motor('I284W') };
    expect(withActiveConfigSynced(configs, null, working, {})).toBe(configs);
    // An id no configuration has (a preset deleted under it) is the same as none.
    expect(withActiveConfigSynced(configs, 'nope', working, {})).toBe(configs);
    const none: SavedConfig[] = [];
    expect(withActiveConfigSynced(none, 'A', working, {})).toBe(none);
  });
});

describe('migrateLegacyPadMass', () => {
  it('attaches a v0.116 session’s pad mass to the in-tree primary with the legacy key, ignores a record for a deleted mount, reports dropped when no in-tree mount has a motor, and returns a session without one by identity', () => {
    const tree = twoStage();
    // Booster first in the record, a stale record for a mount long deleted:
    // the primary is still the sustainer's, and the stale id never sorts first.
    const motors: Record<string, MountMotor> = {
      'b-mmt': motor('I284W'), gone: motor('G80'), 's-mmt': motor('J540R'),
    };
    const m = migrateLegacyPadMass(motors, 10.574, tree);
    expect(m.outcome).toBe('attached');
    expect(m.mountId).toBe('s-mmt');
    expect(m.kg).toBe(10.574);
    expect(m.motors['s-mmt']).toEqual({ ...motor('J540R'), padMassKg: 10.574, padMassWeighedWith: LEGACY_PAD_MASS_KEY });
    expect(m.motors['b-mmt']).toBe(motors['b-mmt']);
    expect(m.motors['gone']).toBe(motors['gone']);
    expect('padMassKg' in motors['s-mmt']!).toBe(false);          // the input is untouched
    // Only the stale record, or no record at all (the motor was unloaded —
    // Eric's first screenshot): nothing to belong to. Dropped, input by identity.
    const stale = { gone: motor('G80') };
    expect(migrateLegacyPadMass(stale, 7.48, tree)).toEqual({ motors: stale, outcome: 'dropped', kg: 7.48 });
    expect(migrateLegacyPadMass(stale, 7.48, tree).motors).toBe(stale);
    const none = {};
    expect(migrateLegacyPadMass(none, 7.48, tree)).toEqual({ motors: none, outcome: 'dropped', kg: 7.48 });
    // An in-tree id that is not a motor mount (the body tube) is no home either.
    expect(migrateLegacyPadMass({ b1: motor('G80') }, 7.48, tree).outcome).toBe('dropped');
    // A booster-only set attaches to the booster: it is the topmost mount WITH a motor.
    expect(migrateLegacyPadMass({ 'b-mmt': motor('I284W') }, 7.48, tree).mountId).toBe('b-mmt');
    // No legacy value, in every shape a session can carry: identity, 'none'.
    for (const v of [undefined, null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, '7.48', {}]) {
      const r = migrateLegacyPadMass(motors, v, tree);
      expect(r.motors, String(v)).toBe(motors);
      expect(r, String(v)).toEqual({ motors, outcome: 'none' });
    }
  });
});

describe('stripPadMass and stripRefPadMass', () => {
  it('remove the keys everywhere and return the input by identity when none carries one', () => {
    // Scale: the rocket that was weighed no longer exists.
    const plain = { 's-mmt': motor('J540R'), 'b-mmt': motor('I284W') };
    expect(stripPadMass(plain)).toBe(plain);
    const weighed: Record<string, MountMotor> = {
      's-mmt': { ...motor('J540R'), padMassKg: 10.574, padMassWeighedWith: KEY }, 'b-mmt': motor('I284W'),
    };
    const out = stripPadMass(weighed);
    expect(out).not.toBe(weighed);
    expect(out['s-mmt']).toEqual(motor('J540R'));
    expect('padMassKg' in out['s-mmt']!).toBe(false);
    expect('padMassWeighedWith' in out['s-mmt']!).toBe(false);
    expect(out['b-mmt']).toBe(weighed['b-mmt']);                  // untouched records keep identity
    expect(weighed['s-mmt']!.padMassKg).toBe(10.574);             // the input is untouched
    // Half a record — never written, cleared all the same.
    expect(stripPadMass({ 's-mmt': { ...motor('J540R'), padMassWeighedWith: KEY } })['s-mmt']).toEqual(motor('J540R'));

    const refs = { 'b-mmt': ref('K1100T') };
    expect(stripRefPadMass(refs)).toBe(refs);
    const refsWeighed: Record<string, OrkMotorRef> = {
      'b-mmt': { ...ref('K1100T'), padMassKg: 10.574 }, 'a-mmt': ref('J350W'),
    };
    const o2 = stripRefPadMass(refsWeighed);
    expect(o2).not.toBe(refsWeighed);
    expect(o2['b-mmt']).toEqual(ref('K1100T'));
    expect('padMassKg' in o2['b-mmt']!).toBe(false);
    expect(o2['a-mmt']).toBe(refsWeighed['a-mmt']);
    expect(refsWeighed['b-mmt']!.padMassKg).toBe(10.574);
  });
});

describe('assignMotorRecord — how a weighing survives loading a motor', () => {
  const ctx = (over: Partial<Parameters<typeof assignMotorRecord>[3]> = {}) => ({
    tree: twoStage(), primaryMountId: null as string | null, droppedRef: undefined, remainingRefs: {}, ...over,
  });

  it('the same motor re-picked for a different delay keeps both keys; a different motor starts blank', () => {
    // 2026-09-08 review: the card's delay controls spread the record, but a
    // re-pick through the browser (J460T-10 → J460T-14) replaced it and the
    // field went blank against the guide's "a delay change keeps the weighing".
    const prev: Record<string, MountMotor> = {
      's-mmt': { ...motor('J460T', 10), padMassKg: 7.48, padMassWeighedWith: KEY },
    };
    const same = assignMotorRecord(prev, 's-mmt', motor('J460T', 14), ctx({ primaryMountId: 's-mmt' }));
    expect(same['s-mmt']).toEqual({ ...motor('J460T', 14), padMassKg: 7.48, padMassWeighedWith: KEY });
    expect(same['s-mmt']!.spec.ejectionDelay).toBe(14);
    // A pending legacy value rides along too — the reconcile effect decides it.
    const legacy = { 's-mmt': { ...motor('J460T'), padMassKg: 7.48, padMassWeighedWith: LEGACY_PAD_MASS_KEY } };
    expect(assignMotorRecord(legacy, 's-mmt', motor('J460T', 7), ctx())['s-mmt']!.padMassWeighedWith)
      .toBe(LEGACY_PAD_MASS_KEY);
    // Another motor: a fresh record, no keys — the weighing belonged to the J460T.
    const other = assignMotorRecord(prev, 's-mmt', motor('J350W'), ctx({ primaryMountId: 's-mmt' }));
    expect(other['s-mmt']).toEqual(motor('J350W'));
    expect('padMassKg' in other['s-mmt']!).toBe(false);
    // The input is untouched and other records keep identity.
    expect(prev['s-mmt']!.spec.ejectionDelay).toBe(10);
    const withBooster = { ...prev, 'b-mmt': motor('I284W') };
    expect(assignMotorRecord(withBooster, 's-mmt', motor('J460T', 14), ctx())['b-mmt']).toBe(withBooster['b-mmt']);
  });

  it('the file’s own motor adopts the pad mass the file left on its reference, keyed to the post-assignment set', () => {
    // A .ork whose sustainer K550W could not be matched kept its pad mass on
    // the reference; the card said "Load that motor to use it". Loading it
    // must deliver — before this, the value was deleted and the note told the
    // user to re-weigh with the motor they had just loaded.
    const ref550 = { ...matchingRef('K550W'), padMassKg: 10.574 };
    expect(adoptsRefPadMass(ref550, motor('K550W'))).toBe(10.574);
    expect(adoptsRefPadMass(ref550, motor('k550w'))).toBe(10.574);
    expect(adoptsRefPadMass(ref550, motor('J350W'))).toBeUndefined();
    expect(adoptsRefPadMass(matchingRef('K550W'), motor('K550W'))).toBeUndefined(); // no value on the reference
    expect(adoptsRefPadMass({ ...matchingRef('K550W'), padMassKg: 0 }, motor('K550W'))).toBeUndefined();
    expect(adoptsRefPadMass(undefined, motor('K550W'))).toBeUndefined();

    // Single mount: the value lands on the new record, keyed to that one motor.
    const alone = assignMotorRecord({}, 's-mmt', motor('K550W'), ctx({ droppedRef: ref550 }));
    expect(alone['s-mmt']!.padMassKg).toBe(10.574);
    expect(alone['s-mmt']!.padMassWeighedWith).toBe('[["s-mmt","AeroTech/K550W",1]]');
    // Staged, booster loaded: the key holds both mounts, so it equals what
    // App's currentSetKey will compute and the value applies at once.
    const booster = { 'b-mmt': motor('I284W') };
    const staged = assignMotorRecord(booster, 's-mmt', motor('K550W'),
      ctx({ primaryMountId: 'b-mmt', droppedRef: ref550 }));
    expect(staged['s-mmt']!.padMassWeighedWith).toBe('[["b-mmt","AeroTech/I284W",1],["s-mmt","AeroTech/K550W",1]]');
    expect(staged['b-mmt']).toBe(booster['b-mmt']);
    // Another reference still unmatched rides in as a sentinel, so the line
    // reads "load it to use the pad mass" instead of applying against a
    // sustainer-only catalogue sum; a reference for a mount the tree no
    // longer has is ignored, as the export ignores it.
    const half = assignMotorRecord({}, 's-mmt', motor('K550W'),
      ctx({ droppedRef: ref550, remainingRefs: { 'b-mmt': ref('J350W'), gone: ref('G80') } }));
    expect(half['s-mmt']!.padMassWeighedWith).toBe('[["b-mmt","unmatched:J350W",1],["s-mmt","AeroTech/K550W",1]]');
    // A different motor on that mount: fresh record, nothing adopted — the
    // caller drops the reference and says which motor the file weighed with.
    const other = assignMotorRecord({}, 's-mmt', motor('J350W'), ctx({ droppedRef: ref550 }));
    expect(other['s-mmt']).toEqual(motor('J350W'));
  });

  /**
   * A mount inside a POD SET fires once per pod, and App's `currentSetKey`
   * counts it that way (`mountMotorCount`). The adopted key used the cluster
   * alone, so a file's own motor adopting its pad mass in a three-pod design
   * wrote count 1 against a live key of 3 and read 'stale-set' at once (audit
   * 2026-09-22, row 351).
   */
  it('keys an adopted pad mass with the pod count App’s own set key uses', () => {
    const pods: RocketTree = {
      name: 'pods',
      components: [{
        type: 'stage', id: 's1', name: 'Sustainer',
        children: [{
          type: 'bodytube', id: 'b1', length: 0.5, outerRadius: 0.05, thickness: 0.0005,
          children: [{
            type: 'podset', id: 'pods', instanceCount: 3,
            children: [{
              type: 'bodytube', id: 'pb', length: 0.4, outerRadius: 0.03, thickness: 0.0005,
              children: [{
                type: 'innertube', id: 'p-mmt', length: 0.4, outerRadius: 0.028, thickness: 0.0005, motorMount: true,
              } as ComponentNode],
            } as ComponentNode],
          } as ComponentNode],
        } as ComponentNode],
      } as ComponentNode],
    };
    const ref550 = { ...matchingRef('K550W'), padMassKg: 10.574 };
    const out = assignMotorRecord({}, 'p-mmt', motor('K550W'),
      ctx({ tree: pods, droppedRef: ref550 }));
    expect(out['p-mmt']!.padMassKg).toBe(10.574);
    expect(out['p-mmt']!.padMassWeighedWith).toBe('[["p-mmt","AeroTech/K550W",3]]');
  });

  it('the primary’s unmatched: sentinel for the loaded mount is rewritten to the loaded identity, count kept', () => {
    const key = '[["b-mmt","unmatched:I284W",2],["s-mmt","AeroTech/J540R",1]]';
    const prev: Record<string, MountMotor> = {
      's-mmt': { ...motor('J540R'), padMassKg: 11.158, padMassWeighedWith: key },
    };
    const rekey = ctx({ primaryMountId: 's-mmt', droppedRef: matchingRef('I284W') });
    const out = assignMotorRecord(prev, 'b-mmt', motor('I284W'), rekey);
    expect(out['s-mmt']!.padMassWeighedWith).toBe('[["b-mmt","AeroTech/I284W",2],["s-mmt","AeroTech/J540R",1]]');
    expect(out['s-mmt']!.padMassKg).toBe(11.158);
    expect(out['b-mmt']).toEqual(motor('I284W'));
    // Case-insensitive, as findDbMotor matches.
    expect(assignMotorRecord(prev, 'b-mmt', motor('i284w'), rekey)['s-mmt']!.padMassWeighedWith)
      .toBe('[["b-mmt","AeroTech/i284w",2],["s-mmt","AeroTech/J540R",1]]');
    // A different motor there leaves the sentinel: the line will say the
    // file's motor is not loaded (stale-set 'changed').
    expect(assignMotorRecord(prev, 'b-mmt', motor('J350W'), rekey)['s-mmt']).toBe(prev['s-mmt']);
    expect(assignMotorRecord(prev, 'b-mmt', motor('I284W'), ctx({ primaryMountId: 's-mmt' }))['s-mmt']).toBe(prev['s-mmt']);
    // A legacy key is never parsed.
    const legacy = { 's-mmt': { ...motor('J540R'), padMassKg: 11.158, padMassWeighedWith: LEGACY_PAD_MASS_KEY } };
    expect(assignMotorRecord(legacy, 'b-mmt', motor('I284W'), rekey)['s-mmt']).toBe(legacy['s-mmt']);
  });

  it.each([
    { manufacturer: 'Loki' }, { diameter: 0.075 }, { length: 0.6 }, { exMotorId: 'ex:missing' },
  ])('S7a-5 rejects an unresolved weighing even when a different motor shares its designation (%j)', differences => {
    const fresh = motor('I284W');
    const droppedRef = { ...ref('I284W'), manufacturer: 'AeroTech', diameter: fresh.spec.diameter,
      length: fresh.spec.length, padMassKg: 10.574, ...differences };
    expect(assignMotorRecord({}, 'b-mmt', fresh, ctx({ droppedRef }))['b-mmt']).toEqual(fresh);

    const key = '[["b-mmt","unmatched:I284W",1],["s-mmt","AeroTech/J540R",1]]';
    const primary = { ...motor('J540R'), padMassKg: 11.158, padMassWeighedWith: key };
    expect(assignMotorRecord({ 's-mmt': primary }, 'b-mmt', fresh, ctx({ primaryMountId: 's-mmt', droppedRef }))['s-mmt'])
      .toBe(primary);
  });

  it.each([
    { maker: 'AeroTech', refMaker: 'AeroTech', exRef: '', exPick: undefined },
    { maker: 'AeroTech', refMaker: 'AeroTech', exRef: '', exPick: '' },
    { maker: 'Kosdon', refMaker: 'K', exRef: undefined, exPick: undefined },
    { maker: 'KBA', refMaker: 'K', exRef: undefined, exPick: undefined },
    { maker: 'Kosdon', refMaker: 'Kosdon by AeroTech', exRef: undefined, exPick: undefined },
    { maker: 'Kosdon', refMaker: 'Kosdon-by-Aerot', exRef: undefined, exPick: undefined },
  ])('S7a-5 leaves ambiguous or unreadable identities unmatched (%j)', ({ maker, refMaker, exRef, exPick }) => {
    const picked = motor('I284W');
    const fresh = { ...picked, meta: { ...picked.meta, manufacturer: maker, exMotorId: exPick } };
    const droppedRef = { ...matchingRef('I284W'), manufacturer: refMaker, exMotorId: exRef, padMassKg: 10.574 };
    const key = '[["b-mmt","unmatched:I284W",1],["s-mmt","AeroTech/J540R",1]]';
    const primary = { ...motor('J540R'), padMassKg: 11.158, padMassWeighedWith: key };
    expect.soft(assignMotorRecord({}, 'b-mmt', fresh, ctx({ droppedRef }))['b-mmt']).toEqual(fresh);
    expect(assignMotorRecord({ 's-mmt': primary }, 'b-mmt', fresh, ctx({ primaryMountId: 's-mmt', droppedRef }))['s-mmt'])
      .toBe(primary);
  });

  it.each(['KBA', 'Kosdon'])('W4K post-cap adopts the weighing when the file names the merged-family maker %s exactly', maker => {
    const picked = motor('I284W');
    const fresh = { ...picked, meta: { ...picked.meta, manufacturer: maker } };
    const droppedRef = { ...matchingRef('I284W'), manufacturer: maker, padMassKg: 10.574 };
    expect(assignMotorRecord({}, 'b-mmt', fresh, ctx({ droppedRef }))['b-mmt']).toHaveProperty('padMassKg', 10.574);
  });

  it('S7a-5 r2 adopts a weighing with the same usable EX ID', () => {
    const picked = motor('I284W');
    const fresh = { ...picked, meta: { ...picked.meta, manufacturer: 'EX', exMotorId: 'ex:fixture' } };
    const droppedRef = { ...matchingRef('I284W'), exMotorId: 'ex:fixture', padMassKg: 10.574 };
    expect(assignMotorRecord({}, 'b-mmt', fresh, ctx({ droppedRef }))['b-mmt']).toHaveProperty('padMassKg', 10.574);
  });
});

describe('withoutStoredRef', () => {
  it('assign → remove → reload does not resurrect the file’s motor on a mount the user emptied', () => {
    // 2026-09-08 review: assignMotor dropped the WORKING reference only; the
    // stored row kept it until a switch or save synced the two, and
    // restoreUnmatchedRefs reads the stored row — so a reload put the file's
    // K1100T back on a mount the user had assigned over and then emptied,
    // and Save wrote it.
    const A = cfg('A', { 's-mmt': motor('J540R') }, { unmatched: ['K1100T'], unmatchedRefs: { 'b-mmt': ref('K1100T') } });
    const configs = [A];
    // Assign a motor to b-mmt: the working ref goes, and now the stored one.
    const assigned = withoutStoredRef(configs, 'A', 'b-mmt');
    expect(assigned).not.toBe(configs);
    expect('unmatched' in assigned[0]!).toBe(false);
    expect('unmatchedRefs' in assigned[0]!).toBe(false);
    expect(assigned[0]!.motors).toBe(A.motors);                        // the rest of the row untouched
    expect(A.unmatchedRefs!['b-mmt']).toBeDefined();                    // the input is untouched
    // ✕ Remove on b-mmt, then a reload: nothing to seed the working set from.
    expect(restoreUnmatchedRefs(assigned, 'A', { 's-mmt': motor('J540R') })).toEqual({});
    // Whereas the un-dropped row would have brought it back.
    expect(restoreUnmatchedRefs(configs, 'A', { 's-mmt': motor('J540R') })).toEqual({ 'b-mmt': ref('K1100T') });
  });

  it('keeps the other references in order, and returns the input by identity when there is nothing to drop', () => {
    const refs: Record<string, OrkMotorRef> = {};
    refs['b-mmt'] = ref('K1100T');
    refs['a-mmt'] = ref('J350W');
    const A = cfg('A', { 's-mmt': motor('J540R') }, { unmatched: ['K1100T', 'J350W'], unmatchedRefs: refs });
    const B = cfg('B', {});
    const out = withoutStoredRef([A, B], 'A', 'b-mmt');
    expect(out[0]!.unmatched).toEqual(['J350W']);
    expect(out[0]!.unmatchedRefs).toEqual({ 'a-mmt': ref('J350W') });
    expect(out[1]).toBe(B);
    // Identity: no active row, an id no row has, a row without refs, a mount the row has no ref for.
    const configs = [A, B];
    expect(withoutStoredRef(configs, null, 'b-mmt')).toBe(configs);
    expect(withoutStoredRef(configs, 'Z', 'b-mmt')).toBe(configs);
    expect(withoutStoredRef(configs, 'B', 'b-mmt')).toBe(configs);
    expect(withoutStoredRef(configs, 'A', 's-mmt')).toBe(configs);
  });
});

/**
 * The tree's remaining write-back families (audit 2026-10-11, FC-4): nozzle
 * and stage mass/CG keep Apply-time semantics. Recovery and separation maps
 * remain independent when the component defaults change.
 */
describe('withActiveConfigTreeSynced', () => {
  /** twoStage() plus a chute under the sustainer, a booster separation and a nozzle. */
  const live = (patch: { chute?: Record<string, unknown>; booster?: Record<string, unknown> } = {}): RocketTree => {
    const t = twoStage();
    const sus = t.components[0]!;
    sus.children![0]!.children = [...(sus.children![0]!.children ?? []),
      { type: 'parachute', id: 'chute', deployEvent: 'apogee', deployAltitude: 200, deployDelay: 0, ...patch.chute } as ComponentNode];
    Object.assign(t.components[1]!, { nozzleExitDiameter: 0.0254, ...patch.booster });
    return t;
  };
  const A = cfg('A', { 's-mmt': motor('J540R') }, {
    deployments: { chute: { deployEvent: 'apogee', deployAltitude: 200, deployDelay: 0 } },
    separations: { s2: { separationEvent: 'ejection', separationDelay: 0 } },
    nozzles: { s2: 0.0254 },
  });

  it('returns the input by identity when the tree still says what the configuration stores', () => {
    const configs = [A, cfg('B', {})];
    expect(withActiveConfigTreeSynced(configs, 'A', live())).toBe(configs);
    // A node carrying NO separation fields flies the fallbacks — 'ejection', 0 —
    // which is what A stores: still identity (the importer leaves defaults off).
    expect(live().components[1]!['separationEvent']).toBeUndefined();
    expect(withActiveConfigTreeSynced(configs, 'A', live())).toBe(configs);
    // No active row, or an id nothing has.
    expect(withActiveConfigTreeSynced(configs, null, live({ chute: { deployAltitude: 90 } }))).toBe(configs);
    expect(withActiveConfigTreeSynced(configs, 'Z', live({ chute: { deployAltitude: 90 } }))).toBe(configs);
  });

  it('keeps override maps while capturing an edited nozzle', () => {
    const B = cfg('B', {});
    const out = withActiveConfigTreeSynced([A, B], 'A', live({
      chute: { deployEvent: 'altitude', deployAltitude: 150 },
      booster: { separationEvent: 'never', separationDelay: 2, nozzleExitDiameter: 0.03 },
    }));
    expect(out[0]!.deployments).toEqual(A.deployments);
    // separationAltitude was not governed and the node flies the fallback: still not governed.
    expect(out[0]!.separations).toEqual(A.separations);
    expect(out[0]!.nozzles).toEqual({ s2: 0.03 });
    expect(out[0]!.motors).toBe(A.motors);
    expect(out[1]).toBe(B);
    expect(A.deployments!['chute']!.deployAltitude).toBe(200); // the input is untouched
  });

  it('does not capture a changed component separation default', () => {
    const out = withActiveConfigTreeSynced([A], 'A', live({ booster: { separationAltitude: 350 } }));
    expect(out[0]!.separations).toEqual(A.separations);
    const same = [A];
    expect(withActiveConfigTreeSynced(same, 'A', live({ booster: { separationAltitude: 200 } }))).toBe(same);
  });

  it('writes blank as null, preserving explicit zero separately', () => {
    const t = live();
    delete t.components[1]!['nozzleExitDiameter'];
    expect(withActiveConfigTreeSynced([A], 'A', t)[0]!.nozzles).toEqual({ s2: null });
    t.components[1]!['nozzleExitDiameter'] = 0;
    expect(withActiveConfigTreeSynced([A], 'A', t)[0]!.nozzles).toEqual({ s2: 0 });
  });

  it('keeps the stored entry for a node the tree no longer has, and leaves ungoverned nodes out', () => {
    const t = live({ chute: { deployAltitude: 90 } });
    // The chute is gone from the tree; the configuration keeps what it stored.
    t.components[0]!.children![0]!.children = t.components[0]!.children![0]!.children!.filter((n) => n.id !== 'chute');
    const configs = [A];
    expect(withActiveConfigTreeSynced(configs, 'A', t)).toBe(configs);
    // A configuration that governs no nozzle (an .ork) does not grow one.
    const ork = cfg('A', {}, { deployments: A.deployments! });
    expect(withActiveConfigTreeSynced([ork], 'A', live())[0]!).toBe(ork);
  });

  it('A→B→A through syncActiveConfig keeps overrides separate from a default edit', () => {
    const B = cfg('B', {}, { deployments: { chute: { deployEvent: 'apogee', deployAltitude: 300, deployDelay: 1 } } });
    const edited = live({ chute: { deployAltitude: 120 } });
    const leavingA = syncActiveConfig([A, B], 'A', { motors: A.motors, unmatchedRefs: {}, tree: edited });
    expect(leavingA[0]!.deployments!['chute']!.deployAltitude).toBe(200);
    expect(edited.components[0]!.children![0]!.children!.find(n => n.id === 'chute')!['deployAltitude']).toBe(120);
    // A still owns 200; the component's new 120 is for inheriting configurations.
    expect(leavingA[1]).toBe(B);
  });
});

/**
 * ONE PAD-MASS KEY RULE (audit 2026-09-22, extraction #3). The key a weighing
 * is stored under must be the key the set on screen is compared with — App's
 * `currentSetKey`, configSync.padMassSetKey — or hardwareMass reads the value
 * as weighed with another set ('stale-set') and carries none of it. The file's
 * pad mass adopted by its own motor was keyed with the mount's CLUSTER count
 * while the set on screen counts the KERNEL's motors, so on a mount inside a
 * pod set of two the adopted weighing never applied.
 */
describe('assignMotorRecord keys an adopted pad mass by the on-screen rule', () => {
  const podTree = (): RocketTree => ({
    name: 'pods',
    components: [{
      type: 'stage', id: 's1', name: 'Sustainer', children: [{
        type: 'bodytube', id: 'b1', length: 0.5, outerRadius: 0.03, thickness: 0.001, children: [{
          type: 'podset', id: 'pods', instanceCount: 2, radiusOffset: 0.05, children: [{
            type: 'bodytube', id: 'pt', length: 0.3, outerRadius: 0.016, thickness: 0.001, children: [{
              type: 'innertube', id: 'p-mmt', length: 0.2, outerRadius: 0.015, thickness: 0.0005, motorMount: true,
            } as ComponentNode],
          } as ComponentNode],
        } as ComponentNode],
      } as ComponentNode],
    } as ComponentNode],
  });

  it('on a mount inside a pod set of two, the adopted key is the key the set on screen has', () => {
    const tree = podTree();
    const fresh = motor('J540R');
    const next = assignMotorRecord({}, 'p-mmt', fresh, {
      tree, primaryMountId: null, droppedRef: { ...matchingRef('J540R'), padMassKg: 2.4 }, remainingRefs: {},
    });
    expect(next['p-mmt']!.padMassKg).toBe(2.4);
    expect(next['p-mmt']!.padMassWeighedWith).toBe(padMassSetKey(tree, next));
  });
});

it('S7e-b3 drops a weighing on explicit EX case replacement and keeps it for a mass correction', () => {
  const original = motor('I284W');
  const ex = { ...original, meta: { ...original.meta, exMotorId: 'ex:weighed' } };
  const previous = { 's-mmt': { ...ex, padMassKg: 1.25, padMassWeighedWith: 'ex:weighed' } };
  const context = { tree: twoStage(), primaryMountId: 's-mmt', droppedRef: undefined, remainingRefs: {} };
  const newMass = { ...ex, spec: { ...ex.spec, masses: ex.spec.masses.map(mass => mass + 0.03) } };
  const newCase = { ...newMass, spec: { ...newMass.spec, length: ex.spec.length + 0.03 } };
  expect(assignMotorRecord(previous, 's-mmt', newMass, context)['s-mmt']?.padMassKg).toBe(1.25);
  expect(assignMotorRecord(previous, 's-mmt', newCase, context)['s-mmt']?.padMassKg).toBeUndefined();
});
