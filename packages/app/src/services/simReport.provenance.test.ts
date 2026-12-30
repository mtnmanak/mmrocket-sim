import { describe, expect, it } from 'vitest';
import type { MountMotor } from '../model/design.js';
import { DEFAULT_CONDITIONS } from '../components/LaunchPanel.js';
import { probeFlight, testResolution } from './autoDelay.testSupport.js';
import { canReplayDelays, delayMountsOf, solveAutoDelays } from './autoDelaySolver.js';
import { labelMotor } from './motorLabels.testSupport.js';
import { mountMotorFromDb } from './motorMatch.js';
import { withAuto } from './mountDelayEdits.js';
import { matchingRecoveryEvents } from './recoveryFlight.js';
import { flightDataForExport } from './orkFlightData.js';
import { applyCatalogueCurveChoice } from './thrustcurve.js';
import {
  changedSinceRun, conditionsKeyOf, designMatchKeyOf, motorDataKeyOf, motorSetKeyOf, runMatchesDesign, runMatchesReplayDesign, shortHash,
  PHYSICS_REVISION, previousAutoDelayRuns, type DesignMatchInput, type DesignMatchKey, type SimRun,
} from './simReport.js';

/**
 * THE RUN-PROVENANCE KEY, pinned (audit 2026-09-22). It used to be produced in
 * App.tsx and parsed here, and assembled term by term in four places there, so
 * nothing could test it: a changed format would have passed CI while every run
 * in every user's history started reading "the motor changed".
 *
 * The literals below ARE the persisted format. A change that makes one of them
 * fail is a change to what every stored run carries — do it only with a
 * migration, never by updating the literal.
 */

const mm = (over: {
  designation?: string; delay?: number; manufacturer?: string; exMotorId?: string;
  event?: MountMotor['ignition']['event']; igDelay?: number;
} = {}): MountMotor => ({
  label: 'x',
  spec: { designation: over.designation ?? 'C6', ejectionDelay: over.delay ?? 5,
    times: [0, 0.1, 1], thrusts: [0, 10, 0], masses: [0.02, 0.018, 0.01],
    length: 0.07, diameter: 0.018, cgX: 0.035 },
  meta: {
    label: 'x',
    ...(over.manufacturer !== undefined ? { manufacturer: over.manufacturer } : { manufacturer: 'Estes' }),
    ...(over.exMotorId ? { exMotorId: over.exMotorId } : {}),
  },
  ignition: { event: over.event ?? 'automatic', delay: over.igDelay ?? 0 },
}) as unknown as MountMotor;

