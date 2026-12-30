// @vitest-environment happy-dom
import { testMotor, testResolution } from './autoDelay.testSupport.js';
import { delayMountsOf, solveAutoDelays } from './autoDelaySolver.js';
import { labelMotor } from './motorLabels.testSupport.js';
import { matchImportedMotor, mountMotorFromDb } from './motorMatch.js';
import { describe, expect, it } from 'vitest';
import { flightDataForExport, flownAutoDelays, importedSummaryRuns, planSummaryImport, preserveImportedFlightSummaries, summaryImportCounts, summaryDocument, summaryOf, type FlightDataForExportInput } from './orkFlightData.js';
import { addRuns, appendImportedRuns, deleteRun, restoreRun, loadRuns, runCapNote, runsEvictedByLastWrite, runsUnsavedByLastWrite } from './simStore.js';
import { designMatchKeyOf, motorDataKeyOf, motorSetKeyOf, PHYSICS_REVISION, physicsRevisionsMissed, runMatchesDesign, type SimRun } from './simReport.js';
import type { MountMotor, SavedConfig } from '../model/design.js';
import { exportOrk, importOrk, type OrkExportFlightData, type OrkImportResult } from './orkFile.js';
import { DEFAULT_CONDITIONS } from '../components/LaunchPanel.js';
import { createLoadedConfig, deleteConfig } from './configSync.js';
import { orkMotorSet, toOrkMotor } from './orkExportMotors.js';
import { runConfigurationHeading, runConfigurationLabel } from './runConfiguration.js';
import { checkFormatLoss } from './formatLoss.js';
import { RUN_SUMMARY_COLUMNS, summaryCell } from './runSummaryColumns.js';
import { INITIAL_UNITS } from '../prefs/units.js';
import { exportRkt, importRkt } from './rocksimFile.js';
import { exportConfigs } from './exportAssembly.js';
import { MOTOR_DB } from './motorDb.js';
import { restoreMotorLabels } from './motorLabels.js';
import { withAuto } from './mountDelayEdits.js';
import { simulateDesign } from './simulateDesign.js';
import { applyCatalogueCurveChoice, bundledOnlyFetchSpec } from './thrustcurve.js';

/**
 * SIX INDEPENDENT REFUSAL RULES, none of which had a test until this function
 * left App.tsx (docs/AUDIT.md, 2026-09-08). Every one of them guards the same
 * thing: desktop OpenRocket renders a `<flightdata>` block indistinguishably
 * from a result it computed itself, so a stale number written there is
 * authoritative-looking and wrong, with nothing on screen to say so. An ABSENT
 * number is honest; a stale one is not.
 *
 * Table-driven from one qualifying baseline, so each case says exactly which
 * rule it is about — change one field, lose the run.
 */

const MOTOR: MountMotor = {
  label: 'H128-M',
  spec: { designation: 'H128W', diameter: 0.029, length: 0.194, ejectionDelay: 7 },
  meta: { label: 'H128-M' },
  ignition: { event: 'automatic', delay: 0 },
} as unknown as MountMotor;

const RUN: SimRun = {
  physicsRevision: PHYSICS_REVISION,
  delayResolution: testResolution([['m1', MOTOR]], [7]),
  id: 'r1',
  flightConfigId: 'c1',
  designKey: 'design-A',
  conditionsKey: 'cond-A',
  motorSetKey: 'set-A',
  motorDataKey: motorDataKeyOf([['m1', MOTOR]]),
  delayS: 7,
  aeroModel: 'supersonic',
  rogersKbf: true,
  nozzleStamp: 'v119',
  maxAltitude: 1234.5,
  maxVelocity: 210.1,
  maxAcceleration: 190.2,
  maxMach: 0.62,
  timeToApogee: 15.9,
  totalFlightTime: 88.4,
  groundHitVelocity: 5.6,
  rodExitVelocity: 19.3,
  velocityAtDeployment: 12.1,
  optimumDelayS: 7,
  recommendedDelayS: 7,
} as unknown as SimRun;

const CONFIG: SavedConfig = {
  id: 'c1', name: 'Main', isDefault: true, motors: { m1: MOTOR },
} as unknown as SavedConfig;

const base = (over: Partial<FlightDataForExportInput> = {}): FlightDataForExportInput => ({
  runs: [RUN],
  savedConfigs: [CONFIG],
  activeConfigId: 'c1',
  assigned: [['m1', MOTOR]],
  mountIds: ['m1'],
  designKey: 'design-A',
  conditionsKey: 'cond-A',
  model: { aeroMode: 'supersonic', effectiveKbf: true, autoSupersonic: false },
  hasNozzle: false,
  motorSetKeyOf: () => 'set-A',
  hardwareDeltaKg: 0,
  primaryMountOf: (mountIds) => mountIds[0] ?? null,
  ...over,
});

const ids = (over: Partial<FlightDataForExportInput> = {}) =>
  Object.keys(flightDataForExport(base(over)));

it.each(['ork', 'rkt'] as const)('exports a restored Quest D5-P Auto flight at its recorded 5 s in .%s', async format => {
  const row = MOTOR_DB.find(m => m.manufacturerAbbrev === 'Quest' && m.designation === 'D5-P')!;
  const { spec, ignition } = testMotor(true, 0);
  // The pre-classification receipt came from an unconstrained Auto mount.
  const old: MountMotor = {
    label: 'D5-P (auto delay)', spec: { ...spec, designation: row.designation, diameter: row.diameter / 1000,
      length: row.length / 1000, cgX: row.length / 2000,
      times: [0, 0.1, 0.4, 1.4, 1.5], thrusts: [0, 26, 14, 11, 0], masses: [0.038, 0.036, 0.031, 0.015, 0.013] },
    meta: { label: 'D5-P (auto delay)', motorId: row.motorId, manufacturer: 'Quest',
      availableDelays: [Infinity], autoDelay: true },
    ignition,
  };
  const receipt = testResolution([['m1', testMotor()]], [5]);
  receipt.mounts[0]!.motorIdentity = row.motorId;
  receipt.mounts[0]!.exception = 'plugged-on-charge';
  const motors = restoreMotorLabels({ m1: old });
  const config = { ...CONFIG, motors };
  const tree = { components: [{ type: 'stage' as const, id: 's', children: [
    { type: 'nosecone' as const, id: 'nose', length: 0.15, aftRadius: 0.02, thickness: 0.002, shape: 'ogive' },
    { type: 'bodytube' as const, id: 'm1', motorMount: true, length: 0.6, outerRadius: 0.02, thickness: 0.001,
      children: [{ type: 'trapezoidfinset' as const, id: 'fins', finCount: 3, rootChord: 0.08, tipChord: 0.04,
        sweep: 0.04, height: 0.05, thickness: 0.003 }] },
  ] }] };
  const model = { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false } as const;
  const { run: launchRun } = await simulateDesign({ tree, mountMotors: motors, launch: DEFAULT_CONDITIONS,
    savedConfigs: [config], activeConfigId: 'c1', measured: { massKg: null, cgM: null },
  }, { aero: model, publishedExit: () => null, yieldToUi: () => Promise.resolve() });
  expect(launchRun.optimumDelayS).toBeGreaterThan(0);
  const assigned: [string, MountMotor][] = [['m1', motors.m1!]];
  const run = { ...launchRun, id: 'historical', delayS: 5, delayResolution: receipt, maxAltitude: RUN.maxAltitude };
  const input = base({ tree, assigned, runs: [run], savedConfigs: [config], motorSetKeyOf, model,
    designKey: launchRun.designKey, conditionsKey: launchRun.conditionsKey });
  const write = (state: FlightDataForExportInput) => {
    const flown = flownAutoDelays(state);
    const configs = exportConfigs(state.savedConfigs, tree, () => [], flown);
    const design = { name: 'Restored Quest', tree, launch: DEFAULT_CONDITIONS, configs,
      motors: configs[0]!.motors, activeConfigId: 'c1', flightData: flightDataForExport(state, flown) };
    return { xml: format === 'ork' ? exportOrk(design) : exportRkt(design), motor: design.motors.m1 };
  };

  const { xml, motor } = write(input);
  const finiteTag = format === 'ork' ? '<delay>5</delay>' : '<EjectionDelay>5</EjectionDelay>';
  const pluggedTag = format === 'ork' ? '<delay>none</delay>' : '<EjectionDelay>-2</EjectionDelay>';
  expect(xml).toContain(finiteTag);
  expect(motor).toMatchObject({ autoDelay: true, autoDelayFrom: 'flown' });
  if (format === 'ork') {
    expect(xml).toContain('<simulation status="uptodate">');
    expect(importOrk(xml).storedSimulations?.[0]?.data.maxAltitude).toBe(run.maxAltitude);
  }
  expect(write({ ...input, conditionsKey: 'edited' }).xml).toContain(pluggedTag);
  const fresh = withAuto(motors.m1!, true);
  expect(fresh.meta.autoDelay).toBe(false);
  expect(fresh.spec.ejectionDelay).toBe(Infinity);
  const freshInput = { ...input, assigned: [['m1', fresh]] as [string, MountMotor][],
    savedConfigs: [{ ...config, motors: { m1: fresh } }] };
  expect(write(freshInput).xml).toContain(pluggedTag);
  expect(flightDataForExport(freshInput)).toEqual({});

  const afterLaunch = { ...input, runs: [launchRun, ...input.runs] };
  const afterXml = write(afterLaunch).xml;
  expect(afterXml).toContain(pluggedTag);
  expect(afterXml).not.toContain(finiteTag);
  expect(flightDataForExport(afterLaunch).c1?.runId).toBe(launchRun.id);
  if (format === 'ork') {
    expect(afterXml).toContain('<simulation status="uptodate">');
    expect(importOrk(afterXml).storedSimulations?.[0]?.data).toMatchObject({
      runId: launchRun.id, maxAltitude: launchRun.maxAltitude,
    });
  }
  expect(launchRun.delayResolution?.mounts[0]).toMatchObject({
    flownDelay: 'plugged', pluggedOnly: true, rawOptimum: null, recommendedDelay: null,
  });
});

it('S1a-1 preserves a live unresolved motor reference and omits the partial app flight', () => {
  const tree = { components: [{ type: 'stage' as const, children: ['m1', 'm2'].map(id => ({
    type: 'bodytube' as const, id, motorMount: true, length: 0.3, outerRadius: 0.02, thickness: 0.001,
  })) }] };
  const unresolved = { designation: 'Unresolved', manufacturer: 'Custom', diameter: 0.029, length: 0.1, delay: 5 };
  const write = (id: string, importedSummary = false) => {
    const motors = orkMotorSet({ records: { m1: MOTOR }, refs: { [id]: unresolved }, tree,
      configKey: 'c1', exLibrary: () => [], first: 'records' });
    return exportOrk({ name: 'Partial loadout', tree, launch: DEFAULT_CONDITIONS, motors,
      configs: [{ ...CONFIG, motors }], activeConfigId: 'c1',
      flightData: { c1: { ...flightDataForExport(base()).c1!, importedSummary } } });
  };
  const partial = write('m2');
  expect(partial).toContain('<designation>Unresolved</designation>');
  expect(partial).toContain('<simulation status="notsimulated">');
  expect(partial).not.toContain('<flightdata');
  expect(write('deleted-mount')).toContain('<simulation status="uptodate">');
  expect(write('m1')).toContain('<simulation status="uptodate">');
  expect(write('m2', true)).toContain('<simulation status="outdated">');
});

it('S1a-1 saves the carried result and checks format loss against the written loadout', () => {
  const tree = { components: [{ type: 'stage' as const, children: ['m1', 'm2'].map(id => ({
    type: 'bodytube' as const, id, motorMount: true, length: 0.3, outerRadius: 0.02, thickness: 0.001,
  })) }] };
  const unresolved = { designation: 'Unresolved', manufacturer: 'Custom', diameter: 0.029, length: 0.1, delay: 5 };
  const unmatchedRefs = { m2: unresolved };
  const input = { ...base({ tree, mountIds: ['m1', 'm2'] }), unmatchedRefs };
  const launch = DEFAULT_CONDITIONS;
  const motors = orkMotorSet({ records: CONFIG.motors, refs: unmatchedRefs, tree,
    configKey: 'c1', exLibrary: () => [], first: 'records' });
  const settings = { tree, launch, motors, activeConfigId: 'c1', measured: { massKg: null, cgM: null } };
  const notes: string[] = [];
  const flightData = flightDataForExport(input, undefined, notes);
  expect(notes).toEqual([expect.stringContaining('the app could not load')]);
  for (const format of ['rkt', 'cdx1'] as const) {
    const loss = (data: typeof flightData) => checkFormatLoss(format, { ...settings, configs: [CONFIG], flightData: data }).losses;
    expect(loss(flightData)).not.toContain('Flight summaries, their warnings and simulation provenance are not kept.');
    expect(loss(flightDataForExport(base()))).toContain('Flight summaries, their warnings and simulation provenance are not kept.');
  }
  const importedDocument = { name: 'Partial loadout', storedSimulations: [
    { name: 'Historical', configId: 'c1', data: { ...summaryOf(RUN), maxAltitude: 456 } },
  ] };
  const history = flightDataForExport({ ...input, importedDocument });
  expect(history.c1).toMatchObject({ importedSummary: true, maxAltitude: 456 });
  const xml = exportOrk({ ...settings, name: importedDocument.name, configs: [{ ...CONFIG, motors }], flightData: history });
  expect(xml).toContain('<simulation status="outdated">');
  expect(importOrk(xml).storedSimulations?.[0]?.data.maxAltitude).toBe(456);
  expect(flightDataForExport({ ...input, unmatchedRefs: { m1: unresolved, deleted: unresolved } }).c1).toEqual(summaryOf(RUN));
  expect(flightDataForExport({ ...input, activeConfigId: null, savedConfigs: [{ ...CONFIG, unmatchedRefs }] })).toEqual({});
});

