// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_VERSION } from '../version.js';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  ComponentNode, FlightResult, IgnitionEvent, MotorSpec, RocketTree, StaticInfo,
} from '@online-openrocket/engine';
import { hasSurfaceFinish } from '../tree/schema.js';
import { savedConfigLabel, type FlightTree, type MountMotor, type SavedConfig } from '../model/design.js';
import { configurationMotorLabel, displayMotorManufacturer, flownMotorLabel } from './motorDb.js';
import { recordedExManufacturer } from './batchLoadout.js';
import { exToMotorSpec, parseEng } from './exMotors.js';
import { labelCatalogue, motorLabelEntry, recordedLoadoutMotorNames } from './motorLabels.js';
import { validDelayResolution } from './autoDelaySolver.js';
import { labelMotor } from './motorLabels.testSupport.js';
import { knownUnlitIgnition } from './ignitionEvent.js';
import { hasIgnitionSourceStage,
  addChild, addStage, defaultTree, findNode, isOnLaunchStage, launchMountOf, motorMountPaths, motorisedStagesWithNozzle, stagesWithRecoveryDevice, stageRecoveryById, motorMounts, mountMotorCount,
 } from '../tree/treeModel.js';
import { buildDesign, KERNEL_HANDLES, type BuiltDesign } from './buildDesign.js';
import { createLoadedConfig, padMassSetKey, syncActiveConfig } from './configSync.js';
import { exportConfigs } from './exportAssembly.js';
import {
  deriveLaunchInputs, designBuildInputOf, hardwareDeltaKgOf, mountNamesOf, provenanceKeyOf, refusedMountIdsOf, type AeroState, type DesignState,
} from './designDerivation.js';
import { aeroModelFor, rogersKbfFor, stageMotorInfo } from './flightPipeline.js';
import { flyLaunch, installedMounts, type FlightHandle } from './flightRunner.js';
import { catalogueMotorMass, type HardwareMassResult } from './hardwareMass.js';
import { planConfigSwitch, planImport, resolveImportMotors } from './importApply.js';
import { DEFAULT_CONDITIONS, flownMaxFlightTimeS, kernelSimOptions, type LaunchConditions } from './launchConditions.js';
import { loadCatalogueMotor } from './motorMatch.js';
import { exportOrk, importOrk } from './orkFile.js';
import { designPrintHtml } from './designPrintReport.js';
import { appendRunComment, buildSimRun, commentAcksAlign, commentsOf, formatFlightChartLabel, formatRunLabel, recordedPositionKeys, runStabilityState, type DesignMatchKey, type FreshSimRun } from './simReport.js';
import { flownCurveReports } from './flownCurves.js';
import { comparable } from './simulate.testSupport.js';
import { flyBuiltDesign, simulateDesign, type BuiltLaunchInput } from './simulateDesign.js';
import { planHeadlessImport } from './simulateFile.js';
import { importCdx1 } from './rasaeroFile.js';
import { statedWeightTextFor } from './unitText.js';
import { testResolution } from './autoDelay.testSupport.js';
import { INITIAL_UNITS } from '../prefs/units.js';
import { runConfigurationHeading } from './runConfiguration.js';
import { historyMotorLabel } from '../components/SimResults.js';
import { flightMotorSummary } from '../components/FlyScreen.js';
import { addRuns, loadRuns, runsToCsv, runsToTable } from './simStore.js';
import { curve, separateRing } from './batchSweep.testSupport.js';

/**
 * WHAT THE LAUNCH BUTTON HANDS THE KERNEL AND THE REPORT (2026-10-01).
 *
 * `flyBuiltDesign` is onLaunch's flight and report, moved out of App.tsx so a
 * caller with no React flies what the button flies. App and simulateDesign BOTH
 * call it, so App.simulate.test.tsx — which holds the two to the same bytes —
 * cannot see a mistake made inside it: both sides would carry the same wrong
 * number. This file is the guard for the inside:
 *
 *  1. ARGUMENTS. Every value flyLaunch and buildSimRun receive is pinned
 *     against what onLaunch passed at 78d3015, on a recording handle — the
 *     refusals, the hardware, the conditions, the model stamps, the
 *     configuration's name, the cluster count, the nozzle stages.
 *  2. AN ORACLE FOR THE NUMBERS. `referenceLaunch` below is a FROZEN COPY of
 *     onLaunch's body as it stood at 78d3015 (App.tsx:1716 and 1743-1817),
 *     calling flyLaunch and buildSimRun directly. On four real designs —
 *     a weighed pad mass, a refused pod motor, Auto aero with Auto delay, a
 *     two-configuration .ork — flyBuiltDesign's run must equal the frozen
 *     body's, field for field, floats included, each on a fresh build.
 *
 * The duplication lives only here, which is where an oracle belongs. If
 * onLaunch's behaviour is ever changed ON PURPOSE, change flyBuiltDesign, see
 * this fail, and update the oracle in the same commit with the reason.
 */

vi.mock('./flightRunner.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./flightRunner.js')>();
  return { ...real, flyLaunch: vi.fn(real.flyLaunch) };
});
vi.mock('./simReport.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./simReport.js')>();
  return { ...real, buildSimRun: vi.fn(real.buildSimRun) };
});

/** The real buildSimRun: every test starts on it, and the argument tests stub it out. */
let realBuildSimRun: typeof buildSimRun;
beforeAll(async () => {
  realBuildSimRun = (await vi.importActual<typeof import('./simReport.js')>('./simReport.js')).buildSimRun;
});
beforeEach(() => {
  vi.mocked(flyLaunch).mockClear();
  vi.mocked(buildSimRun).mockReset();
  vi.mocked(buildSimRun).mockImplementation((i) => realBuildSimRun(i));
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline (test)'); }));
});
afterEach(() => { vi.unstubAllGlobals(); });

// ---------------------------------------------------------------------------
// 1. The arguments, on a recording handle.
// ---------------------------------------------------------------------------

/** A handle that answers every flight from `mach`, and logs nothing it is not asked. */
function recordingHandle(mach: number, events: FlightResult['events'] = []): FlightHandle {
  return {
    setMotorById: () => {},
    setMotorIgnitionById: (_id: string, _e: IgnitionEvent) => {},
    setHybridAero: () => {},
    setSupersonicAero: () => {},
    setRogersModifiedBarrowman: () => {},
    simulate: () => ({
      summary: { maxMachNumber: mach, optimumDelay: 6, maxAltitude: 321 }, events,
      series: { time: [], altitude: [], velocity: [], acceleration: [], mass: [], thrust: [], drag: [],
        mach: [], stability: [], cpLocation: [], cgLocation: [], aoa: [] },
    }) as unknown as FlightResult,
  };
}

const SPEC: MotorSpec = {
  designation: 'H128', diameter: 0.029, length: 0.194,
  times: [0, 0.1, 1.5], thrusts: [0, 150, 0], masses: [0.2, 0.19, 0.1], cgX: 0.097, ejectionDelay: 10,
};
const mm = (label: string, over: Partial<MountMotor> = {}): MountMotor => ({
  label, spec: { ...SPEC, designation: label }, meta: { label, manufacturer: 'AeroTech' },
  ignition: { event: 'automatic', delay: 0 }, ...over,
});

/**
 * A sustainer whose mount sits in a two-pod set (so the cluster count is 2,
 * not 1) and carries a nozzle, over a booster whose mount has no name.
 */
const TREE: RocketTree = {
  name: 'Recorded',
  components: [
    { type: 'stage', id: 'sus', name: 'Sustainer', nozzleExitDiameter: 0.02, children: [
      { type: 'bodytube', id: 'bt1', children: [
        { type: 'podset', id: 'pods', instanceCount: 2, children: [
          { type: 'bodytube', id: 'pod-bt', children: [
            { type: 'innertube', id: 'm-sus', name: 'Pod MMT', motorMount: true },
          ] },
        ] },
      ] },
    ] },
    { type: 'stage', id: 'boo', name: 'Booster', children: [
      { type: 'bodytube', id: 'bt2', children: [
        { type: 'innertube', id: 'm-boo', motorMount: true },
        { type: 'innertube', id: 'm-ref', name: 'Refused MMT', motorMount: true },
      ] },
    ] },
  ] as ComponentNode[],
};

function recorded(over: { mach?: number; aeroMode?: AeroState['aeroMode']; supersonic?: boolean; activeConfigId?: string | null } = {}) {
  const assigned: [string, MountMotor][] = [
    ['m-sus', mm('H128-10', { ignition: { event: 'burnout', delay: 1 } })],
    ['m-boo', mm('J350-14')],
    ['m-ref', mm('G80-7')],
  ];
  const hardware = { state: 'ok', appliedTo: 'm-sus', deltaKg: 0.02 } as HardwareMassResult;
  const built: BuiltDesign<FlightHandle & { staticInfo: () => StaticInfo }> = {
    rocket: { ...recordingHandle(over.mach ?? 0.4), staticInfo: () => ({}) as StaticInfo },
    info: {
      length: 1.2, lengthAerodynamic: 1.2, mass: 1.5, massEmpty: 1.1, cg: 0.58, cgEmpty: 0.53,
      rotationalInertia: 0.001, longitudinalInertia: 0.12, rotationalInertiaEmpty: 0.0008, longitudinalInertiaEmpty: 0.1,
      cp: 0.7, cna: 8, stabilityCalibers: 2.4, stabilityFloorCal: 0.67, refDiameter: 0.05, warnings: 0, warningTexts: [],
    },
    motorFailures: [{ mountId: 'm-ref', text: 'refused' }],
    flownRecovery: [{ id: 'chute', name: 'Chute', cd: null, cdNominal: null, diameter: null, spillHoleDiameter: null }],
    hardware,
  };
  const configs: SavedConfig[] = [
    { id: 'c1', name: null, isDefault: true, motors: { 'm-sus': assigned[0]![1] } },
    { id: 'c2', name: 'Windy day', isDefault: false, motors: {} },
  ];
  const launch: LaunchConditions = { ...DEFAULT_CONDITIONS, windSpeedAvg: 4 } as LaunchConditions;
  const input: BuiltLaunchInput<FlightHandle & { staticInfo: () => StaticInfo }> = {
    built,
    tree: TREE,
    motorCatalogue: [{ ...labelMotor('H128-10', 'AeroTech', 'fixture-headless-h128'), delays: '6,10', delayAdjustable: false }],
    derived: {
      mounts: motorMounts(TREE),
      stageList: TREE.components,
      assigned,
      effectiveSupersonic: over.supersonic ?? false,
      primaryMountId: 'm-sus',
    },
    launch,
    aero: { aeroMode: over.aeroMode ?? 'classic', effectiveKbf: false },
    activeConfigId: over.activeConfigId === undefined ? 'c1' : over.activeConfigId,
    savedConfigs: configs,
    flightOverrides: [{ family: 'ignition', kind: 'motor mount', partName: 'Sustainer mount',
      flies: { event: 'burnout', delay: 1 }, own: { event: 'automatic', delay: 0 } }],
    provenance: { designKey: 'design-key', motorSetKey: 'motor-set-key', motorDataKey: 'motor-data-key' },
    onSupersonicUpgrade: vi.fn(),
  };
  return input;
}

const flyArg = () => vi.mocked(flyLaunch).mock.calls[0]![1];
const runArg = () => vi.mocked(buildSimRun).mock.calls[0]![0];

it('carries a pre-separation opening into the saved Launch branch without adding a deployment event', async () => {
  const input = recorded();
  input.tree = structuredClone(input.tree);
  input.tree.components.push({ type: 'stage', id: 'lower', separationEvent: 'never', children: [
    { type: 'bodytube', id: 'lower-body', children: [{ type: 'parachute', id: 'chute', name: 'Chute', deployEvent: 'apogee' }] },
  ] });
  const split = { type: 'STAGE_SEPARATION', time: 3, sourceId: 'boo' };
  const opening = { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 2, sourceId: 'chute', source: 'Chute' };
  const result = recordingHandle(0.4, [opening, split, { type: 'GROUND_HIT', time: 4 }]).simulate({});
  result.branches = [
    { name: 'Sustainer', events: result.events, series: result.series },
    { name: 'Booster', events: [split, { type: 'GROUND_HIT', time: 5 }], series: result.series },
  ];
  const assigned = input.derived.assigned;
  vi.mocked(flyLaunch).mockResolvedValueOnce({ result, usedSupersonic: false, execMs: 1, flownDelayS: 10,
    delayResolution: testResolution(assigned, assigned.map(([, motor]) => motor.spec.ejectionDelay)) });
  const { run } = await flyBuiltDesign(input);
  expect(run.branches?.[0]).toMatchObject({ stageId: 'boo', recoveryFitted: true, openedBeforeSeparation: true, deployments: [] });
  addRuns([run]);
  expect(loadRuns()[0]?.branches?.[0]?.openedBeforeSeparation).toBe(true);
});

