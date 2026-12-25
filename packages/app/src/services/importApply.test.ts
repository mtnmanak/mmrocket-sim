// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import type { MountMotor, SavedConfig } from '../model/design.js';
import { DEFAULT_CONDITIONS, kernelSimOptions, type LaunchConditions } from '../components/LaunchPanel.js';
import { designFingerprint, isDirty, type DesignSnapshot } from './dirtyState.js';
import { LEGACY_PAD_MASS_KEY, motorIdentity, motorSetIdentity } from './hardwareMass.js';
import { MOTOR_DB, MOTOR_DB_DATE, getCatalogue, setCatalogueOverlay, type MotorDbEntry } from './motorDb.js';
import { savedConfigLabel } from '../model/design.js';
import { matchImportedMotor, mountMotorFromDb, resolveDbRow, type MotorMatchResult } from './motorMatch.js';
import { parseEng } from './exMotors.js';
import { labelMotor, listedCustomDmsMotor } from './motorLabels.testSupport.js';
import { exportOrk, importOrk, type OrkFlightConfig, type OrkMotorRef } from './orkFile.js';
import { adoptsRefPadMass, padMassSetKey } from './configSync.js';
import { toOrkMotor } from './orkExportMotors.js';
import { INITIAL_UNITS, IMPERIAL_UNITS } from '../prefs/units.js';
import {
  importedLaunch, retainedLaunchNote, importMark, openShareLink, planConfigSwitch, planImport, planNewDesign, planOrkSave,
  resolveImportMotors, starterMotorMayLand, type ImportedDesign, type ResolvedImportMotors,
} from './importApply.js';
import { createSequencer } from './latestWins.js';
import { defaultTree, motorMounts, updateNode } from '../tree/treeModel.js';
import { retireLoadoutNote } from './motorAssignment.js';
import { bundledOnlyFetchSpec, bundledSimFiles } from './thrustcurve.js';

/**
 * What an Open, a configuration switch and ✕ New put on screen (audit
 * 2026-09-22, extraction #3). These were ~370 lines of App.tsx that no test
 * could reach, and two of their rules were written twice there — the launch
 * merge and the pad-mass key — so the saved mark and the state it describes
 * could be assembled apart. Every plan here is what App applies AND what it
 * marks from.
 */

const TEXT = {
  mass: (kg: number) => `${(kg * 1000).toFixed(0)} g`,
  length: (m: number) => `${(m * 1000).toFixed(1)} mm`,
};

it('explains exactly the launch fields an open retained, excluding resets', () => {
  expect(retainedLaunchNote('rkt', DEFAULT_CONDITIONS, undefined)).toBe('The .rkt supplied neither a launch site nor a Rod length. Launch conditions keep the settings you had for the surface conditions. Check Launch conditions before flying.');
  const note = retainedLaunchNote('cdx1', { ...DEFAULT_CONDITIONS, longitudeDeg: 30 },
    { launchRodLengthM: 3, launchRodAngleDeg: 0, launchRodAimDeg: 0, launchAltitudeM: 0, temperatureC: 20, pressureHPa: null, windAverage: 0 });
  expect(note).toContain('Latitude'); expect(note).toContain('Longitude'); expect(note).toContain('Wind gusts σ');
  expect(note).not.toContain('Time step'); expect(note).not.toContain('Rod length');
  expect(retainedLaunchNote('cdx1', DEFAULT_CONDITIONS, DEFAULT_CONDITIONS)).toBeNull();
  expect(retainedLaunchNote('ork', DEFAULT_CONDITIONS, undefined)).toContain('no simulation launch conditions');
});

it.each(['ork', 'rkt', 'cdx1'] as const)('%s reports retained fields and removed winds aloft without changing the merge', format => {
  const prev: LaunchConditions = { ...DEFAULT_CONDITIONS, temperatureC: 30, pressureHPa: 900, launchAltitudeM: 1000,
    launchRodLengthM: 4, windAverage: 7, windLevels: [{ altitude: 0, speed: 7, direction: 0, standardDeviation: 0 }] };
  const note = retainedLaunchNote(format, prev, undefined);
  expect(note).toContain('winds aloft');
  expect(note).toContain('removed');
  expect(note).toContain('Check');
  const merged = importedLaunch(prev, undefined);
  for (const key of ['temperatureC', 'pressureHPa', 'launchAltitudeM', 'launchRodLengthM', 'windAverage'] as const) expect(merged[key]).toBe(prev[key]);
  expect(merged.windLevels).toBeUndefined();
  expect(retainedLaunchNote('ork', prev, DEFAULT_CONDITIONS) ?? '').not.toContain('no simulation');
});

const motor = (designation: string, motorId = `db-${designation}`): MountMotor => ({
  label: `${designation}-10`,
  spec: {
    designation, diameter: 0.029, length: 0.2, cgX: 0.1, ejectionDelay: 10,
    times: [0, 1], thrusts: [0, 0], masses: [0.2, 0.1],
  },
  meta: { label: designation, manufacturer: 'AeroTech', motorId },
  ignition: { event: 'automatic', delay: 0 },
});

const ref = (designation: string): OrkMotorRef => ({
  designation, manufacturer: 'AeroTech', diameter: 0.029, length: 0.2, delay: 10,
});

const weighingRow = (designation: string, manufacturerAbbrev: string): MotorDbEntry => ({
  motorId: `fixture-${manufacturerAbbrev}-${designation}`, designation, commonName: designation, manufacturerAbbrev,
  type: 'reload', impulseClass: designation[0]!, diameter: 29, length: 200, delays: '10',
  avgThrustN: 170, totImpulseNs: 350, burnTimeS: 2, totalWeightG: 200, propWeightG: 100, availability: 'regular',
});

/** A stage whose motor mount sits inside a pod set of TWO: the kernel flies two motors. */
const podTree = (): RocketTree => ({
  name: 'Pods',
  components: [{
    type: 'stage', id: 'st', name: 'Sustainer',
    children: [{
      type: 'bodytube', id: 'bt', length: 0.5, outerRadius: 0.03, thickness: 0.001,
      children: [{
        type: 'podset', id: 'pods', instanceCount: 2, radiusOffset: 0.05,
        children: [{
          type: 'bodytube', id: 'podtube', length: 0.3, outerRadius: 0.016, thickness: 0.001,
          children: [{
            type: 'innertube', id: 'mmt', length: 0.2, outerRadius: 0.015, thickness: 0.0005, motorMount: true,
          } as ComponentNode],
        } as ComponentNode],
      } as ComponentNode],
    } as ComponentNode],
  } as ComponentNode],
});

const config = (id: string, motors: Record<string, OrkMotorRef>, extra: Partial<OrkFlightConfig> = {}): OrkFlightConfig => ({
  id, name: id, isDefault: false, motors, deployments: {}, separations: {}, ...extra,
});

/** Every reference resolves to the catalogue motor of the same designation. */
const resolvedAll = (imported: ImportedDesign): ResolvedImportMotors => ({
  working: Object.fromEntries(Object.entries(imported.motors).map(([id, r]) => [id, { motor: motor(r.designation), note: '' }])),
  configs: Object.fromEntries((imported.configs ?? []).filter((c) => c.id !== imported.chosenConfigId)
    .map((c) => [c.id, Object.fromEntries(Object.entries(c.motors).map(([id, r]) => [id, motor(r.designation)]))])),
});

it('round r2 binds the opened configuration’s plugged evidence when both configurations use the same wording', () => {
  const tree = podTree();
  const plugged = { ...ref('Fixture motor'), delay: Infinity };
  const otherMount = { ...motorMounts(tree)[0]!, id: 'inactive-mmt' };
  const body = tree.components[0]!.children![0]!;
  body.children!.push(otherMount);
  const loaded = motor(plugged.designation);
  loaded.spec.ejectionDelay = Infinity;
  const text = 'Motor Fixture motor: plugged.';
  const note = (configId: string, mountId: string) => ({
    kind: 'I11.plugged-motor', tier: 'information' as const, text,
    pluggedMotor: { designation: plugged.designation, configId, mounts: [{ mountId }] },
  });
  const imported: ImportedDesign = {
    name: 'Plugged configurations', tree, notes: [text], chosenConfigId: 'active',
    motors: { mmt: plugged },
    configs: [config('inactive', { [otherMount.id]: plugged }), config('active', { mmt: plugged })],
    noteTiers: [note('inactive', otherMount.id), note('active', 'mmt')],
  };
  const plan = planImport(imported, { working: { mmt: { motor: loaded, note: '' } }, configs: {} },
    { launch: DEFAULT_CONDITIONS, text: TEXT });
  expect(plan.note.group.lines.filter(line => line.kind === 'I11.plugged-motor')).toEqual([{
    ...note('active', 'mmt'),
    pluggedMotor: { ...note('active', 'mmt').pluggedMotor,
      mounts: [{ mountId: 'mmt', identity: motorIdentity(loaded.meta, loaded.spec.designation) }] },
  }]);
});

