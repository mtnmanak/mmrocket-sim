import { describe, expect, it } from 'vitest';
import type { RocketTree } from '@online-openrocket/engine';
import { canReplayDelays, delayMountsOf, mountDelayContexts, LATE_BURNOUT_CAUTION, resolutionMatches, resolutionMatchesPolicy, solveAutoDelays, validDelayResolution } from './autoDelaySolver.js';
import { orkMotorDelay } from './orkExportMotors.js';
import { probeFlight, testMotor, testResolution } from './autoDelay.testSupport.js';
import { labelMotor } from './motorLabels.testSupport.js';
import { mountMotorFromDb } from './motorMatch.js';
import { defaultDelay } from './thrustcurve.js';

function policyMotor(designation: string, delays: string, auto: boolean, delay: number) {
  const motor = testMotor(auto, delay);
  const row = { ...labelMotor(designation, 'AeroTech', 'offline-policy-fixture'), delays, diameter: 29,
    type: designation === 'HP-H182R' ? 'SU' : 'reload',
    delayAdjustable: designation === 'HP-H182R' || designation === 'J615ST-20A' } as const;
  return mountMotorFromDb(row, { ...motor.spec, designation }, delay, motor.ignition, { autoDelay: auto });
}

const mounts = () => delayMountsOf([['a', testMotor()], ['b', testMotor()]], { a: 'Core', b: 'Booster MMT' });

it.each(['automatic', 'ejectioncharge'] as const)('S13a-12-1 keeps a provisional Auto delay above a plugged source (%s)', event => {
  const upper = testMotor(true, 5);
  upper.ignition.event = event;
  const booster = testMotor(false, Infinity);
  const tree: RocketTree = { components: [
    { type: 'stage', id: 'upper', children: [{ type: 'bodytube', id: 'a', motorMount: true }] },
    { type: 'stage', id: 'booster', children: [{ type: 'bodytube', id: 'b', motorMount: true }] },
  ] };
  expect(delayMountsOf([['a', upper], ['b', booster]], undefined, tree)[0]).toMatchObject({ mode: 'manual', delay: 5 });
  expect(delayMountsOf([['a', upper], ['b', testMotor(false, 3)]], undefined, tree)[0]?.mode).toBe('auto');
  // Sold only plugged: no charge, although its record came with a delay of 0.
  const plugged = testMotor(true, 0);
  plugged.meta.availableDelays = [Infinity];
  const alone = delayMountsOf([['a', plugged], ['b', booster]], undefined, tree)[0];
  expect(alone).toMatchObject({ mode: 'plugged', delay: Infinity });
  expect(orkMotorDelay(plugged, undefined, mountDelayContexts(tree, [['a', plugged], ['b', booster]])('a', plugged)).delay).toBe(Infinity);
});
const solve = (probe = () => probeFlight()) => solveAutoDelays({ mounts: mounts(), probe, budget: { probes: 0 }, yieldToUi: async () => {} });

it('indexes saved delay-policy evidence by mount', () => {
  const assigned: [string, ReturnType<typeof testMotor>][] = Array.from({ length: 32 }, (_, i) => [`mount-${i}`, testMotor(false, 5)]);
  const expected = delayMountsOf(assigned);
  const resolution = testResolution(assigned, assigned.map(() => 5));
  let reads = 0;
  resolution.mounts = resolution.mounts.map(({ mountId, ...row }) => ({
    ...row, get mountId() { reads++; return mountId; },
  }));
  expect(resolutionMatchesPolicy(resolution, expected)).toBe(true);
  expect(reads).toBe(160);
});