it.each([
  { kbf: false, mass: null, padWeighed: false, exit: null, unweighed: 'pad', missing: undefined },
  { kbf: true, mass: null, padWeighed: true, exit: null, unweighed: 'airframe', missing: true },
  { kbf: true, mass: 0.5, padWeighed: true, exit: undefined, unweighed: undefined, missing: undefined },
  { kbf: true, mass: 0.5, padWeighed: true, exit: 0.01, unweighed: undefined, missing: undefined },
] as const)('records weighing and known missing exits for firing mounts ($kbf, $mass, $exit)', async args => {
  const input = recorded();
  input.aero.effectiveKbf = args.kbf;
  input.measuredDryMassKg = args.mass;
  if (!args.padWeighed) input.built.hardware = { state: 'none', why: 'no-pad-mass' };
  input.publishedExit = () => args.exit;
  const [id, motor] = input.derived.assigned[1]!;
  motor.meta.motorId = 'fixture';
  vi.mocked(buildSimRun).mockReturnValueOnce({ id: 'stub', comments: '' } as FreshSimRun);
  const onlyFiring = [[id, motor]] as [string, MountMotor][];
  vi.mocked(flyLaunch).mockResolvedValueOnce({
    result: { series: {}, summary: {}, events: [{ type: 'IGNITION', time: 0, motorMountId: id }] } as FlightResult,
    usedSupersonic: false, execMs: 1, flownDelayS: 10, delayResolution: testResolution(onlyFiring, [10]),
  });
  await flyBuiltDesign(input);
  expect(runArg().unweighed).toBe(args.unweighed);
  expect(runArg().flownCurves).toHaveLength(1);
  expect(runArg().flownCurves![0]!.missingPublishedExit).toBe(args.missing);
});

describe('flyBuiltDesign hands flyLaunch what onLaunch handed it', () => {
  it('records the sold Apogee name when Auto resolves to 4 s', async () => {
    const input = recorded();
    const row = labelCatalogue().find(m => m.manufacturerAbbrev === 'Apogee' && m.designation === '1/2A2')!;
    const label = '1/2A2 (auto delay)';
    const motor = mm(label, { spec: { ...SPEC, designation: row.designation, ejectionDelay: 6 },
      meta: { label, manufacturer: row.manufacturerAbbrev, motorId: row.motorId, autoDelay: true } });
    input.motorCatalogue = [row];
    input.derived.assigned = [['m-sus', motor]];
    input.savedConfigs = [{ id: 'c1', name: null, isDefault: true, motors: { 'm-sus': motor } }];
    vi.mocked(flyLaunch).mockResolvedValueOnce({ result: { summary: {}, events: [], series: {} } as unknown as FlightResult,
      flownDelayS: 4, usedSupersonic: false, execMs: 1, delayResolution: testResolution(input.derived.assigned, [4]) });
    await flyBuiltDesign(input);
    expect(runArg().flightConfig).toBe('[2× 1/2A2-4]');
    expect(runArg().motorDisplayName).toBe('1/2A2-4');
  });

  it.each(['sold plugged', 'removed charge', 'unknown sale', 'fixed plugged', 'unlit'])(
    'r5 discloses ordinary Launch hypothetical charges only with resolved sold evidence: %s', async scenario => {
      const input = recorded({ activeConfigId: null });
      const loaded = mm('Test', { spec: { ...SPEC, ejectionDelay: Infinity },
        meta: { label: 'Test', autoDelay: scenario !== 'fixed plugged',
          ...(scenario !== 'unknown sale' ? { availableDelays: scenario === 'removed charge' ? [5, Infinity] : [Infinity] } : {}) } });
      input.derived.assigned = [['m-sus', loaded]];
      const resolution = testResolution(input.derived.assigned, [scenario === 'fixed plugged' ? Infinity : 6]);
      if (scenario === 'unlit') Object.assign(resolution.mounts[0]!, {
        mode: 'plugged', status: 'fixed', flownDelay: 'plugged', rawOptimum: null, recommendedDelay: null,
        burnoutTime: null, apogeeTime: null, branchId: null, branchName: null,
      });
      vi.mocked(buildSimRun).mockImplementation(() => ({ id: 'stub', comments: '', commentLevels: [] }) as unknown as FreshSimRun);
      vi.mocked(flyLaunch).mockResolvedValueOnce({ result: { summary: {}, events: [], series: {} } as unknown as FlightResult,
        flownDelayS: 6, usedSupersonic: false, execMs: 1, delayResolution: resolution });
      const { run } = await flyBuiltDesign(input);
      expect(runArg().delayResolution?.mounts[0]?.exception).toBe(scenario === 'sold plugged' ? 'plugged-on-charge' : undefined);
      expect(run.comments.includes('hypothetical charge at 6 s')).toBe(scenario === 'sold plugged');
      expect(run.comments).not.toContain('Infinity s');
    });

  it('r3 keeps a core that actually ignited on parallel-booster burnout as the reported lead', async () => {
    const input = recorded({ activeConfigId: null });
    input.tree = { components: [{ type: 'stage', id: 's', children: [
      { type: 'innertube', id: 'core', motorMount: true },
      { type: 'parallelstage', id: 'strap', children: [{ type: 'innertube', id: 'boost', motorMount: true }] },
    ] }] };
    const assigned: [string, MountMotor][] = [['core', mm('Core', { ignition: { event: 'burnout', delay: 0 } })], ['boost', mm('Booster')]];
    input.derived = { ...input.derived, primaryMountId: 'core', assigned, mounts: motorMounts(input.tree), stageList: input.tree.components };
    vi.mocked(flyLaunch).mockResolvedValueOnce({ result: { summary: { maxMachNumber: 0.2 }, events: [
      { type: 'IGNITION', time: 0, motorMountId: 'boost' }, { type: 'IGNITION', time: 2, motorMountId: 'core' },
    ] } as FlightResult, flownDelayS: 10, usedSupersonic: false, execMs: 1, delayResolution: testResolution(assigned, [10, 10]) });
    await flyBuiltDesign(input);
    expect(runArg().motor.designation).toBe('Core');
    expect(runArg().batchMounts?.find(m => m.mountId === 'core')).toMatchObject({ role: 'candidate' });
    expect(runArg().batchMounts?.find(m => m.mountId === 'core')).not.toHaveProperty('ignition');
  });

  it.each([
    ['AeroTech', 'F25W', 7, 'F25W (Custom simulation, 7 s)', false, false],
    ['Apogee', '1/2A2', 4, '1/2A2-4', true, false],
    ['Fixture', 'E20', 4, '4× E20-4', true, true],
  ] as const)('uses the flown %s %s setting for the other Launch motor and its branch',
    async (maker, designation, delay, label, autoDelay, clustered) => {
      const input = recorded();
      if (clustered) {
        input.tree = structuredClone(input.tree);
        findNode(input.tree, 'm-boo')!['cluster'] = '4-ring';
      }
      input.built.info.warningTexts = [];
      const row = clustered ? { ...labelMotor(designation, maker), delays: String(delay) }
        : labelCatalogue().find(m => m.manufacturerAbbrev === maker && m.designation === designation)!;
      const savedLabel = autoDelay ? `${designation} (auto delay)` : designation;
      const booster = mm(savedLabel, { spec: { ...SPEC, designation, ejectionDelay: delay },
        meta: { label: savedLabel, manufacturer: maker, motorId: row.motorId, autoDelay } });
      const core = input.derived.assigned[0]!;
      const assigned: [string, MountMotor][] = [core, ['m-boo', booster]];
      input.derived.assigned = assigned;
      input.motorCatalogue = [...input.motorCatalogue!, row];
      const series = { time: [], altitude: [], velocity: [], acceleration: [], mass: [], thrust: [], drag: [],
        mach: [], stability: [], cpLocation: [], cgLocation: [], aoa: [] };
      const events = [{ type: 'IGNITION', time: 0, motorMountId: 'm-sus' }];
      const result: FlightResult = {
        summary: { maxMachNumber: 0.2, maxAltitude: 100, maxVelocity: 60, maxAcceleration: 20, timeToApogee: 4,
          flightTime: 10, groundHitVelocity: 10, launchRodVelocity: 15, deploymentVelocity: null, optimumDelay: null },
        events, series, branches: [
          { name: 'Sustainer', events, series },
          { name: 'Booster', events: [{ type: 'IGNITION', time: 0, motorMountId: 'm-boo' },
            { type: 'STAGE_SEPARATION', time: 2, sourceId: 'boo' }], series },
        ],
      };
      vi.mocked(buildSimRun).mockImplementationOnce(realBuildSimRun);
      vi.mocked(flyLaunch).mockResolvedValueOnce({ result, flownDelayS: core[1].spec.ejectionDelay,
        usedSupersonic: false, execMs: 1, delayResolution: testResolution(assigned, [core[1].spec.ejectionDelay, delay]) });
      const { run } = await flyBuiltDesign(input);
      expect(run.boosterMotors).toEqual([label]);
      expect(runArg().stageMotorInfo?.Booster?.label).toBe(label);
      expect(run.branches?.[0]).toMatchObject({ stageId: 'boo', motorLabel: label, flightEnd: 'airborne' }); // Dec21:S7a-2
      // Dec21:S7a-1 covers the label carried all the way into the separate-flight print line.
      if (clustered) {
        const print = designPrintHtml({ tree: input.tree, info: null, units: INITIAL_UNITS,
          radiusMode: 'diameter', withMotors: true, appVersion: 'test', changedSince: [], run });
        expect(print).toContain('Booster: 4× E20-4; apogee');
      }
      const table = runsToTable([run]);
      expect(table.rows[0]![table.headers.indexOf('Other motors')]).toBe(label);
      const [headers, values] = runsToCsv([run]).split(/\r?\n/).map(line => line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/));
      expect(values![headers!.indexOf('Other motors')]).toBe(label.includes(',') ? `"${label}"` : label);
    });
  it('W2-WARN passes frozen limits only to reporting, never to flight options', async () => {
    const input = recorded({});
    input.advisoryLimits = { maxMach: 0.5 };
    await flyBuiltDesign(input);
    expect(runArg().advisoryLimits).toEqual({ maxMach: 0.5 });
    expect(flyArg()).not.toHaveProperty('advisoryLimits');
    expect(flyArg().simOptions).toEqual(kernelSimOptions(input.launch));
  });
  // The recording handle's flight is not one the report can read: stubbed.
  beforeEach(() => { vi.mocked(buildSimRun).mockImplementation(() => ({ id: 'stub' }) as FreshSimRun); });

  it('refuses an ambiguous active configuration before calling the flight runner', async () => {
    const input = recorded({});
    input.savedConfigs = input.savedConfigs.map(c => c.id === input.activeConfigId
      ? { ...c, motorLoadoutRefusal: 'Launch refused: repair “motor”\n\u200b\u202e.' } : c);
    await expect(flyBuiltDesign(input)).rejects.toThrow('Launch refused: repair “motor”[U+200B][U+202E].');
    expect(flyLaunch).not.toHaveBeenCalled();
    // Another configuration remains flyable; refusal belongs to its owner.
    input.activeConfigId = 'c2';
    await flyBuiltDesign(input);
    expect(flyLaunch).toHaveBeenCalledTimes(1);
  });

  it('the handle, the build’s refusals and hardware, the conditions, the model and the names', async () => {
    const input = recorded({ supersonic: true, aeroMode: 'supersonic' });
    await flyBuiltDesign(input);
    expect(vi.mocked(flyLaunch)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(flyLaunch).mock.calls[0]![0]).toBe(input.built.rocket);
    const a = flyArg();
    expect(a.assigned).toBe(input.derived.assigned);
    expect(a.tree).toBe(input.tree);
    expect(a.motorCatalogue).toBe(input.motorCatalogue);
    expect(a.candidateDelayEntries?.get('m-sus')).toBe(input.motorCatalogue![0]);
    expect([...a.candidateDelayEntries!.keys()]).toEqual(['m-sus', 'm-boo', 'm-ref']);
    expect(a.hardware).toBe(input.built.hardware);
    expect(a.refusedMountIds).toEqual(['m-ref']);
    expect(a.primaryMountId).toBe('m-sus');
    expect(a.simOptions).toStrictEqual(kernelSimOptions(input.launch));
    expect(a.aeroMode).toBe('supersonic');
    expect(a.supersonic).toBe(true);
    expect(a.mountNames).toEqual({ 'm-sus': 'Pod MMT', 'm-boo': 'Motor mount', 'm-ref': 'Refused MMT' });
    expect(a.isOnLaunchStage('m-boo')).toBe(isOnLaunchStage(TREE, 'm-boo'));
    expect(a.isOnLaunchStage('m-boo')).toBe(true);
    expect(a.isOnLaunchStage('m-sus')).toBe(false);
    expect(a.onSupersonicUpgrade).toBe(input.onSupersonicUpgrade);
    // App passes no signal and no clock: the keys are absent, not undefined.
    expect('signal' in a).toBe(false);
    expect('now' in a).toBe(false);
    expect(Object.keys(a)).toEqual(['assigned', 'tree', 'candidateDelayEntries', 'motorCatalogue', 'mountNames', 'refusedMountIds', 'hardware', 'primaryMountId',
      'simOptions', 'supersonicSimOptions', 'aeroMode', 'supersonic', 'isOnLaunchStage', 'onSupersonicUpgrade']);
  });

  it.each([
    ['classic', false, false], ['classic', false, true], ['supersonic', true, false],
    ['auto', false, false], ['auto', true, false], ['hybrid', false, true],
  ] as const)('prepares partial pad weather for %s, upgraded=%s, Kbf=%s', async (aeroMode, supersonic, effectiveKbf) => {
    const input = recorded({ aeroMode, supersonic });
    input.aero.effectiveKbf = effectiveKbf;
    input.launch = { ...input.launch, launchAltitudeM: 10000, pressureHPa: 800 };
    await flyBuiltDesign(input);
    const classic = kernelSimOptions(input.launch, { aeroMode: 'classic' });
    const corrected = kernelSimOptions(input.launch, { aeroMode: 'supersonic' });
    expect(flyArg().simOptions).toStrictEqual(aeroMode === 'hybrid' || effectiveKbf || supersonic ? corrected : classic);
    expect(flyArg().supersonicSimOptions).toStrictEqual(corrected);
  });

  it('the model the design is on now, whatever the mode — Auto already upgraded flies supersonic', async () => {
    await flyBuiltDesign(recorded({ supersonic: false, aeroMode: 'classic' }));
    expect(flyArg().supersonic).toBe(false);
    vi.mocked(flyLaunch).mockClear();
    // App's `effectiveSupersonic` after an earlier Launch crossed Mach 0.9 on
    // Auto: the mode alone says 'auto', the design flies supersonic.
    await flyBuiltDesign(recorded({ supersonic: true, aeroMode: 'auto' }));
    expect(flyArg().supersonic).toBe(true);
    expect(flyArg().aeroMode).toBe('auto');
  });

  it('a signal and a clock, when a headless caller passes them', async () => {
    const signal = new AbortController().signal;
    const now = () => 0;
    await flyBuiltDesign({ ...recorded(), signal, now });
    expect(flyArg().signal).toBe(signal);
    expect(flyArg().now).toBe(now);
  });
});