it('Dec21:S1e-g3 reports the file delay for the configuration actually applied', async () => {
  const row = listedCustomDmsMotor;
  const design = defaultTree();
  const mount = motorMounts(design)[0]!;
  Object.assign(mount, { outerRadius: 0.021, thickness: 0.001 });
  const motorsFor = (delay: number) => ({ [mount.id!]: {
    designation: row.designation, manufacturer: row.manufacturerAbbrev, diameter: row.diameter / 1000, length: 0.07, delay,
  } });
  const openFile = (activeConfigId: string) => importOrk(exportOrk({ name: 'File delays', tree: design,
    activeConfigId, motors: motorsFor(activeConfigId === 'a' ? 7 : 5),
    configs: [{ id: 'a', name: 'Ordinary', isDefault: activeConfigId === 'a', motors: motorsFor(7) },
      { id: 'b', name: 'Custom', isDefault: activeConfigId === 'b', motors: motorsFor(5) }] }));
  const ctx = { launch: LAUNCH, text: TEXT };
  const resolve = (input: OrkMotorRef) => matchImportedMotor(input, { catalogue: [row],
    fetchSpec: async (_row, delay) => ({ ...motor(row.designation).spec, diameter: row.diameter / 1000, length: 0.07, ejectionDelay: delay }) });
  const imported = openFile('a');
  const opened = planImport(imported, await resolveImportMotors(imported, resolve), ctx);
  const rangeLine = { kind: 'I12.listed-custom-delay', tier: 'information',
    text: expect.stringMatching(/I175WS.*5 s.*Allowed delay: 6 to 13 s/) };
  expect(opened.note.group.lines).not.toContainEqual(rangeLine);
  expect(Object.values(opened.snapshot.mountMotors)[0]?.spec.ejectionDelay).toBe(7);
  const { tree, mountMotors, savedConfigs } = opened.snapshot;
  const switched = planConfigSwitch({ tree, mountMotors, savedConfigs, activeConfigId: imported.chosenConfigId ?? null, unmatchedRefs: {} },
    savedConfigs.find(config => config.name === 'Custom')!, TEXT);
  expect(Object.values(switched.mountMotors)[0]?.spec.ejectionDelay).toBe(5);
  expect(switched.note.group.lines).toContainEqual(rangeLine);
  const file = openFile('b');
  expect(planImport(file, await resolveImportMotors(file, resolve), ctx).note.group.lines).toContainEqual(rangeLine);
});

it('Dec21:S1e-g2 repeats the caution on an unsold delay with a switch, while 0 s flies', () => {
  const imported: ImportedDesign = { name: 'Unsold', tree: podTree(), motors: {}, notes: [], configs: [config('A', {})], chosenConfigId: 'A' };
  const { tree, savedConfigs } = planImport(imported, resolvedAll(imported), { launch: LAUNCH, text: TEXT }).snapshot;
  const loaded = motor('F25W');
  const switched = (ejectionDelay: number) => {
    const target = { ...savedConfigs[0]!, motors: { mmt: { ...loaded, fileUnsoldDelay: 7, spec: { ...loaded.spec, ejectionDelay },
      meta: { ...loaded.meta, delayPolicyMotor: { designation: 'F25W', manufacturerAbbrev: 'AeroTech', delays: '4,6,9' } } } } } as unknown as SavedConfig;
    return planConfigSwitch({ tree, mountMotors: {}, savedConfigs: [target], activeConfigId: null, unmatchedRefs: {} }, target, TEXT).note;
  };
  const isCaution = (line: { kind?: string }) => line.kind === 'I12.unsold-delay';
  expect(switched(0)).toMatchObject({ severity: 'warn' });
  expect(switched(0).group.lines.filter(isCaution)).toEqual([{ kind: 'I12.unsold-delay', tier: 'caution', text: expect.stringMatching(/7 s.*0 s/) }]);
  expect(switched(6).group.lines.filter(isCaution)).toEqual([]);
  expect(switched(6).severity).toBe('info');
  // Opening the file says it with the same weight, also when nothing else in it needs attention.
  const opened = (ejectionDelay: number) => {
    const ref: OrkMotorRef = { designation: 'F25W', manufacturer: 'AeroTech', diameter: 0.018, length: 0.07, delay: ejectionDelay };
    const file: ImportedDesign = { ...imported, configs: [config('A', { mmt: ref })], motors: { mmt: ref } };
    const row = { ...loaded, fileUnsoldDelay: 7, spec: { ...loaded.spec, ejectionDelay },
      meta: { ...loaded.meta, delayPolicyMotor: { designation: 'F25W', manufacturerAbbrev: 'AeroTech', delays: '4,6,9' } } } as MountMotor;
    return planImport(file, { ...resolvedAll(file), working: { mmt: { motor: row, note: '' } } }, { launch: LAUNCH, text: TEXT }).note;
  };
  expect(opened(0).group.lines.filter(isCaution)).toHaveLength(1);
  expect(opened(0).severity).toBe('warn');
  expect(opened(6).group.lines.filter(isCaution)).toEqual([]);
  expect(opened(6).severity).toBe('info');
});

it('A30-11 carries a runtime OOP/current pair through the import plan', async () => {
  const old = MOTOR_DB.find(m => m.availability === 'OOP' && [resolveDbRow({ designation: m.designation,
    manufacturer: m.manufacturerAbbrev, diameter: m.diameter / 1000, length: m.length / 1000, delay: 10 },
  { catalogue: MOTOR_DB }).how].filter(how => how?.motor.motorId === m.motorId)[0]?.productionAlternatives?.length)!;
  expect(old).toBeDefined();
  const input: OrkMotorRef = { designation: old.designation, manufacturer: old.manufacturerAbbrev,
    diameter: old.diameter / 1000, length: old.length / 1000, delay: 10 };
  const current = resolveDbRow(input, { catalogue: MOTOR_DB }).how!.productionAlternatives![0]!;
  const matched = await matchImportedMotor(input, { catalogue: MOTOR_DB,
    fetchSpec: async m => ({ ...motor(m.designation).spec, diameter: m.diameter / 1000, length: m.length / 1000 }) });
  expect(matched.motor?.meta.motorId).toBe(old.motorId);
  const imported: ImportedDesign = { name: old.designation, tree: podTree(), motors: { mmt: input }, notes: [] };
  const plan = planImport(imported, { working: { mmt: matched }, configs: {} }, { launch: LAUNCH, text: TEXT });
  const line = plan.note.group?.lines.find(line => line.kind === 'I12.motor-unconfirmed');
  expect(line).toMatchObject({ tier: 'caution' });
  expect(line?.text).toContain(`in-production ${current.designation}`);
});

it('keeps excluded-booster producer codes through import, session JSON and a configuration switch', () => {
  const c = config('A', {}, { stageMassNotes: ['Excluded booster adds drag and mass.'],
    stageMassNoteKinds: ['I12.booster-excluded'] });
  const imported: ImportedDesign = { name: 'Stages', tree: podTree(), motors: {}, notes: [],
    configs: [c], chosenConfigId: c.id };
  const opened = planImport(imported, resolvedAll(imported), { launch: LAUNCH, text: TEXT });
  const savedConfigs = JSON.parse(JSON.stringify(opened.snapshot.savedConfigs)) as SavedConfig[];
  const target = savedConfigs[0]!;
  const switched = planConfigSwitch({ savedConfigs, activeConfigId: null, tree: opened.snapshot.tree,
    mountMotors: {}, unmatchedRefs: {} }, target, TEXT);
  expect(switched.note.group.lines.find(n => n.text.includes('Excluded booster'))?.kind).toBe('I12.booster-excluded');
});

const LAUNCH: LaunchConditions = { ...DEFAULT_CONDITIONS, windAverage: 4 };

it.each(['ork', undefined] as const)('adds a retained-settings note to a simulation-free ORK import plan (%s)', sourceFormat => {
  const imported: ImportedDesign = { name: 'No simulation', tree: podTree(), motors: {}, notes: [], sourceFormat };
  const plan = planImport(imported, resolvedAll(imported), { launch: LAUNCH, text: TEXT });
  expect(plan.note.text).toContain('no simulation launch conditions');
  expect(plan.note.text).toContain('Those settings will be used for the next flight');
  expect(plan.note.group.lines.some(line => line.kind === 'I24.launch-retained')).toBe(true);
  expect(plan.snapshot.launch.windAverage).toBe(LAUNCH.windAverage);
});

it('omits the panel-retention note on a headless import', () => {
  const imported: ImportedDesign = { name: 'No simulation', tree: podTree(), motors: {}, notes: [], sourceFormat: 'ork' };
  const plan = planImport(imported, resolvedAll(imported), { launch: LAUNCH, text: TEXT, headless: true });
  expect(plan.note.group.lines.some(line => line.kind === 'I24.launch-retained')).toBe(false);
  expect(plan.snapshot.launch.windAverage).toBe(LAUNCH.windAverage);
});

it('protects a file loadout refusal at open and retires its displayed form', () => {
  const raw = 'Refused “motor”\n\u200b\u202e';
  const imported: ImportedDesign = { name: 'Refused', tree: podTree(), motors: {}, notes: [], sourceFormat: 'ork',
    configs: [config('A', {}, { motorLoadoutRefusal: raw })], chosenConfigId: 'A' };
  const plan = planImport(imported, resolvedAll(imported), { launch: LAUNCH, text: TEXT });
  expect(plan.note.group.lines.find(line => line.kind === 'I12.loadout-refused')?.text)
    .toBe('Flight configuration “A”. Refused “motor”[U+200B][U+202E]');
  const retired = retireLoadoutNote(plan.note, plan.snapshot.savedConfigs[0]!);
  expect(retired?.text).not.toContain('Refused “motor”');
  expect(retired?.group?.lines.some(line => line.kind === 'I12.loadout-refused')).toBe(false);
});