it('143 excludes legacy batch configuration IDs from ork flight data and Auto-delay reuse', () => {
  expect(ids()).toEqual(['c1']);
  expect(ids({ runs: [{ ...RUN, batch: true }] })).toEqual([]);
  const auto = { ...MOTOR, meta: { ...MOTOR.meta, autoDelay: true } };
  const assigned: [string, MountMotor][] = [['m1', auto]];
  const run = { ...RUN, delayResolution: testResolution(assigned, [7]) };
  const input = base({ assigned, runs: [run], savedConfigs: [{ ...CONFIG, motors: { m1: auto } }] });
  expect(flownAutoDelays(input)).toEqual({ c1: { m1: 7 } });
  expect(flownAutoDelays({ ...input, runs: [{ ...run, batch: true }] })).toEqual({});
});

it.each(['burnout', 'ejectioncharge'] as const)('S3a-3 exports a current flight with source-less %s kept at its provisional delay', event => {
  const auto = { ...MOTOR, meta: { ...MOTOR.meta, autoDelay: true } };
  const unlit = { ...auto, ignition: { event, delay: 0 } };
  const assigned: [string, MountMotor][] = [['m1', auto], ['m2', unlit]];
  const run = { ...RUN, motorDataKey: motorDataKeyOf(assigned),
    delayResolution: testResolution([['m1', auto], ['m2', { ...unlit, meta: MOTOR.meta }]], [7, 7]) };
  const input = base({ assigned, runs: [run], mountIds: ['m1', 'm2'],
    savedConfigs: [{ ...CONFIG, motors: Object.fromEntries(assigned) }],
    tree: { components: [{ id: 's', type: 'stage', children: ['m1', 'm2'].map(id => ({
      id, type: 'innertube', motorMount: true,
    })) }] },
  });
  expect(flownAutoDelays(input)).toEqual({ c1: { m1: 7 } });
  expect(flightDataForExport(input)['c1']?.maxAltitude).toBe(run.maxAltitude);
});

it.each(['constructor', 'toString', '__proto__'])('ignores inherited Auto delays for mount %s', id => {
  const motor = { ...MOTOR, meta: { ...MOTOR.meta, autoDelay: true } };
  const assigned: [string, MountMotor][] = [[id, motor]];
  const runs = [{ ...RUN, motorDataKey: motorDataKeyOf(assigned), delayResolution: testResolution(assigned, [7]) }];
  const input = base({ assigned, mountIds: [id], runs, savedConfigs: [{ ...CONFIG, motors: { [id]: motor } }] });
  expect(Object.keys(flightDataForExport(input, { c1: {} }))).toEqual(['c1']);
});

describe('Round 2 atmosphere export provenance', () => {
  // C17 (v0.244) and C12 (v0.247): the body-base law and the damping about the CG reach every
  // non-Classic model and postdate every run below. Auto delays read evidence without
  // atmosphere-only or series-only revisions (orkFlightData.ts), so these lists show which
  // revisions refuse the evidence.
  const MODEL_AERO = ['body-base-law-a-v14', 'pitch-damping-arm-linear-v15'];
  const missedForDelays = (run: SimRun, cur: Parameters<typeof physicsRevisionsMissed>[1]) =>
    physicsRevisionsMissed(run, cur, { includeModelRevisions: false, includeSeriesRevisions: false }).map(r => r.id);
  it.each([['0.178', false], ['0.179', false], ['0.180', true]] as const)('uses dated v6 Auto delay evidence from app %s', (appVersion, dated) => {
    const auto = { ...MOTOR, meta: { ...MOTOR.meta, autoDelay: true } };
    const assigned: [string, MountMotor][] = [['m1', auto]];
    const saved: SimRun = { ...RUN, physicsRevision: 'recovery-radial-mass-v6',
      exportContext: { appVersion, launch: DEFAULT_CONDITIONS, weather: null }, delayResolution: testResolution(assigned, [7]) };
    // Refused whatever its date: the run predates the body-base law and the damping...
    expect(flownAutoDelays(base({ assigned, runs: [saved], physicsRevisions: ['transonic-ogive-aero-v6a'],
      savedConfigs: [{ ...CONFIG, motors: Object.fromEntries(assigned) }] }))).toEqual({});
    // ...and the app version still dates the v6 stamp: from 0.180 the transonic change is not missed.
    expect(missedForDelays(saved, { aeroMode: 'supersonic', effectiveKbf: true, autoSupersonic: false,
      physicsRevisions: ['transonic-ogive-aero-v6a'] })).toEqual(dated ? MODEL_AERO : ['transonic-ogive-aero-v6a', ...MODEL_AERO]);
  });
  it.each(['recovery-radial-mass-v6', 'geopotential-isa-v7', PHYSICS_REVISION])('judges affected Auto delay evidence stamped %s', physicsRevision => {
    const auto = { ...MOTOR, meta: { ...MOTOR.meta, autoDelay: true } };
    const assigned: [string, MountMotor][] = [['m1', auto]];
    const saved: SimRun = { ...RUN, aeroModel: 'classic', rogersKbf: true, physicsRevision,
      delayResolution: testResolution(assigned, [7]) };
    const model = { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false } as const;
    expect(flownAutoDelays(base({ assigned, runs: [saved], physicsRevisions: ['transonic-ogive-aero-v6a'],
      model,
      savedConfigs: [{ ...CONFIG, motors: Object.fromEntries(assigned) }] }))).toEqual(physicsRevision === PHYSICS_REVISION ? { c1: { m1: 7 } } : {});
    // v6 misses the transonic change it cannot date. The atmosphere stays exempt, so a v7 run
    // misses only the body-base law and the damping, which reach this Kbf run; the current stamp
    // misses nothing.
    expect(missedForDelays(saved, { ...model, physicsRevisions: ['transonic-ogive-aero-v6a'] })).toEqual(
      physicsRevision === PHYSICS_REVISION ? [] : physicsRevision === 'geopotential-isa-v7' ? MODEL_AERO : ['transonic-ogive-aero-v6a', ...MODEL_AERO]);
  });
  it('does not write an ambiguous v6 flown Auto delay into the saved ork', () => {
    const auto = { ...MOTOR, spec: { ...MOTOR.spec, ejectionDelay: 3 }, meta: { ...MOTOR.meta, autoDelay: true } };
    const assigned: [string, MountMotor][] = [['m1', auto]];
    const old = base({ assigned, runs: [{ ...RUN, physicsRevision: 'recovery-radial-mass-v6',
      delayResolution: testResolution(assigned, [7]) }], physicsRevisions: ['transonic-ogive-aero-v6a'],
      savedConfigs: [{ ...CONFIG, motors: { m1: auto } }] });
    const tree = { components: [{ type: 'stage' as const, id: 's', children: [
      { type: 'bodytube' as const, id: 'm1', motorMount: true, length: 0.3, outerRadius: 0.02, thickness: 0.001 },
    ] }] };
    const motors = orkMotorSet({ records: { m1: auto }, refs: {}, tree, flown: flownAutoDelays(old),
      configKey: 'c1', exLibrary: () => [], first: 'records' });
    const xml = exportOrk({ name: 'Ambiguous aero', tree, motors, configs: [{ ...CONFIG, motors }], activeConfigId: 'c1' });
    expect(Object.values(importOrk(xml).configs[0]!.motors).map(m => m.delay)).toEqual([3]);
  });
  it('refuses pre-transonic-change Auto delays instead of exempting them as atmosphere-only', () => {
    const auto = { ...MOTOR, meta: { ...MOTOR.meta, autoDelay: true } };
    const assigned: [string, MountMotor][] = [['m1', auto]];
    const saved: SimRun = { ...RUN, physicsRevision: 'pods-only-base-drag-v5',
      delayResolution: testResolution(assigned, [7]) };
    expect(flownAutoDelays(base({ assigned, runs: [saved], physicsRevisions: ['transonic-ogive-aero-v6a'],
      savedConfigs: [{ ...CONFIG, motors: Object.fromEntries(assigned) }] }))).toEqual({});
  });
  it.each([
    ['classic', false, false, true], ['classic', true, false, false],
    ['supersonic', true, false, false], ['hybrid', false, false, false],
    ['auto', true, false, false], ['auto', false, true, false], ['auto', false, false, true],
  ] as const)('checks v6 runs on %s Kbf=%s Auto-supersonic=%s', (aeroMode, effectiveKbf, autoSupersonic, accepted) => {
    const auto = { ...MOTOR, meta: { ...MOTOR.meta, autoDelay: true } };
    const assigned: [string, MountMotor][] = [['m1', auto]];
    // A chute at apogee on record: without one the tumble gate (v0.284) could have reached the flight.
    const saved: SimRun = { ...RUN, physicsRevision: 'recovery-radial-mass-v6',
      deployments: [{ device: 'Main', time: RUN.timeToApogee }] as unknown as SimRun['deployments'],
      aeroModel: aeroMode === 'auto' ? autoSupersonic ? 'auto-supersonic' : 'classic' : aeroMode,
      rogersKbf: effectiveKbf, delayResolution: testResolution(assigned, [7]),
    };
    const state = base({ assigned, runs: [saved],
      model: { aeroMode, effectiveKbf, autoSupersonic },
      savedConfigs: [{ ...CONFIG, motors: Object.fromEntries(assigned) }],
    });
    // Exercise both the public fallback and the declared configurationState shape;
    // neither carries undeclared model fields at the top level.
    for (const configurationState of [undefined, () => ({ designKey: state.designKey, motors: assigned })]) {
      const input = { ...state, configurationState };
      expect(Object.keys(flightDataForExport(input))).toEqual(accepted ? ['c1'] : []);
      // Pure Classic keeps the Auto delay. Every other model misses only the body-base law and the
      // damping: the atmosphere stays exempt for Auto delays, the new aero terms do not.
      expect(flownAutoDelays(input)).toEqual(accepted ? { c1: { m1: 7 } } : {});
      expect(missedForDelays(saved, { aeroMode, effectiveKbf, autoSupersonic })).toEqual(accepted ? [] : MODEL_AERO);
      // Exported motor inputs keep the flown optimum where it is accepted, even when it differs
      // from the provisional spec; a refused optimum leaves the provisional delay.
      const provisional = { ...auto, spec: { ...auto.spec, ejectionDelay: 3 } };
      const motorInputs: [string, MountMotor][] = [['m1', provisional]];
      const old = { ...input, assigned: motorInputs,
        savedConfigs: [{ ...CONFIG, motors: Object.fromEntries(motorInputs) }],
        configurationState: configurationState ? () => ({ designKey: state.designKey, motors: motorInputs }) : undefined };
      const tree = { components: [{ type: 'stage' as const, id: 'stage', children: [
        { type: 'bodytube' as const, id: 'm1', motorMount: true, length: 0.3, outerRadius: 0.02, thickness: 0.001 },
      ] }] };
      const motors = orkMotorSet({ records: { m1: provisional }, refs: {}, tree,
        flown: flownAutoDelays(old), configKey: 'c1', exLibrary: () => [], first: 'records' });
      expect(motors['m1']?.delay).toBe(accepted ? 7 : 3);
      const xml = exportOrk({ name: 'Old atmosphere', tree, launch: DEFAULT_CONDITIONS, motors,
        configs: [{ ...CONFIG, motors }], activeConfigId: 'c1', flightData: flightDataForExport(old) });
      expect(Object.values(importOrk(xml).configs[0]!.motors).map(m => m.delay)).toEqual([accepted ? 7 : 3]);
      expect(flownAutoDelays({ ...old, activeConfigId: null, savedConfigs: [],
        runs: [{ ...saved, flightConfigId: undefined }] })).toEqual(accepted ? { '': { m1: 7 } } : {});
      const current = { ...input, runs: [{ ...saved, physicsRevision: PHYSICS_REVISION }] };
      expect(Object.keys(flightDataForExport(current))).toEqual(['c1']);
      expect(flownAutoDelays(current)).toEqual({ c1: { m1: 7 } });
    }
  });
});

it.each(['Hybrid', 'none'])('RES-1b imports only matched configuration labels, never simulation name %s', name => {
  for (const configId of [null, 'missing']) {
    const [run] = importedSummaryRuns({ name: 'Imported', configs: [], storedSimulations: [
      { name, configId, data: { maxAltitude: 123 } },
    ] });
    expect(run!.flightConfig).toBeUndefined();
    expect(run!.commentTypes).toEqual(['imported-summary']);
  }
});

it.each(['Club', 'none'])('RES-1b preserves verified imported configuration %s through storage', name => {
  localStorage.clear();
  try {
    const [run] = importedSummaryRuns({ name: 'Imported', configs: [{ id: 'c1', name, isDefault: true, motors: {}, deployments: {}, separations: {} }],
      storedSimulations: [{ name: 'Simulation title', configId: 'c1', data: { maxAltitude: 123 } }] });
    addRuns([run!]);
    const saved = loadRuns()[0]!;
    expect(saved.importedConfigVerified).toBe(true);
    expect(runConfigurationLabel(saved)).toBe(name);
    expect(runConfigurationHeading(saved, 'm')).toBe(`Flown in “${name}” · overrides: not recorded`);
  } finally {
    localStorage.clear();
  }
});

