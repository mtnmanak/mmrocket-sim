import { branchReach, descentVerdict, mainFlightStoppedClimbing, reachedApogeeAt, runStabilityState } from './simReport.js';
import { gradeBatchRun, type Criteria } from './batchCriteria.js';
import { effectiveSafetyLimits, type SafetyLimits } from './safetyLimits.js';
import { probeFlight, testMotor, testResolution } from './autoDelay.testSupport.js';
import { delayMountsOf, solveAutoDelays } from './autoDelaySolver.js';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentNode, FlightResult, FlightSeries, NozzleTermOptions, RocketTree, StaticInfo } from '@online-openrocket/engine';
import {
  aerodynamicLength, appendRunComment, launchGuideExplanation, buildSimRun, reconcileRunStability, commentAcksAlign, commentLevelsAlign, commentTypesOf, withoutUnavailableSafetyComments, commentsOf, conditionsKeyOf, sameConditions, extractLandingDrift, extractMaxRollRate,
  formatRunLabel, formatStability, openingVerdict, deploymentVerdict, deploymentRole, openingPolicy,
  recommendDelay, PHYSICS_REVISION,
  AERO_MODEL_CHANGED, changedSinceRun, formatRunWhen, formatRunWhenProse, listAnd,
  pressureThrustActive, PRESSURE_THRUST_CHANGED, runCarriesNozzleStamp, runHasCaution, runHasDanger,
  ROLL_RATE_MEANINGFUL_RAD_S, runMatchesDesign, runStoppedEarly, SAFETY, stabilityFloorCal, stabilityLength, stabilityPercent, stabilityState, storedSimCost,
  kernelGravity, physicsRevisionsMissed, physicsChangeLabels, describeRunChanges, type DesignMatchKey, type FreshSimRun, type SimRun,
} from './simReport.js';
import { summaryOf } from './storedRunIdentity.js';
import { runsToCsv, runsToTable } from './simStore.js';
import { BASE_DRAG_MARGIN_NOTE } from './baseDragImportNotes.js';
import { comparable, idFree } from './simulate.testSupport.js';
import { DEFAULT_CONDITIONS, type LaunchConditions } from '../components/LaunchPanel.js';
import { DEFAULT_TIME_STEP_S } from './launchConditions.js';
import { defaultTree, engineTree, flownRecoveryDevices, motorMounts, stages } from '../tree/treeModel.js';
import { stageMotorInfo } from './flightPipeline.js';
import type { MountMotor } from '../model/design.js';
import { densityAltitudeM } from './atmosphere.js';
import { formatWarning, warningAckOf } from './simWarnings.js';
import { INITIAL_UNITS, IMPERIAL_UNITS, uiToSi } from '../prefs/units.js';
import { classifyRecoveryDevices } from './recoverySizing.js';
import { nozzleData } from './nozzleData.js';
import { nozzleForMotorId, resetNozzleDbCache } from './nozzleDb.js';
import { simulateDesign } from './simulateDesign.js';
import { isAcknowledged } from './warningAck.js';
import { flightNotes } from './flightNotes.js';

it.each([
  ['stopped in the climb', { mainFlightEvents: { apogee: false, landing: false } }, true],
  ['stopped in the descent', { mainFlightEvents: { apogee: true, landing: false } }, false],
  ['an older record, highest at its end', { timeToApogee: 5, totalFlightTime: 5 }, true],
  ['an older record, highest before its end', { timeToApogee: 5, totalFlightTime: 9 }, false],
  ['a record without a flight time', { timeToApogee: 15.9, totalFlightTime: NaN }, false],
  ['a record without either time', { timeToApogee: null, totalFlightTime: null }, false],
  ['a summary from a file', { importedSummary: true, timeToApogee: 15.9, totalFlightTime: NaN, groundHitVelocity: 5 }, false],
] as const)('knows whether a flight has an apogee: %s', (_name, fields, stopped) => {
  const run = { timeToApogee: 5, totalFlightTime: 9, landingRate: null,
    simWarnings: [{ key: 'INCOMPLETE_FLIGHT', message: '', priority: 'HIGH' }], ...fields } as unknown as SimRun;
  expect(mainFlightStoppedClimbing(run)).toBe(stopped);
  expect(reachedApogeeAt(run)).toBe(stopped ? null : fields && 'timeToApogee' in fields ? fields.timeToApogee : 5);
});

it('Dec21:BX-8 ends the reported duration at main touchdown and preserves an unfinished duration', () => {
  const result = fakeResult();
  result.events = [{ type: 'APOGEE', time: 3 }, { type: 'GROUND_HIT', time: 10 }, { type: 'EJECTION_CHARGE', time: 12 }];
  result.branches = [
    { name: 'Main', events: result.events, series: result.series },
    { name: 'Booster', events: [{ type: 'SIM_ABORT', time: 2 }], series: result.series },
  ];
  result.summary.flightTime = 12;
  const input = { result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Flight duration', execMs: 1 };
  const landed = buildSimRun(input);
  expect(landed.totalFlightTime).toBe(10);
  expect(landed).toHaveProperty('mainFlightEvents', { apogee: true, landing: true });
  const { headers, rows } = runsToTable([landed]);
  expect(rows[0]?.[headers.indexOf('Total flight time (s)')]).toBe(10);
  result.events = [];
  result.branches = [
    { name: 'Main', events: [], series: result.series },
    { name: 'Booster', events: [{ type: 'GROUND_HIT', time: 8 }], series: result.series },
  ];
  const unfinished = buildSimRun(input);
  expect(unfinished.totalFlightTime).toBe(12);
  expect(unfinished).toHaveProperty('mainFlightEvents', { apogee: false, landing: false });
});

it('J1 labels all frozen Launch mounts and legacy clusters in plot/report identities', () => {
  expect(formatRunLabel({ rocket: 'Rocket', motor: 'C6-5', manufacturer: 'Estes', motorCount: 3 }))
    .toBe('Rocket · 3× C6-5 (Estes)');
  const batchMounts: NonNullable<SimRun['batchMounts']> = [
    { mountId: 'a', mountName: 'Core', motor: 'M1780NT', count: 1, role: 'candidate' },
    { mountId: 'b', mountName: 'Ring', motor: 'K1499N', count: 3, role: 'kept' },
  ];
  expect(formatRunLabel({ rocket: 'Rocket', motor: 'M1780NT', manufacturer: 'AeroTech', batchMounts }))
    .toBe('Rocket · M1780NT in Core; K1499N ×3 in Ring');
});

it('S11-4 records a cached curve used by a batch run and leaves refused mounts out', () => {
  const picked = testMotor();
  const cached = { ...picked, spec: { ...picked.spec, cachedCurveFallback: 'offline' } };
  const run = buildSimRun({ result: fakeResult(), info, motor: picked.spec, launch: DEFAULT_CONDITIONS,
    rocketName: 'Batch', execMs: 1, batch: true, refusedMountIds: ['refused'],
    advisoryMotors: [['installed', cached], ['refused', { ...cached, spec: { ...cached.spec, designation: 'Refused' } }]],
  });
  expect(commentsOf(run).filter(comment => comment.text.includes('cached thrust curve'))).toEqual([
    { text: expect.stringContaining('while offline'), level: 'caution' },
  ]);
});

it('r3 saves the all-unlit Launch stamp when the 65-mount vector is omitted', () => {
  const batchMounts = Array.from({ length: 65 }, (_, i): NonNullable<SimRun['batchMounts']>[number] => ({
    mountId: `mount-${i}`, mountName: `Mount ${i}`, role: 'kept', motor: 'Example', count: 1, ignition: 'never',
  }));
  const result = fakeResult();
  result.events = [{ type: 'SIM_ABORT', cause: 'NO_LIFTOFF', time: 0 }];
  const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Unlit', execMs: 1,
    completeMotorCount: true, batchMounts, launchAllUnlit: true });
  expect(run.completeMotorCount).toBe(true);
  expect(run).not.toHaveProperty('batchMounts');
  expect(run.launchAllUnlit).toBe(true);
});

it('W1F r3 discloses a missing legacy Launch breakdown in the chart label', () => {
  expect(formatRunLabel({ rocket: 'Rocket', motor: 'C6', manufacturer: 'Estes', motorCount: 2, boosterMotors: ['G40W'] }))
    .toBe('Rocket · C6 (Estes) + G40W · mount breakdown unavailable');
});

it.each([
  { delay: 0, advice: [/Configuration caution:.*zero-second delay/, /Flown delay 0s vs optimal/] },
  { delay: Infinity, advice: [/Plugged motor \(no ejection charge\)/, /recovery must deploy on apogee\/altitude electronics/] },
])('W1F r3 omits charge advice when no motor fired with delay $delay', ({ delay, advice }) => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [
    { type: 'innertube', id: 'a', motorMount: true }, { type: 'parachute', deployEvent: 'ejection' },
  ] }] };
  const result = fakeResult();
  result.events = [];
  const input: Parameters<typeof buildSimRun>[0] = {
    result, info, motor: { ...motor, ejectionDelay: delay }, launch: DEFAULT_CONDITIONS, rocketName: 'Delayed launch',
    execMs: 1, advisoryTree: tree, advisoryMotors: [['a', {
      ...testMotor(false, delay), ignition: { event: 'launch', delay: 5 },
    }]],
  };
  const legacy = buildSimRun(input);
  result.events = [{ type: 'SIM_ABORT', time: 0, cause: 'NO_MOTORS_FIRED' }];
  const aborted = buildSimRun(input);
  for (const text of advice) {
    expect(legacy.comments).toMatch(text);
    expect(aborted.comments).not.toMatch(text);
  }
});

it('r2 ignores a charged peer that never reached its delayed ignition', () => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [
    { type: 'innertube', id: 'a', motorMount: true }, { type: 'innertube', id: 'b', motorMount: true },
  ] }] };
  const assigned: [string, MountMotor][] = [['a', testMotor(false, Infinity)], ['b', {
    ...testMotor(false, 5), ignition: { event: 'launch', delay: 200 },
  }]];
  const result = fakeResult();
  result.events.push({ type: 'IGNITION', time: 0, motorMountId: 'a' });
  const run = buildSimRun({ result, info, motor: { ...motor, ejectionDelay: Infinity },
    launch: DEFAULT_CONDITIONS, rocketName: 'Late peer', execMs: 1, advisoryTree: tree, advisoryMotors: assigned,
    primaryMountId: 'a', delayResolution: testResolution(assigned, [Infinity, 5]) });
  expect(run.comments).toContain('recovery must deploy on apogee/altitude electronics');
  result.events.push({ type: 'IGNITION', time: 0, motorMountId: 'b' });
  const litPeer = buildSimRun({ result, info, motor: { ...motor, ejectionDelay: Infinity },
    launch: DEFAULT_CONDITIONS, rocketName: 'Lit peer', execMs: 1, advisoryTree: tree, advisoryMotors: assigned,
    primaryMountId: 'a', delayResolution: testResolution(assigned, [Infinity, 5]) });
  expect(litPeer.comments).not.toContain('recovery must deploy on apogee/altitude electronics');
  // Dec21:S7a-b2: a peer that lights after touchdown has no charge that could open anything in flight either.
  const grounded = fakeResult();
  grounded.events = [{ type: 'IGNITION', time: 0, motorMountId: 'a' }, { type: 'GROUND_HIT', time: 90 }, { type: 'IGNITION', time: 200, motorMountId: 'b' }];
  const latePeer = buildSimRun({ result: grounded, info, motor: { ...motor, ejectionDelay: Infinity },
    launch: DEFAULT_CONDITIONS, rocketName: 'Peer lit on the ground', execMs: 1, advisoryTree: tree, advisoryMotors: assigned,
    primaryMountId: 'a', delayResolution: testResolution(assigned, [Infinity, 5]) });
  expect(latePeer.comments).toContain('recovery must deploy on apogee/altitude electronics');
});

it('reports a device that a plugged charge left undeployed once, not also as "did not open in flight"', () => {
  // v0.227 corpus check: 38-54 2-stage.ork and goblin-256.ork said both "did not open in flight" and "did not deploy"
  // for the same chute. The plugged-charge Danger names the cause; the generic caution keeps only the other devices.
  const tree: RocketTree = { components: [{ type: 'stage', id: 'only', children: [
    { type: 'innertube', id: 'a', motorMount: true },
    { type: 'parachute', id: 'drogue', name: 'Drogue', deployEvent: 'ejection' },
    { type: 'parachute', id: 'main', name: 'Electronic main', deployEvent: 'altitude' },
  ] }] };
  const assigned: [string, MountMotor][] = [['a', testMotor(false, Infinity)]];
  const result = fakeResult();
  result.events = [{ type: 'IGNITION', time: 0, motorMountId: 'a' }, { type: 'BURNOUT', time: 2, motorMountId: 'a' },
    { type: 'APOGEE', time: 7 }, { type: 'GROUND_HIT', time: 11 }];
  const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Once', execMs: 1,
    advisoryTree: tree, advisoryMotors: assigned, primaryMountId: 'a', delayResolution: testResolution(assigned, [Infinity]),
    flownRecovery: flownRecoveryDevices(tree) });
  const about = (name: string) => commentsOf(run).filter(c => c.text.includes(`“${name}”`)).map(c => c.text);
  expect(about('Drogue')).toEqual([expect.stringContaining('did not deploy')]);
  expect(about('Electronic main')).toEqual([expect.stringContaining('did not open in flight')]);
  expect(deploymentVerdict(run)).toBe('caution');
});

it.each(['stage', 'parallelstage'] as const)('Dec21:BX-2 identifies why a plugged %s stayed attached', type => {
  const booster: ComponentNode = { type, id: 'booster', name: 'Booster', children: [
    { type: 'innertube', id: 'mount', motorMount: true },
  ] };
  const upper: ComponentNode = { type: 'stage', id: 'upper', children: type === 'parallelstage' ? [booster] : [] };
  const tree: RocketTree = { components: type === 'stage' ? [upper, booster] : [upper] };
  const result = fakeResult();
  result.events = [{ type: 'BURNOUT', time: 2, motorMountId: 'mount' }, { type: 'GROUND_HIT', time: 11 }];
  const report = () => buildSimRun({ result, info, motor, advisoryTree: tree,
    advisoryMotors: [['mount', testMotor(false, Infinity)]], launch: DEFAULT_CONDITIONS, rocketName: 'Attached', execMs: 1 });
  const run = report();
  expect.soft(run.pluggedChargeConsequences).toEqual([expect.stringContaining('“Booster” did not separate')]);
  expect.soft(flightNotes(run, INITIAL_UNITS).comments).toContainEqual(expect.objectContaining({
    type: 'plugged-separation-consequence', tier: 'danger', text: expect.stringContaining('remained attached'),
  }));
  // A recording that stops in the air can still have a charge to come: nothing is said about separation yet.
  const landing = result.events.pop()!;
  expect(report().pluggedChargeConsequences).toBeUndefined();
  result.events.push(landing);
  result.events.splice(1, 0, { type: 'STAGE_SEPARATION', sourceId: 'booster', time: 3 });
  expect(report().pluggedChargeConsequences).toBeUndefined();
});

it('Dec21:BX-2 does not call a plugged booster attached when a stage above it left and took it along', () => {
  const mountOf = (id: string): ComponentNode => ({ type: 'innertube', id, motorMount: true });
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'upper', children: [mountOf('sustainer'), { type: 'parallelstage', id: 'straps', name: 'Straps', separationEvent: 'burnout', children: [mountOf('strap')] }] },
    { type: 'stage', id: 'core', name: 'Core booster', children: [mountOf('plug')] },
  ] };
  const result = fakeResult();
  const flown = (events: typeof result.events) => {
    result.events = events;
    return buildSimRun({ result, info, motor, advisoryTree: tree, launch: DEFAULT_CONDITIONS, rocketName: 'Taken along', execMs: 1,
      advisoryMotors: [['sustainer', testMotor(false, 3)], ['strap', testMotor(false, 3)], ['plug', testMotor(false, Infinity)]] })
      .pluggedChargeConsequences;
  };
  const burnout = { type: 'BURNOUT', time: 2, motorMountId: 'plug' }, ground = { type: 'GROUND_HIT', time: 11 };
  expect(flown([burnout, ground])).toContainEqual(expect.stringContaining('“Core booster” did not separate'));
  expect(flown([burnout, { type: 'STAGE_SEPARATION', time: 3, sourceId: 'straps' }, ground]) ?? [])
    .not.toContainEqual(expect.stringContaining('did not separate'));
});

it('BH-2 names the missing ejection charge and its separate consequences in the shared report', () => {
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'upper', children: [{ type: 'innertube', id: 'sustainer', motorMount: true, name: 'Upper mount' }] },
    { type: 'stage', id: 'lower', children: [
      { type: 'innertube', id: 'a', motorMount: true }, { type: 'innertube', id: 'b', motorMount: true },
      { type: 'parachute', id: 'drogue', name: 'Drogue', deployEvent: 'ejection' },
      { type: 'parachute', id: 'main', name: 'Electronic main', deployEvent: 'apogee' },
    ] },
  ] };
  const assigned: [string, MountMotor][] = [['a', testMotor(false, Infinity)],
    ['b', testMotor(false, 3)], ['sustainer', testMotor(false, 3)]];
  const result = fakeResult();
  result.events = [{ type: 'IGNITION', time: 0, motorMountId: 'a' }, { type: 'BURNOUT', time: 2, motorMountId: 'a' },
    { type: 'APOGEE', time: 7 }, { type: 'GROUND_HIT', time: 11 }];
  const report = (delay: number) => buildSimRun({ result, info, motor,
    launch: DEFAULT_CONDITIONS, rocketName: 'Charge test', execMs: 1, advisoryTree: tree, advisoryMotors: assigned,
    primaryMountId: 'a', delayResolution: testResolution(assigned, [delay, 3, 3]),
  });
  expect(commentsOf(report(Infinity))).toEqual(expect.arrayContaining([
    expect.objectContaining({ level: 'warning', text: expect.stringMatching(/Drogue.*did not deploy/) }),
    expect.objectContaining({ level: 'warning', text: expect.stringMatching(/Upper mount.*did not ignite/) }),
  ]));
  expect(flightNotes(report(Infinity), INITIAL_UNITS).comments).toEqual(expect.arrayContaining([
    expect.objectContaining({ tier: 'danger', type: 'plugged-recovery-consequence', text: expect.stringMatching(/Drogue.*did not deploy/) }),
    expect.objectContaining({ tier: 'danger', type: 'plugged-ignition-consequence', text: expect.stringMatching(/Upper mount.*did not ignite/) }),
  ]));
  expect(report(Infinity).pluggedChargeConsequences).toEqual([
    expect.stringMatching(/Stage.*did not separate/), // Dec21:BX-2
    expect.stringMatching(/Drogue.*did not deploy/), expect.stringMatching(/Upper mount.*did not ignite/),
  ]);
  const cause = (delay: number) => report(delay).simWarnings?.find(entry => entry.key === 'PLUGGED_CHARGE_MISSING');
  expect(formatWarning(cause(Infinity)!)).toMatchObject({
    tier: 'caution', detail: expect.stringMatching(/plugged.*no ejection charge.*Drogue.*Upper mount/i),
  });
  expect(cause(3)).toBeUndefined();
  const completed = report(Infinity);
  result.events.push({ type: 'SIM_ABORT', time: 12 });
  expect.soft(cause(Infinity)).toEqual(completed.simWarnings?.find(w => w.key === 'PLUGGED_CHARGE_MISSING'));
  expect.soft(report(Infinity).pluggedChargeConsequences).toEqual(completed.pluggedChargeConsequences);
  result.events.pop();
  result.events.unshift({ type: 'IGNITION', time: 0, motorMountId: 'b' });
  expect(cause(Infinity)?.message).toMatch(/Drogue.*Upper mount/);
  result.events.splice(3, 0, { type: 'EJECTION_CHARGE', time: 5, motorMountId: 'b' });
  expect(cause(Infinity)).toBeUndefined();

  const charge = result.events.splice(3, 1)[0]!;
  const separation = { type: 'STAGE_SEPARATION', time: 4, sourceId: 'lower' };
  result.events.splice(3, 0, separation);
  result.branches = [{ name: 'Upper', events: result.events, series: result.series }, {
    name: 'Lower', events: [separation, charge], series: result.series,
  }];
  expect(cause(Infinity)?.message).toMatch(/Upper mount/);
  expect(cause(Infinity)?.message).not.toContain('Drogue');
});

it('preserves absent simulation warnings when a missed ignition has no confirmed charge cause', () => {
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'upper', children: [{ type: 'innertube', id: 'sustainer', motorMount: true,
      outerRadius: 0.02, thickness: 0.001, maxMotorLength: 0.2 }] },
    { type: 'stage', id: 'lower', children: [{ type: 'innertube', id: 'booster', motorMount: true,
      outerRadius: 0.02, thickness: 0.001, maxMotorLength: 0.2 }] },
  ] };
  const result = fakeResult();
  result.events = [{ type: 'IGNITION', time: 0, motorMountId: 'booster' },
    { type: 'STAGE_SEPARATION', time: 2 }, { type: 'BURNOUT', time: 2, motorMountId: 'booster' },
    { type: 'APOGEE', time: 7 }, { type: 'GROUND_HIT', time: 11 }];
  const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Charge test', execMs: 1,
    advisoryTree: tree, advisoryMotors: [['booster', testMotor(false, Infinity)], ['sustainer', testMotor(false, 3)]],
    advisoryMountNames: { sustainer: 'Displayed upper mount' } });
  expect(run.pluggedChargeConsequences).toEqual([
    'The motor in “Displayed upper mount” did not ignite. The rocket carried that motor unburned.',
  ]);
  expect(run.simWarnings).toBeUndefined();
});

it.each([
  ['automatic', 0], ['automatic', 0.001], ['ejectioncharge', 0], ['ejectioncharge', 0.001],
] as const)('Dec21:BX26-3 reports a missed %s ignition at separation delay %s', (event, delay) => {
  const staged: RocketTree = { components: [
    { type: 'stage', id: 'upper', children: [
      { type: 'innertube', id: 'sustainer', name: 'Upper motor', motorMount: true },
    ] },
    { type: 'stage', id: 'lower', name: 'Booster', separationEvent: 'burnout', children: [
      { type: 'innertube', id: 'booster', motorMount: true },
      { type: 'parachute', id: 'booster-chute', name: 'Booster chute', deployEvent: 'ejection' },
    ] },
  ] };
  const result = fakeResult();
  result.events = [{ type: 'IGNITION', time: 0, motorMountId: 'booster' },
    { type: 'BURNOUT', time: 2, motorMountId: 'booster' },
    { type: 'STAGE_SEPARATION', time: 2 + delay, sourceId: 'lower' }, { type: 'GROUND_HIT', time: 11 }];
  const report = () => buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Test', execMs: 1,
    advisoryTree: staged, advisoryMotors: [['booster', testMotor(false, Infinity)],
      ['sustainer', { ...testMotor(false, 3), ignition: { event, delay: 0 } }]] });
  const run = report();
  expect(flightNotes(run, INITIAL_UNITS).comments).toContainEqual(expect.objectContaining({
    tier: 'danger', text: expect.stringMatching(/Upper motor.*did not ignite/),
  }));
  const cause = run.simWarnings?.find(w => w.key === 'PLUGGED_CHARGE_MISSING')?.message;
  expect(cause).toContain('Booster chute');
  expect(cause?.includes('Upper motor')).toBe(delay > 0);
  expect(run.pluggedChargeConsequences?.some(text => text.includes('did not separate'))).toBe(false);
  result.events.splice(2, 0, { type: 'IGNITION', time: 2, motorMountId: 'sustainer' },
    { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 2, sourceId: 'booster-chute' });
  expect(report().pluggedChargeConsequences).toBeUndefined();
});

it.each(['ignition', 'burnout', 'ejection'] as const)('Dec21:BX26-2 reports an attached stage waiting for %s only after landing', separationEvent => {
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'upper', children: [{ type: 'innertube', id: 'main', motorMount: true }] },
    { type: 'stage', id: 'booster', name: 'Booster', separationEvent, children: [
      { type: 'innertube', id: 'lower', motorMount: true },
      { type: 'parachute', id: 'other', name: 'Electronic backup', deployEvent: 'altitude' },
    ] },
  ] };
  const result = fakeResult();
  const lit = { type: 'IGNITION', time: 0, motorMountId: 'main' }, landed = { type: 'GROUND_HIT', time: 11 };
  const assigned: [string, MountMotor][] = [['main', { ...testMotor(false, 3), ignition: { event: 'launch', delay: 0 } }]];
  const report = () => buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Test', execMs: 1,
    advisoryTree: tree, advisoryMotors: assigned, flownRecovery: flownRecoveryDevices(tree) });
  const missing = () => report().simWarnings?.find(w => w.key === 'STAGE_SEPARATION_TRIGGER_MISSING');
  result.events = [lit, landed];
  const run = report();
  expect(missing()?.message).toContain('no motor is loaded in that stage');
  result.events.push({ type: 'SIM_ABORT', time: 12 });
  expect.soft(missing()).toEqual(run.simWarnings?.find(w => w.key === 'STAGE_SEPARATION_TRIGGER_MISSING'));
  expect.soft(report().pluggedChargeConsequences).toEqual(run.pluggedChargeConsequences);
  result.events.pop();
  expect(flightNotes(run, INITIAL_UNITS).comments).toContainEqual(expect.objectContaining({
    tier: 'danger', text: expect.stringMatching(/“Booster” did not separate.*remained attached/),
  }));
  expect(commentsOf(run).filter(note => note.text.includes('did not open in flight')).map(note => note.text))
    .toEqual([expect.stringContaining('Electronic backup')]);
  assigned.push(['lower', { ...testMotor(false, 3), ignition: { event: 'never', delay: 0 } }]);
  expect(missing()?.message).toContain('its motors never ignite');
  result.events = [lit];
  expect(missing()).toBeUndefined();
  result.events = [{ type: 'SIM_ABORT', time: 0, cause: 'NO_MOTORS_FIRED' }];
  expect(missing()).toBeUndefined();
  result.events = [lit, { type: 'STAGE_SEPARATION', time: 2, sourceId: 'booster' }, landed];
  expect(missing()).toBeUndefined();
});

it('Dec21:S4a-b5 reports the observed separation that cuts off burnout ignition', () => {
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'upper', children: [{ type: 'innertube', id: 'upper-mount', name: 'Airstart mount', motorMount: true }] },
    { type: 'stage', id: 'booster', separationEvent: 'launch', separationDelay: 1, children: [
      { type: 'innertube', id: 'booster-mount', motorMount: true },
    ] },
  ] };
  const result = fakeResult();
  const report = () => buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Test', execMs: 1,
    advisoryTree: tree, advisoryMotors: [
      ['booster-mount', testMotor(false, 3)], ['upper-mount', { ...testMotor(false, 3), ignition: { event: 'burnout', delay: 0 } }],
    ] });
  const notes = () => flightNotes(report(), INITIAL_UNITS).comments.filter(note => note.type === 'burnout-ignition-cut-off');
  const split = { type: 'STAGE_SEPARATION', time: 1, sourceId: 'booster' };
  result.events = [{ type: 'IGNITION', time: 0, motorMountId: 'booster-mount' }, split, { type: 'GROUND_HIT', time: 11 }];
  expect(notes()).toEqual([expect.objectContaining({ tier: 'danger', text: expect.stringMatching(/Airstart mount.*before its motor burnout/) })]);
  const completed = notes();
  result.events.push({ type: 'SIM_ABORT', time: 12 });
  expect.soft(notes()).toEqual(completed);
  result.events.pop();
  result.events.splice(1, 1);
  expect(notes()).toEqual([]);
  result.events.splice(1, 0, split, { type: 'IGNITION', time: 2, motorMountId: 'upper-mount' });
  expect(notes()).toEqual([]);
});

it.each(['burnout', 'ejectioncharge'] as const)('r2 omits zero-delay advice for an unlit launch-stage %s mount', event => {
  const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [
    { type: 'innertube', id: 'a', motorMount: true }, { type: 'parachute', deployEvent: 'ejection' },
  ] }] };
  const run = buildSimRun({ result: fakeResult(), info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Unlit', execMs: 1,
    advisoryTree: tree, advisoryMotors: [['a', { ...testMotor(false, 0), ignition: { event, delay: 0 } }]] });
  expect(run.comments).not.toContain('Configuration caution:');
  expect(run.comments).not.toContain('zero-second delay');
});

it('r2 does not attribute a delayed high-power motor to a branch that ended before ignition', () => {
  const result = fakeResult();
  result.events.push({ type: 'IGNITION', time: 0, motorMountId: 'a' });
  result.branches = [{ name: 'Sustainer', events: result.events, series: result.series }, {
    name: 'Booster', events: [{ type: 'STAGE_SEPARATION', time: 2, sourceId: 'lower' },
      { type: 'GROUND_HIT', time: 10 }], series: result.series,
  }];
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'upper', name: 'Sustainer', children: [{ type: 'innertube', id: 'a', motorMount: true }] },
    { type: 'stage', id: 'lower', name: 'Booster', children: [{ type: 'innertube', id: 'b', motorMount: true }] },
  ] };
  const delayed = { ...testMotor(false, 5), label: 'H Test', meta: { label: 'H Test', highPower: true },
    ignition: { event: 'launch' as const, delay: 200 } };
  const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Late booster', execMs: 1,
    advisoryTree: tree, advisoryMotors: [['a', testMotor()], ['b', delayed]] });
  expect(run.branches?.[0]?.motorLabel).toBeUndefined();
  expect(run.branches?.[0]?.highPower).not.toBe(true);
  expect(run.comments).not.toContain('a booster this size must recover actively');
});

it('S7b-2 describes burning shares and tail-off for single and multiple motors', () => {
  const run = buildSimRun({ result: fakeResult(), info, motor, launch: DEFAULT_CONDITIONS,
    rocketName: 'Single', execMs: 1, nozzleStages: ['Stage'], aeroModel: 'classic', rogersKbf: true });
  expect(run.comments).toContain('Thrust was corrected');
  expect(run.comments).not.toContain('whole stage’s equivalent exit area');
  const multi = buildSimRun({ result: fakeResult(), info, motor, launch: DEFAULT_CONDITIONS,
    rocketName: 'Multiple', execMs: 1, nozzleStages: ['Stage'], aeroModel: 'classic', rogersKbf: true,
    delayResolution: testResolution([['a', testMotor(false, 5)], ['b', testMotor(false, 5)]], [5, 5]) });
  expect(multi.comments).toContain('only the share of motors producing thrust');
  expect(multi.comments).not.toMatch(/fade out|until burnout/);
});

it('S3a-5 describes a Batch exit as configured when no motor ignited', () => {
  const result = fakeResult();
  result.events = result.events.filter(event => event.type !== 'IGNITION');
  const nozzleStages = ['Sta\nge'];
  const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Unlit batch',
    execMs: 1, batch: true, nozzleStages, aeroModel: 'classic', rogersKbf: true });
  expect(run.nozzleStages).toEqual(nozzleStages);
  expect(run.comments).toContain('Nozzle exit configured for Stage. Corrections apply while motors on the stage produce thrust.');
  expect(run.comments).not.toContain('Thrust was corrected for ambient pressure');
});

it('S7a-7 describes a Batch exit as configured when its only ignition came after landing', () => {
  const result = fakeResult();
  result.events = [{ type: 'GROUND_HIT', time: 5 }, { type: 'IGNITION', time: 8, motorMountId: 'late' }];
  const nozzleStages = ['Stage'];
  const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Late Batch ignition',
    execMs: 1, batch: true, nozzleStages, aeroModel: 'classic', rogersKbf: true });
  expect(run.nozzleStages).toEqual(nozzleStages);
  expect(run.comments).toContain('Nozzle exit configured for Stage. No motor on that stage ignited in flight.');
  expect(run.comments).not.toContain('Thrust was corrected for ambient pressure');
});

it('S7b-2 discloses the same nozzle model for separate nozzled stages', () => {
  const tree: RocketTree = { components: [
    { type: 'stage', id: 's0', name: 'Nozzled single', nozzleExitDiameter: 0.02,
      children: [{ type: 'innertube', id: 'a', motorMount: true }] },
    { type: 'stage', id: 's1', name: 'No nozzle', children: [
      { type: 'innertube', id: 'b', motorMount: true }, { type: 'innertube', id: 'c', motorMount: true },
    ] },
  ] };
  const run = buildSimRun({ result: fakeResult(), info, motor, launch: DEFAULT_CONDITIONS,
    rocketName: 'Stages', execMs: 1, nozzleStages: ['Nozzled single'], aeroModel: 'classic', rogersKbf: true,
    advisoryTree: tree, advisoryMotors: [['a', testMotor()], ['b', testMotor()], ['c', testMotor()]] });
  expect(run.comments).toContain('Thrust was corrected');
  expect(run.comments).not.toContain('whole stage’s equivalent exit area');
  tree.components[1]!.nozzleExitDiameter = 0.02;
  const nozzled = buildSimRun({ result: fakeResult(), info, motor, launch: DEFAULT_CONDITIONS,
    rocketName: 'Stages', execMs: 1, nozzleStages: ['Nozzled single', 'No nozzle'], aeroModel: 'classic', rogersKbf: true,
    advisoryTree: tree, advisoryMotors: [['a', testMotor()], ['b', testMotor()], ['c', testMotor()]] });
  expect(nozzled.comments).toContain('only the share of motors producing thrust');
});

it('J1 grades the first opening on airspeed while retaining ground speed', () => {
  const result = fakeResult();
  result.series.velocity = result.series.time.map(() => 18);
  result.series.mach = result.series.time.map(() => 23 / 340);
  result.series['Vs'] = result.series.time.map(() => 340);
  const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Wind', execMs: 1 });
  expect(run.deployments[0]!.groundSpeedAtDeployment).toBe(18);
  expect(run.deployments[0]!.velocityAtDeployment).toBeCloseTo(23, 10);
  expect(run.deployments[0]!.openingOk).toBe('caution');
});

it('J1 never calls a charged mixed loadout electronics-only and leaves unprobed primary advice unavailable', () => {
  const assigned = [['a', testMotor(false, Infinity)], ['b', testMotor(false, 14)]] as [string, MountMotor][];
  const resolution = testResolution(assigned, [Infinity, 14]);
  const run = buildSimRun({ result: fakeResult(), info, motor: { ...motor, ejectionDelay: Infinity },
    launch: DEFAULT_CONDITIONS, rocketName: 'Mixed', execMs: 1, primaryMountId: 'a', delayResolution: resolution });
  expect(run.comments).not.toContain('recovery must deploy on');
  expect(run.optimumDelayS).toBeNull();
  const result = fakeResult();
  result.events.push({ type: 'BURNOUT', motorMountId: 'a', time: 2 }, { type: 'BURNOUT', motorMountId: 'b', time: 2 });
  const withBurnouts = buildSimRun({ result, info, motor: { ...motor, ejectionDelay: Infinity },
    launch: DEFAULT_CONDITIONS, rocketName: 'Mixed', execMs: 1, primaryMountId: 'a', delayResolution: resolution });
  expect(withBurnouts.comments).not.toMatch(/recovery must deploy on|Infinity/);
});

it('J1 translates the last-burnout optimum to each fixed-delay mount’s own burnout', () => {
  const assigned: [string, MountMotor][] = [['a', testMotor(false, 8)], ['b', testMotor(false, 9)]];
  const result = fakeResult();
  result.summary.optimumDelay = 5;
  result.events = [...result.events.filter(e => e.type !== 'BURNOUT'),
    { type: 'BURNOUT', time: 2, motorMountId: 'a' }, { type: 'BURNOUT', time: 5, motorMountId: 'b' }];
  const run = buildSimRun({ result, info, motor: { ...motor, ejectionDelay: 8 }, launch: DEFAULT_CONDITIONS,
    rocketName: 'Two motors', execMs: 1, primaryMountId: 'a', delayResolution: testResolution(assigned, [8, 9]) });
  expect(run.optimumDelayS).toBe(8);
  expect(run.recommendedDelayS).toBe(8);
  expect(run.comments).not.toContain('Flown delay 8s vs optimal');
  expect(run.comments).toContain('b: flown delay 9s vs optimal 5.0s');
  expect(run.delayResolution?.mounts.map(m => [m.rawOptimum, m.recommendedDelay])).toEqual([[8, 8], [5, 5]]);
  expect(run.delayResolution?.mounts.map(m => m.flownDelay)).toEqual([8, 9]);
});

it.each([false, true])('W1B r3 names the primary delay comparison only with several mounts (multi=%s)', multi => {
  const assigned: [string, MountMotor][] = [['a', testMotor(false, 9)]];
  if (multi) assigned.push(['b', testMotor(false, 9)]);
  const result = fakeResult();
  result.summary.optimumDelay = 5;
  result.events = result.events.filter(e => e.type !== 'BURNOUT');
  result.events.push({ type: 'BURNOUT', time: 2, motorMountId: 'a' });
  if (multi) result.events.push({ type: 'BURNOUT', time: 3, motorMountId: 'b' });
  const delayResolution = testResolution(assigned, [9, 9]);
  delayResolution.mounts[0]!.mountName = 'Pri\nmary';
  const run = buildSimRun({ result, info, motor: { ...motor, ejectionDelay: 9 }, launch: DEFAULT_CONDITIONS,
    rocketName: 'Fixed delays', execMs: 1, primaryMountId: 'a', delayResolution });
  const expected = multi ? 'Primary: flown delay 9s vs optimal 6.0s.' : 'Flown delay 9s vs optimal 5.0s.';
  expect(commentsOf(run).map(c => c.text)).toContain(expected);
  const table = runsToTable([run]);
  expect(table.rows[0]![table.headers.indexOf('Comments')]).toContain(expected);
  expect(runsToCsv([run])).toContain(expected);
});