it.each(['no published thrust curve', 'offline fetching the curve'])('S13a-7-5 names the configuration and motor load reason: %s', async reason => {
  const bad = ref('Z1\n\u2028\u202e\u200b”');
  const imported: ImportedDesign = { name: 'Reasons', tree: podTree(), motors: { mmt: ref('C6') }, notes: [],
    configs: [config('A', { mmt: ref('C6') }), config('B', { mmt: bad })], chosenConfigId: 'A' };
  const resolved = await resolveImportMotors(imported, async r => r === bad
    ? { note: `Motor “C6” ${reason}\n\u200b\u202e` } : { motor: motor(r.designation), note: '' });
  const opened = planImport(imported, resolved, { launch: LAUNCH, text: TEXT });
  const target = JSON.parse(JSON.stringify(opened.snapshot.savedConfigs[1]!)) as SavedConfig;
  expect(target.motorLoadNotes).toEqual({ mmt: `Motor “C6” ${reason}\n\u200b\u202e` });
  target.name = 'Renamed\u202e';
  target.stageMassNotes = ['Stage “Core”\n\u200b\u202e'];
  const switched = planConfigSwitch({ savedConfigs: [target], activeConfigId: null, tree: opened.snapshot.tree,
    mountMotors: {}, unmatchedRefs: {} }, target, TEXT);
  expect(switched.note.text).toContain(reason);
  expect(switched.note.text).toContain('Flight configuration “Renamed[U+202E]” applied.');
  expect(switched.note.text).not.toContain("couldn't be matched");
  expect(switched.note.group?.lines).toHaveLength(2);
  for (const line of switched.note.group!.lines) expect(line.text).not.toMatch(/[\n\u2028\u202e\u200b]/u);
  expect(switched.note.group?.lines.at(-1)?.text).toBe('At file import: Stage “Core”[U+200B][U+202E]');
  const refused = { ...target, stageMassNotes: [], motorLoadoutRefusal: 'Refused “C6”\n\u200b\u202e' };
  const replay = planConfigSwitch({ savedConfigs: [refused], activeConfigId: null, tree: opened.snapshot.tree,
    mountMotors: {}, unmatchedRefs: {} }, refused, TEXT);
  expect(replay.note.text).toContain('Flight configuration “Renamed[U+202E]” applied.');
  expect(replay.note.group?.lines.at(-1)).toMatchObject({
    kind: 'I12.loadout-refused',
    text: 'Flight configuration “Renamed[U+202E]” applied. Refused “C6”[U+200B][U+202E]',
  });
  expect(retireLoadoutNote(replay.note, refused)).toMatchObject({
    severity: 'info', text: 'Flight configuration “Renamed[U+202E]” applied.',
    group: { lines: [{ kind: 'config-applied', tier: 'information', text: 'Flight configuration “Renamed[U+202E]” applied.' }] },
  });
});

it.each([INITIAL_UNITS, { ...IMPERIAL_UNITS, length: 'ft' }])('R12 uses selected units for an absolute position resolved beyond bounds (%j)', units => {
  const imported: ImportedDesign = { name: 'Absolute', motors: {}, notes: [], tree: { components: [{ type: 'stage', children: [
    { type: 'bodytube', id: 'a', length: 20 },
    { type: 'bodytube', id: 'b', length: 1, children: [
      { type: 'masscomponent', id: 'absolute', position: { method: 'absolute', offset: -1000 } },
    ] },
  ] }] } };
  const plan = planImport(imported, { working: {}, configs: {} }, { launch: LAUNCH, text: TEXT, units });
  expect(plan.note.text).toContain(units.length === 'mm' ? '-1000000 mm (-39370.1 in)' : '-3280.84 ft (-1000000 mm)');
  expect(plan.snapshot.tree.components[0]!.children![1]!.children![0]!.position!.offset).toBe(-1000);
});

describe('importedLaunch — THE launch merge', () => {
  it('applies every field the file carried, explicit nulls included, and keeps the rest', () => {
    const prev: LaunchConditions = { ...DEFAULT_CONDITIONS, windAverage: 4, temperatureC: 27 };
    const next = importedLaunch(prev, { launchRodAngleDeg: 5, temperatureC: null });
    expect(next.windAverage).toBe(4);
    expect(next.launchRodAngleDeg).toBe(5);
    expect(next.temperatureC).toBeNull();
  });

  it('always assigns the time step: a file without one goes back to the default', () => {
    const prev = { ...DEFAULT_CONDITIONS, timeStepS: 0.01 };
    expect(importedLaunch(prev, {}).timeStepS).toBeUndefined();
    expect(importedLaunch(prev, undefined).timeStepS).toBeUndefined();
    expect(importedLaunch(prev, { timeStepS: 0.02 }).timeStepS).toBe(0.02);
  });
});

describe('resolveImportMotors — the awaits of an open', () => {
  it.each(['__proto__', 'constructor', 'toString'])('keeps motor and configuration maps at own id %s', async id => {
    const refs = Object.fromEntries([[id, ref('H100')]]);
    const imported: ImportedDesign = { name: 'x', tree: podTree(), notes: [], motors: refs,
      configs: [config(id, refs)] };
    const out = await resolveImportMotors(imported, async () => ({ motor: motor('H100'), note: '' }));
    expect(Object.hasOwn(out.working, id)).toBe(true);
    expect(Object.hasOwn(out.configs, id)).toBe(true);
    expect(Object.hasOwn(out.configs[id]!, id)).toBe(true);
    expect(Object.hasOwn(out.configResults!, id)).toBe(true);
  });
  it.each(['working', 'config'] as const)('revisits an earlier %s match after a later mount installs a catalogue change', async where => {
    setCatalogueOverlay(null);
    const original = MOTOR_DB[0]!;
    const changed = { ...original, propInfo: 'updated propellant', length: original.length + 10 };
    const reference: OrkMotorRef = { designation: original.designation, manufacturer: original.manufacturerAbbrev,
      diameter: original.diameter / 1000, length: original.length / 1000, delay: 5 };
    const refs = { first: reference, second: reference, ex: { ...reference, exMotorId: 'ex:test' } };
    const imported: ImportedDesign = { name: 'two mounts', tree: podTree(), notes: [],
      motors: where === 'working' ? refs : {}, configs: where === 'config' ? [config('B', refs)] : [] };
    const match = vi.fn(async (r: OrkMotorRef): Promise<MotorMatchResult> => {
      const row = getCatalogue().find(m => m.motorId === original.motorId)!;
      if (match.mock.calls.length === 2) {
        await Promise.resolve();
        setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(), liveCount: MOTOR_DB.length,
          added: [], changed: [{ motorId: original.motorId, before: original, after: changed, fields: ['length', 'propInfo'] }], removed: [], rejected: [] });
      }
      return { note: row.propInfo ?? '', motor: mountMotorFromDb(row, { ...motor(row.designation).spec, length: row.length / 1000 }, r.delay,
        { event: 'automatic', delay: 0 }) };
    });
    try {
      const out = await resolveImportMotors(imported, match);
      const results = where === 'working' ? out.working : out.configResults!.B!;
      for (const id of ['first', 'second']) {
        expect(results[id]!.motor!.meta.propellant).toBe(changed.propInfo);
        expect(results[id]!.motor!.spec.length).toBeCloseTo(changed.length / 1000, 12);
        if (where === 'config') expect(out.configs.B![id]).toBe(results[id]!.motor);
      }
      expect(match.mock.calls.filter(([r]) => r.exMotorId !== undefined)).toHaveLength(1);
      expect(match).toHaveBeenCalledTimes(5);
    } finally { setCatalogueOverlay(null); }
  });

  it('fingerprints the digest-selected row when a later mount changes the catalogue', async () => {
    let original = MOTOR_DB[0]!;
    let digest: string | undefined;
    for (const row of MOTOR_DB) {
      digest = (await bundledSimFiles(row.motorId)).flatMap(f => f.digests ?? [])[0];
      if (digest) { original = row; break; }
    }
    expect(digest).toBeDefined();
    const owner = { ...original, manufacturerAbbrev: 'AeroTech', designation: 'HP-C999MOT', commonName: 'C999MOT' };
    const raw = { ...owner, motorId: 'mot:fingerprint:raw', designation: 'C999MOT' };
    const other = { ...owner, designation: 'D999MOT', commonName: 'D999MOT' };
    const install = (after: typeof owner) => setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE,
      fetchedAt: new Date().toISOString(), liveCount: MOTOR_DB.length + 1, added: [raw], removed: [], rejected: [],
      changed: [{ motorId: original.motorId, before: original, after, fields: ['designation', 'commonName', 'manufacturerAbbrev'] }] });
    const reference: OrkMotorRef = { designation: raw.designation, manufacturer: raw.manufacturerAbbrev,
      diameter: raw.diameter / 1000, length: raw.length / 1000, delay: 5, digest };
    const imported: ImportedDesign = { name: 'digest rows', tree: podTree(), notes: [], motors: { first: reference, second: reference } };
    const match = vi.fn(async (r: OrkMotorRef) => {
      const result = await matchImportedMotor(r, { exMotors: [], fetchSpec: async m => motor(m.designation).spec });
      if (match.mock.calls.length === 2) install(other);
      return result;
    });
    try {
      install(owner);
      const out = await resolveImportMotors(imported, match);
      expect(out.working.first!.motor?.meta.motorId).toBe(raw.motorId);
      expect(out.working.second!.motor?.meta.motorId).toBe(raw.motorId);
      expect(match).toHaveBeenCalledTimes(4);
    } finally { setCatalogueOverlay(null); }
  });

  it('matches the applied set once and every OTHER configuration after it, in file order', async () => {
    const imported: ImportedDesign = {
      name: 'x', tree: podTree(), notes: [], motors: { mmt: ref('H100') },
      configs: [config('A', { mmt: ref('H100') }), config('B', { mmt: ref('I200') })],
      chosenConfigId: 'A',
    };
    const seen: string[] = [];
    const match = vi.fn(async (r: OrkMotorRef): Promise<MotorMatchResult> => {
      seen.push(r.designation);
      return { motor: motor(r.designation), note: '' };
    });
    const out = await resolveImportMotors(imported, match);
    // The applied configuration is not fetched a second time.
    expect(seen).toEqual(['H100', 'I200']);
    expect(Object.keys(out.configs)).toEqual(['B']);
    expect(out.configs['B']!['mmt']!.spec.designation).toBe('I200');
  });
});