describe('motorSetKeyOf — the persisted format', () => {
  it('writes mount:identity:delay:event:ignitionDelay, one entry per mount', () => {
    expect(motorSetKeyOf([['m1', mm()]], 0)).toBe('m1:Estes/C6:5:automatic:0');
  });

  it('sorts the entries, so assignment order never changes the key', () => {
    const booster = mm({ designation: 'D12', delay: 0 });
    const sustainer = mm({ designation: 'C6', delay: 7, event: 'burnout', igDelay: 1 });
    const key = 'b:Estes/D12:0:automatic:0|s:Estes/C6:7:burnout:1';
    expect(motorSetKeyOf([['s', sustainer], ['b', booster]], 0)).toBe(key);
    expect(motorSetKeyOf([['b', booster], ['s', sustainer]], 0)).toBe(key);
  });

  it('keys an EX motor on its library entry, and a plugged motor as Infinity', () => {
    expect(motorSetKeyOf([['m1', mm({ manufacturer: 'EX', exMotorId: 'ex:cti-j350', delay: Infinity })]], 0))
      .toBe('m1:ex:cti-j350:Infinity:automatic:0');
  });

  it('appends the weighed hardware ONLY when there is some, to 0.1 g', () => {
    expect(motorSetKeyOf([['m1', mm()]], 0)).not.toContain('|hw:');
    expect(motorSetKeyOf([['m1', mm()]], 0.01234)).toBe('m1:Estes/C6:5:automatic:0|hw:123');
  });

  it('carries the SPEC delay: an auto-delay pick keys the same as the same motor typed', () => {
    // The optimum is only known after flying, so a key built before a flight
    // cannot contain it; what a run flew is SimRun.delayS.
    const auto = { ...mm({ delay: 7 }), meta: { ...mm().meta, autoDelay: true } } as MountMotor;
    expect(motorSetKeyOf([['m1', auto]], 0)).toBe(motorSetKeyOf([['m1', mm({ delay: 7 })]], 0));
  });

  it('writes every event the kernel knows exactly as stored — no stored run moves', () => {
    for (const event of ['automatic', 'launch', 'ejectioncharge', 'burnout', 'never'] as const) {
      expect(motorSetKeyOf([['m1', mm({ event, igDelay: 1 })]], 0)).toBe(`m1:Estes/C6:5:${event}:1`);
    }
    // A spelling the kernel normalises flies the same event, and keeps its key too.
    expect(motorSetKeyOf([['m1', mm({ event: 'EJECTION_CHARGE' as never })]], 0))
      .toBe('m1:Estes/C6:5:EJECTION_CHARGE:0');
  });

  /**
   * An event the kernel does not know is REFUSED at the write since the
   * 22 September audit (flightRunner.writeMountMotor): the motor stays off the
   * handle. Hashed raw, a run stored before that — flown WITH the motor, on
   * AUTOMATIC, 240.34 m on the seam review's two-mount design — kept matching,
   * and Show charts re-flew it at 122.06 m without the motor, under the stored
   * run's name (seam review of audit 2026-09-22).
   */
  it('spells an event the kernel refuses differently, so a run flown before the refusal stops matching', () => {
    const side = mm({ event: 'bogus' as never });
    const set: [string, MountMotor][] = [['mount', mm()], ['side', side]];
    const key = motorSetKeyOf(set, 0);
    expect(key).toBe('mount:Estes/C6:5:automatic:0|side:Estes/C6:5:refused:bogus:0');
    // The v0.137 stamp of the same set.
    const stored = { ...INPUT_RUN, motorSetKey: 'mount:Estes/C6:5:automatic:0|side:Estes/C6:5:bogus:0' } as SimRun;
    const cur = designMatchKeyOf({ ...INPUT, assigned: set });
    expect(runMatchesDesign(stored, cur)).toBe(false);
    expect(changedSinceRun(stored, cur)).toEqual(['the motor']);
    // A run flown NOW, without the refused motor, still matches itself.
    expect(runMatchesDesign({ ...stored, motorDataKey: cur.motorDataKey, motorSetKey: key,
      delayResolution: testResolution([['mount', mm()]], [5]),
    } as SimRun, cur)).toBe(true);
  });
});

/**
 * A current run with the v0.137 key format for INPUT (below). Historical key
 * strings stay literal; delay evidence and the current physics stamp are
 * modern so these key-format tests are isolated from atmosphere upgrades.
 */
const DEFAULT_CONDITIONS_KEY =
  'latitudeDeg=28.61|launchAltitudeM=0|launchRodAngleDeg=0|launchRodLengthM=1|pressureHPa=|temperatureC=|windAverage=0|windStdDev=0';
const INPUT_RUN = {
  physicsRevision: PHYSICS_REVISION,
  delayResolution: testResolution([['m1', mm()]], [5]),
  designKey: shortHash('{"stages":[1]}'),
  motorSetKey: 'm1:Estes/C6:5:automatic:0',
  motorDataKey: motorDataKeyOf([['m1', mm()]]),
  conditionsKey: DEFAULT_CONDITIONS_KEY,
  aeroModel: 'classic',
  rogersKbf: true,
} as SimRun;

/**
 * THE PAD'S AIR IS HASHED AS FLOWN (seam review of audit 2026-09-22).
 * `kernelSimOptions` has flown the pad through `padAir` since the audit: a
 * temperature or pressure outside the panel's envelope flies BLANK (the site's
 * standard day) and the altitude is clamped to 0–10,000 m. Hashed raw, a run
 * stored before that at such a value kept matching the design, and Show charts
 * and the flight-data download re-flew it in different air under its name —
 * 39.75 m stored, 280.38 m re-flown, for a pressure of 1013.25 typed into
 * RASAero's in-Hg field.
 */