describe('RES-1c imported configuration identity', () => {
  const ref = (designation: string) => ({ designation, manufacturer: 'Estes', diameter: 0.018, length: 0.07, delay: 5 });
  const unnamed = (motors: Record<string, ReturnType<typeof ref>>) =>
    ({ id: 'c1', name: null, isDefault: true, motors, deployments: {}, separations: {} });
  const sim = (name: string, status?: string) => ({ name, configId: 'c1', data: { maxAltitude: 123 },
    ...(status ? { status } : {}) });

  it.each([false, true])('S1a-3 and S1a-b4 use the flown designation with a substituted motor (existing row %s)', existing => {
    const reopened = importOrk(exportOrk({ name: 'Imported', activeConfigId: 'c1', launch: DEFAULT_CONDITIONS,
      tree: { components: [{ type: 'stage', children: [{ type: 'bodytube', id: 'm1', motorMount: true }] }] },
      motors: { m1: ref('C6') },
      configs: [{ ...unnamed({ m1: ref('C6') }), motors: { m1: ref('C6') } }],
      flightData: { c1: { ...sim('Flight').data, aeroModel: 'classic' } },
    }));
    const mount = Object.keys(reopened.configs[0]!.motors)[0]!;
    const [old] = importedSummaryRuns({ ...reopened, configs: [] }, []);
    const plan = planSummaryImport(reopened, existing ? [old!] : [], [{
      ...CONFIG, name: null, motors: { [mount]: { ...MOTOR, meta: { ...MOTOR.meta, manufacturer: 'AeroTech' } } },
    }]);
    expect((existing ? plan.updatedRuns : plan.runs)[0]).toMatchObject({ flightConfig: '[C6]', importedConfigVerified: true });
  });

  it.each([false, true])('round 2 S1a-3 and S1a-b4 retain the file label for an ambiguous motor (legacy %s)', async existing => {
    const source = { ...ref('H255'), manufacturer: 'Cesaroni', diameter: 0.029, length: 0 };
    const { motor, openNote } = await matchImportedMotor(source, { fetchSpec: bundledOnlyFetchSpec, exMotors: [] });
    expect(openNote).toMatch(/another motor matches|other motors match/i);
    expect(motor?.spec.designation).toContain('229H255');
    expect(motor?.meta.orkMotorId).toBe(motor?.meta.motorId);
    const imported = { name: 'Imported', configs: [unnamed({ m1: source })],
      storedSimulations: [sim('Flight', 'uptodate')] };
    const [old] = importedSummaryRuns({ ...imported, configs: [] });
    const plan = planSummaryImport(imported, existing ? [old!] : [],
      [{ ...CONFIG, name: null, motors: { m1: motor! } }]);
    expect((existing ? plan.updatedRuns : plan.runs)[0])
      .toMatchObject({ flightConfig: '[H255]', importedConfigVerified: true });
  });

  it('records an unnamed matched configuration under its motor-derived label, never the simulation name', () => {
    localStorage.clear();
    try {
      // From the file's own designations when App has no matched configuration to offer.
      const [fromFile] = importedSummaryRuns({ name: 'Imported', configs: [unnamed({ m1: ref('C6-5'), m2: ref('B6-4') })],
        storedSimulations: [sim('Hybrid', 'uptodate')] });
      expect(fromFile).toMatchObject({ flightConfig: '[C6-5, B6-4]', flightConfigId: 'c1', importedConfigVerified: true });
      // From App's matched configuration: the label the chooser shows for it.
      const matched = { id: 'c1', name: null, isDefault: true, motors: { m1: { label: 'Estes C6-5' } as MountMotor },
        unmatched: ['B6-4'] } as SavedConfig;
      const [fromApp] = importedSummaryRuns({ name: 'Imported', configs: [unnamed({ m1: ref('C6-5'), m2: ref('B6-4') })],
        storedSimulations: [sim('Hybrid', 'uptodate')] }, [], [matched]);
      expect(fromApp!.flightConfig).toBe('[Estes C6-5, B6-4]');
      const [empty] = importedSummaryRuns({ name: 'Imported', configs: [unnamed({})], storedSimulations: [sim('none', 'uptodate')] });
      expect(empty!.flightConfig).toBe('No motors');
      addRuns([fromFile!]);
      const saved = loadRuns()[0]!;
      expect(saved.importedConfigVerified).toBe(true);
      expect(runConfigurationLabel(saved)).toBe('[C6-5, B6-4]');
      expect(runConfigurationHeading(saved, 'm')).toBe('Flown in “[C6-5, B6-4]” · overrides: not recorded');
    } finally {
      localStorage.clear();
    }
  });

  it('verifies an already-stored unverified row when a later open proves its configuration', () => {
    localStorage.clear();
    try {
      // Stored before verification existed: the simulation title in flightConfig, the id kept, no evidence.
      const [old] = importedSummaryRuns({ name: 'Imported', configs: [], storedSimulations: [sim('Simulation title')] });
      addRuns([{ ...old!, flightConfig: 'Simulation title' }]);
      expect(runConfigurationLabel(loadRuns()[0]!)).toBe('—');
      // An open that proves nothing changes nothing.
      expect(planSummaryImport({ name: 'Imported', configs: [], storedSimulations: [sim('Simulation title')] },
        loadRuns()).updatedRuns).toEqual([]);
      const reopened = { name: 'Imported', configs: [{ ...unnamed({}), name: 'Club' }], storedSimulations: [sim('Simulation title')] };
      const plan = planSummaryImport(reopened, loadRuns());
      expect(plan.runs).toEqual([]);
      expect(plan.updatedRuns).toHaveLength(1);
      expect(plan.updatedRuns[0]).toMatchObject({ id: old!.id, flightConfig: 'Club', importedConfigVerified: true });
      const next = appendImportedRuns(plan.runs, plan.updatedRuns);
      expect(next).toHaveLength(1);
      expect(loadRuns()[0]).toMatchObject({ id: old!.id, flightConfig: 'Club', flightConfigId: 'c1', importedConfigVerified: true });
      expect(runConfigurationLabel(loadRuns()[0]!)).toBe('Club');
      expect(summaryImportCounts(plan, next)).toEqual({ added: 0, updated: 1, alreadySaved: 0, notKept: 0 });
      // Verified evidence is never replaced by a later open's label.
      const renamed = planSummaryImport({ ...reopened, configs: [{ ...unnamed({}), name: 'Renamed' }] }, loadRuns());
      expect(renamed.updatedRuns).toEqual([]);
      expect(appendImportedRuns(renamed.runs, [{ ...loadRuns()[0]!, flightConfig: 'Renamed' }])[0]!.flightConfig).toBe('Club');
    } finally {
      localStorage.clear();
    }
  });
});

describe('RES-1d an unnamed configuration is labelled only from an up-to-date simulation', () => {
  const mount = (designation: string) => ({ designation, manufacturer: 'Estes', diameter: 0.018, length: 0.07, delay: 5 });
  const tree = { name: 'Relabel', components: [{ type: 'stage' as const, children: [
    { type: 'bodytube' as const, length: 0.3, outerRadius: 0.0125, thickness: 0.001, children: [
      { type: 'innertube' as const, id: 'mm', motorMount: true, length: 0.08, outerRadius: 0.0095, thickness: 0.0005 },
    ] },
  ] }] };
  /** Today's file: unnamed configuration c1 now carries a D12. */
  const save = (flightData: Record<string, OrkExportFlightData>) => importOrk(exportOrk({ name: tree.name, tree,
    launch: DEFAULT_CONDITIONS, motors: { mm: mount('D12') }, activeConfigId: 'c1', flightData,
    configs: [{ id: 'c1', name: null, isDefault: true, motors: { mm: mount('D12') } }] }));
  /** The same file's rows as a pre-RES-1c open stored them: unverified, same identity. */
  const unverified = (reopened: OrkImportResult) => importedSummaryRuns({ ...reopened, configs: [] });

  it('a preserved summary flown on a C6, resaved after c1 changed to a D12, carries no motor label', () => {
    // File A's c1 flew a C6 (run r1); its summary is now preserved, not reflown.
    const importedDocument = { name: tree.name, storedSimulations: [{ name: 'Simulation 1', configId: 'c1',
      status: 'uptodate', data: { runId: 'r1', maxAltitude: 321, aeroModel: 'classic' as const } }] };
    const changed = { id: 'c1', name: null, isDefault: true, motors: { mm: { label: 'Estes D12' } as MountMotor } } as SavedConfig;
    const flightData = flightDataForExport(base({ runs: [], savedConfigs: [changed], importedDocument }));
    expect(flightData['c1']).toMatchObject({ runId: 'r1', importedSummary: true });
    const reopened = save(flightData);
    expect(reopened.configs[0]).toMatchObject({ id: 'c1', name: null });
    expect(reopened.storedSimulations).toHaveLength(1);
    expect(reopened.storedSimulations![0]!.status).toBe('outdated');
    // A new row: no motor-derived label, no verification, from the file or from App's matched configuration.
    for (const saved of [[], [changed]]) {
      const [row] = importedSummaryRuns(reopened, [], saved);
      expect(row).toMatchObject({ id: 'r1', flightConfigId: 'c1', maxAltitude: 321 });
      expect(row!.flightConfig).toBeUndefined();
      expect(row!.importedConfigVerified).toBeUndefined();
      expect(runConfigurationHeading(row!, 'm')).not.toContain('D12');
    }
    // An old unverified row of the same flight is not enriched with it either.
    const old = unverified(reopened);
    expect(old[0]!.importedConfigVerified).toBeUndefined();
    for (const saved of [[], [changed]]) {
      const plan = planSummaryImport(reopened, old, saved);
      expect(plan.runs).toEqual([]);
      expect(plan.updatedRuns).toEqual([]);
    }
    // A user-given name is not a claim about motors: still recorded from an outdated simulation.
    const named = { ...reopened, configs: reopened.configs.map((c) => ({ ...c, name: 'Club' })) };
    expect(importedSummaryRuns(named)[0]).toMatchObject({ flightConfig: 'Club', importedConfigVerified: true });
    expect(planSummaryImport(named, old).updatedRuns[0]).toMatchObject({ flightConfig: 'Club', importedConfigVerified: true });
  });

  it('an app flight the exporter wrote as up to date keeps the motor label, new and enriched', () => {
    const reopened = save({ c1: { runId: 'r2', maxAltitude: 456, aeroModel: 'classic' } });
    expect(reopened.storedSimulations![0]!.status).toBe('uptodate');
    const [row] = importedSummaryRuns(reopened);
    expect(row).toMatchObject({ id: 'r2', flightConfig: '[D12]', flightConfigId: 'c1', importedConfigVerified: true });
    const plan = planSummaryImport(reopened, unverified(reopened));
    expect(plan.updatedRuns).toHaveLength(1);
    expect(plan.updatedRuns[0]).toMatchObject({ id: 'r2', flightConfig: '[D12]', importedConfigVerified: true });
  });

  it('a simulation with no status attribute is not up to date', () => {
    const xml = exportOrk({ name: tree.name, tree, launch: DEFAULT_CONDITIONS, motors: { mm: mount('D12') }, activeConfigId: 'c1',
      configs: [{ id: 'c1', name: null, isDefault: true, motors: { mm: mount('D12') } }],
      flightData: { c1: { runId: 'r3', maxAltitude: 789, aeroModel: 'classic' } } });
    const bare = importOrk(xml.replace('<simulation status="uptodate">', '<simulation>'));
    expect(bare.storedSimulations![0]!.status).toBeUndefined();
    expect(importedSummaryRuns(bare)[0]!.importedConfigVerified).toBeUndefined();
  });
});

