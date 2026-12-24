import { describe, expect, it, vi } from 'vitest';
import * as exMotors from './exMotors.js';
import * as motorLabels from './motorLabels.js';
import { batchLoadoutText, batchOtherMountsText, candidateDelayText, delayReportMotorNames, namedBatchMounts, recordedPrimaryMountId, validBatchMounts } from './batchLoadout.js';
import { canReplayDelays } from './autoDelaySolver.js';
import { runConfigurationHeading, runConfigurationLabel } from './runConfiguration.js';
import { designationForMotorIdentity, recordedLoadoutMotorNames } from './motorLabels.js';
import { MOTOR_DB } from './motorDb.js';
import { labelMotor } from './motorLabels.testSupport.js';
import { testMotor, testResolution } from './autoDelay.testSupport.js';
import { formatFlightChartLabel, formatRunLabel, type BatchMountRecord, type SimRun } from './simReport.js';

it('Dec21:S7f-7 preserves the peer mount in display and details after an invalid Launch delay vector', () => {
  const delayResolution = testResolution([['a', testMotor()]], [7]);
  delayResolution.mounts[0]!.recommendedDelay = 3;
  const run = { batch: false, delayResolution, delayMountId: 'a', batchMounts: [
    { mountId: 'a', mountName: 'Lead', motor: 'A', role: 'candidate', count: 1, ignition: 'never' },
    { mountId: 'b', mountName: 'Peer', motor: 'B', role: 'kept', count: 1 },
  ] satisfies NonNullable<SimRun['batchMounts']> };
  const perMount = 'Lead: did not ignite; Peer: unavailable';
  expect(candidateDelayText(run, 'flownDelay', String, 'display')).toBe(perMount);
  expect(candidateDelayText(run, 'flownDelay', String, 'workbook')).toBe('Did not ignite');
  expect(candidateDelayText(run, 'flownDelay', String, 'details')).toBe(perMount);
});

it('retains both sold-delay names and counts in a homogeneous two-mount Batch run', () => {
  const run = { batch: true, motorConfig: 'single', batchTargetMountIds: ['m1', 'm2'],
    batchMounts: [mount(1, 'candidate', 'F25-6W', 2), mount(2, 'candidate', 'F25-9W', 2)] };
  expect(batchLoadoutText(run)).toBe('F25-6W ×2 in 75mm MMT 1; F25-9W ×2 in 75mm MMT 2');
});

it('DLY-r9 groups matching custom settings and separates the other settings by mount', () => {
  const f25 = MOTOR_DB.find(m => m.manufacturerAbbrev === 'AeroTech' && m.designation === 'F25W')!;
  const names = recordedLoadoutMotorNames([7, 8, 8, 9].map(flownDelay => ({ ...f25, flownDelay })), MOTOR_DB)!;
  const run = { batch: true, batchMounts: names.map((name, i) => mount(i + 1, i === 0 ? 'candidate' : 'kept', name)) };
  expect(batchLoadoutText(run)).toBe('F25W (Custom simulation, 7 s) in 75mm MMT 1; F25W (Custom simulation, 8 s) in 75mm MMT 2, 75mm MMT 3; F25-9W in 75mm MMT 4');
  expect(batchOtherMountsText(run)).toBe('F25W (Custom simulation, 8 s) in 75mm MMT 2, 75mm MMT 3; F25-9W in 75mm MMT 4');
});

it('DLY-r9 qualifies unsold unverified settings and keeps allowed adjustable loadout names', () => {
  const apogee = MOTOR_DB.find(m => m.manufacturerAbbrev === 'Apogee' && m.designation === '1/2A2')!;
  const rms = MOTOR_DB.find(m => m.manufacturerAbbrev === 'AeroTech' && m.designation === 'H128W')!;
  const klima = MOTOR_DB.find(m => m.manufacturerAbbrev === 'Klima' && m.designation === 'C6')!;
  const names = recordedLoadoutMotorNames([
    { ...apogee, flownDelay: 0 }, { ...apogee, flownDelay: Infinity }, { ...apogee, flownDelay: 4 },
    { ...rms, flownDelay: 6 }, { ...rms, flownDelay: 3 }, { ...rms, flownDelay: Infinity },
    { ...apogee, flownDelay: 2 }, { ...apogee, flownDelay: 6 }, { ...klima, flownDelay: 5 }, { ...klima, flownDelay: Infinity },
  ], MOTOR_DB);
  expect(names).toEqual([
    '1/2A2 (Custom simulation, 0 s)', '1/2A2 (Custom simulation, plugged)', '1/2A2-4',
    'H128W', 'H128W — Custom (simulation), 3 s', 'H128W (Custom simulation, plugged)',
    '1/2A2-2', '1/2A2-6', 'C6-5', 'C6-P',
  ]);
});