it.each([
  ['D13W', '4,7,10', 8, 7, 'D13-7W'],
  ['J615ST-20A', '4,8,12,16,20', 15, 16, undefined],
  ['H128W', '4,6,8,10', 16, 14, undefined],
] as const)('Auto resolves %s to a documented delay', async (designation, delays, optimum, delay, recommendedName) => {
  const row = { ...labelMotor(designation, 'AeroTech'), delays, type: 'reload' as const };
  const provisional = defaultDelay(row)!;
  const { spec, ignition } = testMotor(true, provisional);
  const motor = mountMotorFromDb(row, { ...spec, designation: row.designation }, provisional, ignition, { autoDelay: true });
  const result = await solveAutoDelays({ mounts: delayMountsOf([['a', motor]]),
    budget: { probes: 0 }, yieldToUi: async () => {}, probe: () => probeFlight(['a'], optimum + 2) });
  expect(result.mounts[0]).toMatchObject({ rawOptimum: optimum, flownDelay: delay });
  expect(result.mounts[0]?.recommendedName).toBe(recommendedName);
  expect(validDelayResolution(result)).toBe(true);
});

it.each([[3, 6], [8.8, 9], [17, 14]])('uses the combined G80T settings for an Auto target of %s s', async (optimum, delay) => {
  const row = { ...labelMotor('G80T', 'AeroTech'), delays: '6,7,8,9,10,11,12,13,14', delayAdjustable: false } as const;
  const { spec, ignition } = testMotor(true, 14);
  const motor = mountMotorFromDb(row, { ...spec, designation: row.designation }, 14, ignition, { autoDelay: true });
  const result = await solveAutoDelays({ mounts: delayMountsOf([['a', motor]]),
    budget: { probes: 0 }, probe: () => probeFlight(['a'], optimum + 2) });
  expect(result.mounts[0]).toMatchObject({ mode: 'auto', flownDelay: delay, recommendedDelay: delay });
  expect(validDelayResolution(result)).toBe(true);
});

it.each([[3, 'H128W'], [15, 'H128W'], [13, 'J615ST-20A']] as const)(
  'flies a custom adjustable delay of %i s without changing it', async (delay, designation) => {
  const mount = policyMotor(designation, '4,6,8,10', false, delay);
  const record = await solveAutoDelays({ mounts: delayMountsOf([['a', mount]]),
    budget: { probes: 0 }, probe: () => { throw new Error('manual delay should not probe'); } });
  expect(record.mounts[0]).toMatchObject({ mode: 'manual', flownDelay: delay, customDelay: true });
  expect(validDelayResolution(record)).toBe(true);
});

it('solves and cancels with a floor-browser signal lacking throwIfAborted', async () => {
  const reason = new Error('Stopped during yield');
  const legacy = { aborted: false, reason: undefined as unknown };
  let probes = 0;
  const input = { mounts: mounts(), budget: { probes: 0 }, signal: legacy as AbortSignal,
    probe: () => { probes++; return probeFlight(); }, yieldToUi: async () => {},
  };
  expect((await solveAutoDelays(input)).mounts.every(m => m.status === 'resolved')).toBe(true);
  probes = 0;
  await expect(solveAutoDelays({ ...input, budget: { probes: 0 }, yieldToUi: async () => {
    legacy.aborted = true; legacy.reason = reason;
  } })).rejects.toBe(reason);
  expect(probes).toBe(1);
  probes = 0;
  await expect(solveAutoDelays({ ...input, budget: { probes: 0 } })).rejects.toBe(reason);
  expect(probes).toBe(0);
});

it('J6 treats a malformed truthy Auto policy as manual', () => {
  const motor = testMotor(false, 5);
  motor.meta.autoDelay = 'false' as unknown as boolean;
  expect(delayMountsOf([['a', motor]])[0]?.mode).toBe('manual');
});