it.each([false, true])('W1B r4 scopes the all-plugged report advice when several mounts fire (multi=%s)', multi => {
  const assigned: [string, MountMotor][] = [['a', testMotor(false, Infinity)]];
  if (multi) assigned.push(['b', testMotor(false, Infinity)]);
  const result = fakeResult();
  result.summary.optimumDelay = 5;
  result.events = result.events.filter(e => e.type !== 'BURNOUT');
  result.events.push({ type: 'BURNOUT', time: 2, motorMountId: 'a' });
  if (multi) result.events.push({ type: 'BURNOUT', time: 3, motorMountId: 'b' });
  const delayResolution = testResolution(assigned, [Infinity, Infinity]);
  delayResolution.mounts[0]!.mountName = 'Co\nre';
  const run = buildSimRun({ result, info, motor: { ...motor, ejectionDelay: Infinity }, launch: DEFAULT_CONDITIONS,
    rocketName: 'Plugged motors', execMs: 1, primaryMountId: 'a', delayResolution });
  expect(run.delayResolution?.mounts.map(m => m.rawOptimum)).toEqual(multi ? [6, 5] : [5]);
  const expected = multi ? 'the optimal delay for Core is 6.0s.' : 'the optimal delay is 5.0s.';
  expect(commentsOf(run).find(c => c.text.startsWith('Plugged motor'))?.text).toContain(expected);
  const table = runsToTable([run]);
  expect(table.rows[0]![table.headers.indexOf('Comments')]).toContain(expected);
  expect(runsToCsv([run])).toContain(expected);
});

it.each(['post-ground', 'post-apogee', 'at-apogee', 'aborted', 'exception', 'no-ground', 'no-apogee',
  'nonfinite-ground', 'nonfinite-apogee', 'apogee-after-ground', 'negative-burnout', 'negative-optimum'] as const)(
  'ADV r2 withholds fixed advice for %s burnout evidence', evidence => {
    const result = fakeResult();
    result.events = result.events.filter(e => e.type !== 'BURNOUT'
      && !(evidence === 'no-ground' && e.type === 'GROUND_HIT')
      && !(evidence === 'no-apogee' && e.type === 'APOGEE'));
    result.events.push({ type: 'BURNOUT', time: 2, motorMountId: 'a' },
      { type: 'BURNOUT', time: evidence === 'post-ground' ? 120 : evidence === 'post-apogee' ? 8
        : evidence === 'at-apogee' ? 6.8 : 2, motorMountId: 'b' });
    if (evidence === 'aborted') result.events.push({ type: 'SIM_ABORT', time: 2.5 });
    if (evidence === 'exception') result.events.push({ type: 'EXCEPTION', time: 2.5 });
    if (evidence === 'nonfinite-ground') result.events.find(e => e.type === 'GROUND_HIT')!.time = NaN;
    if (evidence === 'nonfinite-apogee') result.events.find(e => e.type === 'APOGEE')!.time = NaN;
    if (evidence === 'apogee-after-ground') result.events.find(e => e.type === 'GROUND_HIT')!.time = 3;
    if (evidence === 'negative-burnout') result.events.filter(e => e.type === 'BURNOUT').forEach(e => { e.time = -1; });
    result.summary.optimumDelay = evidence === 'post-ground' ? -113.2 : evidence === 'negative-optimum' ? -1 : 5;
    const assigned: [string, MountMotor][] = [['a', testMotor(false, 8)], ['b', testMotor(false, 9)]];
    const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Invalid advice',
      execMs: 1, primaryMountId: 'a', delayResolution: testResolution(assigned, [8, 9]) });
    expect(run.optimumDelayS).toBeNull();
    expect(run.recommendedDelayS).toBeNull();
    expect(run.delayResolution?.mounts.map(m => [m.rawOptimum, m.recommendedDelay])).toEqual([[null, null], [null, null]]);
    expect(run.delayResolution?.mounts.map(m => m.flownDelay)).toEqual([8, 9]);
  });

it.each(['completed', 'no-ground', 'no-apogee', 'aborted', 'exception'])(
  'S4a-1 retains established single fixed advice for a %s flight', evidence => {
  const result = fakeResult();
  result.events.find(e => e.type === 'BURNOUT')!.motorMountId = 'a';
  if (evidence !== 'completed' && evidence !== 'no-apogee') result.events = result.events.filter(e => e.type !== 'GROUND_HIT');
  if (evidence === 'no-apogee') result.events = result.events.filter(e => e.type !== 'APOGEE');
  if (evidence === 'aborted' || evidence === 'exception') {
    result.events.push({ type: evidence === 'aborted' ? 'SIM_ABORT' : 'EXCEPTION', time: 8 });
  }
  const input = { result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Valid advice', execMs: 1, primaryMountId: 'a' };
  const modern = buildSimRun({ ...input, delayResolution: testResolution([['a', testMotor(false, 5)]], [5]) });
  expect(modern.optimumDelayS).toBe(result.summary.optimumDelay);
  expect(modern.delayResolution?.mounts[0]?.rawOptimum).toBe(modern.optimumDelayS);
  expect(modern.delayResolution?.mounts[0]?.recommendedDelay).toBe(modern.recommendedDelayS);
  expect(buildSimRun(input).optimumDelayS).toBe(modern.optimumDelayS);
  const csv = runsToCsv([modern]).split('\n').map(line => line.split(','));
  expect(csv[1]![csv[0]!.indexOf('Optimal delay (s)')]).toBe(String(modern.optimumDelayS));
  expect(csv[1]![csv[0]!.indexOf('Recommended delay (s)')]).toBe(String(modern.recommendedDelayS));
});

it.each(['missing', 'ambiguous'] as const)('ADV r2 keeps single-mount %s advice consistent', evidence => {
  const result = fakeResult();
  result.events = result.events.filter(e => e.type !== 'BURNOUT');
  result.events.push(...(evidence === 'ambiguous' ? [2, 3] : []).map(time => ({ type: 'BURNOUT', time, motorMountId: 'a' })));
  const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Single advice', execMs: 1,
    primaryMountId: 'a', delayResolution: testResolution([['a', testMotor(false, 5)]], [5]) });
  expect(run.optimumDelayS).toBeNull();
  expect(run.recommendedDelayS).toBeNull();
  expect(run.delayResolution?.mounts[0]?.rawOptimum).toBeNull();
  // Generated ISO timestamps (e.g. :24.925Z) can contain 4.9; the withheld delay must appear nowhere else.
  expect(runsToCsv([run]).replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '')).not.toContain('4.9');
});

it.each(['missing', 'ambiguous', 'nonfinite'] as const)('ADV S13b-g8 withholds %s fixed-mount optimum evidence', evidence => {
  const assigned: [string, MountMotor][] = [['a', testMotor(false, 8)], ['b', testMotor(false, 9)]];
  const result = fakeResult();
  result.summary.optimumDelay = evidence === 'nonfinite' ? NaN : 5;
  result.events = [...result.events.filter(e => e.type !== 'BURNOUT'),
    { type: 'BURNOUT', time: 5, motorMountId: 'b' },
    ...(evidence === 'ambiguous' ? [2, 3].map(time => ({ type: 'BURNOUT', time, motorMountId: 'a' })) : [])];
  const resolution = testResolution(assigned, [8, 9]);
  const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Uncertain burnout',
    execMs: 1, primaryMountId: 'a', delayResolution: resolution });
  expect(run.delayResolution?.mounts[0]).toMatchObject({ rawOptimum: null, recommendedDelay: null });
  expect(run.delayResolution?.mounts[1]).toMatchObject({
    rawOptimum: evidence === 'nonfinite' ? null : 5, recommendedDelay: evidence === 'nonfinite' ? null : 5,
  });
  expect(resolution.mounts.every(m => m.rawOptimum === null && m.recommendedDelay === null)).toBe(true);
});

it.each([
  { peer: false, sourceKnown: true }, { peer: true, sourceKnown: true }, { peer: true, sourceKnown: false },
])('r4 leaves detached fixed carrier advice unavailable, peer=$peer sourceKnown=$sourceKnown', ({ peer, sourceKnown }) => {
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'upper', children: [{ type: 'innertube', id: 'unlit', motorMount: true }] },
    { type: 'stage', id: 'lower', children: [
      { type: 'innertube', id: 'a', motorMount: true }, { type: 'innertube', id: 'b', motorMount: true },
    ] },
  ] };
  const assigned: [string, MountMotor][] = [['a', testMotor(false, 3)], ...(peer ? [['b', testMotor(false, 3)] as [string, MountMotor]] : [])];
  const result = fakeResult();
  result.summary.optimumDelay = 8;
  const split = { type: 'STAGE_SEPARATION', time: 2, ...(sourceKnown ? { sourceId: 'lower' } : {}) };
  result.events = [{ type: 'BURNOUT', time: 2, motorMountId: 'a' },
    ...(peer ? [{ type: 'BURNOUT', time: 2, motorMountId: 'b' }] : []), split, { type: 'APOGEE', time: 10 }];
  result.branches = [{ name: 'Sustainer', events: result.events, series: result.series }, {
    name: 'Booster', events: [...result.events.filter(e => e.type === 'BURNOUT'),
      split, { type: 'APOGEE', time: 5 }], series: result.series,
  }];
  const run = buildSimRun({ result, info, motor: { ...motor, ejectionDelay: 3 }, launch: DEFAULT_CONDITIONS,
    rocketName: 'Detached lead', execMs: 1, advisoryTree: tree, advisoryMotors: assigned,
    primaryMountId: 'a', delayResolution: testResolution(assigned, assigned.map(() => 3)) });
  expect(run.optimumDelayS).toBeNull();
  expect(run.recommendedDelayS).toBeNull();
  expect(run.comments).not.toMatch(/flown delay 3s vs optimal/i);
});

it.each(['middle', 'strap'] as const)('r5 excludes every stage carried off by %s separation', separating => {
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'upper', children: [{ type: 'innertube', id: 'sustainer', motorMount: true }] },
    { type: 'stage', id: 'middle', children: [] },
    { type: 'stage', id: 'bottom', children: [
      { type: 'innertube', id: 'a', motorMount: true }, { type: 'innertube', id: 'b', motorMount: true },
      { type: 'parallelstage', id: 'strap', children: [{ type: 'innertube', id: 'c', motorMount: true }] },
    ] },
  ] };
  const assigned: [string, MountMotor][] = ['sustainer', 'a', 'b', 'c'].map(id => [id, testMotor(false, 3)]);
  const result = fakeResult();
  result.summary.optimumDelay = 8;
  const split = { type: 'STAGE_SEPARATION', time: 2, sourceId: separating };
  result.events = [...assigned.map(([id]) => ({ type: 'BURNOUT', time: 2, motorMountId: id })),
    split, { type: 'APOGEE', time: 10 }, { type: 'GROUND_HIT', time: 104 }];
  result.branches = [{ name: 'Main', events: result.events, series: result.series }, {
    name: 'Detached', events: [...result.events,
      { type: 'APOGEE', time: 5 }], series: result.series,
  }];
  const report = (id: string) => buildSimRun({ result, info, motor: { ...motor, ejectionDelay: 3 },
    launch: DEFAULT_CONDITIONS, rocketName: 'Three stages', execMs: 1, advisoryTree: tree,
    advisoryMotors: assigned, primaryMountId: id, delayResolution: testResolution(assigned, assigned.map(() => 3)) });
  const detached = report(separating === 'middle' ? 'a' : 'c');
  expect(detached.optimumDelayS).toBeNull();
  expect(detached.recommendedDelayS).toBeNull();
  expect(detached.delayResolution?.mounts.find(m => m.mountId === 'c')).toMatchObject({ rawOptimum: null, recommendedDelay: null });
  expect(detached.delayResolution?.mounts.find(m => m.mountId === 'sustainer')).toMatchObject({ rawOptimum: 8, recommendedDelay: 8 });
  expect(detached.comments).not.toMatch(/flown delay 3s vs optimal/i);
  // Middle separation removes bottom's attached parallel stage too; a parallel
  // separation alone leaves its host serial stage and the sustainer attached.
  expect(report('c').optimumDelayS).toBeNull();
  expect(report('sustainer').optimumDelayS).toBe(8);
  expect(report('a').optimumDelayS).toBe(separating === 'middle' ? null : 8);
});

it('J1 filters inch-mark shroud warnings but retains a real fin with an inch mark', () => {
  const name = '1/2" Camera Shroud';
  const run = buildSimRun({ result: { ...fakeResult(), warnings: [
    { key: 'THICK_FIN', message: `[Warning.THICK_FIN]:  "${name}"` },
    { key: 'THICK_FIN', message: '[Warning.THICK_FIN]:  "2" Fins"' },
  ] }, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Test', execMs: 1,
  advisoryTree: { components: [{ type: 'stage', children: [
    { type: 'fairing', name }, { type: 'freeformfinset', name: '2" Fins' },
  ] }] } });
  expect(run.simWarnings?.filter(w => w.key === 'THICK_FIN').map(w => w.message))
    .toEqual(['[Warning.THICK_FIN]:  "2" Fins"']);
});

it('S7b-2 discloses burning shares and the remaining tail-off limit in exported comments', () => {
  const run = buildSimRun({ result: fakeResult(), info, motor, launch: DEFAULT_CONDITIONS,
    rocketName: 'Mixed', execMs: 1, nozzleStages: ['Stage'], aeroModel: 'classic', rogersKbf: true,
    advisoryTree: { components: [{ type: 'stage', id: 's', nozzleExitDiameter: 0.02, children: [
      { type: 'innertube', id: 'a', motorMount: true }, { type: 'innertube', id: 'b', motorMount: true },
    ] }] }, advisoryMotors: [['a', testMotor()], ['b', testMotor()]] });
  expect(run.comments).toContain('only the share of motors producing thrust');
  expect(run.comments).toContain('if an exit is unknown, the typed stage area is shared by casing area when casing sizes are known');
  expect(runsToCsv([run])).toContain('if an exit is unknown');
});

it.each([
  [{ faded: 4 }, [true, false, false]], [{ reliefFaded: 4 }, [true, false, false]],
  [{ missingThroatStages: 9 }, [false, true, false]], [{ faded: 4, missingThroatStages: 4 }, [true, true, false]],
  [{ epsAtMostOne: 9 }, [false, false, true]], [{}, [false, false, false]],
] as const)('row 203 says what the nozzle correction did at the end of the burn (%o)', (counted, said) => {
  const flight = fakeResult();
  const counts = { stageEvaluations: 9, faded: 0, clampHits: 0, closingRamp: 0, missingThroatStages: 0, epsAtMostOne: 0,
    flightSeparatedOnly: 0, reliefFaded: 0, ...counted };
  const { comments = '' } = buildSimRun({ result: { ...flight, summary: { ...flight.summary, pressureThrustTailoff: counts } }, info, motor,
    launch: DEFAULT_CONDITIONS, rocketName: 'Fade', execMs: 1, nozzleStages: ['Stage'], aeroModel: 'classic', rogersKbf: true });
  expect(['the correction fades out with it', 'A motor without a published nozzle throat',
    'A motor whose nozzle exit is no wider than its throat'].map(text => comments.includes(text))).toEqual(said);
});

it('J6 formats an uncoercible stored timestamp without constructing a Date', () => {
  const when = { toString: 0 } as unknown as number;
  expect(formatRunWhen(when)).toBe('an unknown time');
  expect(formatRunWhenProse(when)).toBe('at an unknown time');
});

const info: StaticInfo = {
  length: 0.37, lengthAerodynamic: 0.37, mass: 0.051, massEmpty: 0.027, cgEmpty: 0.19, cg: 0.26,
  rotationalInertia: 1.2e-4, longitudinalInertia: 3.4e-3,
  rotationalInertiaEmpty: 1.0e-4, longitudinalInertiaEmpty: 3.0e-3,
  cp: 0.29, cna: 8, stabilityCalibers: 1.3, refDiameter: 0.024,
  warnings: 0, warningTexts: [],
};