it('uses a scalar chart delay for one clustered mount and omits it for a mixed loadout', () => {
  const single = { rocket: 'Cluster', motor: 'F25W', manufacturer: 'AeroTech', motorDisplayName: 'F25W',
    batchMounts: [mount(1, 'candidate', 'F25W', 2)], delayS: 7 } as SimRun;
  expect(formatFlightChartLabel(single)).toBe('Cluster · F25W ×2 in 75mm MMT 1 · 7 s delay');
  expect(formatFlightChartLabel({ ...single, delayS: Infinity })).toMatch(/ · Plugged$/);
  const mixed = { ...single, batch: true, motorConfig: 'mixed 2+2', batchTargetMountIds: ['m1', 'm2'],
    batchMounts: [mount(1, 'candidate', 'F25-6W', 2), mount(2, 'candidate', 'F25-9W', 2)],
    motorDisplayName: '2× AeroTech F25-6W + 2× AeroTech F25-9W', delayS: 6 };
  expect(formatFlightChartLabel(mixed)).toBe(formatRunLabel(mixed));
  const multi = { ...single, delayResolution: testResolution([['m1', testMotor()], ['m2', testMotor()]], [6, 9]) };
  expect(formatFlightChartLabel(multi)).toBe(formatRunLabel(multi));
});

it.each(['missing', 'invalid', 'unlit kept motor'] as const)('leaves one shown delay unqualified with %s loadout evidence', kind => {
  const batchMounts = kind === 'missing' ? undefined : kind === 'invalid' ? []
    : [mount(1, 'candidate'), { ...mount(2, 'kept'), ignition: 'never' as const }];
  const assigned = kind === 'unlit kept motor'
    ? [['m1', testMotor(false, 5)], ['m2', testMotor(false, 7)]] as const
    : [['m1', testMotor(false, 5)]] as const;
  const delayResolution = testResolution(assigned.map(([id, motor]) => [id, motor]), [5, 7]);
  expect(candidateDelayText({ batch: true, batchMounts, delayResolution }, 'flownDelay', String)).toBeNull();
});

it.each(['mountId', 'mountName', 'motorIdentity', 'scrubbed name', 'mount count'] as const)(
  'W1B r3 bounds legacy delay evidence by %s', field => {
    const count = field === 'mount count' ? 65 : 2;
    const delayResolution = testResolution(Array.from({ length: count }, (_, i) => [`m${i}`, testMotor(false, 5)]),
      Array(count).fill(5));
    if (field === 'scrubbed name') delayResolution.mounts[0]!.mountName = '\u202e'.repeat(200);
    else if (field !== 'mount count') delayResolution.mounts[0]![field] = 'x'.repeat(1025);
    expect(candidateDelayText({ batchMounts: [], delayResolution }, 'flownDelay', String)).toBeNull();
  });

const mount = (n: number, role: BatchMountRecord['role'] = 'kept', motor: string | null = 'K1499N', count = 1): BatchMountRecord =>
  ({ mountId: `m${n}`, mountName: `75mm MMT ${n}`, role, motor, count });
const four = [mount(1, 'candidate', 'M1780NT'), mount(2), mount(3), mount(4)];