describe('planImport — one plan, applied and marked', () => {
  // audit 2026-10-11, S7c-1: retained settings are information, not motor trouble.
  it.each(['rkt', 'cdx1'] as const)('%s keeps a clean motor match informational but warns for an unmatched motor', (sourceFormat) => {
    const imported: ImportedDesign = { name: 'x', tree: podTree(), notes: [], sourceFormat, motors: { mmt: ref('H100') } };
    const clean = planImport(imported, resolvedAll(imported), { launch: LAUNCH, text: TEXT });
    expect(clean.note.text).toContain(retainedLaunchNote(sourceFormat, LAUNCH, undefined));
    expect(clean.note.severity).toBe('info');
    const unmatched = planImport(imported, {
      working: { mmt: { note: 'Motor H100 is not in the motor database.' } }, configs: {},
    }, { launch: LAUNCH, text: TEXT });
    expect(unmatched.note.severity).toBe('warn');
    expect(unmatched.unmatchedRefs.mmt?.designation).toBe('H100');
  });

  it('O4 shows matching EX library info once without a length-only caution', async () => {
    const ex = parseEng('F67 28.6 127 6 0.043 0.112 Enerjet\n0 0\n0.1 80\n1 0')[0]!;
    const reference = { ...ref('F67'), manufacturer: 'Enerjet', diameter: 0.0286, length: 0.127 };
    const imported: ImportedDesign = { name: 'EX open', tree: podTree(), notes: [], motors: { mmt: reference, second: reference } };
    const resolved = await resolveImportMotors(imported, r => matchImportedMotor(r, { catalogue: [], exMotors: [ex] }));
    const plan = planImport(imported, resolved, { launch: LAUNCH, text: TEXT });
    expect(plan.note.text.split('\n')).toEqual(['Loaded “EX open”.',
      retainedLaunchNote('ork', LAUNCH, undefined),
      'Motor “F67” (2 mounts): loaded as your imported EX motor Enerjet F67 — the motor database has no Enerjet F67.']);
    expect(plan.note.severity).toBe('info');
    expect(plan.snapshot.mountMotors.mmt!.openNote).toBeUndefined();
  });

  it('S7a-4 cautions when the EX is too short and no motor loads', async () => {
    const ex = parseEng('F67 28.6 127 6 0.043 0.112 Enerjet\n0 0\n0.1 80\n1 0')[0]!;
    const reference = { ...ref('F67'), manufacturer: 'Enerjet', diameter: 0.0286, length: 0.2 };
    const imported: ImportedDesign = { name: 'EX open', tree: podTree(), notes: [], motors: { mmt: reference } };
    const resolved = await resolveImportMotors(imported, r => matchImportedMotor(r, { catalogue: [], exMotors: [ex] }));
    const plan = planImport(imported, resolved, { launch: LAUNCH, text: TEXT });
    expect(plan.snapshot.mountMotors.mmt).toBeUndefined();
    expect(plan.unmatchedRefs.mmt).toBe(reference);
    expect(plan.note.severity).toBe('warn');
    expect(plan.note.group.lines).toContainEqual(expect.objectContaining({ kind: 'I12.motor-not-loaded', tier: 'caution' }));
  });

  it('names structural repairs in the import notice', () => {
    const tree = podTree();
    tree.components[0]!.children!.push(null as unknown as ComponentNode);
    const imported: ImportedDesign = { name: 'Damaged', tree, notes: ['Reader note'], motors: {} };
    const plan = planImport(imported, resolvedAll(imported), { launch: LAUNCH, text: TEXT });
    expect(plan.note.text.split('\n')).toEqual([
      'Loaded “Damaged”.', 'Reader note', 'A component that could not be read was removed.',
      retainedLaunchNote('ork', LAUNCH, undefined),
    ]);
    expect(plan.snapshot.tree.components[0]!.children).toHaveLength(1);
    expect(imported.notes).toEqual(['Reader note']);
    expect(tree.components[0]!.children).toHaveLength(2);
  });

  it('marks exactly what it writes, so a fresh file reads clean', () => {
    const imported: ImportedDesign = {
      name: 'x', tree: podTree(), notes: ['from the reader'], motors: { mmt: ref('H100') },
      launch: { windAverage: 9 },
      measured: { massKg: 1.2, cgM: 0.3 },
    };
    const plan = planImport(imported, resolvedAll(imported), { launch: LAUNCH, text: TEXT });
    expect(importMark(plan)).toBe(designFingerprint(plan.snapshot));
    expect(isDirty(designFingerprint(plan.snapshot), importMark(plan), false)).toBe(false);
    // The launch in the snapshot is THE merge rule's, from the launch handed in.
    expect(plan.snapshot.launch).toEqual(importedLaunch(LAUNCH, imported.launch));
    expect(plan.snapshot.measured).toEqual({ massKg: 1.2, cgM: 0.3 });
    expect(plan.snapshot.maxMotorLengthByStage).toBeUndefined();
    expect(plan.note.severity).toBe('info');
    expect(plan.note.text.split('\n')[0]).toBe('Loaded “x”.');
  });

  it('keeps an unmatched reference whole, says so, and reads as a warning', () => {
    const imported: ImportedDesign = { name: 'x', tree: podTree(), notes: [], motors: { mmt: ref('Z9999') } };
    const plan = planImport(imported, {
      working: { mmt: { note: 'Motor “Z9999” is not in the motor database.' } }, configs: {},
    }, { launch: LAUNCH, text: TEXT });
    expect(plan.snapshot.mountMotors).toEqual({});
    expect(plan.unmatchedRefs['mmt']!.designation).toBe('Z9999');
    expect(plan.note.severity).toBe('warn');
    expect(plan.note.text).toContain('Z9999');
  });

  it('keeps a LOADED motor\'s match note out of the import note', () => {
    // Only a motor that did not load is news here: the vitals strip and the
    // Motors tab show a loaded one live, and this note is never rewritten.
    const imported: ImportedDesign = { name: 'x', tree: podTree(), notes: [], motors: { mmt: ref('H100') } };
    const plan = planImport(imported, {
      working: { mmt: { motor: motor('H100'), note: 'Motor “H100” loaded from the motor database.' } }, configs: {},
    }, { launch: LAUNCH, text: TEXT });
    expect(plan.snapshot.mountMotors['mmt']).toBeDefined();
    expect(plan.note.text).not.toContain('loaded from the motor database');
    expect(plan.note.severity).toBe('info');
  });

  /**
   * A motor that loaded without the file confirming it (review of audit
   * 2026-09-23): the open says so, as a warning, in a sentence about the open
   * — while a confirmed one still adds nothing, the Big Dog rule.
   */
  it('says what an unconfirmed motor opened on, and reads as a warning', () => {
    const imported: ImportedDesign = { name: 'x', tree: podTree(), notes: [], motors: { mmt: ref('K1075-SK') } };
    const said = 'Motor “K1075-SK”: the file names Cesaroni Technology Inc., but it opened on AMW 2245K1075-P.';
    const plan = planImport(imported, {
      working: { mmt: { motor: motor('2245K1075-P'), note: 'Motor: AMW 2245K1075-P-P (loaded from the motor database).', openNote: said } },
      configs: {},
    }, { launch: LAUNCH, text: TEXT });
    expect(plan.snapshot.mountMotors['mmt']!.spec.designation).toBe('2245K1075-P');
    expect(plan.note.text.split('\n')).toEqual(['Loaded “x”.', said, retainedLaunchNote('ork', LAUNCH, undefined)]);
    expect(plan.note.severity).toBe('warn');
    // The success line itself still never goes in.
    expect(plan.note.text).not.toContain('loaded from the motor database');
  });

  /**
   * Second review of the audit. The open said it only for the configuration it
   * showed: switching to another loaded that configuration's unconfirmed motors
   * with “applied — now live” and nothing else, and in most affected files the
   * sentence was never on screen at all. And a cluster built as separate mounts
   * said the same three sentences once per mount (PELTZER_Swarm_JR.rkt, twelve).
   */
  const twoMounts = (): RocketTree => ({
    name: 'Swarm',
    components: [{
      type: 'stage', id: 's1', name: 'Sustainer', children: [{
        type: 'bodytube', id: 'b1', length: 0.4, outerRadius: 0.03, thickness: 0.001, children: [
          { type: 'innertube', id: 'm1', length: 0.2, outerRadius: 0.0155, thickness: 0.0005, motorMount: true } as ComponentNode,
          { type: 'innertube', id: 'm2', length: 0.2, outerRadius: 0.0155, thickness: 0.0005, motorMount: true } as ComponentNode,
        ],
      } as ComponentNode],
    } as ComponentNode],
  });
  it('Dec21:S7c-2 says a stale pad weighing was restored without claiming it is live', () => {
    const tree = twoMounts();
    const weighed = { m1: motor('Primary'), m2: motor('Original') };
    const motors = { m1: { ...weighed.m1, padMassKg: 1, padMassWeighedWith: padMassSetKey(tree, weighed) }, m2: motor('Replacement') };
    const cfg = { id: 'weighed', name: 'Weighed', isDefault: false, motors };
    const plan = planConfigSwitch({ savedConfigs: [cfg], activeConfigId: null, mountMotors: {}, unmatchedRefs: {}, tree }, cfg, TEXT);
    expect(plan.mountMotors.m1?.padMassKg).toBe(1);
    expect(plan.note.text).toContain('Its stored pad weighing was restored.');
    expect(plan.note.text).not.toContain('weighed pad mass are now live');
  });
  describe('an unconfirmed motor in a cluster, and in a configuration the open does not show', () => {
    const said = 'Motor “F32”: the file names Quest, but it loaded as AeroTech F32T (24 mm, 64.4 Ns, Blue Thunder).';
    const unconfirmed = (): MountMotor => ({ ...motor('F32T'), openNote: said });
    const imported = (chosen: string): ImportedDesign => ({
      name: 'x', tree: twoMounts(), notes: [],
      motors: chosen === 'A' ? { m1: ref('F32'), m2: ref('F32') } : { m1: ref('H100'), m2: ref('H100') },
      configs: [config('A', { m1: ref('F32'), m2: ref('F32') }), config('B', { m1: ref('H100'), m2: ref('H100') })],
      chosenConfigId: chosen,
    });

    it('says it once at the open, with the number of mounts', () => {
      const plan = planImport(imported('A'), {
        working: { m1: { motor: unconfirmed(), note: '', openNote: said }, m2: { motor: unconfirmed(), note: '', openNote: said } },
        configs: { B: { m1: motor('H100'), m2: motor('H100') } },
      }, { launch: LAUNCH, text: TEXT });
      expect(plan.note.text.split('\n')).toEqual(['Loaded “x”.',
        'Motor “F32” (2 mounts): the file names Quest, but it loaded as AeroTech F32T (24 mm, 64.4 Ns, Blue Thunder).',
        retainedLaunchNote('ork', LAUNCH, undefined)]);
      expect(plan.note.severity).toBe('warn');
    });

    it('says it again when its configuration is applied, and not once the motor is replaced', () => {
      // The file opens on B; A's F32s are the unconfirmed ones, matched in the
      // same pass (matchImportedMotor puts the sentence on the motor).
      const plan = planImport(imported('B'), {
        working: { m1: { motor: motor('H100'), note: '' }, m2: { motor: motor('H100'), note: '' } },
        configs: { A: { m1: unconfirmed(), m2: unconfirmed() } },
      }, { launch: LAUNCH, text: TEXT });
      expect(plan.note.text.split('\n')).toEqual(['Loaded “x”.', retainedLaunchNote('ork', LAUNCH, undefined)]);
      const [A, B] = plan.snapshot.savedConfigs;
      const state = {
        savedConfigs: plan.snapshot.savedConfigs, activeConfigId: 'B', mountMotors: plan.snapshot.mountMotors,
        unmatchedRefs: {}, tree: plan.snapshot.tree,
      };
      const toA = planConfigSwitch(state, A!, TEXT);
      expect(toA.note).toEqual({
        text: 'Flight configuration “A” applied — its motors and recovery settings are now live.\n'
          + 'Motor “F32” (2 mounts): the file names Quest, but it loaded as AeroTech F32T (24 mm, 64.4 Ns, Blue Thunder).',
        severity: 'warn',
        // NOTES-2: the same lines, each with its tier — the substituted motor is Caution.
        group: { lines: [
          { kind: 'config-applied', tier: 'information', text: 'Flight configuration “A” applied — its motors and recovery settings are now live.' },
          { kind: 'I12.motor-unconfirmed', tier: 'caution',
            text: 'Motor “F32” (2 mounts): the file names Quest, but it loaded as AeroTech F32T (24 mm, 64.4 Ns, Blue Thunder).' },
        ] },
      });
      // The user loads another motor on one mount: its sentence goes with it.
      const edited = { ...toA.mountMotors, m1: motor('F32T') };
      const toB = planConfigSwitch({ ...state, savedConfigs: toA.savedConfigs, activeConfigId: 'A', mountMotors: edited, tree: toA.tree }, B!, TEXT);
      const backToA = planConfigSwitch({
        ...state, savedConfigs: toB.savedConfigs, activeConfigId: 'B', mountMotors: toB.mountMotors, tree: toB.tree,
      }, toB.savedConfigs[0]!, TEXT);
      expect(backToA.note.text.split('\n')[1]).toBe(said);
      expect(backToA.note.severity).toBe('warn');
    });
  });

  it('clears the previous rocket’s measured figures when the file carries none', () => {
    const imported: ImportedDesign = { name: 'x', tree: podTree(), notes: [], motors: {} };
    const plan = planImport(imported, resolvedAll(imported), { launch: LAUNCH, text: TEXT });
    expect(plan.snapshot.measured).toEqual({ massKg: null, cgM: null });
  });

  /**
   * THE pad-mass key rule, once. The set on screen is keyed by
   * configSync.padMassSetKey; an imported pad mass must be stored under the
   * same key or hardwareMass reads it as weighed with a different set the
   * moment the file opens. A pod set of two is the case that rule is for: the
   * kernel flies two motors from one mount, where the mount's cluster says one.
   */
  it('keys an imported pad mass by the rule the set on screen is keyed by', () => {
    const imported: ImportedDesign = {
      name: 'x', tree: podTree(), notes: [], motors: { mmt: ref('H100') },
      configs: [config('A', { mmt: ref('H100') }, { padMassKg: 1.5 })],
      chosenConfigId: 'A',
    };
    const plan = planImport(imported, resolvedAll(imported), { launch: LAUNCH, text: TEXT });
    const rec = plan.snapshot.mountMotors['mmt']!;
    expect(rec.padMassKg).toBe(1.5);
    expect(rec.padMassWeighedWith).toBe(padMassSetKey(plan.snapshot.tree, plan.snapshot.mountMotors));
    expect(rec.padMassWeighedWith).toBe(motorSetIdentity([['mmt', motorIdentity(rec.meta, 'H100'), 2]]));
    // The configuration's own record carries the same value and key.
    expect(plan.snapshot.savedConfigs[0]!.motors['mmt']).toEqual(rec);
  });

  async function openWeighedQJet(motorId: string, manufacturer: string) {
    const row = MOTOR_DB.find(m => m.motorId === motorId)!;
    expect(row.manufacturerAbbrev).toBe('Quest');
    const digest = (await bundledSimFiles(motorId)).flatMap(file => file.digests ?? [])[0]!;
    expect(digest).toBeTruthy();
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const padMassKg = 1.5;
    const imported = importOrk(exportOrk({ name: 'Weighed Q-Jet', tree, motors: { [mount]: {
      designation: row.designation, manufacturer, diameter: row.diameter / 1000, length: row.length / 1000,
      delay: 7, type: 'single', digest, padMassKg,
    } } }));
    const resolved = await resolveImportMotors(imported, input => matchImportedMotor(input, {
      catalogue: MOTOR_DB, fetchSpec: bundledOnlyFetchSpec, exMotors: [],
    }));
    const [mountId, match] = Object.entries(resolved.working)[0]!;
    expect(match.motor?.meta.motorId).toBe(motorId);
    const plan = planImport(imported, resolved, { launch: LAUNCH, text: TEXT });
    return { imported, match, plan, mountId, padMassKg, digest };
  }

  it.each([
    ['60159ce4b94d0e00040a8402', 'AeroTech'], ['60159ce4b94d0e00040a8402', 'Quest'],
    ['60159d7db94d0e00040a8404', 'AeroTech'], ['60159d7db94d0e00040a8404', 'Quest'],
  ])('keeps the weighed pad mass and digest for Q-Jet %s saved as %s', async (motorId, manufacturer) => {
    const { imported, match, plan, mountId, padMassKg, digest } = await openWeighedQJet(motorId, manufacturer);
    expect(match.otherMaker).toBeUndefined();
    const loaded = plan.snapshot.mountMotors[mountId]!;
    expect(loaded.padMassKg).toBe(padMassKg);
    expect(loaded.padMassWeighedWith).toBe(padMassSetKey(plan.snapshot.tree, plan.snapshot.mountMotors));
    expect(adoptsRefPadMass({ ...imported.motors[mountId]!, padMassKg }, loaded)).toBe(padMassKg);
    expect(plan.note.text).not.toContain('Re-weigh');
    const saved = exportOrk({ name: imported.name, tree: plan.snapshot.tree,
      motors: { [mountId]: toOrkMotor(loaded, undefined, () => []) } });
    const reopened = importOrk(saved);
    expect(Object.values(reopened.motors)[0]).toMatchObject({ manufacturer, motorType: 'single', digest });
    expect(reopened.configs[0]?.padMassKg).toBe(padMassKg);
  });

  it('attributes a dropped Q-Jet weighing to the ambiguous file maker', async () => {
    const { plan, mountId } = await openWeighedQJet('60159ce4b94d0e00040a8402', 'A');
    expect(plan.snapshot.mountMotors[mountId]?.padMassKg).toBeUndefined();
    expect(plan.note.text).toContain('because the file’s maker name “A” can mean more than one manufacturer');
  });

  it('keys a pad mass on a half-loaded set with the unmatched sentinel, and the v0.116 form legacy', () => {
    const imported: ImportedDesign = {
      name: 'x', tree: podTree(), notes: [], motors: { mmt: ref('H100') },
      configs: [config('A', { mmt: ref('H100') }, { padMassKg: 1.5, padMassLegacy: true })],
      chosenConfigId: 'A',
    };
    const legacy = planImport(imported, resolvedAll(imported), { launch: LAUNCH, text: TEXT });
    expect(legacy.snapshot.mountMotors['mmt']!.padMassWeighedWith).toBe(LEGACY_PAD_MASS_KEY);

    const unmatched = planImport({ ...imported, configs: [config('A', { mmt: ref('Z1') }, { padMassKg: 1.5 })], motors: { mmt: ref('Z1') } },
      { working: { mmt: { note: 'no Z1' } }, configs: {} }, { launch: LAUNCH, text: TEXT });
    // No record to carry it: the value stays on the reference so Save writes it back.
    expect(unmatched.unmatchedRefs['mmt']!.padMassKg).toBe(1.5);
    expect(unmatched.note.text).toContain('could not be loaded');
  });

  it.each([true, false])('does not adopt a weighing after an other-maker match (active configuration: %s)', active => {
    const named = { ...ref('H100'), manufacturer: 'Loki' };
    const motors = { m1: ref('H100'), m2: named };
    const original = motor('H100');
    const alternate = motor('H100', 'substitute');
    const offered = { motor: alternate, note: '', otherMaker: { ref: named, candidates: [] } };
    const imported: ImportedDesign = {
      name: 'x', tree: twoMounts(), notes: [], motors: active ? motors : { m1: motors.m1 },
      configs: [config('A', motors, { padMassKg: 1.5 }), config('B', { m1: motors.m1 })],
      chosenConfigId: active ? 'A' : 'B',
    };
    const plan = planImport(imported, {
      working: active ? { m1: { motor: original, note: '' }, m2: offered } : { m1: { motor: original, note: '' } },
      configs: active ? { B: { m1: original } } : { A: { m1: original, m2: alternate } },
      configResults: active ? {} : { A: { m1: { motor: original, note: '' }, m2: offered } },
    }, { launch: LAUNCH, text: TEXT });
    const saved = plan.snapshot.savedConfigs.find(cfg => cfg.id === 'A')!;
    expect(saved.motors.m2).toBe(alternate);
    expect(saved.motors.m1!.padMassKg).toBeUndefined();
    expect(plan.note.text).toContain('Re-weigh');
    if (active) expect(plan.snapshot.mountMotors.m1!.padMassKg).toBeUndefined();
  });

  it.each([
    { designation: 'I170S', maker: 'Kosdon', loadedMaker: 'KBA', reason: 'because a different motor loaded for Kosdon I170S' },
    { designation: 'I170S', maker: 'Kosdon by AeroTech', loadedMaker: 'KBA', reason: 'because the file’s maker name “Kosdon by AeroTech” can mean more than one manufacturer' },
    { designation: 'I170S', maker: 'KBA', loadedMaker: 'KBA' },
    { designation: 'C6', maker: 'Estes', loadedMaker: 'Estes' },
    // The old writer's sentinel names no maker: kept, as in v0.231 (V232B r3 HIGH).
    { designation: 'C6', maker: 'custom', loadedMaker: 'Estes' },
    // The matcher settles spelling and a missing size; the weighing gate asks only about the maker (closure HIGH).
    { designation: 'C6', fileDesignation: 'C-6', maker: 'Estes', loadedMaker: 'Estes' },
    { designation: 'C6', maker: 'Estes', loadedMaker: 'Estes', noDiameter: true },
    // A size the file left out is not a conflict: the reason is still the ambiguous maker.
    { designation: 'I170S', maker: 'Kosdon by AeroTech', loadedMaker: 'KBA', noDiameter: true,
      reason: 'because the file’s maker name “Kosdon by AeroTech” can mean more than one manufacturer' },
    // An ambiguous maker that ALSO fails on size is a different motor, not an ambiguous name.
    { designation: 'I170S', maker: 'Kosdon by AeroTech', loadedMaker: 'KBA', lengthOffsetMm: 20,
      reason: 'because a different motor loaded for Kosdon by AeroTech I170S' },
  ])('applies the weighing identity rule to a real $maker $designation match', async ({ designation, maker, loadedMaker, reason, lengthOffsetMm, fileDesignation, noDiameter }) => {
    const row = weighingRow(designation, loadedMaker);
    const named = { ...ref(fileDesignation ?? designation), manufacturer: maker, diameter: noDiameter ? 0 : row.diameter / 1000,
      length: (row.length + (lengthOffsetMm ?? 0)) / 1000 };
    const motors = { mmt: named };
    const imported: ImportedDesign = { name: 'x', tree: podTree(), notes: [], motors,
      configs: [config('A', motors, { padMassKg: 1.5 })], chosenConfigId: 'A' };
    const resolved = await resolveImportMotors(imported, input => matchImportedMotor(input, {
      catalogue: [row],
      fetchSpec: async (entry, ejectionDelay) => ({ ...motor(entry.designation).spec,
        diameter: entry.diameter / 1000, length: entry.length / 1000, ejectionDelay }),
    }));
    expect(resolved.working.mmt?.motor?.meta.motorId).toBe(row.motorId);
    expect(resolved.working.mmt?.otherMaker).toBeUndefined();
    const plan = planImport(imported, resolved, { launch: LAUNCH, text: TEXT });
    const loaded = plan.snapshot.mountMotors.mmt!;
    expect(loaded.meta.manufacturer).toBe(loadedMaker);
    if (!reason) {
      expect(loaded.padMassKg).toBe(1.5);
      expect(loaded.padMassWeighedWith).toBe(padMassSetKey(plan.snapshot.tree, plan.snapshot.mountMotors));
      expect(plan.note.text).not.toContain('Re-weigh');
    } else {
      expect(loaded.padMassKg).toBeUndefined();
      expect(loaded.padMassWeighedWith).toBeUndefined();
      expect(plan.note.text).toContain(reason);
      expect(plan.note.text).toContain('Re-weigh');
    }
  });

  it.each([
    { fileMaker: 'Enerjet', loadedMaker: 'Enerjet', kept: true },
    { fileMaker: 'Estes', loadedMaker: 'Enerjet', kept: false },
    // A maker name in a script the catalogue normaliser drops entirely (closure re-check 2).
    { fileMaker: '火箭社', loadedMaker: '火箭社', kept: true },
  ])('keeps a weighing on a local EX motor only for the file’s maker ($fileMaker -> $loadedMaker; closure re-check)', ({ fileMaker, loadedMaker, kept }) => {
    const named = { ...ref('F67'), manufacturer: fileMaker };
    const imported: ImportedDesign = { name: 'x', tree: podTree(), notes: [], motors: { mmt: named },
      configs: [config('A', { mmt: named }, { padMassKg: 1.5 })], chosenConfigId: 'A' };
    // As the matcher loads a library motor: maker 'EX', the real maker only in the library record.
    const library = JSON.stringify([{ motorId: 'ex:local-1', designation: 'F67', realManufacturer: loadedMaker, delays: '6', samples: [] }]);
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'online-openrocket.ex-motors.v1' ? library : null });
    const base = motor('F67', 'ex:local-1');
    const ex: MountMotor = { ...base, meta: { ...base.meta, manufacturer: 'EX', exMotorId: 'ex:local-1' } };
    const plan = planImport(imported, { working: { mmt: { motor: ex, note: '' } }, configs: {} }, { launch: LAUNCH, text: TEXT });
    vi.unstubAllGlobals();
    const loaded = plan.snapshot.mountMotors.mmt!;
    if (kept) {
      expect(loaded.padMassKg).toBe(1.5);
      expect(plan.note.text).not.toContain('Re-weigh');
    } else {
      expect(loaded.padMassKg).toBeUndefined();
      expect(plan.note.text).toContain('Re-weigh');
    }
  });

  it.each([
    { definitionMaker: 'Estes', libraryMaker: undefined, kept: false },
    { definitionMaker: 'Enerjet', libraryMaker: 'Estes', kept: true },
  ])('reads a local EX motor’s maker from its loaded definition first ($definitionMaker; library $libraryMaker)', ({ definitionMaker, libraryMaker, kept }) => {
    const named = { ...ref('F67'), manufacturer: 'Enerjet' };
    const imported: ImportedDesign = { name: 'x', tree: podTree(), notes: [], motors: { mmt: named },
      configs: [config('A', { mmt: named }, { padMassKg: 1.5 })], chosenConfigId: 'A' };
    const library = libraryMaker ? JSON.stringify([{ motorId: 'ex:local-1', designation: 'F67', realManufacturer: libraryMaker,
      delays: '6', samples: [] }]) : null;
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'online-openrocket.ex-motors.v1' ? library : null });
    const base = motor('F67', 'ex:local-1');
    const ex: MountMotor = { ...base,
      spec: { ...base.spec, exDefinition: { motorId: 'ex:local-1', designation: 'F67', realManufacturer: definitionMaker } } as MountMotor['spec'],
      meta: { ...base.meta, manufacturer: 'EX', exMotorId: 'ex:local-1' } };
    try {
      const plan = planImport(imported, { working: { mmt: { motor: ex, note: '' } }, configs: {} }, { launch: LAUNCH, text: TEXT });
      expect(plan.snapshot.mountMotors.mmt!.padMassKg).toBe(kept ? 1.5 : undefined);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('ignores invalid pad mass without a substitution caution (audit row 522)', () => {
    const plan = (extra: Partial<OrkFlightConfig>) => {
      const imported: ImportedDesign = {
        name: 'x', tree: podTree(), notes: [], motors: { mmt: ref('H100') },
        configs: [config('A', { mmt: ref('H100') }, extra)], chosenConfigId: 'A',
      };
      return planImport(imported, resolvedAll(imported), { launch: LAUNCH, text: TEXT });
    };
    const without = plan({});
    for (const bad of [NaN, Infinity, 0, -1]) {
      const got = plan({ padMassKg: bad });
      expect(got.snapshot.mountMotors['mmt'], String(bad)).toEqual(without.snapshot.mountMotors['mmt']);
      expect(got.snapshot.mountMotors['mmt']!.padMassKg, String(bad)).toBeUndefined();
      expect(got.note.text, String(bad)).toBe(without.note.text);
    }
  });
});

