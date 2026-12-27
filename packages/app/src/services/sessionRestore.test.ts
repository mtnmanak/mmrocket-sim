import { describe, expect, it, vi } from 'vitest';
import { OrkRocket, type ComponentNode, type MotorSpec, type RocketTree } from '@online-openrocket/engine';
import { savedConfigLabel } from '../model/design.js';
import { restoreMotorLabels, motorTooltip } from './motorLabels.js';
import { curveQuarantineVersion, QUARANTINED_CURVE_FILES } from './curveCuration.mjs';
import { MOTOR_DB, motorLabel } from './motorDb.js';
import { labelMotor } from './motorLabels.testSupport.js';
import { exToMotorSpec, parseEng } from './exMotors.js';
import type { MountMotor, SavedConfig } from '../model/design.js';
import { engineTree, normalizeTree, freshId, addStage, defaultTree, motorMounts, reserveNodeIds } from '../tree/treeModel.js';
import { MAX_DIMENSION_M } from '../tree/schema.js';
import { applyStageMass, captureStageMass } from './stageMassOverrides.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import type { OrkMotorRef } from './orkFile.js';
import type { SessionState } from './session.js';
import { designStateFromSession } from './sessionRestore.js';
import { designFingerprint, isDirty, legacyDesignFingerprint } from './dirtyState.js';
import { withActiveConfigSynced } from './configSync.js';
import { planConfigSwitch } from './importApply.js';
import { acknowledge, highestWarningAckNodeId, isAcknowledged, warningAcksOf, type AckKey } from './warningAck.js';

/**
 * A STORED SESSION, RESTORED (2026-10-01). Every migration App's state
 * initializers made inline is one function now, and each changes what flies:
 * a v0.117 pad mass is hardware the kernel carries, a migrated motor length
 * moves the design's physics key, a pad mass on a pod's record is flown on the
 * core's. App's initializers and anything that flies a stored session
 * (simulateDesign; App.simulate.test.tsx's session cases) call it, so the two
 * restore one design. Each migration is pinned here by what it does; App's own
 * restore is pinned by App.render.test.tsx (the v0.117 session) and
 * App.simulate.test.tsx (the Launch button against this function's output).
 */

