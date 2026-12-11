import { describe, expect, it } from 'vitest';
import { OrkRocket, type RocketTree } from './orkEngine.js';

// Fin THICKNESS wave drag on a sharp section (engine-java/patches/LEDGER.md, RASAero feature #1
// Phases 5 and 6, FinSetCalc). For an AIRFOIL cross-section under Rogers Kbf or the Supersonic
// model (and for a named section under the Supersonic model) the fin set's pressure CD is
//   (16/3) tc^2 / beta_eff(M) x sweepWaveFactor(M) x N S / A_ref
// where
//   - thicknessWave (Phase 6): zero to M0.90, a smoothstep to its M1.05 peak, then the 1/beta
//     branch, with beta floored at the transonic-similarity value [(gamma+1) M^2 tc]^(1/3) so it
//     cannot run away near M1. Phase 2-5's linear M0.9-1.2 ramp put the maximum at M1.200.
//   - sweepWaveFactor (Phase 5): simple-sweep relief cos^2(Gamma_LE) only while the leading edge
//     is subsonic-normal, M cos(Gamma) <= 0.90; a smoothstep to 1 by M cos(Gamma) = 1.05; then
//     min(1, max(cos^2, beta cos(Gamma) / beta_n)), which is 1. Phases 2-4 used cos^2 at every Mach.
// No test in this package asserted either shape (orkEngine.test.ts checks only that the Kbf
// AIRFOIL branch is taken and is continuous across M0.9), and difftest has no stored baseline.
//
// The fin set's pressure CD is isolated by subtracting the same rocket without fins.

const R = 0.02;
const CHORD = 0.05;
const SPAN = 0.05;
const THICK = 0.002;
const N = 4;
const TC = THICK / CHORD; // rectangular planform: the MAC is the chord
const GAMMA = 1.4;

type Model = 'kbf' | 'ssOnly' | 'supersonic';

const rocket = (fins: Record<string, unknown> | null): RocketTree => ({
  name: 'Fin wave',
  components: [
    { type: 'nosecone', shape: 'ogive', length: 0.12, aftRadius: R, thickness: 0.002 },
    {
      type: 'bodytube', length: 0.5, outerRadius: R, thickness: 0.001,
      children: fins ? [{
        type: 'trapezoidfinset', finCount: N, rootChord: CHORD, tipChord: CHORD, height: SPAN,
        thickness: THICK, crossSection: 'airfoil', position: { method: 'bottom', offset: 0 }, ...fins,
      }] : [],
    },
  ],
} as unknown as RocketTree);

// sweep: undefined = the shipped default (two-edge sweep relief on since v0.235), else explicit.
// sectionSweep: the Kbf named-section switch on its own; undefined follows `sweep`.
function pressure(t: RocketTree, model: Model, sweep?: boolean, sectionSweep?: boolean) {
  const r = OrkRocket.buildTree(t);
  r.setRogersModifiedBarrowman(model !== 'ssOnly');
  r.setSupersonicAero(model !== 'kbf');
  if (sweep !== undefined) r.setExperimentalSweepWave(sweep);
  const section = sectionSweep ?? sweep;
  if (section !== undefined) r.setExperimentalKbfSectionSweep(section);
  const s = r.dragSweep({ machMin: 0.5, machMax: 5, machStep: 0.05 });
  return { machs: s.machs, p: s.powerOff.pressure };
}

function finPressure(fins: Record<string, unknown>, model: Model, sweep?: boolean, sectionSweep?: boolean) {
  const a = pressure(rocket(fins), model, sweep, sectionSweep);
  const b = pressure(rocket(null), model, sweep, sectionSweep);
  return { machs: a.machs, cd: a.p.map((v, i) => v - b.p[i]!) };
}

const betaEff = (m: number) => Math.max(Math.sqrt(m * m - 1), Math.cbrt((GAMMA + 1) * m * m * TC));
function thicknessWave(m: number): number {
  if (m <= 0.9) return 0;
  const k = (16 / 3) * TC * TC;
  if (m >= 1.05) return k / betaEff(m);
  const t = (m - 0.9) / 0.15;
  return (k / betaEff(1.05)) * t * t * (3 - 2 * t);
}
function sweepWaveFactor(m: number, cosG: number): number {
  const c2 = cosG * cosG;
  const mn = m * cosG;
  if (mn <= 0.9) return c2;
  if (mn < 1.05) {
    const t = (mn - 0.9) / 0.15;
    return c2 + (1 - c2) * t * t * (3 - 2 * t);
  }
  return Math.min(1, Math.max(c2, Math.sqrt(m * m - 1) * cosG / Math.sqrt(mn * mn - 1)));
}
const AREA = N * CHORD * SPAN / (Math.PI * R * R);