describe('planConfigSwitch — one switch, applied and noted', () => {
  it.each(['override', 'default'])('r3 seeds stated nozzles with resolved %s ignition', source => {
    const next = tree();
    const target: SavedConfig = { ...B, ignitions: source === 'override' ? { m2: { event: 'never', delay: 0 } } : undefined };
    if (source === 'default') Object.assign(next, { ignitionDefaults: { m2: { event: 'never', delay: 0 } } });
    const plan = planConfigSwitch({ savedConfigs: [target], activeConfigId: null,
      mountMotors: {}, unmatchedRefs: {}, tree: next }, target, TEXT);
    expect(plan.nozzleStated).toMatchObject([{ stageId: 's2', motors: [] }]);
  });
  const tree = (): RocketTree => ({
    name: 'two',
    components: [
      { type: 'stage', id: 's1', name: 'Sustainer', children: [
        { type: 'bodytube', id: 'b1', length: 0.4, outerRadius: 0.03, thickness: 0.001, children: [
          { type: 'innertube', id: 'm1', length: 0.2, outerRadius: 0.015, thickness: 0.0005, motorMount: true } as ComponentNode,
          { type: 'parachute', id: 'chute', diameter: 0.5, deployEvent: 'apogee', deployDelay: 0 } as ComponentNode,
        ] } as ComponentNode,
      ] } as ComponentNode,
      { type: 'stage', id: 's2', name: 'Booster', separationEvent: 'ejection', separationDelay: 0, children: [
        { type: 'bodytube', id: 'b2', length: 0.3, outerRadius: 0.03, thickness: 0.001, children: [
          { type: 'innertube', id: 'm2', length: 0.2, outerRadius: 0.015, thickness: 0.0005, motorMount: true } as ComponentNode,
        ] } as ComponentNode,
      ] } as ComponentNode,
    ],
  });
  const A: SavedConfig = { id: 'A', name: 'A', isDefault: true, motors: { m1: motor('H100'), m2: motor('I200') } };
  const B: SavedConfig = {
    id: 'B', name: 'B', isDefault: false, motors: { m1: motor('H100'), m2: motor('J300') },
    deployments: { chute: { deployEvent: 'altitude', deployAltitude: 150 } },
    separations: { s2: { separationEvent: 'bogus-event', separationDelay: 1.5 } },
    nozzles: { s2: 0.02 },
  };

  it('S7e-b1 warns when switching from an all-active configuration to sustainer only', () => {
    const target = { ...B, name: 'Sustainer only', stageActiveness: { s1: true, s2: false } };
    const plan = planConfigSwitch({ savedConfigs: [A, target], activeConfigId: A.id,
      mountMotors: A.motors, unmatchedRefs: {}, tree: tree() }, target, TEXT);
    expect(plan.note.severity).toBe('warn');
    expect(plan.note.group?.lines).toContainEqual(expect.objectContaining({
      kind: 'I06.stage-activeness', text: 'All stages are included in the simulation, including “Booster”, which this configuration marks inactive.',
    }));
    expect(plan.mountMotors.m2).toBeDefined();
  });

  it('B2 uses the panel label when applying an unnamed configuration', () => {
    const unnamed = { ...A, name: null };
    const plan = planConfigSwitch({ savedConfigs: [unnamed], activeConfigId: null,
      mountMotors: {}, unmatchedRefs: {}, tree: tree() }, unnamed, TEXT);
    expect(plan.note.text).toBe(`Flight configuration “${savedConfigLabel(plan.config)}” applied — its motors and recovery settings are now live.`);
    expect(plan.note.text).toContain('[H100-10, I200-10]');
  });

  it.each(['toString', 'constructor', '__proto__'])('does not seed an inherited configuration nozzle for %s', id => {
    const next = tree();
    next.components[1]!.id = id;
    const target = { ...A, nozzles: { other: 0.02 } };
    const plan = planConfigSwitch({ savedConfigs: [target], activeConfigId: null,
      mountMotors: {}, unmatchedRefs: {}, tree: next }, target, TEXT);
    expect(plan.nozzleStated).toEqual([]);
  });
  it('writes the working set back into the configuration being left, then applies the target', () => {
    const working = { ...A.motors, m1: { ...A.motors['m1']!, label: 'H100-14' } };
    const plan = planConfigSwitch({
      savedConfigs: [A, B], activeConfigId: 'A', mountMotors: working, unmatchedRefs: {}, tree: tree(),
    }, B, TEXT);
    expect(plan.savedConfigs[0]!.motors['m1']!.label).toBe('H100-14');
    expect(plan.savedConfigs[1]).toBe(B);
    expect(plan.mountMotors).toBe(B.motors);
    expect(plan.activeConfigId).toBe('B');
    expect(plan.unmatchedRefs).toEqual({});
    // A configuration that states no nozzle (an .ork) seeds nothing: its motor
    // change is a real one, and the nozzle follows it.
    expect(planConfigSwitch({
      savedConfigs: [B, A], activeConfigId: 'B', mountMotors: B.motors, unmatchedRefs: {}, tree: tree(),
    }, A, TEXT).nozzleStated).toEqual([]);
  });

  it('keeps component defaults while applying the configuration nozzle', () => {
    const plan = planConfigSwitch({
      savedConfigs: [A, B], activeConfigId: 'A', mountMotors: A.motors, unmatchedRefs: {}, tree: tree(),
    }, B, TEXT);
    const chute = plan.tree.components[0]!.children![0]!.children![1]!;
    expect(chute['deployEvent']).toBe('apogee');
    expect(chute['deployAltitude']).toBeUndefined();
    const booster = plan.tree.components[1]!;
    expect(booster['separationEvent']).toBe('ejection');
    expect(booster['separationDelay']).toBe(0);
    expect(booster['nozzleExitDiameter']).toBe(0.02);
    // The stage whose nozzle B states, under B's loadout — for the nozzle-follow
    // seed (audit 2026-09-22). The sustainer's nozzle is not B's to state.
    expect(plan.nozzleStated.map((st) => [st.stageId, st.motors.map((m) => m.motorId)]))
      .toEqual([['s2', ['db-J300']]]);
    expect(plan.note).toEqual({
      text: 'Flight configuration “B” applied — its motors and recovery settings are now live.',
      severity: 'info',
      group: { lines: [{ kind: 'config-applied', tier: 'information',
        text: 'Flight configuration “B” applied — its motors and recovery settings are now live.' }] },
    });
  });

  it('names an unmatched motor as the debt that comes due on applying', () => {
    const C: SavedConfig = { id: 'C', name: 'C', isDefault: false, motors: {}, unmatched: ['Z1'], unmatchedRefs: { m1: ref('Z1') } };
    const plan = planConfigSwitch({
      savedConfigs: [A, C], activeConfigId: 'A', mountMotors: A.motors, unmatchedRefs: {}, tree: tree(),
    }, C, TEXT);
    expect(plan.unmatchedRefs).toEqual({ m1: ref('Z1') });
    expect(plan.note.severity).toBe('warn');
    expect(plan.note.text).toContain('Motor “Z1” could not be loaded');
    expect(plan.note.text).toContain('the original reason was not saved');
  });
});

