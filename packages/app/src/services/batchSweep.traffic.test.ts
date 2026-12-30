// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import bundle from '../data/motorCurves.json';
import { isPreferredFlightCurve, PREFERRED_CURVE_FILES, QUARANTINED_CURVE_FILES } from './curveCuration.mjs';
import type { BatchSweepInput } from './batchSweep.js';
import { labelMotor } from './motorLabels.testSupport.js';
import { delayPolicy } from './motorDelayPolicy.js';
import { INITIAL_UNITS } from '../prefs/units.js';
import { catalogueFetch, daysAfter, manifestOf, publication } from './catalogueFixture.testSupport.js';

beforeEach(() => { vi.resetModules(); localStorage.clear(); });
afterEach(() => { vi.unstubAllGlobals(); vi.doUnmock('../data/motorCurves.json'); localStorage.clear(); });

async function setup() {
  const { OrkRocket } = await import('@online-openrocket/engine');
  const { defaultTree, engineTree, motorMounts, splitClusterTree } = await import('../tree/treeModel.js');
  const { DEFAULT_CONDITIONS } = await import('./launchConditions.js');
  const { MOTOR_DB } = await import('./motorDb.js');
  const { runBatchSweep } = await import('./batchSweep.js');
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!;
  mount.cluster = '4-ring';
  const target = { id: mount.id!, label: 'Motor mount', diameterMm: 18, motorCount: 4, maxMotorLengthM: null };
  const input: BatchSweepInput = {
    tree, info: OrkRocket.buildTree(engineTree(tree)).staticInfo(), mounts: [target], target,
    candidates: [], splits: [splitClusterTree(tree, mount.id!)!], assignedMountMotors: {}, assignedMotors: {},
    assignedMotorIds: {}, assignedIgnitions: {}, model: 'eb', autoDelay: false, launch: DEFAULT_CONDITIONS, rocketName: 'Traffic test',
  };
  const sweep = (yieldToUi = async () => {}) => runBatchSweep(input, { signal: new AbortController().signal }, {
    yieldToUi, nozzleFor: async () => null,
  });
  return { input, sweep, MOTOR_DB, OrkRocket };
}

it('Batch flies the same scaled curated samples and reaches the same apogee as Launch', async () => {
  const { motorId, simfileId } = PREFERRED_CURVE_FILES.find(f => isPreferredFlightCurve(f.motorId, f.simfileId))!;
  const usual = [[0, 0], [0.1, 18], [0.5, 12], [1, 0]];
  const curated = [[0, 0], [0.1, 20], [0.5, 12], [1, 0]];
  vi.doMock('../data/motorCurves.json', () => ({ default: { complete: true, curves: { [motorId]: [
    { simfileId: 'batch-certified-fixture', source: 'cert', format: 'RASP', samples: usual },
    { simfileId, source: 'user', format: 'RASP', samples: curated },
  ] } } }));
  const { input, sweep, OrkRocket } = await setup();
  const candidate = { motorId, designation: 'D12', commonName: 'D12', manufacturerAbbrev: 'Fixture', impulseClass: 'D',
    type: 'SU' as const, diameter: 18, length: 70, avgThrustN: 12, maxThrustN: 20, totImpulseNs: 10, burnTimeS: 1,
    totalWeightG: 25, propWeightG: 12, delays: '5', availability: 'regular' };
  const { loadMotorForMount } = await import('./motorLoad.js');
  const { applyCatalogueCurveChoice } = await import('./thrustcurve.js');
  const { simulateDesign } = await import('./simulateDesign.js');
  input.candidates = [candidate];
  input.splits = [];
  const loaded = await loadMotorForMount(candidate, 5, { units: INITIAL_UNITS });
  const filed = applyCatalogueCurveChoice(loaded.spec, motorId, candidate.totImpulseNs, true);
  expect(filed.thrusts).toEqual(curated.map(([, thrust]) => thrust));
  expect(loaded.spec.thrusts).not.toEqual(filed.thrusts);
  const motor = { ...loaded, ignition: { event: 'automatic' as const, delay: 0 } };
  const { run: launch } = await simulateDesign({
    tree: input.tree, launch: input.launch, detachedOverrides: {}, savedConfigs: [], activeConfigId: null,
    measured: { massKg: null, cgM: null }, mountMotors: { [input.target.id]: motor },
  }, { aero: { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false }, publishedExit: () => null });
  const installed = vi.spyOn(OrkRocket.prototype, 'setMotorById');
  try {
    const { rows } = await sweep();
    expect(rows[0]?.run, rows[0]?.error).toBeDefined();
    expect(rows[0]?.run?.maxAltitude).toBeCloseTo(launch.maxAltitude, 6);
    expect(rows[0]?.run?.flownCurves?.[0]?.curveScale).toEqual(launch.flownCurves?.[0]?.curveScale);
    expect(installed).toHaveBeenCalled();
    for (const [, spec] of installed.mock.calls) {
      expect(spec.times).toEqual(loaded.spec.times);
      expect(spec.thrusts).toEqual(loaded.spec.thrusts);
    }
  } finally {
    installed.mockRestore();
  }
}, 30_000);