describe('conditionsKeyOf — the pad air as it is flown', () => {
  it('keeps every in-envelope key byte-identical, so no stored run moves', () => {
    expect(conditionsKeyOf(DEFAULT_CONDITIONS)).toBe(DEFAULT_CONDITIONS_KEY);
    // The envelope's own bounds are inside it.
    expect(conditionsKeyOf({ ...DEFAULT_CONDITIONS, temperatureC: 60, pressureHPa: 300, launchAltitudeM: 10000 }))
      .toBe('latitudeDeg=28.61|launchAltitudeM=10000|launchRodAngleDeg=0|launchRodLengthM=1|pressureHPa=300'
        + '|temperatureC=60|windAverage=0|windStdDev=0');
    expect(conditionsKeyOf({ ...DEFAULT_CONDITIONS, temperatureC: -60, pressureHPa: 1100, timeStepS: 0.02 }))
      .toBe('latitudeDeg=28.61|launchAltitudeM=0|launchRodAngleDeg=0|launchRodLengthM=1|pressureHPa=1100'
        + '|temperatureC=-60|timeStepS=0.02|windAverage=0|windStdDev=0');
  });

  const cases: [string, Partial<typeof DEFAULT_CONDITIONS>, string][] = [
    ['a pressure in the wrong unit', { pressureHPa: 34312.6 }, 'pressureHPa=34312.6'],
    ['a temperature in the wrong unit', { temperatureC: -184.44 }, 'temperatureC=-184.44'],
    ['an altitude above the site range', { launchAltitudeM: 10500 }, 'launchAltitudeM=10500'],
    ['an altitude below it', { launchAltitudeM: -60 }, 'launchAltitudeM=-60'],
  ];
  for (const [what, over, rawSegment] of cases) {
    it(`a run stored at ${what} no longer reads as reproducible`, () => {
      const field = Object.keys(over)[0]!;
      const stored = {
        ...INPUT_RUN,
        conditionsKey: DEFAULT_CONDITIONS_KEY.replace(new RegExp(`${field}=[^|]*`), rawSegment),
      } as SimRun;
      const cur = designMatchKeyOf({ ...INPUT, launch: { ...DEFAULT_CONDITIONS, ...over } });
      expect(runMatchesDesign(stored, cur)).toBe(false);
      expect(changedSinceRun(stored, cur)).toEqual(['the launch conditions']);
    });
  }

  it('hashes an out-of-envelope value as the air it flies', () => {
    expect(conditionsKeyOf({ ...DEFAULT_CONDITIONS, pressureHPa: 34312.6 })).toBe(DEFAULT_CONDITIONS_KEY);
    expect(conditionsKeyOf({ ...DEFAULT_CONDITIONS, temperatureC: -184.44, pressureHPa: 900 }))
      .toBe(conditionsKeyOf({ ...DEFAULT_CONDITIONS, pressureHPa: 900 }));
    expect(conditionsKeyOf({ ...DEFAULT_CONDITIONS, launchAltitudeM: 10500 }))
      .toBe(conditionsKeyOf({ ...DEFAULT_CONDITIONS, launchAltitudeM: 10000 }));
    expect(conditionsKeyOf({ ...DEFAULT_CONDITIONS, launchAltitudeM: -60 })).toBe(DEFAULT_CONDITIONS_KEY);
  });
});

const INPUT: DesignMatchInput = {
  physicsKey: '{"stages":[1]}',
  assigned: [['m1', mm()]],
  hardwareDeltaKg: 0,
  launch: DEFAULT_CONDITIONS,
  aeroMode: 'auto',
  effectiveKbf: true,
  autoSupersonic: false,
  hasNozzle: false,
};

it('needs curve evidence before a legacy flight can describe a scaled loadout', () => {
  const motor = mm();
  const scaled = { ...motor, spec: applyCatalogueCurveChoice(motor.spec, 'fixture', 5.2) };
  const key = designMatchKeyOf({ ...INPUT, assigned: [['m1', scaled]] });
  const run = { ...INPUT_RUN, motorDataKey: undefined };
  expect(changedSinceRun(run, key)).toBeNull();
  expect(runMatchesDesign(run, key)).toBe(false);
  expect(changedSinceRun({ ...run, motorDataKeys: {} }, key)).toBeNull();
  expect(changedSinceRun({ ...run, motorDataKeys: key.motorDataKeys }, key)).toEqual([]);
  expect(changedSinceRun({ ...run, motorDataKey: key.motorDataKey }, key)).toEqual([]);
  expect(changedSinceRun(INPUT_RUN, key)).toEqual(['the motor']);
  expect(changedSinceRun(run, designMatchKeyOf(INPUT))).toEqual([]);
});

it('does not reuse a previous Auto delay without curve evidence for the scaled motor', () => {
  const motor = withAuto(mm(), true);
  const scaled = { ...motor, spec: applyCatalogueCurveChoice(motor.spec, 'fixture', 5.2) };
  const assigned: [string, MountMotor][] = [['m1', scaled]];
  const key = designMatchKeyOf({ ...INPUT, assigned });
  const run = { ...INPUT_RUN, motorSetKey: key.motorSetKey, motorDataKey: undefined, delayResolution: testResolution(assigned, [5]) };
  const request = new Map([['m1', { motor: scaled, motorIdentity: undefined }]]);
  expect(previousAutoDelayRuns([run], key, request).size).toBe(0);
  expect(previousAutoDelayRuns([{ ...run, motorDataKey: key.motorDataKey }], key, request).size).toBe(1);
});