describe('short-rocket stability screen', () => {
  it.each([[4.85, 0.485], [6.7, 0.67], [10, 1], [15, 1]])('uses the capped length fraction at L/D %s', (ratio, floor) => {
    const diameterM = 0.05;
    expect(stabilityFloorCal(ratio * diameterM, diameterM, true, true)).toBeCloseTo(floor, 12);
  });

  it.each([[false, true], [true, false]])('requires a fin set (%s) and normal force (%s)', (fins, lift) => {
    expect(stabilityFloorCal(0.25, 0.05, fins, lift)).toBe(1);
  });

  it.each([0, -1, NaN, Infinity])('keeps the one-caliber floor for invalid geometry (%s)', invalid => {
    expect(stabilityFloorCal(invalid, 0.05, true, true)).toBe(1);
    expect(stabilityFloorCal(0.25, invalid, true, true)).toBe(1);
  });

  it('uses the overall length when the aerodynamic span is missing or zero', () => {
    expect(stabilityLength({ lengthAerodynamic: 0.25, length: 0.35 })).toBe(0.25);
    expect(stabilityLength({ lengthAerodynamic: 0, length: 0.35 })).toBe(0.35);
    expect(stabilityLength({ length: 0.35 })).toBe(0.35);
    expect(stabilityFloorCal(null, 0.05, true, true)).toBe(1);
  });

  it('preserves the modeled zero aerodynamic span for describe and the floor', () => {
    expect(aerodynamicLength({ lengthAerodynamic: 0, length: 0.35 })).toBe(0);
    expect(aerodynamicLength({ length: 0.35 })).toBe(0.35);
  });

  it('screens four states with inclusive floor, 1-cal and 3-cal boundaries', () => {
    expect([0.66, 0.67, 0.99, 1, 3, 3.01].map(cal => stabilityState(cal, 0.67)))
      .toEqual(['under', 'short-ok', 'short-ok', 'ok', 'ok', 'over']);
    expect(stabilityState(0.85)).toBe('under');
    for (const invalidFloor of [NaN, -1, 0, 1.1]) expect(stabilityState(0.85, invalidFloor)).toBe('under');
    expect(stabilityState(1.05, 1.1)).toBe('ok');
    for (const unavailable of [null, undefined, NaN, Infinity]) expect(stabilityState(unavailable, 0.67)).toBeNull();
  });
});
it('formats a full stored history without rebuilding locale formatters per row', () => {
  const Format = Intl.DateTimeFormat;
  const constructors = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (locales, options) {
    return new Format(locales, options);
  });
  const date = vi.spyOn(Date.prototype, 'toLocaleDateString');
  const time = vi.spyOn(Date.prototype, 'toLocaleTimeString');
  try {
    for (let i = 0; i < 500; i++) expect(formatRunWhen(1700000000000 + i * 1000, 1800000000000)).toMatch(/\d/);
    expect(date.mock.calls.length).toBeLessThan(3);
    expect(time.mock.calls.length).toBeLessThan(3);
    expect(constructors.mock.calls.length).toBeLessThan(4);
  } finally { date.mockRestore(); time.mockRestore(); constructors.mockRestore(); }
});
it('formats history using the current device timezone after a change', () => {
  const when = Date.UTC(2026, 9, 26, 16);
  const offset = vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(0);
  try {
    const expected = (hours: number) => new Intl.DateTimeFormat(undefined, {
      hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: 'UTC',
    }).format(new Date(when - hours * 3600000));
    expect(formatRunWhen(when, when)).toBe(expected(0));
    offset.mockReturnValue(600);
    expect(formatRunWhen(when, when)).toBe(expected(10));
  } finally { offset.mockRestore(); }
});
it('does not exempt changed transonic aero physics when retaining recovery evidence', () => {
  const revisions = physicsRevisionsMissed({ physicsRevision: 'pods-only-base-drag-v5', aeroModel: 'supersonic', rogersKbf: true },
    { aeroMode: 'supersonic', effectiveKbf: true, autoSupersonic: false, physicsRevisions: ['transonic-ogive-aero-v6a'] },
    { includeModelRevisions: false });
  // C17's body-base law and C12's damping are aero, not atmosphere: retained recovery evidence
  // does not exempt them either.
  expect(revisions.map(r => r.id))
    .toEqual(['transonic-ogive-aero-v6a', 'body-base-law-a-v14', 'pitch-damping-arm-linear-v15']);
});
it.each([8640000000000000, -8640000000000000])('formats Date boundary %s without timezone overflow', when => {
  const offset = vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(when > 0 ? -540 : 600);
  try {
    expect(formatRunWhen(when)).toMatch(/\d/);
  } finally { offset.mockRestore(); }
});
it.each(['classic', 'supersonic'] as const)('treats affected v6 %s aero as ambiguous evidence', aeroModel => {
  const revisions = physicsRevisionsMissed({ physicsRevision: 'recovery-radial-mass-v6', aeroModel: 'classic', rogersKbf: true },
    { aeroMode: aeroModel, effectiveKbf: true, autoSupersonic: false, physicsRevisions: ['transonic-ogive-aero-v6a'] },
    { includeModelRevisions: false });
  // The Kbf run also predates C17's body-base law and C12's damping, which are known, not ambiguous.
  expect(revisions.map(r => r.id))
    .toEqual(['transonic-ogive-aero-v6a', 'body-base-law-a-v14', 'pitch-damping-arm-linear-v15']);
  expect(describeRunChanges(physicsChangeLabels(revisions)))
    .toBe('the body-base drag physics and the pitch and yaw damping physics changed since; '
      + 'this run may predate the transonic and ogive aerodynamics physics');
  expect(physicsRevisionsMissed({ physicsRevision: PHYSICS_REVISION, aeroModel, rogersKbf: true },
    { aeroMode: aeroModel, effectiveKbf: true, autoSupersonic: false, physicsRevisions: ['transonic-ogive-aero-v6a'] })).toEqual([]);
});
it.each([
  ['0.178', true, false], ['0.179', true, false], ['0.180', false, false], ['unknown', true, true],
] as const)('uses the stored run app version %s to date v6 aero', (appVersion, missed, ambiguous) => {
  const revisions = physicsRevisionsMissed({ physicsRevision: 'recovery-radial-mass-v6', aeroModel: 'classic', rogersKbf: true,
    exportContext: { appVersion, launch: DEFAULT_CONDITIONS, weather: null } },
  { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false, physicsRevisions: ['transonic-ogive-aero-v6a'] },
  { includeModelRevisions: false });
  // The Kbf run predates C17's body-base law and C12's damping whatever its app version.
  expect(revisions.map(r => r.id))
    .toEqual([...(missed ? ['transonic-ogive-aero-v6a'] : []), 'body-base-law-a-v14', 'pitch-damping-arm-linear-v15']);
  expect(revisions.some(r => r.ambiguous)).toBe(ambiguous);
});
it('J1 records frozen mounts for Launch as well as batch without promoting the batch flag', () => {
  const batchMounts: NonNullable<SimRun['batchMounts']> = [
    { mountId: 'candidate', mountName: 'Candidate', role: 'candidate', motor: 'E22', count: 1 },
  ];
  const input = { result: fakeResult(), info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Test', execMs: 1, batchMounts };
  expect(buildSimRun({ ...input, batch: true }).batchMounts).toEqual(batchMounts);
  expect(buildSimRun(input).batchMounts).toEqual(batchMounts);
  expect(buildSimRun(input).batch).not.toBe(true);
});
it('removes only camera-shroud thickness warnings from saved flight notes', () => {
  const run = buildSimRun({ result: { ...fakeResult(), warnings: [
    { key: 'THICK_FIN', message: '[Warning.THICK_FIN]:  "Camera"' },
    { key: 'THICK_FIN', message: '[Warning.THICK_FIN]:  "Fins"' },
  ] }, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Test', execMs: 1,
  advisoryTree: { components: [{ type: 'stage', children: [
    { type: 'fairing', name: 'Camera' }, { type: 'trapezoidfinset', name: 'Fins' },
  ] }] } });
  expect(run.simWarnings?.filter(w => w.key === 'THICK_FIN').map(w => w.message)).toEqual(['[Warning.THICK_FIN]:  "Fins"']);
});

/** Minimal but self-consistent flight: rod exit at 0.15 s, burnout 2 s, apogee 6.8 s. */
function fakeResult(): FlightResult {
  const time = [0, 0.15, 1, 2, 6.8, 7.0, 104];
  return {
    summary: {
      maxAltitude: 331.7, maxVelocity: 116.2, maxAcceleration: 227.5,
      maxMachNumber: 0.35, timeToApogee: 6.8, flightTime: 104,
      groundHitVelocity: 3.4, launchRodVelocity: 18.4,
      deploymentVelocity: 4.2, optimumDelay: 4.9,
    },
    events: [
      { type: 'LAUNCH', time: 0 },
      { type: 'LAUNCHROD', time: 0.15 },
      { type: 'BURNOUT', time: 2 },
      { type: 'APOGEE', time: 6.8 },
      { type: 'EJECTION_CHARGE', time: 7.0 },
      { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 7.0 },
      { type: 'GROUND_HIT', time: 104 },
    ],
    series: {
      time,
      altitude: [0, 2, 60, 200, 331.7, 331.0, 0],
      velocity: [0, 18.4, 100, 116.2, 1, 4.2, 3.4],
      acceleration: [0, 120, 30, -9.8, -9.8, -9.8, 0],
      mass: [0.051, 0.050, 0.045, 0.040, 0.040, 0.040, 0.040],
      thrust: [0, 11, 5, 0, 0, 0, 0],
      drag: [0, 0.1, 1, 1.4, 0, 0, 0],
      mach: [0, 0.05, 0.3, 0.35, 0, 0, 0],
      stability: [1.3, 1.3, 1.5, 1.6, 1.6, 1.6, 1.6],
      cpLocation: [0.29, 0.29, 0.29, 0.29, 0.29, 0.29, 0.29],
      cgLocation: [0.26, 0.26, 0.25, 0.25, 0.25, 0.25, 0.25],
      aoa: [0, 0, 0, 0, 0, 0, 0],
    },
  };
}

describe('short-rocket launch report and CSV', () => {
  it.each([
    [0.66, 'under', 'warning', 'under-stable (below the 0.67 cal floor)', false, 'NO'],
    [0.67, 'short-ok', 'caution', 'meets the 0.67 cal floor', true, 'caution'],
    [0.85, 'short-ok', 'caution', 'Check its speed off the launch guide and the wind.', true, 'caution'],
    [1.01, 'ok', null, '', true, 'yes'],
    [3.01, 'over', 'caution', 'over-stable (weathercocks readily)', false, 'NO'],
  ] as const)('reports a %s cal guide-exit sample with the appropriate tier', (cal, state, level, wording, ok, csv) => {
    const result = fakeResult();
    result.series.stability = result.series.time.map(() => cal);
    const run = buildSimRun({ result, info: { ...info, stabilityFloorCal: 0.67 }, motor,
      launch: DEFAULT_CONDITIONS, rocketName: 'Fixture', execMs: 1 });
    expect(run.stabilityFloorCal).toBe(0.67);
    expect(run.staticMarginState).toBe(state);
    expect(run.staticMarginOk).toBe(ok);
    const note = commentsOf(run).find(comment => comment.text.startsWith('Static margin '));
    if (level) expect(note).toMatchObject({ level, text: expect.stringContaining(wording) });
    else expect(note).toBeUndefined();
    const table = runsToTable([run]);
    expect(table.rows[0]![table.headers.indexOf('Static margin OK')]).toBe(csv);
  });

  it.each([[0.6, 'warning'], [0.85, 'warning'], [1.1, 'info'], [3.1, 'caution']] as const)(
    'discloses a possible base-drag model at %s cal', (cal, level) => {
      const result = fakeResult();
      result.series.stability = result.series.time.map(() => cal);
      const part = 'Possible base-drag model: "Base cone" has an approximately zero mass override.';
      const run = buildSimRun({ result, info: { ...info, stabilityFloorCal: 1, hasPossibleBaseDragModel: true,
        warningTexts: [`${part} ${BASE_DRAG_MARGIN_NOTE}`] }, motor,
        launch: DEFAULT_CONDITIONS, rocketName: 'Fixture', execMs: 1 });
      const notes = commentsOf(run);
      expect(notes.filter(note => note.text.includes('can move the center of pressure (CP) aft'))).toEqual([
        { level, text: expect.stringContaining('can overstate the stability margin') },
      ]);
      expect(notes).toContainEqual({ level: 'info', text: expect.stringContaining(part) });
      if (level === 'info') expect(notes.some(note => note.text.startsWith('Static margin '))).toBe(false);
    });

  it.each([0, -0.5, NaN, Infinity, 1.2, '0.67'])('normalizes invalid run floors before persisting and wording: %s', floor => {
    const result = fakeResult();
    result.series.stability.fill(0.85);
    const run = buildSimRun({ result, info: { ...info, stabilityFloorCal: floor as number }, motor,
      launch: DEFAULT_CONDITIONS, rocketName: 'Fixture', execMs: 1 });
    expect(run.stabilityFloorCal).toBe(1);
    expect(run.staticMarginState).toBe('under');
    expect(commentsOf(run)).toContainEqual({ level: 'warning', text: 'Static margin 0.85 cal — under-stable.' });
  });

  it.each([[0.15, 1, 'under'], [0.151, 0.67, 'short-ok']] as const)(
    'compares separation at %s s with the margin sample, not the earlier guide event', (time, floor, state) => {
      const result = fakeResult();
      result.events.find(event => event.type === 'LAUNCHROD')!.time = 0.1;
      result.series.cpLocation[0] = NaN;
      result.series.stability.fill(0.85);
      result.events.splice(2, 0, { type: 'STAGE_SEPARATION', time, sourceId: 'strap-on' });
      const run = buildSimRun({ result, info: { ...info, stabilityFloorCal: 0.67 }, motor,
        launch: DEFAULT_CONDITIONS, rocketName: 'Fixture', execMs: 1 });
      expect(run.stabilityFloorCal).toBe(floor);
      expect(run.staticMarginState).toBe(state);
      const { headers, rows } = runsToTable([run]);
      expect(run.launchCG).toBe(result.series.cgLocation[1]);
      expect(rows[0]![headers.indexOf('Guide-exit value sources')]).toBe(time === 0.15
        ? 'CG: first CP sample after stage separation; CP: first CP sample after stage separation; Static margin: first CP sample after stage separation'
        : 'CG: flight sample; CP: flight sample; Static margin: flight sample');
    });

  it.each([
    [0.669, 0.67, 'Static margin 0.669 cal — under-stable (below the 0.670 cal floor).'],
    [0.999, 0.997, 'Static margin 0.999 cal — under 1 caliber and meets the 0.997 cal floor'],
    [0.6699, 0.67, 'Static margin just under its length floor — under-stable.'],
    [0.67001, 0.67002, 'Static margin just under its length floor — under-stable.'],
    [0.9999, 0.9998, 'Static margin just under 1 caliber and meets the floor'],
    [3.001, 0.67, 'Static margin 3.001 cal — over-stable'],
    [3.0001, 0.67, 'Static margin just above 3 calibers — over-stable'],
  ] as const)('keeps the displayed margin %s consistent with its threshold', (cal, floor, text) => {
    const result = fakeResult();
    result.series.stability.fill(cal);
    const run = buildSimRun({ result, info: { ...info, stabilityFloorCal: floor }, motor,
      launch: DEFAULT_CONDITIONS, rocketName: 'Fixture', execMs: 1 });
    expect(commentsOf(run)).toContainEqual({ level: cal < floor ? 'warning' : 'caution',
      text: expect.stringContaining(text) });
  });
});

const motor = {
  designation: 'C6', diameter: 0.018, length: 0.07,
  times: [0, 2], thrusts: [10, 0], masses: [0.024, 0.013],
  cgX: 0.035, ejectionDelay: 5,
};

it.each([0.55, 0.7])('samples all reserve inputs at the effective crossing (%s m)', guideLength => {
  const result = fakeResult();
  const deg = Math.PI / 180;
  result.effectiveLaunchRodLength = guideLength;
  result.series.altitude[0] = 0.5;
  result.series.altitude[1] = 0.7;
  result.series.cpLocation[0] = NaN;
  result.series.cgLocation[0] = 0.1;
  result.series.cgLocation[1] = 0.17;
  result.series.aoa[0] = 36.2 * deg;
  result.series.aoa[1] = 24.6 * deg;
  const aeroDiagnostics = vi.fn((_mach: number, aoa = 0) => ({
    cp: [0.5, 0, 0, 3], cpByTheta: [], worstCP: [0.22 - 0.003 * (aoa / deg), 0, 0, 3], stallMargin: 0,
  } satisfies import('@online-openrocket/engine').AeroDiagnostics));
  const run = buildSimRun({ result, info, motor, windReserveRocket: { aeroDiagnostics },
    launch: { ...DEFAULT_CONDITIONS, timeStepS: 0.20 }, rocketName: 'Test', execMs: 1 });
  const fraction = (guideLength - 0.5) / 0.2;
  const expectedAngle = 36.2 + fraction * (24.6 - 36.2);
  const expectedCg = 0.1 + fraction * (0.17 - 0.1);
  const reserve = run.windAngleReserve!;
  expect(reserve.exitAngleRad / deg).toBeCloseTo(expectedAngle, 8);
  expect(reserve.exitMach).toBeCloseTo(0.05 * fraction, 8);
  expect(aeroDiagnostics.mock.calls.every(([mach]) => Math.abs(mach - 0.05 * fraction) < 1e-8)).toBe(true);
  if (expectedAngle > 28) {
    expect(reserve.marginCal).toBeNull();
    expect(reserve.zeroStatus).toBe('beyond');
  } else {
    expect(reserve.marginCal).toBeCloseTo((0.22 - 0.003 * expectedAngle - expectedCg) / info.refDiameter, 8);
  }
  expect(run.launchStaticMarginCal).toBe(1.3);
});

it('leaves deferred diagnostics uncalled when the reserve scan is aborted', async () => {
  const result = fakeResult();
  const aeroDiagnostics = vi.fn(() => ({
    cp: [0.5, 0, 0, 3], cpByTheta: [], worstCP: [0.4, 0, 0, 3], stallMargin: 0,
  } satisfies import('@online-openrocket/engine').AeroDiagnostics));
  let deferred: import('./windAngleReserve.js').WindReserveScan | undefined;
  const run = buildSimRun({ result, info, motor, windReserveRocket: { aeroDiagnostics },
    deferWindReserve: scan => { deferred = scan; },
    launch: DEFAULT_CONDITIONS, rocketName: 'Deferred reserve', execMs: 1 });
  expect(run.windAngleReserve).toBeUndefined();
  expect(deferred).toBeTypeOf('function');
  expect(await deferred!({ signal: AbortSignal.abort(), isCurrent: () => true, yieldToUi: vi.fn() })).toBeUndefined();
  expect(aeroDiagnostics).not.toHaveBeenCalled();
});

it('uses the crossing speed and loaded CG for a bracketed zero margin', () => {
  const result = fakeResult();
  const deg = Math.PI / 180;
  result.effectiveLaunchRodLength = 1;
  result.series.cpLocation[0] = NaN;
  result.series.cgLocation[0] = 0.1;
  result.series.cgLocation[1] = 0.2;
  result.series.aoa[0] = 10 * deg;
  result.series.aoa[1] = 20 * deg;
  const aeroDiagnostics = vi.fn((_mach: number, aoa = 0) => ({
    cp: [0.5, 0, 0, 3], cpByTheta: [], worstCP: [0.25 - 0.005 * (aoa / deg), 0, 0, 3], stallMargin: 0,
  } satisfies import('@online-openrocket/engine').AeroDiagnostics));
  const run = buildSimRun({ result, info, motor, windReserveRocket: { aeroDiagnostics },
    launch: { ...DEFAULT_CONDITIONS, timeStepS: 0.20 }, rocketName: 'Test', execMs: 1 });
  const reserve = run.windAngleReserve!;
  expect(reserve.marginCal).toBeCloseTo((0.175 - 0.15) / info.refDiameter, 8);
  expect(reserve.zeroAngleRad! / deg).toBeCloseTo(20, 1);
  expect(Math.abs(reserve.zeroCrosswindMs! - 9.2 * Math.tan(20 * deg))).toBeLessThan(0.01);
});

it.each(['ground', 'abort', 'guide', 'separation', 'no-lift'])('qualifies missing exit evidence (%s)', reason => {
  const result = fakeResult();
  result.series.cpLocation[0] = NaN;
  if (reason === 'ground') result.events = result.events.filter(e => e.type !== 'GROUND_HIT');
  if (reason === 'abort') result.events.push({ type: 'SIM_ABORT', time: 103 });
  if (reason === 'guide') result.events = result.events.filter(e => e.type !== 'LAUNCHROD');
  if (reason === 'separation') result.events.push({ type: 'STAGE_SEPARATION', time: 0.12 });
  if (reason === 'no-lift') result.series.cpLocation.fill(NaN);
  const aeroDiagnostics = vi.fn(() => ({
    cp: [0.5, 0, 0, 3], cpByTheta: [], worstCP: [0.4, 0, 0, 3], stallMargin: 0,
  } satisfies import('@online-openrocket/engine').AeroDiagnostics));
  const run = buildSimRun({ result, motor, windReserveRocket: { aeroDiagnostics },
    info: reason === 'no-lift' ? { ...info, cna: 0, cnaWorst: 0 } : { ...info, stabilityFloorCal: 0.67 },
    launch: DEFAULT_CONDITIONS, rocketName: 'Test', execMs: 1 });
  expect(aeroDiagnostics).not.toHaveBeenCalled();
  expect(run.windAngleReserve?.zeroStatus).toBe(reason === 'no-lift' ? 'does-not-apply' : undefined);
  if (reason === 'separation') {
    expect(run.stabilityFloorCal).toBe(1);
    expect(run.launchStaticMarginCal).toBe(1.3);
    expect(run.staticMarginState).toBe('ok');
    expect(runsToTable([run]).rows[0]?.slice(-4)).toEqual(['', '', '', '']);
  }
});

it('keeps static warning tiers in the flight report and exported comments', () => {
  const run = buildSimRun({ result: fakeResult(), info: { ...info, warningTexts: [
    '[Warning.RAIL_CHECK_INCOMPLETE] Check every button and fin before flying.',
  ] }, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Test', execMs: 1 });
  expect(commentsOf(run).find(c => /button and fin/.test(c.text))?.level).toBe('caution');
  expect(runsToCsv([run])).toContain('Check every button and fin before flying.');
});

it('uses the reported flight time for an incomplete flight instead of the later end event', () => {
  const result = fakeResult();
  result.events = result.events.filter(e => e.type !== 'GROUND_HIT');
  result.events.push({ type: 'SIMULATION_END', time: 104.5 });
  const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Test', execMs: 1 });
  const text = run.simWarnings!.find(w => w.key === 'INCOMPLETE_FLIGHT')!.message;
  expect(text).toContain('T+104.00 s');
  expect(text).not.toContain('104.50');
});

it('withholds recovery weight when time runs out after booster separation during sustainer burn', () => {
  const result = fakeResult();
  result.events = [
    { type: 'IGNITION', time: 0, motorMountId: 'booster' },
    { type: 'BURNOUT', time: 0.2, motorMountId: 'booster' },
    { type: 'STAGE_SEPARATION', time: 0.3, sourceId: 'booster-stage' },
    { type: 'IGNITION', time: 0.3, motorMountId: 'sustainer' },
    { type: 'SIMULATION_END', time: 1 },
  ];
  const run = buildSimRun({ result, info, motor, launch: { ...DEFAULT_CONDITIONS, maxFlightTimeS: 1 },
    rocketName: 'Staged', execMs: 1 });
  expect(run.burnoutMass).toBeNull();
  expect(run.burnoutMassSettled).toBe(false);
  expect(run.simWarnings?.find(w => w.key === 'INCOMPLETE_FLIGHT')?.message).toContain('recovery weight');
});

it('withholds sustainer recovery weight when an abort precedes the ground event', () => {
  const result = fakeResult();
  result.events.push({ type: 'SIM_ABORT', time: 103 });
  const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Aborted', execMs: 1 });
  expect(run.burnoutMass).toBeNull();
  expect(run.burnoutMassSettled).toBe(false);
});

it('records detached launch metadata for later flight-data collection without changing results', () => {
  const launch = { ...DEFAULT_CONDITIONS, longitudeDeg: -149.765432 };
  const result = fakeResult();
  const before = structuredClone(result);
  const run = buildSimRun({ result, info, motor, launch, rocketName: 'Test', execMs: 1 });
  expect(run.exportContext).toMatchObject({ launch, weather: null });
  launch.longitudeDeg = 0;
  expect(run.exportContext?.launch.longitudeDeg).toBe(-149.765432);
  expect(result).toEqual(before);
});

it('records the last-burnout summary separately from the two-motor primary Auto delay', async () => {
  // Synthetic ballistic peak 10 s; mount burnouts 2/5 s => primary 8 s, last 5 s.
  const assigned: [string, ReturnType<typeof testMotor>][] = [['a', testMotor()], ['b', testMotor()]];
  const solved = await solveAutoDelays({ mounts: delayMountsOf(assigned), budget: { probes: 0 },
    probe: () => probeFlight(['a', 'b'], 10) });
  expect(solved.mounts.map(m => [m.burnoutTime, m.rawOptimum])).toEqual([[2, 8], [5, 5]]);
  const result = fakeResult();
  result.summary.optimumDelay = 5;
  result.events = [...result.events.filter(e => e.type !== 'BURNOUT'),
    { type: 'BURNOUT', time: 2, motorMountId: 'a' }, { type: 'BURNOUT', time: 5, motorMountId: 'b' }];
  const before = structuredClone(result);
  const run = buildSimRun({ result, info, motor: { ...motor, ejectionDelay: 8 }, launch: DEFAULT_CONDITIONS,
    rocketName: 'Two motors', execMs: 1, primaryMountId: 'a', delayResolution: solved });
  expect(run.lastBurnoutOptimalDelayS).toBe(5);
  expect(run.optimumDelayS).toBe(8);
  expect(run.recommendedDelayS).toBe(8);
  expect(result).toEqual(before);
  result.summary.optimumDelay = 99;
  expect(run.lastBurnoutOptimalDelayS).toBe(5);
});

it.each([[0, 0], [-1, -1], [null, null], [undefined, null], [NaN, null], [Infinity, null]])(
  'records only finite last-burnout optimal delay %s', (optimumDelay, expected) => {
  const result = fakeResult();
  result.summary.optimumDelay = optimumDelay as number | null;
  const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Delay', execMs: 1 });
  expect(run.lastBurnoutOptimalDelayS).toBe(expected);
});

it.each([0, 1.25])('records flown gust sigma %s without changing calculated flight values', windStdDev => {
  const launch = { ...DEFAULT_CONDITIONS, windStdDev };
  const make = () => buildSimRun({ result: fakeResult(), info, motor, launch, rocketName: 'sigma', execMs: 1 });
  const run = make();
  expect(run.windSigma).toBe(windStdDev);
  expect(run.maxAltitude).toBe(fakeResult().summary.maxAltitude);
  launch.windStdDev = 99;
  expect(run.windSigma).toBe(windStdDev);
});

it('records the profile sigma at the pad, not the unused single-level scalar', () => {
  const launch = { ...DEFAULT_CONDITIONS, windStdDev: 99, windLevels: [
    { altitude: -100, speed: 2, direction: 0, standardDeviation: 0.5 },
    { altitude: 100, speed: 4, direction: 0, standardDeviation: 1.5 },
  ] };
  const run = buildSimRun({ result: fakeResult(), info, motor, launch, rocketName: 'profile', execMs: 1 });
  expect(run.windSigma).toBe(1);
  launch.windLevels[0]!.standardDeviation = 30;
  expect(run.windLevels?.[0]?.standardDeviation).toBe(0.5);
  expect(run.windSigma).toBe(1);
});

describe('W2-WARN personal limits and frozen flight evidence', () => {
  const build = (extra: Partial<Parameters<typeof buildSimRun>[0]> = {}) => buildSimRun({
    result: fakeResult(), info, motor, launch: DEFAULT_CONDITIONS,
    rocketName: 'Advice test', execMs: 1, flightConfig: 'Low flight', ...extra,
  });
  it('N004 cautions above 20 mph independently of rail-speed advice', () => {
    expect(commentsOf(build({ launch: { ...DEFAULT_CONDITIONS, windAverage: 8.9408 } }))
      .some(c => c.text.includes('Surface wind average'))).toBe(false);
    expect(commentsOf(build({ launch: { ...DEFAULT_CONDITIONS, windAverage: 9 } }))
      .find(c => c.text.includes('Surface wind average'))?.level).toBe('caution');
  });
  it('N007 compares airspeed and Mach strictly against YOUR limits; keeps the inputs and raw flight unchanged', () => {
    const result = fakeResult();
    result.series.Vs = result.series.time.map(() => 300);
    const before = structuredClone(result);
    const limits = { maxAirspeedMs: 104, maxMach: 0.34 };
    const run = build({ result, advisoryLimits: limits });
    const advice = commentsOf(run).filter(c => c.text.includes('your maximum'));
    expect(advice).toHaveLength(2);
    expect(advice.every(c => c.level === 'caution')).toBe(true);
    expect(advice[0]!.text).toContain('105 m/s (344.5 ft/s)'); // 0.35 × 300, not 116.2 over the ground.
    expect(advice[0]!.text).toContain('Low flight');
    expect(run.maxAirspeedMs).toBeCloseTo(105, 10); // synthetic telemetry, arithmetic precision.
    limits.maxAirspeedMs = 999;
    expect(run.advisoryLimits?.maxAirspeedMs).toBe(104);
    expect(result).toEqual(before);
    expect(commentsOf(build({ result, advisoryLimits: { maxAirspeedMs: 105, maxMach: 0.35 } }))
      .some(c => c.text.includes('your maximum'))).toBe(false);
    expect(build()).not.toHaveProperty('advisoryLimits');
  });
  it('N007 cannot substitute ground speed for absent air telemetry', () => {
    const run = build({ advisoryLimits: { maxAirspeedMs: 1 } });
    expect(commentsOf(run).find(c => c.text.includes('airspeed limit'))?.text).toContain('cannot check');
    expect(run.maxAirspeedMs).toBeNull();
  });
  it('N007/N010 freeze rounded user units first and SI in brackets for imperial entries', () => {
    const result = fakeResult();
    result.series.Vs = result.series.time.map(() => 300);
    result.summary.maxAltitude = 300;
    const advisoryLimits = { maxAirspeedMs: uiToSi('velocity', 'ft/s', 100),
      armingAltitudeM: uiToSi('distance', 'ft', 1000), armingCautionBandM: uiToSi('distance', 'ft', 3) };
    const run = build({ result, advisoryLimits, units: { ...IMPERIAL_UNITS, distance: 'km' } });
    const notes = commentsOf(run);
    expect(notes.find(c => c.text.includes('your maximum'))?.text).toContain('100 ft/s (30.5 m/s)');
    const arming = notes.find(c => c.text.includes('Apogee') && c.text.includes('arming'))!.text;
    expect(arming).toContain('arming 1,000 ft [304.8 m] AGL, band 3 ft [0.914 m]');
    expect(arming).not.toContain('0.9144000000000001');
    expect(commentsOf(build({ advisoryLimits, units: { ...IMPERIAL_UNITS, distance: 'km' } }))
      .find(c => c.text.includes('cannot check your airspeed'))?.text).toContain('100 ft/s (30.48 m/s)');
    expect(runsToCsv([run])).toContain('100 ft/s (30.5 m/s)');
  });
  it.each([
    { units: INITIAL_UNITS, speed: 100.01, speedLimit: 100, altitude: 99.99, arming: 100,
      air: '100.01 m/s (328.1 ft/s) exceeded your maximum of 100 m/s (328.1 ft/s)',
      height: '99.99 m (328.1 ft) AGL is below your arming altitude (arming 100 m [328.1 ft] AGL' },
    { units: IMPERIAL_UNITS, speed: 30.481, speedLimit: 30.48, altitude: 304.799, arming: 304.8,
      air: '100.003 ft/s (30.5 m/s) exceeded your maximum of 100 ft/s (30.5 m/s)',
      height: '999.997 ft (304.8 m) AGL is below your arming altitude (arming 1,000 ft [304.8 m] AGL' },
    { units: IMPERIAL_UNITS, speed: 30.4801, speedLimit: 30.48, altitude: 304.7999, arming: 304.8,
      air: 'is just above your maximum of 100 ft/s (30.5 m/s)',
      height: 'Apogee is just below your arming altitude (arming 1,000 ft [304.8 m] AGL' },
  ])('N007/N010 keep near-limit report and CSV copy consistent in $units.velocity / $units.altitude',
    ({ units, speed, speedLimit, altitude, arming, air, height }) => {
      const result = fakeResult();
      result.series.mach = result.series.time.map(() => speed / 300);
      result.series.Vs = result.series.time.map(() => 300);
      result.summary.maxAltitude = altitude;
      const run = build({ result, units, advisoryLimits: { maxAirspeedMs: speedLimit, armingAltitudeM: arming } });
      const notes = commentsOf(run);
      expect(notes.find(c => c.text.includes('your maximum'))).toMatchObject({ level: 'caution', text: expect.stringContaining(air) });
      expect(notes.find(c => c.text.includes('Apogee') && c.text.includes('arming')))
        .toMatchObject({ level: 'caution', text: expect.stringContaining(height) });
      expect(runsToCsv([run])).toContain(air);
      expect(runsToCsv([run])).toContain(height);
    });
  it('N007/N010 use explicit near-limit wording when finite precision cannot show an SI difference', () => {
    const result = fakeResult();
    result.series.mach = result.series.time.map(() => 100.000001 / 300);
    result.series.Vs = result.series.time.map(() => 300);
    result.summary.maxAltitude = 99.999999;
    result.summary.maxMachNumber = 0.350001;
    const run = build({ result, advisoryLimits: { maxAirspeedMs: 100, maxMach: 0.35, armingAltitudeM: 100 } });
    const notes = commentsOf(run);
    expect(notes.find(c => c.text.includes('recorded airspeed'))?.text).toContain('is just above your maximum of 100 m/s (328.1 ft/s)');
    expect(notes.find(c => c.text.includes('maximum Mach'))?.text).toContain('maximum Mach is just above your maximum of Mach 0.35');
    expect(notes.find(c => c.text.includes('Apogee') && c.text.includes('arming'))?.text)
      .toContain('Apogee is just below your arming altitude (arming 100 m [328.1 ft] AGL');
    result.series.mach = result.series.time.map(() => 100 / 300);
    result.summary.maxMachNumber = 0.35;
    result.summary.maxAltitude = 100;
    const equal = commentsOf(build({ result, advisoryLimits: { maxAirspeedMs: 100, maxMach: 0.35, armingAltitudeM: 100 } }));
    expect(equal.some(c => c.text.includes('your maximum'))).toBe(false);
    expect(equal.find(c => c.text.includes('Apogee') && c.text.includes('arming'))?.text).toContain('within your arming caution band');
  });
  it('N010 shows a near-limit electronic deployment shortfall independently of apogee', () => {
    const result = fakeResult();
    result.events.find(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT')!.sourceId = 'main';
    result.series.altitude[5] = 99.99;
    const advisoryTree: RocketTree = { components: [{ type: 'parachute', id: 'main', name: 'Electronic main', deployEvent: 'altitude' }] };
    const notes = commentsOf(build({ result, advisoryTree, advisoryLimits: { armingAltitudeM: 100 } }));
    expect(notes.find(c => c.text.includes('Electronic main deployment'))?.text)
      .toContain('Electronic main deployment at 99.99 m (328.1 ft) AGL is below your arming altitude (arming 100 m [328.1 ft] AGL');
    expect(notes.some(c => c.text.includes('Apogee') && c.text.includes('arming'))).toBe(false);
  });
  it('N010 uses near-limit wording when only the selected altitude unit rounds alike', () => {
    const result = fakeResult(); result.summary.maxAltitude = 999.9;
    const notes = commentsOf(build({ result, units: { ...INITIAL_UNITS, altitude: 'km', distance: 'ft' }, advisoryLimits: { armingAltitudeM: 1000 } }));
    expect(notes.find(c => c.text.includes('Apogee') && c.text.includes('arming'))?.text)
      .toContain('Apogee is just below your arming altitude (arming 1 km [3,280.8 ft] AGL');
  });
  it.each([[99, 'below'], [100, 'within'], [110, 'within'], [110.01, null]] as const)('N010 apogee %s m AGL gives %s advice for the named configuration', (height, word) => {
    const result = fakeResult(); result.summary.maxAltitude = height;
    const run = build({ result, advisoryLimits: { armingAltitudeM: 100, armingCautionBandM: 10 } });
    const advice = commentsOf(run).find(c => c.text.includes('Apogee') && c.text.includes('arming'));
    if (word) {
      expect(advice?.text).toContain(word);
      expect(advice?.text).toContain('Low flight');
      expect(advice?.level).toBe('caution');
    } else expect(advice).toBeUndefined();
  });
  it('N010 checks independent recovery deployment even when apogee clears the band', () => {
    const result = fakeResult();
    result.events.find(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT')!.sourceId = 'main';
    result.series.altitude[5] = 90;
    const advisoryTree: RocketTree = { components: [{ type: 'parachute', id: 'main', name: 'Electronic main', deployEvent: 'altitude' }] };
    const run = build({ result, advisoryTree, advisoryLimits: { armingAltitudeM: 100 } });
    expect(commentsOf(run).find(c => c.text.includes('Electronic main'))?.text).toContain('below');
    advisoryTree.components[0]!['deployEvent'] = 'Altitude';
    expect(commentsOf(build({ result, advisoryTree, advisoryLimits: { armingAltitudeM: 100 } }))
      .find(c => c.text.includes('Electronic main'))?.level).toBe('caution');
    advisoryTree.components[0]!['deployEvent'] = 'lowerstageseparation';
    expect(commentsOf(build({ result, advisoryTree, advisoryLimits: { armingAltitudeM: 100 } }))
      .some(c => c.text.includes('Electronic main'))).toBe(false);
    advisoryTree.components[0]!.deployEvent = 'ejection';
    expect(commentsOf(build({ result, advisoryTree, advisoryLimits: { armingAltitudeM: 100 } }))
      .some(c => c.text.includes('Electronic main'))).toBe(false);
  });
  it('N003 report names every installed zero-delay recovery mount, without advisory physics changes', () => {
    const advisoryTree: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'innertube', id: 'mount' }, { type: 'parachute', name: 'Main', deployEvent: 'ejection' },
    ] }] };
    const run = build({ advisoryTree, advisoryMotors: [['mount', { label: 'C6-0',
      spec: { ...motor, ejectionDelay: 0 }, meta: { label: 'C6-0' }, ignition: { event: 'automatic', delay: 0 } }]] });
    expect(commentsOf(run).find(c => c.text.includes('zero-second'))?.level).toBe('caution');
  });
  it('N003 report uses Auto delay actually flown, and excludes refused/never-ignited mounts', () => {
    const advisoryTree: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'innertube', id: 'mount' }, { type: 'parachute', name: 'Main' },
    ] }] };
    const assigned: [string, ReturnType<typeof testMotor>][] = [['mount', testMotor(true, 0)]];
    const make = (flown: number, extra: Partial<Parameters<typeof buildSimRun>[0]> = {}) => build({
      advisoryTree, advisoryMotors: assigned, delayResolution: testResolution(assigned, [flown]), ...extra,
    });
    const warning = (run: SimRun) => commentsOf(run).some(c => c.text.includes('zero-second'));
    expect(warning(make(0))).toBe(true);
    expect(warning(make(5))).toBe(false);
    expect(warning(make(Infinity))).toBe(false);
    expect(warning(make(0, { refusedMountIds: ['mount'] }))).toBe(false);
    assigned[0]![1].ignition.event = 'never';
    expect(warning(make(0))).toBe(false);
  });
  it('J4 S7b-b1 N027 agrees with sizing on simultaneous mains and retains the raw warning', () => {
    const result = dualDeployResult(19.5, 5);
    result.warnings = [{ key: 'HighSpeedDeployment', message: 'raw 22 m/s', priority: 'HIGH' }];
    const run = build({ result });
    expect(run.deployments.map(d => d.role)).toEqual(['drogue', 'main']);
    expect(run.simWarnings?.[0]?.message).toBe('raw 22 m/s');
    const simultaneous = fakeResult();
    simultaneous.events.push({ type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 7, source: 'Second main' });
    expect(build({ result: simultaneous }).deployments.map(d => d.role)).toEqual(['main', 'main']);
    const devices = classifyRecoveryDevices({ components: [{ type: 'stage', children: [
      { type: 'parachute', id: 'first', diameter: 0.9, deployEvent: 'apogee', deployDelay: 0 },
      { type: 'parachute', id: 'second', diameter: 0.4, deployEvent: 'apogee', deployDelay: 0 },
    ] }] });
    expect(devices.drogue).toBeNull();
    expect([devices.main, ...devices.coDeployedMains ?? []]).toHaveLength(2);
  });
  it('N027 describes role order honestly and keeps shared unknown/old-run opening limits', () => {
    for (const role of ['drogue', 'main'] as const) {
      expect(openingPolicy(role).expectation).toContain('opening order');
      expect(openingPolicy(role).expectation).toContain("the app's default opening-speed limits, the same for drogue and main"); // Dec21:BX-27
      expect(openingPolicy(role).expectation).toContain('does not check near-apogee timing or apply separate drogue opening limits');
    }
    expect(openingPolicy('unknown').expectation).toContain('generic');
    expect(deploymentRole({ isLanding: false })).toBe('drogue');
    expect(deploymentRole({ isLanding: true })).toBe('main');
    expect(deploymentRole({ isLanding: true, role: 'unknown' })).toBe('unknown');
    for (const role of ['drogue', 'main', 'unknown'] as const) {
      expect(openingVerdict(21.34, role)).toBe(true);
      expect(openingVerdict(21.341, role)).toBe('caution');
      expect(openingVerdict(27.432, role)).toBe('caution');
      expect(openingVerdict(27.433, role)).toBe(false);
    }
  });
  it('N027 opening verdicts remain independent of drogue descent bands', () => {
    const before = { ...SAFETY };
    try {
      Object.assign(SAFETY, { maxDrogueDescentRate: 1, warnDrogueDescentRate: 2 });
      for (const role of ['drogue', 'main', 'unknown'] as const) {
        expect(openingVerdict(20, role)).toBe(true);
        expect(openingVerdict(25, role)).toBe('caution');
        expect(openingVerdict(30, role)).toBe(false);
      }
    } finally { Object.assign(SAFETY, before); }
  });
  it.each([false, true])('N027 keeps partial-role wording and raw warnings in reports (booster: %s)', (booster) => {
    const flight = dualDeployResult(30, 5);
    flight.series.velocity[2] = 30;
    flight.warnings = [{ key: 'HighSpeedDeployment', message: 'raw 30 m/s', priority: 'HIGH' }];
    const result = booster ? { ...flight, branches: [
      { name: 'Sustainer', events: flight.events, series: flight.series },
      { name: 'Booster', events: flight.events, series: flight.series },
    ] } : flight;
    const run = build({ result });
    const openings = commentsOf(run).filter(c => c.text.includes('hard opening')
      && (!booster || c.text.startsWith('Booster:')));
    expect(openings).toHaveLength(2);
    for (const [i, role] of ['Drogue', 'Main'].entries()) {
      expect(openings[i]!.level).toBe('warning');
      expect(openings[i]!.text).toContain('30 m/s (98 ft/s)');
      expect(openings[i]!.text).toContain(`${role} role, inferred from opening order`);
      expect(openings[i]!.text).toContain("the app's default opening-speed limits, the same for drogue and main");
      expect(openings[i]!.text).toContain('does not check near-apogee timing or apply separate drogue opening limits');
    }
    expect(run.simWarnings?.[0]?.message).toBe('raw 30 m/s');
  });
  it('N010 cannot call a truncated low flight a completed apogee', () => {
    const result = fakeResult();
    result.events = [{ type: 'SIM_ABORT', time: 2 }];
    result.summary.maxAltitude = 20;
    const notes = commentsOf(build({ result, advisoryLimits: { armingAltitudeM: 100 } }));
    expect(notes.find(c => c.text.includes('arming altitude'))?.text).toContain('cannot check Apogee');
    expect(notes.find(c => c.text.includes('arming altitude'))?.level).toBe('info');
  });
  it.each([
    { aborted: true, apogee: true, reason: 'the simulation aborted, so the final flight maximum is not established' },
    { aborted: false, apogee: false, reason: 'no apogee event was recorded, so the flight maximum is not established' },
  ])('N010 explains an unestablished flight maximum with finite AGL data: $reason', ({ aborted, apogee, reason }) => {
    const result = fakeResult();
    result.series.time = [0, 1, 2];
    result.series.altitude = [0, 99, 90];
    result.summary.maxAltitude = 99;
    result.events = [
      ...(apogee ? [{ type: 'APOGEE', time: 1 }] : []),
      ...(aborted ? [{ type: 'SIM_ABORT', time: 2 }] : []),
    ];
    const advice = commentsOf(build({ result, advisoryLimits: { armingAltitudeM: 100 } }))
      .filter(c => c.text.includes('arming altitude'));
    expect(advice).toHaveLength(1);
    expect(advice[0]).toMatchObject({ level: 'info', text: expect.stringContaining(reason) });
    expect(advice[0]!.text).toContain('Low flight — Flight: the app cannot check Apogee');
    expect(advice[0]!.text).not.toContain('AGL altitude is unavailable');
  });
  it('N010 still identifies unavailable AGL when apogee is recorded without a valid maximum', () => {
    const result = fakeResult();
    result.summary.maxAltitude = NaN;
    result.series.altitude = result.series.time.map(() => NaN);
    const advice = commentsOf(build({ result, advisoryLimits: { armingAltitudeM: 100 } }))
      .find(c => c.text.includes('arming altitude'));
    expect(advice).toMatchObject({ level: 'info', text: expect.stringContaining('AGL altitude is unavailable') });
    expect(advice!.text).not.toContain('simulation aborted');
  });
  it('N010 skips charges after landing and interpolates AGL altitude at an in-flight event', () => {
    const result = fakeResult();
    const event = result.events.find(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT')!;
    event.sourceId = 'chute'; event.time = 104.1;
    const advisoryTree: RocketTree = { components: [{ type: 'parachute', id: 'chute', name: 'Electronic main', deployEvent: 'altitude' }] };
    const make = () => build({ result, advisoryTree, advisoryLimits: { armingAltitudeM: 100 } });
    expect(commentsOf(make()).some(c => c.text.includes('Electronic main deployment'))).toBe(false);
    event.time = 50;
    result.series.altitude[5] = 90;
    expect(commentsOf(make()).find(c => c.text.includes('Electronic main deployment'))?.level).toBe('caution');
  });
});

it('R7: scalar reports cannot distinguish Auto from fixed at the same flown delay', () => {
  // This is the pre-vector buildSimRun input shape: meta was an input only,
  // not part of the persisted report, from ee5ac71 through 9855bb63^.
  const make = (autoDelay: boolean) => buildSimRun({ result: fakeResult(), info, motor,
    meta: { label: 'C6', manufacturer: 'Estes', autoDelay },
    launch: DEFAULT_CONDITIONS, rocketName: 'test', execMs: 1 });
  const fixed = make(false);
  const auto = make(true);
  expect({ ...auto, id: fixed.id, when: fixed.when }).toEqual(fixed);
  expect(auto.delayS).toBe(auto.recommendedDelayS);
  expect(auto.delayResolution).toBeUndefined();
});

it.each(['176H123-12A', '232H123-14A'])('preserves raw flown motor designation %s without changing the run-table name', (designation) => {
  const run = buildSimRun({ result: fakeResult(), info,
    motor: { ...motor, designation, ejectionDelay: 9 }, meta: { label: designation, manufacturer: 'Cesaroni' },
    launch: DEFAULT_CONDITIONS, rocketName: 'test', execMs: 1 });
  expect(run.motorDesignation).toBe(designation);
  expect(run.motor).toBe(designation.replace(/^\d+/, ''));
  expect(run.delayS).toBe(9);
});

it('records the mounts the build refused, and adds nothing to a run with none', () => {
  const make = (refusedMountIds?: string[]) => buildSimRun({ result: fakeResult(), info, motor, meta: { label: 'C6' },
    launch: DEFAULT_CONDITIONS, rocketName: 'test', execMs: 1, ...(refusedMountIds ? { refusedMountIds } : {}) });
  expect(make(['pod']).refusedMountIds).toEqual(['pod']);
  expect(make([])).not.toHaveProperty('refusedMountIds');
  expect(make()).not.toHaveProperty('refusedMountIds');
});

it('stores ascent load peaks with the flight report', () => {
  const result = fakeResult();
  result.series['ρ'] = result.series.time.map(() => 1.2);
  result.series['Vs'] = result.series.time.map(() => 340);
  const run = buildSimRun({ result, info, motor, meta: { label: 'C6' },
    launch: DEFAULT_CONDITIONS, rocketName: 'test', execMs: 1 });
  expect(run.loads?.maxQ?.value).toBeGreaterThan(0);
  expect(run.loads?.maxQAlpha?.time).toBeLessThan(7);
});

describe('recommendDelay', () => {
  it('rounds to the nearest whole second (delays get drilled, not bought)', () => {
    // the owner's example: prescribed 0/6/8/10/14 but optimal 12.7 → drill to 13.
    expect(recommendDelay(12.7)).toBe(13);
    expect(recommendDelay(4.9)).toBe(5);
    expect(recommendDelay(4.4)).toBe(4);
  });
  it('never recommends a negative delay', () => {
    expect(recommendDelay(-0.3)).toBe(0);
  });
  it('handles missing optimum', () => {
    expect(recommendDelay(null)).toBeNull();
  });
});

describe('buildSimRun — staged branches (Release C)', () => {
  /** Adds a booster branch to the fake flight. */
  function stagedResult(boosterChute: boolean): FlightResult {
    const base = fakeResult();
    // Coherent by construction, for the same reason as dualDeployResult: the
    // report reads a descent rate off ALTITUDE from v0.100 on, so a booster
    // whose altitude disagreed with its own velocity (120 m in 19 s = 6.3 m/s
    // beside a velocity of 5) would be testing a flight that cannot happen.
    const vDesc = boosterChute ? 5 : 30; // m/s under chute, or tumbling
    const T_SEP = 2, T_APOGEE = 3, APOGEE = 190;
    const T_GROUND = T_APOGEE + APOGEE / vDesc;
    const bTime = [T_SEP, T_APOGEE, T_APOGEE + 3, T_GROUND];
    const boosterEvents = [
      { type: 'STAGE_SEPARATION', time: T_SEP, source: 'Booster' },
      ...(boosterChute
        ? [{ type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 2.5, source: 'BoosterChute' }]
        : [{ type: 'TUMBLE', time: T_APOGEE }]),
      { type: 'GROUND_HIT', time: T_GROUND },
    ];
    return {
      ...base,
      branches: [
        { name: 'Sustainer', events: base.events, series: base.series },
        {
          name: 'Booster',
          events: boosterEvents,
          series: {
            ...base.series,
            time: bTime,
            mass: bTime.map(() => 0.025),
            altitude: [180, APOGEE, APOGEE - vDesc * 3, 0],
            velocity: [80, 20, vDesc, vDesc],
          },
        },
      ],
    };
  }

  const stagedInput = (boosterChute: boolean, highPower: boolean) => ({
    result: stagedResult(boosterChute),
    info,
    motor,
    launch: DEFAULT_CONDITIONS,
    rocketName: 'TwoStage',
    execMs: 10,
    stageMotorInfo: { Booster: { label: highPower ? 'J420R-0' : 'C6-0', highPower } },
    boosterMotors: [highPower ? 'J420R-0' : 'C6-0'],
  });
  it.each(['Booster', ''])('attributes booster recovery warnings by separation source id (name %s)', stageName => {
    const input = stagedInput(false, true);
    const first = input.result.branches![1]!;
    first.events[0]!.sourceId = 'hp';
    const second = structuredClone(first);
    second.events[0]!.sourceId = 'lp';
    input.result.branches!.push(second);
    const hp = { ...testMotor(), label: 'H128', meta: { ...testMotor().meta, highPower: true } };
    const lp = { ...testMotor(), label: 'D12', meta: { ...testMotor().meta, highPower: false } };
    const tree: RocketTree = { components: [
      { type: 'stage', id: 'top', name: 'Top' },
      { type: 'stage', id: 'hp', name: stageName, children: [{ type: 'bodytube', id: 'mhp', motorMount: true }] },
      { type: 'stage', id: 'lp', name: stageName, children: [{ type: 'bodytube', id: 'mlp', motorMount: true }] },
    ] };
    const run = buildSimRun({ ...input, advisoryTree: tree, advisoryMotors: [['mhp', hp], ['mlp', lp]] });
    expect(run.branches?.map(b => b.motorLabel)).toEqual(['H128', 'D12']);
    expect(run.comments.match(/has NO recovery device/g)).toHaveLength(1);
  });

  it('reports the booster branch with its own recovery and landing verdict', () => {
    const run = buildSimRun(stagedInput(true, false));
    expect(run.branches?.length).toBe(1);
    const b = run.branches![0]!;
    expect(b.name).toBe('Booster');
    expect(b.apogee).toBeCloseTo(190);
    expect(b.deployments[0]?.device).toBe('BoosterChute');
    expect(b.landingRate).toBeCloseTo(5);
    expect(b.safeLandingRate).toBe(true);
    expect(run.boosterMotors).toEqual(['C6-0']);
  });

  it('lets a small chuteless booster tumble without the must-recover warning', () => {
    const run = buildSimRun(stagedInput(false, false));
    const b = run.branches![0]!;
    expect(b.tumbles).toBe(true);
    expect(b.deployments.length).toBe(0);
    expect(b.recoveryMass).toBeNull();
    expect(run.comments).not.toMatch(/must recover actively/);
  });

  it('reads each booster recovery weight from its own branch, independently of the sustainer', () => {
    const input = stagedInput(true, false);
    const booster = input.result.branches![1]!;
    input.result.branches!.push({
      ...booster, name: 'Lower booster',
      series: { ...booster.series, mass: booster.series.time.map(() => 0.060) },
    });
    const run = buildSimRun(input);
    expect(run.branches![0]!.recoveryMass).toBeCloseTo(0.025, 9);
    expect(run.branches![1]!.recoveryMass).toBeCloseTo(0.060, 9);
    expect(run.burnoutMass).toBeCloseTo(0.040, 9);
  });

  it.each(['airborne', 'aborted'])('omits the recovery weight of the %s booster and keeps its landed sibling’s', reason => {
    const input = stagedInput(true, false);
    const stopped = input.result.branches![1]!;
    input.result.branches!.push({ ...stopped, name: 'Landed sibling' });
    stopped.events = reason === 'airborne' ? stopped.events.filter(e => e.type !== 'GROUND_HIT')
      : [...stopped.events, { type: 'SIM_ABORT', time: stopped.events.find(e => e.type === 'GROUND_HIT')!.time - 0.1 }];
    expect(buildSimRun(input).branches?.map(b => b.recoveryMass)).toEqual([null, 0.025]);
  });

  it.each(['BURNOUT', 'STAGE_SEPARATION', 'RECOVERY_DEVICE_DEPLOYMENT'])(
    'waits for the booster\'s own latest %s when reading recovery weight', (lastEvent) => {
      const input = stagedInput(true, false);
      const booster = input.result.branches![1]!;
      booster.events = [
        { type: 'BURNOUT', time: 2 },
        { type: 'STAGE_SEPARATION', time: 2 },
        { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 2.5 },
        { type: lastEvent, time: 6 },
        { type: 'GROUND_HIT', time: 40 },
      ];
      if (lastEvent === 'RECOVERY_DEVICE_DEPLOYMENT') booster.events.splice(2, 1);
      booster.series.mass = [0.100, 0.075, 0.025, 0.025];
      expect(buildSimRun(input).branches![0]!.recoveryMass).toBeCloseTo(0.025, 9);
    },
  );

  it('interpolates the booster mass at its first deployment, not a later deployment', () => {
    const input = stagedInput(true, false);
    const booster = input.result.branches![1]!;
    booster.series.mass = [0.030, 0.020, 0.020, 0.020];
    booster.events.push({ type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 6 });
    expect(buildSimRun(input).branches![0]!.recoveryMass).toBeCloseTo(0.025, 9);
  });

  it.each([
    ['empty', []], ['wrong length', [0.025]],
    ['null sample', [null, null, null, null]],
    ['NaN sample', [NaN, NaN, NaN, NaN]],
    ['infinite sample', [Infinity, Infinity, Infinity, Infinity]],
    ['zero sample', [0, 0, 0, 0]], ['negative sample', [-1, -1, -1, -1]],
  ])('leaves booster recovery weight blank for an unreadable mass series: %s', (_name, values) => {
    const input = stagedInput(true, false);
    input.result.branches![1]!.series.mass = values as number[];
    expect(buildSimRun(input).branches![0]!.recoveryMass).toBeNull();
  });

  it.each([1, 100, NaN])('does not guess booster recovery weight outside its recorded flight: %s', (time) => {
    const input = stagedInput(true, false);
    input.result.branches![1]!.events = [{ type: 'RECOVERY_DEVICE_DEPLOYMENT', time }];
    expect(buildSimRun(input).branches![0]!.recoveryMass).toBeNull();
  });

  it('leaves booster recovery weight blank without time samples', () => {
    const input = stagedInput(true, false);
    input.result.branches![1]!.series.time = [];
    expect(buildSimRun(input).branches![0]!.recoveryMass).toBeNull();
  });

  it('rejects a non-finite mass at an exact sample', () => {
    const input = stagedInput(true, false);
    const booster = input.result.branches![1]!;
    booster.events = [{ type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 2 }];
    booster.series.mass[0] = Infinity;
    expect(buildSimRun(input).branches![0]!.recoveryMass).toBeNull();
  });

  it('uses the branch name for legacy stage motor evidence without a separation source id', () => {
    const input = stagedInput(false, true);
    for (const event of input.result.branches![1]!.events) {
      if (event.type === 'STAGE_SEPARATION') delete event.sourceId;
    }
    expect(buildSimRun(input).branches![0]!.motorLabel).toBe('J420R-0');
  });

  it('flags a chuteless booster above the high-power line loudly', () => {
    const run = buildSimRun(stagedInput(false, true));
    expect(run.comments).toMatch(/Booster has NO recovery device — a booster this size must recover actively/);
    expect(run.branches![0]!.safeLandingRate).toBe(false);
  });

  it.each([true, false])('warns for same-name chuteless boosters when the second is high power: %s', secondHighPower => {
    const input = stagedInput(false, true);
    input.result.branches!.push(structuredClone(input.result.branches![1]!));
    const tree: RocketTree = { components: [{ type: 'stage', id: 's', name: 'Sustainer', children: [
      { type: 'parallelstage', id: 'p1', name: 'Booster', children: [{ type: 'innertube', id: 'm1' }] },
      { type: 'parallelstage', id: 'p2', name: 'Booster', children: [{ type: 'innertube', id: 'm2' }] },
    ] }] };
    const assigned: [string, MountMotor][] = ['H128-0', secondHighPower ? 'I600-0' : 'D12-0'].map((label, i) => [`m${i + 1}`, {
      label, spec: motor, meta: { label, highPower: i === 0 || secondHighPower },
      ignition: { event: 'automatic', delay: 0 },
    }]);
    const run = buildSimRun({ ...input, stageMotorInfo: stageMotorInfo(tree, assigned, stages(tree)) });
    const warnings = commentsOf(run).filter(c => c.text.includes('Booster has NO recovery device'));
    expect(warnings).toHaveLength(2);
    expect(warnings.every(c => c.level === 'warning' && c.text.includes('must recover actively'))).toBe(true);
    expect(run.branches!.map(b => b.motorLabel)).toEqual([undefined, undefined]);
  });

  /**
   * THE HOLE BEHIND THAT WARNING. The landing-rate check used to sit in the
   * `else` of "has no recovery device", so a chuteless booster was never graded
   * on how fast it came in — at any speed. safeLandingRate was computed for it
   * all along; only the branching hid it.
   */
  it('still grades a chuteless booster on how fast it lands', () => {
    const run = buildSimRun(stagedInput(false, false));
    expect(run.branches![0]!.safeLandingRate).toBe(false);
    expect(run.comments).toMatch(/Booster lands at .* above the .* landing target/);
  });

  it('serializes booster columns into the CSV', () => {
    const csv = runsToCsv([buildSimRun(stagedInput(true, false))]);
    expect(csv.split('\n')[0]).toContain('First booster landing rate (m/s)');
    expect(csv).toContain('C6-0');
  });
});