describe('flightDataForExport — the baseline qualifies', () => {
  it('deleting the active default excludes both its app result and file summary from a reopened file', () => {
    const tree = { name: 'Delete result', components: [{ type: 'stage' as const, id: 'stage', children: [
      { type: 'bodytube' as const, id: 'm1', motorMount: true, length: 0.3, outerRadius: 0.02, thickness: 0.001 },
    ] }] };
    const importedDocument = { name: tree.name, storedSimulations: [
      { name: 'Deleted flight', configId: 'c1',
        data: { ...summaryOf(RUN), importedSummary: true as const } },
    ] };
    for (const runs of [[RUN], []]) {
      const input = base({ runs, importedDocument });
      expect(flightDataForExport(input)['c1']).toBeDefined();
      const next = deleteConfig([CONFIG, { ...CONFIG, id: 'keep', isDefault: false }], 'c1', 'c1');
      const data = flightDataForExport({ ...input, ...next });
      expect(data).toEqual({});
      const xml = exportOrk({ name: tree.name, tree, launch: DEFAULT_CONDITIONS,
        configs: next.savedConfigs.map(c => ({ ...c, motors: {} })), activeConfigId: next.activeConfigId,
        motors: { m1: { designation: 'H128W', diameter: 0.029, length: 0.1, delay: 10 } }, flightData: data });
      expect(xml).not.toContain('<flightdata');
      expect(xml).not.toContain('configid="c1"');
      expect(xml).not.toContain('<configid>c1</configid>');
      const reopened = importOrk(xml);
      expect(reopened.configs).toHaveLength(2);
      expect(reopened.storedSimulations ?? []).toHaveLength(0);
    }
  });

  const file = (name: string, altitude: number, maxMach = RUN.maxMach) => importOrk(exportOrk({ name,
    tree: { name, components: [{ type: 'stage', children: [
      { type: 'bodytube', length: 0.3, outerRadius: 0.02, thickness: 0.001 },
    ] }] }, launch: DEFAULT_CONDITIONS,
    configs: [{ id: 'c1', name: 'Main', isDefault: true, motors: {} }], activeConfigId: 'c1',
    flightData: { c1: { ...summaryOf(RUN), maxAltitude: altitude, maxMach } },
  }));

  it('does not print Infinity in the Max Mach cell of an imported summary', () => {
    const [run] = importedSummaryRuns(file('Imported', 123, 1e308));
    expect(run?.maxMach).toBe(1e308);
    const column = RUN_SUMMARY_COLUMNS.find(c => c.id === 'maxMach')!;
    expect(summaryCell(column, run!, INITIAL_UNITS)).toBe('—');
  });

  it('historical fallback belongs only to the opened document, never global history', () => {
    const a = file('A', 123);
    const b = file('B', 456);
    const runsA = importedSummaryRuns(a);
    const runs = [...runsA, ...importedSummaryRuns(b, runsA)];
    // Same config AND source run ID, differing summaries. Edits invalidate app flights.
    const input = base({ runs, designKey: 'edited', importedDocument: summaryDocument(b) });
    expect(flightDataForExport(input)['c1']).toMatchObject({ maxAltitude: 456, runId: 'r1', importedSummary: true });
    expect(flightDataForExport({ ...input, importedDocument: summaryDocument(a) })['c1']!.maxAltitude).toBe(123);
    expect(flightDataForExport({ ...input, importedDocument: undefined })).toEqual({});
    expect(flightDataForExport({ ...input, savedConfigs: [] })).toEqual({});
  });

  it.each([' c1 ', '\tc1\r\n', ' ', '\t\r\n'])('preserves exact configuration IDs through provenance and re-export (%j)', (paddedId) => {
    const configs = [
      { id: paddedId, name: 'Padded', isDefault: false, motors: {} },
      { id: 'c1', name: 'Plain', isDefault: true, motors: {} },
    ];
    const xml = exportOrk({ name: 'Exact IDs', tree: file('Tree', 123).tree,
      configs, activeConfigId: 'c1', launch: DEFAULT_CONDITIONS,
      flightData: {
        [paddedId]: { ...summaryOf(RUN), maxAltitude: 123, aeroModel: 'classic', rogersKbf: false },
        c1: { ...summaryOf(RUN), maxAltitude: 456 },
      },
    }).replace(/<launchaltitude>[^<]*<\/launchaltitude>/g, (() => {
      let index = 0;
      return () => `<launchaltitude>${++index * 100}</launchaltitude>`;
    })());
    const imported = importOrk(xml);
    expect(imported.configs.map((c) => c.id)).toEqual([paddedId, 'c1']);
    expect(imported.launch?.launchAltitudeM).toBe(200); // Second simulation matches the default exactly.
    const simulations = xml.match(/<simulation status=[\s\S]*?<\/simulation>/g)!;
    const selectedPadded = importOrk(xml.replace(' default="true"', '')
      .replace(/(<motorconfiguration configid="[^"]*")>/, '$1 default="true">')
      .replace(simulations.join('\n    '), [...simulations].reverse().join('\n    ')));
    expect(selectedPadded.chosenConfigId).toBe(paddedId);
    expect(selectedPadded.launch?.launchAltitudeM).toBe(100);
    expect(imported.storedSimulations?.map((s) => s.configId)).toEqual([paddedId, 'c1']);
    const runs = importedSummaryRuns(imported);
    expect(runs.map((r) => [r.flightConfigId, r.flightConfig, r.maxAltitude]))
      .toEqual([[paddedId, 'Padded', 123], ['c1', 'Plain', 456]]);
    // Identical source IDs and summaries still belong to distinct configurations.
    const equalSummaries = { ...imported, storedSimulations: imported.storedSimulations!.map((s) => ({
      ...s, data: imported.storedSimulations![0]!.data,
    })) };
    expect(importedSummaryRuns(equalSummaries)).toHaveLength(2);
    expect(importedSummaryRuns(imported, runs)).toEqual([]);
    const document = JSON.parse(JSON.stringify(summaryDocument(imported)));
    const selected = flightDataForExport(base({ runs, savedConfigs: configs, importedDocument: document }));
    expect(Object.keys(selected)).toEqual([paddedId, 'c1']);
    expect(selected[paddedId]).toMatchObject({ maxAltitude: 123, aeroModel: 'classic', importedSummary: true });
    expect(selected.c1).toMatchObject({ maxAltitude: 456, aeroModel: 'supersonic', importedSummary: true });
    const reopened = importOrk(exportOrk({ name: imported.name, tree: imported.tree,
      configs: imported.configs, activeConfigId: 'c1', launch: DEFAULT_CONDITIONS, flightData: selected }));
    expect(reopened.configs.map((c) => c.id)).toEqual([paddedId, 'c1']);
    // Preserved summaries re-export OUTDATED (RES-1d); everything else round-trips.
    expect(reopened.storedSimulations).toEqual(imported.storedSimulations!.map((s) => ({ ...s, status: 'outdated' })));
    expect(importedSummaryRuns(reopened, runs)).toEqual([]);
  });

  it.each(['dedup', 'undo'] as const)('preserves file provenance independently of the fuller report (%s)', (action) => {
    localStorage.clear();
    const original = { ...RUN, maxAltitude: 123 };
    addRuns([original]);
    if (action === 'undo') deleteRun(original.id);
    const imported = file('Original file', 123);
    const document = summaryDocument(imported);
    const plan = planSummaryImport(imported, loadRuns());
    expect(plan.runs).toHaveLength(action === 'undo' ? 1 : 0);
    appendImportedRuns(plan.runs);
    if (action === 'undo') restoreRun(original, null);
    const runs = loadRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.importedSummary).toBeUndefined();
    expect(runs[0]!.designKey).toBe('design-A');
    const selected = flightDataForExport(base({ runs, designKey: 'edited', importedDocument: document }));
    const xml = exportOrk({ name: imported.name, tree: { ...imported.tree, name: 'Edited name' },
      launch: DEFAULT_CONDITIONS, configs: imported.configs, activeConfigId: 'c1', flightData: selected });
    expect(xml).toContain('<simulation status="outdated">');
    expect(xml).not.toContain('notsimulated');
    expect(importOrk(xml).storedSimulations![0]!.data).toEqual(summaryOf(original));
    expect(document!.name).toBe('Original file');
    expect(document!.storedSimulations[0]!.name).toBe(imported.storedSimulations![0]!.name);
    localStorage.clear();
  });

  it('historical summary metadata stays unknown after current motor, delay and conditions change', () => {
    localStorage.clear();
    const original = importOrk(exportOrk({
      name: 'Historical metadata', tree: { name: 'Historical metadata', components: [{ type: 'stage', children: [
        { type: 'bodytube', id: 'm1', motorMount: true, length: 0.3, outerRadius: 0.02, thickness: 0.001 },
      ] }] },
      launch: { ...DEFAULT_CONDITIONS, windAverage: 4.5 },
      motors: { m1: { designation: 'B6', manufacturer: 'Estes', diameter: 0.018, length: 0.07, delay: 4 } },
      configs: [{ id: 'c1', name: 'Main', isDefault: true, motors: { m1: {
        designation: 'B6', manufacturer: 'Estes', diameter: 0.018, length: 0.07, delay: 4,
      } } }], activeConfigId: 'c1', flightData: { c1: { ...summaryOf(RUN), maxAltitude: 123 } },
    }));
    expect(Object.values(original.configs[0]!.motors)[0]).toMatchObject({ designation: 'B6', delay: 4 });
    expect(original.launch?.windAverage).toBe(4.5);
    addRuns(importedSummaryRuns(original));
    const historical = loadRuns();
    const changedConfigs = original.configs.map((c) => ({ ...c, motors: Object.fromEntries(
      Object.entries(c.motors).map(([id, m]) => [id, { ...m, designation: 'C6', delay: 7 }]),
    ) }));
    const reopened = importOrk(exportOrk({ name: original.name, tree: original.tree,
      motors: changedConfigs[0]!.motors,
      configs: changedConfigs, activeConfigId: 'c1', launch: { ...DEFAULT_CONDITIONS, windAverage: 12 },
      flightData: flightDataForExport(base({ runs: historical, importedDocument: summaryDocument(original) })),
    }));
    expect(Object.values(reopened.configs[0]!.motors)[0]).toMatchObject({ designation: 'C6', delay: 7 });
    expect(reopened.launch?.windAverage).toBe(12);
    for (const run of [...historical, ...importedSummaryRuns(reopened)]) {
      expect(run.id).toBe('r1');
      expect(run.maxAltitude).toBe(123);
      expect(run.motor).toBe('');
      expect(Number.isFinite(run.delayS)).toBe(false);
      expect(Number.isFinite(run.windAvg)).toBe(false);
      expect(run.windLevels).toBeUndefined();
      expect(run.conditionsKey).toBeUndefined();
      expect(run.comments).toContain('historical motor, delay, launch conditions');
    }
    localStorage.clear();
  });

  it.each([2, 499, 500])('importing an old duplicate preserves history and export precedence (%s existing)', (count) => {
    localStorage.clear();
    const newer = { ...RUN, id: 'newer', when: 2, maxAltitude: 456 };
    const older = { ...RUN, id: 'older', when: 1, maxAltitude: 123 };
    const history = [newer, ...Array.from({ length: count - 2 }, (_, i) => ({ ...older, id: `old-${i}` })), older];
    addRuns(history);
    const before = loadRuns();
    const selected = flightDataForExport(base({ runs: before }));
    expect(selected['c1']!.maxAltitude).toBe(456);
    const imported = { name: 'File', storedSimulations: [
      ...history.slice(1).map((r) => ({ name: 'Duplicate', configId: 'c1', data: summaryOf(r) })),
      ...(count === 500 ? ['first-new'] : ['first-new', 'second-new']).map((runId) => ({ name: 'New', configId: 'c1',
        data: { ...summaryOf(older), runId } })),
    ] };
    const plan = planSummaryImport(imported, before);
    const after = appendImportedRuns(plan.runs);
    expect(after.slice(0, count)).toEqual(before);
    expect(after.slice(count).map((r) => r.id)).toEqual(count === 500 ? [] : count === 499 ? ['first-new'] : ['first-new', 'second-new']);
    expect(flightDataForExport(base({ runs: after }))).toEqual(selected);
    expect(summaryImportCounts(plan, after)).toEqual({ added: Math.min(2, 500 - count), updated: 0, alreadySaved: count - 1, notKept: count >= 499 ? 1 : 0 });
    expect(runCapNote(runsEvictedByLastWrite(), runsUnsavedByLastWrite())).toBe('');
    const again = planSummaryImport(imported, loadRuns());
    expect(again.runs).toEqual([]);
    localStorage.clear();
  });

  it.each([
    ['classic', false, 'classic', false],
    ['classic', true, 'classic', false],
    ['supersonic', true, 'supersonic', false],
    ['classic', true, 'auto', false],
    ['auto-supersonic', true, 'auto', true],
    ['hybrid', true, 'hybrid', false],
  ] as const)('saves/loads %s (Kbf=%s) with its aero provenance',
    (aeroModel, rogersKbf, aeroMode, autoSupersonic) => {
      const run = { ...RUN, aeroModel, rogersKbf, lastDeploymentGroundSpeed: 35.4, lastBurnoutOptimalDelayS: 5 } as SimRun;
      const flightData = flightDataForExport(base({
        runs: [run], model: { aeroMode, effectiveKbf: rogersKbf, autoSupersonic },
      }));
      expect(flightData['c1']).toEqual(summaryOf(run));
      expect(flightData['c1']!.aeroModel).toBe(aeroModel);
      const xml = exportOrk({
        name: 'Save regression',
        tree: { name: 'Save regression', components: [{ type: 'stage', children: [
          { type: 'bodytube', length: 0.3, outerRadius: 0.02, thickness: 0.001 },
        ] }] },
        launch: { ...DEFAULT_CONDITIONS, windAverage: 4.5 },
        configs: [{ id: 'c1', name: 'Main', isDefault: true, motors: {} }],
        activeConfigId: 'c1', flightData,
      });
      expect(xml).toContain('<simulation status="uptodate">');
      expect(xml).toContain('<calculator>BarrowmanCalculator</calculator>');
      expect(xml).toContain('<flightdata maxaltitude="1234.5" maxvelocity="210.1"'
        + ' maxacceleration="190.2" maxmach="0.62" timetoapogee="15.9" flighttime="88.4"'
        + ' groundhitvelocity="5.6" launchrodvelocity="19.3" deploymentvelocity="35.4" optimumdelay="5"/>');
      expect(xml).toContain('primarymountoptimumdelay="7"');
      expect(xml).toContain('firstopeningairspeed="12.1"');
      expect(xml).toContain(`>${aeroModel}</aeromodel>`);
      const loaded = importOrk(xml);
      expect(loaded.chosenConfigId).toBe('c1');
      expect(loaded.configs.map((c) => c.name)).toEqual(['Main']);
      expect(loaded.launch?.windAverage).toBe(4.5);
      // Run provenance stays separate from the current aero preference.
      expect(loaded).not.toHaveProperty('aeroModel');
      expect(loaded.storedSimulations?.[0]?.data).toEqual(summaryOf(run));
      expect(importedSummaryRuns(loaded, [run])).toEqual([]);
      // A later Save goes through the actual selector, not just summaryOf.
      const summaries = importedSummaryRuns(loaded);
      expect(summaries[0]).toMatchObject({ velocityAtDeployment: 12.1, lastDeploymentGroundSpeed: 35.4 });
      const preserved = { runs: summaries, importedDocument: summaryDocument(loaded) };
      const savedAgain = flightDataForExport(base(preserved));
      expect(savedAgain['c1']).toEqual({ ...summaryOf(run), importedSummary: true });
      const secondXml = exportOrk({ name: loaded.name, tree: loaded.tree,
        launch: DEFAULT_CONDITIONS, configs: loaded.configs, activeConfigId: 'c1', flightData: savedAgain });
      expect(secondXml).toContain('<simulation status="outdated">');
      const reopened = importedSummaryRuns(importOrk(secondXml));
      expect(summaryOf(reopened[0]!)).toEqual(summaryOf(summaries[0]!));
      for (const key of ['designKey', 'conditionsKey', 'motorSetKey', 'nozzleStages', 'physicsRevision', 'delayResolution'] as const) {
        expect(reopened[0]![key], key).toBeUndefined();
        expect(summaries[0]![key], key).toBeUndefined();
      }
      expect(flownAutoDelays(base(preserved))).toEqual({});
      expect(flightDataForExport(base({ ...preserved, savedConfigs: [] }))).toEqual({});
      expect(flightDataForExport(base({ ...preserved, runs: [...summaries, RUN] }))['c1']).toEqual(summaryOf(RUN));
    });

  it('writes the run for a configuration whose design, conditions, model and motors all match', () => {
    expect(ids()).toEqual(['c1']);
  });

  it('writes the run for a configuration whose id is also a prototype key', () => {
    // Audit 2026-09-22: `out['constructor']` was Object itself, so the run
    // was skipped as "already written" and the .ork saved that configuration
    // as notsimulated. The id is file text, kept verbatim.
    const out = flightDataForExport(base({
      runs: [{ ...RUN, flightConfigId: 'constructor' } as SimRun],
      savedConfigs: [{ ...CONFIG, id: 'constructor' } as SavedConfig],
      activeConfigId: 'constructor',
    }));
    expect(Object.keys(out)).toEqual(['constructor']);
    expect(out['constructor']!.maxAltitude).toBe(1234.5);
  });

  it('Dec21:S1a-b1 separates last ground speed from first-opening airspeed', () => {
    const result = flightDataForExport(base({ runs: [{ ...RUN, lastDeploymentGroundSpeed: 35.4 }] }));
    expect(result['c1']).toMatchObject({ deploymentVelocity: 35.4, firstOpeningAirspeed: 12.1 });
    const older = flightDataForExport(base())['c1'];
    expect(older).toMatchObject({ firstOpeningAirspeed: 12.1 });
    expect(older).not.toHaveProperty('deploymentVelocity');
  });

  it.each(['old app', 'new app', 'desktop', 'without ground speed', 'without deployment'] as const)(
    'Dec21:S1a-b1 keeps the deployment basis on reopen and resave for %s', kind => {
      const legacy = kind === 'old app';
      const desktop = kind === 'desktop';
      const hasGround = kind !== 'without ground speed' && kind !== 'without deployment';
      const opening = kind === 'without deployment' ? null : 12.1;
      const run = { ...RUN, velocityAtDeployment: opening, lastDeploymentGroundSpeed: hasGround ? 35.4 : null };
      const data = summaryOf(run);
      if (legacy || desktop) {
        delete data.firstOpeningAirspeed;
        data.deploymentVelocity = 12.1;
      }
      const input = { name: 'Speed basis', tree: { components: [{ type: 'stage' as const, children: [
        { type: 'bodytube' as const, length: 0.3, outerRadius: 0.02 },
      ] }] }, launch: DEFAULT_CONDITIONS, configs: [{ id: 'c1', name: 'Main', isDefault: true, motors: {} }],
      activeConfigId: 'c1' };
      let xml = exportOrk({ ...input, flightData: { c1: data } });
      if (desktop) xml = xml.replace(/creator="[^"]+"/, 'creator="OpenRocket 26.11"');
      const imported = importOrk(xml);
      expect(importedSummaryRuns(imported, [run])).toEqual([]);
      const summaries = importedSummaryRuns(imported);
      expect(summaries).toHaveLength(1);
      expect(summaries[0]?.velocityAtDeployment).toBe(opening);
      if (opening !== null) {
        const column = RUN_SUMMARY_COLUMNS.find(c => c.id === 'velocityAtDeployment')!;
        expect(summaryCell(column, summaries[0]!, INITIAL_UNITS)).toContain(
          legacy ? 'basis and device unknown' : desktop ? 'ground speed at last deployment' : 'first-opening airspeed',
        );
      }
      const saved = preserveImportedFlightSummaries(summaryDocument(imported), input.configs);
      const again = exportOrk({ ...input, flightData: saved });
      if (legacy) {
        expect(again).toContain('storeddeploymentspeed="12.1"');
        expect(again).not.toContain('deploymentvelocity=');
      } else if (desktop) {
        expect(again).toContain('deploymentvelocity="12.1"');
        expect(again).not.toContain('storeddeploymentspeed=');
      } else if (!hasGround) expect(again).not.toContain('deploymentvelocity=');
      else expect(again).toContain('deploymentvelocity="35.4"');
      expect(importedSummaryRuns(importOrk(again), [run])).toEqual([]);
      expect(importedSummaryRuns(importOrk(again))[0]?.velocityAtDeployment).toBe(opening);
    });

  it('Dec21:S1a-b1 preserves both speeds when the opening speed fell back to unknown basis', () => {
    const input = { name: 'Fallback', tree: { components: [{ type: 'stage' as const, children: [
      { type: 'bodytube' as const, length: 0.3, outerRadius: 0.02 },
    ] }] }, launch: DEFAULT_CONDITIONS, configs: [{ id: 'c1', name: 'Main', isDefault: true, motors: {} }],
    activeConfigId: 'c1' };
    const data = summaryOf({ ...RUN, storedDeploymentBasis: 'unknown', lastDeploymentGroundSpeed: 35.4 });
    const xml = exportOrk({ ...input, flightData: { c1: data } });
    const opened = importOrk(xml);
    const summary = importedSummaryRuns(opened)[0]!;
    expect(opened.storedSimulations?.[0]?.data).not.toHaveProperty('desktopDeploymentSpeed');
    expect(summary).toMatchObject({ velocityAtDeployment: 12.1, lastDeploymentGroundSpeed: 35.4, storedDeploymentBasis: 'unknown' });
    const column = RUN_SUMMARY_COLUMNS.find(c => c.id === 'velocityAtDeployment')!;
    expect(summaryCell(column, summary, INITIAL_UNITS)).toContain('basis and device unknown');
    expect(xml).not.toContain('firstopeningairspeed');
    expect(summaryOf(summary)).toMatchObject({ storedDeploymentSpeed: 12.1, deploymentVelocity: 35.4 });
  });

  it('Dec21:S1a-b1 upgrades an older browser row when opening the same tagged flight', () => {
    const data = summaryOf({ ...RUN, lastDeploymentGroundSpeed: 35.4 });
    const incoming = { name: 'Flight', storedSimulations: [{ name: 'Flight', configId: 'c1', data }] };
    const old = { ...data, firstOpeningAirspeed: undefined, deploymentVelocity: undefined, storedDeploymentSpeed: 12.1 };
    const previous = importedSummaryRuns({ ...incoming, storedSimulations: [{ ...incoming.storedSimulations[0]!, data: old }] });
    const local = addRuns(previous);
    try {
      const plan = planSummaryImport(incoming, local);
      expect(plan.runs).toEqual([]);
      const saved = appendImportedRuns(plan.runs, plan.updatedRuns, plan.warningMergeBudget);
      expect(saved).toHaveLength(1);
      expect(saved[0]).toMatchObject({ id: previous[0]!.id, velocityAtDeployment: 12.1, lastDeploymentGroundSpeed: 35.4 });
      const conflict = { ...incoming, storedSimulations: [{ ...incoming.storedSimulations[0]!, data: { ...data, deploymentVelocity: 40 } }] };
      expect(planSummaryImport(conflict, saved).runs).toHaveLength(1);
    } finally {
      localStorage.clear();
    }
  });

  it('Dec21:S1a-1 discloses the omission of a matching Working settings flight', () => {
    const notes: string[] = [];
    const loose = { ...RUN, flightConfigId: undefined };
    const input = base({ runs: [loose], activeConfigId: null, savedConfigs: [] });
    expect(flightDataForExport(input, {}, notes)).toEqual({});
    expect(notes).toEqual([expect.stringContaining('Working settings')]);
    notes.length = 0;
    flightDataForExport({ ...input, runs: [{ ...loose, batch: true }] }, {}, notes);
    expect(notes).toEqual([]);
    const omissionNotes = (over: Partial<FlightDataForExportInput>, includeWorking = true) => {
      const notes: string[] = [];
      flightDataForExport({ ...input, ...over }, {}, notes, includeWorking);
      return notes;
    };
    expect.soft(omissionNotes({}, false), 'bundle carries the flight').toEqual([]);
    expect.soft(omissionNotes({ refusedMountIds: ['second'] }), 'refused mount').toEqual([]);
    expect.soft(omissionNotes({ mountIds: [...input.mountIds, 'second'],
      unmatchedRefs: { second: { designation: 'Unknown', manufacturer: 'Unknown', diameter: 0.024, length: 0.1, delay: 0 } } }),
    'unmatched reference').toEqual([]);
  });

  it.each([5, undefined])('Dec21:S1a-b2 round-trips a mount delay of 7 s with last-burnout delay %s', lastBurnoutOptimalDelayS => {
    const run = { ...RUN, lastBurnoutOptimalDelayS };
    const input = { name: 'Staggered burnout', tree: { components: [{ type: 'stage' as const, children: [
      { type: 'bodytube' as const, length: 0.3, outerRadius: 0.02 },
    ] }] }, launch: DEFAULT_CONDITIONS, configs: [{ id: 'c1', name: 'Main', isDefault: true, motors: {} }],
    activeConfigId: 'c1' };
    const xml = exportOrk({ ...input, flightData: flightDataForExport(base({ runs: [run] })) });
    if (lastBurnoutOptimalDelayS === undefined) expect(xml).not.toContain(' optimumdelay=');
    else expect(xml).toContain('optimumdelay="5"');
    expect(xml).toContain('primarymountoptimumdelay="7"');
    const reopened = importOrk(xml);
    expect(importedSummaryRuns(reopened)[0]).toMatchObject({
      optimumDelayS: 7, lastBurnoutOptimalDelayS: lastBurnoutOptimalDelayS ?? null,
    });
    expect(importedSummaryRuns(reopened, [run])).toEqual([]);
    expect(exportOrk({ ...input, flightData: preserveImportedFlightSummaries(summaryDocument(reopened), input.configs) }))
      .toContain('primarymountoptimumdelay="7"');
    if (lastBurnoutOptimalDelayS === undefined) {
      const legacyXml = xml.replace(' primarymountoptimumdelay="7"', '')
        .replace('<flightdata ', '<flightdata optimumdelay="7" ');
      const legacy = importOrk(legacyXml);
      expect(importedSummaryRuns(legacy)[0]).toMatchObject({ optimumDelayS: 7, lastBurnoutOptimalDelayS: null });
      const v258History = planSummaryImport(legacy, [{ ...run, lastBurnoutOptimalDelayS: 5 }]);
      expect(v258History.runs).toEqual([]);
      expect(v258History.updatedRuns).toEqual([]);
      const resaved = exportOrk({ ...input, flightData: preserveImportedFlightSummaries(summaryDocument(legacy), input.configs) });
      expect(resaved).toContain('primarymountoptimumdelay="7"');
      expect(resaved).not.toContain(' optimumdelay=');
    } else {
      const previous = { ...run, lastBurnoutOptimalDelayS: null };
      const plan = planSummaryImport(reopened, [previous]);
      expect(plan.runs).toEqual([]);
      expect(plan.updatedRuns).toEqual([{ ...previous, lastBurnoutOptimalDelayS: 5 }]);
      expect(summaryImportCounts(plan, plan.updatedRuns)).toMatchObject({ updated: 1, alreadySaved: 0 });
      // A full store keeps the row without the figure: nothing was updated.
      expect(summaryImportCounts(plan, [previous])).toMatchObject({ updated: 0, alreadySaved: 1 });
    }
  });

  it('Dec21:S1a-b2 keeps the primary-mount delay in the identity of a stored run', () => {
    const run = { ...RUN, lastBurnoutOptimalDelayS: 5 };
    const opened = { name: 'Staggered burnout', storedSimulations: [{ name: 'Flight', configId: 'c1', data: summaryOf(run) }] };
    expect(planSummaryImport(opened, [run]).runs).toEqual([]);
    expect(planSummaryImport(opened, [{ ...run, optimumDelayS: 8 }]).runs).toHaveLength(1);
  });

  it.each([false, true])('Dec21:S1a-b2 preserves delay-only summaries (desktop basis %s)', desktop => {
    const run = { ...RUN, maxAltitude: NaN, maxVelocity: NaN, maxAcceleration: NaN, maxMach: NaN,
      timeToApogee: NaN, totalFlightTime: NaN, groundHitVelocity: NaN, rodExitVelocity: NaN,
      velocityAtDeployment: null, optimumDelayS: desktop ? null : 7, lastBurnoutOptimalDelayS: desktop ? 5 : null };
    const xml = exportOrk({ name: 'Delay only', tree: { components: [{ type: 'stage', children: [
      { type: 'bodytube', length: 0.3, outerRadius: 0.02 },
    ] }] }, launch: DEFAULT_CONDITIONS, configs: [{ ...CONFIG, motors: {} }], activeConfigId: 'c1',
    flightData: { c1: summaryOf(run) } });
    expect(xml).toContain(`primarymountoptimumdelay="${desktop ? 'unknown' : '7'}"`);
    expect(importedSummaryRuns(importOrk(xml))).toMatchObject([{
      optimumDelayS: run.optimumDelayS, lastBurnoutOptimalDelayS: run.lastBurnoutOptimalDelayS,
    }]);
  });

  it('writes desktop summary values in its units and records the app-only values separately', () => {
    const out = flightDataForExport(base());
    expect(out['c1']).toEqual({
      runId: 'r1',
      aeroModel: 'supersonic',
      rogersKbf: true,
      maxAltitude: 1234.5,
      maxVelocity: 210.1,
      maxAcceleration: 190.2,
      maxMach: 0.62,
      timeToApogee: 15.9,
      flightTime: 88.4,
      groundHitVelocity: 5.6,
      launchRodVelocity: 19.3,
      firstOpeningAirspeed: 12.1,
      primaryMountOptimumDelay: 7,
    });
    // The ONE mapping — `summaryOf` sat unreferenced in App.tsx while this
    // function built the identical literal inline, so a units or field-name fix
    // made in the obvious place changed nothing in the file that came out.
    expect(out['c1']).toEqual(summaryOf(RUN));
  });
});