it.each(['single', 'ring', 'changed RMS range'] as const)(
  'replays an older Auto receipt for the %s design without marking it current', async scenario => {
    const e6 = { ...labelMotor('E6-RCT', 'AeroTech', 'fixture-e6'), delays: '4,6,8,P' };
    const reload = { ...labelMotor(scenario === 'ring' ? 'HP-G138T' : 'H128W', 'AeroTech'),
      delays: '4,6,8,10', type: 'reload' as const };
    const mount = (row: typeof e6, delay: number) => {
      const base = mm({ manufacturer: 'AeroTech', designation: row.designation, delay });
      return mountMotorFromDb(row, base.spec, delay, base.ignition, { autoDelay: true });
    };
    const assigned: [string, MountMotor][] = scenario === 'single' ? [['core', mount(e6, 8)]]
      : [['core', mount(reload, 10)], ...(scenario === 'ring' ? [['ring', mount(e6, 8)] as [string, MountMotor]] : [])];
    const former = delayMountsOf(assigned).map(m => m.legacyAuto
      ? { ...m, mode: 'auto' as const, delay: 8, entry: undefined, legacyAuto: undefined }
      : scenario === 'changed RMS range' ? { ...m, constraint: { kind: 'adjustable' as const, minimumDelay: 4, shippedDelay: 10 } } : m);
    const delayResolution = await solveAutoDelays({ mounts: former, budget: { probes: 0 },
      probe: () => probeFlight(assigned.map(([id]) => id), scenario === 'single' ? 10 : 14) });
    expect(delayResolution.policy).toBe(scenario === 'single' ? 'carrier-ballistic-v1' : 'carrier-ballistic-v3');
    const key = designMatchKeyOf({ ...INPUT, assigned });
    const run = JSON.parse(JSON.stringify({ ...INPUT_RUN, ...key, delayResolution,
      delayS: delayResolution.mounts[0]!.flownDelay })) as SimRun;
    const tree = { components: [] };
    expect(changedSinceRun(run, key)).toEqual(['the motor delay policy']);
    expect(runMatchesDesign(run, key)).toBe(false);
    expect(runMatchesReplayDesign(run, key, assigned, 'core', tree)).toBe(true);
    expect(runMatchesReplayDesign(run, { ...key, motorDataKey: 'different-curve' }, assigned, 'core', tree)).toBe(false);
  });

describe('report and replay share provenance checks', () => {
  const key = () => designMatchKeyOf(INPUT);

  it.each(['aeroModel', 'rogersKbf', 'designKey', 'motorSetKey', 'conditionsKey', 'delayResolution'] as const)(
    'does not clear a run missing %s', (field) => {
      const run = { ...INPUT_RUN, [field]: undefined };
      expect(runMatchesDesign(run, key())).toBe(false);
      expect(changedSinceRun(run, key())).toBeNull();
      expect(changedSinceRun(run, { ...key(), conditionsKey: 'changed' })).toEqual(
        field === 'conditionsKey' ? null : ['the launch conditions'],
      );
    },
  );

  it('clears complete unchanged evidence', () => {
    expect(changedSinceRun(INPUT_RUN, key())).toEqual([]);
    expect(runMatchesDesign(INPUT_RUN, key())).toBe(true);
  });

  const changes: [string, Partial<DesignMatchKey>, Partial<SimRun>, string][] = [
    ['design', { designKey: 'changed' }, {}, 'the design'],
    ['motor identity', { motorSetKey: 'changed' }, {}, 'the motor'],
    ['weighed hardware', { motorSetKey: `${INPUT_RUN.motorSetKey}|hw:100` }, {}, 'the weighed pad mass'],
    ['motor data', { motorDataKey: 'changed' }, {}, 'the motor'],
    ['per-mount motor data', {}, { motorDataKeys: { m1: 'changed' } }, 'the motor'],
    ['delay policy', { delayMounts: delayMountsOf([['m1', withAuto(mm(), true)]]) }, {}, 'the motor delay policy'],
    ['conditions', { conditionsKey: 'changed' }, {}, 'the launch conditions'],
    ['aerodynamics', { aeroMode: 'supersonic' }, {}, 'the aerodynamics model'],
    ['Kbf', { effectiveKbf: false }, {}, 'the aerodynamics model'],
    ['hybrid band', { aeroMode: 'hybrid' }, { aeroModel: 'hybrid', hybridBand: [0.5, 2] }, 'the aerodynamics model'],
    ['pressure thrust', { hasNozzle: true }, {}, 'the motor thrust model'],
    ['physics revision', { effectiveKbf: false, physicsRevisions: ['guide-clearance-transition-mass-v1'] },
      { physicsRevision: undefined, rogersKbf: false }, 'the launch-guide and transition-shoulder physics'],
  ];
  it.each(changes)('names changed %s and refuses replay', (_name, current, stored, label) => {
    const run = { ...INPUT_RUN, ...stored };
    const cur = { ...key(), ...current };
    expect(changedSinceRun(run, cur)).toEqual([label]);
    expect(runMatchesDesign(run, cur)).toBe(false);
  });
});

