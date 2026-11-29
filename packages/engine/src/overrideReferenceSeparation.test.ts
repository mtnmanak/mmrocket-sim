import { describe, expect, it } from 'vitest';
import { OrkRocket, type ComponentNode, type MotorSpec, type RocketTree, type FlightResult } from './orkEngine.js';

// Synthetic curve: no catalogue dependency. Only the booster is powered.
const MOTOR: MotorSpec = {
  designation: 'Separation test', diameter: 0.024, length: 0.1,
  times: [0, 0.05, 1, 1.2], thrusts: [0, 30, 30, 0],
  masses: [0.1, 0.099, 0.075, 0.07], cgX: 0.05, ejectionDelay: 1000,
};
const AREA = 0.001;
const CD = 0.7;

function tree(carried: boolean, boosterCarrier = false): RocketTree {
  const large = 0.05, small = 0.025;
  const body = (radius: number, booster: boolean): ComponentNode => ({
    type: 'bodytube', length: booster ? 0.2 : 0.4, outerRadius: radius,
    thickness: 0.0005, density: 950,
    children: [
      { type: 'trapezoidfinset', finCount: 3, rootChord: 0.1, tipChord: 0.05,
        sweep: 0.03, height: 0.06, thickness: 0.002, crossSection: 'rounded',
        position: { method: 'bottom', offset: 0 } },
      ...(booster ? [{ type: 'innertube', id: 'mount', motorMount: true,
        length: 0.1, outerRadius: 0.013, thickness: 0.0005,
        position: { method: 'bottom', offset: 0 } }] : []),
      ...(booster === boosterCarrier ? [{
        type: 'railbutton', outerDiameter: 0.014, launchGuide: false, overrideMass: 0,
        overrideCD: CD * AREA / (Math.PI * large ** 2),
        ...(carried ? { overrideCDReferenceRadius: large } : {}),
      }] : []),
    ],
  } as unknown as ComponentNode);
  const susR = boosterCarrier ? large : small;
  return { name: 'Override separation', components: [
    { type: 'stage', name: 'Sustainer', children: [
      { type: 'nosecone', length: 0.15, aftRadius: susR, thickness: 0.001, overrideMass: 0.1 },
      body(susR, false),
    ] },
    { type: 'stage', name: 'Booster', separationEvent: 'burnout',
      children: [body(boosterCarrier ? small : large, true)] },
  ] } as unknown as RocketTree;
}

describe('generated override area survives a change of active stages', () => {
  it.each(['classic', 'kbf', 'hybrid'] as const)('keeps scalar CdA on both sides of separation (%s)', (model) => {
    for (const carried of [true, false]) {
      const rocket = OrkRocket.buildTree(tree(carried));
      rocket.setMotorById('mount', MOTOR);
      rocket.setRogersModifiedBarrowman(model === 'kbf');
      rocket.setHybridAero(model === 'hybrid');
      // Exercise both inner calculators even in this subsonic fixture.
      if (model === 'hybrid') rocket.setHybridBand(0, 0.2);
      const result = rocket.simulate({ series: 'full', randomSeed: 7, windAverage: 0, windStdDeviation: 0 });
      expect(result.events.some(e => e.type === 'SIM_ABORT')).toBe(false);
      expect(result.events.some(e => e.type === 'STAGE_SEPARATION')).toBe(true);
      expect(result.branches).toHaveLength(2);
      const separation = result.events.find(e => e.type === 'STAGE_SEPARATION')!.time;
      const branch = result.branches!.find(b => b.name === 'Sustainer')!;
      const apogee = branch.events.find(e => e.type === 'APOGEE')!.time;
      // Tumble switches away from RK4/Barrowman and has no override drag bucket.
      const end = Math.min(apogee, branch.events.find(e => e.type === 'TUMBLE')?.time ?? Infinity);
      const s = branch.series;
      let before = 0, after = 0;
      s.time.forEach((t, i) => {
        if (t >= end || Math.abs(t - separation) < 1e-6 || !Number.isFinite(s['Cd']![i])) return;
        expect(s['Ar']![i]! / (Math.PI * (t < separation ? 0.05 : 0.025) ** 2) - 1).toBeCloseTo(0, 12);
        const override = s['Cd']![i]! - s['Cdf']![i]! - s['Cdp']![i]! - s['Cdb']![i]!;
        const want = CD * AREA;
        const actual = carried ? override * s['Ar']![i]! : override * Math.PI * 0.05 ** 2;
        // Relative error: subtraction of the four drag buckets costs a few ulps.
        expect(actual / want - 1, `${model} carried=${carried} t=${t}`).toBeCloseTo(0, 10);
        if (t < separation) before++; else after++;
      });
      expect(before).toBeGreaterThan(5);
      expect(after).toBeGreaterThan(5);
    }
  }, 60_000);

  it('also rescales a carrier on a narrower separated booster', () => {
    const rocket = OrkRocket.buildTree(tree(true, true));
    rocket.setMotorById('mount', MOTOR);
    const result = rocket.simulate({ series: 'full', randomSeed: 7, windAverage: 0, windStdDeviation: 0 });
    expect(result.events.some(e => e.type === 'SIM_ABORT')).toBe(false);
    expect(result.events.some(e => e.type === 'STAGE_SEPARATION')).toBe(true);
    expect(result.branches).toHaveLength(2);
    const separation = result.events.find(e => e.type === 'STAGE_SEPARATION')!.time;
    const branch = result.branches!.find(b => b.name === 'Booster')!;
    const apogee = branch.events.find(e => e.type === 'APOGEE')!.time;
    const end = Math.min(apogee, branch.events.find(e => e.type === 'TUMBLE')?.time ?? Infinity);
    const s = branch.series;
    let rows = 0;
    s.time.forEach((t, i) => {
      if (t <= separation + 1e-6 || t >= end || !Number.isFinite(s['Cd']![i])) return;
      expect(s['Ar']![i]! / (Math.PI * 0.025 ** 2) - 1).toBeCloseTo(0, 12);
      const override = s['Cd']![i]! - s['Cdf']![i]! - s['Cdp']![i]! - s['Cdb']![i]!;
      expect(override * s['Ar']![i]! / (CD * AREA) - 1).toBeCloseTo(0, 10);
      rows++;
    });
    expect(rows).toBeGreaterThan(5);
  }, 60_000);
});