describe('flightDataForExport — each refusal, one at a time', () => {
  it('refuses a run whose DESIGN has changed since it flew', () => {
    expect(ids({ designKey: 'design-B' })).toEqual([]);
  });

  it('refuses a run whose launch CONDITIONS have changed', () => {
    expect(ids({ conditionsKey: 'cond-B' })).toEqual([]);
  });

  it('refuses a run flown on a DIFFERENT aero model', () => {
    expect(ids({ model: { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false } }))
      .toEqual([]);
  });

  it('refuses a run whose model is UNKNOWN, not just different', () => {
    // A run predating the field. `runMatchesModel` returns null, and null is a
    // refusal here — "I cannot tell" must never be written as "it matches".
    const old = { ...RUN, aeroModel: undefined } as unknown as SimRun;
    expect(ids({ runs: [old] })).toEqual([]);
  });

  it('refuses a run with no pressure-thrust stamp on a nozzle-bearing design', () => {
    // The v0.119 kernel change. None of the design/conditions/model keys can
    // see a KERNEL change, so without this a pre-v0.119 run of a design that
    // carries a nozzle would be written as that configuration's current result.
    const unstamped = { ...RUN, nozzleStamp: undefined } as unknown as SimRun;
    expect(ids({ runs: [unstamped], hasNozzle: true })).toEqual([]);
    // ...and is fine when the design has no nozzle for the term to apply to.
    expect(ids({ runs: [unstamped], hasNozzle: false })).toEqual(['c1']);
  });

  it('refuses a run whose MOTOR SET no longer matches', () => {
    expect(ids({ motorSetKeyOf: () => 'set-B' })).toEqual([]);
  });

  it('refuses a run whose configuration no longer exists', () => {
    expect(ids({ savedConfigs: [] })).toEqual([]);
  });

  it('refuses a run with no configuration id at all', () => {
    const loose = { ...RUN, flightConfigId: undefined } as unknown as SimRun;
    expect(ids({ runs: [loose] })).toEqual([]);
  });
});

