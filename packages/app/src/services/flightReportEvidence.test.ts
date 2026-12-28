import { expect, it } from 'vitest';
import { boosterBranches, type ComponentNode, type FlightResult, type RocketTree } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import { INITIAL_UNITS } from '../prefs/units.js';
import { engineTree, flownRecoveryDevices } from '../tree/treeModel.js';
import { balanceMotor } from './asymmetricThrust.testSupport.js';
import { testResolution } from './autoDelay.testSupport.js';
import { barometricApogee } from './barometricAltitude.js';
import { branchStages } from './branchStages.js';
import { flyFinishComparison, reachedApogee } from './finishComparison.js';
import { flightNotes } from './flightNotes.js';
import { flightLoads, loadSeries } from './flightLoads.js';
import { recordedPeak } from './flightPeak.js';
import { flyImpulseBand } from './impulseBand.js';
import { DEFAULT_CONDITIONS, kernelSimOptions, type LaunchConditions } from './launchConditions.js';
import { branchReach, buildSimRun, flightStoppedEarly, reachedApogeeAt, runStoppedEarly } from './simReport.js';
import { runsToTable } from './simStore.js';

const launch = { ...DEFAULT_CONDITIONS, windAverage: 0, windStdDev: 0, launchRodLengthM: 1 };

function airframe(id: string, radius = 0): ComponentNode {
  return {
    type: 'bodytube', id: `${id}-body`, length: 0.5, outerRadius: 0.025, thickness: 0.001, children: [
      { type: 'freeformfinset', finCount: 4, thickness: 0.002, crossSection: 'rounded',
        points: [[0, 0], [0.05, 0.055], [0.16, 0.055], [0.19, 0]], position: { method: 'bottom', offset: 0 } },
      { type: 'innertube', id, name: id, motorMount: true, length: 0.12, outerRadius: 0.016,
        radialPosition: radius, position: { method: 'bottom', offset: 0 } },
      { type: 'masscomponent', mass: 0.1, length: 0.05, radius: 0.01, position: { method: 'top', offset: 0 } },
    ],
  };
}

function stage(id: string, body: ComponentNode, separationEvent = 'never', separationDelay = 0): ComponentNode {
  return { type: 'stage', id, name: id, separationEvent, separationDelay, children: [body] };
}

function sustainer(body = airframe('upper motor')): ComponentNode {
  const upper = stage('Upper', body);
  upper.children!.unshift({ type: 'nosecone', length: 0.16, aftRadius: 0.025, thickness: 0.001, shape: 'ogive' });
  return upper;
}

function ring(id: string, separationDelay: number): ComponentNode {
  return { type: 'parallelstage', id, name: id, radiusMethod: 'free', radiusOffset: 0.06, instanceCount: 2,
    separationEvent: Number.isFinite(separationDelay) ? 'launch' : 'never',
    ...(Number.isFinite(separationDelay) ? { separationDelay } : {}),
    children: [airframe(`${id} motor`)] };
}

function motor(label: string, peak: number, burn: number, delay = 0, highPower = false): MountMotor {
  const base = balanceMotor(peak, burn);
  return { ...base, label, meta: { label, highPower }, spec: { ...base.spec, designation: label, ejectionDelay: 5 },
    ignition: { event: 'launch', delay } };
}

