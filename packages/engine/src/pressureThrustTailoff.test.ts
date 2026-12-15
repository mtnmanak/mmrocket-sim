import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  OrkRocket, probePressureThrustTailoff, type FlightResult, type MotorSpec, type PressureThrustTailoff, type RocketTree,
} from './orkEngine.js';

/**
 * Round 2 row 25 (lane C25): the NASA SP-8039 tail-off fade of BOTH nozzle terms, behind the
 * research switch `pressureThrustTailoff` (default 'off', the shipped term). See
 * engine-java/patches/LEDGER.md (C25) and AbstractSimulationStepper.NozzleTailoff.
 *
 * E1-E3 are EQUATION REPRODUCTIONS (a transcription check, not physics): the kernel's own
 * arithmetic, reached through the bridge probe, against an independent JavaScript reference
 * written in the forms of the round's reader script (docs/research/research-round-2026-12-13/
 * addendum-new-sources/sp8039/calc-k480.mjs: bisection for Mach, the reader's eqs. 22, 32, 66,
 * 66a, 66b and 67). The references are COMPUTED HERE, never hard-coded (the reader's 0.772 and
 * the refuter's 0.775 disagreed; DECISIONS-step0 C25). Tolerance ±0.0005, the printed rounding.
 */

const P_REF = 101325;

/** The reader's forms (calc-k480.mjs), generalised to gamma; nothing taken from the kernel. */
function reference(g: number) {
  const eps = (M: number) => (1 / M) * Math.pow((2 / (g + 1)) * (1 + (g - 1) / 2 * M * M), (g + 1) / (2 * (g - 1)));
  const machFromEps = (e: number) => {
    let lo = 1.0001, hi = 20;
    for (let i = 0; i < 200; i++) { const m = 0.5 * (lo + hi); if (eps(m) < e) lo = m; else hi = m; }
    return 0.5 * (lo + hi);
  };
  const pRatio = (M: number) => Math.pow(1 + (g - 1) / 2 * M * M, -g / (g - 1));
  const cfVac = (e: number) => {
    const M = machFromEps(e), q = pRatio(M);
    const mom = Math.sqrt((2 * g * g / (g - 1)) * Math.pow(2 / (g + 1), (g + 1) / (g - 1)) * (1 - Math.pow(q, (g - 1) / g)));
    return { cf: mom + q * e, q };
  };
  const epsFromP = (q: number) => eps(Math.sqrt((Math.pow(q, -(g - 1) / g) - 1) * 2 / (g - 1)));
  const cfTotal = (ee: number, x: number) => {
    const full = cfVac(ee); const piOverPa = (2 / 3) * Math.pow(1 / x, 0.2); const peOverPa = full.q * x;
    if (peOverPa >= piOverPa) return { cf: full.cf - ee / x, separated: false };
    const qi = piOverPa / x; const ei = Math.max(1, epsFromP(qi)); const up = cfVac(ei).cf;
    const d = ei <= ee / 1.604 + 0.377 ? (ei - 1) / 2.4 : (ee - ei) / 1.45; const e95 = ei + d;
    return { cf: up + 0.55 * ((piOverPa + 0.95) / x) * d + 0.975 * (1 / x) * (ee - e95) - ee / x, separated: true };
  };
  const onset = (ee: number) => { const q = cfVac(ee).q; return q * Math.pow(2 / (3 * q), 1 / 1.2); };
  /** f at a known chamber pressure, the reader's `fractionOfFullTerm`. */
  const fraction = (ee: number, pc: number, ph: number) =>
    (pc * (cfTotal(ee, pc / ph).cf - cfTotal(ee, pc / P_REF).cf)) / (ee * (P_REF - ph));
  return { cfVac, cfTotal, onset, fraction };
}

interface NozzleRow { catalogDesignation?: string; designation: string; exitDiameterM?: number; throatDiameterM?: number }
const nozzleRows = (JSON.parse(readFileSync(new URL('../../app/src/data/nozzles.json', import.meta.url), 'utf8')) as
  { motors: NozzleRow[] }).motors.filter(m => (m.exitDiameterM ?? 0) > 0 && (m.throatDiameterM ?? 0) > 0);