describe('flightDataForExport — the rules that are about OTHER configurations', () => {
  const OTHER: SavedConfig = {
    id: 'c2', name: 'Booster test', isDefault: false, motors: { m1: MOTOR },
  } as unknown as SavedConfig;
  const RUN2 = { ...RUN, id: 'r2', flightConfigId: 'c2' } as SimRun;

  it('FC-4 qualifies each configuration against its own resolved physics, including detached flights', () => {
    const input = { runs: [RUN, { ...RUN2, designKey: 'other-layer' }], savedConfigs: [CONFIG, OTHER], activeConfigId: 'c1',
      configurationState: (id: string | null) => ({ designKey: id === 'c2' ? 'other-layer' : 'changed-layer',
        hasNozzle: false, motors: [['m1', MOTOR]] as [string, MountMotor][] }) };
    expect(ids(input)).toEqual(['c2']);
    const detached = { ...RUN, flightConfigId: undefined } as SimRun;
    expect(flownAutoDelays(base({ ...input, activeConfigId: null, runs: [detached] }))).toEqual({});
  });

  it('exports a NON-active configuration’s stored result too', () => {
    // The user has since switched configurations; the others' results are still
    // theirs to save.
    expect(ids({
      runs: [RUN, RUN2], savedConfigs: [CONFIG, OTHER], activeConfigId: 'c1',
    }).sort()).toEqual(['c1', 'c2']);
  });

  it('refuses an unverified inactive pad weighing even without configurationState', () => {
    const motor = { ...MOTOR, meta: { ...MOTOR.meta, autoDelay: true } };
    const motors: [string, MountMotor][] = [['m1', motor]];
    const input = base({ runs: [{ ...RUN2, delayResolution: testResolution(motors, [7]) }],
      savedConfigs: [CONFIG, { ...OTHER, motors: { m1: motor } }] });
    expect(flownAutoDelays(input)).toHaveProperty('c2');
    expect(flightDataForExport(input)).toHaveProperty('c2');
    input.savedConfigs = [CONFIG, { ...OTHER, motors: { m1: { ...motor, padMassKg: 0.7 } } }];
    expect(flownAutoDelays(input)).not.toHaveProperty('c2');
    expect(flightDataForExport(input)).not.toHaveProperty('c2');
  });

  it('charges the hardware term ONLY to the active configuration', () => {
    // A non-active configuration's run keeps matching only if it flew with no
    // hardware — refusal is the safe direction for numbers written into a file.
    const keyOf = (_m: [string, MountMotor][], hw: number) => (hw === 0 ? 'set-A' : 'set-hw');
    expect(ids({
      runs: [RUN, RUN2], savedConfigs: [CONFIG, OTHER], activeConfigId: 'c1',
      motorSetKeyOf: keyOf, hardwareDeltaKg: 0.25,
    })).toEqual(['c2']);
  });

  it('ignores a configuration motor whose mount no longer exists', () => {
    // configSync writes the working set verbatim, so a stored config can hold a
    // stale mount id the run's own key never had. Filtering by the live mounts
    // keeps that from costing the configuration its result.
    const stale = {
      ...OTHER, motors: { m1: MOTOR, gone: MOTOR },
    } as unknown as SavedConfig;
    const keyOf = (m: [string, MountMotor][]) => (m.length === 1 ? 'set-A' : 'set-stale');
    expect(ids({
      runs: [RUN2], savedConfigs: [stale], activeConfigId: 'c1',
      mountIds: ['m1'], motorSetKeyOf: keyOf,
    })).toEqual(['c2']);
  });

  it('takes the NEWEST qualifying run per configuration and ignores older ones', () => {
    const newer = { ...RUN, id: 'r0', maxAltitude: 999 } as SimRun;
    const out = flightDataForExport(base({ runs: [newer, RUN] }));
    expect(Object.keys(out)).toEqual(['c1']);
    expect(out['c1']!.maxAltitude).toBe(999);
  });
});

/**
 * THE DELAY A RUN FLEW (audit 2026-09-22). The motor-set key carries each
 * motor's SPEC delay — the one the file's `<delay>` names — never an auto-delay
 * optimum, which is only known after flying. So an auto-delay run matched its
 * configuration, and its flight went into the file under a delay it never
 * flew. Measured on the starter rocket (classic + Kbf, the default) with an
 * Estes C6 whose spec says 3 s: auto flew 5 s, and the file said the chute
 * opened at 3.81 m/s where the 3 s motor it names deploys at 16.81 m/s.
 */
describe('flightDataForExport — the flown delay must be the one the file names', () => {
  const withDelay = (delay: number): MountMotor =>
    ({ ...MOTOR, spec: { ...MOTOR.spec, ejectionDelay: delay } }) as MountMotor;

  it('refuses a fixed-delay run that flew a delay other than its configuration’s', () => {
    // RUN flew 7 s; the configuration's motor now says 3 s, with the same key.
    expect(ids({ assigned: [['m1', withDelay(3)]] })).toEqual([]);
  });

  it('refuses fixed-delay evidence after the configuration switches to Auto at the same number', () => {
    const auto = { ...MOTOR, meta: { ...MOTOR.meta, autoDelay: true } } as MountMotor;
    expect(ids({ assigned: [['m1', auto]] })).toEqual([]);
  });

  it('checks the complete delay vector independently of the scalar primary', () => {
    const booster = withDelay(0);
    const staged = (primary: string) => ids({
      runs: [{ ...RUN, motorDataKey: motorDataKeyOf([['b', booster], ['m1', MOTOR]]),
        delayResolution: testResolution([['b', booster], ['m1', MOTOR]], [0, 7]),
      }],
      assigned: [['b', booster], ['m1', MOTOR]], mountIds: ['b', 'm1'],
      primaryMountOf: () => primary,
    });
    expect(staged('m1')).toEqual(['c1']);
    expect(staged('b')).toEqual(['c1']);
  });

  it('reads a NON-active configuration against its own motors', () => {
    const other = {
      id: 'c2', name: 'Longer delay', isDefault: false, motors: { m1: withDelay(10) },
    } as unknown as SavedConfig;
    const run2 = { ...RUN, id: 'r2', flightConfigId: 'c2' } as SimRun;
    expect(ids({ runs: [run2], savedConfigs: [CONFIG, other] })).toEqual([]);
    expect(ids({ runs: [{ ...run2, delayS: 10,
      delayResolution: testResolution([['m1', withDelay(10)]], [10]),
    } as SimRun], savedConfigs: [CONFIG, other] })).toEqual(['c2']);
  });

  it('refuses legacy scalar evidence even when it equals the fixed delay', () => {
    expect(ids({ runs: [{ ...RUN, delayResolution: undefined }] })).toEqual([]);
  });

  it('writes a plugged motor’s run — Infinity is the delay it flew and the one the file names', () => {
    const plugged = withDelay(Infinity);
    expect(ids({ runs: [{ ...RUN, delayS: Infinity,
      delayResolution: testResolution([['m1', plugged]], [Infinity]),
    } as SimRun], assigned: [['m1', plugged]] })).toEqual(['c1']);
  });

  it('exports a fresh plugged flight for a design saved at 8 s Auto before its motor was known as plugged-only', async () => {
    const row = { ...labelMotor('E6-RCT', 'AeroTech', 'old-e6-fixture'), delays: '4,6,8,P' };
    const mounted = mountMotorFromDb(row, { ...MOTOR.spec, designation: row.designation, ejectionDelay: 8 },
      8, MOTOR.ignition, { autoDelay: true });
    const assigned: [string, MountMotor][] = [['m1', mounted]];
    const old = testResolution([['m1', { ...mounted, meta: { ...mounted.meta, manufacturer: 'Fixture', delayPolicyMotor: undefined } }]], [8]);
    const fresh = await solveAutoDelays({ mounts: delayMountsOf(assigned), budget: { probes: 0 },
      probe: () => { throw new Error('factory-plugged motor should not probe'); } });
    const input = (delayResolution: typeof fresh, delayS: number) => base({ assigned,
      savedConfigs: [{ ...CONFIG, motors: { m1: mounted } }],
      runs: [{ ...RUN, delayResolution, delayS, motorDataKey: motorDataKeyOf(assigned) }] });
    expect(flownAutoDelays(input(old, 8))).toEqual({});
    expect(flightDataForExport(input(old, 8))).toEqual({});
    expect(toOrkMotor(mounted, undefined, () => [])).toMatchObject({ designation: 'E6-RCT', delay: Infinity });
    expect(fresh.mounts[0]).toMatchObject({ mode: 'plugged', flownDelay: 'plugged' });
    expect(Object.keys(flightDataForExport(input(fresh, Infinity)))).toEqual(['c1']);
  });

  it.each([
    ['E6-RCT', 'reload', '4,6,8,P', 8, Infinity],
    ['E6', 'SU', '4,6,8,P', 8, 8],
    ['D13W', 'reload', '4,7,10', 8, 8],
    ['G80T', 'SU', '6,7,8,9,10,11,12,13,14', 5, 5],
    ['G80T', 'SU', '6,7,8,9,10,11,12,13,14', 15, 15],
    ['H128W', 'reload', '4,6,8,10', 3, 3],
    ['J615ST-20A', 'reload', '8,12,16,20', 8, 8],
  ] as const)('writes the fresh two-mount summary with unlit %s %s (%s) at %i s Auto',
    async (designation, type, delays, selected, expected) => {
    const row = { ...labelMotor(designation, 'AeroTech', `unlit-${designation}-fixture`), type, delays };
    const tree = { components: [{ type: 'stage' as const, id: 'stage', children: ['m1', 'm2'].map(id => ({
      type: 'bodytube' as const, id, motorMount: true, length: 0.3, outerRadius: 0.02, thickness: 0.001,
    })) }] };
    for (const event of ['never', 'burnout', 'ejectioncharge'] as const) {
      // This one-stage tree has no source for either lower-stage trigger.
      const ignition = { event, delay: 0 };
      const unlit = mountMotorFromDb(row, { ...MOTOR.spec, designation, ejectionDelay: selected },
        selected, ignition, { autoDelay: true });
      const assigned: [string, MountMotor][] = [['m1', MOTOR], ['m2', unlit]];
      const records = Object.fromEntries(assigned);
      const fresh = await solveAutoDelays({ mounts: delayMountsOf(assigned, undefined, tree), budget: { probes: 0 },
        probe: () => { throw new Error('manual and unlit mounts should not probe'); } });
      expect(fresh.mounts.find(m => m.mountId === 'm2')).toMatchObject(expected === Infinity
        ? { mode: 'plugged', flownDelay: 'plugged' } : { mode: 'manual', flownDelay: expected });
      const run = { ...RUN, delayResolution: fresh, motorDataKey: motorDataKeyOf(assigned) };
      const flightData = flightDataForExport(base({ tree, assigned, mountIds: ['m1', 'm2'], runs: [run],
        savedConfigs: [{ ...CONFIG, motors: records }] }));
      expect(flightData['c1']).toEqual(summaryOf(run));
      const motors = orkMotorSet({ records, tree, configKey: 'c1', exLibrary: () => [], first: 'records' });
      const [config] = exportConfigs([{ ...CONFIG, ignitions: { m2: ignition },
        motors: { ...records, m2: { ...unlit, ignition: MOTOR.ignition } } }], tree, () => []);
      expect(config?.motors.m2?.delay).toBe(expected);
      const saved = exportOrk({ name: 'Unlit mount', tree, launch: DEFAULT_CONDITIONS, motors, flightData,
        configs: [config!], activeConfigId: 'c1' });
      expect(saved).toContain('<simulation status="uptodate">');
      expect(Object.values(importOrk(saved).motors)).toContainEqual(expect.objectContaining({ designation, delay: expected, ignitionEvent: event }));
    }
  });

  it('round-trips a combined G80T setting with its raw identity in .ork and .rkt', () => {
    const row = { ...labelMotor('G80T', 'AeroTech'), delays: '6,7,8,9,10,11,12,13,14' };
    const motor = mountMotorFromDb(row, { ...MOTOR.spec, designation: row.designation, ejectionDelay: 9 }, 9, MOTOR.ignition);
    const tree = { components: [{ type: 'stage' as const, id: 'stage', children: [
      { type: 'bodytube' as const, id: 'm1', motorMount: true, length: 0.3, outerRadius: 0.02, thickness: 0.001 },
    ] }] };
    const motors = { m1: toOrkMotor(motor, undefined, () => []) };
    const design = { name: 'G80T setting', tree, motors };
    const ork = importOrk(exportOrk({ ...design, launch: DEFAULT_CONDITIONS, configs: [{ ...CONFIG, motors }], activeConfigId: 'c1' }));
    const rkt = importRkt(exportRkt(design), { catalogue: [row] });
    expect(motor.label).toBe('G80T-14A set to 9 s');
    for (const reopened of [ork, rkt]) {
      expect(Object.values(reopened.motors)).toMatchObject([{ designation: 'G80T', delay: 9 }]);
    }
  });

  it('reopens and exports an off-step manual delay without clamping it', async () => {
    const row = { ...labelMotor('J615ST-20A', 'AeroTech'), type: 'reload' as const, delayAdjustable: true };
    const motor = mountMotorFromDb(row, { ...MOTOR.spec, designation: row.designation, ejectionDelay: 13 }, 13, MOTOR.ignition);
    const tree = { components: [{ type: 'stage' as const, id: 'stage', children: [
      { type: 'bodytube' as const, id: 'm1', motorMount: true, length: 0.3, outerRadius: 0.02, thickness: 0.001 },
    ] }] };
    const motors = { m1: toOrkMotor(motor, undefined, () => []) };
    const xml = exportOrk({ name: 'Off-step simulation', tree, launch: DEFAULT_CONDITIONS, motors,
      configs: [{ ...CONFIG, motors }], activeConfigId: 'c1' });
    const reopened = Object.values(importOrk(xml).configs[0]!.motors)[0]!;
    expect(reopened).toMatchObject({ designation: row.designation, delay: 13 });
    expect(motor.label).toContain('Custom (simulation), 13 s');
    const delayResolution = await solveAutoDelays({ mounts: delayMountsOf([['m1', motor]]),
      budget: { probes: 0 }, probe: () => { throw new Error('manual delay should not probe'); } });
    expect(delayResolution.mounts[0]).toMatchObject({ flownDelay: 13, customDelay: true });
  });
});