it('S7f-4 flies the sweep-start curated curve after another publication arrives', async () => {
  const { input, sweep, OrkRocket } = await setup();
  const db = await import('./motorDb.js');
  const candidate = { ...labelMotor('D12', 'Fixture', 'batch-snapshot-added'), batchDelay: 5 };
  input.candidates = [candidate];
  input.splits = [];
  input.model = 'kbf';
  const generated = daysAfter(db.MOTOR_DB_DATE, 1);
  const file = (peak: number) => ({ simfileId: 'batch-snapshot-fixture', source: 'cert', format: 'RASP',
    samples: [[0, 0], [0.1, peak], [0.5, 12], [1, 0]] });
  const publish = (revision: number, peak: number) => publication(
    `${generated}.${revision}`, [candidate], { [candidate.motorId]: [file(peak)] },
  );
  const [earlier, later] = await Promise.all([publish(2, 22), publish(3, 31)]);
  const install = (pub: typeof earlier) => db.setCatalogueOverlay({
    baseGenerated: db.MOTOR_DB_DATE, fetchedAt: generated, liveCount: 1, added: [candidate], changed: [], removed: [], rejected: [],
    snapshot: { id: pub.id, generated, motorsSha256: pub.entry.motors.sha256, curves: pub.entry.curves },
  });
  const fetch = vi.fn(catalogueFetch(manifestOf(later), [earlier, later]));
  vi.stubGlobal('fetch', fetch);
  install(earlier);
  const update = vi.fn().mockImplementationOnce(() => install(later));
  const installed = vi.spyOn(OrkRocket.prototype, 'setMotorById');
  try {
    const { rows } = await sweep(async () => { update(); });
    expect.soft(fetch.mock.calls.map(([url]) => String(url))).toEqual([expect.stringContaining(earlier.entry.curves.path)]);
    expect(rows[0]?.run, rows[0]?.error).toBeDefined();
    expect(installed).toHaveBeenCalled();
    expect(installed.mock.calls.map(([, spec]) => Array.from(spec.thrusts))).toEqual(
      installed.mock.calls.map(() => [0, 22, 12, 0]),
    );
    expect(rows[0]?.run?.motorId).toBe(candidate.motorId);
    const { fetchMotorSpec } = await import('./thrustcurve.js');
    const current = await fetchMotorSpec(candidate, 5);
    expect(Array.from(current.thrusts)).toEqual([0, 31, 12, 0]);
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      expect.stringContaining(earlier.entry.curves.path), expect.stringContaining(later.entry.curves.path),
    ]);
  } finally {
    installed.mockRestore();
    db.setCatalogueOverlay(null);
  }
}, 30_000);