describe('batch loadout evidence', () => {
  it('r3 retains frozen Launch motor names after an EX library entry disappears', () => {
    const resolution = testResolution([['m1', testMotor(false, 5)]], [5]);
    resolution.mounts[0]!.motorIdentity = 'ex:deleted-r3';
    expect(delayReportMotorNames(resolution.mounts, { batchMounts: [mount(1, 'candidate', 'Recorded EX')] })?.get('m1'))
      .toBe('Recorded EX');
  });
  it('r3 discards malformed mixed delay evidence and labels unavailable fixed advice', () => {
    const run = { motorConfig: 'mixed 2+2', batchMounts: [mount(1, 'candidate'), mount(2, 'candidate')] };
    expect(candidateDelayText({ ...run, delayResolution: {} as never }, 'flownDelay', String)).toBe('Per-mount delays unavailable');
    const delayResolution = testResolution([['m1', testMotor(false, 5)], ['m2', testMotor(false, 7)]], [5, 7]);
    expect(candidateDelayText({ ...run, delayResolution }, 'rawOptimum', String))
      .toBe('75mm MMT 1: unavailable; 75mm MMT 2: unavailable');
  });
  it('J1 replays a Launch whose reported motor replaced an unlit primary using the same frozen role', () => {
    const assigned: [string, ReturnType<typeof testMotor>][] = [['m1', testMotor(false, Infinity)], ['m2', testMotor(false, 5)]];
    assigned[0]![1].ignition.event = 'never';
    const delayResolution = testResolution(assigned, [Infinity, 5]);
    const run = { batchMounts: [mount(1, 'kept'), mount(2, 'candidate')] };
    expect(canReplayDelays(delayResolution, assigned, 'm1', 5, true)).toBe(false);
    expect(canReplayDelays(delayResolution, assigned, recordedPrimaryMountId(run, 'm1'), 5, true)).toBe(true);
    expect(recordedPrimaryMountId({ ...run, batch: true }, 'm1')).toBe('m2');
  });
  it('J1 preserves both mixed groups’ flown, optimum and recommended delays', () => {
    const delayResolution = testResolution([['m1', testMotor()], ['m2', testMotor()]], [9, 10]);
    const run = { motorConfig: 'mixed 2+2', batchMounts: [mount(1, 'candidate', 'A', 2), mount(2, 'candidate', 'B', 2)], delayResolution };
    expect(candidateDelayText(run, 'flownDelay', String)).toBe('75mm MMT 1: 9; 75mm MMT 2: 10');
    expect(candidateDelayText(run, 'rawOptimum', String)).toContain('MMT 2: 10');
    expect(candidateDelayText(run, 'recommendedDelay', String)).toContain('MMT 2: 10');
  });

  it('Dec21:S7a-b2 labels after-landing delay evidence in Launch and Batch', () => {
    const delayResolution = testResolution([['m1', testMotor()], ['m2', testMotor()]], [9, 10]);
    const late = { ...mount(2, 'candidate', 'B', 2), ignition: 'after-landing' as const };
    const run = { batchMounts: [mount(1, 'candidate', 'A', 2), late], delayResolution };
    for (const batch of [true, false]) {
      expect(candidateDelayText({ ...run, batch }, 'flownDelay', String))
        .toBe('75mm MMT 1: 9; 75mm MMT 2: ignited after landing');
    }
    expect(candidateDelayText({ ...run, batch: true, delayMountId: 'm2' }, 'flownDelay', String, 'workbook'))
      .toBe('75mm MMT 1: 9; 75mm MMT 2: ignited after landing');
    const kept = { ...run, batch: true, batchMounts: [run.batchMounts[0]!, { ...late, role: 'kept' as const }] };
    expect(candidateDelayText(kept, 'flownDelay', String)).toBeNull();
  });
  it('S7a-1 keeps each lit same-motor target’s flown, optimum and recommended delay', () => {
    const delayResolution = testResolution([['m1', testMotor()], ['m2', testMotor()]], [9, 10]);
    const run = { batch: true, motorConfig: 'single', batchMounts: [mount(1, 'candidate'), mount(2, 'candidate')], delayResolution };
    for (const field of ['flownDelay', 'rawOptimum', 'recommendedDelay'] as const) {
      expect(candidateDelayText(run, field, String), field).toBe('75mm MMT 1: 9; 75mm MMT 2: 10');
      const withoutVector = { ...run, delayResolution: undefined };
      expect(candidateDelayText(withoutVector, field, String), field).toBe('Per-mount delays unavailable');
      expect(candidateDelayText(withoutVector, field, String, 'workbook'), field).toBe('Per-mount delays unavailable');
      expect(candidateDelayText(withoutVector, field, String, 'details'), field).toBeNull();
    }
    expect(candidateDelayText({ ...run, batch: undefined }, 'flownDelay', String)).toBe('75mm MMT 1: 9; 75mm MMT 2: 10');
  });
  it('S7a-1 and S7a-9 label a lone unlit cluster and omit its provisional delay', () => {
    const run = { batch: true, manufacturer: 'Acme', batchMounts: [{ ...mount(1, 'candidate', 'K1499N', 3), ignition: 'never' as const }],
      delayResolution: testResolution([['m1', testMotor(false, 5)]], [5]) };
    expect(batchLoadoutText(run)).toBe('Acme K1499N (never ignites) ×3 in 75mm MMT 1');
    expect(candidateDelayText(run, 'flownDelay', String)).toBe('75mm MMT 1: did not ignite');
  });
  it('S7a-9 includes the installed count of a lit single-mount cluster', () => {
    expect(batchLoadoutText({ batch: true, batchMounts: [mount(1, 'candidate', 'K1499N', 3)] }))
      .toBe('K1499N ×3 in 75mm MMT 1');
  });
  it('S7a-8 keeps complete-flight counts out of the lead motor multiplier when labels are unavailable', () => {
    const run = { rocket: 'Large ring', motor: 'A', manufacturer: 'Acme', motorCount: 65, completeMotorCount: true as const,
      batchMounts: Array.from({ length: 65 }, (_, i) => mount(i, i === 0 ? 'candidate' : 'kept')),
      boosterMotors: ['B'] };
    expect(formatRunLabel(run)).toBe('Large ring · A (Acme) · mount breakdown unavailable');
  });
  it('S7b-4 replays a matching Batch loadout swept on the second mount', () => {
    const assigned: [string, ReturnType<typeof testMotor>][] = [['m1', testMotor(false, 5)], ['m2', testMotor(false, 7)]];
    const delayResolution = testResolution(assigned, [5, 7]);
    const run = { batch: true, delayMountId: 'm2', batchMounts: [mount(1), mount(2, 'candidate')] };
    expect(canReplayDelays(delayResolution, assigned, recordedPrimaryMountId(run, 'm1'), 7, true)).toBe(true);
  });
  it('124 names every candidate when an entire matching set is swept', () => {
    const batchMounts = four.map(m => ({ ...m, role: 'candidate' as const, motor: 'M1780NT' }));
    expect(batchLoadoutText({ batch: true, batchMounts })).toBe('M1780NT in 75mm MMT 1, 75mm MMT 2, 75mm MMT 3, 75mm MMT 4');
    expect(runConfigurationLabel({ batch: true, batchMounts })).toContain('Batch · M1780NT in 75mm MMT 1, 75mm MMT 2');
  });
  it('124 validates and labels a swept mount kept at Never ignition', () => {
    const batchMounts = four.map(m => ({ ...m, role: 'candidate' as const, motor: 'M1780NT' }));
    batchMounts[1] = { ...batchMounts[1]!, ignition: 'never' } as BatchMountRecord & { motor: string; role: 'candidate' };
    expect(validBatchMounts(batchMounts)).toBe(true);
    expect(batchLoadoutText({ batch: true, batchMounts })).toContain('M1780NT (never ignites) in 75mm MMT 2');
  });
  it('Round 7 repeats legacy duplicate names instead of assigning design numbers in solver order', () => {
    const delayResolution = testResolution(['b', 'c', 'd', 'a'].map(id => [id, testMotor(false, 5)]), [5, 5, 5, 5]);
    delayResolution.mounts.forEach(m => {
      m.mountName = 'Inner Tube (⌀ 75 mm)';
      m.motorIdentity = m.mountId === 'a' ? 'Acme/M1780NT' : 'Acme/K1499N';
    });
    expect(batchLoadoutText({ batch: true, delayResolution })).toBe(
      'K1499N in Inner Tube (⌀ 75 mm), Inner Tube (⌀ 75 mm), Inner Tube (⌀ 75 mm); M1780NT in Inner Tube (⌀ 75 mm)');
  });
  it('Round 7 resolves a legacy label only once per stored run object', () => {
    const delayResolution = testResolution([['a', testMotor(false, 5)], ['b', testMotor(false, 5)]], [5, 5]);
    const run = { batch: true, delayResolution };
    const spy = vi.spyOn(motorLabels, 'labelCatalogue');
    try {
      const text = batchLoadoutText(run);
      expect(text).not.toBeNull();
      expect(batchLoadoutText(run)).toBe(text);
      expect(batchLoadoutText(run)).toBe(text);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(batchLoadoutText({ ...run })).toBe(text);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally { spy.mockRestore(); }
  });
  it('Round 7 preserves typographic quotes on unquoted mount and motor surfaces while scrubbing controls', () => {
    const batchMounts = [
      { ...four[0]!, mountName: '3” MMT\n', motor: '“Candidate”\n' },
      { ...mount(2), mountName: '54mm “main” tube\u202e', motor: '“Kept”' },
    ];
    expect(namedBatchMounts(batchMounts).map(m => m.mountName)).toEqual(['3” MMT', '54mm “main” tube[U+202E]']);
    expect(batchLoadoutText({ batch: true, batchMounts })).toBe('“Candidate” in 3” MMT; “Kept” in 54mm “main” tube[U+202E]');
    expect(batchOtherMountsText({ batch: true, batchMounts })).toBe('“Kept” in 54mm “main” tube[U+202E]');
  });
  it('Round 6 resolves legacy reports in design order with stable ids for missing design mounts', () => {
    const delayResolution = testResolution(['b', 'missing-z', 'a', 'missing-c'].map(id => [id, testMotor(false, 5)]), [5, 5, 5, 5]);
    delayResolution.mounts.forEach(m => { m.motorIdentity = 'AeroTech/K1499N'; });
    const names = delayReportMotorNames(delayResolution.mounts, {}, ['a', 'b']);
    expect([...names!]).toEqual([['a', 'K1499N'], ['b', 'K1499N'], ['missing-c', 'K1499N'], ['missing-z', 'K1499N']]);
    expect(delayReportMotorNames([...delayResolution.mounts].reverse(), {}, ['a', 'b'])).toEqual(names);
  });
  it('Round 4 distinguishes different manufacturers in legacy delay evidence', () => {
    const delayResolution = testResolution([['a', testMotor(false, 5)], ['b', testMotor(false, 5)]], [5, 5]);
    delayResolution.mounts.forEach((m, i) => { m.mountName = `MMT ${i + 1}`; m.motorIdentity = `${i ? 'Klima' : 'Estes'}/C6`; });
    expect(batchLoadoutText({ batch: true, delayResolution })).toBe('Estes C6 in MMT 1; Klima C6 in MMT 2');
  });
  it.each(['\n', '   ', '\u0000\r\n'].flatMap(blank => (['mountName', 'motor'] as const).map(field => ({ blank, field }))))(
    'Round 4 rejects batch $field empty after scrubbing: $blank', ({ blank, field }) => {
      expect(validBatchMounts([four[0]!, { ...mount(2), [field]: blank }])).toBe(false);
    });
  it.each(['\n', '   ', '\u0000\r\n'].flatMap(blank => (['mountName', 'motorIdentity'] as const).map(field => ({ blank, field }))))(
    'Round 4 rejects legacy $field empty after scrubbing: $blank', ({ blank, field }) => {
      const delayResolution = testResolution([['a', testMotor(false, 5)], ['b', testMotor(false, 5)]], [5, 5]);
      delayResolution.mounts[0]![field] = blank;
      expect(batchLoadoutText({ batch: true, delayResolution })).toBeNull();
  });
  it.each(['Maker/\n', 'Maker/   ', 'Maker/\u0000'])('Round 4 rejects legacy identities resolving to blank motor names: %j', identity => {
    const delayResolution = testResolution([['a', testMotor(false, 5)], ['b', testMotor(false, 5)]], [5, 5]);
    delayResolution.mounts[0]!.motorIdentity = identity;
    expect(batchLoadoutText({ batch: true, delayResolution })).toBeNull();
  });
  it('groups four separate mounts and supplies every configuration surface', () => {
    const run = { batch: true, batchMounts: four, flightConfig: 'Club', flightConfigId: 'club', flightOverrides: [] };
    const text = 'M1780NT in 75mm MMT 1; K1499N in 75mm MMT 2, 75mm MMT 3, 75mm MMT 4';
    expect(batchLoadoutText(run)).toBe(text);
    expect(batchOtherMountsText(run)).toBe('K1499N in 75mm MMT 2, 75mm MMT 3, 75mm MMT 4');
    expect(runConfigurationLabel(run)).toBe(`Batch · ${text}`);
    expect(runConfigurationHeading(run, 'm')).toBe(`Batch from “Club” · overrides: none · Flew: ${text}.`);
    expect(batchLoadoutText({ ...run, batch: false })).toBeNull();
  });
  it('keeps different motors, empty mounts, unlit motors and physical counts explicit', () => {
    expect(batchLoadoutText({ batch: true, batchMounts: [four[0]!, mount(2, 'kept', 'H128W', 4),
      { ...mount(3), ignition: 'never' }, mount(4, 'empty', null), mount(5, 'empty', null)] }))
      .toBe('M1780NT in 75mm MMT 1; H128W ×4 in 75mm MMT 2; K1499N (never ignites) in 75mm MMT 3; 75mm MMT 4, 75mm MMT 5 empty');
  });
  it('groups by motor and ignition regardless of role, but counts each mount separately', () => {
    expect(batchLoadoutText({ batch: true, batchMounts: [mount(1, 'candidate'), mount(2, 'kept', 'K1499N', 4)] }))
      .toBe('K1499N ×1 in 75mm MMT 1, ×4 in 75mm MMT 2');
  });
  it('leaves single mounts and mixed groups alone when there is nothing kept or empty', () => {
    expect(batchLoadoutText({ batch: true, batchMounts: [four[0]!] })).toBeNull();
    expect(batchLoadoutText({ batch: true, batchMounts: [mount(1, 'candidate', 'A', 2), mount(2, 'candidate', 'B', 2)] })).toBeNull();
    expect(batchLoadoutText({ batch: true })).toBeNull();
  });
  it('uses only validated legacy delay vectors, without inventing roles, counts or empty mounts', () => {
    const delayResolution = testResolution([['a', testMotor(false, 5)], ['b', testMotor(false, 5)]], [5, 5]);
    delayResolution.mounts.forEach((m, i) => { m.mountName = `MMT ${i + 1}`; m.motorIdentity = 'AeroTech/K1499N'; });
    const run = { batch: true, delayResolution };
    expect(batchLoadoutText(run)).toBe('K1499N in MMT 1, MMT 2');
    expect(batchLoadoutText({ ...run, batchMounts: [{ ...four[0], count: 0 }] as BatchMountRecord[] })).toBe('K1499N in MMT 1, MMT 2');
    expect(batchLoadoutText({ batch: true, batchMounts: 'bad' as never })).toBeNull();
    expect(batchLoadoutText({ ...run, delayResolution: { ...delayResolution, probes: -1 } })).toBeNull();
    expect(batchOtherMountsText(run)).toBe('');
  });
  it('Dec21:S7f-b5 keeps the recorded counts for an archived split cluster', () => {
    const delayResolution = testResolution([['a', testMotor(false, 5)], ['b', testMotor(false, 7)]], [5, 7]);
    delayResolution.mounts[0]!.motorIdentity = 'AeroTech/H128W';
    delayResolution.mounts[1]!.motorIdentity = 'AeroTech/H255';
    const run = { batch: true, motorConfig: 'mixed 2+2', motor: '2× H128W + 2× H255', delayResolution };
    expect(batchLoadoutText(run)).toBe(run.motor);
    expect(runConfigurationLabel(run)).toBe('Batch · 2× H128W + 2× H255');
    expect(batchLoadoutText({ ...run, motor: '' })).toContain('motor counts per mount unavailable');
  });

  it('Dec21:S7f-b5 keeps the candidate count of an archived same-motor cluster beside a retained motor', () => {
    const delayResolution = testResolution([['side', testMotor(false, 5)], ['a', testMotor(false, 5)]], [5, 5]);
    Object.assign(delayResolution.mounts[0]!, { mountName: 'Side', motorIdentity: 'Fixture/G80T' });
    Object.assign(delayResolution.mounts[1]!, { mountName: 'Cluster', motorIdentity: 'AeroTech/H128W' });
    const run = { batch: true, motorConfig: 'single', motorCount: 4, delayResolution };
    expect(batchLoadoutText(run)).toBe('G80T in Side; H128W ×4 in Cluster');
    expect(batchLoadoutText({ ...run, delayMountId: 'side' })).toBe('G80T ×4 in Side; H128W in Cluster');
    expect(batchLoadoutText({ ...run, motorCount: 1 })).toBe('G80T in Side; H128W in Cluster');
    // Beside the same motor the label would give the retained mount a count nobody recorded.
    const same = structuredClone(delayResolution);
    same.mounts[0]!.motorIdentity = 'AeroTech/H128W';
    expect(batchLoadoutText({ ...run, delayResolution: same })).toBe('H128W in Side, Cluster');
    // With several candidate mounts the count is their total, which no single mount flew.
    expect(batchLoadoutText({ ...run, batchTargetMountIds: ['side', 'a'] })).toBe('G80T in Side; H128W in Cluster');
  });

  it.each(['display', 'workbook'] as const)('Dec21:S7a-b2 leaves two candidates without a delay record unavailable in %s, one unlit or not', mode => {
    const run = { batch: true, motorConfig: 'single', batchTargetMountIds: ['m1', 'm2'],
      batchMounts: [mount(1, 'candidate', 'K1499N'), { ...mount(2, 'candidate', 'K1499N'), ignition: 'never' as const }] };
    expect(candidateDelayText(run, 'flownDelay', String, mode)).toBe('Per-mount delays unavailable');
  });

  it('Dec21:S7f-b5 keeps the recorded counts and every retained mount in the archived label and heading', () => {
    const delayResolution = testResolution([
      ['side', testMotor(false, 5)], ['a', testMotor(false, 5)], ['b', testMotor(false, 7)],
    ], [5, 5, 7]);
    Object.assign(delayResolution.mounts[0]!, { mountName: 'Side tube', motorIdentity: 'Fixture/G80T' });
    Object.assign(delayResolution.mounts[1]!, { mountName: 'Mount (pair A)', motorIdentity: 'AeroTech/H128W' });
    Object.assign(delayResolution.mounts[2]!, { mountName: 'Mount (pair B)', motorIdentity: 'AeroTech/H255' });
    const run = { rocket: 'Archive', batch: true, motorConfig: 'mixed 2+2', motor: '2× H128W + 2× H255', manufacturer: '',
      boosterMotors: ['G80T'], delayResolution };
    const label = '2× H128W + 2× H255; G80T in Side tube';
    expect(formatRunLabel(run)).toBe(`Archive · ${label}`);
    expect(runConfigurationLabel(run)).toBe(`Batch · ${label}`);
    expect(runConfigurationHeading(run, 'm')).toBe(`Batch · Flew: ${label} · overrides: not recorded`);
  });

  it.each([undefined, {} as never])('Dec21:S7f-b5 preserves legacy text without a valid delay vector (%j)', delayResolution => {
    const run = { rocket: 'Archive', batch: true, motorConfig: 'mixed 2+2', motor: '2× H128W + 2× H255',
      manufacturer: 'AeroTech+Cesaroni', boosterMotors: ['G80T'], flightConfig: 'Club', flightConfigId: 'club',
      flightOverrides: [], delayResolution };
    expect(batchLoadoutText(run)).toBeNull();
    expect(formatRunLabel(run)).toBe('Archive · 2× H128W + 2× H255 (AeroTech+Cesaroni) + G80T');
    expect(runConfigurationLabel(run)).toBe('Batch · Club');
    expect(runConfigurationHeading(run, 'm')).toBe('Batch from “Club” · overrides: none');
  });
  it('scrubs file names and motor designations before forming text', () => {
    expect(batchLoadoutText({ batch: true, batchMounts: [four[0]!, { ...mount(2), mountName: 'Left\n\u202e', motor: 'K\n1499N' }] }))
      .toBe('M1780NT in 75mm MMT 1; K1499N in Left[U+202E]');
  });
  it.each([
    { case: 'null vector', value: null }, { case: 'object vector', value: {} },
    { case: 'null record', value: [mount(0, 'candidate'), null] },
    { case: '65 records', value: Array.from({ length: 65 }, (_, i) => mount(i, 'candidate')) },
    { case: 'empty id', value: [{ ...mount(1, 'candidate'), mountId: '' }] },
    { case: 'long id', value: [{ ...mount(1, 'candidate'), mountId: 'x'.repeat(1025) }] },
    { case: 'long name', value: [{ ...mount(1, 'candidate'), mountName: 'x'.repeat(1025) }] },
    { case: 'long motor', value: [{ ...mount(1, 'candidate'), motor: 'x'.repeat(1025) }] },
    { case: 'unknown role', value: [mount(0, 'candidate'), { ...mount(1), role: 'unknown' }] },
    { case: 'candidate without motor', value: [{ ...mount(1, 'candidate'), motor: null }] },
    { case: 'empty with motor', value: [mount(0, 'candidate'), mount(1, 'empty', 'K')] },
    { case: 'zero count', value: [{ ...mount(1, 'candidate'), count: 0 }] },
    { case: '1001 count', value: [{ ...mount(1, 'candidate'), count: 1001 }] },
    { case: 'fractional count', value: [{ ...mount(1, 'candidate'), count: 1.5 }] },
    { case: 'infinite count', value: [{ ...mount(1, 'candidate'), count: Infinity }] },
    { case: 'unknown ignition', value: [mount(0, 'candidate'), { ...mount(1), ignition: 'automatic' }] },
    { case: 'empty ignition', value: [mount(0, 'candidate'), { ...mount(1, 'empty', null), ignition: 'never' }] },
    { case: 'duplicate id', value: [mount(1, 'candidate'), mount(1)] },
  ])('drops invalid vectors whole: $case', ({ value }) => {
    expect(validBatchMounts(value)).toBe(false);
  });
  it('accepts bounded vectors with kept-never and empty mounts', () => {
    expect(validBatchMounts([...four, { ...mount(5), ignition: 'never' }, mount(6, 'empty', null)])).toBe(true);
    expect(validBatchMounts([{ ...mount(1, 'candidate'), count: 1000 }])).toBe(true);
  });
});

it('Round 5 normalizes mount whitespace before reserving, counting and emitting names', () => {
  expect(namedBatchMounts([' MMT', 'MMT ', ' MMT   1 '].map(mountName => ({ mountName }))).map(m => m.mountName))
    .toEqual(['MMT 2', 'MMT 3', 'MMT 1']);
});

it('Round 5 bounds resolved EX names and scrub-expanded new records', () => {
  const ex = exMotors.parseEng('E20 29 100 5 0.05 0.1 Home\n0 0\n0.5 40\n1 0')[0]!;
  const spy = vi.spyOn(exMotors, 'getExMotor').mockReturnValue({ ...ex, designation: 'K'.repeat(1_000_000) });
  try {
    const delayResolution = testResolution([['a', testMotor(false, 5)], ['b', testMotor(false, 5)]], [5, 5]);
    delayResolution.mounts[0]!.motorIdentity = 'ex:oversized-round5';
    expect(batchLoadoutText({ batch: true, delayResolution })).toBeNull();
    expect(validBatchMounts([{ ...mount(1, 'candidate'), motor: '\u202e'.repeat(200) }])).toBe(false);
  } finally { spy.mockRestore(); }
});

describe('Round 3 bounded and uniquely named evidence', () => {
  it.each([
    [['X', 'X', 'X 2'], ['X 1', 'X 3', 'X 2']],
    [['Sweep', 'Inner Tube', 'Inner Tube', 'Inner Tube 1'], ['Sweep', 'Inner Tube 2', 'Inner Tube 3', 'Inner Tube 1']],
  ])('reserves existing names and formats subsets without renumbering: %j', (input, expected) => {
    const batchMounts = input.map((mountName, i) => ({ ...mount(i, i ? 'kept' : 'candidate'), mountName }));
    expect(namedBatchMounts(batchMounts).map(m => m.mountName)).toEqual(expected);
    expect(batchOtherMountsText({ batch: true, batchMounts }))
      .toBe(`K1499N in ${expected.slice(1).join(', ')}`);
    expect(batchLoadoutText({ batch: true, batchMounts })).toBe(`K1499N in ${expected.join(', ')}`);
  });
  it.each([
    [], [mount(1)], [mount(1, 'empty', null)],
    [{ ...mount(1, 'candidate'), mountName: '' }],
    [{ ...mount(1, 'candidate'), motor: '' }],
    [mount(1, 'candidate'), { ...mount(2), motor: '' }],
  ].map(value => ({ value })))('rejects incomplete sweep evidence whole: $value', ({ value }) => {
    expect(validBatchMounts(value)).toBe(false);
    expect(batchLoadoutText({ batch: true, batchMounts: value })).toBeNull();
  });
  it.each(['mountId', 'mountName', 'motorIdentity'] as const)('bounds legacy %s before formatting', field => {
    const delayResolution = testResolution([['a', testMotor(false, 5)], ['b', testMotor(false, 5)]], [5, 5]);
    delayResolution.mounts[0]![field] = 'x'.repeat(1025);
    expect(batchLoadoutText({ batch: true, delayResolution })).toBeNull();
  });
  it('bounds the legacy mount population', () => {
    const delayResolution = testResolution(Array.from({ length: 65 }, (_, i) => [`m${i}`, testMotor(false, 5)]), Array(65).fill(5));
    expect(batchLoadoutText({ batch: true, delayResolution })).toBeNull();
  });
});

it('resolves catalogue, EX, maker/designation and unknown recorded motor identities', async () => {
  const known = labelMotor('HP-I1410X', 'Loki', 'fixture-known');
  expect(designationForMotorIdentity(known.motorId, [known])).toBe('I1410X');
  expect(designationForMotorIdentity('AeroTech/K1499N', MOTOR_DB)).toBe('K1499N');
  expect(designationForMotorIdentity('/K1499N', MOTOR_DB)).toBe('K1499N');
  expect(designationForMotorIdentity('unresolved-id', MOTOR_DB)).toBe('unknown motor');
  expect(designationForMotorIdentity('unresolved-id-5', MOTOR_DB)).toBe('unknown motor');
  expect(designationForMotorIdentity('ex:missing', MOTOR_DB)).toBe('experimental motor (no longer in your library)');
  expect(designationForMotorIdentity('0123456789abcdef01234567', MOTOR_DB)).toBe('unknown motor');
  expect(designationForMotorIdentity('/E22', MOTOR_DB)).toBe('E22');
  const { parseEng, addExMotors } = await import('./exMotors.js');
  const ex = parseEng('E20 29 100 5 0.05 0.1 Home\n0 0\n0.5 40\n1 0')[0]!;
  addExMotors([ex]);
  expect(designationForMotorIdentity(ex.motorId, MOTOR_DB)).toBe('E20');
});

describe('Round 2 loadout disclosure', () => {
  it.each([
    ['0123456789abcdef01234567', 'unknown motor'],
    ['ex:missing-round2', 'experimental motor (no longer in your library)'],
    ['/E22', 'E22'],
  ])('names unresolved identity %s explicitly', (identity, expected) => {
    expect(designationForMotorIdentity(identity, MOTOR_DB)).toBe(expected);
  });
  it('numbers every duplicate in design order before grouping or filtering', () => {
    const batchMounts = four.map(m => ({ ...m, mountName: 'Inner Tube' }));
    expect(batchLoadoutText({ batch: true, batchMounts })).toBe('M1780NT in Inner Tube 1; K1499N in Inner Tube 2, Inner Tube 3, Inner Tube 4');
    expect(batchOtherMountsText({ batch: true, batchMounts })).toBe('K1499N in Inner Tube 2, Inner Tube 3, Inner Tube 4');
    const delayResolution = testResolution(['a', 'b', 'c', 'd'].map(id => [id, testMotor(false, 5)]), [5, 5, 5, 5]);
    delayResolution.mounts.forEach(m => { m.mountName = 'Inner Tube'; m.motorIdentity = 'Acme/E22'; });
    // Legacy vectors have solver order, so their duplicate names stay unnumbered.
    expect(batchLoadoutText({ batch: true, delayResolution })).toBe('E22 in Inner Tube, Inner Tube, Inner Tube, Inner Tube');
  });
  it('shows each unequal multiplier, including one, and abbreviates equal counts', () => {
    const batchMounts = [mount(1, 'candidate', 'K1499N', 2), mount(2)];
    expect(batchLoadoutText({ batch: true, batchMounts })).toBe('K1499N ×2 in 75mm MMT 1, ×1 in 75mm MMT 2');
    expect(batchLoadoutText({ batch: true, batchMounts: batchMounts.map(m => ({ ...m, count: 2 })) }))
      .toBe('K1499N ×2 in 75mm MMT 1, 75mm MMT 2');
  });
  it('prefers the stored loadout over legacy delay evidence', () => {
    const delayResolution = testResolution([['m1', testMotor(false, 5)], ['m2', testMotor(false, 5)]], [5, 5]);
    delayResolution.mounts[0]!.motorIdentity = '0123456789abcdef01234567';
    expect(batchLoadoutText({ batch: true, batchMounts: four, delayResolution })).toContain('M1780NT in 75mm MMT 1');
  });
  it.each(['true', 1, {}, false, undefined])('requires the exact batch flag: %j', batch => {
    const run = { batch: batch as boolean, batchMounts: four, flightConfig: 'Club', flightOverrides: [] };
    expect(batchLoadoutText(run)).toBeNull();
    expect(batchOtherMountsText(run)).toBe('');
    expect(runConfigurationLabel(run)).toBe('Club');
    expect(runConfigurationHeading(run, 'm')).toBe('Flown in “Club” · overrides: none');
  });
});

it('W1B merge: a Launch without its loadout shows no per-mount value for any delay field', () => {
  const delayResolution = testResolution([['a', testMotor(false, 5)], ['b', testMotor(false, 7)]], [5, 7]);
  const run = { completeMotorCount: true as const, delayResolution };
  expect(candidateDelayText(run, 'flownDelay', String)).toBe('Delay unavailable');
  for (const field of ['rawOptimum', 'recommendedDelay'] as const) {
    expect(candidateDelayText(run, field, String)).toBeNull();
    expect(candidateDelayText(run, field, String, 'details')).toBeNull();
  }
  // The same resolution on an archived run with no count stamp still lists its recorded mounts.
  expect(candidateDelayText({ delayResolution }, 'rawOptimum', String)).not.toBeNull();
});