describe('buildSimRun', () => {
  it('stamps the kernel blend band on fresh Hybrid runs only', () => {
    const input = { result: fakeResult(), info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Band', execMs: 1 };
    expect(buildSimRun({ ...input, aeroModel: 'hybrid' }).hybridBand).toEqual([0.8, 1.2]);
    expect(buildSimRun({ ...input, aeroModel: 'classic' }).hybridBand).toBeUndefined();
  });
  const run = buildSimRun({
    result: fakeResult(), info, motor,
    meta: { label: 'C6-5', manufacturer: 'Estes', availableDelays: [3, 5, 7] },
    launch: { ...DEFAULT_CONDITIONS, windAverage: 2 },
    rocketName: 'Testbird', execMs: 12,
  });

  it('extracts event-derived attributes', () => {
    expect(run.timeToBurnout).toBe(2);
    expect(run.timeToRodDeparture).toBe(0.15);
    expect(run.rodExitVelocity).toBeCloseTo(18.4);
    expect(run.altitudeAtDeployment).toBeCloseTo(331.0, 1);
    expect(run.velocityAtDeployment).toBeCloseTo(4.2);
  });

  it('computes launch-state and delay attributes', () => {
    expect(run.launchMass).toBeCloseTo(0.051);
    expect(run.launchStaticMarginCal).toBeCloseTo(1.3);
    expect(run.optimumDelayS).toBeCloseTo(4.9);
    expect(run.recommendedDelayS).toBe(5);
    // The kernel's gravity at the default pad (28.61° N, sea level), not 9.80665 (K17).
    expect(run.thrustToWeightAtRod).toBeCloseTo(11 / (0.050 * kernelGravity(DEFAULT_CONDITIONS.latitudeDeg, 0)), 2);
  });

  it('grades safety', () => {
    expect(run.safeLiftoffSpeed).toBe(true); // 18.4 >= 15
    expect(run.safeDeployment).toBe(true);   // 4.2 <= 15
    expect(run.staticMarginOk).toBe(true);
    expect(run.weathercockRisk).toBe('moderate'); // 2 / 18.4 ≈ 0.109
  });

  it('flags an unsafe rod exit and mentions it in comments', () => {
    const slow = fakeResult();
    slow.summary.launchRodVelocity = 8;
    const r = buildSimRun({
      result: slow, info, motor,
      meta: { label: 'C6-5' }, launch: DEFAULT_CONDITIONS,
      rocketName: 'x', execMs: 1,
    });
    expect(r.safeLiftoffSpeed).toBe(false);
    expect(r.comments).toContain(`${SAFETY.minRodExitVelocity} m/s`);
  });
});

/**
 * THE RECOVERY WEIGHT IS WHAT COMES DOWN (audit 2026-09-22). `burnoutMass` —
 * the Results tile's "Recovery weight" and the CSV's column — was read at the
 * FIRST burnout, which on a staged flight is the booster's: measured on a
 * two-stage C6/C6 design it read 154.3 g, the whole stack less the booster's
 * propellant, where the Design tab and the flight's own landing mass say
 * 81.3 g. The branch-0 series below has the real kernel's shape: the sample AT
 * the separation instant already carries the lighter mass.
 */
describe('buildSimRun — the recovery weight on a staged flight', () => {
  const staged = (events: FlightResult['events']): FlightResult => {
    const base = fakeResult();
    const time = [0, 0.2, 2, 5, 7.5, 7.6, 10, 12, 15, 90];
    const mass = [0.1663, 0.1660, 0.1543, 0.1543, 0.0933, 0.0922, 0.0813, 0.0813, 0.0813, 0.0813];
    const fill = (v: number) => time.map(() => v);
    return {
      ...base,
      events,
      series: {
        time, mass,
        altitude: [0, 1, 50, 150, 200, 205, 260, 280, 270, 0],
        velocity: [0, 15, 60, 40, 30, 60, 90, 0, 5, 4],
        acceleration: fill(0), thrust: fill(0), drag: fill(0), mach: fill(0),
        stability: fill(1.5), cpLocation: fill(0.29), cgLocation: fill(0.25), aoa: fill(0),
      },
    };
  };
  const recoveryWeight = (events: FlightResult['events']) => buildSimRun({
    result: staged(events), info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Two', execMs: 1,
  }).burnoutMass;

  it('is the sustainer after its own burnout, not the stack at the booster’s', () => {
    expect(recoveryWeight([
      { type: 'LAUNCH', time: 0 }, { type: 'LAUNCHROD', time: 0.2 },
      { type: 'BURNOUT', time: 2 }, { type: 'STAGE_SEPARATION', time: 7.5 },
      { type: 'BURNOUT', time: 10 }, { type: 'APOGEE', time: 12 },
      { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 15 }, { type: 'GROUND_HIT', time: 90 },
    ])).toBeCloseTo(0.0813, 9);
  });

  it('waits for the last burnout when the chute opens while a motor still burns', () => {
    expect(recoveryWeight([
      { type: 'LAUNCH', time: 0 }, { type: 'BURNOUT', time: 2 },
      { type: 'STAGE_SEPARATION', time: 7.5 }, { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 7.6 },
      { type: 'BURNOUT', time: 10 }, { type: 'GROUND_HIT', time: 90 },
    ])).toBeCloseTo(0.0813, 9);
  });

  it('waits for the separation when nothing deploys and the upper motor never lights', () => {
    // A sustainer on Ignition: Never has no burnout of its own — the only one
    // is the booster's, with the booster still attached. What lands is what is
    // left when the booster lets go.
    expect(recoveryWeight([
      { type: 'LAUNCH', time: 0 }, { type: 'BURNOUT', time: 2 },
      { type: 'STAGE_SEPARATION', time: 7.5 }, { type: 'GROUND_HIT', time: 90 },
    ])).toBeCloseTo(0.0933, 9);
  });

  it('is unchanged on a single-stage flight — constant from burnout to landing', () => {
    expect(buildSimRun({
      result: fakeResult(), info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'x', execMs: 1,
    }).burnoutMass).toBeCloseTo(0.040, 9);
  });

  it('stamps every run it builds as read at the settled instant, so a stored one can tell', () => {
    // simStore.loadRuns blanks a multi-mount run WITHOUT this stamp: it was
    // read at the first burnout, before this fix.
    expect(buildSimRun({
      result: fakeResult(), info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'x', execMs: 1,
    }).burnoutMassSettled).toBe(true);
  });
});

/**
 * Dual deployment: drogue at apogee (7 s), main at 250 m (30 s). Velocity
 * profile: drogue settles at `drogueRate`, main opens at that speed, lands
 * at `landRate`.
 */
/**
 * The ALTITUDE series is derived from the descent rates, not hand-drawn beside
 * them.
 *
 * It used to be a fixed shape (`[0, 300, 800, 780, 255, 250, 240, 0]`) that
 * disagreed with its own velocity field — 780 m to 255 m in 22.3 s is 23.5 m/s
 * where the velocity said 19.5. That was harmless while the report read its
 * descent rate off `velocity`, and became wrong the moment v0.100 started
 * reading it off `altitude` (because `velocity` is speed over the GROUND and
 * carries the wind). A fixture that cannot happen tests nothing, so it is now
 * coherent by construction: apogee is whatever falling at these two rates for
 * these two intervals implies.
 *
 * `velocity` deliberately stays a touch HIGHER than the descent rate on the
 * final leg, standing in for wind drift — that is the whole distinction under
 * test.
 */
function dualDeployResult(drogueRate: number, landRate: number, windDrift = 0): FlightResult {
  const T_APOGEE = 7, T_MAIN = 30, T_GROUND = 90;
  const altAtMain = landRate * (T_GROUND - T_MAIN);
  const altAtApogee = altAtMain + drogueRate * (T_MAIN - T_APOGEE);
  const fall = (t: number) => (t <= T_APOGEE
    ? (altAtApogee * t) / T_APOGEE // a straight climb is enough for these assertions
    : t <= T_MAIN
      ? altAtApogee - drogueRate * (t - T_APOGEE)
      : Math.max(0, altAtMain - landRate * (t - T_MAIN)));
  const time = [0, 2, T_APOGEE, 7.5, 29.8, T_MAIN, 30.5, T_GROUND];
  const zeros = time.map(() => 0);
  // Speed over the ground = √(descent² + drift²), which is what the kernel's
  // velocity series carries and what the report must NOT call a descent rate.
  const ground = (vz: number) => Math.hypot(vz, windDrift);
  return {
    summary: {
      maxAltitude: altAtApogee, maxVelocity: 150, maxAcceleration: 200,
      maxMachNumber: 0.45, timeToApogee: T_APOGEE, flightTime: T_GROUND,
      groundHitVelocity: ground(landRate), launchRodVelocity: 20,
      deploymentVelocity: 2.0, optimumDelay: 5.0,
    },
    events: [
      { type: 'LAUNCH', time: 0 },
      { type: 'LAUNCHROD', time: 0.2 },
      { type: 'BURNOUT', time: 2 },
      { type: 'APOGEE', time: T_APOGEE },
      { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: T_APOGEE, source: 'Drogue' },
      { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: T_MAIN, source: 'Main' },
      { type: 'GROUND_HIT', time: T_GROUND },
      { type: 'SIMULATION_END', time: T_GROUND },
    ],
    series: {
      time,
      altitude: time.map(fall),
      velocity: [0, 150, 2, ground(drogueRate), ground(drogueRate), ground(drogueRate),
        ground(landRate) + 1, ground(landRate)],
      acceleration: zeros, mass: time.map(() => 0.5), thrust: zeros, drag: zeros,
      mach: zeros, stability: time.map(() => 1.5),
      cpLocation: time.map(() => 0.9), cgLocation: time.map(() => 0.7), aoa: zeros,
    },
  };
}

it.each(['drogue-descent', 'opening-speed'])('reopens %s when Caution crosses into Danger at 90 ft/s', type => {
  const reportAt = (rate: number) => {
    const run = buildSimRun({ result: dualDeployResult(rate, 5), info, motor,
      launch: DEFAULT_CONDITIONS, rocketName: 'Tier crossing', execMs: 1 });
    return flightNotes(run, INITIAL_UNITS).comments.find(note => note.ack?.type === type)!;
  };
  const caution = reportAt(27.42);
  const danger = reportAt(27.46);
  expect(caution.level).toBe('caution');
  expect(danger.level).toBe('warning');
  expect(isAcknowledged([caution.ack!], danger.ack)).toBe(false);
  expect(isAcknowledged([danger.ack!], caution.ack)).toBe(true);
});

it('omits engine acknowledgement keys when a malformed warning shifts two equal warning types', () => {
  const result = fakeResult();
  const first = { key: 'PARALLEL_FINS', message: 'First', sources: [{ id: 'a', name: 'First fins' }] };
  const second = { ...first, message: 'Second', sources: [{ id: 'b', name: 'Second fins' }] };
  result.warnings = [{ key: 'Unreadable', message: 2 } as never, first, second];
  const input = { result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Warning sources', execMs: 1 };
  const damaged = buildSimRun(input);
  expect(damaged.simWarnings?.map(w => w.key)).toEqual(['PARALLEL_FINS', 'PARALLEL_FINS', 'StoredWarningsUnavailable']);
  expect(damaged.simWarningAcks).toBeUndefined();
  expect(flightNotes(damaged, INITIAL_UNITS).warnings.every(note => !note.ack)).toBe(true);
  result.warnings = [first, second];
  const valid = buildSimRun(input);
  const [firstAck, secondAck] = valid.simWarningAcks!;
  expect(firstAck).toEqual(warningAckOf(first));
  expect(secondAck).toEqual(warningAckOf(second));
  expect(flightNotes(valid, INITIAL_UNITS).warnings.map(note => note.ack)).toEqual([firstAck, secondAck]);
  const swapped = { ...valid, simWarningAcks: [secondAck!, firstAck!] };
  expect(flightNotes(swapped, INITIAL_UNITS).warnings.every(note => !note.ack)).toBe(true);
});

it('keys merged landing advice by every device ID and keeps a namesake booster independent', () => {
  const main = dualDeployResult(29, 22 * 0.3048);
  const mainEvent = main.events.find(event => event.source === 'Main')!;
  mainEvent.sourceId = 'main';
  main.events.find(event => event.source === 'Drogue')!.sourceId = 'drogue';
  main.events.splice(main.events.indexOf(mainEvent) + 1, 0, { ...mainEvent, source: 'Backup', sourceId: 'backup' });
  const booster = dualDeployResult(29, 24 * 0.3048);
  booster.events.splice(2, 0, { type: 'STAGE_SEPARATION', time: 2, source: 'Booster', sourceId: 'booster' });
  booster.events.find(event => event.source === 'Main')!.sourceId = 'booster-main';
  main.branches = [{ name: 'Sustainer', events: main.events, series: main.series },
    { name: 'Booster', events: booster.events, series: booster.series }];
  const build = () => buildSimRun({ result: main, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Staged', execMs: 1 });
  const report = build();
  const keyOf = (run: SimRun, start: string) => run.commentAcks?.[commentsOf(run).findIndex(note => note.text.startsWith(start))];
  const landing = keyOf(report, 'Landing under');
  expect(landing?.type).toBe('landing-rate');
  expect(landing?.subject).toEqual([['id', 'main'], ['id', 'backup']]);
  expect(landing?.value).toBeCloseTo(22 * 0.3048);
  const branch = keyOf(report, 'Booster lands');
  expect(branch?.subject).toEqual([['id', 'booster', 'branch'], ['id', 'booster-main']]);
  expect(keyOf(report, 'Descent under Drogue')?.subject).toEqual([['id', 'drogue']]);
  expect(isAcknowledged([landing!], branch)).toBe(false);
  mainEvent.source = 'Renamed canopy';
  expect(isAcknowledged([landing!], keyOf(build(), 'Landing under'))).toBe(true);
  mainEvent.sourceId = 'replacement';
  expect(isAcknowledged([landing!], keyOf(build(), 'Landing under'))).toBe(false);

  appendRunComment('delay-offset', report, 'Additional flight note.', 'info');
  expect(commentAcksAlign(report)).toBe(true);
  expect(report.commentAcks?.at(-1)).toBeNull();
});

it.each([
  [18, null], [24, 'caution'], [31, 'warning'],
] as const)('ROUND3 explains a booster drogue descent of %s m/s with level %s', (rate, level) => {
  const main = fakeResult();
  const booster = dualDeployResult(rate, 5);
  const run = buildSimRun({ result: { ...main, branches: [
    { name: 'Sustainer', events: main.events, series: main.series },
    { name: 'Booster', events: booster.events, series: booster.series },
  ] }, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Staged', execMs: 1 });
  expect(run.safeLandingRate).toBe(true);
  expect(run.branches![0]!.safeLandingRate).toBe(true);
  expect(run.branches![0]!.deployments[0]!.descentOk).toBe(level === null);
  const descent = commentsOf(run).find((c) => c.text.startsWith('Booster: Descent under Drogue'));
  if (level === null) expect(descent).toBeUndefined();
  else {
    expect(descent?.level).toBe(level);
    expect(descent?.text).toContain(`${rate} m/s (${Math.round(rate / 0.3048)} ft/s)`);
    expect(descent?.text).toContain(level === 'warning' ? 'limit for a drogue' : 'caution band');
  }
});

describe('stored-run provenance (2026-09-03, v0.101)', () => {
  // A stored run was rendered with the full prominence of a fresh one and no
  // date or design mark anywhere — and because a change that does not touch the
  // ascent (a chute's Cd) leaves apogee, max velocity and pad mass identical,
  // every visible column matched. Two investigations in one day turned on
  // "is this report stale?", which nothing on screen could answer.
  const KEY: DesignMatchKey = {
    delayMounts: delayMountsOf([['m', testMotor()]]),
    designKey: 'd1', motorSetKey: 'm1', motorDataKey: 'data1', conditionsKey: 'c1',
    aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false,
  };
  const runWith = (over: Partial<SimRun>): SimRun =>
    ({ physicsRevision: PHYSICS_REVISION, delayResolution: testResolution([['m', testMotor()]], [5]), designKey: 'd1', motorSetKey: 'm1', motorDataKey: 'data1', conditionsKey: 'c1', aeroModel: 'classic', rogersKbf: true, ...over }) as SimRun;

  it('says nothing changed when nothing has', () => {
    expect(changedSinceRun(runWith({}), KEY)).toEqual([]);
  });

  it('names each thing that changed, and all of them together', () => {
    expect(changedSinceRun(runWith({ designKey: 'other' }), KEY)).toEqual(['the design']);
    expect(changedSinceRun(runWith({ motorSetKey: 'other' }), KEY)).toEqual(['the motor']);
    expect(changedSinceRun(runWith({ conditionsKey: 'other' }), KEY)).toEqual(['the launch conditions']);
    expect(changedSinceRun(
      runWith({ designKey: 'x', motorSetKey: 'y', conditionsKey: 'z' }), KEY,
    )).toEqual(['the design', 'the motor', 'the launch conditions']);
  });

  // The motor-set key ends in `|hw:<0.1 g>` when a weighed pad mass carries
  // hardware (motorSetKeyOf, beside it). A run from the history flown before the
  // weighing has the same motors and no such term — the motor loaded is
  // exactly the one it flew — so "the motor changed" would send the user to
  // check the wrong thing (v0.118).
  const SET = 'mmt:AeroTech/J460T:8:automatic:0';

  it('a run whose only difference is the hardware term says the weighed pad mass changed', () => {
    const weighed = { ...KEY, motorSetKey: `${SET}|hw:1290` };
    // Flown before the weighing.
    expect(changedSinceRun(runWith({ motorSetKey: SET }), weighed)).toEqual(['the weighed pad mass']);
    // Flown with a different weighing.
    expect(changedSinceRun(runWith({ motorSetKey: `${SET}|hw:1820` }), weighed)).toEqual(['the weighed pad mass']);
    // The other way round: the run carried hardware and the field has since been cleared.
    expect(changedSinceRun(runWith({ motorSetKey: `${SET}|hw:1290` }), { ...KEY, motorSetKey: SET }))
      .toEqual(['the weighed pad mass']);
  });

  it('a motor change with hardware on both sides still says the motor', () => {
    const weighed = { ...KEY, motorSetKey: `${SET}|hw:1290` };
    const other = 'mmt:AeroTech/J540R:10:automatic:0';
    expect(changedSinceRun(runWith({ motorSetKey: `${other}|hw:1290` }), weighed)).toEqual(['the motor']);
    expect(changedSinceRun(runWith({ motorSetKey: `${other}|hw:1820` }), weighed)).toEqual(['the motor']);
    // Hardware on one side only is still a motor change, named once, never both.
    expect(changedSinceRun(runWith({ motorSetKey: other }), weighed)).toEqual(['the motor']);
  });

  it('UNKNOWN IS NOT A MISMATCH — an old run is never accused of a difference we cannot see', () => {
    // Runs stored before these keys existed, and the case where there is no
    // current design to compare against at all.
    expect(changedSinceRun(runWith({ designKey: undefined, motorSetKey: undefined, conditionsKey: undefined }), KEY))
      .toBeNull();
    expect(changedSinceRun(runWith({}), null)).toBeNull();
  });

  it('a partial run compares only the keys it carries', () => {
    // A run with a designKey but no conditionsKey is still worth comparing on
    // the design — reporting nothing would hide a real mismatch.
    expect(changedSinceRun(
      runWith({ motorSetKey: undefined, conditionsKey: undefined, designKey: 'other' }), KEY,
    )).toEqual(['the design']);
  });

  it('NEVER CLEARS A RUN IT CANNOT FULLY COMPARE — a legacy conditions-only run must not read as current', () => {
    // Legacy batch rows carried conditions only; current batch rows carry
    // design and motor keys too. Unknown legacy provenance stays unknown.
    const batch = runWith({ designKey: undefined, motorSetKey: undefined }); // conditionsKey matches
    expect(changedSinceRun(batch, KEY)).toBeNull();
    // …but a partial run that does differ is still reported, not swallowed.
    expect(changedSinceRun({ ...batch, designKey: 'other' } as SimRun, KEY)).toEqual(['the design']);
  });

  it('counts the AERODYNAMICS MODEL as a change, so the header cannot contradict the banner', () => {
    // Changing only the model left design/motor/conditions identical, so the
    // header printed "matches the design as it stands" directly beneath a banner
    // saying the numbers were flown on another model and are not comparable.
    const flown = runWith({ aeroModel: 'classic', rogersKbf: true } as Partial<SimRun>);
    expect(changedSinceRun(flown, KEY)).toEqual([]); // same model → nothing to say
    expect(changedSinceRun(flown, { ...KEY, effectiveKbf: false }))
      .toEqual([AERO_MODEL_CHANGED]);
    // …and it joins the others rather than replacing them.
    expect(changedSinceRun({ ...flown, designKey: 'other' } as SimRun, { ...KEY, effectiveKbf: false }))
      .toEqual(['the design', AERO_MODEL_CHANGED]);
  });

  it('the time stamp gains a DATE once the run is not from today', () => {
    const noon = new Date(2026, 8, 3, 12, 0, 0).getTime();
    const sameDay = new Date(2026, 8, 3, 9, 30, 0).getTime();
    const daysAgo = new Date(2026, 7, 31, 9, 30, 0).getTime();
    // Same day: the time alone, as before.
    expect(formatRunWhen(sameDay, noon)).toBe(new Date(sameDay).toLocaleTimeString());
    // Another day: the date too — this is the cue that was missing entirely.
    const older = formatRunWhen(daysAgo, noon);
    expect(older).toContain(new Date(daysAgo).toLocaleTimeString());
    expect(older).not.toBe(new Date(daysAgo).toLocaleTimeString());
    expect(older).toMatch(/31/); // the day-of-month, however the locale orders it
  });

  it('AND THE YEAR once it is not this year — the store keeps 500 runs and never expires them', () => {
    // Without it, a run from last December reads exactly like one from a
    // fortnight ago: the failure this whole helper exists to prevent, one year
    // out, on precisely the oldest runs the cue is for.
    const now = new Date(2027, 8, 3, 12, 0, 0).getTime();
    const lastYear = new Date(2026, 7, 31, 9, 30, 0).getTime();
    const thisYear = new Date(2027, 7, 31, 9, 30, 0).getTime();
    expect(formatRunWhen(lastYear, now)).toMatch(/2026/);
    expect(formatRunWhen(thisYear, now)).not.toMatch(/2027/); // no noise in the common case
    expect(formatRunWhen(lastYear, now)).not.toBe(formatRunWhen(thisYear, now));
  });

  it('a bad timestamp says so rather than printing "Invalid Date"', () => {
    expect(formatRunWhen(Number.NaN)).toBe('an unknown time');
    // Finite but outside the Date range — isFinite alone lets this through, and
    // run history is JSON-parsed from localStorage with no validation.
    expect(formatRunWhen(1e16)).toBe('an unknown time');
    expect(formatRunWhenProse(1e16)).toBe('at an unknown time');
  });

  it('the prose form carries its own preposition and drops the seconds', () => {
    // "Flown 10:42:11 AM" was missing a word on the branch EVERY fresh report
    // uses, and seconds read as machine output in a sentence.
    const now = new Date(2026, 8, 3, 12, 0, 0).getTime();
    const sameDay = new Date(2026, 8, 3, 10, 42, 11).getTime();
    const other = new Date(2026, 7, 31, 10, 42, 11).getTime();
    expect(formatRunWhenProse(sameDay, now)).toMatch(/^today at /);
    expect(formatRunWhenProse(sameDay, now)).not.toMatch(/:11/); // no seconds
    expect(formatRunWhenProse(other, now)).toMatch(/^on /);
    expect(formatRunWhenProse(other, now)).toMatch(/31/);
  });

  it('lists read as prose, not as an array', () => {
    expect(listAnd([])).toBe('');
    expect(listAnd(['the design'])).toBe('the design');
    expect(listAnd(['the design', 'the motor'])).toBe('the design and the motor');
    expect(listAnd(['a', 'b', 'c'])).toBe('a, b and c');
  });
});

/**
 * THE DROGUE BAND IS THREE TIERS, NOT TWO — the owner's ruling 2026-09-07:
 * *"keep the preferred drogue descent rate and opening shock rate at 70 ft/s.
 * 70-90 ft/s should get a yellow 'caution' type notification, and, above
 * 90 ft/s would be in the red warning area."*
 *
 * Before this, one sentence covered everything over 70 and it was the same
 * weight whether the drogue was 1 ft/s over or 40 — which is the report crying
 * wolf on the common case and under-reporting the dangerous one.
 */
describe('the drogue band and opening shock have a caution tier (v0.114)', () => {
  const FT_S = 0.3048;
  const buildAt = (drogueRate: number) => buildSimRun({
    result: dualDeployResult(drogueRate, 5), info, motor,
    meta: { label: 'J350-auto', manufacturer: 'AT' },
    launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
  });
  /** The comment about descent under the drogue, with its level. */
  const drogueLine = (run: SimRun) => {
    const parts = run.comments.split(' | ');
    const i = parts.findIndex((c) => c.startsWith('Descent under'));
    return i < 0 ? null : { text: parts[i]!, level: run.commentLevels?.[i] };
  };

  it('says nothing at all inside the preferred band', () => {
    // 60 ft/s is the panel's own target.
    expect(drogueLine(buildAt(60 * FT_S))).toBeNull();
  });

  it('70-90 ft/s is a CAUTION and says it is in the caution band', () => {
    const line = drogueLine(buildAt(80 * FT_S))!;
    expect(line.level).toBe('caution');
    expect(line.text).toContain('above the preferred 21.3 m/s (70 ft/s), in the caution band up to 27.4 m/s (90 ft/s).');
    // One vocabulary with the Recovery sizing panel (audit 2026-09-22): 70-90
    // used to be "still inside the accepted band" here while the panel called
    // 70 "the accepted" band — the app contradicting itself on one threshold.
    expect(line.text).not.toContain('accepted');
    // Eric's own rocket sat here at ~90 ft/s and got the same sentence a
    // genuinely dangerous descent got.
  });

  it('above 90 ft/s is a WARNING', () => {
    const line = drogueLine(buildAt(100 * FT_S))!;
    expect(line.level).toBe('warning');
    expect(line.text).toContain('past the 27.4 m/s (90 ft/s) limit');
  });

  it('the two thresholds are 70 and 90 ft/s exactly, and 70 is unchanged', () => {
    expect(SAFETY.maxDrogueDescentRate / FT_S).toBeCloseTo(70, 1);
    expect(SAFETY.warnDrogueDescentRate / FT_S).toBeCloseTo(90, 6);
    // The opening-shock pair moves WITH the drogue pair, deliberately: a drogue
    // in the caution band drags the main's opening speed into it too, and one
    // surface calling that fine while the other calls it a failure would be the
    // app contradicting itself about a single event.
    expect(SAFETY.maxDeploymentVelocity).toBe(SAFETY.maxDrogueDescentRate);
    expect(SAFETY.warnDeploymentVelocity).toBe(SAFETY.warnDrogueDescentRate);
  });

  it('levels stay index-aligned with the comments they describe', () => {
    for (const rate of [60, 80, 100]) {
      const run = buildAt(rate * FT_S);
      expect(commentLevelsAlign(run), `${rate} ft/s`).toBe(true);
      // The alignment only holds while no comment contains the separator.
      for (const c of run.comments.split(' | ')) expect(c).not.toContain(' | ');
    }
  });

  it('a run saved before v0.114 has no levels and is still valid', () => {
    // commentLevels is optional precisely so five hundred stored flights do not
    // have to carry it; the renderer falls back to plain.
    const old: Pick<SimRun, 'comments' | 'commentLevels'> = { comments: 'a | b | c' };
    expect(commentLevelsAlign(old)).toBe(true);
    expect(commentsOf(old).map((c) => c.level)).toEqual(['info', 'info', 'info']);
  });

  /**
   * A NAME FROM THE DESIGN FILE CANNOT SHIFT THE LEVELS (audit 2026-09-22).
   *
   * Comments quote device names, and the comments are joined on " | " and
   * split back on it. A drogue named "Drogue | 36in" split into two, so every
   * later level moved down one: the under-stable warning rendered plain — a
   * flight-safety failure without its red — while the line before it took it.
   */
  const underStableWithName = (device: string) => {
    const result = dualDeployResult(100 * FT_S, 5);
    result.events = result.events.map((e) => (e.source === 'Drogue' ? { ...e, source: device } : e));
    // The launch margin is read off the flight series at rod clear.
    result.series.stability = result.series.time.map(() => 0.4);
    return buildSimRun({
      result, info, motor,
      meta: { label: 'J350-auto', manufacturer: 'AT' },
      launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
    });
  };

  it('a device named with the separator keeps every level on its own comment', () => {
    for (const device of ['Drogue | 36in', 'Drogue |', '| Drogue', 'A|B']) {
      const run = underStableWithName(device);
      expect(commentLevelsAlign(run), device).toBe(true);
      const lines = commentsOf(run);
      const stab = lines.find((c) => c.text.startsWith('Static margin'))!;
      expect(stab, device).toEqual({ text: 'Static margin 0.40 cal — under-stable.', level: 'warning' });
      // The drogue's own line keeps its level too, with the name's bar folded.
      const drogue = lines.find((c) => c.text.startsWith('Descent under'))!;
      expect(drogue.level, device).toBe('warning');
      expect(drogue.text, device).toContain(device.replace(/\|/g, '/'));
      expect(run.comments, device).not.toMatch(/\|(?! )|(?<! )\|/);
    }
  });

  it('a stored run whose name already split renders plain, never shifted', () => {
    // Saved before the fix: three comments, three levels, and a separator
    // inside the first one's device name — four pieces.
    const stale: Pick<SimRun, 'comments' | 'commentLevels'> = {
      comments: 'Descent under Drogue | 36in is fast. | Flown delay 6s vs optimal 4.0s. | Static margin 0.40 cal — under-stable.',
      commentLevels: ['warning', 'info', 'warning'],
    };
    expect(commentLevelsAlign(stale)).toBe(false);
    const lines = commentsOf(stale);
    expect(lines).toHaveLength(4);
    // Indexing the levels anyway would put 'info' on the static-margin line's
    // neighbour and nothing on the line itself; plain is honest, shifted is not.
    expect(lines.map((c) => c.level)).toEqual(['info', 'info', 'info', 'info']);
  });
});

describe('dual deployment attribution', () => {
  const build = (drogueRate: number, landRate: number) => buildSimRun({
    result: dualDeployResult(drogueRate, landRate), info, motor,
    meta: { label: 'J350-auto', manufacturer: 'AT' },
    launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
  });

  describe('WIND IS NOT A DESCENT RATE (2026-09-03c, v0.100)', () => {
    // The defect: the kernel's velocity series is speed over the GROUND, which
    // under canopy carries the full horizontal wind drift, and the report used
    // it as the descent rate and judged it against a limit whose own name says
    // descent. Measured in the real kernel on the owner's own file — same
    // rocket, same canopy, only the wind changed: 0 m/s → 3.385 m/s reported,
    // 3 → 4.523, 5 → 6.038, exact quadrature with √(v_z² + w²).
    //
    // Severity: at 5 m/s of wind the 20 ft/s landing test could only be passed
    // by a rocket descending under 11.4 ft/s — so every correctly sized main
    // failed it in wind, worst on the slowest and safest canopies.
    const WIND = 5;
    const withWind = (landRate: number) => buildSimRun({
      result: dualDeployResult(19.5, landRate, WIND), info, motor,
      meta: { label: 'J350-auto', manufacturer: 'AT' },
      launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
    });

    it('reports the VERTICAL rate, and the ground speed separately', () => {
      const run = withWind(4); // 4 m/s down in a 5 m/s wind → 6.4 over the ground
      const main = run.deployments[1]!;
      expect(main.descentRate).toBeCloseTo(4, 2);
      expect(main.groundSpeed).toBeCloseTo(Math.hypot(4, WIND), 2);
      expect(run.landingRate).toBeCloseTo(4, 2);
    });

    it('a good landing in wind PASSES — the case that failed every main', () => {
      // 4 m/s descent is well inside the 6.1 m/s limit; √(4²+5²) = 6.40 is not.
      const run = withWind(4);
      expect(run.landingRate! <= SAFETY.maxLandingRate).toBe(true);
      expect(run.safeLandingRate).toBe(true);
      expect(run.deployments[1]!.descentOk).toBe(true);
      expect(run.comments ?? '').not.toMatch(/landing target/);
    });

    it('a genuinely too-fast landing still fails, and the sentence reconciles both figures', () => {
      const run = withWind(8); // 8 m/s down — really is too fast
      expect(run.safeLandingRate).toBe(false);
      const said = run.comments ?? '';
      expect(said).toMatch(/8 m\/s \(26 ft\/s\) of descent/);
      expect(said).toMatch(/over the ground/); // so the two numbers cannot look contradictory
    });

    it('the drogue band is judged on descent too', () => {
      // 19.5 m/s down is inside the 21.34 m/s drogue band; √(19.5²+5²) = 20.13
      // also is, so use a rate where the wind is what would tip it over.
      const run = buildSimRun({
        result: dualDeployResult(21, 4, 8), info, motor,
        meta: { label: 'J350-auto', manufacturer: 'AT' },
        launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
      });
      const drogue = run.deployments[0]!;
      expect(drogue.descentRate).toBeCloseTo(21, 1);          // inside the band
      expect(drogue.groundSpeed).toBeCloseTo(Math.hypot(21, 8), 1); // 22.5 — outside it
      expect(drogue.descentOk).toBe(true);
    });

    it('still-air flights are unchanged', () => {
      const run = buildSimRun({
        result: dualDeployResult(19.5, 5.5, 0), info, motor,
        meta: { label: 'J350-auto', manufacturer: 'AT' },
        launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
      });
      expect(run.landingRate).toBeCloseTo(5.5, 2);
      expect(run.deployments[1]!.groundSpeed).toBeCloseTo(5.5, 2);
      expect(run.comments ?? '').not.toMatch(/over the ground/);
    });
  });

  describe('DEVICES THAT OPEN TOGETHER ARE ONE STAGE (@atestani, 2026-10-09, v0.171)', () => {
    // His LEM-1 flew two identical chutes on one event, both at 10.457 s. Every
    // deployment used to be its own step, so the first became a "drogue" whose
    // descent was read at its own opening instant — the free-fall speed, 64 m/s
    // (210 ft/s), flagged "drogue descent too fast" — and the report named one
    // canopy as the landing device on a rocket that came down under both.
    const T_MAIN = 30;
    const withDevices = (drogueRate: number, landRate: number,
      devices: { time: number; source: string; sourceId?: string }[]) => {
      const result = dualDeployResult(drogueRate, landRate);
      result.events = result.events.filter((e) => e.type !== 'RECOVERY_DEVICE_DEPLOYMENT');
      const ground = result.events.findIndex((e) => e.type === 'GROUND_HIT');
      result.events.splice(ground, 0,
        ...devices.map((d) => ({ type: 'RECOVERY_DEVICE_DEPLOYMENT' as const, ...d })));
      return buildSimRun({
        result, info, motor, meta: { label: 'J350-auto', manufacturer: 'AT' },
        launch: DEFAULT_CONDITIONS, rocketName: 'Cluster', execMs: 1,
      });
    };

    it('W3C r2 preserves device IDs when reporting the last opening group below apogee', () => {
      const run = withDevices(64, 7, [
        { time: T_MAIN - 1, source: 'Parachute', sourceId: 'lower' },
        { time: T_MAIN, source: 'Parachute', sourceId: 'delayed-higher' },
        { time: T_MAIN + 0.1, source: 'Parachute', sourceId: 'companion' },
      ]);
      expect(run.deployments.map(d => [d.sourceId, d.isLanding])).toEqual([
        ['lower', false], ['delayed-higher', true], ['companion', true],
      ]);
    });

    it('two chutes on one event are BOTH landing devices, each with the landing descent', () => {
      const run = withDevices(64, 7, [
        { time: T_MAIN, source: 'Parachute' }, { time: T_MAIN, source: 'Parachute (copy)' }]);
      expect(run.deployments.map((d) => d.isLanding)).toEqual([true, true]);
      for (const d of run.deployments) {
        expect(d.descentRate).toBeCloseTo(7, 2);
        expect(d.descentOk).toBe(false); // 23 ft/s really is over the 20 ft/s target
      }
      expect(run.deployments.map(d => d.role)).toEqual(['main', 'main']);
      expect(run.comments ?? '').not.toMatch(/Drogue role|for a drogue/i);
      expect(run.landingRate).toBeCloseTo(7, 2);
    });

    it('says each sentence ONCE, naming both devices', () => {
      const said = commentsOf(withDevices(64, 7, [
        { time: T_MAIN, source: 'Parachute' }, { time: T_MAIN, source: 'Parachute (copy)' }]));
      const landing = said.filter((c) => c.text.startsWith('Landing under'));
      expect(landing).toHaveLength(1);
      expect(landing[0]!.text.startsWith('Landing under Parachute and Parachute (copy) at 7 m/s (23 ft/s)')).toBe(true);
      const opening = said.filter((c) => / opens? at /.test(c.text));
      expect(opening).toHaveLength(1);
      expect(opening[0]!.text.startsWith('Parachute and Parachute (copy) open at 64 m/s (210 ft/s)')).toBe(true);
    });

    it('two canopies with the same name are counted, not repeated', () => {
      // His OR file: both chutes are desktop OR's default "Parachute".
      const said = commentsOf(withDevices(64, 7, [
        { time: T_MAIN, source: 'Parachute' }, { time: T_MAIN, source: 'Parachute' }]));
      const landing = said.filter((c) => c.text.startsWith('Landing under'));
      expect(landing).toHaveLength(1);
      expect(landing[0]!.text.startsWith('Landing under Parachute (×2) at 7 m/s (23 ft/s)')).toBe(true);
    });

    it('a drogue then a cluster of mains: one drogue stage, two landing devices', () => {
      const run = withDevices(19.5, 5, [
        { time: 7, source: 'Drogue' },
        { time: T_MAIN, source: 'Main A' }, { time: T_MAIN, source: 'Main B' }]);
      const [drogue, a, b] = run.deployments;
      expect(drogue!.isLanding).toBe(false);
      // Read just before the CLUSTER opens, as a single main always was.
      expect(drogue!.descentRate).toBeCloseTo(19.5, 1);
      for (const m of [a!, b!]) {
        expect(m.isLanding).toBe(true);
        expect(m.descentRate).toBeCloseTo(5, 2);
        // Opening on the drogue's descent, not its ground speed — for both.
        expect(m.velocityAtDeployment).toBeCloseTo(19.5, 1);
      }
    });

    it('devices a fraction of a second apart are still one stage', () => {
      const run = withDevices(64, 7, [
        { time: T_MAIN, source: 'A' }, { time: T_MAIN + 0.1, source: 'B' }]);
      expect(run.deployments.map((d) => d.isLanding)).toEqual([true, true]);
    });

    it('a sequence of single devices is unchanged', () => {
      const run = withDevices(19.5, 5, [{ time: 7, source: 'Drogue' }, { time: T_MAIN, source: 'Main' }]);
      expect(run.deployments.map((d) => d.isLanding)).toEqual([false, true]);
      expect(run.deployments[0]!.descentRate).toBeCloseTo(19.5, 1);
    });
  });

  describe('the Cd each device flew (2026-09-03b)', () => {
    const sameNamedChutes = engineTree({ components: [{ type: 'stage', id: 'stage', children: [
      { type: 'parachute', id: 'd', name: 'Parachute', cd: 1.3, diameter: 0.6 },
      { type: 'parachute', id: 'm', name: 'Parachute', cd: 2.2, diameter: 1.2 },
    ] }] } as RocketTree);

    it('joins same-named deployment events by their source IDs', () => {
      const result = dualDeployResult(19.5, 5);
      result.events = result.events.map(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT'
        ? { ...e, source: 'Parachute', sourceId: e.source === 'Main' ? 'm' : 'd' } : e);
      const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
        flownRecovery: flownRecoveryDevices(sameNamedChutes) });
      expect(run.deployments.map(d => [d.cd, d.diameter])).toEqual([[1.3, 0.6], [2.2, 1.2]]);
    });

    it('explains a shared-name Cd only when the deployment lacks a source ID', () => {
      const result = dualDeployResult(19.5, 5);
      result.events = result.events.map(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT'
        ? { ...e, source: 'Parachute', sourceId: e.source === 'Main' ? 'm' : undefined } : e);
      const split = { type: 'STAGE_SEPARATION', time: 3, sourceId: 'booster' };
      result.branches = [
        { name: 'Sustainer', series: result.series, events: [...result.events, split] },
        { name: 'Booster', series: result.series, events: [split,
          { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 7, source: 'Parachute' },
          { type: 'GROUND_HIT', time: 100 },
        ] },
      ];
      const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
        flownRecovery: flownRecoveryDevices(sameNamedChutes) });
      expect(run.deployments[0]).toMatchObject({ cd: null, cdUnavailableReason: 'shared-name' });
      expect(run.deployments[1]).toMatchObject({ cd: 2.2 });
      expect(run.deployments[1]?.cdUnavailableReason).toBeUndefined();
      expect(run.branches?.[0]?.deployments[0]).toMatchObject({ cd: null, cdUnavailableReason: 'shared-name' });
    });

    it('names a fitted late main and cautions even if the earlier canopy opens and lands gently', () => {
      const result = dualDeployResult(19.5, 5);
      result.events = result.events.map(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT'
        ? e.source === 'Main' ? { ...e, time: 91, sourceId: 'm' } : { ...e, sourceId: 'd' } : e)
        .sort((a, b) => a.time - b.time);
      const tree = structuredClone(sameNamedChutes);
      tree.components[0]!.children![1]!.name = 'Main';
      const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
        flownRecovery: flownRecoveryDevices(tree) });
      expect(run.deployments).toHaveLength(1);
      expect(run.deployments[0]).toMatchObject({ openingOk: true, isLanding: true });
      expect(run.safeLandingRate).toBe(true);
      expect(deploymentVerdict(run)).toBe('caution');
      expect(commentsOf(run)).toContainEqual(expect.objectContaining({ level: 'caution', text: expect.stringContaining('“Main” did not open in flight') }));
    });

    it('r2 grades a landed booster’s fitted devices using its own stage and touchdown', () => {
      const result = dualDeployResult(19.5, 5);
      result.events = result.events.map(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT'
        ? { ...e, source: 'Parachute', sourceId: e.source === 'Main' ? 'm' : 'd' } : e);
      const split = { type: 'STAGE_SEPARATION', time: 3, sourceId: 'booster' };
      const booster = { name: 'Booster', series: result.series, events: [split,
        { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 7, source: 'Booster drogue', sourceId: 'bd' },
        { type: 'GROUND_HIT', time: 29.8 },
        { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 30, source: 'Booster main', sourceId: 'bm' },
      ] };
      result.events = [...result.events, split];
      result.branches = [{ name: 'Sustainer', series: result.series, events: result.events }, booster];
      const tree: RocketTree = { components: [...sameNamedChutes.components,
        { type: 'stage', id: 'booster', children: [
          { type: 'parachute', id: 'bd', name: 'Booster drogue' },
          { type: 'parachute', id: 'bm', name: 'Booster main', deployEvent: 'altitude' },
          { type: 'parachute', id: 'backup', name: 'Booster backup', deployEvent: 'never' },
        ] },
      ] };
      const report = () => buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
        advisoryTree: tree, flownRecovery: flownRecoveryDevices(tree) });
      const landed = report();
      expect(landed.branches?.[0]?.deployments.map(d => d.device)).toEqual(['Booster drogue']);
      expect(landed.missedRecoveryDeployment).toBe(true);
      expect(deploymentVerdict(landed)).toBe('caution');
      expect(commentsOf(landed).filter(c => c.text.includes('did not open in flight'))).toEqual([
        expect.objectContaining({ level: 'caution', text: expect.stringContaining('Booster: “Booster main” did not open in flight') }),
      ]);
      booster.events = booster.events.filter(e => e.type !== 'GROUND_HIT' && e.sourceId !== 'bm');
      expect(report().missedRecoveryDeployment).toBeUndefined();
    });

    it.each(['never', 'NEVER'])('r2 omits the missed opening caution for a device set to %s', deployEvent => {
      const result = dualDeployResult(19.5, 5);
      result.events = result.events.filter(e => e.source !== 'Main').map(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT'
        ? { ...e, sourceId: 'd' } : e);
      const tree = structuredClone(sameNamedChutes);
      Object.assign(tree.components[0]!.children![1]!, { name: 'Disabled backup', deployEvent });
      const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
        flownRecovery: flownRecoveryDevices(tree) });
      expect(deploymentVerdict(run)).toBe(true);
      expect(run.missedRecoveryDeployment).toBeUndefined();
      expect(run.comments).not.toContain('Disabled backup');
    });

    it('r2 writes the unresolved motor caution into the final flight comments', () => {
      const run = buildSimRun({ result: dualDeployResult(19.5, 5), info, motor, launch: DEFAULT_CONDITIONS,
        rocketName: 'DD', execMs: 1, unresolvedMotors: ['Z999'] });
      expect(commentsOf(run)).toContainEqual(expect.objectContaining({ level: 'caution',
        text: expect.stringContaining('Unresolved motors were left out of this flight (“Z999”)') }));
    });

    // The descent verdict rests entirely on this number, and until v0.099 the
    // report named the device but never the figure — which cost two round trips
    // with the owner in one day, both of the form "which Cd did that run use?".
    const withCd = (landRate: number) => buildSimRun({
      result: dualDeployResult(19.5, landRate), info, motor,
      meta: { label: 'J350-auto', manufacturer: 'AT' },
      launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
      flownRecovery: [
        { name: 'Drogue', cd: 1.44, cdNominal: 1.5, diameter: 0.6096, spillHoleDiameter: 0.12192 },
        { name: 'Main', cd: 2.2, cdNominal: 2.2, diameter: 2.1336, spillHoleDiameter: null },
      ],
    });

    it('attaches the flown coefficient to the right device', () => {
      const [drogue, main] = withCd(5.5).deployments;
      expect(drogue!.cd).toBe(1.44);
      expect(drogue!.cdNominal).toBe(1.5);
      expect(drogue!.spillHoleDiameter).toBeCloseTo(0.12192, 9);
      expect(main!.cd).toBe(2.2);
      expect(main!.spillHoleDiameter).toBeNull();
    });

    it('names the coefficient in the landing-too-fast sentence itself', () => {
      // "Landing too fast" is the app's strongest claim about a design; the
      // number it rests on belongs in the sentence, not only in a table.
      const said = withCd(9.0).comments ?? ''; // 29.5 ft/s — over the 20 ft/s target
      expect(said, 'no landing comment produced').toMatch(/Landing under/);
      expect(said).toMatch(/drag coefficient of 2\.20/);
    });

    /**
     * A canopy with NOTHING typed flies the kernel's automatic 0.80, and the
     * report used to print a dash for it while the landing verdict rested on
     * that very number — 46 % of the catalogue canopies (217 of 473) carry no
     * coefficient at all. The flown value is now resolved and LABELLED.
     */
    it('names the automatic coefficient, and says it was automatic', () => {
      const run = buildSimRun({
        result: dualDeployResult(19.5, 9.0), info, motor,
        meta: { label: 'J350-auto', manufacturer: 'AT' },
        launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
        flownRecovery: [
          { name: 'Drogue', cd: 0.8, cdNominal: 0.8, cdAutomatic: true, diameter: 0.6096, spillHoleDiameter: null },
          { name: 'Main', cd: 0.8, cdNominal: 0.8, cdAutomatic: true, diameter: 2.1336, spillHoleDiameter: null },
        ],
      });
      const [drogue] = run.deployments;
      expect(drogue!.cd).toBe(0.8);
      expect(drogue!.cdAutomatic).toBe(true);
      const said = run.comments ?? '';
      expect(said).toMatch(/drag coefficient of 0\.80, the automatic value for a canopy with none typed/);
    });

    it('does NOT call a typed coefficient automatic', () => {
      const said = withCd(9.0).comments ?? '';
      expect(said).toMatch(/drag coefficient of 2\.20/);
      expect(said).not.toMatch(/automatic value/);
    });

    it('S4a-b6 names the automatic streamer coefficient in the deployment and landing report', () => {
      const streamer: ComponentNode = { type: 'streamer', name: 'Main' };
      const run = buildSimRun({
        result: dualDeployResult(19.5, 9), info, motor,
        launch: DEFAULT_CONDITIONS, rocketName: 'Streamer recovery', execMs: 1,
        flownRecovery: flownRecoveryDevices({ components: [streamer] }),
      });
      expect(run.deployments[1]).toMatchObject({ device: 'Main', cd: expect.closeTo(0.089, 3), cdAutomatic: true });
      expect(run.comments).toMatch(/drag coefficient of 0\.09, calculated from the streamer’s strip length and material/);
    });

    it('reports the Cd of a device whose name is also a prototype key', () => {
      // Audit 2026-09-22: in flownRecoveryDevices a chute called `constructor`
      // found Object already in the plain-object table, was taken for a
      // duplicate name and deleted, and the report lost its Cd and diameter.
      const tree = {
        name: 'r',
        components: [{
          type: 'stage', id: 's1',
          children: [{
            type: 'bodytube', id: 'b1', length: 0.3, outerRadius: 0.02,
            children: [{ type: 'parachute', id: 'p1', name: 'constructor', diameter: 0.6, cd: 1.5 }],
          }],
        }],
      } as unknown as RocketTree;
      const result = dualDeployResult(19.5, 5.5);
      result.events = result.events.map((e) => (e.source === 'Main' ? { ...e, source: 'constructor' } : e));
      const run = buildSimRun({
        result, info, motor, meta: { label: 'J350-auto', manufacturer: 'AT' },
        launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
        flownRecovery: flownRecoveryDevices(engineTree(tree)),
      });
      const dev = run.deployments.find((d) => d.device === 'constructor')!;
      expect(dev.cd).toBe(1.5);
      expect(dev.diameter).toBe(0.6);
    });

    it('a run carrying no coefficients still reports cleanly (runs stored before v0.099)', () => {
      const [drogue, main] = build(19.5, 5.5).deployments;
      expect(drogue!.cd).toBeNull();
      expect(main!.cd).toBeNull();
      expect(main!.cdNominal).toBeNull();
      const said = build(19.5, 9.0).comments ?? '';
      expect(said).toMatch(/Landing under/);
      expect(said).not.toMatch(/drag coefficient/);
    });
  });

  it('reports each device with its own numbers', () => {
    const run = build(19.5, 5.5); // 64 ft/s drogue, 18 ft/s landing — all good
    expect(run.deployments).toHaveLength(2);
    const [drogue, main] = run.deployments;
    expect(drogue!.device).toBe('Drogue');
    expect(drogue!.isLanding).toBe(false);
    expect(drogue!.velocityAtDeployment).toBeCloseTo(2, 1); // opens at apogee
    expect(drogue!.descentRate).toBeCloseTo(19.5, 1);
    expect(drogue!.descentOk).toBe(true); // 64 ft/s within the 70 ft/s band
    expect(main!.device).toBe('Main');
    expect(main!.isLanding).toBe(true);
    expect(main!.velocityAtDeployment).toBeCloseTo(19.5, 1);
    expect(main!.openingOk).toBe(true); // opening under drogue speed is normal
    expect(main!.descentRate).toBeCloseTo(5.5, 1);
    expect(run.safeDeployment).toBe(true);
    expect(run.safeLandingRate).toBe(true); // 18 ft/s ≤ 20 ft/s
  });

  it('names the offending device when a threshold is broken', () => {
    const run = build(26, 8); // 85 ft/s under drogue, 26 ft/s landing
    const [drogue, main] = run.deployments;
    expect(drogue!.descentOk).toBe(false);
    expect(main!.openingOk).toBe('caution'); // opens between 70 and 90 ft/s
    expect(main!.descentOk).toBe(false); // lands too fast
    expect(run.safeDeployment).toBe('caution');
    expect(run.safeLandingRate).toBe(false);
    expect(run.comments).toMatch(/Descent under Drogue/);
    expect(run.comments).toMatch(/Main opens at/);
    expect(run.comments).toMatch(/Landing under Main/);
  });

  it('a main opening under a healthy drogue does NOT trip the hard-opening flag', () => {
    const run = build(20.5, 5.5); // 67 ft/s — inside the preferred band
    expect(run.deployments[1]!.openingOk).toBe(true);
    expect(run.safeDeployment).toBe(true);
    expect(run.comments).not.toMatch(/hard opening/);
  });
});