describe('flyBuiltDesign hands buildSimRun what onLaunch handed it', () => {
  beforeEach(() => { vi.mocked(buildSimRun).mockImplementation(() => ({ id: 'stub' }) as FreshSimRun); });

  it.each([[0.4, false], [1.2, true]] as const)('Dec21:S7b-3 gates the nozzle caution on the model flown at Mach %s', async (mach, active) => {
    const input = recorded({ mach, aeroMode: 'auto' });
    input.aero.effectiveKbf = false;
    vi.mocked(buildSimRun).mockImplementationOnce(realBuildSimRun);
    const { run } = await flyBuiltDesign({ ...input, nozzleCaution: 'fixture nozzle caution' });
    expect(run.aeroModel).toBe(active ? 'auto-supersonic' : 'classic');
    expect(run.commentTypes?.includes('nozzle-data-unavailable') ?? false).toBe(active);
  });

  it('r3 freezes that all 65 Launch mounts were unlit independently of the loadout', async () => {
    const input = recorded({ activeConfigId: null });
    const mounts: ComponentNode[] = Array.from({ length: 65 }, (_, i) => ({
      type: 'innertube', id: `mount-${i}`, motorMount: true,
    }));
    const stage: ComponentNode = { type: 'stage', id: 'stage', children: [{ type: 'bodytube', children: mounts }] };
    input.tree = { components: [stage] };
    const assigned: [string, MountMotor][] = mounts.map(m => [m.id!, mm('Example', { ignition: { event: 'never', delay: 0 } })]);
    input.derived = { ...input.derived, mounts, stageList: [stage], assigned, primaryMountId: mounts[0]!.id! };
    vi.mocked(flyLaunch).mockResolvedValueOnce({ result: { summary: {}, events: [], series: {} } as unknown as FlightResult,
      flownDelayS: 7, usedSupersonic: false, execMs: 1, delayResolution: testResolution(assigned, assigned.map(() => 7)) });
    await flyBuiltDesign(input);
    expect(runArg().meta?.motorCount).toBe(65);
    expect(runArg().launchAllUnlit).toBe(true);
  });

  it('J1 reports a firing booster when the installed primary is Never and keeps that unlit fact frozen', async () => {
    const input = recorded();
    input.derived.assigned[0]![1].ignition = { event: 'never', delay: 0 };
    await flyBuiltDesign(input);
    expect(runArg().primaryMountId).toBe('m-boo');
    expect(runArg().motor.designation).toBe('J350-14');
    expect(runArg().batchMounts?.find(m => m.mountId === 'm-sus')?.ignition).toBe('never');
    expect(runArg().boosterMotors).toEqual([]);
    expect(runArg().stageMotorInfo?.Sustainer).toBeUndefined();
  });

  /** What the frozen onLaunch body (below) passes buildSimRun, for a recorded input and its flight. */
  const expected = (input: ReturnType<typeof recorded> & Pick<BuiltLaunchInput, 'safetyLimits'>, flight: Awaited<ReturnType<typeof flyLaunch>>) => {
    const { tree, derived: { assigned, stageList, primaryMountId }, built, aero, activeConfigId, savedConfigs } = input;
    const primary = assigned.find(([id]) => id === primaryMountId)![1];
    const activeConfig = activeConfigId === null ? undefined : savedConfigs.find((c) => c.id === activeConfigId);
    return {
      flownCurves: [
        { mount: 'Pod MMT', motor: 'H128-10', impulseNs: 7.5 + (1.5 - 0.1) * 75, catalogueImpulseNs: null,
          catalogueRatio: null, source: 'Stored curve (source unavailable)' },
        { mount: 'Motor mount', motor: 'J350-14', impulseNs: 7.5 + (1.5 - 0.1) * 75, catalogueImpulseNs: null,
          catalogueRatio: null, source: 'Stored curve (source unavailable)' },
      ],
      weatherSnapshot: input.weatherSnapshot ?? null,
      maxFlightTimeS: flownMaxFlightTimeS(input.launch),
      advisoryLimits: input.advisoryLimits,
      ...(input.safetyLimits ? { safetyLimits: input.safetyLimits } : {}),
      advisoryTree: tree,
      advisoryMotors: installedMounts(assigned, refusedMountIdsOf(built.motorFailures)),
      fitMotorNames: new Map([['m-sus', 'H128-10'], ['m-boo', 'J350-14']]),
      motorCatalogue: input.motorCatalogue,
      result: flight.result,
      delayResolution: flight.delayResolution, primaryMountId,
      launchMountId: 'm-boo',
      mountPaths: new Map([
        ['m-sus', { mountPath: 'mp1:stage[0]/bodytube[0]/podset[0]/bodytube[0]/innertube[0]' }],
        ['m-boo', { mountPath: 'mp1:stage[1]/bodytube[0]/innertube[0]' }],
        ['m-ref', { mountPath: 'mp1:stage[1]/bodytube[0]/innertube[1]' }],
      ]),
      inactiveStagesFlown: [],
      batchMounts: [
        { mountId: 'm-sus', mountName: 'Pod MMT', role: 'candidate', motor: 'H128', count: 2 },
        { mountId: 'm-boo', mountName: 'Motor mount', role: 'kept', motor: 'J350', count: 1 },
      ],
      completeMotorCount: true,
      refusedMountIds: refusedMountIdsOf(built.motorFailures),
      info: built.info,
      motorDisplayName: undefined,
      motor: { ...primary.spec, ejectionDelay: flight.flownDelayS },
      meta: { ...primary.meta, motorCount: 3 },
      launch: input.launch,
      rocketName: tree.name ?? 'Rocket',
      execMs: flight.execMs,
      stageMotorInfo: stageMotorInfo(tree, installedMounts(assigned, refusedMountIdsOf(built.motorFailures)), stageList),
      boosterMotors: ['J350-14'],
      aeroModel: aeroModelFor(aero.aeroMode, flight.usedSupersonic),
      rogersKbf: rogersKbfFor(aero.effectiveKbf, flight.usedSupersonic),
      flightConfig: activeConfig ? '[2× H128-10, J350-14]' : assigned.length ? 'working settings' : 'none',
      ...(activeConfigId !== null ? { flightConfigId: activeConfigId } : {}),
      flightOverrides: input.flightOverrides,
      designKey: input.provenance.designKey,
      motorSetKey: input.provenance.motorSetKey,
      motorDataKey: input.provenance.motorDataKey,
      motorDataKeys: input.provenance.motorDataKeys,
      // Dec26:BX26-1 stores the key of the saved file beside the others.
      positionKeys: recordedPositionKeys(input.provenance),
      flownRecovery: built.flownRecovery,
      nozzleStages: motorisedStagesWithNozzle(tree, assigned).map((s) => s.name),
      ...(input.nozzleTerms ? { nozzleTerms: input.nozzleTerms } : {}),
      recoveryStages: stagesWithRecoveryDevice(tree),
      recoveryByStage: stageRecoveryById(tree),
    };
  };

  it.each<[string, number]>([['flown on the classic model', 0.4], ['upgraded by Auto past Mach 0.9', 1.2]])(
    'every field, %s', async (_what, mach) => {
      const input = { ...recorded({ mach, aeroMode: 'auto' }), safetyLimits: mach > 0.9 ? { maxLandingRate: 7.62 } : undefined };
      const verdict = { staticMarginState: 'short-ok', staticMarginOk: true } as const;
      vi.mocked(buildSimRun).mockReturnValueOnce({ id: 'stub', ...verdict } as FreshSimRun);
      const { flight, run } = await flyBuiltDesign(input);
      expect(run).toMatchObject(verdict);
      expect(flight.usedSupersonic).toBe(mach > 0.9);
      expect(runArg()).toStrictEqual(expected(input, flight));
      expect(runArg().motorCatalogue).toBe(input.motorCatalogue);
      // W3: sigma is report metadata; the kernel options remain pinned above.
      expect(runArg().launch.windStdDev).toBe(input.launch.windStdDev);
      const report = realBuildSimRun(runArg());
      expect(report.appVersion).toBe(APP_VERSION);
      expect(report).not.toHaveProperty('groupDelays');
      // W3: retain the untouched kernel summary for the separate desktop comparison value.
      expect(runArg().result.summary.deploymentVelocity).toBe(flight.result.summary.deploymentVelocity);
      expect(runArg().result.summary.optimumDelay).toBe(flight.result.summary.optimumDelay);
      // The pieces a stub would most easily get wrong, named.
      expect(runArg().aeroModel).toBe(mach > 0.9 ? 'auto-supersonic' : 'classic');
      expect(runArg().meta?.motorCount).toBe(3);
      expect(runArg().flightConfig).toBe('[2× H128-10, J350-14]');
      expect(runArg().flightConfigId).toBe('c1');
      expect(runArg().nozzleStages).toEqual(['Sustainer']);
      expect(runArg().boosterMotors).toEqual(['J350-14']);
      expect(runArg().info).toBe(input.built.info);
      expect(runArg().info.stabilityFloorCal).toBe(0.67);
      expect(runArg().flownRecovery).toBe(input.built.flownRecovery);
    });

  it('no active configuration: working settings label without a configuration id', async () => {
    const input = recorded({ activeConfigId: null });
    await flyBuiltDesign(input);
    expect(runArg().flightConfig).toBe('working settings');
    expect('flightConfigId' in runArg()).toBe(false);
  });

  it('a named configuration is named', async () => {
    const input = recorded({ activeConfigId: 'c2' });
    await flyBuiltDesign(input);
    expect(runArg().flightConfig).toBe('Windy day');
  });

  it('BX26-5 names installed motors in an unnamed configuration and lists unresolved assignments separately', async () => {
    const input = recorded();
    input.tree = structuredClone(input.tree);
    input.tree.components[1]!.children![0]!.children!.push({ type: 'innertube', id: 'm-unresolved', motorMount: true });
    input.derived.mounts = motorMounts(input.tree);
    const [[id, unlit], [boosterId, booster], [refusedId, refused]] = input.derived.assigned as [
      [string, MountMotor], [string, MountMotor], [string, MountMotor],
    ];
    unlit.ignition = { event: 'never', delay: 0 };
    input.working = { motors: { [id]: unlit, [boosterId]: booster, [refusedId]: refused },
      unmatchedRefs: { 'm-unresolved': { designation: 'Unresolved Z999', manufacturer: 'Unknown', diameter: 0.018, length: 0.07, delay: 5 } } };
    await flyBuiltDesign(input);
    expect(runArg().flightConfigId).toBe('c1');
    expect(runArg().flightConfig).toBe('[2\u00d7 H128-10, J350-14]');
    expect(runArg()).toHaveProperty('unresolvedMotors', ['Unresolved Z999']);
  });

  it('Dec21:BX-9 / Dec21:BX-10 names the installed motors when none lit, and tells a delayed one from Never', async () => {
    const input = recorded();
    input.derived.assigned[0]![1].ignition = { event: 'launch', delay: 5 };
    input.derived.assigned[1]![1].ignition = { event: 'never', delay: 0 };
    Object.assign(input.built.rocket, recordingHandle(0, [{ type: 'SIM_ABORT', time: 0, cause: 'NO_MOTORS_FIRED' }]));
    await flyBuiltDesign(input);
    expect(runArg().flightConfig).toBe('[2× H128-10, J350-14] · did not ignite');
    expect(runArg().batchMounts?.map(m => m.ignition)).toEqual(['flight-stopped', 'never']);
  });

  it('Dec21:BX-10 records Never for a sustainer waiting on a plugged booster when the flight landed', async () => {
    const input = recorded();
    const sustainer = input.derived.assigned[0]![1];
    const booster = input.derived.assigned[1]![1];
    sustainer.ignition = { event: 'ejectioncharge', delay: 0 };
    booster.spec = { ...booster.spec, ejectionDelay: Infinity };
    Object.assign(input.built.rocket, recordingHandle(0.4, [
      { type: 'IGNITION', time: 0, motorMountId: 'm-boo' }, { type: 'GROUND_HIT', time: 5 },
    ]));
    await flyBuiltDesign(input);
    expect(runArg().batchMounts?.map(m => m.ignition)).toEqual(['never', undefined]);
  });

  it('S7a-7 keeps a late stage’s nozzle stamp and qualifies its pressure-thrust note', async () => {
    const input = recorded({ aeroMode: 'supersonic', supersonic: true });
    input.tree = structuredClone(input.tree);
    input.tree.components[0]!.name = 'Upper | stage';
    input.tree.components[1]!['nozzleExitDiameter'] = 0.01;
    Object.assign(input.built.rocket, recordingHandle(0.4, [
      { type: 'IGNITION', time: 0, motorMountId: 'm-boo' },
      { type: 'GROUND_HIT', time: 5 },
      { type: 'IGNITION', time: 8, motorMountId: 'm-sus' },
    ]));
    vi.mocked(buildSimRun).mockImplementationOnce(realBuildSimRun);
    const { run } = await flyBuiltDesign(input);
    expect(run.nozzleStages).toEqual(['Upper | stage', 'Booster']);
    expect(run.flownCurves).toHaveLength(1);
    const notes = commentsOf(run).map(n => n.text);
    expect.soft(notes).toEqual(expect.arrayContaining([
      expect.stringMatching(/^Thrust was corrected for ambient pressure: Booster carries/),
    ]));
    expect(notes).toContain('Nozzle exit configured for Upper / stage. No motor on that stage ignited in flight.');
  });

  it('r2 trusts recorded ignition IDs over the configured ignition and uses that motor’s scalars', async () => {
    const input = recorded();
    const booster = input.derived.assigned[1]![1];
    booster.spec = { ...booster.spec, diameter: 0.054 };
    booster.meta = { ...booster.meta, manufacturer: 'Test booster maker' };
    Object.assign(input.built.rocket, recordingHandle(0.4, [{ type: 'IGNITION', time: 0, motorMountId: 'm-boo' }]));
    await flyBuiltDesign(input);
    expect(runArg().flightConfig).toBe('[2\u00d7 H128-10, J350-14]');
    expect(runArg().primaryMountId).toBe('m-boo');
    expect(runArg().motor.diameter).toBe(0.054);
    expect(runArg().meta?.manufacturer).toBe('Test booster maker');
  });

  it('r2 ignores unmatched references to deleted mounts kept for Undo', async () => {
    const input = recorded();
    input.working = { motors: Object.fromEntries(input.derived.assigned), unmatchedRefs: {
      deleted: { designation: 'Z999', manufacturer: 'Unknown', diameter: 0.018, length: 0.07, delay: 5 },
    } };
    await flyBuiltDesign(input);
    expect(runArg()).not.toHaveProperty('unresolvedMotors');
    expect(runArg().flightConfig).not.toContain('Z999');
  });

  it.each([null, '\n'])('r2 freezes the generated label when the original name is %j', async name => {
    const input = recorded({ mach: 1.2, aeroMode: 'auto' });
    input.savedConfigs[0]!.name = name;
    input.onSupersonicUpgrade = () => { input.savedConfigs[0]!.name = 'Renamed during flight'; };
    await flyBuiltDesign(input);
    expect(runArg().flightConfig).toBe('[2× H128-10, J350-14]');
  });

  it('RES-1 freezes identity and override tuples before the first flight await', async () => {
    const input = recorded({ mach: 1.2, aeroMode: 'auto', activeConfigId: 'c2' });
    const expected = structuredClone(input.flightOverrides);
    input.onSupersonicUpgrade = () => {
      input.savedConfigs[1]!.name = 'Renamed during flight';
      input.flightOverrides![0]!.partName = 'Renamed mount';
    };
    await flyBuiltDesign(input);
    expect(runArg().flightOverrides).toEqual(expected);
    expect(runArg().flightConfig).toBe('Windy day');
  });

  it('freezes launch and weather metadata before the flight yields', async () => {
    const input = recorded({ mach: 1.2, aeroMode: 'auto' });
    input.launch.longitudeDeg = -149.765432;
    const launchBefore = structuredClone(input.launch);
    input.onSupersonicUpgrade = () => { input.launch.longitudeDeg = 0; };
    await flyBuiltDesign(input);
    expect(runArg().launch).toEqual(launchBefore);
    expect(runArg().weatherSnapshot).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 2. The numbers, against a frozen copy of 78d3015's onLaunch.
// ---------------------------------------------------------------------------

/**
 * FROZEN COPY of App.tsx's onLaunch body at 78d3015 (lines 1716 and
 * 1743-1817), with the closure's values passed in. Do not edit it to follow a
 * change in flyBuiltDesign: it is the record of what the button flew before the
 * extraction, and the point of this test is that the two agree.
 */
async function referenceLaunch(x: {
  built: BuiltDesign; tree: RocketTree; mounts: ComponentNode[]; stageList: ComponentNode[];
  assigned: [string, MountMotor][]; mountMotors: Record<string, MountMotor>; primaryMountId: string;
  refusedMountIds: string[]; launch: LaunchConditions; aeroMode: AeroState['aeroMode']; effectiveKbf: boolean;
  effectiveSupersonic: boolean; activeConfigId: string | null; savedConfigs: SavedConfig[];
  flightOverrides: NonNullable<BuiltLaunchInput['flightOverrides']>;
  provenanceKey: DesignMatchKey; onUpgrade: () => void;
  nozzleTerms?: BuiltLaunchInput['nozzleTerms'];
  safetyLimits?: BuiltLaunchInput['safetyLimits'];
}) {
  const {
    built, tree, mounts, stageList, assigned, primaryMountId, refusedMountIds, launch, aeroMode,
    effectiveKbf, effectiveSupersonic, activeConfigId, savedConfigs, provenanceKey,
  } = x;
  const { result: res, flownDelayS: flownDelay, usedSupersonic, execMs, delayResolution } = await flyLaunch(built.rocket, {
    assigned,
    mountNames: mountNamesOf(mounts),
    refusedMountIds,
    hardware: built.hardware,
    primaryMountId,
    simOptions: { ...kernelSimOptions(launch), ...x.nozzleTerms },
    aeroMode,
    supersonic: effectiveSupersonic,
    isOnLaunchStage: (id) => isOnLaunchStage(tree, id),
    onSupersonicUpgrade: () => { x.onUpgrade(); },
  });
  // r2: update the independent report reference to the authorized J1 contract;
  // compare every report field, including comments and branch power attribution.
  const installed = installedMounts(assigned, refusedMountIds);
  const ignitionIds = new Set([...res.events, ...(res.branches ?? []).flatMap(b => b.events)]
    .filter(e => e.type === 'IGNITION' && e.motorMountId).map(e => e.motorMountId));
  const unlit = (id: string, mm: MountMotor) => ignitionIds.size > 0 ? !ignitionIds.has(id) : knownUnlitIgnition(mm.ignition.event, !hasIgnitionSourceStage(tree, id));
  const firing = installed.filter(([id, mm]) => !unlit(id, mm));
  const leadId = firing.some(([id]) => id === primaryMountId) ? primaryMountId : firing[0]?.[0] ?? primaryMountId;
  const primary = installed.find(([id]) => id === leadId)![1];
  const leadDelay = delayResolution.mounts.find(m => m.mountId === leadId)!.flownDelay;
  const labels = recordedLoadoutMotorNames(installed.map(([id, mm]) => {
    const delay = delayResolution.mounts.find(record => record.mountId === id)?.flownDelay;
    return { ...motorLabelEntry(mm), flownDelay: delay === 'plugged' ? Infinity : delay ?? NaN };
  }));
  const names = mountNamesOf(mounts);
  const batchMounts = labels ? installed.map(([id, mm], i) => {
    const entry = motorLabelEntry(mm);
    const maker = recordedExManufacturer(entry.manufacturerAbbrev, displayMotorManufacturer(entry));
    return {
      mountId: id, mountName: names[id]!, role: id === leadId ? 'candidate' as const : 'kept' as const,
      motor: labels[i]!, count: mountMotorCount(tree, id), ...(unlit(id, mm) ? { ignition: 'never' as const } : {}),
      ...(maker === undefined ? {} : { motorDisplayManufacturer: maker }),
    };
  }) : undefined;
  const named = ([id, mm]: readonly [string, MountMotor]) => {
    const delay = delayResolution.mounts.find(record => record.mountId === id)?.flownDelay;
    const label = flownMotorLabel(motorLabelEntry(mm), delay === 'plugged' ? Infinity : delay ?? NaN);
    return [id, label === undefined ? mm : { ...mm, label }] as const;
  };
  // DLY-r9/r10 use the setting in the report labels, with hardware fit evidence
  // retaining the purchase or original loaded name.
  const configNamed = ([id, mm]: readonly [string, MountMotor]) => {
    const delay = delayResolution.mounts.find(record => record.mountId === id)?.flownDelay;
    const flown = delay === 'plugged' ? Infinity : delay ?? NaN;
    const label = configurationMotorLabel(motorLabelEntry(mm), flown);
    return [id, label === undefined ? mm : { ...mm, label }] as const;
  };
  const flownFiring = firing.map(configNamed);
  const branchMotors = stageMotorInfo(tree, flownFiring, stageList);
  const activeConfig = activeConfigId === null ? undefined
    : savedConfigs.find((c) => c.id === activeConfigId);
  const exMaker = (primary.spec as ReturnType<typeof exToMotorSpec>).exDefinition?.realManufacturer;
  const run = buildSimRun({
    flownCurves: flownCurveReports(flownFiring, names, labelCatalogue()),
    maxFlightTimeS: flownMaxFlightTimeS(launch),
    weatherSnapshot: null,
    advisoryLimits: undefined,
    ...(x.safetyLimits ? { safetyLimits: x.safetyLimits } : {}),
    advisoryTree: tree,
    advisoryMotors: installed.map(configNamed),
    fitMotorNames: new Map(installed.map(named).map(([id, mm]) => [id, mm.label])),
    motorCatalogue: labelCatalogue(),
    result: res,
    windReserveRocket: built.rocket,
    delayResolution, primaryMountId: leadId, batchMounts, completeMotorCount: true,
    launchMountId: launchMountOf(tree, installed.map(([id]) => id)) ?? undefined,
    mountPaths: new Map([...motorMountPaths(tree)].map(([id, mountPath]) => [id, { mountPath }])),
    ...(firing.length === 0 ? { launchAllUnlit: true } : {}),
    info: built.info,
    motorDisplayName: configurationMotorLabel(motorLabelEntry(primary), leadDelay === 'plugged' ? Infinity : leadDelay),
    ...(primary.meta.exMotorId && exMaker ? { motorDisplayManufacturer: `${exMaker} (EX)` } : {}),
    motor: { ...primary.spec, ejectionDelay: leadDelay === 'plugged' ? Infinity : leadDelay },
    meta: {
      ...primary.meta,
      motorCount: installed.reduce((sum, [id]) => sum + mountMotorCount(tree, id), 0),
    },
    launch,
    rocketName: tree.name ?? 'Rocket',
    execMs,
    stageMotorInfo: branchMotors,
    boosterMotors: flownFiring
      .filter(([id]) => id !== leadId)
      .map(([id, mm]) => `${mountMotorCount(tree, id) > 1 ? `${mountMotorCount(tree, id)}× ` : ''}${mm.label}`),
    aeroModel: aeroModelFor(aeroMode, usedSupersonic),
    rogersKbf: rogersKbfFor(effectiveKbf, usedSupersonic),
    flightConfig: activeConfig ? savedConfigLabel({ ...activeConfig, motors: Object.fromEntries(firing.map(configNamed)),
      unmatched: undefined, unmatchedRefs: undefined }, tree, mm => mm.label) : assigned.length ? 'working settings' : 'none',
    ...(activeConfigId !== null ? { flightConfigId: activeConfigId } : {}),
    // RES-1 changes report metadata only; the flight oracle stays unchanged.
    flightOverrides: x.flightOverrides,
    designKey: provenanceKey.designKey,
    motorSetKey: provenanceKey.motorSetKey,
    motorDataKey: provenanceKey.motorDataKey,
    // ROUND-F adds per-mount evidence to Launch; the flight-number oracle is unchanged.
    motorDataKeys: provenanceKey.motorDataKeys,
    // Dec26:BX26-1 adds the key of the saved file; no flight number moves.
    positionKeys: recordedPositionKeys(provenanceKey),
    flownRecovery: built.flownRecovery,
    nozzleStages: motorisedStagesWithNozzle(tree, firing).map((s) => s.name),
    ...(x.nozzleTerms ? { nozzleTerms: x.nozzleTerms } : {}),
    recoveryStages: stagesWithRecoveryDevice(tree),
    recoveryByStage: stageRecoveryById(tree),
    // Since v0.176 Launch records the mounts the build refused (AUTO-DELAY).
    refusedMountIds: refusedMountIdsOf(built.motorFailures),
  });
  if (built.motorFailures.length) {
    const omissions = built.motorFailures.map(failure =>
      `\u201c${names[failure.mountId] ?? failure.mountId}\u201d (${failure.text.replace(/\.$/, '')})`.replaceAll('|', '/'));
    appendRunComment('build-refused-mounts', run,
      `This flight left out the motors on ${omissions.join(', ')}. Check these mounts and motor assignments.`, 'info');
  }
  return { res, run, usedSupersonic, flownDelay };
}

/** A fresh kernel build of `state` under `aero`, with what App's memos derive from it. */
function prepare(state: DesignState, aero: AeroState) {
  const d = deriveLaunchInputs(state, aero);
  const built = buildDesign(designBuildInputOf({
    tree: state.tree, assigned: d.assigned, effectiveKbf: aero.effectiveKbf,
    effectiveSupersonic: d.effectiveSupersonic, measuredDryMassKg: state.measured.massKg,
    primaryMountId: d.primaryMountId, currentSetKey: d.currentSetKey,
  }), KERNEL_HANDLES);
  if ('error' in built) throw new Error(built.error);
  const provenance = provenanceKeyOf({
    physicsKey: d.physicsKey, tree: state.tree, assigned: d.assigned, hardwareDeltaKg: hardwareDeltaKgOf(built),
    launch: state.launch, aero,
  });
  return { d, built, provenance };
}

async function bothWays(state: DesignState, aero: AeroState, nozzleTerms?: BuiltLaunchInput['nozzleTerms'], compareFinishes?: boolean, safetyLimits?: BuiltLaunchInput['safetyLimits']) {
  const a = prepare(state, aero);
  let refUpgraded = false;
  const ref = await referenceLaunch({
    built: a.built, tree: state.tree, mounts: a.d.mounts, stageList: a.d.stageList, assigned: a.d.assigned,
    mountMotors: state.mountMotors, primaryMountId: a.d.primaryMountId!,
    refusedMountIds: a.built.motorFailures.map((f) => f.mountId), launch: state.launch, aeroMode: aero.aeroMode,
    effectiveKbf: aero.effectiveKbf, effectiveSupersonic: a.d.effectiveSupersonic, activeConfigId: state.activeConfigId,
    flightOverrides: [],
    savedConfigs: state.savedConfigs, provenanceKey: a.provenance, onUpgrade: () => { refUpgraded = true; },
    nozzleTerms, safetyLimits,
  });
  const b = prepare(state, aero);
  let upgraded = false;
  const out = await flyBuiltDesign({
    built: b.built, tree: state.tree, derived: { ...b.d, primaryMountId: b.d.primaryMountId! },
    launch: state.launch, aero, activeConfigId: state.activeConfigId, savedConfigs: state.savedConfigs,
    flightOverrides: [],
    provenance: b.provenance, onSupersonicUpgrade: () => { upgraded = true; },
    nozzleTerms, compareFinishes, windReserve: true, safetyLimits,
  });
  if (!compareFinishes) expect(out.compareFinishes).toBeUndefined();
  expect(upgraded).toBe(refUpgraded);
  expect(comparable(out.run)).toStrictEqual(comparable(ref.run));
  const mainFlightEvents = {
    apogee: ref.res.events.some(event => event.type === 'APOGEE'),
    landing: ref.res.events.some(event => event.type === 'GROUND_HIT'),
  };
  expect(out.run.mainFlightEvents).toEqual(mainFlightEvents);
  expect(ref.run.mainFlightEvents).toEqual(mainFlightEvents);
  const firstCp = ref.res.series.cpLocation.findIndex(Number.isFinite);
  const crossing = ref.run.timeToRodDeparture;
  const cpTime = ref.res.series.time[firstCp];
  const afterSeparation = crossing !== null && cpTime !== undefined && ref.res.events.some(event =>
    event.type === 'STAGE_SEPARATION' && crossing < event.time && event.time <= cpTime);
  expect(out.run.guideExitSampleAfterSeparation).toBe(afterSeparation ? true : undefined);
  expect(ref.run.guideExitSampleAfterSeparation).toBe(afterSeparation ? true : undefined);
  expect(commentAcksAlign(out.run)).toBe(true);
  if (out.run.simWarningAcks) expect(out.run.simWarningAcks).toHaveLength(out.run.simWarnings!.length);
  expect(out.run.stabilityFloorCal).toBe(b.built.info.stabilityFloorCal);
  expect(ref.run.stabilityFloorCal).toBe(a.built.info.stabilityFloorCal);
  for (const run of [out.run, ref.run]) {
    expect(run.appVersion).toBe(APP_VERSION);
    for (const branch of run.branches ?? []) {
      if (branch.landingRate != null) expect(branch).not.toHaveProperty('flightEnd');
    }
    expect(run).not.toHaveProperty('groupDelays');
    expect(run.exportContext?.launch.launchRodLengthM).toBe(state.launch.launchRodLengthM);
    const stability = runStabilityState(run);
    expect(run.staticMarginState).toBe(stability);
    expect(run.staticMarginOk).toBe(stability === null ? null : stability === 'ok' || stability === 'short-ok');
  }
  expect(out.run.exportContext).toMatchObject({ launch: state.launch, weather: null });
  // W3: both independently flown reports retain the launch's gust sigma.
  expect(out.run.windSigma).toBe(state.launch.windStdDev);
  expect(ref.run.windSigma).toBe(state.launch.windStdDev);
  expect(out.run.lastDeploymentGroundSpeed).toBe(out.flight.result.summary.deploymentVelocity);
  expect(ref.run.lastDeploymentGroundSpeed).toBe(ref.res.summary.deploymentVelocity);
  expect(out.run.lastBurnoutOptimalDelayS).toBe(out.flight.result.summary.optimumDelay);
  expect(ref.run.lastBurnoutOptimalDelayS).toBe(ref.res.summary.optimumDelay);
  // The frozen Launch must catch lost series and branches too (2026-10-01).
  // Both builds use the same tree, so no node id needs normalising here.
  expect(out.flight.result).toStrictEqual(ref.res);
  return { out, ref, built: b.built, upgraded };
}

const CLASSIC: AeroState = { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false };
const blank = (tree: RocketTree, mountMotors: Record<string, MountMotor>, over: Partial<DesignState> = {}): DesignState => ({
  tree, mountMotors, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, savedConfigs: [],
  activeConfigId: null, unmatchedRefs: {}, ...over,
});

function repoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'version.json'))) return dir;
    dir = dirname(dir);
  }
  return process.cwd();
}
const fixture = (name: string): ArrayBuffer => {
  const buf = readFileSync(join(repoRoot(), 'packages', 'app', 'src', 'services', '__fixtures__', name));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
};

