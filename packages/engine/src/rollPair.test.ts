import { describe, expect, it } from 'vitest';
import { OrkRocket, type RocketTree } from './orkEngine.js';

// The corrected roll pair (round 2 row 24, engine-java/patches/LEDGER.md, FinSetCalc), ON by default in every
// model except Classic, which never reads the switch: roll forcing with equation 19 of NACA Report 1307 for
// (1 + tau), and roll damping with the fin's own finite-span slope. Both or neither: one alone moves the steady
// roll rate away from the measured one. Comparisons are between builds in this process or with a formula,
// never with a stored kernel float.

const DEG = Math.PI / 180;
/** DREV's and AEDC's Basic Finner: 4 rectangular fins, chord = span = 1 d, tau = 1/3. */
const finner = (cant = DEG, finCount = 4): RocketTree => ({
  name: 'finner',
  components: [
    { type: 'nosecone', shape: 'ogive', length: 0.135, aftRadius: 0.0225, thickness: 0.001 },
    { type: 'bodytube', length: 0.405, outerRadius: 0.0225, thickness: 0.001, children: [{
      type: 'trapezoidfinset', finCount, rootChord: 0.045, tipChord: 0.045, sweep: 0, height: 0.045,
      thickness: 0.002, crossSection: 'airfoil', cant, position: { method: 'bottom', offset: 0 },
    }] },
  ],
} as unknown as RocketTree);
type Model = 'classic' | 'kbf' | 'supersonic' | 'hybrid';
const PAIR_MODELS: Model[] = ['kbf', 'supersonic', 'hybrid'];
const MODELS: Model[] = ['classic', ...PAIR_MODELS];
const setModel = (r: OrkRocket, model: Model): void => {
  r.setRogersModifiedBarrowman(model !== 'classic');
  r.setSupersonicAero(model === 'supersonic');
  r.setHybridAero(model === 'hybrid');
};
const open = (model: Model, on?: boolean, tree = finner()): OrkRocket => {
  const r = OrkRocket.buildTree(tree);
  setModel(r, model);
  if (on !== undefined) r.setExperimentalRollPair(on);
  return r;
};
const ROLL = 8, FORCE = 9, DAMP = 10;
/** Speed of sound of a force sample: the kernel's default conditions, 20 degrees C. */
const VS = 331.3 + 0.606 * 20;
/** Steady roll rate over speed times radius (pd/2V) per radian of cant, from the small-rate slopes. */
const helix = (r: OrkRocket, mach: number): number => {
  const v = r.forceSamples([mach], 0, 0, 0, 1)[0]!;
  return v[FORCE]! / DEG / (v[DAMP]! / (0.0225 / (mach * VS)));
};