describe('landing drift & max roll rate (symbol-keyed series)', () => {
  /** fakeResult's series plus the lateral/roll symbol keys the engine emits. */
  function withSymbols(over: Partial<Record<string, (number | null)[]>> = {}): FlightSeries {
    const s = fakeResult().series;
    // Rocket drifts east: lands 25 m out on compass bearing 90° (π/2).
    s['Pl'] = [0, 0.1, 2, 8, 20, 24, 25];
    s['θl'] = [null, 1.5707963, 1.5707963, 1.5707963, 1.5707963, 1.5707963, 1.5707963];
    s['Px'] = [0, 0.1, 2, 8, 20, 24, 25];
    s['Py'] = [0, 0, 0, 0, 0, 0, 0];
    s['dΦ'] = [0, 0.1, -0.5, 0.3, null, 0.2, 0];
    for (const [k, v] of Object.entries(over)) {
      if (v === undefined) delete s[k]; else s[k] = v;
    }
    return s;
  }

  it('distance = last finite Pl sample; bearing from θl (the kernel compass bearing)', () => {
    // θl is atan2(x, y) with 0 = north (SimulationStatus.storeData) — already
    // a compass bearing, so it converts to degrees directly.
    const d = extractLandingDrift(withSymbols({ 'Pl': [0, 5, 25, null, null, null, null] }));
    expect(d.distanceM).toBe(25); // trailing nulls (NaN on the wire) skipped
    expect(d.bearingDeg).toBeCloseTo(90, 3);
  });

  it('falls back to atan2(Px, Py) when θl is absent', () => {
    const d = extractLandingDrift(withSymbols({ 'θl': undefined }));
    expect(d.bearingDeg).toBeCloseTo(90, 3); // due east: x=25, y=0
    const north = extractLandingDrift(withSymbols({
      'θl': undefined, 'Px': [0, 0, 0, 0, 0, 0, 0], 'Py': [0, 1, 2, 3, 4, 5, 6],
    }));
    expect(north.bearingDeg).toBeCloseTo(0, 3);
  });

  it('old engine artifact (no symbol keys) → nulls, never a crash', () => {
    const d = extractLandingDrift(fakeResult().series);
    expect(d.distanceM).toBeNull();
    expect(d.bearingDeg).toBeNull();
    expect(extractMaxRollRate(fakeResult().series)).toBeNull();
  });

  it('max roll rate is the peak |dΦ|, nulls ignored', () => {
    expect(extractMaxRollRate(withSymbols())).toBeCloseTo(0.5);
    expect(extractMaxRollRate(withSymbols({ 'dΦ': [null, null] }))).toBeNull();
  });

  it.each([0, 0.03])('Dec21:BX-19 records cant from the flown tree (%s rad)', cant => {
    const run = buildSimRun({ result: fakeResult(), info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Roll', execMs: 1,
      advisoryTree: { components: [{ type: 'stage', children: [{ type: 'freeformfinset', cant }] }] } });
    expect(run.cantedFins).toBe(cant !== 0);
  });

  it('the noise floor separates integrator jitter from real roll', () => {
    // 0.01 rad/s ≈ 0.57 °/s: non-rolling sims report ~1e-10…1e-3 rad/s of
    // numerical drift; the slowest deliberate roll is orders of magnitude up.
    expect(ROLL_RATE_MEANINGFUL_RAD_S).toBeCloseTo(0.01);
    expect(1e-4).toBeLessThan(ROLL_RATE_MEANINGFUL_RAD_S);   // jitter → row hidden
    expect(0.5).toBeGreaterThan(ROLL_RATE_MEANINGFUL_RAD_S); // real roll → shown
  });

  it('buildSimRun carries drift/roll fields and warning evidence without session IDs', () => {
    const result = fakeResult();
    result.series = withSymbols();
    result.warnings = [
      { key: 'NO_RECOVERY_DEVICE', message: '[Warning.NO_RECOVERY_DEVICE]', priority: 'HIGH' },
      { key: 'HighSpeedDeployment', message: 'fallback', priority: 'HIGH',
        quantity: { kind: 'velocity', value: 30.48 }, sources: [{ id: 'chute', name: 'Main' }] },
      { key: 'LargeAOA', message: 'fallback', quantity: { kind: 'angle', value: Math.PI / 6 }, sources: [] },
    ];
    const run = buildSimRun({
      result, info, motor, meta: { label: 'C6-5' },
      launch: DEFAULT_CONDITIONS, rocketName: 'x', execMs: 1,
    });
    expect(run.landingDistanceM).toBe(25);
    expect(run.landingBearingDeg).toBeCloseTo(90, 3);
    expect(run.maxRollRateRadS).toBeCloseTo(0.5);
    expect(run.simWarnings).toEqual([
      { ...result.warnings[0], noRecoveryDescent: 'ballistic' },
      { ...result.warnings[1], sources: [{ name: 'Main' }] }, result.warnings[2],
    ]);
    expect(result.warnings[0]).not.toHaveProperty('noRecoveryDescent');
    expect(result.warnings[1]!.sources).toEqual([{ id: 'chute', name: 'Main' }]);
  });

  it('pre-warning engine artifact: simWarnings stays ABSENT (unknown ≠ flew clean)', () => {
    const run = buildSimRun({
      result: fakeResult(), info, motor, meta: { label: 'C6-5' },
      launch: DEFAULT_CONDITIONS, rocketName: 'x', execMs: 1,
    });
    expect('simWarnings' in run).toBe(false);
    expect(run.landingDistanceM).toBeNull();
    expect(run.landingBearingDeg).toBeNull();
    expect(run.maxRollRateRadS).toBeNull();
  });
});

describe('runsToCsv', () => {
  it('produces one header + one row with quoting', () => {
    const run = buildSimRun({
      result: fakeResult(), info, motor,
      meta: { label: 'C6-5', manufacturer: 'Estes' },
      launch: DEFAULT_CONDITIONS, rocketName: 'Bird, the "Big" one', execMs: 3,
    });
    const csv = runsToCsv([run]);
    const lines = csv.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('Max altitude (m)');
    expect(lines[0]).toContain('Optimal delay (s)');
    expect(lines[1]).toContain('"Bird, the ""Big"" one"');
    // Cell-count parity — split only on commas outside quoted cells.
    const cells = (s: string) => s.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).length;
    expect(cells(lines[1]!)).toBe(cells(lines[0]!));
  });

  it('serializes sim warnings, landing drift and roll rate — blank on old runs', () => {
    const result = fakeResult();
    result.series['Pl'] = result.series.time.map((_, i) => i * 10);
    result.series['θl'] = result.series.time.map(() => Math.PI / 2);
    result.series['dΦ'] = result.series.time.map(() => Math.PI); // 0.5 r/s
    result.warnings = [
      { key: 'NO_RECOVERY_DEVICE', message: '[Warning.NO_RECOVERY_DEVICE]', priority: 'HIGH' },
      { key: 'LargeAOA', message: '[Warning.LargeAOA.str1]', priority: 'NORMAL' },
    ];
    const run = buildSimRun({
      result, info, motor, meta: { label: 'C6-5' },
      launch: DEFAULT_CONDITIONS, rocketName: 'x', execMs: 1,
    });
    const [header, row] = runsToCsv([run]).split('\n');
    const cells = (s: string) => s.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
    const hc = cells(header!);
    const rc = cells(row!);
    expect(rc[hc.indexOf('Sim warnings')]).toBe('NO_RECOVERY_DEVICE; LargeAOA');
    expect(rc[hc.indexOf('Landing distance (m)')]).toBe('60'); // last Pl sample
    expect(rc[hc.indexOf('Landing bearing (deg from N)')]).toBe('90');
    expect(rc[hc.indexOf('Max roll rate (r/s)')]).toBe('0.5'); // π rad/s = ½ rev/s

    // A run stored before these fields existed: cells empty, no crash.
    const old = buildSimRun({
      result: fakeResult(), info, motor, meta: { label: 'C6-5' },
      launch: DEFAULT_CONDITIONS, rocketName: 'x', execMs: 1,
    });
    delete old.simWarnings;
    delete (old as Partial<typeof old>).landingDistanceM;
    delete (old as Partial<typeof old>).maxRollRateRadS;
    const [h2, r2] = runsToCsv([old]).split('\n');
    expect(r2!.length).toBeGreaterThan(0);
    expect(cells(r2!).length).toBe(cells(h2!).length);
    expect(cells(r2!)[cells(h2!).indexOf('Sim warnings')]).toBe('');
  });

  it('keeps the "Flight config" column trailing (Stage B) — blank on runs without one', () => {
    const cells = (s: string) => s.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
    const run = buildSimRun({
      result: fakeResult(), info, motor, meta: { label: 'C6-5' },
      launch: DEFAULT_CONDITIONS, rocketName: 'x', execMs: 1,
      flightConfig: 'Club field C6',
    });
    const [header, row] = runsToCsv([run]).split('\n');
    const hc = cells(header!);
    // Trailing on purpose: existing spreadsheet imports keep their columns.
    // Existing columns keep their positions; rail and load columns follow.
    const configAt = hc.indexOf('Flight config');
    expect(hc[configAt - 1]).toBe('Comments');
    expect(hc[configAt + 1]).toMatch(/^Density altitude/);
    expect(hc[configAt + 2]).toBe('Winds aloft (levels)');
    expect(hc[configAt + 3]).toBe('Rail for 15.0 m/s (m)');
    expect(hc[configAt + 4]).toBe('Max dynamic pressure (Pa)');
    expect(hc.slice(74, -4)).toEqual(['Hybrid band upper (Mach)', 'Travel for 15.0 m/s (m)', 'Overrides', 'Status', 'Wind gust setting at pad (m/s)', 'Batch candidate mount', 'Batch other mounts', 'Motor count scope', 'Guide-exit value sources', 'Deployment velocity source', 'Reported motor', 'First booster branch', 'All booster landings OK', 'Motor ID', 'Mount path', 'Mount composition', 'Design fingerprint', 'Weather place', 'A barometric altimeter would read (m)', 'Launch guide length (m)', 'Wind profile', 'App version', 'Group delays (s)']);
    expect(cells(row!).slice(76, 82)).toEqual(['not recorded', 'Unknown', '0', '', '', 'scope unknown']);
    expect(cells(row!)[hc.indexOf('Flight config')]).toBe('Club field C6');
    // A run stored before the field existed exports an empty configuration cell.
    const old = buildSimRun({
      result: fakeResult(), info, motor, meta: { label: 'C6-5' },
      launch: DEFAULT_CONDITIONS, rocketName: 'x', execMs: 1,
    });
    expect('flightConfig' in old).toBe(false);
    const [h2, r2] = runsToCsv([old]).split('\n');
    expect(cells(r2!)[cells(h2!).indexOf('Flight config')]).toBe('');
  });
});

describe('the launch stability rows are labelled with the instant they belong to', () => {
  it('names the launch guide exit, not "launch", in the CSV header', () => {
    const run = buildSimRun({
      result: fakeResult(), info, motor, meta: { label: 'C6-5' },
      launch: DEFAULT_CONDITIONS, rocketName: 'Fixture', execMs: 1,
    });
    const header = runsToCsv([run]);
    expect(header).toContain('CG at launch guide exit');
    expect(header).toContain('CP at launch guide exit');
    expect(header).toContain('Static margin at launch guide exit');
    expect(header).toContain('Angle of attack at launch guide exit (deg)');
    expect(header).toContain('Time to launch guide exit');
    expect(header).toContain('Velocity at launch guide exit');
    // "Launch mass" IS a t=0 quantity and keeps its name.
    expect(header).toContain('Launch mass');
  });
});

describe('the launch stability rows all come from one instant', () => {
  /**
   * The kernel refuses to record CP or stability until the rod is cleared
   * (AbstractSimulationStepper: `if (status.isLaunchRodCleared() && null != forces)`),
   * so cpLocation/stability carry a null prefix that cgLocation does not. Reading
   * each with its own "first finite" scan pairs sample 0's CG with sample 1's CP,
   * and the panel then contradicts its own arithmetic.
   */
  function rodClearedAtSampleOne(): FlightResult {
    const r = fakeResult();
    r.series.cgLocation = [0.26, 0.25, 0.25, 0.25, 0.25, 0.25, 0.25];
    r.series.cpLocation = [null as unknown as number, 0.29, 0.29, 0.29, 0.29, 0.29, 0.29];
    // The margin AT the rod-clear sample, exactly as the kernel would record it.
    const cal = (0.29 - 0.25) / info.refDiameter;
    r.series.stability = [null as unknown as number, cal, cal, cal, cal, cal, cal];
    return r;
  }

  const build = (result: FlightResult) => buildSimRun({
    result, info, motor, meta: { label: 'C6-5' },
    launch: DEFAULT_CONDITIONS, rocketName: 'Fixture', execMs: 1,
  });

  it('the two rows shown reproduce the margin row', () => {
    const run = build(rodClearedAtSampleOne());
    const fromTheRowsOnScreen = (run.launchCP! - run.launchCG!) / info.refDiameter;
    expect(fromTheRowsOnScreen).toBeCloseTo(run.launchStaticMarginCal!, 6);
  });

  it('takes the CG from the sample the CP came from, not from t=0', () => {
    const run = build(rodClearedAtSampleOne());
    expect(run.launchCG).toBeCloseTo(0.25, 12);
    expect(run.launchGuideDesignValues).toEqual([]);
  });

  it('reports the angle of attack at that same instant, which is why CP moved', () => {
    const r = rodClearedAtSampleOne();
    // 2.858 deg of crosswind AoA is what puts the flight CP forward of the
    // Design tab's zero-wind CP. Without the number on the panel the two
    // readings look like a contradiction — a tester reported exactly that.
    const aoa = (2.858 * Math.PI) / 180;
    r.series.aoa = [0, aoa, aoa, 0, 0, 0, 0];
    expect(build(r).rodExitAoa).toBeCloseTo(aoa, 12);
  });

  it('still falls back to the static analysis when the whole series is null', () => {
    const r = fakeResult();
    const nulls = r.series.time.map(() => null as unknown as number);
    r.series.cgLocation = nulls; r.series.cpLocation = nulls; r.series.stability = nulls;
    const run = build(r);
    expect(run.launchCG).toBe(info.cg);
    expect(run.launchCP).toBe(info.cp);
    expect(run.launchStaticMarginCal).toBe(info.stabilityCalibers);
    expect(run).toHaveProperty('launchGuideDesignValues', ['cg', 'cp', 'stability']);
  });

  /**
   * THE FALLBACK IS THE FIGURE THE DESIGN PAGE SHOWS (audit 2026-09-30). With
   * no CP sample at all — the rocket never cleared the guide (NO_LIFTOFF) — the
   * design's static analysis stands in, and it stood in as the single plane at
   * theta = 0. On a one-fin rocket clocked 90 degrees that plane reads +1.696
   * cal where every design view shows the roll-swept -5.346 (both measured in
   * degenerateCp.test.ts): the stored run, its CSV and its verdict called an
   * under-stable rocket stable. And with no normal force at any roll angle the
   * CP and margin are artefacts — the design page says "no lift yet".
   */
  const neverCleared = (): FlightResult => {
    const r = fakeResult();
    const nulls = r.series.time.map(() => null as unknown as number);
    r.series.cpLocation = nulls; r.series.stability = nulls;
    return r;
  };

  it('S3a-b2 leaves a Batch abort without guide-exit values instead of using the installed loadout', () => {
    const result = neverCleared();
    result.events = [{ type: 'SIM_ABORT', time: 2, cause: 'NO_LIFTOFF' }];
    const run = buildSimRun({ result, info, motor, batch: true,
      launch: DEFAULT_CONDITIONS, rocketName: 'Fixture', execMs: 1 });
    expect(run.launchMass).toBe(result.series.mass[0]);
    expect(run).toMatchObject({ launchCG: null, launchCP: null, launchStaticMarginCal: null,
      launchStaticMarginPct: null, launchGuideDesignValues: [] });
    expect(runsToCsv([run])).toContain('CG: unavailable; CP: unavailable; Static margin: unavailable');
  });
  const buildWith = (over: Partial<StaticInfo>) => buildSimRun({
    result: neverCleared(), info: { ...info, ...over }, motor, meta: { label: 'C6-5' },
    launch: DEFAULT_CONDITIONS, rocketName: 'Fixture', execMs: 1,
  });

  it('S7b-2 leaves Batch guide-exit values unavailable without flight samples', () => {
    const result = neverCleared();
    result.series.cgLocation = result.series.time.map(() => null as unknown as number);
    const run = buildSimRun({
      result, info, motor, meta: { label: 'C6-5' }, batch: true,
      launch: DEFAULT_CONDITIONS, rocketName: 'Fixture', execMs: 1,
    });
    expect(run.launchCG).toBeNull();
    expect(run.launchCP).toBeNull();
    expect(run.launchStaticMarginCal).toBeNull();
    expect(run.staticMarginOk).toBeNull();
    expect(run.launchGuideDesignValues).toEqual([]);
  });

  it('with no rod-clear sample, falls back to the roll-swept CP and margin, not the theta = 0 plane', () => {
    const cpWorst = info.cg - 5.346 * info.refDiameter;
    const run = buildWith({
      cp: info.cg + 1.696 * info.refDiameter, stabilityCalibers: 1.696,
      cpWorst, cnaWorst: 2, stabilityCalibersWorst: -5.346,
    });
    expect(run.launchCG).toBe(info.cg);
    expect(run.launchCP).toBe(cpWorst);
    expect(run.launchStaticMarginCal).toBe(-5.346);
    expect(run).toHaveProperty('launchGuideDesignValues', ['cg', 'cp', 'stability']);
    expect(run.comments).toContain('Static margin -5.35 cal — under-stable.');
  });

  it('and to no CP or margin at all when no roll angle gives the design a normal force', () => {
    const run = buildWith({ cp: 0, cna: 0, stabilityCalibers: -5.449, cpWorst: 0, cnaWorst: 0, stabilityCalibersWorst: -5.449 });
    expect(run.launchCG).toBe(info.cg);
    expect(run.launchCP).toBeNull();
    expect(run.launchStaticMarginCal).toBeNull();
    expect(run.launchStaticMarginPct).toBeNull();
    expect(run.comments).not.toContain('Static margin');
  });
});

/**
 * Stability as a percentage (beta thread, KillerCheerio: "a way to view
 * %stability would be nice, it's better than calibers in my opinion").
 */
describe('stability margin display', () => {
  const at = (over: Partial<StaticInfo>): StaticInfo => ({ ...info, ...over });

  it('divides by the AERODYNAMIC length, like desktop OpenRocket', () => {
    // margin 0.10 m over a 1.00 m aerodynamic span = 10 %, even though the
    // all-components length is 1.25 m (a mass sled hanging past the airframe).
    const i = at({ cg: 0.5, cp: 0.6, length: 1.25, lengthAerodynamic: 1.0 });
    expect(stabilityPercent(i)).toBeCloseTo(10, 9);
  });

  it('falls back to total length when the aerodynamic span is missing', () => {
    const i = at({ cg: 0.5, cp: 0.6, length: 1.0, lengthAerodynamic: 0 });
    expect(stabilityPercent(i)).toBeCloseTo(10, 9);
  });

  it('formats each unit choice, and defaults to calibers', () => {
    const i = at({ cg: 0.5, cp: 0.6, length: 1.0, lengthAerodynamic: 1.0, stabilityCalibers: 1.85 });
    expect(formatStability(i)).toBe('1.85 cal');
    expect(formatStability(i, 'cal')).toBe('1.85 cal');
    expect(formatStability(i, 'pct')).toBe('10.0%');
    expect(formatStability(i, 'both')).toBe('1.85 cal · 10.0%');
  });

  it('reports a negative margin rather than hiding it', () => {
    const i = at({ cg: 0.7, cp: 0.6, length: 1.0, lengthAerodynamic: 1.0, stabilityCalibers: -1.2 });
    expect(stabilityPercent(i)).toBeCloseTo(-10, 9);
    expect(formatStability(i, 'pct')).toBe('-10.0%');
  });
});