describe('R7 delay policy provenance', () => {
  // Before delayResolution (9855bb63), buildSimRun did not persist meta.autoDelay.
  // The scalar optimum/recommendation was written for fixed flights as well.
  it.each([
    { name: 'single mount at the recommended delay', count: 1, delay: 5, flown: 5, recommended: 5 },
    { name: 'single mount away from its stored delay', count: 1, delay: 5, flown: 3, recommended: 3 },
    { name: 'single plugged mount', count: 1, delay: Infinity, flown: Infinity, recommended: 5 },
    { name: 'multiple mounts', count: 2, delay: 5, flown: 5, recommended: 5 },
  ])('R7: legacy $name stays unknown under either current policy', ({ count, delay, flown, recommended }) => {
    for (const auto of [false, true]) {
      const assigned: [string, MountMotor][] = Array.from({ length: count }, (_, i) =>
        [`m${i + 1}`, withAuto(mm({ delay, manufacturer: 'Fixture' }), auto)]);
      const key = designMatchKeyOf({ ...INPUT, assigned });
      const run = { ...INPUT_RUN, designKey: key.designKey, motorSetKey: key.motorSetKey,
        motorDataKey: undefined, delayResolution: undefined, delayS: flown,
        optimumDelayS: recommended, recommendedDelayS: recommended, flightConfigId: 'cfg',
        recoveryEvents: [{ type: 'BURNOUT', time: 2, motorMountId: 'm1' }],
      } as SimRun;
      expect(changedSinceRun(run, key)).toBeNull();
      expect(runMatchesDesign(run, key)).toBe(false);
      expect(matchingRecoveryEvents([run], key, () => undefined)).toBeUndefined();
      const exportInput = { runs: [run], assigned,
        savedConfigs: [{ id: 'cfg', name: 'Config', isDefault: true, motors: Object.fromEntries(assigned) }],
        activeConfigId: 'cfg', mountIds: assigned.map(([id]) => id), ...key, model: key,
        hasNozzle: false, motorSetKeyOf, hardwareDeltaKg: 0, primaryMountOf: () => 'm1' };
      expect(flightDataForExport(exportInput)).toEqual({});
      // An older run with a complete recorded vector can still qualify even
      // without the later motor-data fingerprints; no policy is guessed.
      const known = { ...run, delayS: auto ? 5 : delay,
        delayResolution: testResolution(assigned, assigned.map(() => auto ? 5 : delay)) };
      expect(changedSinceRun(known, key)).toEqual([]);
      expect(runMatchesDesign(known, key)).toBe(true);
      expect(matchingRecoveryEvents([known], key, () => undefined)).toEqual(run.recoveryEvents);
      expect(flightDataForExport({ ...exportInput, runs: [known] }).cfg).toBeDefined();
    }
  });

  it.each([false, true])('rejects a same-number policy toggle from Auto=%s on either mount', (auto) => {
    const fixture = withAuto(mm({ delay: 7, manufacturer: 'Fixture' }), auto);
    const assigned: [string, MountMotor][] = [['m1', fixture], ['m2', fixture]];
    const key = designMatchKeyOf({ ...INPUT, assigned });
    const run = { ...INPUT_RUN, ...key, flightConfigId: 'cfg',
      delayResolution: testResolution(assigned, auto ? [4, 6] : [7, 7]),
      recoveryEvents: [{ type: 'BURNOUT', time: 2, motorMountId: 'm1' }],
    } as SimRun;
    expect(changedSinceRun(run, key)).toEqual([]);
    expect(runMatchesDesign(run, key)).toBe(true);
    expect(matchingRecoveryEvents([run], key, () => undefined)).toEqual(run.recoveryEvents);
    for (const index of [0, 1]) {
      const changed = assigned.map(([id, motor], i): [string, MountMotor] => [id, i === index ? withAuto(motor, !auto) : motor]);
      const current = designMatchKeyOf({ ...INPUT, assigned: changed });
      expect(current.motorSetKey).toBe(key.motorSetKey);
      expect(changedSinceRun(run, current)).toEqual(['the motor delay policy']);
      expect(runMatchesDesign(run, current)).toBe(false);
      expect(matchingRecoveryEvents([run], current, () => undefined)).toBeUndefined();
      expect(flightDataForExport({ runs: [run], assigned: changed, savedConfigs: [{ id: 'cfg', name: 'Config', isDefault: true, motors: Object.fromEntries(changed) }],
        activeConfigId: 'cfg', mountIds: ['m1', 'm2'], ...current, model: current, hasNozzle: false,
        motorSetKeyOf, hardwareDeltaKg: 0, primaryMountOf: () => 'm1',
      })).toEqual({});
    }
    expect(runMatchesDesign(run, designMatchKeyOf({ ...INPUT, assigned: [...assigned].reverse() }))).toBe(true);
  });

  it.each(['missing', 'malformed', 'partial'] as const)('keeps %s delay evidence unknown and refuses recovery and export', (kind) => {
    const assigned: [string, MountMotor][] = [['m1', mm()], ['m2', mm()]];
    const key = designMatchKeyOf({ ...INPUT, assigned });
    const evidence = testResolution(assigned, [5, 5]);
    const run = { ...INPUT_RUN, ...key, flightConfigId: 'cfg', delayS: 5,
      recoveryEvents: [], delayResolution: kind === 'missing' ? undefined
        : kind === 'partial' ? { ...evidence, mounts: evidence.mounts.slice(0, 1) }
          : { ...evidence, probes: -1 },
    } as SimRun;
    expect(changedSinceRun(run, key)).toBeNull();
    expect(runMatchesDesign(run, key)).toBe(false);
    expect(matchingRecoveryEvents([run], key, () => undefined)).toBeUndefined();
    expect(changedSinceRun(run, { ...key, conditionsKey: 'changed' })).toEqual(['the launch conditions']);
    expect(flightDataForExport({ runs: [run], assigned, savedConfigs: [{ id: 'cfg', name: 'Config', isDefault: true, motors: Object.fromEntries(assigned) }],
      activeConfigId: 'cfg', mountIds: ['m1', 'm2'], ...key, model: key, hasNozzle: false,
      motorSetKeyOf, hardwareDeltaKg: 0, primaryMountOf: () => 'm1',
    })).toEqual({});
    expect(run.delayResolution).toEqual(kind === 'missing' ? undefined
      : kind === 'partial' ? { ...evidence, mounts: evidence.mounts.slice(0, 1) } : { ...evidence, probes: -1 });
  });
});