describe('row 24: roll forcing and damping together', () => {
  it('is on by default outside Classic, and changes nothing but roll', () => {
    for (const model of PAIR_MODELS) for (const mach of [0.3, 0.95, 1.2, 2.5]) for (const aoa of [0, 0.05]) {
      const [plain, off, on] = [undefined, false, true].map(s => open(model, s).forceSamples([mach], aoa, 0.2, 0.1, 20)[0]!);
      expect(plain).toEqual(on);
      on!.forEach((x, i) => { if (![ROLL, FORCE, DAMP].includes(i)) expect(x, `${model} ${mach} column ${i}`).toBe(off![i]); });
      expect(on![FORCE]).not.toBe(off![FORCE]);
      expect(on![DAMP]).not.toBe(off![DAMP]);
    }
  });

  it('never reaches Classic, which keeps the pair of OpenRocket 24.12', () => {
    for (const mach of [0.3, 0.95, 1.2, 2.5]) for (const rate of [20, 3000]) {
      const [plain, off, on] = [undefined, false, true].map(s => open('classic', s).forceSamples([mach], 0.05, 0.2, 0.1, rate)[0]!);
      expect(off).toEqual(plain);
      expect(on).toEqual(plain);
    }
    // 24.12's own rule below Mach 0.9, written out for this rectangular fin: (1 + tau) in the forcing and
    // the two-dimensional slope 2 pi / beta over 48 strips in the damping.
    const s = 0.045, R = 0.0225, mach = 0.3, rate = 20, beta = Math.sqrt(1 - mach * mach), area = Math.PI * R * R;
    const slope = 2 * Math.PI * s * s / (1 + Math.sqrt(1 + beta * beta)) / area;
    const force = 4 * (s / 2 + R) * slope * (1 + R / (s + R)) * DEG / (2 * R);
    let strips = 0;
    for (let i = 0; i < 48; i++) strips += s * (R + i * s / 47) ** 2 * s / 47;
    const damp = 4 * 2 * Math.PI * rate * strips / (area * 2 * R * mach * VS * beta);
    const v = open('classic').forceSamples([mach], 0, 0, 0, rate)[0]!;
    expect(v[FORCE]! / force).toBeCloseTo(1, 4);
    expect(v[DAMP]! / damp).toBeCloseTo(1, 4);
  });

  it('follows the model when one rocket is switched back and forth', () => {
    const shared = open('kbf');
    for (const model of ['classic', 'supersonic', 'classic', 'hybrid', 'kbf', 'classic', 'kbf'] as Model[]) {
      setModel(shared, model);
      expect(shared.forceSamples([0.5, 1, 2], 0.02, 0, 0, 30), model).toEqual(open(model).forceSamples([0.5, 1, 2], 0.02, 0, 0, 30));
    }
  });

  it('multiplies the forcing by equation 19 over (1 + tau): 0.9349 / 1.3333 at tau 1/3', () => {
    for (const model of PAIR_MODELS) for (const mach of [0.3, 1.1, 2]) {
      const force = (on: boolean) => open(model, on).forceSamples([mach], 0, 0, 0, 1)[0]![FORCE]!;
      expect(force(true) / force(false)).toBeCloseTo(0.9349 / (4 / 3), 3);
    }
  });

  it('meets the measured steady roll rate of the Basic Finner within 20 %, where the old rule is far off', () => {
    // Forcing per radian of cant over damping per radian of pd/2V: AEDC-TR-76-58 (Mach 0.22, 2.5), DREV-TM-9703 (the rest).
    const measured: [number, number][] = [[0.22, 8.80 / 17.84], [1.058, 8.24 / 18.24], [1.254, 9.75 / 23.564],
      [1.799, 11.47 / 22.935], [2.5, 8.32 / 17.40], [3.312, 6.70 / 13.89]];
    for (const model of PAIR_MODELS) for (const [mach, want] of measured) {
      const ratio = helix(open(model), mach) / want;
      expect(ratio, `${model} Mach ${mach}`).toBeGreaterThan(0.8);
      expect(ratio, `${model} Mach ${mach}`).toBeLessThan(1.1);
    }
    expect(helix(open('classic'), 0.22) / measured[0]![1]).toBeLessThan(0.55);
    expect(helix(open('kbf', false), 0.22) / measured[0]![1]).toBeLessThan(0.55);
    expect(helix(open('supersonic', false), 2.5) / measured[4]![1]).toBeGreaterThan(2);
  });

  it('has no jump where the fin tips reach 15 degrees, and is odd in the roll rate', () => {
    for (const model of PAIR_MODELS) for (const mach of [0.5, 1.2, 2, 3]) {
      const r = open(model), edge = 15 * DEG * mach * VS / 0.0675;
      const damp = (p: number) => r.forceSamples([mach], 0, 0, 0, p)[0]![DAMP]!;
      expect(damp(edge * 1.02) / damp(edge * 0.98)).toBeLessThan(1.05);
      expect(damp(-50)).toBeCloseTo(-damp(50), 12);
    }
  });

  // The Basic Finner's fin is a rectangle, so the strip sum has a closed form: chord times the integral of
  // arm * min(rate * arm / V, 15 degrees) from root to tip, times the slope the forcing used (forcing = slope *
  // mean arm * equation 19 * cant). A root and tip strip at full weight reads 2.5 % high; no limit, far too high.
  it.each(PAIR_MODELS)('adds the strips up as an integral, each limited at 15 degrees, in both directions: %s', model => {
    const s = 0.045, R = 0.0225, limit = 15 * DEG;
    const cube = (lo: number, hi: number) => (hi ** 3 - lo ** 3) / 3, square = (lo: number, hi: number) => (hi ** 2 - lo ** 2) / 2;
    for (const mach of [0.3, 1.1, 2]) {
      const r = open(model), v = mach * VS;
      const perArm = r.forceSamples([mach], 0, 0, 0, 1)[0]![FORCE]! / DEG / 0.9349 / (s * (R + s / 2));
      const damp = (rate: number) => r.forceSamples([mach], 0, 0, 0, rate)[0]![DAMP]!;
      // The radius where a strip reaches the limit: beyond the tip, in mid-span, inside the root.
      for (const edge of [3 * (R + s), R + s / 2, R / 2]) {
        const rate = limit * v / edge, from = Math.min(Math.max(edge, R), R + s);
        const want = perArm * (rate / v * cube(R, from) + limit * square(from, R + s));
        for (const sign of [1, -1]) expect(Math.abs(sign * damp(sign * rate) / want - 1), `Mach ${mach}, limit at ${edge} m`).toBeLessThan(0.003);
      }
      // Every strip at its limit: a faster roll adds nothing.
      const full = limit * v / R * 1.01;
      expect(damp(5 * full)).toBeCloseTo(damp(full), 12);
      expect(damp(-5 * full)).toBeCloseTo(-damp(full), 12);
    }
  });

  it('gives a number, zero, where a fin root on the axis turns without airspeed', () => {
    // A nose cone takes freeform fins only.
    const tip = { name: 'tip fins', components: [
      { type: 'nosecone', shape: 'conical', length: 0.135, aftRadius: 0.0225, thickness: 0.001, children: [{
        type: 'freeformfinset', finCount: 3, points: [[0, 0], [0, 0.03], [0.03, 0.03], [0.03, 0.007]], thickness: 0.002, cant: DEG,
        position: { method: 'top', offset: 0 } }] },
      { type: 'bodytube', length: 0.4, outerRadius: 0.0225, thickness: 0.001 },
    ] } as unknown as RocketTree;
    for (const model of PAIR_MODELS) for (const rate of [0, 10, -10]) {
      const still = open(model, undefined, tip).forceSamples([0], 0, 0, 0, rate)[0]!;
      expect(still.slice(ROLL, DAMP + 1).every(Number.isFinite), `${model} ${rate}`).toBe(true);
      expect(still[DAMP]!).toBeCloseTo(0, 12);
      const flying = open(model, undefined, tip).forceSamples([0.3], 0, 0, 0, rate)[0]!;
      expect(Math.sign(flying[DAMP]!)).toBe(Math.sign(rate));
    }
  });

  it('gives no roll moment to fins without cant that do not turn', () => {
    for (const model of MODELS) expect(open(model, undefined, finner(0)).forceSamples([0.5], 0, 0, 0, 0)[0]!.slice(ROLL, DAMP + 1)).toEqual([0, 0, 0]);
  });
});