/**
 * The kernel does not raise a warning when it gives up on a flight — it stops,
 * and returns a normal-looking (but truncated) result. simReport turns that
 * into the HIGH warning the report, the notices and the CSV all read.
 */
describe('SIM_ABORT surfacing', () => {
  it('Dec21:S7a-b7 and Dec21:S7a-b8 exclude deployments after the carrier landed', () => {
    const base = fakeResult();
    const split = { type: 'STAGE_SEPARATION', time: 110, source: 'Booster', sourceId: 'booster' };
    const copiedLate = { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 106, sourceId: 'chute', source: 'Booster chute' };
    const events = [...base.events, copiedLate, split];
    const tree: RocketTree = { components: [
      { type: 'stage', id: 'upper' }, { type: 'stage', id: 'booster', children: [
        { type: 'parachute', id: 'chute', name: 'Booster chute', deployEvent: 'launch' },
      ] },
    ] };
    const series = { ...base.series, time: [...base.series.time, 106, 110, 111],
      altitude: [...base.series.altitude, 0, 0, 0], velocity: [...base.series.velocity, 0, 0, 0] };
    const run = buildSimRun({ result: { ...base, events, series, branches: [
      { name: 'Sustainer', events, series },
      { name: 'Booster', events: [split, copiedLate, { ...copiedLate, time: 111 }], series },
    ] }, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Ground split', execMs: 1,
    advisoryTree: tree, advisoryLimits: { armingAltitudeM: 100 }, recoveryStages: ['Booster'],
    stageMotorInfo: { Booster: { highPower: true } } });
    expect.soft(run.branches?.[0]).toMatchObject({ deployments: [], recoveryMass: null, landingRate: null });
    expect.soft(run.commentTypes).not.toContain('arming-deployment-low');
    expect(run.comments).toContain('separated on the ground');
  });

  it('Dec21:S7a-b9 takes the separate flight peak after a split on descent', () => {
    const base = fakeResult();
    const split = { type: 'STAGE_SEPARATION', time: 9, source: 'Booster', sourceId: 'booster' };
    const series = { ...base.series, time: [0, 7, 9, 10], altitude: [0, 297, 30, 0] };
    const run = buildSimRun({ result: { ...base, branches: [
      { name: 'Sustainer', events: [...base.events, split], series: base.series },
      { name: 'Booster', events: [split, { type: 'GROUND_HIT', time: 10 }], series },
    ] }, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Descent split', execMs: 1 });
    expect(run.branches?.[0]?.apogee).toBe(30);
    // Canopy sizing asks what an altitude device aboard has seen, attached or not.
    expect(branchReach(run.branches![0]!)).toBe(297);
    expect(branchReach({ apogee: 250 })).toBe(250);
  });

  it.each([[104, 'booster'], [110, 'booster'], [110, undefined]] as const)(
    'does not call a booster separated at T+%s s after landing incomplete (sourceId=%s)', (time, sourceId) => {
    const base = fakeResult();
    const split = { type: 'STAGE_SEPARATION', time, source: 'Booster', sourceId };
    // The kernel copies landed=true and the parent's samples, but not its
    // source-less GROUND_HIT event (FlightDataBranch.copyValuesFromBranch).
    const series = Object.fromEntries(Object.entries(base.series).map(([key, values]) =>
      [key, key === 'time' ? [...values!, time, time + 0.1] : [...values!, 0, 0]])) as FlightSeries;
    const events = [...base.events, split, { type: 'SIMULATION_END', time: time + 0.1 }];
    const result = { ...base, warnings: [], events, series, branches: [
      { name: 'Sustainer', events, series },
      { name: 'Booster', events: [split, { type: 'SIMULATION_END', time: time + 0.1 }], series },
    ] };
    const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Late split', execMs: 1 });
    expect(run.simWarnings?.filter(w => w.key === 'INCOMPLETE_FLIGHT')).toEqual([]);
    expect(runStoppedEarly(run)).toBe(false);
    // No separate booster impact was measured; do not invent one.
    expect(run.branches![0]!.landingRate).toBeNull();
    expect(run.branches![0]!.apogee).toBeNull(); // Dec21:S7a-b9
    expect(run.landingRate).not.toBeNull();
  });

  it('uses the landed parent booster rather than the still-flying sustainer for a later split', () => {
    const base = fakeResult();
    const first = { type: 'STAGE_SEPARATION', time: 2, source: 'Carrier', sourceId: 'carrier' };
    const second = { type: 'STAGE_SEPARATION', time: 104, source: 'Lower', sourceId: 'lower' };
    const events = [...base.events, second, { type: 'SIMULATION_END', time: 104 }];
    const primaryEvents = [first, { type: 'SIMULATION_END', time: 1200 }];
    const run = buildSimRun({ result: { ...base, events: primaryEvents, branches: [
      { name: 'Sustainer', events: primaryEvents, series: base.series },
      { name: 'Carrier', events: [first, ...events], series: base.series },
      { name: 'Lower', events: [second, { type: 'SIMULATION_END', time: 104 }], series: base.series },
    ] }, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Nested split', execMs: 1 });
    const warnings = run.simWarnings!.filter(w => w.key === 'INCOMPLETE_FLIGHT');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.message).not.toMatch(/Lower/);
  });

  it('does not use an unrelated landed branch with a same-name simultaneous separation', () => {
    const base = fakeResult();
    const ownSplit = { type: 'STAGE_SEPARATION', time: 104, source: 'Booster', sourceId: 'airborne' };
    const otherSplit = { ...ownSplit, sourceId: 'landed' };
    const events = [...base.events.filter(e => e.type !== 'GROUND_HIT'), ownSplit, { type: 'SIMULATION_END', time: 1200 }];
    const run = buildSimRun({ result: { ...base, events, branches: [
      { name: 'Sustainer', events, series: base.series },
      { name: 'Carrier', events: [...base.events, otherSplit], series: base.series },
      { name: 'Booster', events: [ownSplit, { type: 'SIMULATION_END', time: 1200 }], series: base.series },
    ] }, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Independent splits', execMs: 1 });
    expect(run.simWarnings!.filter(w => w.key === 'INCOMPLETE_FLIGHT')).toHaveLength(2);
    expect(run.simWarnings!.some(w => w.key === 'INCOMPLETE_FLIGHT' && /Booster stage/.test(w.message))).toBe(true);
  });

  it('scopes an airborne booster cutoff to its stage while retaining the sustainer landing and drift', () => {
    const base = fakeResult();
    const split = { type: 'STAGE_SEPARATION', time: 2, source: 'Booster', sourceId: 'booster' };
    const events = [...base.events, split];
    const series = { ...base.series, Pl: base.series.time.map(() => 200), '\u03b8l': base.series.time.map(() => 0.5) };
    const airborne = { ...base.series, time: [100, 1190, 1200], altitude: [6000, 550, 500], velocity: [0, 5, 5] };
    const run = buildSimRun({ result: { ...base, events, series, branches: [
      { name: 'Sustainer', events, series },
      { name: 'Booster', events: [split, { type: 'SIMULATION_END', time: 1200 }], series: airborne },
    ] }, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Booster cutoff', execMs: 1 });
    const warning = run.simWarnings!.find(w => w.key === 'INCOMPLETE_FLIGHT')!;
    expect(warning.priority).toBe('HIGH');
    expect(warning.message).toMatch(/Booster stage's flight.*before ground contact/);
    expect(warning.message).toMatch(/its landing rate is unavailable/i);
    expect(warning.message).not.toMatch(/landing drift|The flight is incomplete/);
    expect(runStoppedEarly(run)).toBe(true);
    expect(run.branches![0]!.landingRate).toBeNull();
    expect(run.branches![0]!.safeLandingRate).toBeNull();
    expect(run.landingRate).not.toBeNull();
    expect(run.safeLandingRate).toBe(true);
    expect(run.landingDistanceM).toBeCloseTo(200, 9);
    expect(run.landingBearingDeg).not.toBeNull();
  });

  it.each([true, false])('does not turn a time-limited airborne branch into a landing (primary=%s)', (primary) => {
    const base = fakeResult();
    const airborne = {
      events: [
        { type: 'APOGEE', time: 100 },
        { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 100, source: 'Main' },
        { type: 'SIMULATION_END', time: 1200 },
      ],
      series: { ...base.series, time: [100, 1190, 1200], altitude: [6000, 550, 500],
        velocity: [0, 5, 5], Pl: [0, 100, 200], Px: [0, 100, 200], Py: [0, 0, 0] },
    };
    const result = primary ? { ...base, ...airborne } : { ...base, branches: [
      { name: 'Sustainer', events: base.events, series: base.series }, { name: 'Booster', ...airborne },
    ] };
    const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Time limit', execMs: 1 });
    expect(runStoppedEarly(run)).toBe(true);
    expect(run.simWarnings?.some(w => /before.*ground|ground.*not.*recorded/i.test(w.message))).toBe(true);
    const branch = primary ? run : run.branches![0]!;
    expect(branch.landingRate).toBeNull();
    expect(branch.safeLandingRate).toBeNull();
    expect(branch.deployments![0]!.descentRate).toBeNull();
    expect(branch.deployments![0]!.descentOk).toBeNull();
    if (primary) {
      expect(run.landingDistanceM).toBeNull();
      expect(run.landingBearingDeg).toBeNull();
    }
  });
  const abortedAt = (time: number, cause: string, events = fakeResult().events) =>
    [...events, { type: 'SIM_ABORT', time, cause }];

  it('retains every live warning beyond the stored-summary limit, including an abort', () => {
    const warnings = Array.from({ length: 300 }, (_, i) => ({ key: 'Joint', message: 'Gap ' + i, priority: 'HIGH' as const }));
    const run = buildSimRun({ result: { ...fakeResult(), warnings, events: abortedAt(1, 'TUMBLE_UNDER_THRUST') },
      info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Many warnings', execMs: 1 });
    expect(run.simWarnings).toHaveLength(301);
    expect(run.simWarnings).toEqual(expect.arrayContaining(warnings));
    expect(runStoppedEarly(run)).toBe(true);
  });

  it('is silent on a flight that finished', () => {
    const run = buildSimRun({
      result: { ...fakeResult(), warnings: [] }, info, motor, meta: { label: 'C6-5' },
      launch: DEFAULT_CONDITIONS, rocketName: 'R', execMs: 1,
    });
    expect(run.simWarnings?.some((w) => w.key === 'SIM_ABORT')).toBe(false);
  });

  it('raises a HIGH warning naming the reason, in the app’s own words', () => {
    const result = { ...fakeResult(), warnings: [], events: abortedAt(1.14, 'TUMBLE_UNDER_THRUST') };
    const run = buildSimRun({
      result, info, motor, meta: { label: 'C6-5' },
      launch: DEFAULT_CONDITIONS, rocketName: 'R', execMs: 1,
    });
    const w = run.simWarnings!.find((x) => x.key === 'SIM_ABORT')!;
    expect(w.priority).toBe('HIGH');
    expect(w.message).toMatch(/stopped at T\+1\.14 s/);
    expect(w.message).toMatch(/tumble while the motor was still burning/);
    // NOT the kernel's own string: this build ships no resource bundle, so
    // Cause.toString() there is a bracketed l10n key.
    expect(w.message).not.toMatch(/\[SimulationAbort/);
    expect(runsToCsv([run])).toContain('SIM_ABORT');
  });

  // A separated booster flies its own branch and can be aborted alone, leaving
  // the sustainer's numbers good and the booster's truncated apogee rendered
  // beside them as if it were a real flight.
  it('catches an abort on a BOOSTER branch, and says which stage', () => {
    const base = fakeResult();
    const result: FlightResult = {
      ...base,
      warnings: [],
      branches: [
        { name: 'Sustainer', events: base.events, series: base.series },
        { name: 'Booster', events: abortedAt(0.6, 'ACTIVE_MASS_ZERO', []), series: base.series },
      ],
    };
    const run = buildSimRun({
      result, info, motor, meta: { label: 'C6-5' },
      launch: DEFAULT_CONDITIONS, rocketName: 'R', execMs: 1,
    });
    const w = run.simWarnings!.find((x) => x.key === 'SIM_ABORT')!;
    expect(w, 'a booster-only abort must still surface').toBeTruthy();
    expect(w.message).toMatch(/Booster stage/);
    expect(w.message).toMatch(/T\+0\.60 s/);
  });

  /**
   * runStoppedEarly is the ONE test every grader of a stored run uses (audit
   * 2026-09-30): the batch's acceptance grade refused an aborted flight while
   * the Saved simulations Safe column, which never looked, graded it ✓.
   */
  it('runStoppedEarly reads the abort on the main flight and on a booster, and nothing else', () => {
    const fly = (result: FlightResult) => buildSimRun({
      result, info, motor, meta: { label: 'C6-5' }, launch: DEFAULT_CONDITIONS, rocketName: 'R', execMs: 1,
    });
    const base = fakeResult();
    expect(runStoppedEarly(fly({ ...base, warnings: [] }))).toBe(false);
    expect(runStoppedEarly(fly({ ...base, warnings: [], events: abortedAt(1.14, 'TUMBLE_UNDER_THRUST') }))).toBe(true);
    expect(runStoppedEarly(fly({
      ...base, warnings: [],
      branches: [
        { name: 'Sustainer', events: base.events, series: base.series },
        { name: 'Booster', events: abortedAt(0.6, 'ACTIVE_MASS_ZERO', []), series: base.series },
      ],
    }))).toBe(true);
    // A HIGH warning that is not an abort is not one.
    expect(runStoppedEarly({ simWarnings: [{ key: 'RECOVERY_HIGH_SPEED', priority: 'HIGH', message: 'x' }] }))
      .toBe(false);
    // A run stored before warnings were recorded cannot say, and is not called aborted.
    expect(runStoppedEarly({})).toBe(false);
  });

  it('reports both branches when the whole flight and a booster each abort', () => {
    const base = fakeResult();
    const result: FlightResult = {
      ...base,
      warnings: [],
      events: abortedAt(2.0, 'NO_LIFTOFF'),
      branches: [
        { name: 'Sustainer', events: base.events, series: base.series },
        { name: 'Booster', events: abortedAt(0.6, 'ACTIVE_MASS_ZERO', []), series: base.series },
      ],
    };
    const run = buildSimRun({
      result, info, motor, meta: { label: 'C6-5' },
      launch: DEFAULT_CONDITIONS, rocketName: 'R', execMs: 1,
    });
    expect(run.simWarnings!.filter((x) => x.key === 'SIM_ABORT')).toHaveLength(2);
  });
});

/**
 * The time-step caution's cost reference from STORED runs — what keeps the
 * seconds estimate alive across a reload, and what stops one rocket's
 * measured flight time from pricing another's.
 */
describe('storedSimCost', () => {
  /** The design on screen and its motors, as App's provenance key names them. */
  const design = { designKey: 'design-A', motorSetKey: 'motors-1', motorDataKey: 'curve-1' };
  const stored = (
    rocket: string, execMs: number, timeStepS?: number,
    keys: { designKey?: string; motorSetKey?: string } = design,
  ) => buildSimRun({
    result: fakeResult(), info, motor, meta: { label: 'C6-5' },
    launch: { ...DEFAULT_CONDITIONS, ...(timeStepS !== undefined ? { timeStepS } : {}) },
    rocketName: rocket, execMs, ...keys,
  });

  it('checks motor data for new cost measurements and keeps legacy measurements', () => {
    const run = stored('Alpha', 900);
    expect(storedSimCost([run], design, 'Alpha')).toEqual({ ms: 900 });
    expect(storedSimCost([{ ...run, motorDataKey: 'old curve' }], design, 'Alpha')).toBeNull();
    const legacy = { ...run };
    delete legacy.motorDataKey;
    expect(storedSimCost([legacy], design, 'Alpha')).toEqual({ ms: 900 });
  });

  it('reads the newest run of THIS design and motors, with the step it was measured at', () => {
    // Newest first, the order simStore keeps. timeStepS must ride along:
    // without it the caution scales a 0.01 s measurement as if it were made
    // at the default and quotes ~4-5x the real cost.
    const runs = [stored('Alpha', 2100, 0.01), stored('Alpha', 8000, 0.01)];
    expect(storedSimCost(runs, design, 'Alpha')).toEqual({ ms: 2100, timeStepS: 0.01 });
  });

  it("never prices one design's flight with another's — not even one of the same name", () => {
    // The reported shape: fly Mach2.trf.ork (~12 s), open a small sport
    // model, and the caution quoted "roughly 64 s per flight" for a rocket
    // that flies in two.
    const mach2 = { designKey: 'mach2', motorSetKey: 'mach2-motors' };
    expect(storedSimCost([stored('Mach2', 12000, 0.01, mach2)], design, 'Sport Model')).toBeNull();
    expect(storedSimCost([], design, 'Sport Model')).toBeNull();
    // And the same with one name for both (audit 2026-09-30): ✕ New names every
    // design "New Rocket", so the name told the big one from the small one not
    // at all.
    expect(storedSimCost([stored('New Rocket', 12000, 0.01, mach2)], design, 'New Rocket')).toBeNull();
  });

  it('nor the same airframe under another motor: the cost is this design under this motor’s burn', () => {
    // The rule the in-session cost already follows — it is cleared with the motors.
    const other = { ...design, motorSetKey: 'motors-2' };
    expect(storedSimCost([stored('Alpha', 12000, 0.01, other)], design, 'Alpha')).toBeNull();
  });

  it('nor another airframe that carries the same motor set: the motor key alone cannot tell them apart', () => {
    // The motor-set key names each motor by its MOUNT ID, and mount ids are
    // counter values that start again at every page load — so a design opened
    // after a reload can put the same motor on the same id as a stored run of
    // another design, and the two keys are then equal. The design key is what
    // still tells the airframes apart.
    const sameMotors = { designKey: 'design-B', motorSetKey: design.motorSetKey };
    expect(storedSimCost([stored('Alpha', 12000, 0.01, sameMotors)], design, 'Alpha')).toBeNull();
  });

  it('matches a run stored before the provenance keys existed by its rocket name, as before', () => {
    const legacy: Partial<SimRun> = stored('Alpha', 900, undefined, {});
    delete legacy.conditionsKey;
    expect(storedSimCost([legacy as SimRun], design, 'Alpha')).toEqual({ ms: 900 });
    expect(storedSimCost([legacy as SimRun], design, 'Beta')).toBeNull();
  });

  it('rejects a legacy batch row carrying only conditions', () => {
    const batch = stored('Alpha', 900, undefined, {});
    expect(batch.conditionsKey).toBeDefined();
    expect(storedSimCost([batch], design, 'Alpha')).toBeNull();
  });

  it('leaves timeStepS absent for a run flown at the engine default', () => {
    const cost = storedSimCost([stored('Alpha', 900)], design, 'Alpha')!;
    expect(cost.ms).toBe(900);
    expect('timeStepS' in cost).toBe(false);
  });

  it('skips an unusable measurement and keeps looking', () => {
    const zero = stored('Alpha', 0);
    expect(storedSimCost([zero], design, 'Alpha')).toBeNull();
    expect(storedSimCost([zero, stored('Alpha', 1500)], design, 'Alpha')).toEqual({ ms: 1500 });
  });
});

/**
 * The pre-screen behind the "Show charts" button. A stored run carries ~50
 * scalars and a rocket NAME — no design tree — so this can never prove that
 * the design on screen is the one that flew. What it must do is refuse
 * confidently: drawing a re-flight of a DIFFERENT design under a stored run's
 * numbers would be an authoritative-looking wrong answer, which is exactly
 * the failure the app's own standing rules exist to avoid.
 */
describe('runMatchesDesign — what may be re-flown for its charts', () => {
  /**
   * A stored run carries ~50 scalars and a rocket NAME, so identity has to
   * come from the provenance keys stamped at launch. What this guard must do
   * is refuse confidently: re-flying draws a flight under a stored run's
   * numbers, and drawing a DIFFERENT flight there would be exactly the
   * authoritative-looking wrong answer the app's standing rules exist to
   * avoid.
   */
  const KEY = {
    delayMounts: delayMountsOf([['m', testMotor()]]),
    designKey: 'd1',
    motorSetKey: 'm1', motorDataKey: 'data1',
    conditionsKey: 'c1',
    aeroMode: 'classic' as const,
    effectiveKbf: true,
    autoSupersonic: false,
  };
  const run = (over: Record<string, unknown> = {}): SimRun => ({
    ...buildSimRun({
      result: fakeResult(), info, motor, meta: { label: 'C6-5' },
      launch: DEFAULT_CONDITIONS, rocketName: 'Alpha', execMs: 100,
      aeroModel: 'classic', rogersKbf: true,
      designKey: 'd1', motorSetKey: 'm1', motorDataKey: 'data1',
    }),
    conditionsKey: 'c1',
    delayResolution: testResolution([['m', testMotor()]], [5]),
    ...over,
  } as SimRun);

  it('matches the design, motors and conditions that produced it', () => {
    expect(runMatchesDesign(run(), KEY)).toBe(true);
  });

  it('refuses a changed design, a changed motor set, or changed conditions', () => {
    expect(runMatchesDesign(run({ designKey: 'd2' }), KEY)).toBe(false);
    expect(runMatchesDesign(run({ motorSetKey: 'm2' }), KEY)).toBe(false);
    expect(runMatchesDesign(run({ conditionsKey: 'c2' }), KEY)).toBe(false);
  });

  it('CONDITIONS are in the guard — this is what the old launch-mass check missed', () => {
    // The previous version compared wind average and time step only, so a run
    // flown at a different rod angle, rod length, altitude, temperature,
    // pressure or latitude passed — and "Show charts" re-flew at TODAY's
    // conditions and drew a genuinely different flight under its numbers.
    expect(runMatchesDesign(run(), { ...KEY, conditionsKey: 'launchRodAngleDeg=7' })).toBe(false);
  });

  it('refuses a run stored before the keys existed — unverifiable is not matched', () => {
    expect(runMatchesDesign(run({ designKey: undefined }), KEY)).toBe(false);
    expect(runMatchesDesign(run({ motorSetKey: undefined }), KEY)).toBe(false);
    expect(runMatchesDesign(run({ conditionsKey: undefined }), KEY)).toBe(false);
  });

  it('refuses a run flown on a different aero model, in both directions', () => {
    expect(runMatchesDesign(run({ aeroModel: 'supersonic', rogersKbf: false }), KEY)).toBe(false);
    expect(runMatchesDesign(run(), { ...KEY, aeroMode: 'supersonic' })).toBe(false);
    // Kbf is a real difference on the classic model — it moves CP.
    expect(runMatchesDesign(run({ rogersKbf: false }), KEY)).toBe(false);
  });

  it('refuses an UNKNOWN model, unlike the on-screen mark', () => {
    // runMatchesModel returns null for a run predating the field. The banner
    // treats that as "do not accuse"; re-flying treats it as "do not claim".
    expect(runMatchesDesign(run({ aeroModel: undefined }), KEY)).toBe(false);
    expect(runMatchesDesign(run({ rogersKbf: undefined }), KEY)).toBe(false);
  });

  it('an Auto session that has upgraded itself no longer matches a classic run', () => {
    const auto = { ...KEY, aeroMode: 'auto' as const };
    expect(runMatchesDesign(run({ aeroModel: 'classic', rogersKbf: true }), auto)).toBe(true);
    expect(runMatchesDesign(run({ aeroModel: 'classic', rogersKbf: true }),
      { ...auto, autoSupersonic: true })).toBe(false);
    expect(runMatchesDesign(run({ aeroModel: 'auto-supersonic', rogersKbf: false }),
      { ...auto, autoSupersonic: true })).toBe(true);
  });

  /**
   * THE KERNEL CHANGED AND NO KEY COULD SEE IT (2026-09-08). designKey,
   * motorSetKey and conditionsKey all hash app-side state, so a run flown on
   * v0.118 of a nozzle-bearing design certified as matching while the v0.119
   * kernel re-flies it up to +27.6 % higher — under the stored run's own
   * numbers, and into an exported .ork's <flightdata>. `nozzleStages` is the
   * physics stamp that closes it.
   */
  describe('the pressure-thrust stamp', () => {
    const NOZ = { ...KEY, hasNozzle: true };

    it('refuses a nozzle design\'s run that carries no stamp, under a model that spends the term', () => {
      expect(runMatchesDesign(run({ nozzleStages: undefined }), NOZ)).toBe(false);
      expect(runCarriesNozzleStamp({}, NOZ)).toBe(false);
      expect(changedSinceRun(
        { physicsRevision: PHYSICS_REVISION, designKey: 'd1', motorSetKey: 'm1', motorDataKey: 'data1', conditionsKey: 'c1', aeroModel: 'classic', rogersKbf: true } as SimRun,
        NOZ,
      )).toEqual([PRESSURE_THRUST_CHANGED]);
    });

    it('leaves a legacy conditions-only row unknown without a designKey', () => {
      // Without a design key, legacy rows cannot be attributed to this tree.
      expect(changedSinceRun(
        { conditionsKey: 'c1', aeroModel: 'classic', rogersKbf: true } as SimRun, NOZ,
      )).toBeNull();
    });

    it('accepts the same run once it carries one', () => {
      expect(runMatchesDesign(run({ nozzleStages: ['Sustainer'] }), NOZ)).toBe(true);
      expect(runCarriesNozzleStamp({ nozzleStages: ['Sustainer'] }, NOZ)).toBe(true);
    });

    it('says nothing when the design has no nozzle — those numbers did not move', () => {
      expect(runMatchesDesign(run({ nozzleStages: undefined }), KEY)).toBe(true);
      expect(runCarriesNozzleStamp({}, KEY)).toBe(true);
      // hasNozzle absent entirely (a caller that cannot answer) reads the same.
      expect(runCarriesNozzleStamp({}, { ...KEY, hasNozzle: undefined })).toBe(true);
    });

    it('says nothing under Classic EB, where the term is off in both kernels', () => {
      const classic = { ...NOZ, effectiveKbf: false };
      expect(runCarriesNozzleStamp({}, classic)).toBe(true);
      expect(runMatchesDesign(run({ rogersKbf: false, nozzleStages: undefined }), classic)).toBe(true);
      // …but Auto that has upgraded itself, and Supersonic, both spend it.
      expect(runCarriesNozzleStamp({}, { ...classic, aeroMode: 'supersonic' })).toBe(false);
      expect(runCarriesNozzleStamp({}, { ...classic, aeroMode: 'auto', autoSupersonic: true })).toBe(false);
      expect(runCarriesNozzleStamp({}, { ...classic, aeroMode: 'auto', autoSupersonic: false })).toBe(true);
    });

    it('buildSimRun stamps the names it was given, and stores nothing when there are none', () => {
      const stamped = buildSimRun({
        result: fakeResult(), info, motor, meta: { label: 'C6-5' },
        launch: DEFAULT_CONDITIONS, rocketName: 'Alpha', execMs: 1,
        aeroModel: 'classic', rogersKbf: true, nozzleStages: ['Sustainer', 'Booster'],
      });
      expect(stamped.nozzleStages).toEqual(['Sustainer', 'Booster']);
      const bare = buildSimRun({
        result: fakeResult(), info, motor, meta: { label: 'C6-5' },
        launch: DEFAULT_CONDITIONS, rocketName: 'Alpha', execMs: 1,
        aeroModel: 'classic', rogersKbf: true, nozzleStages: [],
      });
      expect('nozzleStages' in bare).toBe(false);
    });
  });
});


describe('WIND IS NOT AN OPENING SHOCK (services-rest-1)', () => {
  // The mirror image of the v0.100 descent-rate fix, in the same function and
  // two lines away from it: `openingOk` was still judged on the kernel's
  // TYPE_VELOCITY_TOTAL series — speed over the GROUND. For every device after
  // the first, the rocket has spent the previous descent under canopy with its
  // horizontal velocity relaxed to the wind, so that reading is sqrt(v_z^2 + w^2).
  const inWind = (drogueRate: number, wind: number) => buildSimRun({
    result: dualDeployResult(drogueRate, 4, wind), info, motor,
    meta: { label: 'J350-auto', manufacturer: 'AT' },
    launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
  });

  it('a main opening under a healthy drogue passes in the reference 5 m/s wind', () => {
    // 20.8 m/s is INSIDE the app's own preferred drogue rate (21.34). The old
    // reading, sqrt(20.8^2 + 5^2) = 21.39, is not — so this rocket got a red
    // "hard opening" cell and a failed "Safe deployment" row on a main that met
    // the air at 68 ft/s.
    expect(Math.hypot(20.8, 5)).toBeGreaterThan(SAFETY.maxDeploymentVelocity);
    const run = inWind(20.8, 5);
    const main = run.deployments[1]!;
    expect(main.velocityAtDeployment).toBeCloseTo(20.8, 1);
    expect(main.groundSpeedAtDeployment).toBeCloseTo(Math.hypot(20.8, 5), 1);
    expect(main.openingOk).toBe(true);
    expect(run.safeDeployment).toBe(true);
    expect(run.comments).not.toMatch(/hard opening/);
  });

  it.each([0, 28])('Dec21:S7a-b3 uses measured airspeed when lateral airspeed at the main is %s m/s', sideways => {
    const descent = sideways === 0 ? 20.8 : 10;
    const sound = 340;
    const wind = 5;
    const result = dualDeployResult(descent, 4, wind);
    const opening = result.events.find(event => event.source === 'Main')!;
    if (sideways) opening.time = 7.5;
    const atMain = result.series.time.indexOf(opening.time);
    result.series['Vz'] = result.series.time.map(() => -descent);
    result.series['Vs'] = result.series.time.map(() => sound);
    result.series.mach[atMain] = Math.hypot(descent, sideways) / sound;
    result.series.velocity[atMain] = Math.hypot(descent, wind - sideways);
    const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1 });
    const main = run.deployments[1]!;
    expect(main.velocityAtDeployment).toBeCloseTo(Math.hypot(descent, sideways), 3);
    expect(main.openingSpeedBasis).toBe('airspeed');
    expect(main.openingOk).toBe(sideways === 0);
    if (sideways) {
      expect(run.comments).toMatch(/Main opens.*hard opening/);
      expect(run.comments).not.toContain('The opening check uses');
      // The rocket moves slower over the ground (25 m/s) than through the air here: nothing to explain.
      expect(run.comments).not.toContain('over the ground');
    }
    expect(commentsOf(run).find(note => note.text.startsWith('Main opens'))?.text ?? '').not.toContain('wind drift');
  });

  it('the allowed drogue rate no longer shrinks as the wind rises', () => {
    // Before: the effective ceiling was sqrt(21.34^2 - w^2) — 20.74 m/s at 5 m/s
    // of wind, 18.9 at 10, 15.2 (the very bottom of the sizing panel's drogue band) at 15.
    for (const wind of [0, 5, 10, 15]) {
      const run = inWind(21, wind);
      expect(run.deployments[1]!.openingOk, `wind ${wind} m/s`).toBe(true);
    }
  });

  it('a genuinely hard opening still fails, and the sentence reconciles both figures', () => {
    const run = inWind(30, 5);
    expect(run.deployments[1]!.openingOk).toBe(false);
    expect(run.safeDeployment).toBe(false);
    expect(run.comments).toMatch(/Main opens at 30 m\/s \(98 ft\/s\)/);
    expect(run.comments).toContain('The opening check uses the vertical speed fallback.');
    expect(run.comments).toMatch(/over the ground/);
  });

  it('labels a hard first opening judged on ground speed', () => {
    const result = dualDeployResult(20.8, 4, 5);
    const opening = result.events.find(event => event.source === 'Drogue')!;
    result.series.velocity[result.series.time.indexOf(opening.time)] = 30;
    const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1 });
    expect(run.deployments[0]!.openingSpeedBasis).toBe('ground');
    const { headers, rows } = runsToTable([
      run,
      { ...run, deployments: [{ ...run.deployments[0]!, openingSpeedBasis: 'vertical' }] },
      { ...run, deployments: [], lastDeploymentGroundSpeed: null },
      { ...run, storedDeploymentBasis: undefined },
    ]);
    expect(rows.map(row => row[headers.indexOf('Deployment velocity source')]))
      .toEqual(['Ground speed (airspeed unavailable)', 'Vertical speed (airspeed unavailable)', 'Deployment speed (basis unavailable)', '']);
    expect(run.comments).toMatch(/Drogue opens.*The opening check uses the ground speed fallback\./);
  });

  it('the FIRST device is still judged on ground speed — nothing has slowed it to the wind yet', () => {
    const drogue = inWind(20.8, 5).deployments[0]!;
    expect(drogue.velocityAtDeployment).toBeCloseTo(2, 1); // the apogee sample
    expect(drogue.groundSpeedAtDeployment).toBeCloseTo(2, 1);
  });

  it('prefers the kernel own Vz over differencing the altitude series', () => {
    // Vz IS in the DEFAULT summary payload — OrkEngine.java's
    // SUMMARY_SYMBOL_TYPES contains TYPE_VELOCITY_Z. Positive up, so a descent
    // is negative and the report takes the magnitude.
    const r = dualDeployResult(20.8, 4, 5);
    r.series['Vz'] = r.series.time.map((t) => (t <= 7 ? 30 : t <= 30 ? -20.8 : -4));
    const run = buildSimRun({
      result: r, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
    });
    expect(run.deployments[1]!.velocityAtDeployment).toBeCloseTo(20.8, 3);
    expect(run.deployments[1]!.openingOk).toBe(true);
  });

  it('still-air flights are unchanged — the two figures agree', () => {
    const run = inWind(19.5, 0);
    const main = run.deployments[1]!;
    expect(main.velocityAtDeployment).toBeCloseTo(19.5, 1);
    expect(main.groundSpeedAtDeployment).toBeCloseTo(19.5, 1);
    expect(run.comments ?? '').not.toMatch(/over the ground/);
  });
});

describe('SimRun.velocityAtDeployment names the FIRST deployment', () => {
  it.each([0, 5])('records the kernel last-deployment ground speed separately with %s m/s drift', wind => {
    const r = dualDeployResult(19.5, 5.5, wind);
    const groundSpeed = Math.hypot(19.5, wind);
    r.summary.deploymentVelocity = groundSpeed;
    const run = buildSimRun({
      result: r, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
    });
    expect(run.lastDeploymentGroundSpeed).toBeCloseTo(groundSpeed, 6);
    expect(run.velocityAtDeployment).toBeCloseTo(2, 1);
    expect(run.deployments[1]!.velocityAtDeployment).toBeCloseTo(19.5, 1);
  });

  it.each(['mach', 'Vs', 'event'] as const)('Dec21:S1a-b1 preserves an opening fallback with unknown basis (%s)', missing => {
    const result = dualDeployResult(19.5, 5.5, 5);
    result.series.Vs = result.series.time.map(() => 340);
    result.summary.deploymentVelocity = 20;
    if (missing === 'event') result.events = result.events.filter(event => event.type !== 'RECOVERY_DEVICE_DEPLOYMENT');
    else result.series[missing] = [];
    const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1 });
    const stored = summaryOf(run);
    expect(stored).toMatchObject({ storedDeploymentSpeed: run.velocityAtDeployment, deploymentVelocity: 20 });
    expect(stored).not.toHaveProperty('firstOpeningAirspeed');
  });

  it('does not invent a desktop-compatible deployment speed when the kernel summary is unknown', () => {
    const r = dualDeployResult(19.5, 5.5);
    r.summary.deploymentVelocity = null;
    const run = buildSimRun({
      result: r, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
    });
    expect(run.lastDeploymentGroundSpeed).toBeNull();
    expect(run.velocityAtDeployment).toBeCloseTo(2, 1);
  });

  it('does not take the summary figure, which is the LAST device', () => {
    // FlightData.java:240-243 assigns deploymentVelocity inside a loop over
    // EVERY flight event, so on a dual-deploy rocket the last one wins. The
    // field is documented as the first deployment and sits beside
    // altitudeAtDeployment, which really is the first — they described
    // different instants, and the CSV and comments blob carried the mismatch.
    const r = dualDeployResult(19.5, 5.5);
    r.summary.deploymentVelocity = 19.5; // what the kernel reports: the MAIN
    const run = buildSimRun({
      result: r, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
    });
    expect(run.velocityAtDeployment).toBeCloseTo(2, 1); // the drogue, at apogee
    expect(run.velocityAtDeployment).toBe(run.deployments[0]!.velocityAtDeployment);
  });

  it('falls back to the summary when there is no deployment report to read', () => {
    // A payload that reports a deployment velocity with no deployment event to
    // hang it on: keep today's answer rather than inventing none.
    const r = fakeResult();
    r.events = r.events.filter((e) => e.type !== 'RECOVERY_DEVICE_DEPLOYMENT');
    const run = buildSimRun({
      result: r, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'x', execMs: 1,
    });
    expect(run.deployments).toHaveLength(0);
    expect(run.velocityAtDeployment).toBeCloseTo(4.2);
  });
});

describe('Dec26:BX26-1 sameConditions — a saved file states the same conditions in other digits', () => {
  const key = (launch: Partial<LaunchConditions>) => conditionsKeyOf({ ...DEFAULT_CONDITIONS, ...launch });
  const levels = (speed: number): LaunchConditions['windLevels'] => [
    { altitude: 0, speed: 2.2351962949386213, direction: Math.PI / 2, standardDeviation: 0 },
    { altitude: 304.8, speed, direction: Math.PI, standardDeviation: 0.3 },
  ];
  it.each<[string, Partial<LaunchConditions>, Partial<LaunchConditions>, boolean]>([
    ['the default time step, stated', {}, { timeStepS: DEFAULT_TIME_STEP_S }, true],
    ['another time step', {}, { timeStepS: DEFAULT_TIME_STEP_S / 2 }, false],
    ['a time step that differs in its last digits only', { timeStepS: 0.02 }, { timeStepS: 0.0200000005 }, false],
    // A cap decides whether the landing is in the record: 31.05 s in the air against a ground hit at 31.72 s (review of v0.274).
    ['a maximum flight time that differs in its last digits only', { maxFlightTimeS: 31.27971926071707 }, { maxFlightTimeS: 31.27971926271707 }, false],
    ['the last digit of a temperature and a pressure', { temperatureC: 26.666666666666668, pressureHPa: 1012.5032796154828 },
      { temperatureC: 26.666666666666686, pressureHPa: 1012.5032796154829 }, true],
    ['a tenth of a degree', { temperatureC: 26.6 }, { temperatureC: 26.7 }, false],
    ['no temperature against 0 °C', { temperatureC: null }, { temperatureC: 0 }, false],
    ['winds aloft in their last digits', { windLevels: levels(5) }, { windLevels: levels(5.000000000000001) }, true],
    ['another wind aloft', { windLevels: levels(5) }, { windLevels: levels(5.1) }, false],
    ['one level less', { windLevels: levels(5) }, { windLevels: levels(5)!.slice(0, 1) }, false],
    ['winds aloft against none', { windLevels: levels(5) }, {}, false],
  ])('%s', (_what, a, b, same) => {
    expect(sameConditions(key(a), key(b))).toBe(same);
    expect(sameConditions(key(b), key(a))).toBe(same);
  });
});

describe('conditionsKeyOf — absent and cleared are the same flight (services-rest-4)', () => {
  it('a cleared Time step box hashes identically to one never touched', () => {
    // DEFAULT_CONDITIONS omits timeStepS; LaunchField.onCommit writes null when
    // the box is emptied. Both fly the engine default (kernelSimOptions spreads
    // `timeStep` only when `l.timeStepS != null`), so typing into the box and
    // clearing it again changed nothing about the physics.
    expect(conditionsKeyOf({ ...DEFAULT_CONDITIONS, timeStepS: null }))
      .toBe(conditionsKeyOf(DEFAULT_CONDITIONS));
  });

  it('THE VISIBLE SYMPTOM: the just-flown run is no longer called stale', () => {
    const cur: DesignMatchKey = {
      delayMounts: delayMountsOf([['m', testMotor()]]),
      designKey: 'd1', motorSetKey: 'm1', motorDataKey: 'data1',
      conditionsKey: conditionsKeyOf({ ...DEFAULT_CONDITIONS, timeStepS: null }),
      aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false,
    };
    const run = {
      delayResolution: testResolution([['m', testMotor()]], [5]),
      designKey: 'd1', motorSetKey: 'm1', motorDataKey: 'data1', aeroModel: 'classic', rogersKbf: false,
      conditionsKey: conditionsKeyOf(DEFAULT_CONDITIONS),
    } as SimRun;
    // Before: ['the launch conditions'] — the precise accusation changedSinceRun
    // exists to avoid — and runMatchesDesign false, which disables the
    // "Show charts" re-fly and blocks the .ork <flightdata> block.
    expect(changedSinceRun(run, cur)).toEqual([]);
    expect(runMatchesDesign(run, cur)).toBe(true);
  });

  it('a step that IS set still changes the key', () => {
    expect(conditionsKeyOf({ ...DEFAULT_CONDITIONS, timeStepS: 0.02 }))
      .not.toBe(conditionsKeyOf(DEFAULT_CONDITIONS));
    expect(conditionsKeyOf({ ...DEFAULT_CONDITIONS, timeStepS: 0.02 }))
      .not.toBe(conditionsKeyOf({ ...DEFAULT_CONDITIONS, timeStepS: 0.01 }));
  });

  it('every other launch condition still moves the key', () => {
    const base = conditionsKeyOf(DEFAULT_CONDITIONS);
    const patches: Partial<LaunchConditions>[] = [
      { windAverage: 5 }, { windStdDev: 1 }, { launchRodAngleDeg: 10 },
      { launchRodLengthM: 2 }, { launchAltitudeM: 300 }, { temperatureC: 30 },
      { pressureHPa: 900 }, { latitudeDeg: 40 },
      { launchRodAngleDeg: 5, launchRodAimDeg: 90 },
    ];
    for (const p of patches) {
      expect(conditionsKeyOf({ ...DEFAULT_CONDITIONS, ...p }), JSON.stringify(p)).not.toBe(base);
    }
  });

  // Weather build, step 3, and its review (2026-09-23): longitude moves no
  // flight number (simReport.kernel.test flies three to one apogee), so no
  // longitude may move the key. Folding only a blank and −80.6 was the first
  // build's rule, and it re-keyed every run flown from a desktop .ork stating a
  // real longitude — which the reader before the field never read.
  it('never hashes a longitude — blank, the default or a real one — so no stored run is re-keyed by it', () => {
    const base = conditionsKeyOf(DEFAULT_CONDITIONS);
    for (const longitudeDeg of [null, -80.6, NaN, undefined, -119.11217, 80.126879, -180, 180, 0]) {
      expect(conditionsKeyOf({ ...DEFAULT_CONDITIONS, longitudeDeg }), String(longitudeDeg)).toBe(base);
    }
    expect(base).not.toContain('longitude');
  });

  it('THE VISIBLE SYMPTOM: a run flown before the field still matches its reopened file’s real longitude', () => {
    // SS Wild Bash 20260623v0.ork's site, as the reader before the field left
    // it (no longitude at all) and as it reads now (−119.11217).
    const site: LaunchConditions = {
      ...DEFAULT_CONDITIONS, launchAltitudeM: 1190, latitudeDeg: 40.844967, timeStepS: 0.05,
    };
    const run = {
      delayResolution: testResolution([['m', testMotor()]], [5]),
      designKey: 'd1', motorSetKey: 'm1', motorDataKey: 'data1', aeroModel: 'classic', rogersKbf: false,
      conditionsKey: conditionsKeyOf(site),
    } as SimRun;
    const cur: DesignMatchKey = {
      delayMounts: delayMountsOf([['m', testMotor()]]),
      designKey: 'd1', motorSetKey: 'm1', motorDataKey: 'data1',
      conditionsKey: conditionsKeyOf({ ...site, longitudeDeg: -119.11217 }),
      aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false,
    };
    // Before: ['the launch conditions'], and no Show charts or .ork export.
    expect(changedSinceRun(run, cur)).toEqual([]);
    expect(runMatchesDesign(run, cur)).toBe(true);
  });

  // Weather build, step 2 (decision D9): an aim that does not move the flight
  // — 0, absent, null or NaN, or any aim with a vertical rod — hashes as the
  // key every run stored before the field has. The .ork reader writes 0 into
  // every design it opens, and a vertical rod ignores its aim by construction
  // (kernelSimOptions sends no rodDirection), so neither may re-key a run.
  it('folds a Rod aim that does not move the flight onto the key every stored run already has', () => {
    const base = conditionsKeyOf(DEFAULT_CONDITIONS);
    for (const launchRodAimDeg of [0, -0, 360, NaN, undefined, null as unknown as number, 90, 180]) {
      expect(conditionsKeyOf({ ...DEFAULT_CONDITIONS, launchRodAimDeg }), String(launchRodAimDeg)).toBe(base);
    }
    expect(base).not.toContain('launchRodAimDeg');
    const tilted = { ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5 };
    const tiltedKey = conditionsKeyOf(tilted);
    for (const launchRodAimDeg of [0, 360, NaN, undefined]) {
      expect(conditionsKeyOf({ ...tilted, launchRodAimDeg }), String(launchRodAimDeg)).toBe(tiltedKey);
    }
    expect(conditionsKeyOf({ ...tilted, launchRodAimDeg: 90 })).not.toBe(tiltedKey);
    expect(conditionsKeyOf({ ...tilted, launchRodAimDeg: 90 })).toContain('launchRodAimDeg=90');
    expect(conditionsKeyOf({ ...tilted, launchRodAimDeg: 90 }))
      .not.toBe(conditionsKeyOf({ ...tilted, launchRodAimDeg: -90 }));
    // Hashed as flown: 540, −180 and 180 are one rod direction, one flight.
    for (const same of [540, -180]) {
      expect(conditionsKeyOf({ ...tilted, launchRodAimDeg: same }), String(same))
        .toBe(conditionsKeyOf({ ...tilted, launchRodAimDeg: 180 }));
    }
  });

  // GS1 (board Tier 1 row 2): an Earth model that flies as spherical — absent,
  // 'spherical', or a stored value that is not a method — hashes as the key
  // every run stored before the field has. The .ork reader writes 'spherical'
  // into every design whose file names it, so it may not re-key a run. Flat and
  // WGS84 are other flights (the Coriolis term; the coordinates a re-fly would
  // report) and must.
  it('folds an Earth model that flies as spherical onto the key every stored run already has', () => {
    const base = conditionsKeyOf(DEFAULT_CONDITIONS);
    for (const m of [undefined, 'spherical', 'Flat', 'ellipsoid', null]) {
      const geodeticMethod = m as LaunchConditions['geodeticMethod'];
      expect(conditionsKeyOf({ ...DEFAULT_CONDITIONS, geodeticMethod }), String(m)).toBe(base);
    }
    expect(base).not.toContain('geodeticMethod');
    const flat = conditionsKeyOf({ ...DEFAULT_CONDITIONS, geodeticMethod: 'flat' });
    const wgs84 = conditionsKeyOf({ ...DEFAULT_CONDITIONS, geodeticMethod: 'wgs84' });
    expect(flat).toContain('geodeticMethod=flat');
    expect(wgs84).toContain('geodeticMethod=wgs84');
    expect(new Set([base, flat, wgs84]).size).toBe(3);
  });

  it('KEEPS the spelling every stored run already uses for a null REQUIRED field', () => {
    // DEFAULT_CONDITIONS leaves temperatureC and pressureHPa null, so every
    // conditionsKey in a user's 500-flight history carries
    // `temperatureC=|pressureHPa=`. Folding those onto the absent spelling
    // instead would have re-accused the whole history of a conditions change on
    // the very release that fixed this.
    const key = conditionsKeyOf(DEFAULT_CONDITIONS);
    expect(key).toContain('pressureHPa=|');
    expect(key).toContain('temperatureC=|');
    expect(key).not.toContain('timeStepS');
  });
});

/**
 * The pressure-thrust line (2026-09-08). The kernel adds RASAero's
 * `A_exit x (101325 - P(h))` to a stage that carries a nozzle exit diameter,
 * while its motor burns, under Rogers Kbf or the supersonic model and never
 * under Classic Extended Barrowman. The impulse line uses the totals from the
 * reported flight and the kernel's accepted-step eligibility signal.
 */
describe('pressureThrustActive — the report reads the kernel’s own gate off the run stamps', () => {
  it('is on for Rogers Kbf, and for either spelling of supersonic', () => {
    expect(pressureThrustActive({ aeroModel: 'classic', rogersKbf: true })).toBe(true);
    expect(pressureThrustActive({ aeroModel: 'supersonic' })).toBe(true);
    expect(pressureThrustActive({ aeroModel: 'auto-supersonic' })).toBe(true);
    // Either flag ALONE admits it — the kernel's condition is a disjunction.
    expect(pressureThrustActive({ aeroModel: 'supersonic', rogersKbf: false })).toBe(true);
  });

  it('is off for Classic EB with Kbf off — the parity model, where the nozzle buys nothing', () => {
    expect(pressureThrustActive({ aeroModel: 'classic', rogersKbf: false })).toBe(false);
  });

  it('treats an ABSENT rogersKbf as off, not as unknown-so-probably-on', () => {
    // Runs before v0.033 carry no flag; claiming the term was live on one
    // would be the app inventing history.
    expect(pressureThrustActive({ aeroModel: 'classic' })).toBe(false);
    expect(pressureThrustActive({})).toBe(false);
  });
});

describe('the launch report says when thrust was corrected for ambient pressure', () => {
  const build = (over: {
    nozzleStages?: string[];
    nozzleTerms?: NozzleTermOptions;
    aeroModel?: SimRun['aeroModel'];
    rogersKbf?: boolean;
    launch?: typeof DEFAULT_CONDITIONS;
    result?: FlightResult;
  }) => buildSimRun({
    result: fakeResult(), info, motor, meta: { label: 'C6-5' },
    launch: DEFAULT_CONDITIONS, rocketName: 'x', execMs: 1,
    ...over,
  });
  const line = (run: SimRun): string | undefined =>
    run.comments.split(' | ').find((c) => c.startsWith('Thrust was corrected'));

  it('shows the recorded impulse sizes only for a flight using nozzle effects', () => {
    const effects = { pressureThrustNs: 0.25, pressureThrustPercent: 2.5, baseReliefNs: 0.125, curveImpulseNs: 10 };
    const flight = fakeResult();
    const result = { ...flight, summary: { ...flight.summary, nozzleTermsEvaluated: true, nozzleImpulses: effects } };
    const configured = { nozzleStages: ['Sustainer'], result };
    const run = build({ ...configured, aeroModel: 'supersonic' });
    const impulseLines = run.comments.split(' | ').filter(c => c.startsWith('Pressure-thrust impulse'));
    expect(impulseLines).toEqual([
      'Pressure-thrust impulse 0.25 N·s (2.5 % of nozzle-equipped motors’ curve impulse). '
      + 'Base-drag relief 0.125 N·s (unanchored, with no component measurements confirming its size).',
    ]);
    expect(run.nozzleImpulses).toEqual(effects);
    const classic = build({ ...configured, aeroModel: 'classic', rogersKbf: false });
    const noExit = build({ ...configured, aeroModel: 'supersonic',
      result: { ...result, summary: { ...result.summary, nozzleTermsEvaluated: false, nozzleImpulses: {
        pressureThrustNs: 0, pressureThrustPercent: 0, baseReliefNs: 0, curveImpulseNs: 0,
      } } } });
    for (const excluded of [classic, noExit, build({ aeroModel: 'supersonic' })]) {
      expect(excluded.comments).not.toContain('Pressure-thrust impulse');
      expect(excluded).not.toHaveProperty('nozzleImpulses');
    }
  });

  it('uses accepted-step eligibility even when the curve or integrated impulse alone suggests otherwise', () => {
    const flight = fakeResult();
    const effects = { pressureThrustNs: 0, pressureThrustPercent: 0, baseReliefNs: 0, curveImpulseNs: 10 };
    const run = (nozzleTermsEvaluated: boolean) => build({ aeroModel: 'supersonic', nozzleStages: ['Sustainer'],
      result: { ...flight, summary: { ...flight.summary, nozzleTermsEvaluated, nozzleImpulses: effects } } });
    const capped = run(false);
    expect(capped).not.toHaveProperty('nozzleImpulses');
    expect(capped.comments).not.toContain('Pressure-thrust impulse');
    const evaluated = run(true);
    expect(evaluated.nozzleImpulses).toEqual(effects);
    expect(evaluated.comments).toContain('Pressure-thrust impulse 0 N·s');
  });

  it.each([
    [{ pressureThrustEnabled: false }, false, true],
    [{ nozzleBaseReliefEnabled: false }, true, true],
    [{ pressureThrustEnabled: false, nozzleBaseReliefEnabled: false }, false, false],
  ] as const)('applies the report gates for nozzle switches %j', (nozzleTerms, pressureNotice, impulseLine) => {
    const flight = fakeResult();
    const effects = {
      pressureThrustNs: pressureNotice ? 0.25 : 0,
      pressureThrustPercent: pressureNotice ? 2.5 : 0,
      baseReliefNs: 'nozzleBaseReliefEnabled' in nozzleTerms ? 0 : 0.125,
      curveImpulseNs: 10,
    };
    const run = build({ aeroModel: 'supersonic', nozzleStages: ['Sustainer'], nozzleTerms,
      result: { ...flight, summary: { ...flight.summary, nozzleTermsEvaluated: true, nozzleImpulses: effects } } });
    expect(Boolean(line(run))).toBe(pressureNotice);
    expect(run.comments.includes('Pressure-thrust impulse')).toBe(impulseLine);
    expect(run.nozzleImpulses).toEqual(impulseLine ? effects : undefined);
  });

  it('describes the reduction possible above standard sea-level pressure', () => {
    const said = line(build({ nozzleStages: ['Sustainer'], aeroModel: 'supersonic',
      launch: { ...DEFAULT_CONDITIONS, launchAltitudeM: 0, pressureHPa: 1040 } }));
    expect(said).toContain('lower it above standard sea-level pressure');
    expect(said).not.toContain('read above the catalogue');
  });

  it('uses source-neutral wording when a flight used a measured automatic exit', async () => {
    const motorId = 'fixture-measured';
    const tree = defaultTree();
    const mountId = motorMounts(tree)[0]!.id!;
    const mounted = testMotor(false, 5);
    const chunk = await nozzleData.load();
    type MotorRow = (typeof chunk.default.motors)[number];
    const measured = { motorId, designation: mounted.spec.designation, exitSource: 'measured',
      exitDiameterM: 0.003, exitConfidence: 'high' } as MotorRow;
    resetNozzleDbCache();
    const loader = vi.spyOn(nozzleData, 'load').mockResolvedValue({
      ...chunk, default: { ...chunk.default, motors: [measured] },
    });
    try {
      const { run, result } = await simulateDesign({
        tree,
        mountMotors: { [mountId]: { ...mounted, meta: { ...mounted.meta, motorId },
          spec: { ...mounted.spec, diameter: 0.018, length: 0.07, cgX: 0.035 } } },
        launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, savedConfigs: [],
        activeConfigId: null, unmatchedRefs: {},
      }, { aero: { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false } });
      expect(await nozzleForMotorId(motorId)).toMatchObject({ exitSource: 'measured' });
      expect(result.events.some(event => event.type === 'IGNITION')).toBe(true);
      expect(run.nozzleStages).toHaveLength(1);
      expect(line(run)).toContain('Usable exits weight each motor copy');
      expect(line(run)).not.toContain('Published exits');
    } finally {
      loader.mockRestore();
      resetNozzleDbCache();
    }
  }, 60_000);

  it('W4N r3 displays signed pressure wording for a base-format saved report', () => {
    const legacy = 'Thrust was corrected for ambient pressure: Sustainer carries a nozzle exit diameter, so the motor\'s '
      + 'published sea-level curve gains the exit area times the pressure the rocket has climbed out '
      + 'of, for as long as it burns — the same correction RASAero makes while the motor burns. The '
      + 'flown thrust and the thrust:weight at rod departure therefore read above the catalogue '
      + "curve: nothing at a sea-level pad, more with height. Set the stage's Nozzle exit diameter to zero, or "
      + 'fly Classic Extended Barrowman, to fly the published curve. A blank nozzle field stays automatic.'
      + ' Pressure thrust and power-on base-drag relief use only the share of motors producing thrust at that instant. '
      + 'Published exits weight each motor copy, including non-igniting copies in a typed total; if an exit is unknown, the typed stage area uses equal shares. ';
    const saved: Pick<SimRun, 'comments' | 'commentLevels'> = {
      comments: `${legacy} | Another comment.`, commentLevels: ['info', 'caution'],
    };
    // A saved note keeps the weighting clause it was flown with (no measured exits existed
    // before v0.230); only the generated explanation is normalised, never names (agy, v0.230 merge).
    expect(commentsOf(saved)[0]?.text).toContain('Published exits weight each motor copy');
    expect(commentsOf(saved)).toEqual([
      { text: line(build({ nozzleStages: ['Sustainer'], aeroModel: 'supersonic' }))!
        .replace('Usable exits weight each motor copy', 'Published exits weight each motor copy')
        .replace('is shared by casing area when casing sizes are known', 'uses equal shares'), level: 'info' },
      { text: 'Another comment.', level: 'caution' },
    ]);
    expect(saved.comments).toBe(`${legacy} | Another comment.`);
  });

  it('keeps the existing exit wording and explains zero versus automatic', () => {
    const run = build({ nozzleStages: ['Sustainer'], aeroModel: 'classic', rogersKbf: true });
    const said = line(run)!;
    expect(said).toContain('Sustainer carries a nozzle exit diameter');
    expect(said).toContain('published curve is adjusted');
    expect(said).toContain('thrust:weight at rod departure');
    // Both ways back, which is what the changelog promises.
    expect(said).toContain("Set the stage's Nozzle exit diameter to zero");
    expect(said).toContain('A blank nozzle field stays automatic.');
    expect(said).toContain('fly Classic Extended Barrowman, to fly the published curve');
    // The impulse report has its own line when the flight has those values.
    expect(said).not.toMatch(/\d/);
  });

  it('is silent under Classic EB, even with a nozzle on the design', () => {
    expect(line(build({ nozzleStages: ['Sustainer'], aeroModel: 'classic', rogersKbf: false })))
      .toBeUndefined();
  });

  it('is silent with no nozzle, on every model', () => {
    for (const m of ['classic', 'supersonic', 'auto-supersonic'] as const) {
      expect(line(build({ aeroModel: m, rogersKbf: true })), m).toBeUndefined();
      expect(line(build({ nozzleStages: [], aeroModel: m, rogersKbf: true })), m).toBeUndefined();
    }
  });

  it('is silent on a run with no model stamp at all — the batch, and pre-v0.025 history', () => {
    expect(line(build({ nozzleStages: ['Sustainer'] }))).toBeUndefined();
  });

  it('lists several stages and agrees with itself about the verb', () => {
    const two = line(build({
      nozzleStages: ['Sustainer', 'Booster'], aeroModel: 'supersonic',
    }))!;
    expect(two).toContain('Sustainer and Booster carry a nozzle exit diameter');
    const three = line(build({
      nozzleStages: ['Sustainer', 'Booster 1', 'Booster 2'], aeroModel: 'supersonic',
    }))!;
    expect(three).toContain('Sustainer, Booster 1 and Booster 2 carry a nozzle');
  });

  it('keeps the comment levels index-aligned, and carries no separator of its own', () => {
    const run = build({ nozzleStages: ['Sustainer'], aeroModel: 'supersonic' });
    expect(commentLevelsAlign(run)).toBe(true);
    for (const c of run.comments.split(' | ')) expect(c).not.toContain(' | ');
    const i = run.comments.split(' | ').findIndex((c) => c.startsWith('Thrust was corrected'));
    // A statement about the model, not a judgement on the rocket.
    expect(run.commentLevels?.[i]).toBe('info');
  });
});

/**
 * DENSITY ALTITUDE on the run (weather build, step 1). Derived from the launch
 * conditions, so it must NOT become a launch condition: a field in
 * LaunchConditions would enter conditionsKeyOf and move every stored key.
 */
describe('a run stores the density altitude it flew in', () => {
  it('records the worked example: 4,000 ft altitude, 95 °F, pressure blank → 2,170.81 m', () => {
    const run = buildSimRun({
      result: fakeResult(), info, motor, meta: { label: 'C6-5' },
      launch: { ...DEFAULT_CONDITIONS, launchAltitudeM: 1219.2, temperatureC: 35, pressureHPa: null },
      rocketName: 'x', execMs: 1,
    });
    expect(run.densityAltitudeM).toBeCloseTo(2170.81, 2);
  });

  it('is display-only: no launch condition carries it, so no conditions key moves', () => {
    expect(Object.keys(DEFAULT_CONDITIONS).some((k) => /density/i.test(k))).toBe(false);
    const run = buildSimRun({
      result: fakeResult(), info, motor, meta: { label: 'C6-5' },
      launch: DEFAULT_CONDITIONS, rocketName: 'x', execMs: 1,
    });
    expect(run.conditionsKey).toBe(conditionsKeyOf(DEFAULT_CONDITIONS));
    expect(run.conditionsKey).not.toMatch(/density/i);
    expect(run.densityAltitudeM).toBe(0);
  });
});


describe('K16 opening tiers', () => {
  const cases = [
    [65 * 0.3048, true], [70 * 0.3048, true], [SAFETY.maxDeploymentVelocity, true],
    [SAFETY.maxDeploymentVelocity + 1e-6, 'caution'],
    [75 * 0.3048, 'caution'], [85 * 0.3048, 'caution'],
    [SAFETY.warnDeploymentVelocity, 'caution'], [SAFETY.warnDeploymentVelocity + 1e-6, false],
    [95 * 0.3048, false],
  ] as const;
  function flight(speed: number, booster: boolean, fallback = false) {
    const main = fakeResult();
    const fast = fakeResult();
    fast.series.velocity[5] = speed;
    fast.summary.deploymentVelocity = speed;
    if (fallback) fast.events = fast.events.filter((e) => e.type !== 'RECOVERY_DEVICE_DEPLOYMENT');
    const result = booster ? { ...main, branches: [
      { name: 'Sustainer', events: main.events, series: main.series },
      { name: 'Booster', events: fast.events, series: fast.series },
    ] } : fast;
    return buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'K16', execMs: 1 });
  }
  for (const booster of [false, true]) {
    it.each(cases)('grades %s m/s as %s on ' + (booster ? 'booster' : 'sustainer'), (speed, state) => {
      const r = flight(speed, booster);
      const d = booster ? r.branches![0]!.deployments[0]! : r.deployments[0]!;
      expect(d.openingOk).toBe(state);
      expect(r.safeDeployment).toBe(state);
      const comments = commentsOf(r).filter((c) => c.text.includes('opens '));
      if (state === true) expect(comments).toEqual([]);
      else {
        expect(comments).toHaveLength(1);
        expect(comments[0]!.level).toBe(state === false ? 'warning' : 'caution');
        expect(comments[0]!.text).toContain(state === false ? 'hard opening' : 'fast opening');
        if (state === 'caution') expect(comments[0]!.text).not.toContain('hard opening');
      }
    });
  }
  it.each(cases)('grades the summary-only fallback at %s m/s as %s', (speed, state) => {
    const r = flight(speed, false, true);
    expect(r.deployments).toEqual([]);
    expect(r.safeDeployment).toBe(state);
    if (state !== true) {
      const comment = commentsOf(r).find((c) => c.text.startsWith('Deployment '))!;
      expect(comment.level).toBe(state === false ? 'warning' : 'caution');
      expect(comment.text).toContain(state === false ? 'hard opening' : 'fast opening');
    } else expect(r.comments).not.toMatch(/opening/);
  });
  it('takes speed magnitude, and leaves missing/non-finite readings unknown', () => {
    for (const [speed, state] of cases) expect(openingVerdict(-speed)).toBe(state);
    for (const speed of [null, undefined, NaN, Infinity]) expect(openingVerdict(speed)).toBeNull();
  });
  it('keeps the worst tier, with unknown distinct from a pass', () => {
    const r = flight(75 * 0.3048, true);
    r.deployments[0]!.velocityAtDeployment = 95 * 0.3048;
    expect(deploymentVerdict(r)).toBe(false);
    r.deployments[0]!.velocityAtDeployment = null;
    expect(deploymentVerdict(r)).toBe('caution');
    r.branches![0]!.deployments[0]!.velocityAtDeployment = 10;
    expect(deploymentVerdict(r)).toBeNull();
    expect(deploymentVerdict({ deployments: [], velocityAtDeployment: null })).toBeNull();
  });
});

describe('launch guide report', () => {
  it.each(['none', 'lug', 'buttons', 'single-button', 'mixed-lug', 'mixed-buttons', 'off'] as const)('stores the flown length and %s reason', (reason) => {
    const result = fakeResult();
    result.effectiveLaunchRodLength = reason === 'single-button' ? 0 : 0.5;
    result.launchGuideReason = reason;
    const run = buildSimRun({ result, info, motor, meta: { label: 'C6' }, launch: DEFAULT_CONDITIONS, rocketName: 'Guide test', execMs: 1 });
    expect(run.guidedLengthM).toBe(result.effectiveLaunchRodLength);
    expect(run.enteredRodLengthM).toBe(DEFAULT_CONDITIONS.launchRodLengthM);
    expect(run.launchGuideReason).toBe(reason);
    const expected = { none: 'as for a tower', lug: 'last launch lug', buttons: 'second-to-last rail-button station',
      'mixed-lug': 'shorter guidance: the last lug', 'mixed-buttons': 'shorter guidance: the second-to-last',
      'single-button': 'as it lifts off', off: 'switched off' };
    expect(launchGuideExplanation(run.launchGuideReason)).toContain(expected[reason]);
    if (reason === 'single-button') {
      expect(run.rodExitVelocity).toBe(result.series.velocity[1]);
      expect(run.timeToRodDeparture).toBe(result.events.find(e => e.type === 'LAUNCHROD')!.time);
    }
  });
  it('interpolates at the reported guided length', () => {
    const result = fakeResult();
    result.effectiveLaunchRodLength = 0.5;
    result.series.time[1] = 0.05;
    result.events.find(e => e.type === 'LAUNCHROD')!.time = 0.05;
    const run = buildSimRun({ result, info, motor, meta: { label: 'C6' }, launch: DEFAULT_CONDITIONS, rocketName: 'Guide test', execMs: 1 });
    // Travel 0 -> 2 m: 0.5 m is a quarter of this synthetic step.
    expect(run.rodExitVelocity).toBeCloseTo(18.4 / 4, 10);
    expect(run.timeToRodDeparture).toBeCloseTo(0.05 / 4, 10);
  });
  it('distinguishes allowance off, while absent and on preserve old conditions keys', () => {
    const before = conditionsKeyOf(DEFAULT_CONDITIONS);
    expect(conditionsKeyOf({ ...DEFAULT_CONDITIONS, launchGuideAllowance: true })).toBe(before);
    expect(conditionsKeyOf({ ...DEFAULT_CONDITIONS, launchGuideAllowance: false })).not.toBe(before);
  });
});

describe('Amendment 1 departure state', () => {
  it('reads zero guided distance at LAUNCHROD, including speed, time, AoA and thrust:weight', () => {
    const result = fakeResult();
    result.effectiveLaunchRodLength = 0;
    result.launchGuideReason = 'single-button';
    result.series.aoa[1] = 0.12;
    result.summary.launchRodVelocity = 999; // event state is authoritative for zero length
    const run = buildSimRun({ result, info, motor, meta: { label: 'C6' }, launch: DEFAULT_CONDITIONS,
      rocketName: 'Single station', execMs: 1 });
    expect(run.timeToRodDeparture).toBe(0.15);
    expect(run.rodExitVelocity).toBe(result.series.velocity[1]);
    expect(run.rodExitAoa).toBe(result.series.aoa[1]);
    expect(run.thrustToWeightAtRod).toBeCloseTo(result.series.thrust[1]! / (result.series.mass[1]!
      * kernelGravity(DEFAULT_CONDITIONS.latitudeDeg, result.series.altitude[1]!)), 10);
    expect([run.timeToRodDeparture, run.rodExitVelocity, run.rodExitAoa, run.thrustToWeightAtRod].every(Number.isFinite)).toBe(true);
    expect(launchGuideExplanation('single-button')).toContain('side by side at one position');
    expect(launchGuideExplanation('single-button')).toContain('Model a rail guide or slide as a launch lug');
    // A new Rail button part is ONE button, so the note says how to make it guide.
    expect(launchGuideExplanation('single-button')).toContain('Number of rail buttons to 2');
    expect(launchGuideExplanation('single-button')).not.toContain('speed 0');
  });
  it('persists the kernel note when unusable rail buttons are ignored for a lug', () => {
    const result = { ...fakeResult(), launchGuideReason: 'lug' as const, launchGuideIgnoredButtons: true };
    const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Rod', execMs: 1 });
    expect(run.launchGuideIgnoredButtons).toBe(true);
    expect(launchGuideExplanation(run.launchGuideReason, run.launchGuideIgnoredButtons)).toContain('were not counted');
    expect(launchGuideExplanation('lug')).not.toContain('were not counted');
  });
});

it('K1 persists completed recovery events including booster branches', () => {
  const result = fakeResult();
  result.events.find((e) => e.type === 'BURNOUT')!.motorMountId = 'main';
  result.branches = [{ name: 'Booster', series: result.series, events: [
    { type: 'STAGE_SEPARATION', time: 3, sourceId: 'booster' }, { type: 'GROUND_HIT', time: 100 },
  ] }];
  const build = () => buildSimRun({ result, info, motor, meta: { label: 'C6' },
    launch: DEFAULT_CONDITIONS, rocketName: 'test', execMs: 1 });
  expect(JSON.parse(JSON.stringify(build())).recoveryEvents).toEqual([
    { type: 'BURNOUT', time: 2, motorMountId: 'main' }, { type: 'STAGE_SEPARATION', time: 3, sourceId: 'booster' },
  ]);
  result.branches[0]!.events.pop();
  expect(build().recoveryEvents).toBeUndefined();
});

it('ROUND3 compares persisted recovery events across fresh ids without hiding event changes', () => {
  const run = buildSimRun({ result: fakeResult(), info, motor, launch: DEFAULT_CONDITIONS,
    rocketName: 'test', execMs: 1, motorDataKey: 'test' });
  const events = (mount: string, stage: string) => [
    { type: 'BURNOUT', time: 2, sourceId: mount, motorMountId: mount, source: 'Mount' },
    { type: 'STAGE_SEPARATION', time: 3, sourceId: stage, source: 'Stage' },
    { type: 'BURNOUT', time: 2, sourceId: mount, motorMountId: mount, source: 'Mount' },
  ];
  const original = idFree({ ...run, recoveryEvents: events('c1', 'c2') });
  expect(idFree({ ...run, recoveryEvents: events('c51', 'c52') })).toStrictEqual(original);
  for (const change of [{ time: 2.1 }, { type: 'STAGE_SEPARATION' }, { source: 'Other' },
    { sourceId: 'c52' }, { motorMountId: 'c52' }]) {
    const changed = events('c51', 'c52');
    Object.assign(changed[0]!, change);
    expect(idFree({ ...run, recoveryEvents: changed })).not.toStrictEqual(original);
  }
  expect(idFree({ ...run, recoveryEvents: events('c1', 'c2').slice(0, 2) })).not.toStrictEqual(original);
  expect(idFree({ ...run, recoveryEvents: undefined })).not.toStrictEqual(original);
});

/**
 * A charge that fires after landing (board Tier 2, EclipseB_38mmRedlineEllis.rkt:
 * an H148R loaded at 30 s fired at 31.54 s, after the ground hit) added deployment
 * rows reading 0 m/s, and as the LAST deployment it took the landing descent rate,
 * which read 0.00. The EventAfterLanding warning says it; the table is the flight.
 */
describe('a recovery charge that fires after landing', () => {
  it('adds no deployment row and leaves the landing device its own descent rate', () => {
    const result = dualDeployResult(20, 5);
    const ground = result.events.findIndex((e) => e.type === 'GROUND_HIT');
    result.events.splice(ground + 1, 0,
      { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 91.5, source: 'Late main' });
    const run = buildSimRun({
      result, info, motor, meta: { label: 'J350-auto', manufacturer: 'AT' },
      launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
    });
    expect(run.deployments.map((d) => d.device)).toEqual(['Drogue', 'Main']);
    expect(run.landingRate).toBeCloseTo(5);
  });
});

/** K3 (board Tier 2): a fitted device that never opened is not "no recovery device". */
describe('a booster whose recovery device never opened', () => {
  const tumbling = () => {
    const base = fakeResult();
    const T_SEP = 2, T_GROUND = 9;
    const t = [T_SEP, 3, T_GROUND];
    return {
      ...base,
      branches: [
        { name: 'Sustainer', events: base.events, series: base.series },
        { name: 'Booster', events: [
          { type: 'STAGE_SEPARATION', time: T_SEP, source: 'Booster' },
          { type: 'TUMBLE', time: 3 }, { type: 'GROUND_HIT', time: T_GROUND },
        ], series: { ...base.series, time: t, mass: t.map(() => 0.5), altitude: [180, 190, 0], velocity: [80, 20, 30] } },
      ],
    } as FlightResult;
  };
  const runWith = (recoveryStages?: string[]) => buildSimRun({
    result: tumbling(), info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'TwoStage', execMs: 1,
    stageMotorInfo: { Booster: { label: 'J420R-0', highPower: true } }, boosterMotors: ['J420R-0'],
    ...(recoveryStages ? { recoveryStages } : {}),
  });
  it('attributes recovery devices by stage id for namesake boosters', () => {
    const result = tumbling();
    const booster = result.branches![1]!;
    const branch = (sourceId: string) => ({ ...booster, events: booster.events.map(e =>
      e.type === 'STAGE_SEPARATION' ? { ...e, sourceId } : e) });
    result.branches = [result.branches![0]!, branch('with'), branch('without')];
    const tree: RocketTree = { components: [
      { type: 'stage', id: 'with', name: 'Booster', children: [{ type: 'parachute', id: 'chute', deployEvent: 'never' }] },
      { type: 'stage', id: 'without', name: 'Booster' },
    ] };
    const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Test', execMs: 1,
      recoveryStages: [], advisoryTree: tree });
    expect(run.branches?.map(b => [b.stageId, b.recoveryFitted])).toEqual([['with', true], ['without', false]]);
  });

  it('says it never opened when the stage carries one', () => {
    const run = runWith(['Booster']);
    expect(run.branches![0]!.recoveryFitted).toBe(true);
    expect(run.comments).toContain("Booster's recovery device never opened");
    expect(flightNotes(run, INITIAL_UNITS).comments).toContainEqual(expect.objectContaining({
      type: 'booster-recovery-never-opened', tier: 'danger', text: expect.stringContaining('recovery device never opened'),
    }));
    expect(run.comments).not.toContain('has NO recovery device');
    expect(run.commentAcks?.[commentsOf(run).findIndex(c => c.text.includes('recovery device never opened'))] ?? null).toBeNull();
  });

  it('Dec21:S7a-2 leaves deployment and landing unconfirmed when the booster stops airborne', () => {
    const result = tumbling();
    const branch = result.branches![1]!;
    branch.events = branch.events.filter(e => e.type === 'STAGE_SEPARATION');
    branch.events.push({ type: 'SIMULATION_END', time: 9 });
    const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Time limit', execMs: 1,
      stageMotorInfo: { Booster: { highPower: true } }, recoveryStages: ['Booster'] });
    expect.soft(run.simWarnings?.some(w => w.key === 'INCOMPLETE_FLIGHT')).toBe(true);
    expect.soft(run.comments).not.toContain('recovery device never opened');
    expect(run.comments).toContain('deployment and landing are unconfirmed');
  });

  it('uses the separation stage id to distinguish namesakes with different recovery', () => {
    const result = tumbling();
    result.branches![1]!.events.find(e => e.type === 'STAGE_SEPARATION')!.sourceId = 'fitted';
    result.branches!.push({ ...result.branches![1]!, events: result.branches![1]!.events.map(e =>
      e.type === 'STAGE_SEPARATION' ? { ...e, sourceId: 'bare' } : e) });
    const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'R', execMs: 1,
      recoveryStages: [], recoveryByStage: { fitted: true, bare: false } });
    expect(run.branches!.map(b => b.recoveryFitted)).toEqual([true, false]);
  });

  it('still says it has none when the stage carries none, or when that is not known', () => {
    const run = runWith([]);
    expect(run.comments).toContain('Booster has NO recovery device');
    expect(flightNotes(run, INITIAL_UNITS).comments).toContainEqual(expect.objectContaining({
      type: 'booster-no-recovery', tier: 'danger', text: expect.stringContaining('has NO recovery device'),
    }));
    expect(run.commentAcks?.[commentsOf(run).findIndex(c => c.text.includes('NO recovery device'))] ?? null).toBeNull();
    expect(runWith().comments).toContain('Booster has NO recovery device');
  });
});