async function fly(tree: RocketTree, assigned: [string, MountMotor][], conditions: LaunchConditions = launch,
  armingAltitudeM?: number, editTrace?: (result: FlightResult) => void) {
  const { OrkRocket } = await import('@online-openrocket/engine');
  const builtTree = engineTree(tree);
  const rocket = OrkRocket.buildTree(builtTree);
  const simOptions = { ...kernelSimOptions(conditions), series: 'full' as const, randomSeed: 42 };
  const delayResolution = testResolution(assigned, assigned.map(([, mm]) => mm.spec.ejectionDelay));
  try {
    for (const [id, mm] of assigned) {
      rocket.setMotorById(id, mm.spec);
      rocket.setMotorIgnitionById(id, mm.ignition.event, mm.ignition.delay);
    }
    const result = rocket.simulate(simOptions);
    editTrace?.(result);
    const [primaryMountId, primary] = assigned[0]!;
    const run = buildSimRun({ result, info: rocket.staticInfo(), motor: primary.spec, launch: conditions,
      rocketName: 'Report evidence', execMs: 0, advisoryTree: tree, advisoryMotors: assigned, primaryMountId, delayResolution,
      flownRecovery: flownRecoveryDevices(builtTree), windReserveRocket: rocket,
      ...(armingAltitudeM === undefined ? {} : { advisoryLimits: { armingAltitudeM } }) });
    const flight = { result, usedSupersonic: false, execMs: 0, flownDelayS: primary.spec.ejectionDelay, delayResolution };
    return { result, run, simOptions, flight, primaryMountId };
  } finally {
    rocket.release();
  }
}

it('S7a-3, S7a-4 and S7a-5 withhold a new high at cutoff after an earlier apogee', async () => {
  const body = airframe('first motor');
  body.length = 0.85;
  body.children!.push({ ...body.children![1]!, id: 'second motor', name: 'second motor' });
  body.children![2]!.mass = 0.35;
  const tree = { components: [sustainer(body)] };
  const vertical = { ...launch, geodeticMethod: 'flat' as const };
  const first: [string, MountMotor] = ['first motor', motor('First', 90, 1)];
  const late = motor('Second', 190, 1.5, 300);
  const coast = await fly(tree, [first, ['second motor', late]], { ...vertical, maxFlightTimeS: 30 });
  const earlier = coast.result.events.find(e => e.type === 'APOGEE')!;
  expect(earlier, JSON.stringify(coast.result.events)).toBeDefined();
  const second = earlier.time + 0.2;
  const assigned: [string, MountMotor][] = [first, ['second motor', { ...late, ignition: { event: 'launch', delay: second } }]];
  const conditions = { ...vertical, maxFlightTimeS: second + 0.8 };
  const { result, run, flight, primaryMountId, simOptions } = await fly(tree, assigned, conditions, 1000);
  expect(result.events.find(e => e.type === 'APOGEE')?.time).toBeLessThan(second);
  expect(result.series['Vz']?.at(-1), JSON.stringify(result.events)).toBeGreaterThan(0);
  expect(result.summary.maxAltitude).toBeGreaterThan(coast.result.summary.maxAltitude);
  expect(result.events.some(e => e.type === 'SIM_ABORT' || e.type === 'GROUND_HIT')).toBe(false);
  expect.soft(flyImpulseBand({ tree, assigned, hardware: undefined, refusedMountIds: [],
    launch: conditions, primaryMountId, flight, run })).toBeNull();
  expect.soft(await flyFinishComparison(tree, flight, { assigned, hardware: undefined, refusedMountIds: [],
    primaryMountId, simOptions, fly: { hybrid: false, supersonic: false, kbf: false } })).toBeUndefined();
  expect.soft(run.commentTypes).toContain('arming-apogee-unavailable');
  expect.soft(run.commentTypes).not.toContain('arming-apogee-low');
  expect.soft(run.mainFlightEvents).toEqual({ apogee: false, landing: false });
  expect.soft(reachedApogeeAt(run)).toBeNull();
  expect.soft(barometricApogee(result)).toBeNull();
  expect.soft(run.maxAltitude).toBe(result.summary.maxAltitude);

  const landed = await fly(tree, assigned, vertical);
  expect(landed.run.mainFlightEvents).toEqual({ apogee: true, landing: true });
  // S7a-b7: the load window covers the second, higher climb as well.
  const firstPeak = landed.result.events.find(e => e.type === 'APOGEE')!.time;
  const highest = landed.run.timeToApogee;
  expect(highest).toBeGreaterThan(firstPeak);
  const peakLoad = flightLoads(landed.result).maxQ!;
  const climbs = landed.result.series.time.flatMap((t, i) => t <= highest
    ? [0.5 * landed.result.series['\u03c1']![i]! * (landed.result.series.mach[i]! * landed.result.series['Vs']![i]!) ** 2] : []);
  expect(peakLoad.value).toBeCloseTo(Math.max(...climbs), 6);
  expect(peakLoad.time).toBeGreaterThan(firstPeak);
  const q = loadSeries(landed.result.series, landed.result.events)['dynamicPressure']!;
  expect(q.every((value, i) => landed.result.series.time[i]! <= highest || value === null)).toBe(true);
  const laterDescent = await fly(tree, assigned, { ...vertical, maxFlightTimeS: landed.run.timeToApogee + 0.5 });
  expect(laterDescent.result.series['Vz']?.at(-1)).toBeLessThan(0);
  expect(laterDescent.run.mainFlightEvents).toEqual({ apogee: true, landing: false });
  expect(reachedApogee(laterDescent.result)).toBe(true);
  expect(reachedApogeeAt(laterDescent.run)).toBeGreaterThan(second);
  expect(reachedApogee(coast.result)).toBe(true);

  const laterStart = earlier.time + 0.5;
  const gentle = motor('Second', 65, 1.5, laterStart);
  const below = await fly(tree, [first, ['second motor', gentle]], { ...vertical, maxFlightTimeS: laterStart + 0.2 });
  expect(below.result.series['Vz']?.at(-1)).toBeGreaterThan(0);
  expect(below.result.series.altitude.at(-1)).toBeLessThan(below.result.summary.maxAltitude);
  expect.soft(below.run.mainFlightEvents).toEqual({ apogee: false, landing: false });
  expect.soft(reachedApogeeAt(below.run)).toBeNull();
  expect.soft(barometricApogee(below.result)).toBeNull();
}, 30000);