it('a Batch over every known no-curve catalogue motor makes zero requests, including mixed combinations', async () => {
  const { input, sweep, MOTOR_DB } = await setup();
  const curves: Record<string, unknown> = bundle.curves;
  input.candidates = MOTOR_DB.filter((m) => !Object.hasOwn(curves, m.motorId));
  expect(input.candidates.length).toBeGreaterThanOrEqual(2);
  const expectedCounts = new Map(input.candidates.map(motor => {
    const policy = delayPolicy(motor);
    const variants = policy.kind === 'fixed' && policy.soldDelays.length
      ? policy.soldDelays.length + Number(policy.plugged) : 1;
    return [motor.motorId, variants];
  }));
  // Cover all catalogue misses in the single pass. Keep the mixed pass small.
  input.splits = [];
  const fetcher = vi.fn(async () => new Response('{"results":[]}'));
  vi.stubGlobal('fetch', fetcher);
  const out = await sweep();
  const actualCounts = new Map<string, number>();
  for (const { entry } of out.rows) {
    actualCounts.set(entry.motorId, (actualCounts.get(entry.motorId) ?? 0) + 1);
  }
  expect(actualCounts).toEqual(expectedCounts);
  expect(new Set(out.rows.map(row => row.key)).size).toBe(out.rows.length);
  const withheld = new Set(QUARANTINED_CURVE_FILES.map(file => file.motorId));
  const quarantined = out.rows.filter(row => withheld.has(row.entry.motorId));
  expect(quarantined.length).toBeGreaterThan(0);
  for (const row of quarantined) {
    expect(row.run).toBeUndefined();
    expect(row.error).toMatch(/withheld.*another motor's data/);
  }
  expect(out.rows.filter(row => !withheld.has(row.entry.motorId))
    .every(row => !row.run && row.error?.startsWith('No sample data available for '))).toBe(true);
  expect(fetcher).not.toHaveBeenCalled();
  const { splitClusterTree } = await import('../tree/treeModel.js');
  // Keep real catalogue-miss IDs but control their policies. The mixed pass
  // includes two delays of the same motor and the other manufacturer's motor.
  const ordinary = input.candidates.filter(motor => !withheld.has(motor.motorId));
  input.candidates = [
    { ...labelMotor('TestA', 'Fixture A', ordinary[0]!.motorId),
      delayAdjustable: false, delays: '3,5' },
    { ...labelMotor('TestB', 'Fixture B', ordinary[1]!.motorId),
      delayAdjustable: false, delays: '4' },
  ];
  input.splits = [splitClusterTree(input.tree, input.target.id)!];
  const mixed = await sweep();
  expect(mixed.rows.filter(row => !row.combo)).toHaveLength(3);
  expect(mixed.rows.filter(row => row.combo).map(row => row.label)).toEqual([
    '2× Fixture A TestA-3 + 2× Fixture A TestA-5',
    '2× Fixture A TestA-3 + 2× Fixture B TestB-4',
    '2× Fixture A TestA-5 + 2× Fixture B TestB-4',
  ]);
  expect(mixed.rows.every((r) => !r.run && r.error?.startsWith('No sample data available for '))).toBe(true);
  expect(fetcher).not.toHaveBeenCalled();
});

it('a failed curve bundle stops Batch before any download, while single Load retains its fallback', async () => {
  vi.doMock('../data/motorCurves.json', () => { throw new Error('chunk gone'); });
  const { input, sweep, MOTOR_DB } = await setup();
  input.candidates = MOTOR_DB.slice(0, 3);
  const fetcher = vi.fn(async () => new Response('{"results":[]}'));
  vi.stubGlobal('fetch', fetcher);
  await expect(sweep()).rejects.toThrow(/The thrust curves bundled with the app did not load — Save this tab’s design as an \.ork file before reloading: .*another tab’s design.* Reload the app and run again\./);
  expect(fetcher).not.toHaveBeenCalled();
  const { fetchMotorSpec, NoPublishedCurveError } = await import('./thrustcurve.js');
  await expect(fetchMotorSpec(input.candidates[0]!, 5)).rejects.toBeInstanceOf(NoPublishedCurveError);
  expect(fetcher).toHaveBeenCalledOnce();
});

it('a failed bundle still lets Batch fly candidates with cached curves without requests', async () => {
  vi.doMock('../data/motorCurves.json', () => { throw new Error('chunk gone'); });
  const { input, sweep } = await setup();
  const candidate = { ...labelMotor('C6', 'Estes', 'cached-traffic-c6'), diameter: 18,
    impulseClass: 'C', avgThrustN: 6, totImpulseNs: 8, burnTimeS: 1.3, totalWeightG: 25, propWeightG: 11,
    delayAdjustable: false, delays: '3,5,7' };
  input.candidates = [candidate];
  input.splits = [];
  const samples = [{ time: 0, thrust: 0 }, { time: 0.1, thrust: 10 }, { time: 1, thrust: 8 }, { time: 1.3, thrust: 0 }];
  localStorage.setItem(`tc:samples:v8:${candidate.motorId}`, JSON.stringify({ samples, masses: null, curveEvidence: 2 }));
  const fetcher = vi.fn(async () => { throw new Error('unexpected download'); });
  vi.stubGlobal('fetch', fetcher);
  const out = await sweep();
  expect(out.rows.map(row => row.run?.delayS)).toEqual([3, 5, 7]);
  expect(out.rows.every(row => !row.error)).toBe(true);
  expect(fetcher).not.toHaveBeenCalled();

  // Batch can use legacy cached samples even online, without refreshing.
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  localStorage.setItem(`tc:samples:v8:${candidate.motorId}`, JSON.stringify({ samples, masses: null }));
  try {
    const legacy = await sweep();
    expect(legacy.rows.map(row => row.run?.delayS)).toEqual([3, 5, 7]);
    expect(legacy.rows.every(row => !row.error)).toBe(true);
    const { commentsOf } = await import('./simReport.js');
    for (const row of legacy.rows) {
      expect(commentsOf(row.run!)).toContainEqual({
        text: expect.stringContaining('The app used catalogue weights.'), level: 'caution',
      });
    }
  } finally { online.mockRestore(); }
  expect(fetcher).not.toHaveBeenCalled();
  localStorage.setItem(`tc:samples:v8:${candidate.motorId}`, JSON.stringify({ samples, masses: null, curveEvidence: 2 }));
  // One uncached candidate must still stop the whole run before downloading.
  input.candidates = [...input.candidates, { ...candidate, motorId: 'uncached' }];
  await expect(sweep()).rejects.toThrow(/Save this tab’s design.*before reloading.*Reload the app and run again/);
  expect(fetcher).not.toHaveBeenCalled();
  // A corrupt cache must not bypass that refusal either.
  localStorage.setItem('tc:samples:v8:uncached', '{"samples":[{"time":"bad","thrust":1}]}');
  await expect(sweep()).rejects.toThrow(/Save this tab’s design.*before reloading.*Reload the app and run again/);
  expect(fetcher).not.toHaveBeenCalled();
});

it('a breaker opened after candidate k skips all remaining network candidates and their combinations', async () => {
  const { input, sweep, MOTOR_DB } = await setup();
  input.candidates = [0, 1, 2, 3].map((i) => ({ ...MOTOR_DB[0]!, motorId: `new-${i}`, designation: `new-${i}` }));
  // k=1: an empty successful answer, then 503, then only breaker refusals.
  const fetcher = vi.fn(async () => new Response('{}', { status: 503 }));
  fetcher.mockImplementationOnce(async () => new Response('{"results":[]}'));
  vi.stubGlobal('fetch', fetcher);
  const out = await sweep();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(out.rows).toHaveLength(10);
  expect(out.rows[0]!.error).toMatch(/No sample data/);
  expect(out.rows[1]!.error).toMatch(/HTTP 503/);
  expect(out.rows.slice(2, 4).every((r) => r.error?.includes('app will not ask it again for about 10 minutes'))).toBe(true);
  expect(out.rows.every((r) => !r.run)).toBe(true);
});

it('a 404 candidate in a 4-ring run is requested once across single and combination passes', async () => {
  const { input, sweep, MOTOR_DB } = await setup();
  input.candidates = [0, 1, 2, 3].map(i => ({ ...MOTOR_DB[0]!, motorId: `new-${i}`, designation: `new-${i}` }));
  const fetcher = vi.fn<typeof fetch>(async () => new Response('{}', { status: 404 }));
  vi.stubGlobal('fetch', fetcher);
  const out = await sweep();
  for (const candidate of input.candidates) {
    expect(fetcher.mock.calls.filter(call => JSON.parse(String(call[1]?.body)).motorIds[0] === candidate.motorId))
      .toHaveLength(1);
  }
  expect(out.rows).toHaveLength(10);
  expect(out.rows.every(r => !r.run && r.error?.includes('HTTP 404'))).toBe(true);
});