/**
 * Review of v0.169 (/code-review): a flight whose ONLY charge fires after landing
 * kept its deployment time, altitude and speed from that late event, and the
 * summary's deploymentVelocity (~0) graded it a SAFE deployment.
 */
describe('a flight whose only recovery charge fires after landing', () => {
  it('has no deployment altitude or speed, and no deployment verdict', () => {
    const result = dualDeployResult(20, 5);
    result.events = result.events.filter((e) => e.type !== 'RECOVERY_DEVICE_DEPLOYMENT');
    const ground = result.events.findIndex((e) => e.type === 'GROUND_HIT');
    result.events.splice(ground + 1, 0, { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 91.5, source: 'Late main' });
    const run = buildSimRun({
      result, info, motor, meta: { label: 'J350-auto', manufacturer: 'AT' },
      launch: DEFAULT_CONDITIONS, rocketName: 'DD', execMs: 1,
    });
    expect(run.deployments).toEqual([]);
    expect(run.velocityAtDeployment).toBeNull();
    expect(run.altitudeAtDeployment ?? null).toBeNull();
    expect(deploymentVerdict(run)).toBeNull();
  });
});

describe('kernelGravity (K17)', () => {
  it('is the kernel’s WGS84 model: 9.780 m/s² at the equator, 9.832 at a pole, falling with height', () => {
    expect(kernelGravity(0, 0)).toBeCloseTo(9.7803267714, 9);
    expect(kernelGravity(90, 0)).toBeCloseTo(9.83218, 4);
    expect(kernelGravity(-90, 0)).toBeCloseTo(kernelGravity(90, 0), 12);
    // WorldCoordinate clamps the latitude to ±90°.
    expect(kernelGravity(120, 0)).toBe(kernelGravity(90, 0));
    // (R / (R + h))² on the kernel's 6,371 km sphere.
    expect(kernelGravity(45, 2000) / kernelGravity(45, 0)).toBeCloseTo((6371000 / 6373000) ** 2, 12);
  });
});