const NO_LIMIT = { legacyMaxMotorLengthM: null };
it('Dec21:A0922:34 ties the exit of an older autosave to its configuration without marking the design changed', async () => {
  const base = defaultTree();
  const stage = base.components[0]!.id!;
  const tree: RocketTree = { ...base, components: base.components.map(n => ({ ...n, nozzleExitDiameter: 0.012 })) };
  const mount = motorMounts(tree)[0]!.id!;
  const spec = exToMotorSpec(parseEng('Old18 18 70 5 0.01 0.025 Home\n0 0\n0.1 100\n1 0\n')[0]!, 5);
  const motors = { [mount]: { label: 'Old18', spec, meta: { label: 'Old18', manufacturer: 'Home' }, ignition: { event: 'automatic' as const, delay: 0 } } };
  const savedConfigs: SavedConfig[] = [{ id: 'A', name: 'A', isDefault: true, motors }];
  const design = { tree, mountMotors: motors, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, savedConfigs, activeConfigId: 'A' };
  const restored = designStateFromSession(session({ ...design, configLayers: 1, workingRefsMarkVersion: 1, savedMark: designFingerprint(design) }), NO_LIMIT);
  expect(restored.state.savedConfigs[0]!.nozzles).toEqual({ [stage]: 0.012 });
  expect(isDirty(designFingerprint(restored.state), restored.session!.savedMark, false)).toBe(false);
});
it('an autosave with parts inside a mass component opens like its file: a part at an absolute station keeps the stated balance point', () => {
  // v0.271 and earlier saved such a design (OpenRocket 26.11) as it was, with no mass and no flight.
  const nested: RocketTree = { components: [{ type: 'stage', id: 's', children: [
    { type: 'nosecone', id: 'n', length: 0.1, aftRadius: 0.0125, thickness: 0.002, overrideMass: 0 },
    { type: 'bodytube', id: 'b', length: 0.3, outerRadius: 0.0125, thickness: 0.001, overrideMass: 0, children: [
      { type: 'masscomponent', id: 'm', name: 'Payload', mass: 0.1, length: 0.02, radius: 0.004, position: { method: 'top', offset: 0 }, overrideCGX: 0.01, overrideSubcomponentsCG: true, children: [
        { type: 'masscomponent', id: 'p', name: 'Inner', mass: 0.1, length: 0.02, radius: 0.004, position: { method: 'absolute', offset: 0.23 } }] }] }] }] } as unknown as RocketTree;
  const cg = (tree: RocketTree) => { const rocket = OrkRocket.buildTree(engineTree(tree)); try { return rocket.staticInfo().cgEmpty; } finally { rocket.release(); } };
  const restored = designStateFromSession(session({ tree: nested }), NO_LIMIT);
  expect(cg(normalizeTree(nested))).toBeCloseTo(0.11, 9);
  expect(cg(restored.state.tree)).toBeCloseTo(0.11, 9);
  expect(restored.restoreNotes.filter(note => note.startsWith('Mass component “Payload” holds other parts'))).toHaveLength(1);
});
it('reserves acknowledged component c7 before pruning it from the reloaded design', async () => {
  vi.resetModules();
  const { freshId: firstReloadId, removeNode } = await import('../tree/treeModel.js');
  const { designStateFromSession: reload } = await import('./sessionRestore.js');
  const tree: RocketTree = { components: [{ type: 'stage', id: 'c1', children: [
    { type: 'bodytube', id: 'c2', length: 0.3, outerRadius: 0.02, thickness: 0.001,
      children: [
        ...['c3', 'c4', 'c5', 'c6'].map(id => ({ type: 'masscomponent' as const, id, length: 0.01 })),
        { type: 'parachute', id: 'c7', diameter: 0.3 },
      ] },
  ] }] };
  const key: AckKey = { type: 'landing-rate', subject: [['id', 'c7']], value: 7.3 };
  const deleted = removeNode(acknowledge(tree, key), 'c7');
  expect(warningAcksOf(deleted)).toEqual([key]);
  const restored = reload(session({ tree: deleted }), NO_LIMIT).state.tree;
  expect(warningAcksOf(restored)).toEqual([]);
  expect(firstReloadId()).toBe('c8');
  const resaved = session({ tree: restored, warningAckReservedNodeId: highestWarningAckNodeId(warningAcksOf(deleted)) });
  vi.resetModules();
  const { addChild, makeNode } = await import('../tree/treeModel.js');
  const { designStateFromSession: reloadAgain } = await import('./sessionRestore.js');
  const reloaded = reloadAgain(resaved, NO_LIMIT).state.tree;
  const replacement = makeNode('parachute');
  const added = addChild(reloaded, 'c2', replacement);
  expect(replacement.id).toBe('c8');
  expect(isAcknowledged(warningAcksOf(added), { ...key, subject: [['id', replacement.id!]] })).toBe(false);
});

it('preserves quarantined catalogue assignments as unresolved references on session restore', () => {
  const { motorId } = QUARANTINED_CURVE_FILES[0]!;
  const stored = motor('K600TR-P');
  const selected = { ...stored, meta: { ...stored.meta, manufacturer: 'RATT', motorId, statedNozzleExitM: 0.008 } };
  const current = { ...selected, spec: { ...selected.spec, curveQuarantineVersion: curveQuarantineVersion(motorId) } };
  const restored = designStateFromSession(session({
    mountMotors: { core: selected }, savedConfigs: [{ id: 'other', name: 'Other', isDefault: false, motors: { core: current } }],
  }), NO_LIMIT);
  expect(restored.state.mountMotors.core).toBeUndefined();
  expect(restored.state.unmatchedRefs.core).toMatchObject({ designation: 'K600TR-P', manufacturer: 'RATT', statedNozzleExitM: 0.008 });
  expect(restored.state.savedConfigs[0]?.motors.core?.spec).toBe(current.spec);
  expect(restored.restoreNotes).toContainEqual(expect.stringContaining("another motor's data"));
});

function oldQuarantinedMotor(): MountMotor {
  const { motorId } = QUARANTINED_CURVE_FILES[0]!;
  const stored = motor('K600TR-P');
  return { ...stored, meta: { ...stored.meta, manufacturer: 'RATT', motorId } };
}