it('keeps an apogee recorded just before cutoff and during a gusty drogue descent', async () => {
  const body = airframe('upper motor');
  body.children!.push({ type: 'parachute', id: 'drogue', diameter: 0.15, deployEvent: 'apogee' });
  const tree = { components: [sustainer(body)] };
  const assigned: [string, MountMotor][] = [['upper motor', motor('Upper test', 95, 1)]];
  const conditions = { ...launch, windAverage: 2, windStdDev: 15 };
  const completed = await fly(tree, assigned, conditions);
  const apogee = completed.result.events.find(e => e.type === 'APOGEE')!.time;
  const near = await fly(tree, assigned, { ...conditions, maxFlightTimeS: apogee + 0.01 });
  expect(near.result.events.some(e => e.type === 'APOGEE')).toBe(true);
  expect(near.run.mainFlightEvents).toEqual({ apogee: true, landing: false });
  const descent = await fly(tree, assigned, { ...conditions, maxFlightTimeS: apogee + 1 });
  expect(descent.result.events.some(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT')).toBe(true);
  expect(descent.result.series['Vz']?.at(-1)).toBeLessThan(0);
  expect(descent.run.mainFlightEvents).toEqual({ apogee: true, landing: false });
}, 30000);

it('recognizes a last sample at the peak when vertical speed reaches zero', () => {
  const trace = { series: { time: [0, 1, 2, 3], altitude: [0, 10, 9, 12], Vz: [0, 0, -2, 0] },
    events: [{ type: 'APOGEE', time: 1 }, { type: 'SIMULATION_END', time: 3 }] } as unknown as FlightResult;
  expect(recordedPeak(trace)).toEqual({ index: 3, altitude: 12, stillClimbing: false });
  expect(reachedApogee(trace)).toBe(true);
});

it('does not call a gust under the main a climb because a motor fired between drogue and main', () => {
  const trace = { series: { time: [0, 8, 12, 24, 25], altitude: [0, 400, 350, 60, 60.2], Vz: [50, 0, -8, -5, 1] },
    events: [{ type: 'APOGEE', time: 8 }, { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 8 }, { type: 'IGNITION', time: 10 },
      { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 15 }, { type: 'SIMULATION_END', time: 25 }] } as unknown as FlightResult;
  expect(recordedPeak(trace).stillClimbing).toBe(false);
  expect(recordedPeak({ ...trace, events: trace.events.filter(e => e.time !== 15) }).stillClimbing).toBe(true);
});

it('S7a-6 qualifies the CG, CP and static margin sampled after a guide-exit split', async () => {
  const lower = stage('Lower', airframe('lower motor'));
  const tree = { components: [sustainer(), lower] };
  const assigned: [string, MountMotor][] = [
    ['upper motor', motor('Upper test', 95, 1)], ['lower motor', motor('Lower test', 60, 1)],
  ];
  const conditions = { ...launch, timeStepS: 0.15, maxFlightTimeS: 2 };
  const intact = await fly(tree, assigned, conditions);
  const firstCp = intact.result.series.cpLocation.findIndex(Number.isFinite);
  const crossing = intact.run.timeToRodDeparture!;
  const sample = intact.result.series.time[firstCp]!;
  expect(crossing).toBeLessThan(sample);
  lower.separationEvent = 'launch';
  lower.separationDelay = (crossing + sample) / 2;
  const { result, run } = await fly(tree, assigned, conditions);
  const split = result.events.find(e => e.type === 'STAGE_SEPARATION')!;
  const cpIndex = result.series.cpLocation.findIndex(Number.isFinite);
  expect(split.time).toBeGreaterThan(run.timeToRodDeparture!);
  expect(split.time).toBeLessThanOrEqual(result.series.time[cpIndex]!);
  expect(run.launchCG).toBe(result.series.cgLocation[cpIndex]);
  expect(run.launchCP).toBe(result.series.cpLocation[cpIndex]);
  expect(run.launchStaticMarginCal).toBe(result.series.stability[cpIndex]);
  const { headers, rows } = runsToTable([run]);
  expect(rows[0]![headers.indexOf('Guide-exit value sources')]).toContain('first CP sample after stage separation');
}, 30000);

it.each([1, 2])('keeps ordinary %i-stage flight comments and tiers', async count => {
  const tree = { components: [sustainer()] };
  const assigned: [string, MountMotor][] = [['upper motor', motor('Upper test', 95, 1)]];
  if (count === 2) {
    tree.components.push(stage('Lower', airframe('lower motor'), 'burnout'));
    assigned.push(['lower motor', motor('Lower test', 60, 1)]);
  }
  const { run } = await fly(tree, assigned);
  const notes = flightNotes(run, INITIAL_UNITS).comments.map(({ type, tier, text }) => [type, tier, text]);
  const landing = ['landing-rate', 'danger',
    'Landing at 11.4 m/s (38 ft/s) of descent \u2014 above the 6.1 m/s (20 ft/s) landing target.'];
  expect(notes).toEqual(count === 1 ? [
    landing, ['static-margin-under', 'danger', 'Static margin 0.19 cal \u2014 under-stable.'],
    ['delay-offset', 'information', 'Flown delay 5s vs optimal 8.6s.'],
  ] : [
    landing, ['static-margin-under', 'danger', 'Static margin 0.38 cal \u2014 under-stable.'],
    ['delay-offset', 'information', 'upper motor: flown delay 5s vs optimal 8.3s.'],
    ['landing-rate', 'danger', 'Lower lands at 11.7 m/s (38 ft/s) of descent \u2014 above the 6.1 m/s (20 ft/s) landing target.'],
  ]);
}, 30000);

it('S7a-b6 keeps the height reached by a rising booster for sizing and leaves its apogee unavailable', async () => {
  const design = { components: [sustainer(), stage('Lower', airframe('lower motor'), 'launch', 1)] };
  const motors: [string, MountMotor][] = [
    ['upper motor', motor('Upper test', 75, 1.5)], ['lower motor', motor('Lower test', 45, 0.8)],
  ];
  const { run, result } = await fly(design, motors, { ...launch, maxFlightTimeS: 1.5 });
  const [booster] = boosterBranches(result);
  expect(booster?.series['Vz']?.at(-1)).toBeGreaterThan(0);
  expect(booster?.events.some(e => e.type === 'GROUND_HIT')).toBe(false);
  const branch = run.branches![0]!;
  expect(branch.apogee).toBeNull();
  expect(branchReach(branch)).toBeGreaterThan(0);
  const { headers, rows } = runsToTable([run], INITIAL_UNITS);
  expect(rows[0]?.[headers.findIndex(cell => cell.startsWith('First booster apogee'))]).toBe('');
}, 30000);

it.each([2, 3, 4])('S7a-b5 and S13a-6-1 report the recovery and motors carried in a %i-stage flight', async count => {
  const booster = stage('Middle', airframe('middle motor'), 'burnout');
  booster.children![0]!.children!.push(ring('Ring', Infinity));
  const rest = Array.from({ length: count - 2 }, (_, i) => stage(`Lower ${i}`, airframe(`lower motor ${i}`)));
  if (rest.length) {
    rest.at(-1)!.children![0]!.children!.push({ type: 'parachute', id: 'lower-chute', name: 'Lower | chute',
      diameter: 0.2, deployEvent: 'launch', deployDelay: 300 });
  }
  const tree = { components: [sustainer(), booster, ...rest] };
  const assigned: [string, MountMotor][] = [['upper motor', motor('Upper test', 100, 1)],
    ['middle motor', motor('Middle test', 70, 1)], ['Ring motor', motor('Ring test', 60, 0.8, 0, true)],
    ...rest.map((_, i): [string, MountMotor] => [`lower motor ${i}`, motor(`Lower test ${i}`, 45, 0.8)])];
  const { result, run } = await fly(tree, assigned);
  const [branch] = boosterBranches(result);
  expect(branch?.events.find(e => e.type === 'STAGE_SEPARATION')?.sourceId, JSON.stringify(result.events)).toBe('Middle');
  expect(branch?.events.some(e => e.type === 'GROUND_HIT')).toBe(true);
  const reported = run.branches![0]!;
  expect.soft(reported.motorLabel).toContain('Middle test');
  expect.soft(reported.motorLabel).toContain('Ring test');
  expect.soft(reported.highPower).toBe(true);
  expect.soft(reported.recoveryFitted).toBe(rest.length > 0);
  const notes = flightNotes(run, INITIAL_UNITS).comments;
  if (rest.length) {
    expect.soft(reported.motorLabel).toContain(`Lower test ${rest.length - 1}`);
    expect.soft(run.safeDeployment).toBe('caution');
    expect.soft(run.comments).toContain('Middle: \u201cLower / chute\u201d did not open in flight');
    expect(notes).toContainEqual(expect.objectContaining({ type: 'booster-recovery-never-opened', tier: 'danger' }));
  } else {
    expect(notes).toContainEqual(expect.objectContaining({ type: 'booster-no-recovery', tier: 'danger' }));
  }
}, 30000);

it('S7a-g1 assigns a never-separating lower stage to the upper ring that takes it', async () => {
  const body = airframe('upper motor');
  body.children!.push(ring('Ring', 1.4));
  const lower = airframe('lower motor');
  lower.children!.push({ type: 'parachute', id: 'lower-chute', name: 'Lower chute',
    diameter: 0.3, deployEvent: 'apogee' });
  const tree = { components: [sustainer(body), stage('Lower', lower)] };
  const assigned: [string, MountMotor][] = [['upper motor', motor('Upper test', 80, 1)],
    ['lower motor', motor('Lower test', 75, 1)], ['Ring motor', motor('Ring test', 55, 1)]];
  const { result, run } = await fly(tree, assigned);
  const [branch] = boosterBranches(result);
  expect(branch?.events.find(e => e.type === 'STAGE_SEPARATION')?.sourceId, JSON.stringify(result.events)).toBe('Ring');
  expect(branch?.events.some(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT' && e.sourceId === 'lower-chute')).toBe(true);
  expect(branchStages(tree, result).carrier.get('Lower')).toBe(branch);
  expect.soft(run.missedRecoveryDeployment).toBeUndefined();
  expect.soft(run.comments).not.toContain('Lower chute\u201d did not open');
  expect(run.delayResolution?.mounts.find(m => m.mountId === 'lower motor')?.rawOptimum).toBeNull();
}, 30000);

it('moves recovery ownership to the branch produced by a later split', async () => {
  const bottom = airframe('bottom motor');
  bottom.children!.push({ type: 'parachute', id: 'bottom-chute', name: 'Bottom chute',
    diameter: 0.3, deployEvent: 'launch', deployDelay: 300 });
  const tree = { components: [sustainer(), stage('Middle', airframe('middle motor'), 'launch', 1.3),
    stage('Bottom', bottom, 'launch', 1.8)] };
  const { result, run } = await fly(tree, [['upper motor', motor('Upper test', 95, 1)],
    ['middle motor', motor('Middle test', 70, 1)], ['bottom motor', motor('Bottom test', 55, 1, 0, true)]]);
  const [middle, lower] = boosterBranches(result);
  const membership = branchStages(tree, result);
  expect(membership.membership.get(middle!)?.initial).toEqual(['Middle', 'Bottom']);
  expect(membership.carrier.get('Bottom')).toBe(lower);
  expect(run.branches?.[0]).toMatchObject({ stageId: 'Middle', recoveryFitted: false, highPower: false });
  expect(run.branches?.[1]).toMatchObject({ stageId: 'Bottom', recoveryFitted: true, highPower: true });
  expect(run.comments).toContain('Bottom: \u201cBottom chute\u201d did not open in flight');
  expect(run.comments).not.toContain('Middle: \u201cBottom chute\u201d did not open in flight');
  const birth = middle!.events.find(e => e.type === 'STAGE_SEPARATION')!;
  middle!.events.push({ ...birth, time: birth.time + 0.2 });
  expect(branchStages(tree, result).membership.has(middle!)).toBe(false);
}, 30000);

it('grades the detached core at landing using its own motor after the high-power strap-ons leave', async () => {
  const core = stage('Core', airframe('core motor'), 'launch', 0.8);
  core.children![0]!.children!.push(ring('Strap-ons', 1.1));
  const tree = { components: [sustainer(), core] };
  const { result, run } = await fly(tree, [['upper motor', motor('Upper test', 95, 1)],
    ['core motor', motor('F test', 70, 0.7)], ['Strap-ons motor', motor('H test', 100, 0.75, 0, true)]]);
  const [coreTrace, ringTrace] = boosterBranches(result);
  expect(coreTrace?.events.filter(e => e.type === 'STAGE_SEPARATION').map(e => e.sourceId)).toEqual(['Core', 'Strap-ons']);
  expect(coreTrace?.events.some(e => e.type === 'GROUND_HIT')).toBe(true);
  expect(ringTrace?.events.some(e => e.type === 'GROUND_HIT')).toBe(true);
  expect(run.branches?.[0]).toMatchObject({ stageId: 'Core', motorLabel: expect.stringContaining('H test'), highPower: false });
  expect(run.branches?.[1]).toMatchObject({ stageId: 'Strap-ons', highPower: true });
  const dangers = flightNotes(run, INITIAL_UNITS).comments.filter(note => note.type === 'booster-no-recovery');
  expect(dangers.map(note => note.text)).toEqual([expect.stringContaining('Strap-ons has NO recovery device')]);
}, 30000);

it('S7a-g2 uses the end of the detached ring branch for the lower stage motor', async () => {
  const body = airframe('upper motor');
  body.children!.push(ring('Ring', 1));
  const lower = airframe('lower motor', 0.006);
  lower.children!.push({ type: 'parachute', id: 'lower-chute', name: 'Lower chute',
    diameter: 0.3, deployEvent: 'launch', deployDelay: 1.6 });
  const tree = { components: [sustainer(body), stage('Lower', lower)] };
  const { result, run } = await fly(tree, [['upper motor', motor('Upper test', 95, 1)],
    ['lower motor', motor('Lower test', 60, 3)], ['Ring motor', motor('Ring test', 65, 0.85)]]);
  const [branch] = boosterBranches(result);
  expect(branch?.events.some(e => e.type === 'SIM_ABORT'), JSON.stringify(branch?.events ?? result.events)).toBe(true);
  expect(result.events.some(e => e.type === 'GROUND_HIT')).toBe(true);
  expect(run.simWarnings?.find(w => w.key === 'ASYMMETRIC_THRUST_LONE')?.message).toContain('beyond the recorded flight');
}, 30000);

it('BX26-11 retains a completed flight when a late deployment aborts after touchdown', async () => {
  const body = airframe('first motor');
  body.children!.push({ ...body.children![1]!, id: 'late motor' });
  const tree = { components: [sustainer(body)] };
  body.children!.push({ type: 'parachute', id: 'late-chute', name: 'Late chute',
    diameter: 0.3, deployEvent: 'launch', deployDelay: 300 });
  const first: [string, MountMotor] = ['first motor', motor('First', 65, 1)];
  const completed = await fly(tree, [first, ['late motor', motor('Late', 5, 1, 300)]], { ...launch, maxFlightTimeS: 40 });
  const ground = completed.result.events.find(e => e.type === 'GROUND_HIT')!.time;
  body.children!.at(-1)!.deployDelay = ground + 0.7;
  const late: [string, MountMotor] = ['late motor', motor('Late', 5, 1, ground + 0.2)];
  const { result, run, flight, simOptions, primaryMountId } = await fly(tree, [first, late]);
  const touchdown = result.events.find(e => e.type === 'GROUND_HIT')!;
  const abort = result.events.find(e => e.type === 'SIM_ABORT')!;
  expect(abort?.time).toBeGreaterThan(touchdown.time);
  expect(run.maxAltitude).toBeCloseTo(completed.run.maxAltitude, 6);
  expect(run.totalFlightTime).toBeCloseTo(completed.run.totalFlightTime, 6);
  expect(run.landingRate).toBeCloseTo(completed.run.landingRate!, 6);
  expect(flightStoppedEarly(result)).toBe(false);
  expect(runStoppedEarly(run)).toBe(false);
  expect(run.simWarnings).toContainEqual(expect.objectContaining({ key: 'EventAfterLanding' }));
  expect(completed.run.burnoutMass).toBeGreaterThan(0);
  expect.soft(run.burnoutMass).toBeCloseTo(completed.run.burnoutMass!, 8);
  expect(completed.run.recoveryEvents).toHaveLength(1);
  expect.soft(run.recoveryEvents).toEqual(completed.run.recoveryEvents);
  expect(completed.run.optimumDelayS).toBeGreaterThan(0);
  expect.soft(run.optimumDelayS).toBeCloseTo(completed.run.optimumDelayS!, 8);
  expect(completed.run.railProfile).toBeDefined();
  expect.soft(run.railProfile).toEqual(completed.run.railProfile);
  expect(completed.run.windAngleReserve).toBeDefined();
  expect.soft(run.windAngleReserve).toEqual(completed.run.windAngleReserve);
  expect.soft(await flyFinishComparison(tree, flight, {
    assigned: [first, late], hardware: undefined, refusedMountIds: [], primaryMountId, simOptions,
    fly: { hybrid: false, supersonic: false, kbf: false },
  })).toBeDefined();
  expect.soft(flyImpulseBand({ tree, assigned: [first, late], hardware: undefined, refusedMountIds: [],
    launch, primaryMountId, flight, run })).not.toBeNull();
}, 30000);

it.each(['lower stage', 'attached ring', 'later split'])('credits an inherited chute on a %s', async carrier => {
  const middle = stage('Middle', airframe('middle motor'));
  const bottom = carrier === 'attached ring' ? ring('Bottom', Infinity) : stage('Bottom', airframe('Bottom motor'));
  const chute: ComponentNode = { type: 'parachute', id: 'bottom-chute', name: 'Bottom | chute',
    diameter: 0.25, deployEvent: 'apogee' };
  bottom.children![0]!.children!.push(chute);
  if (carrier === 'attached ring') middle.children![0]!.children!.push(bottom);
  const tree = { components: [sustainer(), middle, ...(carrier === 'attached ring' ? [] : [bottom])] };
  const assigned: [string, MountMotor][] = [['upper motor', motor('Upper test', 95, 1)],
    ['middle motor', motor('Middle test', 70, 1, 0, true)], ['Bottom motor', motor('Bottom test', 55, 1, 0, true)]];
  const intact = await fly(tree, assigned);
  const apogee = intact.result.events.find(e => e.type === 'APOGEE')!.time;
  Object.assign(middle, { separationEvent: 'launch', separationDelay: apogee + 0.5 });
  if (carrier === 'later split') Object.assign(bottom, { separationEvent: 'launch', separationDelay: apogee + 1 });
  const { result, run } = await fly(tree, assigned);
  const [branch] = boosterBranches(result).slice(-1);
  expect(result.events.find(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT' && e.sourceId === chute.id)?.time)
    .toBeLessThan(branch!.events.find(e => e.type === 'STAGE_SEPARATION')!.time);
  expect(branch?.events.some(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT' && e.sourceId === chute.id)).toBe(false);
  expect(branch?.events.some(e => e.type === 'GROUND_HIT')).toBe(true);
  expect.soft(run.comments).not.toContain('Bottom / chute\u201d did not open in flight');
  expect.soft(run.branches?.at(-1)).toMatchObject({ recoveryFitted: true, openedBeforeSeparation: true });
  expect.soft(run.commentTypes).not.toContain('booster-recovery-never-opened');
}, 30000);

it('does not assign a lower stage to the sustainer when a detached trace cannot be identified', async () => {
  const middle = stage('Middle', airframe('middle motor'), 'launch', 1.3);
  const lower = stage('Lower', airframe('lower motor'));
  lower.children![0]!.children!.push({ type: 'parachute', id: 'lower-chute', name: 'Lower chute',
    diameter: 0.3, deployEvent: 'launch', deployDelay: 300 });
  const tree = { components: [sustainer(), middle, lower] };
  const { result, run } = await fly(tree, [['upper motor', motor('Upper test', 95, 1)],
    ['middle motor', motor('Middle test', 70, 1)], ['lower motor', motor('Lower test', 55, 1)]],
  launch, undefined, trace => {
    for (const branch of [trace, ...trace.branches ?? []]) {
      branch.events = branch.events.filter(e => e.type !== 'STAGE_SEPARATION');
    }
  });
  const ownership = branchStages(tree, result);
  expect.soft(ownership.stagesAt(result)).toEqual(['Upper']);
  expect.soft([...ownership.carrier.keys()]).toEqual(['Upper']);
  expect.soft(ownership.membership.has(boosterBranches(result)[0]!)).toBe(false);
  expect.soft(run.comments).not.toContain('Lower chute\u201d did not open in flight');
}, 30000);

it('compares arming height with the highest a booster has been, attached or not', async () => {
  const lower = stage('Lower', airframe('lower motor'));
  lower.children![0]!.children!.push({ type: 'parachute', id: 'lower-chute', diameter: 0.3, deployEvent: 'apogee' });
  const tree = { components: [sustainer(), lower] };
  const assigned: [string, MountMotor][] = [['upper motor', motor('Upper test', 95, 1)],
    ['lower motor', motor('Lower test', 60, 1)]];
  const intact = await fly(tree, assigned);
  const apogee = intact.result.events.find(e => e.type === 'APOGEE')!.time;
  Object.assign(lower, { separationEvent: 'launch', separationDelay: apogee + 2 });
  const arming = intact.run.maxAltitude - 3;
  const { result, run } = await fly(tree, assigned, launch, arming);
  const [branch] = boosterBranches(result);
  const reached = Math.max(...branch!.series.altitude);
  expect(reached).toBeGreaterThan(arming);
  // It separated on the way down below the arming altitude, but its electronics rode up with the stack.
  expect(run.branches?.[0]?.apogee).toBeLessThan(arming);
  expect(run.comments).not.toMatch(/Lower: Apogee/);
  const higher = await fly(tree, assigned, launch, reached + 5);
  expect(higher.run.comments).toMatch(/Lower: Apogee .* below your arming altitude/);
}, 30000);