describe('R7 historical Batch manufacturer omission', () => {
  const assigned = (auto: boolean, manufacturer = 'Acme', designation = 'E22'): [string, MountMotor][] => [
    ['target', mm()], ['side', withAuto(mm({ manufacturer, designation }), auto)],
  ];
  const savedBatch = (auto: boolean): SimRun => {
    const motors = assigned(auto);
    const evidence = testResolution(motors, [5, 5]);
    evidence.mounts[1]!.motorIdentity = '/E22';
    // Serialize the pre-fix Batch shape: the provenance retained manufacturer,
    // while flyLegs dropped it from the background motor's delay evidence.
    return JSON.parse(JSON.stringify({
      ...INPUT_RUN, id: 'old-batch', when: 1,
      motorSetKey: 'side:Acme/E22:5:automatic:0|target:Estes/C6:5:automatic:0',
      motorDataKey: motorDataKeyOf(motors),
      motorDataKeys: Object.fromEntries(motors.map((m) => [m[0], motorDataKeyOf([m])])),
      delayResolution: evidence,
      recoveryEvents: [{ type: 'BURNOUT', time: 2, motorMountId: 'side' }],
    })) as SimRun;
  };

  it.each([false, true])('matches serialized Auto=%s evidence and supplies recovery without rewriting it', (auto) => {
    const run = savedBatch(auto);
    const before = JSON.stringify(run);
    const key = designMatchKeyOf({ ...INPUT, assigned: assigned(auto) });
    expect(changedSinceRun(run, key)).toEqual([]);
    expect(runMatchesDesign(run, key)).toBe(true);
    expect(canReplayDelays(run.delayResolution, assigned(auto), 'target', 5, true)).toBe(true);
    expect(matchingRecoveryEvents([run], key, () => undefined)).toEqual(run.recoveryEvents);
    expect(JSON.stringify(run)).toBe(before);
    // Fingerprints were not always persisted; the run's named identity is still evidence.
    const older = { ...run, motorDataKey: undefined, motorDataKeys: undefined };
    expect(runMatchesDesign(older, key)).toBe(true);
  });

  it.each([false, true])('still rejects a same-delay toggle from Auto=%s', (auto) => {
    const run = savedBatch(auto);
    const key = designMatchKeyOf({ ...INPUT, assigned: assigned(!auto) });
    expect(run.motorSetKey).toBe(key.motorSetKey);
    expect(changedSinceRun(run, key)).toEqual(['the motor delay policy']);
    expect(runMatchesDesign(run, key)).toBe(false);
    expect(canReplayDelays(run.delayResolution, assigned(!auto), 'target', 5, true)).toBe(false);
    expect(matchingRecoveryEvents([run], key, () => undefined)).toBeUndefined();
  });

  it.each([
    ['different designation', 'side:Acme/E20:5:automatic:0|target:Estes/C6:5:automatic:0'],
    ['different mount', 'other:Acme/E22:5:automatic:0|target:Estes/C6:5:automatic:0'],
    ['duplicate mount', 'side:Acme/E22:5:automatic:0|side:Other/E22:5:automatic:0'],
    ['EX identity', 'side:ex:Acme/E22:5:automatic:0|target:Estes/C6:5:automatic:0'],
    ['missing key', undefined],
  ])('refuses %s through the motor provenance guard', (_, motorSetKey) => {
    const run = { ...savedBatch(false), motorSetKey };
    const key = designMatchKeyOf({ ...INPUT, assigned: assigned(false) });
    expect(runMatchesDesign(run, key)).toBe(false);
    expect(matchingRecoveryEvents([run], key, () => undefined)).toBeUndefined();
    expect(changedSinceRun(run, key)).toEqual(motorSetKey ? ['the motor'] : null);
  });

  it.each(['/E22', 'Acme/E22', 'catalogue-id', 'Other/E22'])('uses the run motor keys independently of evidence identity %s', (identity) => {
    const run = savedBatch(false);
    run.delayResolution!.mounts[1]!.motorIdentity = identity;
    const key = designMatchKeyOf({ ...INPUT, assigned: assigned(false) });
    expect(runMatchesDesign(run, key)).toBe(true);
    expect(changedSinceRun(run, key)).toEqual([]);
  });

  it('preserves vendor, curve fingerprint and fixed-delay guards', () => {
    const run = savedBatch(false);
    const key = designMatchKeyOf({ ...INPUT, assigned: assigned(false) });
    const otherVendor = designMatchKeyOf({ ...INPUT, assigned: assigned(false, 'Other') });
    expect(runMatchesDesign(run, otherVendor)).toBe(false);
    expect(runMatchesDesign(run, { ...key, motorDataKey: 'changed-curve' })).toBe(false);
    expect(runMatchesDesign(run, { ...key, motorDataKeys: { ...key.motorDataKeys, side: 'changed-curve' } })).toBe(false);
    expect(changedSinceRun(run, { ...key, motorDataKeys: { ...key.motorDataKeys, side: 'changed-curve' } })).toEqual(['the motor']);
    run.delayResolution!.mounts[1]!.flownDelay = 6;
    expect(runMatchesDesign(run, key)).toBe(false);
  });
});