it.each([false, true])('warns when applying a restored loadout with a withheld motor (other unmatched: %s)', other => {
  const active: SavedConfig = { id: 'active', name: 'Active', isDefault: true, motors: { core: motor('C6') } };
  const preset: SavedConfig = {
    id: 'preset', name: 'Preset', isDefault: false, motors: { core: oldQuarantinedMotor() },
    ...(other ? {
      unmatched: ['C8'],
      unmatchedRefs: { 'pod-mmt': { manufacturer: 'Example', designation: 'C8', diameter: 0.018, length: 0.07, delay: 5 } },
      motorLoadNotes: { 'pod-mmt': 'No matching case for C8.' },
    } : {}),
  };
  const restored = designStateFromSession(session({
    mountMotors: active.motors, savedConfigs: [active, preset], activeConfigId: active.id, configLayers: 1,
  }), NO_LIMIT);
  // After another reload the startup note has gone; Apply still explains the empty mount.
  const { state, restoreNotes } = designStateFromSession(restored.session, NO_LIMIT);
  expect(restoreNotes).not.toContainEqual(expect.stringContaining("another motor's data"));
  const target = state.savedConfigs[1]!;
  const applied = planConfigSwitch(state, target, { mass: String, length: String });
  expect(applied.mountMotors.core).toBeUndefined();
  expect(applied.note.severity).toBe('warn');
  expect(applied.note.text).toContain("RATT K600TR-P: the app withheld the stored thrust curve because it contains another motor's data.");
  expect(target.unmatched).toEqual(other ? ['C8', 'K600TR-P'] : ['K600TR-P']);
  if (other) expect(applied.note.text).toContain('No matching case for C8.');
});

it('keeps a clean restored active configuration clean through working-set sync', () => {
  const active: SavedConfig = { id: 'active', name: 'Active', isDefault: true, motors: { core: oldQuarantinedMotor() } };
  const design = {
    tree: PODS, launch: DEFAULT_CONDITIONS, mountMotors: active.motors, savedConfigs: [active], activeConfigId: active.id,
    measured: { massKg: null, cgM: null }, detachedOverrides: {},
  };
  const input = session({
    ...design, configLayers: 1, workingRefsMarkVersion: 1, savedMark: designFingerprint(design),
  });
  const restored = designStateFromSession(input, NO_LIMIT);
  const state = restored.state;
  const savedConfigs = withActiveConfigSynced(state.savedConfigs, state.activeConfigId, state.mountMotors, state.unmatchedRefs);
  expect(savedConfigs).toBe(state.savedConfigs);
  expect(isDirty(designFingerprint({ ...state, savedConfigs }), restored.session?.savedMark, false)).toBe(false);
});

it('upgrades a pre-reference save mark but keeps a newly added working reference dirty on reload', () => {
  const start = designStateFromSession({ tree: defaultTree(), launch: DEFAULT_CONDITIONS, savedAt: 1 }, NO_LIMIT).state;
  const mount = motorMounts(start.tree)[0]!.id!;
  const s = { ...start, savedAt: 2, savedMark: designFingerprint(start),
    unmatchedRefs: { [mount]: { manufacturer: 'Example', designation: 'C8', diameter: 0.018, length: 0.07, delay: 5 } },
  };
  const legacy = designStateFromSession(s, NO_LIMIT);
  expect(legacy.session?.savedMark).toBe(designFingerprint(legacy.state));
  expect(legacy.session?.savedMark).not.toBe(s.savedMark);
  const current = designStateFromSession({ ...s, workingRefsMarkVersion: 1 }, NO_LIMIT);
  expect(current.session?.savedMark).toBe(s.savedMark);
  expect(isDirty(designFingerprint(current.state), current.session?.savedMark, false)).toBe(true);
});

it.each(['c9007199254740992', `c${'9'.repeat(400)}`, `c${Number.MAX_SAFE_INTEGER}`])(
  'S4a-5 reserves an extreme restored id without freezing fresh ids: %s', (id) => {
    const restored = designStateFromSession({ tree: { components: [{ type: 'stage', id }] } } as SessionState, NO_LIMIT);
    expect(restored.state.tree.components[0]!.id).toBe(id);
    const first = freshId();
    const second = freshId();
    expect(first).not.toBe(second);
    expect([first, second]).not.toContain(id);
    expect([first, second]).not.toContain('cInfinity');
  },
);
it('ignores restored IDs near rollover and keeps no lifetime ID registry', () => {
  const ids = [`c${2 ** 50}`, `c${Number.MAX_SAFE_INTEGER - 1}`];
  designStateFromSession({ tree: { components: [{ type: 'stage', id: ids[0], children: [
    { type: 'bodytube', id: ids[1] },
  ] }] } } as SessionState, NO_LIMIT);
  const first = freshId();
  const second = freshId();
  expect(ids).not.toContain(first);
  expect(ids).not.toContain(second);
  expect(first).not.toBe(second);
  expect(Number(first.slice(1))).toBeLessThan(2 ** 50);
  const add = vi.spyOn(Set.prototype, 'add');
  try {
    // Fresh/default trees and repeated reseeding must not retain their IDs.
    for (let i = 0; i < 100; i++) reserveNodeIds([freshId()]);
    const retained = add.mock.calls.filter(([value]) => typeof value === 'string' && /^c\d+$/.test(value));
    expect(retained).toHaveLength(0);
  } finally { add.mockRestore(); }
});
const spec = (designation: string) => ({ designation, ejectionDelay: 5 } as MotorSpec);
const motor = (designation: string, pad?: { kg: number; key: string }): MountMotor => ({
  label: `${designation}-5`, spec: spec(designation), meta: { label: `${designation}-5`, manufacturer: 'Estes' },
  ignition: { event: 'automatic', delay: 0 },
  ...(pad ? { padMassKg: pad.kg, padMassWeighedWith: pad.key } : {}),
});