function visit(tree: RocketTree, fn: (n: ComponentNode) => void) {
  const walk = (nodes: ComponentNode[]) => nodes.forEach(n => { fn(n); walk(n.children ?? []); });
  walk(tree.components);
}

// Zero appendage drag makes the recorded buckets body-only, without changing lift.
function ratioTree(normalized: boolean, booster = false, single = false): RocketTree {
  const t = tree(true, booster);
  visit(t, n => {
    if (n.type === 'trapezoidfinset') n['overrideCD'] = 0;
    if (n.type === 'railbutton') {
      n['overrideCDBodyRatio'] = 0.08;
      if (normalized) n['overrideCDBodyNormalized'] = true;
    }
  });
  if (single) {
    t.components = [t.components[0]!];
    t.components[0]!.children![1]!.children!.push({ type: 'innertube', id: 'mount', motorMount: true,
      length: 0.1, outerRadius: 0.013, thickness: 0.0005 });
  }
  return t;
}

function bodyAtReference(t: RocketTree, model: 'classic' | 'kbf' | 'hybrid' = 'classic', isa = true) {
  const bare = structuredClone(t);
  visit(bare, n => { if (n.type === 'railbutton') { n['overrideCD'] = 0; delete n['overrideCDBodyRatio']; } });
  const r = OrkRocket.buildTree(bare);
  r.setRogersModifiedBarrowman(model === 'kbf');
  r.setHybridAero(model === 'hybrid');
  if (model === 'hybrid') r.setHybridBand(0, 0.6);
  const s = r.dragSweep({ machMin: 0.3, machMax: 0.3, machStep: 1, aoaDeg: 0,
    ...(isa ? { machAlt: [[0.3, 0]] as [number, number][] } : {}) });
  return s.powerOff.total[0]!;
}

function flyRatio(t: RocketTree, model: 'classic' | 'kbf' | 'hybrid' = 'classic', motor = MOTOR): FlightResult {
  const r = OrkRocket.buildTree(t);
  r.setMotorById('mount', motor);
  r.setRogersModifiedBarrowman(model === 'kbf');
  r.setHybridAero(model === 'hybrid');
  if (model === 'hybrid') r.setHybridBand(0, 0.6);
  return r.simulate({ series: 'full', randomSeed: 7, windAverage: 0, windStdDeviation: 0 });
}