describe('fin thickness wave drag: transonic shape (Phase 6) and LE-sonic sweep fade (Phase 5)', () => {
  it('an unswept sharp fin rises from zero at M0.90 to a peak at M1.05, then follows the floored 1/beta branch', () => {
    for (const model of ['kbf', 'ssOnly', 'supersonic'] as const) {
      const f = finPressure({ sweep: 0 }, model);
      let iMax = 0;
      f.machs.forEach((m, i) => {
        const want = thicknessWave(m) * AREA;
        expect(Math.abs(f.cd[i]! - want), `${model} M${m.toFixed(2)}`).toBeLessThan(1e-12 + 1e-9 * want);
        if (f.cd[i]! > f.cd[iMax]!) iMax = i;
      });
      // The maximum sits at the M1.05 peak, not at the M1.20 top of the old ramp.
      expect(Math.abs(f.machs[iMax]! - 1.05), `${model} peak Mach`).toBeLessThan(1e-9);
    }
  }, 30_000);

  it('a swept fin keeps cos^2 relief only while its leading edge is subsonic-normal (pre-v0.235 law, switch off)', () => {
    // tan(Gamma_LE) = 3 (NACA RM A53D02's fins): cos^2 = 0.1, LE sonic from M2.85 to 3.32.
    // The legacy single-cosine law, reached with the v0.235 two-edge sweep relief
    // switched off; the default is pinned against it in the next test.
    const sweepLen = 3 * SPAN;
    const cosG = 1 / Math.sqrt(10);
    for (const model of ['kbf', 'ssOnly', 'supersonic'] as const) {
      const swept = finPressure({ sweep: sweepLen }, model, false);
      swept.machs.forEach((m, i) => {
        const want = thicknessWave(m) * sweepWaveFactor(m, cosG) * AREA;
        expect(Math.abs(swept.cd[i]! - want), `${model} swept M${m.toFixed(2)}`).toBeLessThan(1e-12 + 1e-9 * want);
      });
      const at = (m: number) => swept.machs.findIndex((x) => Math.abs(x - m) < 1e-9);
      const straight = finPressure({ sweep: 0 }, model, false);
      // Fully relieved below the LE-sonic band, no relief at all above it.
      expect(swept.cd[at(2)]! / straight.cd[at(2)]! - 0.1).toBeCloseTo(0, 9);
      expect(swept.cd[at(4)]! / straight.cd[at(4)]! - 1).toBeCloseTo(0, 9);
    }
  }, 30_000);

  it('v0.235 default: two-edge sweep relief is on, leaves an unswept fin alone and changes the swept one', () => {
    // The exact law is pinned against the Python reference in the JVM golden
    // (GoldenMain, A53D02 factors at M1.5/1.95/2.5/3.0); this pins the default.
    const sweepLen = 3 * SPAN;
    for (const model of ['kbf', 'ssOnly', 'supersonic'] as const) {
      const def = finPressure({ sweep: sweepLen }, model);
      expect(def.cd, `${model} default is the switch on`).toEqual(finPressure({ sweep: sweepLen }, model, true).cd);
      expect(finPressure({ sweep: 0 }, model).cd, `${model} unswept unchanged`).toEqual(finPressure({ sweep: 0 }, model, false).cd);
      const off = finPressure({ sweep: sweepLen }, model, false);
      // Mutation: the switch left off by default makes these equal.
      expect(def.cd.some((v, i) => Math.abs(v - off.cd[i]!) > 1e-6), `${model} swept moves`).toBe(true);
    }
  }, 60_000);

  it('v0.235 default: the Kbf named-section sweep is on through the bridge, on its own switch', () => {
    // A named section under Kbf takes the sectionPressureCD path; experimentalKbfSectionSweep replaces
    // its cos^2(LE) sweep factor with the two-edge law, free-stream beta floored at M1.2 (LEDGER.md). Its default lives in TWO places, the calculator and
    // OrkEngine's RocketCtx (LEDGER.md); this goes through the bridge, so it pins RocketCtx's.
    // Mutation: RocketCtx.experimentalKbfSectionSweep = false makes def equal off.
    const fins = { sweep: 3 * SPAN, airfoilSection: 'biconvex' };
    const def = finPressure(fins, 'kbf');
    expect(def.cd, 'default is the switch on').toEqual(finPressure(fins, 'kbf', undefined, true).cd);
    const off = finPressure(fins, 'kbf', undefined, false);
    expect(def.cd.some((v, i) => Math.abs(v - off.cd[i]!) > 1e-6), 'the switch moves a swept named section').toBe(true);
    // Independent of the two-edge switch: with that one off, this one still moves the section.
    const twoEdgeOff = (s: boolean) => finPressure(fins, 'kbf', false, s).cd;
    const on2 = twoEdgeOff(true), off2 = twoEdgeOff(false);
    expect(on2.some((v, i) => Math.abs(v - off2[i]!) > 1e-6), 'independent of the two-edge switch').toBe(true);
    // An unswept named section is untouched by it (the switch changes only the sweep factor).
    expect(finPressure({ sweep: 0, airfoilSection: 'biconvex' }, 'kbf', undefined, true).cd)
      .toEqual(finPressure({ sweep: 0, airfoilSection: 'biconvex' }, 'kbf', undefined, false).cd);
  }, 60_000);

  it('Kbf named hexagonal, asymmetric faces on a tapered swept fin: the two-edge factor matches the reference', () => {
    // Independent reference: a port of the research script
    // docs/research/datcom-comparison-2026-12-11/sweep-fable/scripts/candidate.py (family, p_slender),
    // NOT of the Java. Under Kbf a named section keeps the old wave ramp, and with
    // experimentalKbfSectionSweep off its sweep factor is cos^2(Gamma_LE); with it on, the factor is
    //   wf*family(beta, tanLE, Lf) + (1-wf)*family(beta, tanTE, La),  beta = sqrt(max(M,1.2)^2 - 1),
    // hexagonal wf = a2/(a1+a2), Lf = a1, La = a2 (the LE and TE diamond lengths). So the fin's
    // pressure CD on/off is exactly that factor over cos^2(Gamma_LE). Equal face weights (0.5) at
    // M1.5 would move it by over 10 %: the asymmetric weights are what this pins.
    const root = 0.06, tip = 0.03, span = 0.05, sweep = 0.1, a1 = 0.012, a2 = 0.024;
    const tanLE = sweep / span, tanTE = (sweep + tip - root) / span;
    const phi = (l: number) => {
      const d = Math.abs(1 - l);
      return (1 + l) ** 2 * Math.log(1 + l) + (d > 1e-12 ? d * d * Math.log(d) : 0) - 2 * l * l * Math.log(l);
    };
    const pSlender = (l: number) => (l <= 1e-9 ? 0 : phi(l) / (Math.PI * l));
    const family = (beta: number, tan: number, len: number) => {
      const chi = beta / tan;
      if (chi >= 1) return 1;
      const pp = pSlender(len / (span * tan));
      return Math.min(1, chi * (pp + (1 - pp) * chi ** 4));
    };
    const reference = (m: number, wf: number) => {
      const beta = Math.sqrt(Math.max(m, 1.2) ** 2 - 1);
      return (wf * family(beta, tanLE, a1) + (1 - wf) * family(beta, tanTE, a2)) * (1 + tanLE * tanLE);
    };
    const fins = { rootChord: root, tipChord: tip, height: span, sweep, airfoilSection: 'hexagonal',
      airfoilLeDiamond: a1, airfoilTeDiamond: a2 };
    const on = finPressure(fins, 'kbf', undefined, true);
    const off = finPressure(fins, 'kbf', undefined, false);
    const wf = a2 / (a1 + a2);
    for (const m of [1.5, 1.75, 2, 2.5, 3]) {
      const i = on.machs.findIndex((x) => Math.abs(x - m) < 1e-9);
      const ratio = on.cd[i]! / off.cd[i]!;
      const want = reference(m, wf);
      expect(Math.abs(ratio / want - 1), `M${m} kernel ${ratio} vs reference ${want}`).toBeLessThan(1e-9);
    }
    // The fixture discriminates: equal weights differ from the reference by > 1 % at M1.5.
    expect(Math.abs(reference(1.5, 0.5) / reference(1.5, wf) - 1)).toBeGreaterThan(0.01);
  }, 60_000);

  it('a NAMED sharp section takes the same shape and sweep fade under the Supersonic model', () => {
    // biconvex: factor 16/3, sharp edges, no base - the sectionPressureCD path, whose wave and
    // sweep terms are wrapped in `supersonicAero` (Kbf keeps the older ramp there).
    for (const sweep of [0, 3 * SPAN]) {
      const named = finPressure({ sweep, airfoilSection: 'biconvex' }, 'supersonic');
      const plain = finPressure({ sweep }, 'supersonic');
      named.cd.forEach((v, i) => {
        expect(Math.abs(v - plain.cd[i]!), `sweep ${sweep} M${named.machs[i]!.toFixed(2)}`)
          .toBeLessThan(1e-12 + 1e-9 * Math.abs(plain.cd[i]!));
      });
    }
  }, 30_000);
});