/** One stage, a core mount and a two-pod set — already normalized, so ids survive the restore. */
const PODS: RocketTree = normalizeTree({
  name: 'Pods',
  components: [{ type: 'stage', id: 's', name: 'Sustainer', children: [
    { type: 'bodytube', id: 'bt', length: 0.3, outerRadius: 0.02, thickness: 0.0005, children: [
      { type: 'innertube', id: 'core', motorMount: true, length: 0.07, outerRadius: 0.0095, thickness: 0.0003 },
      { type: 'podset', id: 'pods', instanceCount: 2, children: [
        { type: 'bodytube', id: 'pod-bt', length: 0.1, outerRadius: 0.01, thickness: 0.0005, children: [
          { type: 'innertube', id: 'pod-mmt', motorMount: true, length: 0.07, outerRadius: 0.0095, thickness: 0.0003 },
        ] },
      ] },
    ] },
  ] } as ComponentNode],
});

const session = (over: Partial<SessionState>): SessionState => ({
  tree: PODS, launch: DEFAULT_CONDITIONS, savedAt: 0, ...over,
});

describe('designStateFromSession', () => {
  it('round 8: drops only a lone dry placeholder, clearing only its active id without changing working content', () => {
    const dry: SavedConfig = { id: 'dry', name: null, isDefault: true, motors: {},
      unmatchedRefs: {}, stageActiveness: { s: true } };
    for (const activeConfigId of ['dry', null, 'other']) {
      const s = session({ savedConfigs: [dry], activeConfigId, mountMotors: { core: motor('C6') },
        unmatchedRefs: { 'pod-mmt': { designation: 'Unknown' } as OrkMotorRef },
        launch: { ...DEFAULT_CONDITIONS, windAverage: 4 } });
      const before = structuredClone(s);
      const r = designStateFromSession(s, NO_LIMIT);
      expect(r.state.savedConfigs).toEqual([]);
      expect(r.state.activeConfigId).toBe(null);
      expect(r.state.mountMotors).toEqual(s.mountMotors);
      expect(r.state.unmatchedRefs).toEqual(s.unmatchedRefs);
      expect(r.state.launch).toEqual(s.launch);
      expect(r.preConfigRestore).toEqual({ savedConfigs: [dry], activeConfigId });
      expect(s).toEqual(before);
      const again = designStateFromSession({ ...s, ...r.state }, NO_LIMIT);
      expect(again.state).toEqual(r.state);
      expect(again.preConfigRestore).toBeNull();
    }
  });

  // Once a v0.160+ autosave has written the session, the importer has decided,
  // and it can see desktop flight data a session does not carry: a configuration
  // it kept - or one made in the app - must survive every reload. appVersion is
  // NOT the test: it names the build that parsed the design, so a design first
  // opened in v0.159 keeps '0.159' through every later autosave.
  it('drops a placeholder only from a session no v0.160 autosave has written', () => {
    const dry: SavedConfig = { id: 'dry', name: null, isDefault: true, motors: {} };
    for (const appVersion of [undefined, '0.159', '0.160']) {
      const marked = designStateFromSession(session({ savedConfigs: [dry], activeConfigId: 'dry', appVersion,
        emptyConfigVersion: 1 }), NO_LIMIT);
      expect(marked.state.savedConfigs).toEqual([{ ...dry, deployments: {}, separations: {}, ignitions: {} }]);
      expect(marked.state.activeConfigId).toBe('dry');
      expect(marked.preConfigRestore).toBeNull();
      const unmarked = designStateFromSession(session({ savedConfigs: [dry], activeConfigId: 'dry', appVersion }), NO_LIMIT);
      expect(unmarked.state.savedConfigs).toEqual([]);
    }
  });

  it('round 8: keeps names, motors, unmatched references, inactive stages, multiple configurations and own results', () => {
    const dry: SavedConfig = { id: 'dry', name: null, isDefault: true, motors: {} };
    const result = (configId: string | null) => ({ name: 'Stored check', configId,
      data: { maxAltitude: 123 } });
    const cases: [Partial<SessionState>, boolean][] = [
      [{ savedConfigs: [{ ...dry, name: 'Dry fit' }] }, true],
      [{ savedConfigs: [{ ...dry, name: '   ' }] }, false],
      [{ savedConfigs: [{ ...dry, motors: { core: motor('C6') } }] }, true],
      [{ savedConfigs: [{ ...dry, unmatchedRefs: { core: { designation: 'Unknown' } as OrkMotorRef } }] }, true],
      [{ savedConfigs: [{ ...dry, stageActiveness: { s: false } }] }, true],
      [{ savedConfigs: [dry, { ...dry, id: 'other' }] }, true],
      [{ importedDocument: { name: 'Dry', storedSimulations: [result('other'), result('dry')] } }, true],
      [{ importedDocument: { name: 'Dry', storedSimulations: [result('other'), result(null)] } }, false],
      [{ importedDocument: { name: 'Dry', storedSimulations: [] } }, false],
      [{ savedConfigs: [] }, false],
    ];
    for (const [over, keep] of cases) {
      const s = session({ configLayers: 1, detachedOverrides: {}, savedConfigs: [dry], activeConfigId: 'dry', ...over });
      const r = designStateFromSession(s, NO_LIMIT);
      expect(r.state.savedConfigs, JSON.stringify(over)).toEqual(keep ? s.savedConfigs : []);
      if (keep) {
        expect(r.state.activeConfigId).toBe('dry');
        expect(r.preConfigRestore).toBeNull();
      }
    }
  });

  it('round 2: deleted stage snapshots cannot land on newly created stages after reload', () => {
    const deletedNumber = Number(freshId().slice(1)) + 100;
    const deletedId = `c${deletedNumber}`;
    const c: SavedConfig = { id: 'B', name: 'B', isDefault: false, motors: {},
      stageMassOverrides: { [deletedId]: { overrideMass: 31, overrideCGX: 1.2 } } };
    const surviving = { ...PODS, components: [{ ...PODS.components[0]!, id: `c${deletedNumber - 1}` }] };
    const restored = designStateFromSession(session({ tree: surviving, savedConfigs: [c] }), NO_LIMIT).state;
    const { tree, newId } = addStage(restored.tree);
    expect(captureStageMass(applyStageMass(tree, restored.savedConfigs[0]!.stageMassOverrides)
      .components.at(-1)!)).toEqual({});
    expect(newId).not.toBe(deletedId);
    expect(restored.savedConfigs[0]!.stageMassOverrides).toEqual({});
  });

  it('round 2: restore reserves every retained configuration node reference before minting ids', () => {
    const base = Number(freshId().slice(1)) + 100;
    const keys = ['motors', 'unmatchedRefs', 'deployments', 'separations', 'nozzles',
      'stageActiveness', 'stageMassOverrides'] as const;
    for (const [i, key] of keys.entries()) {
      const id = `c${base + i * 100}`;
      const c = { id: 'B', name: 'B', isDefault: false, motors: {},
        [key]: { [id]: key === 'motors' ? motor('C6') : {} } } as SavedConfig;
      designStateFromSession(session({ savedConfigs: [c] }), NO_LIMIT);
      expect(Number(freshId().slice(1)), key).toBeGreaterThan(Number(id.slice(1)));
    }
    const referencedOnlyInWeighing = `c${base + 1000}`;
    designStateFromSession(session({ savedConfigs: [{ id: 'B', name: null, isDefault: true,
      motors: { core: motor('C6', { kg: 1, key: JSON.stringify([[referencedOnlyInWeighing, 'C6', 1]]) }) },
    }] }), NO_LIMIT);
    expect(Number(freshId().slice(1))).toBeGreaterThan(Number(referencedOnlyInWeighing.slice(1)));
  });
  it('no session: the starter rocket, no motors, the default conditions and an empty Measured box', () => {
    const r = designStateFromSession(null, NO_LIMIT);
    expect(r.state.tree.name).toBe('My Rocket');
    expect(r.state.mountMotors).toEqual({});
    expect(r.state.launch).toBe(DEFAULT_CONDITIONS);
    expect(r.state.measured).toEqual({ massKg: null, cgM: null });
    expect(r.state.savedConfigs).toEqual([]);
    expect(r.state.activeConfigId).toBeNull();
    expect(r.state.unmatchedRefs).toEqual({});
    // The starter's first mount, where the starter motor lands.
    expect(r.defaultMountId).toBeDefined();
    expect(r.legacyPadMass).toBeNull();
  });

  it('keeps a stored design’s ids, so a second restore of the same session keys onto the same mounts', () => {
    const s = session({ mountMotors: { core: motor('C6') } });
    expect(designStateFromSession(s, NO_LIMIT).state.tree).toEqual(designStateFromSession(s, NO_LIMIT).state.tree);
    expect(Object.keys(designStateFromSession(s, NO_LIMIT).state.mountMotors)).toEqual(['core']);
  });

  it('moves a v0.117 Measured-box pad mass onto the primary as a LEGACY value, and strips the third key', () => {
    const measured = { massKg: 0.1, cgM: null, padMassKg: 0.25 } as SessionState['measured'];
    const r = designStateFromSession(session({ mountMotors: { core: motor('C6') }, measured }), NO_LIMIT);
    expect(r.state.mountMotors['core']).toMatchObject({ padMassKg: 0.25, padMassWeighedWith: 'legacy' });
    expect(r.state.measured).toEqual({ massKg: 0.1, cgM: null });
    expect(r.legacyPadMass?.outcome).toBe('attached');
  });

  it('a Measured box with no third key comes back by identity — it fingerprints exactly as stored', () => {
    const measured = { massKg: 0.1, cgM: 0.2 };
    expect(designStateFromSession(session({ mountMotors: {}, measured }), NO_LIMIT).state.measured).toBe(measured);
  });

  it('moves a weighing saved on a pod’s record onto the core’s, in the working set and in every configuration', () => {
    const podFirst = { 'pod-mmt': motor('C6', { kg: 0.25, key: 'set' }), core: motor('D12') };
    const config: SavedConfig = { id: 'cfg', name: 'One', isDefault: true, motors: podFirst };
    const r = designStateFromSession(session({ mountMotors: podFirst, savedConfigs: [config] }), NO_LIMIT);
    expect(r.state.mountMotors['core']).toMatchObject({ padMassKg: 0.25 });
    expect('padMassKg' in r.state.mountMotors['pod-mmt']!).toBe(false);
    expect(r.rankedPadMass).toMatchObject({ from: 'pod-mmt', to: 'core', kg: 0.25 });
    expect(r.state.savedConfigs[0]!.motors['core']).toMatchObject({ padMassKg: 0.25 });
    // The stored shapes, kept for the saved mark's one re-take.
    expect(r.preRankRestore?.motors).toBe(podFirst);
    expect(r.preRankRestore?.configs[0]).toBe(config);
  });

  it('a configuration nothing moves in is kept by identity, and nothing is recorded to re-take', () => {
    const config: SavedConfig = { id: 'cfg', name: 'One', isDefault: true, motors: { core: motor('C6') } };
    const r = designStateFromSession(session({ configLayers: 1, detachedOverrides: {}, mountMotors: { core: motor('C6') }, savedConfigs: [config] }), NO_LIMIT);
    expect(r.state.savedConfigs[0]).toBe(config);
    expect(r.preRankRestore).toBeNull();
  });

  it('restores the unmatched references — from the active configuration when the session predates storing them', () => {
    const ref = { designation: 'K550' } as OrkMotorRef;
    const config = { id: 'cfg', name: 'One', motors: {}, unmatchedRefs: { 'pod-mmt': ref } } as unknown as SavedConfig;
    const stored = designStateFromSession(session({ mountMotors: {}, unmatchedRefs: { core: ref } }), NO_LIMIT);
    expect(stored.state.unmatchedRefs).toEqual({ core: ref });
    const fallback = designStateFromSession(
      session({ mountMotors: {}, savedConfigs: [config], activeConfigId: 'cfg' }), NO_LIMIT);
    expect(fallback.state.unmatchedRefs).toEqual({ 'pod-mmt': ref });
    expect(fallback.state.activeConfigId).toBe('cfg');
    // A mount that has a record keeps its motor; its reference is not restored.
    const covered = designStateFromSession(
      session({ mountMotors: { core: motor('C6') }, unmatchedRefs: { core: ref } }), NO_LIMIT);
    expect(covered.state.unmatchedRefs).toEqual({});
  });

  it('puts a pre-per-mount session’s one motor on its mount', () => {
    const r = designStateFromSession(session({ motor: spec('C6'), motorLabel: 'C6-5', mountId: 'core' }), NO_LIMIT);
    expect(Object.keys(r.state.mountMotors)).toEqual(['core']);
    expect(r.state.mountMotors['core']).toMatchObject({ label: 'C6-5', ignition: { event: 'automatic', delay: 0 } });
  });

  it('migrates an older session’s rocket-level motor length onto every mount, keeping the tree as stored for the mark', () => {
    const r = designStateFromSession(session({ mountMotors: {}, maxMotorLengthM: 0.07 }), NO_LIMIT);
    const mount = (t: RocketTree, id: string) => t.components[0]!.children![0]!.children!
      .flatMap((n) => [n, ...(n.children ?? []).flatMap((k) => [k, ...(k.children ?? [])])]).find((n) => n.id === id);
    expect(mount(r.state.tree, 'core')?.['maxMotorLength']).toBe(0.07);
    expect(mount(r.preLengthRestore.tree, 'core')?.['maxMotorLength']).toBeUndefined();
    // The pre-v0.005 motor-browser filter stands in when the session names none.
    const legacy = designStateFromSession(session({ mountMotors: {} }), { legacyMaxMotorLengthM: 0.05 });
    expect(mount(legacy.state.tree, 'core')?.['maxMotorLength']).toBe(0.05);
    const oversized = designStateFromSession(session({ mountMotors: {}, maxMotorLengthM: 1e308 }), NO_LIMIT);
    expect(mount(oversized.state.tree, 'core')?.['maxMotorLength']).toBe(MAX_DIMENSION_M);
  });
});