describe('J7-K2 normalized camera-shroud body ratio', () => {
  it.each([false, true])('anchors the drag area near M0.3 after separation (booster=%s)', booster => {
    const t = ratioTree(true, booster);
    const full = bodyAtReference(t);
    if (!booster) {
      const mirror = structuredClone(t);
      visit(mirror, n => { if (n.type === 'bodytube' || n.type === 'nosecone') n['finish'] = 'mirror'; });
      console.log('J7-K2 reference conditions', JSON.stringify({
        fullCdISA288K: full, fullCdApp293K: bodyAtReference(t, 'classic', false),
        mirrorFullCdISA288K: bodyAtReference(mirror), mirrorFullCdApp293K: bodyAtReference(mirror, 'classic', false),
      }));
    }
    const result = flyRatio(t, 'classic', { ...MOTOR, thrusts: [0, 150, 150, 0] });
    const separation = result.events.find(e => e.type === 'STAGE_SEPARATION')!.time;
    const b = result.branches!.find(b => b.name === (booster ? 'Booster' : 'Sustainer'))!;
    const end = Math.min(...b.events.filter(e => e.type === 'APOGEE' || e.type === 'TUMBLE').map(e => e.time));
    const s = b.series;
    const indices = s.time.flatMap((time, i) => time > separation + 1e-6 && time < end && Number.isFinite(s['Cd']![i]) ? [i] : []);
    expect(indices.length).toBeGreaterThan(0);
    const i = indices.reduce((best, j) => Math.abs(s.mach[j]! - 0.3) < Math.abs(s.mach[best]! - 0.3) ? j : best);
    expect(Math.abs(s.mach[i]! - 0.3)).toBeLessThan(0.01);
    const area = (s['Cd']![i]! - s['Cdf']![i]! - s['Cdp']![i]! - s['Cdb']![i]!) * s['Ar']![i]!;
    const intended = 0.08 * full * Math.PI * 0.05 ** 2;
    // This flight sample is near, rather than exactly at, M0.3/sea level.
    // 2% covers its Mach spacing and local atmosphere; the all-row checks
    // below separately pin the actual normalization arithmetic to 1e-10.
    expect(Math.abs(area / intended - 1)).toBeLessThan(0.02);
  }, 60_000);

  it('preserves current-Mach scratch for a later unnormalized protuberance', () => {
    const t = ratioTree(true);
    visit(t, n => {
      if (n.type === 'bodytube' && n.children?.some(c => c.type === 'railbutton')) {
        n.children.push({ type: 'railbutton', launchGuide: false, overrideMass: 0,
          overrideCD: 0, overrideCDBodyRatio: 0.04, overrideCDReferenceRadius: 0.05 });
      }
    });
    const scale = bodyAtReference(t) / bodyAtReference({ ...t, components: [t.components[0]!] });
    const result = flyRatio(t);
    const separation = result.events.find(e => e.type === 'STAGE_SEPARATION')!.time;
    const branch = result.branches!.find(b => b.name === 'Sustainer')!;
    const end = Math.min(...branch.events.filter(e => e.type === 'APOGEE' || e.type === 'TUMBLE').map(e => e.time));
    let rows = 0;
    const s = branch.series;
    s.time.forEach((time, i) => {
      if (time <= separation + 1e-6 || time >= end || !Number.isFinite(s['Cd']![i])) return;
      const body = s['Cdf']![i]! + s['Cdp']![i]! + s['Cdb']![i]!;
      const expected = (0.08 * scale + 0.04) * body * Math.PI * 0.05 ** 2;
      const actual = (s['Cd']![i]! - body) * s['Ar']![i]!;
      expect(actual / expected - 1).toBeCloseTo(0, 10);
      rows++;
    });
    expect(rows).toBeGreaterThan(5);
  }, 60_000);

  it.each((['classic', 'kbf', 'hybrid'] as const).flatMap(model => [false, true].map(booster => ({ model, booster }))))(
    'uses a fixed M0.3 live-body reference ($model, booster=$booster)', ({ model, booster }) => {
      const t = ratioTree(true, booster);
      const full = bodyAtReference(t, model);
      const result = flyRatio(t, model);
      const separation = result.events.find(e => e.type === 'STAGE_SEPARATION')!.time;
      expect(result.events.some(e => e.type === 'SIM_ABORT')).toBe(false);
      const stage = booster ? 1 : 0;
      const live = bodyAtReference({ ...t, components: [t.components[stage]!] }, model);
      expect(Math.abs(full / live - 1)).toBeGreaterThan(0.1);
      const b = result.branches!.find(b => b.name === (booster ? 'Booster' : 'Sustainer'))!;
      const end = Math.min(...b.events.filter(e => e.type === 'APOGEE' || e.type === 'TUMBLE').map(e => e.time));
      let rows = 0;
      const s = b.series;
      s.time.forEach((time, i) => {
        if (time <= separation + 1e-6 || time >= end || !Number.isFinite(s['Cd']![i])) return;
        const body = s['Cdf']![i]! + s['Cdp']![i]! + s['Cdb']![i]!;
        const area = (s['Cd']![i]! - body) * s['Ar']![i]!;
        // The independent sea-level M0.3 sweeps use the same body arithmetic.
        // Relative 1e-10 allows cancellation in Cd minus its three buckets.
        const expected = 0.08 * body * Math.PI * 0.05 ** 2 * full / live;
        expect(area / expected - 1, `${model} booster=${booster} t=${time}`).toBeCloseTo(0, 10);
        rows++;
      });
      expect(rows).toBeGreaterThan(5);
  }, 60_000);

  it('keeps attached and single-stage full series bit-identical with and without the flag', () => {
    for (const single of [false, true]) {
      const old = flyRatio(ratioTree(false, false, single));
      const fixed = flyRatio(ratioTree(true, false, single));
      const end = single ? Infinity : old.events.find(e => e.type === 'STAGE_SEPARATION')!.time;
      const count = old.series.time.filter(t => t < end).length;
      for (const [key, values] of Object.entries(old.series)) {
        expect(fixed.series[key]?.slice(0, count), key).toEqual(values?.slice(0, count));
      }
      const a = OrkRocket.buildTree(ratioTree(false, false, single));
      const b = OrkRocket.buildTree(ratioTree(true, false, single));
      expect(b.forceSamples([0.1, 0.3, 0.8, 1.1, 1.5])).toEqual(a.forceSamples([0.1, 0.3, 0.8, 1.1, 1.5]));
    }
  }, 60_000);

  it.each([NaN, Infinity, -Infinity])('treats a JSON-null reference radius (%s) like an absent key', radius => {
    const absent = tree(false);
    const nonfinite = structuredClone(absent);
    visit(nonfinite, n => { if (n.type === 'railbutton') n['overrideCDReferenceRadius'] = radius; });
    expect(JSON.stringify(nonfinite)).toContain('"overrideCDReferenceRadius":null');
    expect(OrkRocket.buildTree(nonfinite).forceSamples([0.3, 0.8])).toEqual(OrkRocket.buildTree(absent).forceSamples([0.3, 0.8]));
  });

  it('uses the MAXIMUM 10 mm diameter fallback for a carried L0 below 1 mm', () => {
    const tiny = tree(true);
    visit(tiny, n => { if (n.type === 'railbutton') n['overrideCDReferenceRadius'] = 0.0001; });
    const fallback = structuredClone(tiny);
    visit(fallback, n => { if (n.type === 'railbutton') n['overrideCDReferenceRadius'] = 0.005; });
    expect(OrkRocket.buildTree(tiny).forceSamples([0.1, 0.3, 0.8])).toEqual(OrkRocket.buildTree(fallback).forceSamples([0.1, 0.3, 0.8]));
  });

  it.each([false, true])('handles a strap-on active-stage set (normalized=%s)', normalized => {
    const t = ratioTree(normalized, false, true);
    t.components[0]!.children![0]!['overrideMass'] = 1;
    const live = bodyAtReference(t);
    t.components[0]!.children![1]!.children!.push({
      type: 'parallelstage', id: 'pods', name: 'Strap-ons', instanceCount: 2,
      radiusMethod: 'relative', radiusOffset: 0, separationEvent: 'burnout',
      position: { method: 'bottom', offset: 0 },
      children: [
        { type: 'nosecone', length: 0.15, aftRadius: 0.05, thickness: 0.001 },
        { type: 'bodytube', id: 'pod-mount', motorMount: true, length: 0.2,
          outerRadius: 0.05, thickness: 0.0005, density: 950 },
      ],
    });
    const full = bodyAtReference(t);
    const r = OrkRocket.buildTree(t);
    r.setMotorById('mount', MOTOR);
    r.setMotorById('pod-mount', MOTOR);
    const result = r.simulate({ series: 'full', randomSeed: 7, windAverage: 0, windStdDeviation: 0 });
    expect(result.events.some(e => e.type === 'STAGE_SEPARATION'), JSON.stringify(result.events)).toBe(true);
    const separation = result.events.find(e => e.type === 'STAGE_SEPARATION')!.time;
    const s = result.series;
    const end = Math.min(...result.events.filter(e => e.type === 'APOGEE' || e.type === 'TUMBLE').map(e => e.time));
    let rows = 0;
    s.time.forEach((time, i) => {
      if (time <= separation + 1e-6 || time >= end || !Number.isFinite(s['Cd']![i])) return;
      const body = s['Cdf']![i]! + s['Cdp']![i]! + s['Cdb']![i]!;
      const actual = (s['Cd']![i]! - body) * s['Ar']![i]!;
      const expected = 0.08 * body * Math.PI * 0.05 ** 2 * (normalized ? full / live : 1);
      expect(actual / expected - 1).toBeCloseTo(0, 10);
      rows++;
    });
    expect(rows).toBeGreaterThan(5);
  }, 60_000);
});