const k480 = nozzleRows.find(m => m.catalogDesignation === 'K480W')!;

describe('C25 equation reproductions (kernel probe against the reader forms)', () => {
  it('E1: K480W separation onset P_e/P_a at gamma 1.18 / 1.20 / 1.25', () => {
    expect(k480).toBeTruthy();
    const arms: Array<[Exclude<PressureThrustTailoff, 'off'>, number]> = [['sp8039-g118', 1.18], ['sp8039', 1.2], ['sp8039-g125', 1.25]];
    for (const [arm, g] of arms) {
      const probe = probePressureThrustTailoff(arm, k480.throatDiameterM!, k480.exitDiameterM!, 400, 79495);
      const ee = (k480.exitDiameterM! / k480.throatDiameterM!) ** 2;
      expect(Math.abs(probe.onsetExitToAmbient! - reference(g).onset(ee))).toBeLessThan(0.0005);
    }
  });

  it('E2: onset over every shipped exit+throat row at gamma 1.2 (p10 / median / p90)', () => {
    const ref = reference(1.2);
    const kernel: number[] = [], refs: number[] = [];
    for (const row of nozzleRows) {
      const ee = (row.exitDiameterM! / row.throatDiameterM!) ** 2;
      if (ee <= 1 + 1e-9) continue;
      const probe = probePressureThrustTailoff('sp8039', row.throatDiameterM!, row.exitDiameterM!, 100, 79495);
      kernel.push(probe.onsetExitToAmbient!);
      refs.push(ref.onset(ee));
      expect(Math.abs(probe.onsetExitToAmbient! - ref.onset(ee))).toBeLessThan(0.0005);
    }
    // The reader's percentile rule (calc-sep.mjs): sorted[floor(p n)].
    const pct = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))]!;
    for (const p of [0.1, 0.5, 0.9]) expect(Math.abs(pct(kernel, p) - pct(refs, p))).toBeLessThan(0.0005);
  });

  it('E3: K480W fade at P_h 79.5 kPa, gamma 1.2, P_e/P_ref 0.40 ... 0.10 (through the stand inversion)', () => {
    const g = 1.2, eta = 0.96, ph = 79495;
    const ref = reference(g);
    const ee = (k480.exitDiameterM! / k480.throatDiameterM!) ** 2;
    const at = Math.PI * (k480.throatDiameterM! / 2) ** 2;
    const q = ref.cfVac(ee).q;
    for (const pe of [0.4, 0.35, 0.3, 0.25, 0.2, 0.15, 0.1]) {
      const pc = pe * P_REF / q;
      const standThrust = eta * pc * at * ref.cfTotal(ee, pc / P_REF).cf;
      const probe = probePressureThrustTailoff('sp8039', k480.throatDiameterM!, k480.exitDiameterM!, standThrust, ph);
      expect(Math.abs(probe.chamberPressure! / pc - 1)).toBeLessThan(1e-9);
      expect(Math.abs(probe.fade - ref.fraction(ee, pc, ph)), `P_e/P_ref ${pe}`).toBeLessThan(0.0005);
      expect(probe.reason).toBe(2); // stand separated at every point of the E3 range
    }
  });

  it('main burn: full flow returns exactly 1 with no fraction arithmetic (the exact fall-through)', () => {
    const probe = probePressureThrustTailoff('sp8039', k480.throatDiameterM!, k480.exitDiameterM!, 480, 79495);
    expect(probe.reason).toBe(0);
    expect(probe.fade).toBe(1);
    expect(probe.clamped).toBe(false);
  });

  it('separation is read in the physical sense: a full-flow exit below the eq. 32 onset is separated', () => {
    const ref = reference(1.2);
    const ee = (k480.exitDiameterM! / k480.throatDiameterM!) ** 2;
    const at = Math.PI * (k480.throatDiameterM! / 2) ** 2;
    const q = ref.cfVac(ee).q;
    // P_e/P_a 0.45 at the stand: above the 0.400 onset, full flow everywhere -> exactly 1.
    const above = 0.45 * P_REF / q;
    expect(probePressureThrustTailoff('sp8039', k480.throatDiameterM!, k480.exitDiameterM!,
      0.96 * above * at * ref.cfTotal(ee, above / P_REF).cf, 79495).fade).toBe(1);
    // 0.30 at the stand, 0.38 in flight at 79.5 kPa: both below onset -> separated, f < 1.
    const below = 0.3 * P_REF / q;
    const f = probePressureThrustTailoff('sp8039', k480.throatDiameterM!, k480.exitDiameterM!,
      0.96 * below * at * ref.cfTotal(ee, below / P_REF).cf, 79495).fade;
    expect(f).toBeGreaterThan(0.3);
    expect(f).toBeLessThan(0.9);
  });

  it('closing rule: f falls linearly to 0 below the stand choke thrust, continuous at it', () => {
    const g = 1.2, eta = 0.96;
    const ref = reference(g);
    const ee = (k480.exitDiameterM! / k480.throatDiameterM!) ** 2;
    const at = Math.PI * (k480.throatDiameterM! / 2) ** 2;
    const choke = Math.pow((g + 1) / 2, g / (g - 1));
    const fStar = eta * choke * P_REF * at * ref.cfTotal(ee, choke).cf; // the stand choke thrust, computed here
    for (const ph of [89875, 54020, 23463]) {
      const at1 = (F: number) => probePressureThrustTailoff('sp8039', k480.throatDiameterM!, k480.exitDiameterM!, F, ph);
      const atStar = at1(fStar * (1 - 1e-9)), justAbove = at1(fStar * (1 + 1e-9));
      expect(atStar.reason).toBe(3);
      expect(justAbove.reason).toBe(2);
      expect(Math.abs(atStar.fade - justAbove.fade)).toBeLessThan(1e-6);
      for (const s of [0.5, 0.1, 0.01, 1e-6]) {
        expect(at1(fStar * s).fade / atStar.fade).toBeCloseTo(s, 6);
      }
    }
  });

  it('eps <= 1 (no diverging section, AeroTech G69N) is not faded; cut is the hard bracket', () => {
    const g69 = nozzleRows.find(m => m.catalogDesignation === 'G69N');
    expect(g69).toBeTruthy();
    const probe = probePressureThrustTailoff('sp8039', g69!.throatDiameterM!, g69!.exitDiameterM!, 1, 54020);
    expect(probe.reason).toBe(4);
    expect(probe.fade).toBe(1);
    const cutSep = probePressureThrustTailoff('cut', k480.throatDiameterM!, k480.exitDiameterM!, 100, 79495);
    expect(cutSep.fade).toBe(0);
    expect(probePressureThrustTailoff('cut', k480.throatDiameterM!, k480.exitDiameterM!, 480, 79495).fade).toBe(1);
    expect(() => probePressureThrustTailoff('off' as never, 0.01, 0.02, 10, 80000)).toThrow();
  });
});