/**
 * AUTO DELAY THROUGH A SAVE (seam review of audit 2026-09-22). Neither a .ork
 * nor a .rkt can hold "Auto (optimal)", and a Save wrote the motor's
 * provisional first-flight delay — 0 s for a motor that lists no numeric
 * delay, which reopened firing at burnout. The delay the Auto primary's newest
 * flight of the design as it stands flew is what the file now names, and the
 * flight data written beside it is that flight's.
 */
describe('R7 Batch identity-independent export', () => {
  it.each([
    { autoDelay: false, identity: '/E22' }, { autoDelay: true, identity: '/E22' },
    { autoDelay: false, identity: 'catalogue-id' }, { autoDelay: true, identity: 'catalogue-id' },
  ])('exports recorded delays and flight data for Auto=$autoDelay identity=$identity, rejecting toggles', ({ autoDelay, identity }) => {
    const motor: MountMotor = { ...MOTOR, spec: { ...MOTOR.spec, designation: 'E22', ejectionDelay: 5 },
      meta: { label: 'E22', manufacturer: 'Acme', autoDelay } };
    const assigned: [string, MountMotor][] = [['m1', motor]];
    const resolution = testResolution(assigned, [autoDelay ? 3 : 5]);
    resolution.mounts[0]!.motorIdentity = identity;
    const run: SimRun = JSON.parse(JSON.stringify({ ...RUN, delayS: autoDelay ? 3 : 5,
      motorSetKey: 'm1:Acme/E22:5:automatic:0', motorDataKey: motorDataKeyOf(assigned),
      motorDataKeys: { m1: motorDataKeyOf(assigned) }, delayResolution: resolution }));
    const before = JSON.stringify(run);
    const state = base({ runs: [run], assigned, motorSetKeyOf,
      savedConfigs: [{ ...CONFIG, motors: { m1: motor } }] });
    const flown = flownAutoDelays(state);
    expect(flown).toEqual(autoDelay ? { c1: { m1: 3 } } : {});
    expect(Object.keys(flightDataForExport(state))).toEqual(['c1']);
    const tree = { components: [{ type: 'stage' as const, id: 'stage', children: [
      { type: 'bodytube' as const, id: 'm1', motorMount: true, length: 0.3, outerRadius: 0.02, thickness: 0.001 },
    ] }] };
    const motors = orkMotorSet({ records: { m1: motor }, refs: {}, tree, flown, configKey: 'c1',
      exLibrary: () => [], first: 'records' });
    const xml = exportOrk({ name: 'Historical Batch', tree, launch: DEFAULT_CONDITIONS, motors,
      configs: [{ ...CONFIG, motors }], activeConfigId: 'c1', flightData: flightDataForExport(state) });
    expect(Object.values(importOrk(xml).configs[0]!.motors).map(m => m.delay)).toEqual([autoDelay ? 3 : 5]);
    expect(xml).toContain('<flightdata');
    expect(JSON.stringify(run)).toBe(before);
    const toggled = { ...motor, meta: { ...motor.meta, autoDelay: !autoDelay } };
    const changed = { ...state, assigned: [['m1', toggled]] as [string, MountMotor][] };
    expect(flownAutoDelays(changed)).toEqual({});
    expect(flightDataForExport(changed)).toEqual({});
    const badFingerprint = { ...state, runs: [{ ...run, motorDataKeys: { m1: 'different-curve' } }] };
    expect(flownAutoDelays(badFingerprint)).toEqual({});
    expect(flightDataForExport(badFingerprint)).toEqual({});
  });
});