describe('per-mount recovery-free fixed point', () => {
  it('uses each absolute burnout and verifies the simultaneously updated vector', async () => {
    const vectors: number[][] = [];
    const r = await solveAutoDelays({ mounts: mounts(), budget: { probes: 0 }, yieldToUi: async () => {}, probe: (v) => {
      vectors.push([...v.values()]); return probeFlight();
    } });
    expect(vectors).toEqual([[0, 0], [10, 7]]);
    expect(r.mounts.map((m) => m.flownDelay)).toEqual([10, 7]);
    expect(r.mounts[1]!.burnoutTime).toBe(5); // air-start timestamp, not its 2 s curve duration
    expect(validDelayResolution(r)).toBe(true);
  });

  it('follows detached parallel/axial carriers with duplicate names and inherited burnouts', async () => {
    const result = probeFlight(['a']);
    const child = probeFlight(['b'], 8).delayProbe!.branches[0]!;
    child.id = 'separated'; child.parentId = 'carrier'; child.separationTime = 3;
    result.delayProbe!.branches[0]!.events.push({ type: 'BURNOUT', time: 2, motorMountId: 'b' });
    result.delayProbe!.branches.push(child);
    const r = await solve(() => result);
    expect(r.mounts.map((m) => [m.branchId, m.flownDelay])).toEqual([['carrier', 10], ['separated', 6]]);
  });

  it('retains an ancestral peak and selects the highest completed peak before landing', async () => {
    const p = probeFlight();
    const b = p.delayProbe!.branches[0]!;
    b.series.time = [0, 9, 11, 15, 19, 21, 40];
    b.series.altitude = [0, 100, 100, 60, 80, 80, 0];
    b.series['Vz'] = [0, 1, -1, 1, 1, -1, -10];
    expect((await solve(() => p)).mounts[0]!.apogeeTime).toBe(10);
  });

  it('iterates charge-controlled targets instead of stopping after one update', async () => {
    const vectors: number[][] = [];
    const r = await solveAutoDelays({ mounts: mounts(), budget: { probes: 0 }, yieldToUi: async () => {}, probe: (v) => {
      vectors.push([...v.values()]); return probeFlight(undefined, v.get('b') === 0 ? 12 : 14);
    } });
    expect(vectors).toEqual([[0, 0], [10, 7], [12, 9]]);
    expect(r.probes).toBe(3);
  });

  it('refuses a two-cycle', async () => {
    let count = 0;
    await expect(solve(() => { count++; return probeFlight(undefined, count % 2 ? 12 : 13); })).rejects.toThrow('repeats');
    expect(count).toBe(3);
  });

  it('caps at eight probes, including a prior model attempt', async () => {
    const budget = { probes: 6 }; let count = 0;
    await expect(solveAutoDelays({ mounts: mounts(), budget, yieldToUi: async () => {}, probe: () => probeFlight(undefined, 12 + count++) }))
      .rejects.toThrow('eight target probes');
    expect(count).toBe(2); expect(budget.probes).toBe(8);
  });

  it.each([
    ['old artifact', (p: ReturnType<typeof probeFlight>) => { delete p.delayProbe; }],
    ['no carrier', (p: ReturnType<typeof probeFlight>) => { p.delayProbe!.branches[0]!.mountIds = []; }],
    ['ambiguous carrier', (p: ReturnType<typeof probeFlight>) => { p.delayProbe!.branches.push(p.delayProbe!.branches[0]!); }],
    ['no ignition/burnout', (p: ReturnType<typeof probeFlight>) => { p.delayProbe!.branches[0]!.events = [{ type: 'GROUND_HIT', time: 40 }]; }],
    ['conflicting burnouts', (p: ReturnType<typeof probeFlight>) => { p.delayProbe!.branches[0]!.events.push({ type: 'BURNOUT', time: 3, motorMountId: 'a' }); }],
    ['truncation', (p: ReturnType<typeof probeFlight>) => { p.delayProbe!.branches[0]!.events.pop(); }],
    ['abort', (p: ReturnType<typeof probeFlight>) => { p.delayProbe!.branches[0]!.events.push({ type: 'SIM_ABORT', time: 20 }); }],
    ['recovery', (p: ReturnType<typeof probeFlight>) => { p.delayProbe!.branches[0]!.events.push({ type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 2 }); }],
    ['missing ancestor', (p: ReturnType<typeof probeFlight>) => { p.delayProbe!.branches[0]!.parentId = 'missing'; }],
    ['child without parent', (p: ReturnType<typeof probeFlight>) => { const child = p.delayProbe!.branches[0]!; p.delayProbe!.branches.unshift({ ...child, id: 'empty', mountIds: [] }); }],
    ['burnout after landing', (p: ReturnType<typeof probeFlight>) => { p.delayProbe!.branches[0]!.events[0]!.time = 41; }],
    ['no peak', (p: ReturnType<typeof probeFlight>) => { p.delayProbe!.branches[0]!.series['Vz'] = [0, 1, 2, 3]; }],
    ['missing trace', (p: ReturnType<typeof probeFlight>) => { delete p.delayProbe!.branches[0]!.series['Vz']; }],
    ['trace length', (p: ReturnType<typeof probeFlight>) => { p.delayProbe!.branches[0]!.series['Vz']!.push(0); }],
    ['missing sample', (p: ReturnType<typeof probeFlight>) => { p.delayProbe!.branches[0]!.series['Vz']![1] = null; }],
  ])('refuses %s and names the mount', async (name, change) => {
    const p = probeFlight(); change(p);
    const reason: Record<string, string> = {
      'old artifact': 'telemetry', 'no carrier': 'carrier branch', 'ambiguous carrier': 'carrier branch',
      'no ignition/burnout': 'actual motor burnout', 'conflicting burnouts': 'actual motor burnout',
      truncation: 'before landing', abort: 'aborted', recovery: 'recovery was active', 'missing ancestor': 'ancestry',
      'burnout after landing': 'after landing', 'no peak': 'completed ballistic apogee',
      'missing trace': 'trace is incomplete', 'trace length': 'trace is incomplete', 'missing sample': 'missing samples',
      'child without parent': 'ancestry',
    };
    await expect(solve(() => p)).rejects.toThrow(new RegExp(`Core.*${reason[name]}.*Choose a fixed delay`));
  });

  it('clamps a negative optimum and retains its caution', async () => {
    const p = probeFlight(); p.delayProbe!.branches[0]!.events[1]!.time = 15;
    const r = await solve(() => p);
    expect(r.mounts[1]).toMatchObject({ rawOptimum: -3, flownDelay: 0, caution: LATE_BURNOUT_CAUTION });
    expect(validDelayResolution(r)).toBe(true);
  });

  it('rounds fractional targets to the nearest whole second', async () => {
    const r = await solve(() => probeFlight(undefined, 12.6));
    expect(r.mounts.map((m) => m.flownDelay)).toEqual([11, 8]);
  });

  it('preserves manual and plugged settings; saves plugged as JSON-safe text', async () => {
    const input = [...mounts(), ...delayMountsOf([['manual', testMotor(false, 3)], ['plugged', testMotor(false, Infinity)]])];
    const r = await solveAutoDelays({ mounts: input, budget: { probes: 0 }, yieldToUi: async () => {}, probe: (v) => {
      expect(v.get('manual')).toBe(3); expect(v.get('plugged')).toBe(Infinity); return probeFlight();
    } });
    expect(r.mounts.slice(2).map((m) => m.flownDelay)).toEqual([3, 'plugged']);
    expect(resolutionMatches(JSON.parse(JSON.stringify(r)), input)).toBe(true);
  });

  it('does no target simulation with fixed-only mounts', async () => {
    const r = await solveAutoDelays({ mounts: delayMountsOf([['a', testMotor(false, 2)]]), budget: { probes: 0 }, probe: () => { throw new Error('unexpected probe'); } });
    expect(r.probes).toBe(0); expect(validDelayResolution(r)).toBe(true);
  });

  it('honors cancellation after a probe without accepting a vector', async () => {
    const controller = new AbortController(); let calls = 0;
    await expect(solveAutoDelays({ mounts: mounts(), budget: { probes: 0 }, signal: controller.signal,
      probe: () => { calls++; return probeFlight(); }, yieldToUi: async () => { controller.abort(); },
    })).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it('rejects malformed, partial and policy-mismatched persisted vectors', async () => {
    const r = await solve();
    expect(resolutionMatches(r, mounts())).toBe(true);
    for (const bad of [null, {}, { ...r, policy: 'old' }, { ...r, probes: 9 }, { ...r, mounts: r.mounts.slice(1) },
      { ...r, mounts: [r.mounts[0], r.mounts[0]] }, { ...r, mounts: r.mounts.map((m) => ({ ...m, flownDelay: null })) },
      { ...r, mounts: [...r.mounts, { ...r.mounts[0], mountId: 'extra' }] },
      { ...r, mounts: r.mounts.map((m) => ({ ...m, rawOptimum: 999 })) },
      { ...r, mounts: r.mounts.map((m) => ({ ...m, caution: {} })) }]) {
      expect(resolutionMatches(bad, mounts())).toBe(false);
      expect(resolutionMatchesPolicy(bad, mounts())).toBe(false);
    }
    const differentlyNamed = { ...r, mounts: r.mounts.map(m => ({ ...m, motorIdentity: 'other' })) };
    expect(resolutionMatches(differentlyNamed, mounts())).toBe(false);
    expect(resolutionMatchesPolicy(differentlyNamed, [...mounts()].reverse())).toBe(true);
    const changed = mounts(); changed[1]!.mode = 'manual'; changed[1]!.delay = 7;
    expect(resolutionMatches(r, changed)).toBe(false);
    expect(resolutionMatchesPolicy(r, changed)).toBe(false);
  });

  it('records Custom on a checked plugged-only motor and keeps an old Auto selection plugged', async () => {
    const manual = policyMotor('HP-I65W', 'P', false, 7);
    expect(manual.meta.delayPolicyMotor?.delays).toBe('P');
    const input = delayMountsOf([['manual', manual], ['auto', policyMotor('HP-I65W', 'P', true, 7)]]);
    const r = await solveAutoDelays({ mounts: input, budget: { probes: 0 }, probe: () => { throw new Error('unexpected probe'); } });
    expect(r.mounts).toMatchObject([
      { mode: 'manual', flownDelay: 7, pluggedOnly: true, customDelay: true },
      { mode: 'plugged', flownDelay: 'plugged', pluggedOnly: true },
    ]);
    expect(r.mounts[1]!.customDelay).toBeUndefined();
    expect(resolutionMatches(JSON.parse(JSON.stringify(r)), input)).toBe(true);
    expect(validDelayResolution({ ...r, mounts: [{ ...r.mounts[0], pluggedOnly: false }] })).toBe(false);
  });

  it.each([
    ['AeroTech', 'H128W', '4,6,8,10', true],
    ['AeroTech', 'H128W', '4,6,8,10,P', false],
    ['Acme', 'F20', '', true],
  ] as const)('validates an adjustable custom plug receipt for %s %s with listed delays %j', async (maker, designation, delays, custom) => {
    const row = { ...labelMotor(designation, maker, 'adjustable-plug-receipt'), type: 'reload', delays,
      delayAdjustable: maker !== 'AeroTech' };
    const { spec, ignition } = testMotor(false, Infinity);
    const motor = mountMotorFromDb(row, { ...spec, designation }, Infinity, ignition);
    const mounts = delayMountsOf([['a', motor]]);
    const receipt = await solveAutoDelays({ mounts, budget: { probes: 0 }, probe: () => { throw new Error('unexpected probe'); } });
    expect(receipt.mounts[0]).toMatchObject({ mode: 'plugged', flownDelay: 'plugged' });
    expect(receipt.mounts[0]!.customDelay).toBe(custom ? true : undefined);
    expect(resolutionMatches(JSON.parse(JSON.stringify(receipt)), mounts)).toBe(true);
    expect(validDelayResolution({ ...receipt, mounts: [{ ...receipt.mounts[0], mode: 'manual' }] })).toBe(false);
  });

  it('replays a historical Auto charge at its recorded setting for a now checked plugged-only motor', async () => {
    const assigned = [['a', policyMotor('HP-I65W', 'P', true, Infinity)]] as const;
    const [current] = delayMountsOf(assigned);
    const former = { ...current!, mode: 'auto' as const, delay: Infinity, entry: undefined, legacyAuto: undefined };
    const saved = await solveAutoDelays({ mounts: [former], budget: { probes: 0 }, probe: () => probeFlight(['a'], 9.1) });
    expect(saved.policy).toBe('carrier-ballistic-v1');
    expect(saved.mounts[0]!.flownDelay).toBe(7);
    expect(canReplayDelays(saved, assigned, 'a', 7)).toBe(true);
    expect(canReplayDelays(saved, assigned, 'a', 8)).toBe(false);
  });

  it('guards the catalogue constraint, recommended name, Custom flag and policy version', async () => {
    const motor = policyMotor('F25W', '4,6,7,9', false, 7);
    const mounts = delayMountsOf([['a', motor]], undefined, undefined, new Set(['a']));
    const r = await solveAutoDelays({ mounts, budget: { probes: 0 }, probe: () => probeFlight(['a'], 8) });
    expect(r.mounts[0]).toMatchObject({ flownDelay: 7, customDelay: true, recommendedDelay: 6, recommendedName: 'F25-6W' });
    expect(validDelayResolution(r)).toBe(true);
    expect(validDelayResolution({ ...r, policy: 'carrier-ballistic-v1' })).toBe(false);
    for (const change of [
      { constraint: { kind: 'fixed', soldDelays: [4, 6, 6, 9] } },
      { recommendedName: '' }, { recommendedName: 6 }, { customDelay: false }, { flownDelay: 6 },
    ]) expect(validDelayResolution({ ...r, mounts: [{ ...r.mounts[0], ...change }] })).toBe(false);
  });

  it('validates pre-rounding v2 adjustable receipts at their recorded fractional delay', async () => {
    const mounts = delayMountsOf([['a', policyMotor('HP-H182R', '6,14', true, 14)]]);
    const r = await solveAutoDelays({ mounts, budget: { probes: 0 }, probe: () => probeFlight(['a'], 11.25) });
    expect(r.mounts[0]!.flownDelay).toBe(9);
    const fractional = { ...r, mounts: [{ ...r.mounts[0], flownDelay: 9.25, recommendedDelay: 9.25 }] };
    expect(validDelayResolution(fractional)).toBe(false);
    const saved = { ...fractional, policy: 'carrier-ballistic-v2' };
    expect(validDelayResolution(saved)).toBe(true);
    expect(resolutionMatches(saved, mounts)).toBe(false);
    expect(canReplayDelays(saved, [['a', policyMotor('HP-H182R', '6,14', true, 14)]], 'a', 9.25)).toBe(true);
  });

  it('rejects malformed discrete settings in an otherwise valid manual delay receipt', async () => {
    const mounts = delayMountsOf([['a', policyMotor('J615ST-20A', '12,14,16,18,20', false, 14)]]);
    const valid = await solveAutoDelays({ mounts, budget: { probes: 0 }, probe: () => probeFlight(['a']) });
    expect(validDelayResolution(valid)).toBe(true);
    const mount = valid.mounts[0]!;
    for (const settings of [[], [12, 14], [14, 20], [12, 14, 14, 20], [12, 16, 14, 20], [12, NaN, 20], '12,20']) {
      const malformed = { ...valid, mounts: [{ ...mount, constraint: { ...mount.constraint, settings } }] };
      expect(validDelayResolution(malformed), JSON.stringify(settings)).toBe(false);
    }
  });

  it('describes a negative optimum whose earliest selectable delay is later than burnout', async () => {
    const mounts = delayMountsOf([['a', policyMotor('F25W', '4,6,7,9', true, 9)]]);
    const p = probeFlight(['a'], 8);
    p.delayProbe!.branches[0]!.events[0]!.time = 10;
    const r = await solveAutoDelays({ mounts, budget: { probes: 0 }, probe: () => p });
    expect(r.mounts[0]).toMatchObject({ rawOptimum: -2, flownDelay: 4 });
    expect(r.mounts[0]!.caution).toContain('earliest selected charge');
    expect(r.mounts[0]!.caution).not.toContain('0 s');
    expect(validDelayResolution(r)).toBe(true);
  });

  it('rejects invented branch evidence on fixed records', async () => {
    const r = await solveAutoDelays({ mounts: delayMountsOf([['a', testMotor(false, 2)]]), budget: { probes: 0 }, probe: () => probeFlight() });
    expect(validDelayResolution(r)).toBe(true);
    for (const field of ['burnoutTime', 'apogeeTime', 'branchId', 'branchName']) {
      expect(validDelayResolution({ ...r, mounts: [{ ...r.mounts[0], [field]: 1 }] })).toBe(false);
    }
  });

  it('validates persisted evidence independently of current motor matching', async () => {
    const r = await solve();
    for (const change of [
      { mounts: [] }, { probes: -1 }, { probes: 0.5 }, { probes: 9 }, { probes: 0 },
      { elapsedMs: -1 }, { elapsedMs: NaN }, { mounts: [r.mounts[0], r.mounts[0]] },
    ]) expect(validDelayResolution({ ...r, ...change })).toBe(false);
    for (const change of [
      { mountId: '' }, { mountName: 1 }, { motorIdentity: 1 }, { status: 'fixed' },
      { flownDelay: null }, { rawOptimum: NaN }, { rawOptimum: 999 }, { burnoutTime: -1 },
      { apogeeTime: -1 }, { burnoutTime: 3 }, { recommendedDelay: 11, flownDelay: 11 }, { flownDelay: 11 },
      { branchId: null }, { branchName: null }, { exception: 'unknown' },
    ]) expect(validDelayResolution({ ...r, mounts: [{ ...r.mounts[0], ...change }, r.mounts[1]] })).toBe(false);
    const late = await solve(() => { const p = probeFlight(); p.delayProbe!.branches[0]!.events[0]!.time = 15; return p; });
    delete late.mounts[0]!.caution;
    expect(validDelayResolution(late)).toBe(false);
    const fixed = delayMountsOf([['a', testMotor(false, 2)]]);
    const f = await solveAutoDelays({ mounts: fixed, budget: { probes: 0 }, probe: () => probeFlight() });
    expect(resolutionMatches(f, [{ ...fixed[0]!, delay: 3 }])).toBe(false);
    expect(resolutionMatchesPolicy(f, [{ ...fixed[0]!, delay: 3 }])).toBe(false);
  });

  it('allows unambiguous legacy replay and refuses ambiguous multi-mount scalars', async () => {
    const assigned: [string, ReturnType<typeof testMotor>][] = [['a', testMotor()], ['b', testMotor()]];
    expect(canReplayDelays(undefined, assigned, 'a', 7)).toBe(false);
    expect(canReplayDelays(undefined, assigned.slice(0, 1), 'a', 7)).toBe(true);
    expect(canReplayDelays(undefined, assigned.slice(0, 1), 'a', NaN)).toBe(false);
    expect(canReplayDelays(undefined, assigned.slice(0, 1), 'missing', 7)).toBe(false);
    const fixed: typeof assigned = [['a', testMotor(false, 3)], ['b', testMotor(false, 5)]];
    expect(canReplayDelays(undefined, fixed, 'a', 3)).toBe(true);
    expect(canReplayDelays(undefined, fixed, 'a', 4)).toBe(false);
    const resolution = await solve();
    expect(canReplayDelays(resolution, assigned, 'a', 10)).toBe(true);
    expect(canReplayDelays(resolution, assigned, 'a', 7)).toBe(false);
  });
});