/** K480W's published nozzle (nozzles.json, read above): a flight test motor with tails at both ends. */
const TAIL_MOTOR: MotorSpec = {
  designation: 'TAILOFF',
  diameter: 0.054,
  length: 0.4,
  times: [0, 0.1, 0.2, 0.3, 2.0, 2.4, 2.6, 2.7],
  thrusts: [0, 4, 20, 450, 450, 60, 4, 0],
  masses: [1.6, 1.598, 1.594, 1.58, 1.0, 0.92, 0.901, 0.9],
  cgX: 0.2,
  ejectionDelay: 30,
};

const rocketTree = (throat: boolean): RocketTree => ({
  name: 'C25',
  components: [{
    type: 'stage', name: 'S', nozzleExitDiameter: k480.exitDiameterM!,
    children: [
      { type: 'nosecone', length: 0.4, aftRadius: 0.0405, thickness: 0.002 },
      {
        type: 'bodytube', length: 1.4, outerRadius: 0.0405, thickness: 0.0015, density: 1200,
        children: [
          { type: 'trapezoidfinset', finCount: 3, rootChord: 0.2, tipChord: 0.08, sweep: 0.1, height: 0.1, thickness: 0.004 },
          {
            type: 'innertube', id: 'mount', length: 0.4, outerRadius: 0.0285, thickness: 0.001,
            motorMount: true, position: { method: 'bottom', offset: 0 },
            ...(throat ? { nozzleThroatDiameter: k480.throatDiameterM!, nozzleCopyExitDiameter: k480.exitDiameterM! } : {}),
          },
        ],
      },
    ],
  }],
});