describe('flownAutoDelays - complete settled vectors', () => {
  const auto = { ...MOTOR, meta: { ...MOTOR.meta, autoDelay: true } } as MountMotor;
  const assigned: [string, MountMotor][] = [['m1', auto], ['side', auto]];
  const run = (delays = [7, 4]): SimRun => ({ ...RUN, motorDataKey: motorDataKeyOf(assigned), delayS: delays[0]!, delayResolution: testResolution(assigned, delays) });
  const input = (over: Partial<FlightDataForExportInput> = {}) => base({
    assigned, mountIds: ['m1', 'side'], runs: [run()], ...over,
  });
  it.each(['create', 'delete', 'create-from-active', 'delete-then-create'] as const)(
    'keeps the flown Auto delay through %s and save without reassigning results', (action) => {
    const tree = { name: 'Auto ownership', components: [{ type: 'stage' as const, id: 'stage', children:
      ['m1', 'side'].map(id => ({ type: 'bodytube' as const, id, motorMount: true,
        length: 0.3, outerRadius: 0.02, thickness: 0.001 })) }] };
    const motors = Object.fromEntries(assigned);
    const history = [{ ...run(), motorSetKey: motorSetKeyOf(assigned, 0), flightConfigId: action === 'create' ? undefined : 'c1' }];
    const before = structuredClone(history);
    const originalMotors = action === 'create-from-active'
      ? { ...motors, m1: { ...auto, spec: { ...auto.spec, designation: 'Old motor' } } } : motors;
    const original = { savedConfigs: [{ ...CONFIG, motors: originalMotors }], activeConfigId: 'c1' };
    const deleted = deleteConfig(original.savedConfigs, 'c1', 'c1');
    const next = action === 'delete' ? deleted
      : createLoadedConfig({ tree, mountMotors: motors, unmatchedRefs: {},
        ...(action === 'create-from-active' ? original : deleted) })!;
    const state = input({ ...next, runs: history, motorSetKeyOf });
    const key = next.activeConfigId ?? '';
    const flown = flownAutoDelays(state);
    expect(flown).toEqual({ [key]: { m1: 7, side: 4 } });
    expect(history).toEqual(before);
    expect(flightDataForExport(state)).toEqual({});
    const map = (records: Record<string, MountMotor>, configKey: string) => orkMotorSet({ records,
      refs: {}, tree, flown, configKey, exLibrary: () => [], first: 'records' });
    const xml = exportOrk({ name: tree.name, tree, launch: DEFAULT_CONDITIONS,
      motors: map(motors, key), configs: next.savedConfigs.map(c => ({ ...c, motors: map(c.motors, c.id) })),
      activeConfigId: next.activeConfigId, flightData: flightDataForExport(state) });
    const reopened = importOrk(xml);
    expect(Object.values(reopened.configs.find(c => c.isDefault)!.motors).map(m => m.delay)).toEqual([7, 4]);
    if (action === 'create-from-active') {
      expect(next.savedConfigs[0]!.motors).toBe(originalMotors);
      expect(Object.values(reopened.configs.find(c => c.id === 'c1')!.motors).map(m => m.designation))
        .toContain('Old motor');
    }
    expect(xml).not.toContain('<flightdata');
    for (const changed of [
      { designKey: 'edited' }, { conditionsKey: 'edited' }, { motorSetKeyOf: () => 'edited' },
      { runs: [{ ...history[0]!, motorDataKey: 'edited' }] },
      { runs: [{ ...history[0]!, nozzleStamp: undefined }], hasNozzle: true },
      { model: { aeroMode: 'classic' as const, effectiveKbf: false, autoSupersonic: false } },
      { runs: [{ ...history[0]!, delayResolution: testResolution(assigned.slice(0, 1), [7]) }] },
    ]) expect(flownAutoDelays({ ...state, ...changed })).toEqual({});
  });

  it('does not count another configuration’s different motor set for the active configuration', () => {
    const other: [string, MountMotor][] = assigned.map(([id, mm]) =>
      [id, { ...mm, spec: { ...mm.spec, designation: 'Different motor' } }]);
    const state = input({ assigned: other, activeConfigId: 'C', motorSetKeyOf,
      runs: [{ ...run(), motorSetKey: motorSetKeyOf(assigned, 0) }], savedConfigs: [
      { ...CONFIG, motors: Object.fromEntries(assigned) },
      { ...CONFIG, id: 'C', motors: Object.fromEntries(other) },
    ] });
    expect(flownAutoDelays(state)).toEqual({ c1: { m1: 7, side: 4 } });
    expect(flightDataForExport(state)['C']).toBeUndefined();
    // Even legacy runs without the curve-data key must pass the motor-set guard.
    expect(flownAutoDelays({ ...state, runs: [{ ...run(), motorDataKey: undefined }],
      motorSetKeyOf: motors => motors[0]?.[1].spec.designation === auto.spec.designation ? 'set-A' : 'set-C',
    })).toEqual({ c1: { m1: 7, side: 4 } });
  });

  it('keeps original Auto evidence and selects the newest matching run independently for each id', () => {
    const state = input({ activeConfigId: 'C', savedConfigs: [
      { ...CONFIG, motors: Object.fromEntries(assigned) },
      { ...CONFIG, id: 'C', motors: Object.fromEntries(assigned) },
    ] });
    expect(flownAutoDelays(state)).toEqual({ c1: { m1: 7, side: 4 }, C: { m1: 7, side: 4 } });
    expect(Object.keys(flightDataForExport(state))).toEqual(['c1']);
    const newer = { ...run([8, 6]), id: 'newer', flightConfigId: 'C' };
    expect(flownAutoDelays({ ...state, runs: [newer, run()] }))
      .toEqual({ C: { m1: 8, side: 6 }, c1: { m1: 7, side: 4 } });
  });
  it('uses every Auto mount from one complete qualifying run, including prototype-key mount IDs', () => {
    expect(flownAutoDelays(input())).toEqual({ c1: { m1: 7, side: 4 } });
    expect(Object.keys(flightDataForExport(input()))).toEqual(['c1']);
    const proto: [string, MountMotor][] = [['constructor', auto]];
    expect(flownAutoDelays(input({ assigned: proto, mountIds: ['constructor'],
      runs: [{ ...RUN, motorDataKey: motorDataKeyOf(proto), delayResolution: testResolution(proto, [7]) }] }))).toEqual({ c1: { constructor: 7 } });
  });
  it('does not assemble partial vectors from unrelated flights or accept old scalar evidence', () => {
    const partial = run(); partial.delayResolution!.mounts.pop();
    const other = run(); other.delayResolution!.mounts.shift();
    expect(flownAutoDelays(input({ runs: [partial, other, RUN] }))).toEqual({});
    expect(flightDataForExport(input({ runs: [partial, other, RUN] }))).toEqual({});
    expect(flownAutoDelays(input({ runs: [partial, run()] }))).toEqual({ c1: { m1: 7, side: 4 } });
  });
  it('compares every exported delay, not only the primary', () => {
    const newer = run([7, 6]); newer.id = 'new'; newer.maxAltitude = 2000;
    const old = run(); old.maxAltitude = 1000;
    expect(flownAutoDelays(input({ runs: [newer, old] }))).toEqual({ c1: { m1: 7, side: 6 } });
    expect(flightDataForExport(input({ runs: [newer, old] }))['c1']!.maxAltitude).toBe(2000);
  });
  it('rejects changed policy, motors, manual neighbours and malformed evidence', () => {
    const fixed: [string, MountMotor][] = [['m1', auto], ['side', MOTOR]];
    const r = { ...RUN, motorDataKey: motorDataKeyOf(fixed), delayResolution: testResolution(fixed, [7, 7]) };
    expect(flownAutoDelays(input({ assigned: fixed, runs: [r] }))).toEqual({ c1: { m1: 7 } });
    expect(flownAutoDelays(input({ runs: [r] }))).toEqual({});
    expect(flownAutoDelays(input({ designKey: 'other' }))).toEqual({});
    expect(flownAutoDelays(input({ motorSetKeyOf: () => 'other' }))).toEqual({});
    expect(flownAutoDelays(input({ runs: [{ ...r, delayResolution: { bad: true } } as unknown as SimRun] }))).toEqual({});
  });
  it('supports inactive and configuration-less flights with the same complete-vector checks', () => {
    const saved = { ...CONFIG, motors: Object.fromEntries(assigned) };
    expect(flownAutoDelays(input({ assigned: [], activeConfigId: 'other', savedConfigs: [saved] })))
      .toEqual({ c1: { m1: 7, side: 4 } });
    expect(flownAutoDelays(input({ activeConfigId: null, savedConfigs: [], runs: [{ ...run(), flightConfigId: undefined }] })))
      .toEqual({ '': { m1: 7, side: 4 } });
  });

  /**
   * BESIDE A MOTOR THE BUILD REFUSED (verifier's review of audit 2026-09-30).
   * Launch leaves a refused motor off the rocket and stores the vector of the
   * mounts it flew (flightRunner.installedMounts). That vector was checked
   * against every motor of the configuration, one mount more than it holds,
   * so the Auto delay a Save, a .rkt or a share link wrote stayed provisional,
   * under a note to "Launch, then save" that no Launch could satisfy.
   */
  describe('beside a motor the build refused', () => {
    const withPod: [string, MountMotor][] = [...assigned, ['pod', MOTOR]];
    const refused = (over: Partial<FlightDataForExportInput> = {}) => input({
      runs: [{ ...run(), motorDataKey: motorDataKeyOf(withPod) }],
      assigned: withPod, mountIds: ['m1', 'side', 'pod'], refusedMountIds: ['pod'], ...over,
    });
    it.each(['build', 'ignition'] as const)('R7 refused %s fixed-to-Auto toggle rejects the whole export vector', (reason) => {
      const pod = reason === 'build' ? MOTOR
        : { ...MOTOR, ignition: { event: 'sideways', delay: 0 } } as unknown as MountMotor;
      const motors: [string, MountMotor][] = [...assigned, ['pod', pod]];
      const matchInput = { physicsKey: 'refused-pod', assigned: motors,
        refusedMountIds: reason === 'build' ? ['pod'] : [], hardwareDeltaKg: 0,
        launch: DEFAULT_CONDITIONS, aeroMode: 'supersonic' as const,
        effectiveKbf: true, autoSupersonic: false, hasNozzle: false };
      const key = designMatchKeyOf(matchInput);
      const saved = { ...run(), designKey: key.designKey, conditionsKey: key.conditionsKey,
        motorSetKey: key.motorSetKey, motorDataKey: key.motorDataKey };
      const toggled: [string, MountMotor][] = [...assigned,
        ['pod', { ...pod, meta: { ...pod.meta, autoDelay: true } }]];
      expect(runMatchesDesign(saved, key)).toBe(true);
      expect(runMatchesDesign(saved, designMatchKeyOf({ ...matchInput, assigned: toggled }))).toBe(false);
      for (const activeConfigId of ['c1', null]) {
        const state = refused({ assigned: motors, refusedMountIds: matchInput.refusedMountIds,
          activeConfigId, savedConfigs: activeConfigId ? [{ ...CONFIG, motors: Object.fromEntries(motors) }] : [],
          runs: [{ ...saved, flightConfigId: activeConfigId ?? undefined }],
          designKey: key.designKey, conditionsKey: key.conditionsKey, motorSetKeyOf });
        // Refused fixed neighbours still allow ALL installed Auto delays to export.
        expect(flownAutoDelays(state)).toEqual({ [activeConfigId ?? '']: { m1: 7, side: 4 } });
        // Summary export has the additional requirement that every named motor flew.
        expect(flightDataForExport(state)).toEqual({});
        const changed = { ...state, assigned: toggled };
        expect(flownAutoDelays(changed)).toEqual({});
        expect(flightDataForExport(changed)).toEqual({});
        expect(flownAutoDelays(state)).toEqual({ [activeConfigId ?? '']: { m1: 7, side: 4 } });
      }
    });
    it('reads the run of the mounts that flew', () => {
      expect(flownAutoDelays(refused())).toEqual({ c1: { m1: 7, side: 4 } });
      // A design with no configurations: the working set, which App built, likewise.
      expect(flownAutoDelays(refused({ activeConfigId: null, savedConfigs: [], runs: [{ ...run(), motorDataKey: motorDataKeyOf(withPod), flightConfigId: undefined }] })))
        .toEqual({ '': { m1: 7, side: 4 } });
      // Only the refusal leaves a mount out: without it the vector is a mount short.
      expect(flownAutoDelays(refused({ refusedMountIds: [] }))).toEqual({});
    });
    it('but writes no flight data for it: the file names the refused motor, and that flight did not carry it', () => {
      // Desktop OpenRocket would show that flight as the result of a
      // configuration with the motor in it. An absent number is the honest one.
      expect(flightDataForExport(refused())).toEqual({});
    });
    it('knows the refusals of the ACTIVE configuration only, the one App built', () => {
      // Another configuration's motors were never built here, so a kernel
      // refusal among them is known only from its run's record. A run stored
      // before that record has none: it stays unread, the safe direction.
      const saved = { ...CONFIG, motors: Object.fromEntries(withPod) };
      expect(flownAutoDelays(refused({ assigned: [], activeConfigId: 'other', savedConfigs: [saved] }))).toEqual({});
    });
    /**
     * AUTO-DELAY (board, 2026-10-11): so once another configuration was
     * active, Save .ork, a .rkt and a share link wrote this one's Auto mount
     * at its provisional delay. Launch now records the refusals on the run.
     */
    it('reads another configuration’s run from the refusals its Launch recorded', () => {
      const saved = { ...CONFIG, motors: Object.fromEntries(withPod) };
      const inactive = (runOver: Partial<SimRun>, over: Partial<FlightDataForExportInput> = {}) => refused({
        assigned: [], activeConfigId: 'other', savedConfigs: [saved], refusedMountIds: [],
        runs: [{ ...run(), motorDataKey: motorDataKeyOf(withPod), ...runOver }], ...over,
      });
      expect(flownAutoDelays(inactive({ refusedMountIds: ['pod'] }))).toEqual({ c1: { m1: 7, side: 4 } });
      // Still no flight data: the file names the pod's motor, and it did not fly.
      expect(flightDataForExport(inactive({ refusedMountIds: ['pod'] }))).toEqual({});
      // A record that does not name the mount missing from the vector leaves it unmatched.
      expect(flownAutoDelays(inactive({ refusedMountIds: ['gone'] }))).toEqual({});
      expect(flownAutoDelays(inactive({ refusedMountIds: [] }))).toEqual({});
      // The active configuration goes by the build App has, not the run's record.
      expect(flownAutoDelays(refused({ refusedMountIds: [], runs: [{ ...run(), motorDataKey: motorDataKeyOf(withPod),
        refusedMountIds: ['pod'] }] }))).toEqual({});
    });
    it('keeps a refused Auto mount expected, whatever the run recorded', () => {
      const autoPod: [string, MountMotor][] = [...assigned, ['pod', { ...MOTOR, meta: { ...MOTOR.meta, autoDelay: true } }]];
      const saved = { ...CONFIG, motors: Object.fromEntries(autoPod) };
      expect(flownAutoDelays(refused({ assigned: [], activeConfigId: 'other', savedConfigs: [saved], refusedMountIds: [],
        runs: [{ ...run(), motorDataKey: motorDataKeyOf(autoPod), refusedMountIds: ['pod'] }] }))).toEqual({});
    });
    it('and leaves out an ignition event the kernel does not know in any configuration: the motor set names it', () => {
      const unknown = { ...MOTOR, ignition: { event: 'sideways', delay: 0 } } as unknown as MountMotor;
      const saved = { ...CONFIG, motors: Object.fromEntries([...assigned, ['pod', unknown]]) };
      expect(flownAutoDelays(refused({ assigned: [], activeConfigId: 'other', savedConfigs: [saved], refusedMountIds: [] })))
        .toEqual({ c1: { m1: 7, side: 4 } });
    });
  });
});

it('refuses stale motor physics in new flight data and Auto delays', () => {
  for (const motorDataKey of ['', 'an older curve']) {
    const run = { ...RUN, motorDataKey };
    expect(flightDataForExport(base({ runs: [run] }))).toEqual({});
    const auto = { ...MOTOR, meta: { ...MOTOR.meta, autoDelay: true } } as MountMotor;
    const assigned: [string, MountMotor][] = [['m1', auto]];
    const autoRun = { ...run, delayResolution: testResolution(assigned, [7]) };
    expect(flownAutoDelays(base({ assigned, runs: [autoRun] }))).toEqual({});
  }
});

it('keeps legacy flight data and Auto delays without a motor-data key', () => {
  const legacy = { ...RUN };
  delete legacy.motorDataKey;
  expect(flightDataForExport(base({ runs: [legacy] }))).toEqual(flightDataForExport(base()));
  expect(flightDataForExport(base({ runs: [legacy] })).c1).toBeDefined();
  const auto = { ...MOTOR, meta: { ...MOTOR.meta, autoDelay: true } } as MountMotor;
  const assigned: [string, MountMotor][] = [['m1', auto]];
  const autoRun = { ...legacy, delayResolution: testResolution(assigned, [7]) };
  expect(flownAutoDelays(base({ assigned, runs: [autoRun] }))).toEqual({ c1: { m1: 7 } });
  expect(flightDataForExport(base({ assigned, runs: [autoRun] })).c1).toBeDefined();
});

it('exports legacy flight data and Auto delays for scaled motors only with matching curve evidence', () => {
  const auto = { ...MOTOR, meta: { ...MOTOR.meta, autoDelay: true }, spec: applyCatalogueCurveChoice({
    ...MOTOR.spec, thrusts: [0, 93, 0], times: [0, 1, 2], masses: [0.1, 0.09, 0.08],
  }, 'fixture', 100) };
  const assigned: [string, MountMotor][] = [['m1', auto]];
  const legacy = { ...RUN, motorDataKey: undefined, delayResolution: testResolution(assigned, [7]) };
  expect(flightDataForExport(base({ assigned, runs: [legacy] }))).toEqual({});
  expect(flownAutoDelays(base({ assigned, runs: [legacy] }))).toEqual({});
  const verified = { ...legacy, motorDataKeys: { m1: motorDataKeyOf(assigned) } };
  expect(flightDataForExport(base({ assigned, runs: [verified] })).c1).toBeDefined();
  expect(flownAutoDelays(base({ assigned, runs: [verified] }))).toEqual({ c1: { m1: 7 } });
});