describe('stored motor designation labels', () => {
  it.each([true, false])('S7c-4 r2 repairs a stored high-power flag to %s without replacing the curve or delay', highPower => {
    const entry = MOTOR_DB.find(m => m.totImpulseNs <= 160 && (m.avgThrustN > 80) === highPower)!;
    const label = motorLabel(entry, 7);
    // A triangle with the row's own total impulse and average thrust: the
    // stored curve is the one the row describes.
    const d = entry.totImpulseNs / entry.avgThrustN;
    const loaded: MountMotor = {
      ...motor(entry.designation),
      label,
      spec: { ...spec(entry.designation), times: [0, d / 2, d], thrusts: [0, 2 * entry.avgThrustN, 0], ejectionDelay: 7 },
      meta: { label, motorId: entry.motorId, highPower: !highPower },
    };
    const unresolved = { ...loaded, meta: { ...loaded.meta, motorId: 'missing-id' } };
    const motors = { core: loaded, unresolved };
    const config = { id: 'A', name: null, isDefault: true, motors };
    const snapshot = session({ mountMotors: motors, savedConfigs: [config], configLayers: 1 });
    const restored = designStateFromSession(snapshot, NO_LIMIT);
    for (const set of [restored.state.mountMotors, restored.state.savedConfigs[0]!.motors]) {
      expect(set.core?.meta.highPower).toBe(highPower);
      expect(set.core?.spec).toBe(loaded.spec);
      expect(set.core?.spec.ejectionDelay).toBe(7);
      expect(set.unresolved).toBe(unresolved);
    }
    expect(loaded.meta.highPower).toBe(!highPower);
  });

  it('S7c-4 keeps a valid stored high-power flag when a later catalogue row no longer describes the stored curve', () => {
    // The row now says low power (a corrected average), but the session still
    // flies the old 120 N, 1 s curve: the flag and its warnings stay.
    const entry = MOTOR_DB.find(m => m.totImpulseNs <= 160 && m.avgThrustN <= 80)!;
    const label = motorLabel(entry, 7);
    const loaded: MountMotor = {
      ...motor(entry.designation),
      label,
      spec: { ...spec(entry.designation), times: [0, 0.5, 1], thrusts: [0, 240, 0], ejectionDelay: 7 },
      meta: { label, motorId: entry.motorId, highPower: true },
    };
    const motors = { core: loaded };
    const config = { id: 'A', name: null, isDefault: true, motors };
    const restored = designStateFromSession(session({ mountMotors: motors, savedConfigs: [config], configLayers: 1 }), NO_LIMIT);
    for (const set of [restored.state.mountMotors, restored.state.savedConfigs[0]!.motors]) {
      expect(set.core?.meta.highPower).toBe(true);
      expect(set.core?.spec).toBe(loaded.spec);
    }
  });

  it.each([[9, 'F67-9C'], [2.5, 'F67C (Custom simulation, 2.5 s)'], [Infinity, 'F67C (Custom simulation, plugged)']] as const)('restores catalogue labels in the working set and unnamed configurations at %s s', (delay, expected) => {
    const entry = MOTOR_DB.find(m => m.designation === 'F67C')!;
    const old = motor('F67C');
    old.label = 'F67-9';
    old.meta.label = 'F67-9';
    old.meta.motorId = entry.motorId;
    old.spec.ejectionDelay = delay;
    const unknown = { ...motor('unknown'), label: 'keep this' };
    const motors = { core: old, unknown };
    const config = { id: 'A', name: null, isDefault: true, motors };
    const input = session({ mountMotors: motors, savedConfigs: [config] });
    const before = structuredClone(input);
    const got = designStateFromSession(input, NO_LIMIT).state;
    expect(got.mountMotors['core']?.label).toBe(expected);
    expect(got.mountMotors['core']?.meta.label).toBe(expected);
    expect(got.mountMotors['core']?.spec).toBe(old.spec);
    expect(got.mountMotors['unknown']).toBe(unknown);
    expect(savedConfigLabel(got.savedConfigs[0]!)).toBe('[' + expected + ', keep this]');
    expect(input).toEqual(before);
  });
  it('keeps Auto and its provisional delay, and resolves an embedded EX motor', () => {
    const ex = parseEng('F67 29 100 9 0.02 0.05 Home\n0 0\n0.5 67\n1 0\n')[0]!;
    const old = { ...motor('F67'), spec: exToMotorSpec(ex, 9), meta: { label: 'old', exMotorId: ex.motorId, autoDelay: true } };
    const got = designStateFromSession(session({ mountMotors: { core: old } }), NO_LIMIT).state.mountMotors['core']!;
    expect(got.label).toBe('F67 (auto delay)');
    expect(got.meta.autoDelay).toBe(true);
    expect(got.spec).toBe(old.spec);
  });
});