const curveAt = (t: number) => {
  const { times, thrusts } = TAIL_MOTOR;
  if (t <= 0 || t >= times.at(-1)!) return 0;
  for (let i = 1; i < times.length; i++) {
    if (t <= times[i]!) {
      const u = (t - times[i - 1]!) / (times[i]! - times[i - 1]!);
      return thrusts[i - 1]! * (1 - u) + thrusts[i]! * u;
    }
  }
  return 0;
};

function flyTail(throat: boolean, options: Record<string, unknown>): FlightResult {
  const rocket = OrkRocket.buildTree(rocketTree(throat));
  rocket.setMotorById('mount', TAIL_MOTOR);
  rocket.setRogersModifiedBarrowman(true);
  return rocket.simulate({ launchRodLength: 1.5, series: 'full', launchAltitude: 1500, maxTime: 4, ...options });
}

describe('C25 flights: switch identity and continuity at ignition and burnout', () => {
  it('off is the shipped term exactly, with or without a throat on the mount', () => {
    const plain = flyTail(false, {});
    expect(flyTail(true, {})).toStrictEqual(plain);
    expect(flyTail(true, { pressureThrustTailoff: 'off' })).toStrictEqual(plain);
    expect(plain.summary.pressureThrustTailoff).toBeUndefined();
    // No throat: the candidate cannot act (typed and imported exits).
    const noThroat = flyTail(false, { pressureThrustTailoff: 'sp8039' });
    expect({ ...noThroat, summary: { ...noThroat.summary, pressureThrustTailoff: undefined } })
      .toStrictEqual({ ...plain, summary: { ...plain.summary, pressureThrustTailoff: undefined } });
    expect(noThroat.summary.pressureThrustTailoff!.missingThroatStages).toBeGreaterThan(0);
    expect(noThroat.summary.pressureThrustTailoff!.faded).toBe(0);
  }, 60000);

  it('fades both terms to zero with the curve at ignition and burnout, and leaves the main burn bit-identical', () => {
    const off = flyTail(true, {});
    const on = flyTail(true, { pressureThrustTailoff: 'sp8039' });
    const g = 1.2, eta = 0.96;
    const ref = reference(g);
    const ee = (k480.exitDiameterM! / k480.throatDiameterM!) ** 2;
    const at = Math.PI * (k480.throatDiameterM! / 2) ** 2;
    const ae = Math.PI * (k480.exitDiameterM! / 2) ** 2;
    const choke = Math.pow((g + 1) / 2, g / (g - 1));
    const fStar = eta * choke * P_REF * at * ref.cfTotal(ee, choke).cf;

    // Before ignition nothing differs. After it the trajectories part, because the extension fades the ignition
    // transient as well (the curve passes 4 and 20 N on its way up); the main-burn identity is per evaluation:
    // wherever the nozzle flows full the stage factor is exactly 1 (the probe test checks the exact return),
    // so the term is the shipped A_e (P_ref - P) on every full-flow sample below.
    const ignition = on.series.time.findIndex(t => t > 0);
    for (const key of ['thrust', 'drag', 'altitude'] as const) {
      expect(on.series[key].slice(0, ignition)).toStrictEqual(off.series[key].slice(0, ignition));
    }

    // Term share g = (thrust - curve) / (A_e (P_ref - P)) at every powered sample.
    const share = (r: FlightResult) => r.series.time.map((t, i) => {
      const curve = curveAt(t);
      const shipped = ae * (P_REF - (r.series['P']![i] as number));
      return { t, curve, g: curve > 0 ? (r.series.thrust[i]! - curve) / shipped : NaN };
    }).filter(x => x.curve > 0);
    const lowOff = share(off).filter(x => x.curve < fStar / 2);
    const lowOn = share(on).filter(x => x.curve < fStar / 2);
    expect(lowOff.some(x => x.t < 0.3)).toBe(true); // a sample on the ignition ramp
    expect(lowOff.some(x => x.t > 2.4)).toBe(true); // a sample on the burnout tail
    for (const x of lowOff) expect(x.g).toBeCloseTo(1, 6); // off: the full step at both ends
    for (const x of lowOn) expect(x.g).toBeLessThanOrEqual(x.curve / fStar + 1e-6); // on: the closing ramp
    for (const x of share(on)) expect(x.g).toBeLessThanOrEqual(1 + 1e-9);
    const fullFlow = share(on).filter(x => x.curve >= 300); // K480W nozzle: full flow at the stand above ~245 N
    expect(fullFlow.length).toBeGreaterThan(10);
    for (const x of fullFlow) expect(x.g).toBeCloseTo(1, 9);

    // Drag at burnout: the base-relief step, against the pre-burnout trend (the rocket is slowing, so a raw sample
    // difference is negative even off). It is faded with the same g, which at the last powered sample is at most
    // curve/F* (the closing ramp): off shows the whole relief, sp8039 at most that fraction of it.
    const jump = (r: FlightResult) => {
      const { time, drag } = r.series;
      const i = time.findIndex(t => t >= 2.7);
      const trend = drag[i - 1]! + (drag[i - 1]! - drag[i - 2]!) * (time[i]! - time[i - 1]!) / (time[i - 1]! - time[i - 2]!);
      return { step: drag[i]! - trend, lastCurve: curveAt(time[i - 1]!) };
    };
    const offJump = jump(off), onJump = jump(on);
    expect(offJump.step).toBeGreaterThan(1);
    expect(Math.abs(onJump.step)).toBeLessThan((onJump.lastCurve / fStar + 0.05) * offJump.step);
    expect(on.summary.nozzleImpulses!.pressureThrustNs).toBeLessThan(off.summary.nozzleImpulses!.pressureThrustNs);
    expect(on.summary.nozzleImpulses!.baseReliefNs).toBeLessThan(off.summary.nozzleImpulses!.baseReliefNs);
    expect(on.summary.pressureThrustTailoff!.closingRamp).toBeGreaterThan(0);
    expect(on.summary.pressureThrustTailoff!.missingThroatStages).toBe(0);
  }, 60000);

  it('never acts in Classic Extended Barrowman', () => {
    const fly = (tailoff: PressureThrustTailoff) => {
      const rocket = OrkRocket.buildTree(rocketTree(true));
      rocket.setMotorById('mount', TAIL_MOTOR);
      return rocket.simulate({ launchRodLength: 1.5, launchAltitude: 1500, maxTime: 4, pressureThrustTailoff: tailoff });
    };
    expect(fly('sp8039')).toStrictEqual(fly('off'));
  }, 60000);

  it('the rocket-level setter matches the per-flight option, and an unknown value is refused', () => {
    const rocket = OrkRocket.buildTree(rocketTree(true));
    rocket.setMotorById('mount', TAIL_MOTOR);
    rocket.setRogersModifiedBarrowman(true);
    const opts = { launchRodLength: 1.5, launchAltitude: 1500, maxTime: 4 };
    const perFlight = rocket.simulate({ ...opts, pressureThrustTailoff: 'cut' });
    rocket.setPressureThrustTailoff('cut');
    expect(rocket.simulate(opts)).toStrictEqual(perFlight);
    expect(() => rocket.setPressureThrustTailoff('nope' as PressureThrustTailoff)).toThrow();
  }, 60000);
});