describe('flyBuiltDesign flies what 78d3015’s onLaunch flew, number for number', () => {
  const stagedDesign = () => {
    const base = defaultTree();
    const upper = base.components[0]!;
    upper.name = 'Upper | stage';
    upper['nozzleExitDiameter'] = 0.008;
    const { tree: staged, newId } = addStage(base);
    const lower = findNode(staged, newId)!;
    lower.name = 'Lower stage';
    lower['separationEvent'] = 'never';
    lower['nozzleExitDiameter'] = 0.008;
    const tree = addChild(staged, newId, {
      type: 'bodytube', id: 'lower-body', length: 0.1, outerRadius: 0.0124, thickness: 0.0003,
      children: [{ type: 'innertube', id: 'lower-mount', name: 'Lower mount', motorMount: true,
        length: 0.07, outerRadius: 0.0095, thickness: 0.0003 }],
    });
    return { tree, upperMount: motorMounts(base)[0]!.id! };
  };

  it.each(['never', 'launch'] as const)('BX26-5 records both configured motors with upper ignition set to %s', async event => {
    const { tree, upperMount } = stagedDesign();
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const motors: Record<string, MountMotor> = {
      [upperMount]: { ...c6, ignition: { event, delay: event === 'launch' ? 1000 : 0 } },
      'lower-mount': { ...c6, ignition: { event: 'launch', delay: 0 } },
    };
    const config = { id: 'two-motors', name: null, isDefault: true, motors,
      ignitions: { [upperMount]: motors[upperMount]!.ignition, 'lower-mount': motors['lower-mount']!.ignition } };
    const { result, run } = await simulateDesign(blank(tree, motors, {
      activeConfigId: config.id, savedConfigs: [config],
      ...(event === 'launch' ? { launch: { ...DEFAULT_CONDITIONS, maxFlightTimeS: 1 } } : {}),
    }), { aero: CLASSIC });
    expect(result.events).toContainEqual(expect.objectContaining({ type: 'IGNITION', motorMountId: 'lower-mount' }));
    expect(result.events).not.toContainEqual(expect.objectContaining({ type: 'IGNITION', motorMountId: upperMount }));
    const expectedName = savedConfigLabel(config, tree);
    expect.soft(run.flightConfig).toBe(expectedName);
    const { headers, rows } = runsToTable([run]);
    expect.soft(rows[0]?.[headers.indexOf('Flight config')]).toBe(expectedName);
    expect(run.batchMounts?.find(m => m.mountId === upperMount)?.ignition).toBe(event === 'launch' ? 'flight-stopped' : 'never');
    expect(commentsOf(run).map(n => n.text)).toContain('Nozzle exit configured for Upper / stage. No motor on that stage ignited in flight.');
  }, 30000);

  it('BX26-6 labels a stopped flight whose Automatic motor has an empty stage below', async () => {
    const { tree, upperMount } = stagedDesign();
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const { result, run } = await simulateDesign(blank(tree, {
      [upperMount]: { ...c6, ignition: { event: 'automatic', delay: 0 } },
    }), { aero: CLASSIC });
    expect(result.events).toContainEqual(expect.objectContaining({ type: 'SIM_ABORT', cause: 'NO_MOTORS_FIRED' }));
    expect(run.batchMounts?.find(m => m.mountId === upperMount)?.ignition).toBe('never');
    expect(runsToCsv([run])).toContain('(never ignites)');
  }, 30000);

  it('BX26-10 withholds apogee time for a pad abort saved before main-flight events', async () => {
    const tree = defaultTree();
    const core = motorMounts(tree)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const { run } = await simulateDesign(blank(tree, {
      [core]: { ...c6, ignition: { event: 'never', delay: 0 } },
    }), { aero: CLASSIC });
    expect(run.mainFlightEvents?.apogee).toBe(false);
    const legacy = { ...run, mainFlightEvents: undefined };
    expect(legacy.timeToApogee!).toBeLessThan(legacy.totalFlightTime!);
    addRuns([legacy]);
    const { headers, rows } = runsToTable(loadRuns());
    expect(rows[0]?.[headers.indexOf('Time to apogee (s)')]).toBe('');
  }, 30000);

  it('matches both finish apogees to independent flights and keeps the primary run intact', async () => {
    const makeFinish = (tree: RocketTree, finish: string): RocketTree => {
      const visit = (node: ComponentNode): ComponentNode => ({
        ...node, ...(hasSurfaceFinish(node.type) ? { finish } : {}),
        ...(node.children ? { children: node.children.map(visit) } : {}),
      });
      return { ...tree, components: tree.components.map(visit) };
    };
    const tree = makeFinish(defaultTree(), 'unfinished');
    const pristine = structuredClone(tree);
    const id = motorMounts(tree)[0]!.id!;
    const state = blank(tree, { [id]: mm('C6', { spec: { ...SPEC, ejectionDelay: 5 } }) });
    const { out, ref } = await bothWays(state, CLASSIC, undefined, true);
    expect(out.compareFinishes).toBeTypeOf('function');
    const comparison = await out.compareFinishes!();
    const independent = async (finish: string) => {
      const design = { ...state, tree: makeFinish(tree, finish) };
      const { d, built, provenance } = prepare(design, CLASSIC);
      const { run } = await flyBuiltDesign({
        built, tree: design.tree, derived: { ...d, primaryMountId: d.primaryMountId! },
        launch: design.launch, aero: CLASSIC, activeConfigId: null, savedConfigs: [],
        provenance, onSupersonicUpgrade: () => {},
      });
      return run.maxAltitude;
    };
    const smoother = await independent('normal');
    const rougher = await independent('roughunfinished');
    expect(smoother - out.run.maxAltitude).toBeGreaterThan(0.1);
    expect(out.run.maxAltitude - rougher).toBeGreaterThan(0.1);
    expect(comparison?.smoother?.apogeeM).toBeCloseTo(smoother, 6);
    expect(comparison?.rougher?.apogeeM).toBeCloseTo(rougher, 6);
    expect(out.run).not.toHaveProperty('finishComparison');
    expect(tree).toStrictEqual(pristine);
    expect(out.run.windAngleReserve).toBeDefined();
    expect(out.run.windAngleReserve).toStrictEqual(ref.run.windAngleReserve);
  }, 30000);

  it('passes the independent nozzle switches through Launch and freezes the recorded impulses', async () => {
    const tree = defaultTree();
    tree.components[0]!.nozzleExitDiameter = 0.012;
    const id = motorMounts(tree)[0]!.id!;
    const loaded = mm('C6', { spec: { ...SPEC, ejectionDelay: 5 } });
    const state = blank(tree, { [id]: loaded }, { launch: { ...DEFAULT_CONDITIONS, maxFlightTimeS: 8 } });
    const { out, ref } = await bothWays(state, CLASSIC, { pressureThrustEnabled: false });
    expect(out.run.nozzleImpulses).toEqual(out.flight.result.summary.nozzleImpulses);
    expect(ref.run.nozzleImpulses!.pressureThrustNs).toBe(0);
    expect(ref.run.nozzleImpulses!.baseReliefNs).toBeGreaterThan(0);
  }, 30000);

  // DLY-r8: at a delay it is not sold with, the unnamed configuration's label keeps the Custom qualifier.
  it.each([[6, 'F25-6W', 'F25-6W'], [7, 'F25W', 'F25W (Custom simulation, 7 s)'],
    [Infinity, 'F25W', 'F25W (Custom simulation, plugged)']] as const)('freezes the displayed setting in a %s second Launch', async (delay, purchaseName, displayName) => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!;
    mount['maxMotorLength'] = 0.05;
    const id = mount.id!;
    const motor = mm('F25W', { spec: { ...SPEC, designation: 'F25W', diameter: 0.018, length: 0.07, cgX: 0.035, ejectionDelay: delay },
      meta: { label: 'F25W', manufacturer: 'AeroTech', motorId: 'fixture-f25' } });
    const motors = { [id]: motor };
    const config: SavedConfig = { id: 'fixture-config', name: null, isDefault: true, motors };
    const { out } = await bothWays(blank(tree, motors, { savedConfigs: [config], activeConfigId: config.id }), CLASSIC);
    expect(out.run).toMatchObject({
      motor: 'F25W', motorDesignation: 'F25W', motorDisplayName: displayName, delayS: delay,
      flightConfig: `[${displayName}]`,
      batchMounts: [expect.objectContaining({ motor: displayName })],
    });
    expect(historyMotorLabel(out.run)).toBe(`AeroTech ${displayName}`);
    expect(flightMotorSummary(out.run)).toBe(`AeroTech ${displayName}`);
    const [headers, values] = runsToCsv([out.run]).split(/\r?\n/).map(line => line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/));
    expect(values![headers!.indexOf('Designation')]).toBe(displayName.includes(',') ? `"${displayName}"` : displayName);
    expect(out.run.simWarnings).toContainEqual(expect.objectContaining({
      key: 'MOTOR_TOO_LONG', sources: [expect.anything(), { name: purchaseName }],
    }));
    const fitIndex = out.run.simWarnings!.findIndex(warning => warning.key === 'MOTOR_TOO_LONG');
    expect(out.run.simWarningAcks?.[fitIndex]).toMatchObject({ type: 'MOTOR_TOO_LONG', subject: [['id', id]] });
    expect(formatRunLabel(out.run)).toContain(`${displayName} (AeroTech)`);
    expect(formatFlightChartLabel(out.run)).toBe(`${tree.name ?? 'Rocket'} · ${displayName} (AeroTech)`);
  });

  it.each([
    ['Apogee', '1/2A2', 0, '1/2A2-0', '1/2A2 (Custom simulation, 0 s)', true],
    ['Apogee', '1/2A2', Infinity, '1/2A2-P', '1/2A2 (Custom simulation, plugged)', true],
    ['Apogee', '1/2A2', 4, '1/2A2-4', '1/2A2-4', false],
    ['AeroTech', 'H128W', 6, 'H128W-6', 'H128W', false],
    ['AeroTech', 'H128W', 3, 'H128W — Custom (simulation), 3 s', 'H128W — Custom (simulation), 3 s', true],
    ['AeroTech', 'H128W', Infinity, 'H128W-P', 'H128W (Custom simulation, plugged)', true],
  ] as const)('DLY-r10 records the unnamed configuration for %s %s at %s', async (maker, designation, delay, storedLabel, configLabel, custom) => {
    const tree = defaultTree();
    const id = motorMounts(tree)[0]!.id!;
    const entry = labelCatalogue().find(m => m.manufacturerAbbrev === maker && m.designation === designation)!;
    const motor = mm(storedLabel, { spec: { ...SPEC, designation, ejectionDelay: delay },
      meta: { label: storedLabel, manufacturer: maker, motorId: entry.motorId } });
    const motors = { [id]: motor };
    const config: SavedConfig = { id: 'fixture-config', name: null, isDefault: true, motors };
    const { out } = await bothWays(blank(tree, motors, { savedConfigs: [config], activeConfigId: config.id }), CLASSIC);
    expect(out.run.flightConfig).toBe(`[${configLabel}]`);
    expect(out.run.delayResolution?.mounts[0]?.customDelay).toBe(custom ? true : undefined);
    expect(validDelayResolution(out.run.delayResolution)).toBe(true);
  }, 30000);

  it('a weighed pad mass: the hardware flies, and the set key carries it', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const state = blank(tree, { [mount]: {
      ...c6, padMassKg: 0.1 + catalogueMotorMass(tree, [[mount, c6]])! + 0.02,
      padMassWeighedWith: padMassSetKey(tree, { [mount]: c6 }),
    } }, { measured: { massKg: 0.1, cgM: null } });
    const { built } = await bothWays(state, CLASSIC);
    expect(built.hardware.state).toBe('ok'); // else nothing about the hardware was compared
  }, 30000);

  it.each(['never', 'launch', 'burnout', 'empty lower stage'] as const)(
    'BX26-7 flies identical Automatic and Launch settings on the bottom core (%s)', async variant => {
      const tree = defaultTree();
      const core = motorMounts(tree)[0]!.id!;
      const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
      const motors = { [core]: c6 };
      if (variant === 'empty lower stage') {
        tree.components.push({ type: 'stage', id: 'empty-lower', children: [] });
      } else {
        const body = tree.components[0]!.children!.find(part => part.type === 'bodytube')!;
        body.children!.push({ type: 'parallelstage', id: 'strap-ons', instanceCount: 2,
          separationEvent: variant, radiusMethod: 'relative', radiusOffset: 0,
          position: { method: 'bottom', offset: 0 }, children: [
            { type: 'nosecone', length: 0.04, aftRadius: 0.010, thickness: 0.001 },
            { type: 'bodytube', id: 'strap-mount', length: 0.15, outerRadius: 0.010, thickness: 0.0003, motorMount: true },
          ] });
        motors['strap-mount'] = c6;
      }
      const fly = (event: IgnitionEvent) => {
        const design: FlightTree = { ...tree, ignitionDefaults: { [core]: { event: 'automatic', delay: 0 } } };
        const config = { id: 'comparison', name: 'Comparison', isDefault: true, motors, ignitions: { [core]: { event, delay: 0 } } };
        return simulateDesign(blank(design, motors,
          { activeConfigId: config.id, savedConfigs: [config] }), { aero: CLASSIC });
      };
      const automatic = await fly('automatic');
      const launch = await fly('launch');
      const events = [automatic.result, ...(automatic.result.branches ?? [])].flatMap(branch => branch.events);
      expect(events).toContainEqual(expect.objectContaining({ type: 'IGNITION', motorMountId: core }));
      expect(automatic.result.events.some(event => event.type === 'APOGEE')).toBe(true);
      if (variant === 'never' || variant === 'empty lower stage') {
        expect(events.some(event => event.type === 'STAGE_SEPARATION')).toBe(false);
      } else {
        expect(events.some(event => event.type === 'STAGE_SEPARATION')).toBe(true);
      }
      expect(launch.result).toStrictEqual(automatic.result);
      expect(launch.run.flightOverrides).toEqual([]);
    }, 30000);

  it('S7a-2 caps refused mount names without dropping their stored IDs', async () => {
    const tree = defaultTree();
    const core = motorMounts(tree)[0]!.id!;
    const body = tree.components[0]!.children!.find(part => part.type === 'bodytube')!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const invalid = { ...c6, spec: { ...c6.spec, masses: c6.spec.masses.map((mass, i, all) =>
      i === all.length - 1 ? -0.001 : mass) } };
    const ids = Array.from({ length: 7 }, (_, i) => `refused-${i + 1}`);
    for (const [i, id] of ids.entries()) {
      body.children!.push({ type: 'innertube', id, name: `Mount | ${i + 1}`, motorMount: true,
        length: 0.07, outerRadius: 0.0095, thickness: 0.0003 });
    }
    const output = await simulateDesign(blank(tree, { [core]: c6,
      ...Object.fromEntries(ids.map(id => [id, invalid])) }), { aero: CLASSIC });
    expect(output.result.events).toContainEqual(expect.objectContaining({ type: 'IGNITION', motorMountId: core }));
    addRuns([output.run]);
    const saved = loadRuns()[0]!;
    expect(saved.refusedMountIds).toEqual(ids);
    const note = commentsOf(saved)[saved.commentTypes!.indexOf('build-refused-mounts')]!.text;
    expect(note.match(/Mount \/ \d/g)).toEqual(ids.slice(0, 5).map((_, i) => `Mount / ${i + 1}`));
    expect(note).toContain(' and 2 more. Check these mounts and motor assignments.');
    expect(runsToCsv([saved])).toContain(note);
  }, 30000);

  it('S7a-2 saves the name and reason for a refused pod motor alongside the flown loadout', async () => {
    const base = defaultTree();
    const body = base.components[0]!.children!.find((n) => n.type === 'bodytube')!;
    const tree = addChild(base, body.id!, {
      type: 'podset', id: 'pods', name: 'Side pods', instanceCount: 2, children: [{
        type: 'bodytube', id: 'pod-bt', name: 'Pod tube', length: 0.1, outerRadius: 0.01, thickness: 0.0005,
        children: [{ type: 'innertube', id: 'pod-mmt', name: 'Pod | MMT', motorMount: true,
          length: 0.07, outerRadius: 0.0095, thickness: 0.0003 } as ComponentNode],
      } as ComponentNode],
    } as ComponentNode);
    const core = motorMounts(tree).find((m) => m.id !== 'pod-mmt')!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const refused = { ...c6, spec: { ...c6.spec, masses: c6.spec.masses.map((m, i, all) => (i === all.length - 1 ? -0.001 : m)) } };
    const { built, out } = await bothWays(blank(tree, { [core]: c6, 'pod-mmt': refused }), CLASSIC);
    expect(built.motorFailures.map((f) => f.mountId)).toEqual(['pod-mmt']);
    expect(out.run.delayResolution?.mounts.map((m) => m.mountId)).toEqual([core]);
    // Dec21:BX-1: neither record above names the refused mount, so the run keeps its place as well as its id.
    expect(out.run.refusedMountIds).toEqual(['pod-mmt']);
    expect(out.run.refusedMountPaths).toEqual([motorMountPaths(tree).get('pod-mmt')]);
    addRuns([out.run]);
    const saved = loadRuns()[0]!;
    expect(built.motorFailures[0]!.text).toContain('negative mass');
    const note = 'This flight left out the motors on \u201cPod / MMT\u201d (Motor C6: thrust curve ends at a negative mass (propellant mass exceeds loaded mass)). Check these mounts and motor assignments.';
    expect(commentsOf(saved)[saved.commentTypes!.indexOf('build-refused-mounts')]).toEqual({ text: note, level: 'info' });
    expect(runsToCsv([saved])).toContain(note);
  }, 30000);

  it('BL-4 freezes an imported motor maker in the report while preserving the EX identity and table cells', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const ex = { ...parseEng('G100 18 70 5 0.01 0.025 EX\n0 0\n0.1 100\n1 0\n')[0]!, realManufacturer: 'HyperTEK' };
    const motor = mm('G100-5', { spec: exToMotorSpec(ex, 5),
      meta: { label: 'G100-5', manufacturer: 'EX', exMotorId: ex.motorId } });
    const { out, built } = await bothWays(blank(tree, { [mount]: motor }), CLASSIC);
    addRuns([out.run]);
    const saved = loadRuns()[0]!;
    expect(saved.manufacturer).toBe('EX');
    expect(saved.motorDisplayManufacturer).toBe('HyperTEK (EX)');
    expect(formatRunLabel(saved)).toContain('G100 (HyperTEK (EX))');
    expect(flightMotorSummary(saved)).toContain('HyperTEK (EX)');
    const print = designPrintHtml({ tree, info: built.info, units: INITIAL_UNITS, radiusMode: 'diameter',
      withMotors: true, appVersion: 'test', run: saved, changedSince: [] });
    expect(print).toContain('HyperTEK (EX) G100');
    const legacy = { ...saved, motorDisplayManufacturer: undefined };
    expect(historyMotorLabel(saved)).toBe(historyMotorLabel(legacy));
    expect(runsToTable([saved])).toEqual(runsToTable([legacy]));
    expect(runsToCsv([saved])).toBe(runsToCsv([legacy]));
  }, 30000);

  it.each([1019, 1020])('BL-4 keeps the multi-mount report with a %i-character imported maker', async makerLength => {
    const { tree, targetMountIds: [first, second] } = separateRing();
    const ex = parseEng(`G100 18 70 5 0.01 0.025 ${'A'.repeat(makerLength)}\n0 0\n0.1 100\n1 0\n`)[0]!;
    const motor = mm('G100-5', { spec: exToMotorSpec(ex, 5),
      meta: { label: 'G100-5', manufacturer: 'EX', exMotorId: ex.motorId } });
    const { out, built } = await bothWays(blank(tree, { [first!]: motor, [second!]: motor }), CLASSIC);
    expect(out.run.motorDisplayManufacturer?.length).toBe(makerLength === 1019 ? 1024 : undefined);
    addRuns([out.run]);
    const saved = loadRuns()[0]!;
    expect.soft(saved.motorDisplayManufacturer?.length).toBe(makerLength === 1019 ? 1024 : undefined);
    expect.soft(formatRunLabel(saved)).toContain('G100 in MMT 1, MMT 2');
    expect.soft(flightMotorSummary(saved)).toContain('G100 in MMT 1, MMT 2');
    expect(designPrintHtml({ tree, info: built.info, units: INITIAL_UNITS, radiusMode: 'diameter',
      withMotors: true, appVersion: 'test', run: saved, changedSince: [] })).toContain('G100 in MMT 1, MMT 2');
  }, 30000);

  it('BL-4 groups matching EX motors and keeps a different EX maker through Launch and reload', async () => {
    const { tree, targetMountIds: [first, second, third] } = separateRing();
    const makeMotor = (maker: string, thrust: number) => {
      const ex = parseEng(`G100 18 70 5 0.01 0.025 ${maker}\n0 0\n0.1 ${thrust}\n1 0\n`)[0]!;
      return mm('G100-5', { spec: exToMotorSpec(ex, 5),
        meta: { label: 'G100-5', manufacturer: 'EX', exMotorId: ex.motorId } });
    };
    const hyper = makeMotor('HyperTEK', 100);
    const other = makeMotor('Other', 95);
    const { out, built } = await bothWays(blank(tree, { [first!]: hyper, [second!]: hyper, [third!]: other }), CLASSIC);
    addRuns([out.run]);
    const saved = loadRuns()[0]!;
    expect.soft(formatRunLabel(saved)).toMatch(/HyperTEK \(EX\) G100(?: \(\d+\))? in MMT 1, MMT 2; Other \(EX\) G100(?: \(\d+\))? in MMT 3/);
    expect.soft(flightMotorSummary(saved)).toContain('Other (EX) G100');
    const print = designPrintHtml({ tree, info: built.info, units: INITIAL_UNITS, radiusMode: 'diameter',
      withMotors: true, appVersion: 'test', run: saved, changedSince: [] });
    expect.soft(print).toMatch(/<td>Other \(EX\) G100(?: \(\d+\))?<\/td>/);
    expect.soft(print).toMatch(/Flown curve for HyperTEK \(EX\) G100(?: \(\d+\))? \(MMT 2\)/);
    expect.soft(print).not.toContain('Other motor:');
    const legacy = { ...saved, batchMounts: saved.batchMounts?.map(mount => ({ ...mount, motorDisplayManufacturer: undefined })) };
    expect.soft(formatRunLabel(legacy)).toMatch(/HyperTEK \(EX\) G100(?: \(\d+\))? in MMT 1, MMT 2; EX G100/);
    expect(historyMotorLabel(saved)).toBe(historyMotorLabel(legacy));
    expect(runsToTable([saved])).toEqual(runsToTable([legacy]));
    expect(runsToCsv([saved])).toBe(runsToCsv([legacy]));
  }, 30000);

  it('matches the reference report with recorded personal landing limits', async () => {
    const tree = defaultTree();
    const mountId = motorMounts(tree)[0]!.id!;
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const safetyLimits = { maxLandingRate: 7.62 };
    const { out } = await bothWays(blank(tree, { [mountId]: motor }), CLASSIC, undefined, false, safetyLimits);
    expect(out.run.safetyLimits).toEqual(safetyLimits);
  }, 30_000);

  it('193(b) changes only report comments and their levels when the fast-flight margin falls', async () => {
    const tree = defaultTree();
    const mountId = motorMounts(tree)[0]!.id!;
    const motor = (await loadCatalogueMotor('AeroTech', 'F67', 6))!;
    const state = blank(tree, { [mountId]: motor });
    const { out } = await bothWays(state, CLASSIC);
    const { d, built, provenance } = prepare(state, CLASSIC);
    const input = { built, tree, derived: { ...d, primaryMountId: d.primaryMountId! }, launch: state.launch,
      aero: CLASSIC, activeConfigId: null, savedConfigs: [], flightOverrides: [], provenance, onSupersonicUpgrade: () => {} };

    const reports = [];
    for (const margin of [1.25, 0.5]) {
      const flight = structuredClone(out.flight);
      const { summary, series, events } = flight.result;
      const guideExit = events.find(e => e.type === 'LAUNCHROD')!.time;
      const apogee = events.find(e => e.type === 'APOGEE')!.time;
      const i = series.time.findIndex(t => t > guideExit && t < apogee);
      expect(i).toBeGreaterThanOrEqual(0);
      summary.maxMachNumber = 2.5;
      series.mach[i] = 2.5;
      series.stability[i] = margin;
      const expectedFlight = structuredClone(flight);
      vi.mocked(flyLaunch).mockResolvedValueOnce(flight);
      const launched = await flyBuiltDesign(input);
      expect(launched.flight).toStrictEqual(expectedFlight);
      reports.push(launched.run);
    }

    const [info, caution] = reports;
    expect(commentsOf(info!).find(note => note.text.includes('Above about Mach 2'))?.level).toBe('info');
    expect(commentsOf(caution!).find(note => note.text.includes('Above about Mach 2'))?.level).toBe('caution');
    const { comments: _info, commentLevels: _infoLevels, commentTypes: _infoTypes, commentAcks: infoAcks, ...infoFields } = comparable(info!);
    const { comments: _caution, commentLevels: _cautionLevels, commentTypes: _cautionTypes, commentAcks: cautionAcks, ...cautionFields } = comparable(caution!);
    expect(cautionAcks).toStrictEqual(infoAcks);
    expect(cautionFields).toStrictEqual(infoFields);
    const table = runsToTable([caution!]);
    expect(table.rows[0]![table.headers.indexOf('Comments')]).toContain('Stability margin fell to 0.50 cal at Mach 2.50.');
  }, 30000);

  it('Auto aero with Auto delay: the probe upgrades it, and the delay is re-solved in the same budget', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const f67 = (await loadCatalogueMotor('AeroTech', 'F67', 6))!;
    const auto = { ...f67, meta: { ...f67.meta, autoDelay: true } };
    const { out, upgraded } = await bothWays(blank(tree, { [mount]: auto }),
      { aeroMode: 'auto', effectiveKbf: true, autoSupersonic: false });
    expect(upgraded).toBe(true);
    expect(out.run.aeroModel).toBe('auto-supersonic');
    expect(out.run.delayResolution?.probes).toBeGreaterThan(0);
  }, 30000);

  /**
   * THE PRIMARY IS NOT WHICHEVER MOTOR WAS PICKED FIRST (verify-step1 finding
   * 2). `assigned` is in record order — the order the motors were picked — and
   * the sustainer is the primary wherever it sits in it. Every other case here
   * has the primary first, so "the first assigned record" would pass them all
   * while the report named the booster's motor over the sustainer's flight.
   */
  it('names the lead motor and its export scope and records a switched configuration’s ignored booster flag (S7e-b1, Dec21:S7f-1)', async () => {
    const base = defaultTree();
    const sustainer = motorMounts(base)[0]!.id!;
    const { tree: staged, newId } = addStage(base);
    const tree = addChild(staged, newId, {
      type: 'bodytube', id: 'boo-bt', name: 'Booster tube', length: 0.1, outerRadius: 0.0124, thickness: 0.0003,
      children: [{ type: 'innertube', id: 'boo-mmt', name: 'Booster MMT', motorMount: true,
        length: 0.07, outerRadius: 0.0095, thickness: 0.0003 } as ComponentNode],
    } as ComponentNode);
    const b6 = (await loadCatalogueMotor('Estes', 'B6', 0))!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const state = blank(tree, { 'boo-mmt': b6, [sustainer]: c6 });
    const d = deriveLaunchInputs(state, CLASSIC);
    expect(d.assigned.map(([id]) => id)).toEqual(['boo-mmt', sustainer]); // the primary is NOT first
    expect(d.primaryMountId).toBe(sustainer);
    const { out } = await bothWays(state, CLASSIC);
    expect(out.run.motor).toBe(c6.spec.designation);
    expect(out.run.motorId).toBe(c6.meta.motorId);
    expect(out.run.mountPath).toBe('mp1:stage[1]/bodytube[0]/innertube[0]');
    expect(out.run.delayResolution!.mounts.find(m => m.mountId === 'boo-mmt')).toMatchObject({
      mountPath: out.run.mountPath, motorId: b6.meta.motorId, count: 1,
    });
    expect(out.run.boosterMotors).toEqual([b6.label]);
    const unknownMount = { ...out.run, delayMountId: undefined, batchMounts: undefined };
    // A damaged delay mount that names the booster cannot make its path the reported motor's.
    const contradicted = { ...out.run, delayMountId: 'boo-mmt' };
    const identity = runsToTable([out.run, unknownMount, contradicted]);
    expect.soft(identity.headers.slice(-2)).toEqual(['Motor ID scope', 'First booster ending']);
    const scopeColumn = identity.headers.indexOf('Motor ID scope');
    expect.soft(identity.rows.map(row => row[scopeColumn])).toEqual([
      'Diameter and Motor ID: reported motor; Mount path: launch mount',
      'Diameter and Motor ID: reported motor; Mount path: launch mount',
      'Diameter and Motor ID: reported motor; Mount path: launch mount',
    ]);

    const allActive = { id: 'all', name: 'All active', isDefault: true, motors: state.mountMotors };
    const target = { ...allActive, id: 'sustainer', name: 'Sustainer only', isDefault: false,
      stageActiveness: { [newId]: false } };
    const plan = planConfigSwitch({ ...state, unmatchedRefs: {}, activeConfigId: allActive.id, savedConfigs: [allActive, target] },
      target, statedWeightTextFor(INITIAL_UNITS));
    const next = { ...state, ...plan };
    const prepared = prepare(next, CLASSIC);
    const switched = await flyBuiltDesign({ tree: plan.tree, built: prepared.built,
      derived: { ...prepared.d, primaryMountId: prepared.d.primaryMountId! }, provenance: prepared.provenance,
      aero: CLASSIC, launch: state.launch, activeConfigId: plan.activeConfigId, savedConfigs: plan.savedConfigs,
      onSupersonicUpgrade: () => {} });
    expect([...switched.flight.result.events, ...(switched.flight.result.branches ?? []).flatMap(b => b.events)])
      .toContainEqual(expect.objectContaining({ type: 'IGNITION', motorMountId: 'boo-mmt' }));
    expect(switched.run.maxAltitude).toBeCloseTo(out.run.maxAltitude!, 6);
    target.stageActiveness[newId] = true;
    addRuns([switched.run]);
    const saved = loadRuns()[0]!;
    expect(saved.inactiveStagesFlown).toEqual(['Booster']);
    const disclosure = 'All stages are included in the simulation, including “Booster”';
    expect(runConfigurationHeading(saved, 'm')).toContain(disclosure);
    const table = runsToTable([saved]);
    expect(table.rows[0]![table.headers.indexOf('Flight config')]).toContain(disclosure);
  }, 30000);

  it('Dec21:S7f-1 scopes Launch identity when the reported motor is in the launch mount', async () => {
    const { tree, targetMountIds: [first, second] } = separateRing();
    const { out } = await bothWays(blank(tree, {
      [first!]: mm('E20', { spec: curve('E20'), meta: { label: 'E20', motorId: 'first' } }),
      [second!]: mm('E22', { spec: curve('E22'), meta: { label: 'E22', motorId: 'second' } }),
    }), CLASSIC);
    const { run } = out;
    expect(run.batchMounts).toHaveLength(2);
    expect(run.delayResolution!.mounts.find(m => m.mountId === run.delayMountId)?.mountPath).toBe(run.mountPath);
    const table = runsToTable([run]);
    expect.soft(table.headers.at(-1)).toBe('Motor ID scope');
    expect(table.rows[0]?.at(-1)).toBe('Diameter, Motor ID and Mount path: reported motor');
  }, 30000);

  it('Dec21:S7c-1 records the RASAero booster exclusion on the saved Launch flight', async () => {
    const name = '38-54 2-stage.CDX1';
    const imported = importCdx1(new TextDecoder().decode(fixture(name)));
    const plan = await planHeadlessImport(imported);
    const state = { ...plan.snapshot, unmatchedRefs: plan.unmatchedRefs };
    const excluded = state.savedConfigs[0]!;
    const switched = planConfigSwitch(state, excluded, statedWeightTextFor(INITIAL_UNITS));
    const { run } = await simulateDesign({ ...state, ...switched });
    expect(run.inactiveStagesFlown).toEqual(['Booster']);
    addRuns([run]);
    const saved = loadRuns()[0]!;
    expect(runConfigurationHeading(saved, 'm')).toContain('including “Booster”, which this configuration marks inactive');
    expect(runsToCsv([saved])).toContain('which this configuration marks inactive');
    const print = designPrintHtml({ tree: switched.tree, info: null, units: INITIAL_UNITS, radiusMode: 'diameter',
      withMotors: true, appVersion: 'test', changedSince: [], run: saved });
    expect(print).toContain('including “Booster”, which this configuration marks inactive');
    expect(switched.note.group!.lines.filter(line => /I12.booster-excluded|I06.stage-activeness/.test(line.kind))
      .map(line => line.kind)).toEqual(['I12.booster-excluded']);
  }, 30_000);

  it('Dec21:S7c-1 carries the booster exclusion into New configuration', async () => {
    const name = '38-54 2-stage.CDX1';
    const plan = await planHeadlessImport(importCdx1(new TextDecoder().decode(fixture(name))));
    const state = { ...plan.snapshot, unmatchedRefs: plan.unmatchedRefs };
    const switched = { ...state, ...planConfigSwitch(state, state.savedConfigs[0]!, statedWeightTextFor(INITIAL_UNITS)) };
    const created = createLoadedConfig(switched)!;
    const booster = switched.tree.components[1]!.id!;
    expect(created.savedConfigs.at(-1)?.stageActiveness?.[booster]).toBe(false);
    expect((await simulateDesign({ ...switched, ...created })).run.inactiveStagesFlown).toEqual(['Booster']);
  }, 30_000);

  it('Dec21:S7c-1 switches the left-out booster on when a motor is loaded into it', async () => {
    const plan = await planHeadlessImport(importCdx1(new TextDecoder().decode(fixture('38-54 2-stage.CDX1'))));
    const state = { ...plan.snapshot, unmatchedRefs: plan.unmatchedRefs };
    const switched = { ...state, ...planConfigSwitch(state, state.savedConfigs[0]!, statedWeightTextFor(INITIAL_UNITS)) };
    const booster = switched.tree.components[1]!;
    const mount = motorMounts({ components: [booster] })[0]!.id!;
    const motor = state.savedConfigs.map(c => c.motors[mount]).find(Boolean)!;
    expect(switched.mountMotors[mount]).toBeUndefined();
    const loaded = { ...switched, mountMotors: { ...switched.mountMotors, [mount]: motor } };
    expect((await simulateDesign(loaded)).run.inactiveStagesFlown).toBeUndefined();
    // Saved, and in a new configuration, the booster that flew is on. The untouched one stays off.
    const saved = syncActiveConfig(loaded.savedConfigs, loaded.activeConfigId, { tree: loaded.tree, motors: loaded.mountMotors, unmatchedRefs: {} });
    const xml = exportOrk({ name: 'Loaded', tree: loaded.tree, configs: exportConfigs(saved, loaded.tree, () => []), activeConfigId: loaded.activeConfigId });
    expect(xml).not.toContain('active="false"');
    expect(createLoadedConfig(loaded)!.savedConfigs.at(-1)!.stageActiveness?.[booster.id!]).toBe(true);
    expect(exportOrk({ name: 'Untouched', tree: switched.tree, configs: exportConfigs(syncActiveConfig(switched.savedConfigs, switched.activeConfigId,
      { tree: switched.tree, motors: switched.mountMotors, unmatchedRefs: {} }), switched.tree, () => []), activeConfigId: switched.activeConfigId }))
      .toContain('<stage number="1" active="false"/>');
  }, 30_000);

  it('Dec21:S7c-1 writes only the excluded booster inactive and discloses it after reopening the ORK', async () => {
    const name = '38-54 2-stage.CDX1';
    const plan = await planHeadlessImport(importCdx1(new TextDecoder().decode(fixture(name))));
    const state = { ...plan.snapshot, unmatchedRefs: plan.unmatchedRefs };
    const configs = exportConfigs(state.savedConfigs, state.tree, () => []);
    const xml = exportOrk({ name, tree: state.tree, configs, activeConfigId: state.activeConfigId });
    const inactiveConfigs = [...xml.matchAll(/<motorconfiguration configid="([^"]+)"[^>]*>([\s\S]*?)<\/motorconfiguration>/g)]
      .filter(([, , stages]) => stages?.includes('<stage number="1" active="false"/>')).map(([, id]) => id);
    expect(inactiveConfigs).toEqual([state.savedConfigs[0]!.id]);
    expect(xml.match(/active="false"/g)).toHaveLength(1);
    const included = configs.find(c => c.id === state.activeConfigId)!;
    expect(exportOrk({ name, tree: state.tree, configs: [included], activeConfigId: included.id })).not.toContain('active="false"');
    const reopened = await planHeadlessImport(importOrk(xml));
    const loaded = { ...reopened.snapshot, unmatchedRefs: reopened.unmatchedRefs };
    const switched = planConfigSwitch(loaded, loaded.savedConfigs.find(c => c.id === inactiveConfigs[0])!, statedWeightTextFor(INITIAL_UNITS));
    expect(switched.note.group!.lines.map(line => line.kind)).toContain('I06.stage-activeness');
    expect((await simulateDesign({ ...loaded, ...switched })).run.inactiveStagesFlown).toEqual(['Booster']);
  }, 30_000);

  it('a two-configuration .ork: the active configuration is named on the run', async () => {
    const imported = importOrk(fixture('lemiv-motors.ork'));
    const resolved = await resolveImportMotors(imported);
    const plan = planImport(imported, resolved, { launch: DEFAULT_CONDITIONS, text: statedWeightTextFor(INITIAL_UNITS) });
    const { out } = await bothWays({ ...plan.snapshot, unmatchedRefs: plan.unmatchedRefs }, CLASSIC);
    expect(out.run.flightConfig).toBeDefined();
    expect(out.run.flightConfigId).toBe(plan.snapshot.activeConfigId);
  }, 30000);
});