/**
 * A→B→A KEEPS WHAT WAS EDITED ON A (audit 2026-09-22). Only the motors were
 * written back into the configuration being left, so a chute deployment or a
 * nozzle changed in the app on A came back as the FILE's after a round trip,
 * and the next Launch on A flew the file's deployment.
 */
describe('planConfigSwitch — the round trip', () => {
  const tree = (): RocketTree => ({
    name: 'two',
    components: [
      { type: 'stage', id: 's1', name: 'Sustainer', children: [
        { type: 'bodytube', id: 'b1', length: 0.4, outerRadius: 0.03, thickness: 0.001, children: [
          { type: 'innertube', id: 'm1', length: 0.2, outerRadius: 0.015, thickness: 0.0005, motorMount: true } as ComponentNode,
          { type: 'parachute', id: 'chute', diameter: 0.5, deployEvent: 'apogee', deployAltitude: 200, deployDelay: 0 } as ComponentNode,
        ] } as ComponentNode,
      ] } as ComponentNode,
      { type: 'stage', id: 's2', name: 'Booster', nozzleExitDiameter: 0.03, children: [
        { type: 'bodytube', id: 'b2', length: 0.3, outerRadius: 0.03, thickness: 0.001, children: [
          { type: 'innertube', id: 'm2', length: 0.2, outerRadius: 0.015, thickness: 0.0005, motorMount: true } as ComponentNode,
        ] } as ComponentNode,
      ] } as ComponentNode,
    ],
  });
  const A: SavedConfig = {
    id: 'A', name: 'A', isDefault: true, motors: { m1: motor('H100'), m2: motor('M1350') },
    deployments: { chute: { deployEvent: 'apogee', deployAltitude: 200, deployDelay: 0 } }, nozzles: { s2: 0.03 },
  };
  const B: SavedConfig = {
    id: 'B', name: 'B', isDefault: false, motors: { m1: motor('H100'), m2: motor('K627') },
    deployments: { chute: { deployEvent: 'altitude', deployAltitude: 300, deployDelay: 0 } }, nozzles: { s2: 0.0254 },
  };

  it('brings back the deployment and nozzle edited on A, not the file’s', () => {
    // On A, the user moves the chute to 90 m on a 1 s delay and corrects the booster exit.
    let t = updateNode(tree(), 'chute', { deployDelay: 1, deployAltitude: 90, deployEvent: 'altitude' });
    t = { ...t, components: t.components.map((st) => (st.id === 's2' ? { ...st, nozzleExitDiameter: 0.032 } : st)) };
    const toB = planConfigSwitch({ savedConfigs: [A, B], activeConfigId: 'A', mountMotors: A.motors, unmatchedRefs: {}, tree: t }, B, TEXT);
    expect(toB.tree.components[1]!['nozzleExitDiameter']).toBe(0.0254);
    // What a Save while B is active writes for A: the edit, not the file's 200.
    expect(toB.savedConfigs[0]!.deployments!['chute']).toEqual(A.deployments!['chute']);
    const backToA = planConfigSwitch({
      savedConfigs: toB.savedConfigs, activeConfigId: 'B', mountMotors: toB.mountMotors, unmatchedRefs: {}, tree: toB.tree,
    }, toB.savedConfigs[0]!, TEXT);
    const chute = backToA.tree.components[0]!.children![0]!.children![1]!;
    expect(chute['deployAltitude']).toBe(90);
    expect(chute['deployDelay']).toBe(1);
    expect(chute['deployEvent']).toBe('altitude');
    expect(backToA.tree.components[1]!['nozzleExitDiameter']).toBe(0.032);
    // B, untouched in between, is written back as it was.
    expect(backToA.savedConfigs[1]!.deployments).toEqual(B.deployments);
  });
});