describe('thrust : weight at departure: where the report takes g from (K17)', () => {
  // Zero guided length departs at LAUNCHROD, which is sample 1 of fakeResult.
  const departing = (): FlightResult => {
    const result = fakeResult();
    result.effectiveLaunchRodLength = 0;
    result.launchGuideReason = 'single-button';
    return result;
  };
  it('reads the kernel’s own g series when the payload carries one', () => {
    const result = departing();
    // A g no model would give, so only a read of the series can produce this figure.
    (result.series as unknown as Record<string, number[]>)['g'] = result.series.time.map(() => 9.5);
    const run = buildSimRun({ result, info, motor, meta: { label: 'C6' }, launch: DEFAULT_CONDITIONS,
      rocketName: 'g series', execMs: 1 });
    expect(run.thrustToWeightAtRod).toBeCloseTo(result.series.thrust[1]! / (result.series.mass[1]! * 9.5), 10);
  });
  it.each([
    ['not a number', Number.NaN],
    ['absent', undefined],
  ])('flies the kernel’s 28.61° when the latitude is %s', (_label, latitudeDeg) => {
    const result = departing();
    const launch = { ...DEFAULT_CONDITIONS, latitudeDeg: latitudeDeg as number };
    const run = buildSimRun({ result, info, motor, meta: { label: 'C6' }, launch,
      rocketName: 'no latitude', execMs: 1 });
    expect(run.thrustToWeightAtRod).toBeCloseTo(result.series.thrust[1]! / (result.series.mass[1]!
      * kernelGravity(28.61, DEFAULT_CONDITIONS.launchAltitudeM + result.series.altitude[1]!)), 10);
  });
});


it('OR #2731 stores density altitude from the flown model, including Auto upgrades', () => {
  const launch = { ...DEFAULT_CONDITIONS, launchAltitudeM: 2682, temperatureC: 35 };
  for (const aeroModel of ['classic', 'supersonic', 'auto-supersonic', 'hybrid'] as const) {
    for (const rogersKbf of [false, true]) {
      const run = buildSimRun({ result: fakeResult(), info, motor, meta: { label: 'C6-5' },
        launch, rocketName: 'ISA', execMs: 1, aeroModel, rogersKbf });
      expect(run.densityAltitudeM).toBe(densityAltitudeM(launch, { aeroMode: aeroModel, effectiveKbf: rogersKbf }));
    }
  }
});


it.each(['km/h', 'mph', 'kt'])('preserves defining opening rules in every report branch (%s)', velocity => {
  for (const booster of [false, true]) for (const fallback of [false, true]) for (const fps of [70, 90]) {
    if (booster && fallback) continue;
    const fast = fakeResult();
    fast.series.velocity[5] = fps === 70 ? 21.340001 : 27.432001;
    fast.summary.deploymentVelocity = fps === 70 ? 21.340001 : 27.432001;
    if (fallback) fast.events = fast.events.filter(e => e.type !== 'RECOVERY_DEVICE_DEPLOYMENT');
    const main = fakeResult();
    const result = booster ? { ...main, branches: [
      { name: 'Sustainer', events: main.events, series: main.series },
      { name: 'Booster', events: fast.events, series: fast.series },
    ] } : fast;
    const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Boundary', execMs: 1,
      units: { ...INITIAL_UNITS, velocity } });
    const opening = commentsOf(run).find(c => /opens |Deployment /.test(c.text))!;
    expect(opening.text).toContain(fps + ' ft/s');
  }
});

/**
 * A stored run can lack rocket, motor or manufacturer: loadRuns blanks a
 * non-string one to '' and leaves an absent one undefined. The label must not
 * dangle a separator or print empty brackets (second review of the input lane).
 */
describe('formatRunLabel', () => {
  const blanks = [undefined, '', '   '];
  it('keeps a complete run and an imported summary run as they were', () => {
    expect(formatRunLabel({ rocket: 'Alpha', motor: 'C6-5', manufacturer: 'Estes' })).toBe('Alpha · C6-5 (Estes)');
    expect(formatRunLabel({ rocket: 'Alpha', motor: 'C6-5', manufacturer: '' })).toBe('Alpha · C6-5');
    expect(formatRunLabel({ rocket: '', motor: 'C6-5', manufacturer: 'Estes' })).toBe('C6-5 (Estes)');
    expect(formatRunLabel({ rocket: 'Alpha', motor: '', manufacturer: '', importedSummary: true })).toBe('Alpha · Unknown motor');
    expect(formatRunLabel({ rocket: 'Alpha', motor: '', manufacturer: 'Estes', importedSummary: true })).toBe('Alpha · Unknown motor (Estes)');
    expect(formatRunLabel({ rocket: 'Alpha', motor: 'C6-5', manufacturer: 'Estes', importedSummary: true })).toBe('Alpha · C6-5 (Estes)');
  });
  it.each(blanks.flatMap(rocket => blanks.flatMap(motor => blanks.map(manufacturer => ({ rocket, motor, manufacturer })))))(
    'reads a run with no motor as "Unknown motor": %j', run => {
      expect(formatRunLabel(run as Parameters<typeof formatRunLabel>[0])).toBe('Unknown motor');
    });
  it.each([
    [{ rocket: 'Alpha' }, 'Alpha · Unknown motor'],
    [{ rocket: 'Alpha', motor: '', manufacturer: 'Estes' }, 'Alpha · Unknown motor (Estes)'],
    [{ manufacturer: 'Estes' }, 'Unknown motor (Estes)'],
    [{ rocket: '  ', motor: 'C6-5', manufacturer: '  ' }, 'C6-5'],
  ] as const)('labels a partial run %j as %j', (run, label) => {
    const text = formatRunLabel(run as Parameters<typeof formatRunLabel>[0]);
    expect(text).toBe(label);
    expect(text).not.toMatch(/ · $|\(\s*\)| {2}|undefined/);
  });
});

describe('reconcileRunStability leaves other comments alone (STAB1 final review)', () => {
  const stored = (fields: Record<string, unknown>) => ({ id: 'r', launchStaticMarginCal: 1.5, ...fields }) as unknown as SimRun;
  it('keeps a warning that only begins with a part named "Static margin"', () => {
    const run = stored({ comments: 'Static margin opens at 30.0 m/s — hard opening.', commentLevels: ['warning'] });
    reconcileRunStability(run);
    expect(run.comments).toBe('Static margin opens at 30.0 m/s — hard opening.');
    expect(run.commentLevels).toEqual(['warning']);
  });
  it('drops a stale advisory and a misaligned level list with it', () => {
    const sep = ' | ';
    const run = stored({ comments: ['Static margin 0.85 cal — under-stable.', 'Flight note.'].join(sep), commentLevels: ['warning'] });
    reconcileRunStability(run);
    expect(run.comments).toBe('Flight note.');
    expect(run.commentLevels).toBeUndefined();
  });
  it('leaves older ungraded notes ungraded beside the advisory it rewrites', () => {
    const run = stored({ launchStaticMarginCal: 0.5, comments: 'Landing under Main at 30 ft/s. | Static margin 0.50 cal — under-stable.' });
    for (const pass of [1, 2]) {
      reconcileRunStability(run);
      const { levelsKnown, comments } = flightNotes(run, INITIAL_UNITS);
      expect(run.commentLevels, `pass ${pass}`).toEqual([null, 'warning']);
      expect(levelsKnown).toBe(false);
      expect(comments.map(comment => comment.tier)).toEqual(['information', 'danger']);
      expect(commentsOf(JSON.parse(JSON.stringify(run)) as SimRun).map(comment => comment.level)).toEqual(['info', 'warning']);
      expect([runHasDanger(run), runHasCaution(run)]).toEqual([true, false]);
      expect(runsToCsv([run])).toContain('Landing under Main at 30 ft/s.');
    }
  });
  it('drops misaligned check keys before they can match the shortened comments', () => {
    const opening = 'Main opens at 35 m/s — hard opening.';
    const run = stored({ comments: `Static margin 0.85 cal — under-stable. | ${opening}`,
      commentLevels: ['warning', 'warning'], commentChecks: ['minRodExitVelocity'] });
    reconcileRunStability(run);
    expect(run.comments).toBe(opening);
    expect(run.commentLevels).toEqual(['warning']);
    expect(run).not.toHaveProperty('commentChecks');
  });
});

describe('personal safety verdicts', () => {
  it.each([
    ['Rod-exit speed test', 'rod', undefined, 14.5],
    ['Rod-exit speed test', 'rod', { minRodExitVelocity: 19 }, 18],
    ['Thrust:weight test', 'thrust', undefined, 18],
    ['Thrust:weight test', 'thrust', { minThrustToWeight: 6 }, 18],
  ] as const)('keeps a hard opening from %s with a satisfied %s Batch minimum (%j)', (name, criterion, safetyLimits, exit) => {
    const result = dualDeployResult(10, 4);
    result.events.find(event => event.source === 'Drogue')!.source = name;
    result.series.velocity[2] = 35;
    result.series.thrust.fill(criterion === 'thrust' ? 20 : 40);
    result.summary.launchRodVelocity = exit;
    const flown = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Named drogue', execMs: 1,
      units: INITIAL_UNITS, safetyLimits });
    const criteria: Criteria = { minRodExit: criterion === 'rod' ? exit : null, minThrustToWeight: criterion === 'thrust' ? 1 : null,
      minApogee: null, maxApogee: null, autoDelay: false, includeOOP: false, manufacturers: [], classes: [], impulse: [] };
    const drogue = flown.deployments?.find(d => d.device === name);
    expect(drogue).toMatchObject({ isLanding: false, openingOk: false, velocityAtDeployment: 35 });
    expect(flown.comments).toContain(`${name} opens at`);
    expect(gradeBatchRun(flown, criteria)).toEqual(['danger']);
  });

  it.each([
    [INITIAL_UNITS, '27.42 m/s (89.961 ft/s)', '27.432 m/s (90 ft/s)'],
    [IMPERIAL_UNITS, '89.961 ft/s (27.42 m/s)', '90 ft/s (27.432 m/s)'],
  ] as const)('prints both bounds of a mixed drogue descent band in %j', (units, preferred, ceiling) => {
    const flown = buildSimRun({ result: dualDeployResult(27.425, 4), info, motor, launch: DEFAULT_CONDITIONS,
      rocketName: 'Personal drogue', execMs: 1, units, safetyLimits: { maxDrogueDescentRate: 27.42 } });
    const note = commentsOf(flown).find(c => c.text.startsWith('Descent under Drogue'));
    expect(note?.level).toBe('caution');
    expect(note?.text).toContain(`your preferred ${preferred}`);
    expect(note?.text).toContain(ceiling);
  });

  it.each([
    [INITIAL_UNITS, '27.42 m/s (89.961 ft/s)', '27.432 m/s (90 ft/s)', '27.425 m/s (89.977 ft/s)', '27.5 m/s (90.223 ft/s)'],
    [IMPERIAL_UNITS, '89.961 ft/s (27.42 m/s)', '90 ft/s (27.432 m/s)', '89.977 ft/s (27.425 m/s)', '90.223 ft/s (27.5 m/s)'],
  ] as const)('prints precise mixed opening and drogue Danger comparisons in %j', (units, preferred, ceiling, cautionSpeed, hardSpeed) => {
    const runAt = (opening: number, descent = 10) => {
      const result = dualDeployResult(descent, 4);
      result.series.velocity[2] = opening;
      return buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Mixed recovery limits',
        execMs: 1, units, safetyLimits: { maxDeploymentVelocity: 27.42, maxDrogueDescentRate: 27.42 } });
    };
    const hard = commentsOf(runAt(27.5)).find(c => c.text.startsWith('Drogue opens'));
    expect(hard?.level).toBe('warning');
    expect(hard?.text).toContain(`Drogue opens at ${hardSpeed} — hard opening, past the ${ceiling} limit.`);
    expect(commentsOf(runAt(2, 27.5)).find(c => c.text.startsWith('Descent under Drogue'))).toMatchObject({
      level: 'warning', text: `Descent under Drogue is ${hardSpeed} — past the ${ceiling} limit for a drogue.`,
    });
    const caution = commentsOf(runAt(27.425)).find(c => c.text.startsWith('Drogue opens'));
    expect(caution?.level).toBe('caution');
    expect(caution?.text).toContain(`Drogue opens at ${cautionSpeed} — above your ${preferred} preferred opening speed`);
    expect(runAt(27.4321).comments).toContain(`Drogue opens just above the ${ceiling} limit — hard opening.`);
    expect(runAt(2, 27.4321).comments).toContain(`Descent under Drogue is just above the ${ceiling} limit for a drogue.`);
  });

  it.each([
    [INITIAL_UNITS, '21.34 m/s (70.013 ft/s)', '21.345 m/s (70.03 ft/s)'],
    [IMPERIAL_UNITS, '70.013 ft/s (21.34 m/s)', '70.03 ft/s (21.345 m/s)'],
  ] as const)('prints a default preferred opening precisely with a personal ceiling in %j', (units, preferred, measured) => {
    const result = dualDeployResult(10, 4);
    result.series.velocity[2] = 21.345;
    const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Personal opening ceiling',
      execMs: 1, units, safetyLimits: { warnDeploymentVelocity: 21.35 } });
    const caution = commentsOf(run).find(c => c.text.startsWith('Drogue opens'));
    expect(caution?.level).toBe('caution');
    expect(caution?.text).toContain(`Drogue opens at ${measured} — fast opening, above the preferred ${preferred}; watch for a zippered tube.`);
  });

  it('prints the ground speed at the airspeed\'s precision beside a personal opening bound', () => {
    const result = dualDeployResult(10, 4);
    const ftps = 0.3048;
    result.series['Vs'] = result.series.time.map(() => 340);
    result.series.mach[2] = (90.12 * ftps) / 340;
    result.series.velocity[2] = 90.46 * ftps;
    const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Ground speed precision',
      execMs: 1, units: IMPERIAL_UNITS, safetyLimits: { warnDeploymentVelocity: 90.1 * ftps } });
    const note = commentsOf(run).find(c => c.text.startsWith('Drogue opens'));
    expect(note?.level).toBe('warning');
    expect(note?.text).toContain('opens at 90.12 ft/s');
    expect(note?.text).toContain('It is moving 90.46 ft/s (27.572 m/s) over the ground');
    const fallback = dualDeployResult(10, 4);
    fallback.series['Vs'] = fallback.series.time.map(() => 340);
    fallback.series.mach[2] = (95 * ftps) / 340;
    fallback.series.velocity[2] = 100 * ftps;
    const plain = buildSimRun({ result: fallback, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Default ground speed',
      execMs: 1, units: IMPERIAL_UNITS });
    expect(commentsOf(plain).find(c => c.text.startsWith('Drogue opens'))?.text).toContain('It is moving 100 ft/s (30.5 m/s) over the ground');
  });

  it.each([
    // The descent speed rounds to the target or below it, so the sentence hides it; the ground speed keeps the target's precision.
    ['a hidden ft/s comparison', IMPERIAL_UNITS, 20.1, 20.12, 20.46, 'just above your 20.1 ft/s (6.126 m/s) landing target', '20.46 ft/s (6.236 m/s)'],
    ['a hidden m/s comparison', INITIAL_UNITS, 6.14 / 0.3048, 6.145 / 0.3048, 6.246 / 0.3048, 'just above your 6.14 m/s (20.144 ft/s) landing target', '6.246 m/s (20.492 ft/s)'],
    // A printed descent speed is rounded, so a precise ground speed (20.95) would read below it.
    ['a printed comparison', IMPERIAL_UNITS, 20.1, 20.6, 20.95, 'at 21 ft/s (6.3 m/s) of descent', '21 ft/s (6.4 m/s)'],
    ['the default target', IMPERIAL_UNITS, undefined, 25, 27, 'at 25 ft/s (7.6 m/s) of descent', '27 ft/s (8.2 m/s)'],
  ] as const)('never prints a landing ground speed below the personal target or the descent speed: %s', (_case, units, target, rate, ground, said, drift) => {
    const ftps = 0.3048;
    const run = buildSimRun({ result: dualDeployResult(15, rate * ftps, Math.sqrt(ground ** 2 - rate ** 2) * ftps), info, motor,
      launch: DEFAULT_CONDITIONS, rocketName: 'Landing drift', execMs: 1, units,
      ...(target === undefined ? {} : { safetyLimits: { maxLandingRate: target * ftps } }) });
    const note = commentsOf(run).find(c => c.text.startsWith('Landing under Main'))?.text;
    expect(note).toContain(said);
    expect(note).toContain(`It touches down at ${drift} over the ground`);
  });

  it('never prints an under-0.001 opening as above an under-0.001 bound', () => {
    const opening = dualDeployResult(10, 4);
    opening.series.velocity[2] = 0.00012;
    const open = buildSimRun({ result: opening, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Tiny opening',
      execMs: 1, units: INITIAL_UNITS, safetyLimits: { maxDeploymentVelocity: 0.0001 } });
    const openNote = commentsOf(open).find(c => c.text.startsWith('Drogue opens'));
    expect(openNote?.level).toBe('caution');
    expect(openNote?.text).toContain('Drogue opens just above your');
    expect(openNote?.text).not.toContain('at <0.001');
  });

  it('never prints an under-0.001 drogue descent as past an under-0.001 ceiling', () => {
    // Every one of these speeds reads "<0.001" in m/s and in ft/s, so only the "<" rule can hide the comparison.
    const drogue = buildSimRun({ result: dualDeployResult(0.00014, 4), info, motor, launch: DEFAULT_CONDITIONS,
      rocketName: 'Tiny drogue', execMs: 1, units: INITIAL_UNITS,
      safetyLimits: { maxDrogueDescentRate: 0.0001, warnDrogueDescentRate: 0.00012 } });
    const drogueNote = commentsOf(drogue).find(c => c.text.startsWith('Descent under Drogue'));
    expect(drogueNote?.level).toBe('warning');
    expect(drogueNote?.text).toContain('Descent under Drogue is just above your caution ceiling');
    expect(drogueNote?.text).not.toContain('is <0.001');
  });

  it('uses prose for tiny drogue descent bounds', () => {
    const flown = buildSimRun({ result: dualDeployResult(0.00015, 4), info, motor, launch: DEFAULT_CONDITIONS,
      rocketName: 'Personal drogue', execMs: 1, units: INITIAL_UNITS,
      safetyLimits: { maxDrogueDescentRate: 0.0001, warnDrogueDescentRate: 0.0002 } });
    const note = commentsOf(flown).find(c => c.text.startsWith('Descent under Drogue'));
    expect(note?.level).toBe('caution');
    expect(note?.text).toContain('your preferred rate (under 0.001 m/s');
    expect(note?.text).toContain('your caution ceiling (under 0.001 m/s');
  });

  it.each([
    ['landing', { maxLandingRate: 4 }, 15, 6.08, 20, 2, 'Landing under Main at 6.1 m/s (20 ft/s)'],
    ['rod exit', { minRodExitVelocity: 25 }, 15, 4, 15.04, 2, 'Rod-exit speed 15 m/s (49 ft/s) is below'],
    ['opening', { maxDeploymentVelocity: 10, warnDeploymentVelocity: 15 }, 10, 4, 20, 27.42, 'Drogue opens at 27.42 m/s (89.961 ft/s)'],
    ['drogue', { maxDrogueDescentRate: 10, warnDrogueDescentRate: 25 }, 21.33, 4, 20, 2, 'Descent under Drogue is 21.3 m/s (70 ft/s)'],
  ] as const)('keeps the measured %s speed when only the unused default rounds to it', (_type, safetyLimits, drogue, landing, rodExit, opening, text) => {
    const result = dualDeployResult(drogue, landing);
    result.summary.launchRodVelocity = rodExit;
    result.series.velocity[2] = opening;
    const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Personal limits', execMs: 1,
      units: INITIAL_UNITS, safetyLimits });
    expect(run.comments).toContain(text);
  });

  it('keeps the base metric landing and drogue caution sentences near default bounds', () => {
    const run = buildSimRun({ result: dualDeployResult(27.4, 6.2), info, motor,
      launch: DEFAULT_CONDITIONS, rocketName: 'Default limits', execMs: 1, units: INITIAL_UNITS });
    expect(run.comments).toContain('Landing under Main at 6.2 m/s (20 ft/s) of descent');
    expect(run.comments).toContain('Descent under Drogue is 27.4 m/s (90 ft/s) — above the preferred 21.3 m/s (70 ft/s), in the caution band up to 27.4 m/s (90 ft/s).');
  });

  it.each([
    [7.13, 7.02, '7.02 m/s (23.031 ft/s)'],
    [7.06, 7.05, '7.05 m/s (23.13 ft/s)'],
  ])('reports a %s m/s landing against %s m/s without contradicting the cutoff in ft/s', (rate, cutoff, label) => {
    const run = buildSimRun({ result: dualDeployResult(15, rate), info, motor, launch: DEFAULT_CONDITIONS,
      rocketName: 'Personal landing', execMs: 1, units: INITIAL_UNITS, safetyLimits: { maxLandingRate: cutoff } });
    expect(run.safeLandingRate).toBe(false);
    expect(commentsOf(run).find(c => c.text.startsWith('Landing under Main'))?.text)
      .toContain(`Landing under Main just above your ${label}`);
  });

  it.each([
    [49.45, 49.5, '49.5 ft/s (15.088 m/s)'],
    [47.45, 47.5, '47.5 ft/s (14.478 m/s)'],
  ])('uses direction when a %s ft/s rod exit crosses the %s ft/s minimum in m/s only', (rate, cutoff, label) => {
    const result = fakeResult();
    result.summary.launchRodVelocity = uiToSi('velocity', 'ft/s', rate);
    const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Personal exit',
      execMs: 1, units: IMPERIAL_UNITS, safetyLimits: { minRodExitVelocity: uiToSi('velocity', 'ft/s', cutoff) } });
    expect(run.safeLiftoffSpeed).toBe(false);
    expect(commentsOf(run).find(c => c.text.startsWith('Rod-exit speed'))?.text)
      .toContain(`Rod-exit speed just below your ${label} minimum`);
  });

  it.each([
    [IMPERIAL_UNITS, 69.55, 65, 69.6, '65 ft/s (19.812 m/s)', '69.6 ft/s (21.214 m/s)'],
    [INITIAL_UNITS, 20.055, 18, 20.06, '18 m/s (59.055 ft/s)', '20.06 m/s (65.814 ft/s)'],
  ] as const)('checks both drogue caution bounds with %s units and descent %s', (units, rate, preferred, ceiling, target, high) => {
    const velocity = (value: number) => uiToSi('velocity', units.velocity, value);
    const run = buildSimRun({ result: dualDeployResult(velocity(rate), 4), info, motor, launch: DEFAULT_CONDITIONS,
      rocketName: 'Personal drogue', execMs: 1, units, safetyLimits: {
        maxDrogueDescentRate: velocity(preferred), warnDrogueDescentRate: velocity(ceiling),
      } });
    const note = commentsOf(run).find(c => c.text.startsWith('Descent under Drogue'));
    expect(note?.level).toBe('caution');
    expect(note?.text).toContain(`Descent under Drogue is above your preferred ${target}`);
    expect(note?.text).toContain(`just below your ${high} caution ceiling`);
  });

  it.each([
    [1.9999, 2, { minStaticMargin: 2 }, 'just below your 2 cal minimum'],
    [1.9999, 1, { minStaticMargin: 2 }, 'just below your 2 cal minimum'],
    [4.0001, 1, { maxStaticMargin: 4 }, 'just above your 4 cal maximum'],
    [1.7499, 1.75, { minStaticMargin: 2 }, 'just below the 1.750 cal length floor'],
    [-0.0001, -1, { minStaticMargin: -1, maxStaticMargin: -0.0004 }, 'just above your >-0.001 cal maximum'],
  ] as const)('uses direction if a measured %s cal rounds to its bound', (launchStaticMarginCal, stabilityFloorCal, safetyLimits, text) => {
    const run = { launchStaticMarginCal, stabilityFloorCal, safetyLimits, comments: 'Static margin 0 cal.' } as SimRun;
    reconcileRunStability(run);
    expect(run.comments).toContain(text);
  });
  it.each([
    ['minRodExitVelocity', 25, 'safeLiftoffSpeed', 'Rod-exit speed'],
    ['minThrustToWeight', 100, 'safeThrustToWeight', 'Thrust:weight'],
    ['minStaticMargin', 2.5, 'staticMarginState', 'Static margin'],
    ['maxStaticMargin', 1.1, 'staticMarginState', 'Static margin'],
  ] as const)('changes only the %s verdict', (key, value, flag, note) => {
    const launch = { ...DEFAULT_CONDITIONS, windAverage: 0 };
    const input = { result: fakeResult(), info, motor, launch, rocketName: 'Personal limits', execMs: 1 };
    const before = buildSimRun(input);
    const after = buildSimRun({ ...input, safetyLimits: { [key]: value } });
    expect(after[flag]).not.toBe(before[flag]);
    for (const other of ['safeLiftoffSpeed', 'safeThrustToWeight', 'staticMarginState', 'safeDeployment', 'safeLandingRate'] as const) {
      if (other !== flag) expect(after[other], other).toBe(before[other]);
    }
    if (flag === 'staticMarginState') expect(runStabilityState(after)).toBe(after[flag]);
    expect(commentsOf(after).find(c => c.text.startsWith(note))?.text).toContain("the app's default");
  });

  it.each([
    ['maxDeploymentVelocity', 24, 23, 'caution', true, 'caution', 'caution'],
    ['warnDeploymentVelocity', 32, 30, false, 'caution', false, false],
    ['maxDrogueDescentRate', 24, 23, 'caution', 'caution', 'caution', true],
    ['warnDrogueDescentRate', 32, 30, false, false, false, 'caution'],
  ] as const)('keeps opening and drogue descent separate with %s', (key, value, rate, openingBefore, openingAfter, drogueBefore, drogueAfter) => {
    const fly = (safetyLimits?: Partial<SafetyLimits>) => buildSimRun({
      result: dualDeployResult(rate, 4), info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Personal recovery', execMs: 1, safetyLimits,
    });
    const before = fly();
    const after = fly({ [key]: value });
    expect(deploymentVerdict(before)).toBe(openingBefore);
    expect(deploymentVerdict(after)).toBe(openingAfter);
    expect(after.safeDeployment).toBe(openingAfter);
    expect(descentVerdict(before.deployments[0]!)).toBe(drogueBefore);
    expect(descentVerdict(after.deployments[0]!, effectiveSafetyLimits(after.safetyLimits))).toBe(drogueAfter);
    expect(after.safeLandingRate).toBe(before.safeLandingRate);
  });
});

it('types the rod-exit, thrust-to-weight and under-stable report Dangers from a kernel flight', async () => {
  const tree = defaultTree();
  const mountId = motorMounts(tree)[0]!.id!;
  const mounted = testMotor(false, 5);
  const { result, run } = await simulateDesign({
    tree,
    mountMotors: { [mountId]: { ...mounted, spec: { ...mounted.spec, diameter: 0.018, length: 0.07, cgX: 0.035 } } },
    launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, savedConfigs: [],
    activeConfigId: null, unmatchedRefs: {},
  }, {
    aero: { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false },
    safetyLimits: { minRodExitVelocity: 150, minThrustToWeight: 100, minStaticMargin: 2.5 },
  });
  expect(result.events.some(event => event.type === 'LAUNCHROD')).toBe(true);
  const notes = flightNotes(run, INITIAL_UNITS).comments;
  for (const [type, prefix] of [
    ['rod-exit-low', 'Rod-exit speed'], ['thrust-to-weight-low', 'Thrust:weight'], ['static-margin-under', 'Static margin'],
  ] as const) expect.soft(notes.find(entry => entry.text.startsWith(prefix))).toMatchObject({ type, tier: 'danger' });
}, 60_000);

it('keeps recovery types even when names resemble other note types', () => {
  const buildWith = (names: string[]) => {
    const result = dualDeployResult(30, 10);
    result.events.filter(event => event.type === 'RECOVERY_DEVICE_DEPLOYMENT').forEach((event, i) => { event.source = names[i]!; });
    return flightNotes(buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Names', execMs: 0 }), INITIAL_UNITS);
  };
  const normal = buildWith(['Drogue', 'Main']);
  const renamed = buildWith(['Rod-exit speed', '[Warning.NO_RECOVERY_DEVICE]']);
  expect(renamed.comments.map(note => note.type)).toEqual(normal.comments.map(note => note.type));
  expect(renamed.comments.some(note => note.type === 'drogue-descent' && note.text.includes('Rod-exit speed'))).toBe(true);
  expect(renamed.comments.some(note => note.type === 'landing-rate' && note.text.includes('[Warning.NO_RECOVERY_DEVICE]'))).toBe(true);
});

it.each([
  { name: 'aligned', types: ['ground-wind', 'static-margin-under', 'opening-speed'], valid: ['ground-wind', 'static-margin-under', 'opening-speed'] },
  { name: 'short', types: ['ground-wind'], valid: undefined },
  { name: 'long', types: ['ground-wind', null, null, 'opening-speed'], valid: undefined },
  { name: 'not an array', types: 'abc', valid: undefined },
  { name: 'unknown ID', types: ['future', 'static-margin-under', 'opening-speed'], valid: [null, 'static-margin-under', 'opening-speed'] },
])('preserves report type alignment through each transformation ($name)', ({ types, valid }) => {
  const run = {
    comments: 'Surface wind high | Static margin 0.75 cal — under-stable. | Fast opening',
    commentLevels: ['caution', 'warning', 'warning'],
    commentChecks: [null, 'minStaticMargin', 'maxDeploymentVelocity'],
    commentTypes: types, launchStaticMarginCal: 1.5,
  } as unknown as SimRun;
  expect(commentTypesOf(run)).toEqual(valid);
  expect(flightNotes(run, INITIAL_UNITS).comments.map(entry => entry.type))
    .toEqual([valid?.[0] ?? undefined, valid?.[1], valid?.[2]]);
  const appended = { ...run };
  appendRunComment('delay-offset', appended, 'Delay advice', 'info');
  expect(appended.commentTypes).toEqual(valid && [...valid, 'delay-offset']);
  const filtered = withoutUnavailableSafetyComments({ ...run, safetyLimits: { minStaticMargin: NaN } });
  expect(filtered.comments).toBe('Surface wind high | Fast opening');
  expect(filtered.commentTypes).toEqual(valid && [valid[0], valid[2]]);
  expect(comparable(run as FreshSimRun).commentTypes).toEqual(valid);
  reconcileRunStability(run);
  expect(run.comments).toBe('Surface wind high | Fast opening');
  expect(run.commentTypes).toEqual(valid && [valid[0], valid[2]]);
});

it('uses producer evidence when a recovery name resembles an old stability advisory', () => {
  const run = {
    comments: 'Static margin 0.8 cal opens at 30 m/s | Static margin 0.75 cal — under-stable.',
    commentLevels: ['warning', 'warning'],
    commentTypes: ['opening-speed', 'static-margin-under'],
    launchStaticMarginCal: 1.5,
  } as SimRun;
  reconcileRunStability(run);
  expect(run.comments).toBe('Static margin 0.8 cal opens at 30 m/s');
  expect(run.commentTypes).toEqual(['opening-speed']);
});

it.each([
  { margin: 0.8, floor: 0.7, type: 'static-margin-short', text: 'rocket this short' },
  { margin: 3.5, floor: 1, type: 'static-margin-over', text: 'weathercocks readily' },
] as const)('retags a replaced under-stable advisory as $type', ({ margin, floor, type, text }) => {
  const run = {
    comments: 'Surface wind high | Static margin 0.75 cal — under-stable. | Fast opening',
    commentLevels: ['caution', 'warning', 'warning'],
    commentTypes: ['ground-wind', 'static-margin-under', 'opening-speed'],
    launchStaticMarginCal: margin, stabilityFloorCal: floor,
  } as SimRun;
  reconcileRunStability(run);
  expect(run.commentTypes).toEqual(['ground-wind', type, 'opening-speed']);
  expect(flightNotes(run, INITIAL_UNITS).comments[1]).toMatchObject({
    type, tier: 'caution', text: expect.stringContaining(text),
  });
});

it.each([
  { name: 'all aligned', fields: {}, levelsKnown: true },
  { name: 'fewer levels', fields: { commentLevels: ['caution'] } },
  { name: 'more levels', fields: { commentLevels: ['caution', 'warning', 'info', 'info'] } },
  { name: 'missing levels', fields: { commentLevels: undefined } },
  { name: 'non-array levels with the right length', fields: { commentLevels: 'abc' } },
  { name: 'fewer comments', fields: { comments: 'Wind | Opening fast' } },
  { name: 'more comments', fields: { comments: 'Wind | Opening fast | Model limit | One more note' } },
])('reads comment types and levels only when aligned ($name)', ({ fields, levelsKnown = false }) => {
  const types = ['ground-wind', 'opening-speed', 'barrowman-fast-model-limit'];
  const run = {
    comments: 'Wind | Opening fast | Model limit',
    commentLevels: ['caution', 'warning', 'info'],
    commentTypes: types, ...fields,
  } as SimRun;
  expect(commentTypesOf(run)).toEqual(levelsKnown ? types : undefined);
  expect(flightNotes(run, INITIAL_UNITS).levelsKnown).toBe(levelsKnown);
});
