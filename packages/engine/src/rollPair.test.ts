import { describe, expect, it } from 'vitest';
import { OrkRocket, type RocketTree } from './orkEngine.js';

// Round 2 row 24 research switch `experimentalRollPair`, OFF by default (engine-java/patches/LEDGER.md,
// FinSetCalc): roll forcing with equation 19 of NACA Report 1307 for (1 + tau), and roll damping with the
// fin's own finite-span slope. Both or neither: one alone moves the steady roll rate away from the
// measured one. Every comparison is made between two builds in this process, never against a stored float.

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
const MODELS: Model[] = ['classic', 'kbf', 'supersonic', 'hybrid'];
const open = (model: Model, on?: boolean, tree = finner()): OrkRocket => {
  const r = OrkRocket.buildTree(tree);
  r.setRogersModifiedBarrowman(model !== 'classic');
  if (model === 'supersonic') r.setSupersonicAero(true);
  if (model === 'hybrid') r.setHybridAero(true);
  if (on !== undefined) r.setExperimentalRollPair(on);
  return r;
};
const ROLL = 8, FORCE = 9, DAMP = 10;
const VS = 340.38;
/** Steady roll rate over speed times radius (pd/2V) per radian of cant, from the small-rate slopes. */
const helix = (r: OrkRocket, mach: number): number => {
  const v = r.forceSamples([mach], 0, 0, 0, 1)[0]!;
  return v[FORCE]! / DEG / (v[DAMP]! / (0.0225 / (mach * VS)));
};

describe('row 24 research switch: roll forcing and damping together', () => {
  it('is off by default and leaves everything but roll alone when on', () => {
    for (const model of MODELS) for (const mach of [0.3, 0.95, 1.2, 2.5]) for (const aoa of [0, 0.05]) {
      const [plain, off, on] = [undefined, false, true].map(s => open(model, s).forceSamples([mach], aoa, 0.2, 0.1, 20)[0]!);
      expect(off).toEqual(plain);
      on!.forEach((x, i) => { if (![ROLL, FORCE, DAMP].includes(i)) expect(x, `${model} ${mach} column ${i}`).toBe(plain![i]); });
      expect(on![DAMP]).not.toBe(plain![DAMP]);
    }
  });

  it('multiplies the forcing by equation 19 over (1 + tau): 0.9349 / 1.3333 at tau 1/3', () => {
    for (const model of MODELS) for (const mach of [0.3, 1.1, 2]) {
      const force = (on: boolean) => open(model, on).forceSamples([mach], 0, 0, 0, 1)[0]![FORCE]!;
      expect(force(true) / force(false)).toBeCloseTo(0.9349 / (4 / 3), 3);
    }
  });

  it('meets the measured steady roll rate of the Basic Finner within 20 %, where the old rule is far off', () => {
    // Forcing per radian of cant over damping per radian of pd/2V: AEDC-TR-76-58 (Mach 0.22, 2.5), DREV-TM-9703 (the rest).
    const measured: [number, number][] = [[0.22, 8.80 / 17.84], [1.058, 8.24 / 18.24], [1.254, 9.75 / 23.564],
      [1.799, 11.47 / 22.935], [2.5, 8.32 / 17.40], [3.312, 6.70 / 13.89]];
    for (const model of MODELS) for (const [mach, want] of measured) {
      const ratio = helix(open(model, true), mach) / want;
      expect(ratio, `${model} Mach ${mach}`).toBeGreaterThan(0.8);
      expect(ratio, `${model} Mach ${mach}`).toBeLessThan(1.1);
    }
    expect(helix(open('kbf', false), 0.22) / measured[0]![1]).toBeLessThan(0.55);
    expect(helix(open('supersonic', false), 2.5) / measured[4]![1]).toBeGreaterThan(2);
  });

  it('has no jump where the fin tips reach 15 degrees, and is odd in the roll rate', () => {
    for (const model of MODELS) for (const mach of [0.5, 1.2, 2, 3]) {
      const r = open(model, true), edge = 15 * DEG * mach * VS / 0.0675;
      const damp = (p: number) => r.forceSamples([mach], 0, 0, 0, p)[0]![DAMP]!;
      expect(damp(edge * 1.02) / damp(edge * 0.98)).toBeLessThan(1.05);
      expect(damp(-50)).toBeCloseTo(-damp(50), 12);
    }
  });

  it('does not touch the roll of fins without cant', () => {
    expect(open('kbf', true, finner(0)).forceSamples([0.5], 0, 0, 0, 0)[0]!.slice(ROLL, DAMP + 1)).toEqual([0, 0, 0]);
  });
});