describe('planOrkSave — the mark a .ork save takes', () => {
  it('reads clean after a switch away and back, with no edit in between', () => {
    const tree: RocketTree = {
      name: 'r',
      components: [{ type: 'stage', id: 's1', name: 'Sustainer', children: [
        { type: 'bodytube', id: 'b1', length: 0.4, outerRadius: 0.03, thickness: 0.001, children: [
          { type: 'innertube', id: 'm1', length: 0.2, outerRadius: 0.015, thickness: 0.0005, motorMount: true } as ComponentNode,
          { type: 'parachute', id: 'chute', deployEvent: 'apogee', deployAltitude: 200, deployDelay: 0 } as ComponentNode,
        ] } as ComponentNode,
      ] } as ComponentNode],
    };
    const A: SavedConfig = { id: 'A', name: 'A', isDefault: true, motors: { m1: motor('H100') },
      deployments: { chute: { deployEvent: 'apogee', deployAltitude: 200, deployDelay: 0 } } };
    const B: SavedConfig = { id: 'B', name: 'B', isDefault: false, motors: { m1: motor('I200') },
      deployments: { chute: { deployEvent: 'altitude', deployAltitude: 250, deployDelay: 0 } } };
    // Edited on A, then saved.
    const onA = updateNode(tree, 'chute', { deployAltitude: 150, deployEvent: 'altitude' });
    const working = { m1: { ...A.motors['m1']!, label: 'H100-14' } };
    const snap: DesignSnapshot = {
      tree: onA, mountMotors: working, launch: LAUNCH, maxMotorLengthByStage: {},
      savedConfigs: [A, B], activeConfigId: 'A', measured: { massKg: null, cgM: null },
    };
    const saved = planOrkSave(snap, {});
    expect(saved.mark).toBe(designFingerprint({ ...snap, savedConfigs: saved.savedConfigs }));
    // A→B→A.
    const toB = planConfigSwitch({ savedConfigs: saved.savedConfigs, activeConfigId: 'A', mountMotors: working, unmatchedRefs: {}, tree: onA }, B, TEXT);
    const back = planConfigSwitch({ savedConfigs: toB.savedConfigs, activeConfigId: 'B', mountMotors: toB.mountMotors, unmatchedRefs: {}, tree: toB.tree },
      toB.savedConfigs[0]!, TEXT);
    const after: DesignSnapshot = {
      ...snap, tree: back.tree, mountMotors: back.mountMotors, savedConfigs: back.savedConfigs, activeConfigId: back.activeConfigId,
    };
    expect(isDirty(designFingerprint(after), saved.mark, false)).toBe(false);
  });
});