describe('changedSinceRun reads the hardware term motorSetKeyOf writes', () => {
  const current = (hw: number, motor = mm()) => designMatchKeyOf({ ...INPUT, assigned: [['m1', motor]], hardwareDeltaKg: hw });
  const stamped = (hw: number, motor = mm()) => {
    const k = current(hw, motor);
    return { physicsRevision: PHYSICS_REVISION, designKey: k.designKey, motorSetKey: k.motorSetKey, motorDataKey: k.motorDataKey, conditionsKey: k.conditionsKey } as SimRun;
  };

  it('a run flown before the weighing differs only in the pad mass', () => {
    expect(changedSinceRun(stamped(0), current(0.25))).toEqual(['the weighed pad mass']);
  });

  it('a different motor is the motor, whatever the hardware', () => {
    expect(changedSinceRun(stamped(0.25), current(0.25, mm({ designation: 'D12' })))).toEqual(['the motor']);
  });
});

describe('designMatchKeyOf — the ONE assembly', () => {
  it('is every term, each from its own function', () => {
    expect(designMatchKeyOf(INPUT)).toEqual({
      delayMounts: delayMountsOf(INPUT.assigned),
      designKey: shortHash(INPUT.physicsKey),
      motorSetKey: 'm1:Estes/C6:5:automatic:0',
      motorDataKey: motorDataKeyOf(INPUT.assigned),
      motorDataKeys: { m1: motorDataKeyOf(INPUT.assigned) },
      conditionsKey: conditionsKeyOf(DEFAULT_CONDITIONS),
      aeroMode: 'auto',
      effectiveKbf: true,
      autoSupersonic: false,
      hasNozzle: false,
    });
  });

  it('a run stamped from it matches it — the stamp and the comparison cannot drift', () => {
    const key = designMatchKeyOf(INPUT);
    const run = {
      physicsRevision: PHYSICS_REVISION,
      delayResolution: testResolution([['m1', mm()]], [5]),
      designKey: key.designKey, motorSetKey: key.motorSetKey, motorDataKey: key.motorDataKey, conditionsKey: key.conditionsKey,
      aeroModel: 'classic', rogersKbf: true,
    } as SimRun;
    expect(changedSinceRun(run, key)).toEqual([]);
    expect(runMatchesDesign(run, key)).toBe(true);
  });

  it('moves with each of its three stamped terms', () => {
    const run = (() => {
      const k = designMatchKeyOf(INPUT);
      return { physicsRevision: PHYSICS_REVISION, designKey: k.designKey, motorSetKey: k.motorSetKey, motorDataKey: k.motorDataKey, conditionsKey: k.conditionsKey } as SimRun;
    })();
    expect(changedSinceRun(run, designMatchKeyOf({ ...INPUT, physicsKey: '{"stages":[2]}' })))
      .toEqual(['the design']);
    expect(changedSinceRun(run, designMatchKeyOf({ ...INPUT, assigned: [['m1', mm({ delay: 7 })]] })))
      .toEqual(['the motor']);
    expect(changedSinceRun(run, designMatchKeyOf({ ...INPUT, launch: { ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5 } })))
      .toEqual(['the launch conditions']);
  });
});