it('label restoration keeps unresolved ids, resolves exact legacy identities, and is idempotent', () => {
  const old = motor('F67C');
  old.meta.manufacturer = 'AeroTech';
  old.label = 'F67-5';
  const unresolved = { ...old, meta: { ...old.meta, motorId: 'missing-id' } };
  const missingEx = { ...old, meta: { ...old.meta, exMotorId: 'ex:missing' } };
  const restored = restoreMotorLabels({ old, unresolved, missingEx });
  expect(restored['old']!.label).toBe('F67C (Custom simulation, 5 s)');
  expect(restored['unresolved']).toBe(unresolved);
  expect(restored['missingEx']).toBe(missingEx);
  expect(restoreMotorLabels(restored)).toBe(restored);
});
it('the tooltip keeps the full designation and label behind an abbreviated strip value', () => {
  const mm = motor('1013J453-16A');
  mm.meta.manufacturer = 'Cesaroni';
  mm.label = 'J453-5';
  const legacyRow = { ...labelMotor(mm.spec.designation, 'Cesaroni'), type: 'reload', delayAdjustable: false };
  expect(motorTooltip(mm, [legacyRow])).toBe('Cesaroni 1013J453-16A, 5 s delay (J453-5)');
  expect(motorTooltip(mm, [{ ...legacyRow, delayAdjustable: true }])).toBe('Cesaroni 1013J453-16A, 5 s delay (J453)');
});