describe('planNewDesign — ✕ New marks what it writes', () => {
  it('takes the mark over the very tree it hands back, launch and measured carried', () => {
    const measured = { massKg: 0.5, cgM: 0.2 };
    const { snapshot, mark } = planNewDesign({ launch: LAUNCH, measured });
    expect(mark).toBe(designFingerprint(snapshot));
    expect(snapshot.tree.components).toHaveLength(1);
    expect(snapshot.launch).toBe(LAUNCH);
    expect(snapshot.measured).toBe(measured);
    expect(snapshot.mountMotors).toEqual({});
    expect(snapshot.savedConfigs).toEqual([]);
    expect(snapshot.activeConfigId).toBeNull();
  });

  // GS1: carried, a Flat Earth opened from one of desktop's examples flew every
  // design built after ✕ New without the Coriolis term.
  it('starts the new design on Spherical Earth, whatever the previous one flew, and keeps the rest', () => {
    for (const geodeticMethod of ['flat', 'wgs84', 'spherical'] as const) {
      const launch: LaunchConditions = { ...LAUNCH, latitudeDeg: 45, geodeticMethod };
      const { snapshot, mark } = planNewDesign({ launch, measured: { massKg: null, cgM: null } });
      const { geodeticMethod: _dropped, ...rest } = launch;
      expect(snapshot.launch, geodeticMethod).toStrictEqual(rest);
      expect(kernelSimOptions(snapshot.launch), geodeticMethod).not.toHaveProperty('geodeticMethod');
      expect(mark, geodeticMethod).toBe(designFingerprint(snapshot));
    }
  });
});

/**
 * THE OPEN SEQUENCE (audit 2026-09-22). An open is asynchronous — a file
 * read, the preset catalogue, a thrustcurve.org fetch per unmatched motor — so
 * only the newest may write. Three paths broke that: ✕ New never claimed the
 * sequence, the share link claimed it only after its awaits, and the starter
 * rocket's C6 landed on whatever design was on screen when its curve arrived.
 */
describe('the open sequence', () => {
  it('✕ New supersedes an open still in flight', () => {
    const seq = createSequencer();
    const inFlight = seq.begin();
    planNewDesign({ launch: LAUNCH, measured: { massKg: null, cgM: null } }, seq);
    expect(seq.isCurrent(inFlight)).toBe(false);
  });

  const deps = (seq: ReturnType<typeof createSequencer>, read: () => Promise<ImportedDesign>, offer = false) => ({
    openSeq: seq, read, shouldOffer: () => offer,
    onOffer: vi.fn(), apply: vi.fn(async () => {}), onError: vi.fn(),
  });
  const linked: ImportedDesign = { name: 'linked', tree: podTree(), notes: [], motors: {} };

  it('a share link evaluates unsaved work after decoding', async () => {
    const seq = createSequencer();
    let dirty = false;
    let finish!: (d: ImportedDesign) => void;
    const d = { ...deps(seq, () => new Promise<ImportedDesign>((r) => { finish = r; })), shouldOffer: () => dirty };
    const done = openShareLink('#d=x', d);
    dirty = true;
    finish(linked);
    await done;
    expect(d.onOffer).toHaveBeenCalledWith(linked);
    expect(d.apply).not.toHaveBeenCalled();
  });

  it('a share link claims the sequence before its first await', () => {
    const seq = createSequencer();
    const earlier = seq.begin();
    void openShareLink('#d=x', deps(seq, () => new Promise(() => {})));
    // Synchronously, before the decode has even started.
    expect(seq.isCurrent(earlier)).toBe(false);
  });

  it('a share link superseded while decoding neither offers, applies nor reports', async () => {
    const seq = createSequencer();
    let finish: (d: ImportedDesign) => void = () => {};
    const d = deps(seq, () => new Promise((r) => { finish = r; }));
    const done = openShareLink('#d=x', d);
    seq.begin(); // the user opens a file meanwhile
    finish(linked);
    await done;
    expect(d.apply).not.toHaveBeenCalled();
    expect(d.onOffer).not.toHaveBeenCalled();
    const failing = deps(seq, async () => { seq.begin(); throw new Error('cut short'); });
    await openShareLink('#d=y', failing);
    expect(failing.onError).not.toHaveBeenCalled();
  });

  it('a current share link applies under its own claim, offers when asked to, and reports a bad link', async () => {
    const seq = createSequencer();
    const d = deps(seq, async () => linked);
    await openShareLink('#d=x', d);
    expect(d.apply).toHaveBeenCalledTimes(1);
    const [applied, openId] = d.apply.mock.calls[0] as unknown as [ImportedDesign, number];
    expect(applied).toBe(linked);
    expect(seq.isCurrent(openId)).toBe(true);
    const o = deps(seq, async () => linked, true);
    await openShareLink('#d=x', o);
    expect(o.onOffer).toHaveBeenCalledWith(linked);
    expect(o.apply).not.toHaveBeenCalled();
    const bad = deps(seq, async () => { throw new Error('cut short'); });
    await openShareLink('#d=x', bad);
    expect(bad.onError).toHaveBeenCalledTimes(1);
  });

  it('the starter C6 lands only on the starter mount still on screen, with nothing loaded', () => {
    const starter = podTree();
    expect(starterMotorMayLand(starter, 'mmt', {})).toBe(true);
    expect(starterMotorMayLand(starter, 'mmt', { mmt: motor('C6') })).toBe(false);
    // ✕ New or an Open replaced the design: fresh ids, the starter mount is gone.
    const replaced = planNewDesign({ launch: LAUNCH, measured: { massKg: null, cgM: null } }).snapshot.tree;
    expect(starterMotorMayLand(replaced, 'mmt', {})).toBe(false);
  });
});

it.each([undefined, {}])('opening a file without guide allowance resets a previous off setting', (fileLaunch) => {
  expect(importedLaunch({ ...DEFAULT_CONDITIONS, launchGuideAllowance: false }, fileLaunch).launchGuideAllowance).not.toBe(false);
});

it('Dec21:S5a-g3 refreshes a saved F67W custom delay label when applying a configuration', () => {
  const f67w = { ...labelMotor('F67W', 'AeroTech', 'fixture-f67w'), delays: '4,6,9' };
  const old = motor(f67w.designation, f67w.motorId);
  old.label = 'F67-10';
  old.meta.label = 'F67-10';
  const config: SavedConfig = { id: 'old', name: null, isDefault: true, motors: { m1: old } };
  const removed = MOTOR_DB.filter(m => m.manufacturerAbbrev === 'AeroTech' && m.designation === f67w.designation).map(m => m.motorId);
  setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(), liveCount: MOTOR_DB.length + 1 - removed.length,
    added: [f67w], changed: [], removed, rejected: [] });
  try {
    const plan = planConfigSwitch({ tree: { name: 'empty', components: [] }, savedConfigs: [config], activeConfigId: null,
      mountMotors: {}, unmatchedRefs: {} }, config, TEXT);
    expect(plan.mountMotors['m1']?.label).toBe('F67W (Custom simulation, 10 s)');
    expect(plan.mountMotors['m1']?.spec).toBe(old.spec);
    expect(savedConfigLabel(plan.savedConfigs[0]!)).toBe('[F67W (Custom simulation, 10 s)]');
  } finally {
    setCatalogueOverlay(null);
  }
});