describe('motor physics provenance', () => {
  it.each(['catalogue', 'EX'])('rejects changed samples under the same %s identity', (kind) => {
    const motor = mm(kind === 'EX' ? { exMotorId: 'ex:home-c6' } : {});
    const original = designMatchKeyOf({ ...INPUT, assigned: [['m1', motor]] });
    const run = { ...original, physicsRevision: PHYSICS_REVISION, aeroModel: 'classic', rogersKbf: true,
      delayResolution: testResolution([['m1', motor]], [5]),
    } as unknown as SimRun;
    expect(runMatchesDesign(run, original)).toBe(true);
    for (const spec of [
      { ...motor.spec, times: [0, 0.2, 1] }, { ...motor.spec, thrusts: [0, 12, 0] },
      { ...motor.spec, masses: [0.03, 0.025, 0.02] }, { ...motor.spec, length: 0.08 },
      { ...motor.spec, diameter: 0.019 }, { ...motor.spec, cgX: 0.04 },
    ]) {
      const cur = designMatchKeyOf({ ...INPUT, assigned: [['m1', { ...motor, spec }]] });
      expect(cur.motorSetKey).toBe(original.motorSetKey);
      expect(runMatchesDesign(run, cur)).toBe(false);
      expect(changedSinceRun(run, cur)).toEqual(['the motor']);
    }
    const legacy = { ...run, motorDataKey: undefined, motorDataKeys: undefined };
    expect(runMatchesDesign(legacy, original)).toBe(true);
    expect(changedSinceRun(legacy, original)).toEqual([]);
    const changedCurve = designMatchKeyOf({ ...INPUT,
      assigned: [['m1', { ...motor, spec: { ...motor.spec, thrusts: [0, 12, 0] } }]],
    });
    expect(runMatchesDesign(legacy, changedCurve)).toBe(true);
    expect(changedSinceRun(legacy, changedCurve)).toEqual([]);
    // A saved per-mount fingerprint still detects the change without the aggregate.
    const perMountOnly = { ...run, motorDataKey: undefined };
    expect(runMatchesDesign(perMountOnly, changedCurve)).toBe(false);
    expect(changedSinceRun(perMountOnly, changedCurve)).toEqual(['the motor']);
    expect(runMatchesDesign(legacy, { ...original, motorSetKey: 'another motor' })).toBe(false);
  });
});