// Review of b9-int, finding 4. v0.185 counted the detached maps whenever the
// object had a key, so a .ork save after a reset that left `{ deployments: {} }`
// took a mark the current rule cannot reproduce. Unchanged, it must restore clean.
it('keeps an unchanged v0.185 session saved when its mark counted an empty detached map', () => {
  const snapshot = { tree: PODS, mountMotors: { core: motor('C6') }, launch: DEFAULT_CONDITIONS,
    maxMotorLengthByStage: {}, savedConfigs: [] as SavedConfig[], activeConfigId: null,
    measured: { massKg: null, cgM: null }, detachedOverrides: { deployments: {} } };
  const legacyMark = legacyDesignFingerprint(snapshot);
  // The case exists only because the two rules disagree on this shape.
  expect(legacyMark).not.toBe(designFingerprint(snapshot));
  const r = designStateFromSession(session({ ...snapshot, configLayers: 1, savedMark: legacyMark }), NO_LIMIT);
  const now = designFingerprint({ ...r.state, maxMotorLengthByStage: {} });
  expect(r.session!.savedMark).toBe(now);
  expect(isDirty(now, r.session!.savedMark, false)).toBe(false);
  // A real detached override is design content under both rules: a mark that
  // matches neither still reads as unsaved.
  const changed = designStateFromSession(session({ ...snapshot, configLayers: 1, savedMark: legacyMark,
    detachedOverrides: { ignitions: { core: { event: 'never', delay: 0 } } } }), NO_LIMIT);
  expect(changed.session!.savedMark).toBe(legacyMark);
});