describe('row 24 in flight', () => {
  const flown = (cant: number, finCount = 3): RocketTree => ({ name: 'roll', components: [
    { type: 'nosecone', shape: 'ogive', length: 0.07, aftRadius: 0.012, thickness: 0.002, overrideMass: 0.03 },
    { type: 'bodytube', length: 0.3, outerRadius: 0.012, thickness: 0.0003, density: 950, children: [
      { type: 'trapezoidfinset', finCount, rootChord: 0.05, tipChord: 0.03, sweep: 0.02, height: 0.03, thickness: 0.003, cant },
      { type: 'innertube', id: 'mount', length: 0.07, outerRadius: 0.0095, thickness: 0.0005, motorMount: true, position: { method: 'bottom', offset: 0 } },
    ] },
  ] } as unknown as RocketTree);
  const C6 = { designation: 'C6', diameter: 0.018, length: 0.07, times: [0, 0.1, 0.3, 0.5, 1, 1.5, 1.85, 2],
    thrusts: [0, 12, 6, 5.1, 4.9, 4.8, 4.5, 0], masses: [0.024, 0.02346, 0.02238, 0.0213, 0.0186, 0.0159, 0.01401, 0.0132], cgX: 0.035, ejectionDelay: 7 };
  const fly = (model: Model, cant: number, set?: boolean, option?: boolean, finCount?: number) => {
    const r = open(model, set, flown(cant, finCount));
    r.setMotorById('mount', C6);
    return r.simulate({ launchRodLength: 1, windAverage: 3, windStdDeviation: 0.5, randomSeed: 7, timeStep: 0.05, maxTime: 2,
      series: 'full', experimentalRollPair: option });
  };
  const peakRoll = (q: ReturnType<typeof fly>) => Math.max(...q.series['dΦ']!.map(x => Math.abs(x ?? 0)));

  it('turns a slow canted rocket faster, and the switch flies the old pair again', () => {
    for (const model of PAIR_MODELS) {
      const now = fly(model, DEG), old = fly(model, DEG, false);
      expect(peakRoll(now) / peakRoll(old), model).toBeGreaterThan(1.5);
      expect(fly(model, DEG, undefined, false)).toStrictEqual(old);
      expect(fly(model, DEG, false, true)).toStrictEqual(now);
    }
  }, 30_000);

  it('leaves Classic with cant, and every model without cant, bit-identical', () => {
    expect(fly('classic', DEG, true)).toStrictEqual(fly('classic', DEG, false));
    for (const model of PAIR_MODELS) expect(fly(model, 0), model).toStrictEqual(fly(model, 0, false));
  }, 30_000);

  it('flies the largest cant, 15 degrees, with one fin and with eight', () => {
    for (const model of PAIR_MODELS) for (const finCount of [1, 8]) {
      const q = fly(model, 15 * DEG, undefined, undefined, finCount);
      expect(q.events.map(e => e.type).filter(type => /ABORT|EXCEPTION/.test(type)), `${model} ${finCount}`).toEqual([]);
      expect(Number.isFinite(peakRoll(q))).toBe(true);
      expect(peakRoll(q)).toBeGreaterThan(1);
    }
  }, 30_000);
});
