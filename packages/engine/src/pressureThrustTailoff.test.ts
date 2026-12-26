import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  OrkRocket, probePressureThrustTailoff, type ComponentNode, type FlightResult, type MotorSpec, type PressureThrustTailoff,
  type RocketTree,
} from './orkEngine.js';

/**
 * Round 2 row 25 (lane C25): the NASA SP-8039 tail-off fade of BOTH nozzle terms, behind the
 * research switch `pressureThrustTailoff` (the default is 'sep-linear' since Tier 0 row 203; 'off' is the step shipped until v0.264). See
 * engine-java/patches/LEDGER.md (C25) and AbstractSimulationStepper.NozzleTailoff. Since the lane's
 * round 2 (Eric, Tier 0 row 202 (a)) the pressure-thrust term takes f (flight minus stand) and the base
 * relief its OWN flight-state factor r (1 while the flight nozzle flows full; eps_i/eps once it separates;
 * the same closing ramp below F*): the 'C25 round 2' blocks below.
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
    const plain = flyTail(false, { pressureThrustTailoff: 'off' });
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
    const off = flyTail(true, { pressureThrustTailoff: 'off' });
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
    // difference is negative even off). It is faded by the relief's own factor, which at the last powered sample is
    // r(F*) curve/F* <= curve/F* (the closing ramp): off shows the whole relief, sp8039 at most that fraction of it.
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

  it('row 203: sep-linear flies by default, per rocket and per flight', () => {
    const plain = flyTail(true, {});
    expect(plain).toStrictEqual(flyTail(true, { pressureThrustTailoff: 'sep-linear' }));
    expect(plain.summary.pressureThrustTailoff!.faded).toBeGreaterThan(0);
    const off = flyTail(true, { pressureThrustTailoff: 'off' });
    expect(plain.summary.nozzleImpulses!.pressureThrustNs).toBeLessThan(off.summary.nozzleImpulses!.pressureThrustNs);
    // The last powered sample carries (almost) no correction any more; the old term carried all of it.
    const last = (r: FlightResult) => {
      const i = r.series.time.map(t => curveAt(t) > 0).lastIndexOf(true);
      return r.series.thrust[i]! - curveAt(r.series.time[i]!);
    };
    expect(last(off)).toBeGreaterThan(5);
    expect(last(plain)).toBeLessThan(last(off) * 0.1);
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

/**
 * C25 round 2 reference for the relief's own flight-state factor, in the reader's forms (nothing from the kernel):
 * 1 at full flow (eq. 32 not met at P_c / P_h); else eps_i / eps, eps_i the isentropic area ratio where the wall
 * pressure equals P_i = (2/3) P_h (P_h / P_c)^0.2 (SP-8039 eq. 32, Fig. 15, section 3.1.3.2.3); the upper-bound arm
 * uses eps_0.95 = eps_i + d (eqs. 66a/66b), capped at eps.
 */
function filledRef(g: number, ee: number, pc: number, ph: number, upper = false): number {
  const eps = (M: number) => (1 / M) * Math.pow((2 / (g + 1)) * (1 + (g - 1) / 2 * M * M), (g + 1) / (2 * (g - 1)));
  let lo = 1.0001, hi = 20;
  for (let i = 0; i < 200; i++) { const m = 0.5 * (lo + hi); if (eps(m) < ee) lo = m; else hi = m; }
  const Me = 0.5 * (lo + hi);
  const q = Math.pow(1 + (g - 1) / 2 * Me * Me, -g / (g - 1));
  const x = pc / ph, pi = (2 / 3) * Math.pow(1 / x, 0.2);
  if (q * x >= pi) return 1;
  const qi = pi / x, qStar = Math.pow(1 + (g - 1) / 2, -g / (g - 1));
  let ei = qi >= qStar ? 1 : eps(Math.sqrt((Math.pow(qi, -(g - 1) / g) - 1) * 2 / (g - 1)));
  if (upper) ei = Math.min(ee, ei + (ei <= ee / 1.604 + 0.377 ? (ei - 1) / 2.4 : (ee - ei) / 1.45));
  return ei / ee;
}

const k480Probe = (tailoff: Exclude<PressureThrustTailoff, 'off'>, F: number, ph: number) =>
  probePressureThrustTailoff(tailoff, k480.throatDiameterM!, k480.exitDiameterM!, F, ph);
const K480_EE = (k480.exitDiameterM! / k480.throatDiameterM!) ** 2;
const K480_AT = Math.PI * (k480.throatDiameterM! / 2) ** 2;
/** Stand thrust of the K480W nozzle at chamber pressure pc (the reader's forms, gamma 1.2, eta 0.96). */
const k480Stand = (pc: number) => 0.96 * pc * K480_AT * reference(1.2).cfTotal(K480_EE, pc / P_REF).cf;

describe('C25 round 2: the base relief has its own flight-state factor (probe)', () => {
  const q = reference(1.2).cfVac(K480_EE).q;

  it('stand separated but flight full: the thrust half fades, the relief stays whole (exactly 1)', () => {
    // P_e/P_ref 0.30 on the stand (below the 0.400 onset), P_e/P_h 0.61 at 50 kPa (above it): full in flight.
    const pc = 0.3 * P_REF / q;
    const probe = k480Probe('sp8039', k480Stand(pc), 50000);
    expect(probe.reason).toBe(2);
    expect(probe.fade).toBeLessThan(0.95);
    expect(probe.relief).toBe(1);
  });

  it('flight separated: the relief is the jet-filled share eps_i/eps of the exit', () => {
    for (const [pe, ph] of [[0.2, 79495], [0.12, 54020], [0.3, 89875]] as const) {
      const pc = pe * P_REF / q;
      const probe = k480Probe('sp8039', k480Stand(pc), ph);
      const r = filledRef(1.2, K480_EE, pc, ph);
      expect(r).toBeLessThan(1);
      expect(Math.abs(probe.relief - r), `P_e/P_ref ${pe}, P_h ${ph}`).toBeLessThan(1e-9);
      // r is not the pressure-thrust fraction (the round-1 relief): it reads the flight only.
      expect(Math.abs(probe.relief - probe.fade)).toBeGreaterThan(0.02);
      const upper = k480Probe('sp8039-r95', k480Stand(pc), ph);
      expect(Math.abs(upper.relief - filledRef(1.2, K480_EE, pc, ph, true))).toBeLessThan(1e-9);
      expect(upper.relief).toBeGreaterThan(probe.relief);
      expect(upper.fade).toBe(probe.fade); // the R95 arm changes the relief only
    }
  });

  it('continuous at the flight separation onset (eps_i reaches eps)', () => {
    const ph = 79495;
    const onsetPc = Math.pow(2 / (3 * q), 1 / 1.2) * ph; // q x = (2/3) x^-0.2 at x = P_c/P_h
    const below = k480Probe('sp8039', k480Stand(onsetPc * (1 - 1e-7)), ph);
    const above = k480Probe('sp8039', k480Stand(onsetPc * (1 + 1e-7)), ph);
    expect(above.relief).toBe(1);
    expect(below.relief).toBeLessThan(1);
    expect(1 - below.relief).toBeLessThan(1e-4);
  });

  it('below the stand choke thrust F*: the same linear ramp to zero as the thrust half, continuous at F*', () => {
    const choke = Math.pow(2.2 / 2, 1.2 / 0.2);
    const fStar = k480Stand(choke * P_REF);
    for (const ph of [89875, 54020, 23463]) {
      const atStar = k480Probe('sp8039', fStar * (1 - 1e-9), ph), justAbove = k480Probe('sp8039', fStar * (1 + 1e-9), ph);
      expect(atStar.reason).toBe(3);
      expect(Math.abs(atStar.relief - justAbove.relief)).toBeLessThan(1e-6);
      expect(Math.abs(atStar.relief - filledRef(1.2, K480_EE, choke * P_REF, ph))).toBeLessThan(1e-6);
      for (const s of [0.5, 0.1, 0.01, 1e-6]) {
        expect(k480Probe('sp8039', fStar * s, ph).relief / atStar.relief).toBeCloseTo(s, 6);
      }
    }
    expect(k480Probe('sp8039', 1e-12, 54020).relief).toBeLessThan(1e-12);
  });

  it('a pad above 101,325 Pa: the choke point is taken at the higher ambient, and a stand-full flight can separate', () => {
    const ph = 104000, choke = Math.pow(2.2 / 2, 1.2 / 0.2);
    const fStarRef = k480Stand(choke * P_REF), fStarAmb = k480Stand(choke * ph);
    expect(fStarAmb).toBeGreaterThan(fStarRef * 1.01);
    // Between the two choke thrusts: the closing ramp (the choke at max(P_ref, P_h)), not an inversion.
    const mid = k480Probe('sp8039', 0.5 * (fStarRef + fStarAmb), ph);
    expect(mid.reason).toBe(3);
    expect(mid.chamberPressure).toBeNull();
    // Stand full (P_e/P_ref 0.405, just above the 0.400 onset) but separated at 104 kPa: the flight-only branch.
    const pc = 0.405 * P_REF / q;
    const probe = k480Probe('sp8039', k480Stand(pc), ph);
    expect(probe.reason).toBe(1);
    expect(Math.abs(probe.relief - filledRef(1.2, K480_EE, pc, ph))).toBeLessThan(1e-9);
    expect(probe.relief).toBeLessThan(1);
    expect(Math.abs(probe.fade - reference(1.2).fraction(K480_EE, pc, ph))).toBeLessThan(0.0005);
  });

  it('cut: the relief is the hard bracket, equal to f', () => {
    for (const F of [100, 230, 480, 8]) {
      const probe = k480Probe('cut', F, 79495);
      expect(probe.relief).toBe(probe.fade);
    }
  });
});

describe('C25 round 2: both relief paths read the relief factor (drag-sweep hook)', () => {
  const sweep = (tree: RocketTree, fade?: number) => {
    const r = OrkRocket.buildTree(tree);
    r.setRogersModifiedBarrowman(true);
    const s = r.dragSweep({ machMin: 0.3, machMax: 0.9, machStep: 0.3, ...(fade === undefined ? {} : { nozzleReliefFade: fade }) });
    return s.powerOff.base.map((off, i) => ({ off, on: s.powerOn.base[i]! }));
  };

  it('aft base: the credited exit scales with the factor; 1 is the shipped relief exactly', () => {
    const tree = rocketTree(true);
    const full = sweep(tree);
    expect(sweep(tree, 1)).toStrictEqual(full);
    for (const fade of [0.6, 0.25, 0]) {
      const faded = sweep(tree, fade);
      faded.forEach((x, i) => {
        expect(x.off).toBe(full[i]!.off);
        expect(x.off - x.on).toBeCloseTo(fade * (full[i]!.off - full[i]!.on), 12);
      });
    }
    expect(full.every(x => x.off - x.on > 1e-3)).toBe(true);
  });

  it('pods-only budget: the credited exit scales with the factor', () => {
    const PR = 0.03;
    const podsOnly: RocketTree = { name: 'Pods only', components: [{
      type: 'stage', nozzleExitDiameter: 0.02, children: [
        { type: 'nosecone', length: 0.15, aftRadius: PR, thickness: 0.001 },
        { type: 'bodytube', length: 0.6, outerRadius: PR, thickness: 0.001, children: [
          { type: 'trapezoidfinset', finCount: 3, rootChord: 0.12, tipChord: 0.06, sweep: 0.05, height: 0.06, thickness: 0.003 },
          { type: 'podset', id: 'pods', instanceCount: 2, radiusMethod: 'relative', radiusOffset: 0,
            position: { method: 'bottom', offset: 0 }, children: [
              { type: 'nosecone', length: 0.06, aftRadius: 0.012, thickness: 0.001 },
              { type: 'bodytube', length: 0.2, outerRadius: 0.012, thickness: 0.001, children: [
                { type: 'innertube', id: 'pod-mount', motorMount: true, length: 0.1, outerRadius: 0.008, thickness: 0.001 },
              ] },
            ] },
        ] },
        { type: 'transition', length: 0.1, foreRadius: PR, aftRadius: 0, thickness: 0.001, shape: 'conical' },
      ],
    }] };
    const full = sweep(podsOnly);
    expect(full.every(x => x.off - x.on > 1e-4)).toBe(true);
    for (const fade of [0.5, 0.1]) {
      sweep(podsOnly, fade).forEach((x, i) => expect(x.off - x.on).toBeCloseTo(fade * (full[i]!.off - full[i]!.on), 12));
    }
  });
});

/** A curve that dwells in each regime of the K480W nozzle near 1.5-2 km: full, stand-only separated, flight separated. */
const RELIEF_MOTOR: MotorSpec = {
  designation: 'RELIEF',
  diameter: 0.054,
  length: 0.4,
  times: [0, 0.05, 0.15, 1.2, 1.35, 1.9, 2.3, 2.6, 2.7],
  thrusts: [0, 30, 450, 450, 235, 195, 60, 6, 0],
  masses: [1.6, 1.599, 1.59, 1.2, 1.17, 1.07, 1.0, 0.9, 0.9],
  cgX: 0.2,
  ejectionDelay: 30,
};

const curveOf = (m: MotorSpec) => (t: number) => {
  const { times, thrusts } = m;
  if (t <= 0 || t >= times.at(-1)!) return 0;
  for (let i = 1; i < times.length; i++) {
    if (t <= times[i]!) {
      const u = (t - times[i - 1]!) / (times[i]! - times[i - 1]!);
      return thrusts[i - 1]! * (1 - u) + thrusts[i]! * u;
    }
  }
  return 0;
};

/**
 * Per powered sample of a flight: the realized pressure-thrust factor g (thrust minus the summed curve, over the
 * shipped A_e (P_ref - P)) and the realized relief factor R from the base-drag coefficient against a drag sweep at the
 * sample's Mach ((Cdb_off - Cdb) / (Cdb_off - Cdb_on), both at that Mach). Only samples with a usable shipped term.
 */
function realized(rocket: OrkRocket, r: FlightResult, curveTotal: (t: number) => number, stageExit: number) {
  const ae = Math.PI * (stageExit / 2) ** 2;
  const out: Array<{ t: number; i: number; g: number; R: number; P: number }> = [];
  r.series.time.forEach((t, i) => {
    const curve = curveTotal(t);
    if (!(curve > 0)) return;
    const P = r.series['P']![i] as number;
    const mach = r.series.mach[i]!;
    const s = rocket.dragSweep({ machMin: mach, machMax: mach, machStep: 1 });
    const off = s.powerOff.base[0]!, on = s.powerOn.base[0]!;
    out.push({ t, i, P, g: (r.series.thrust[i]! - curve) / (ae * (P_REF - P)),
      R: (off - (r.series['Cdb']![i] as number)) / (off - on) });
  });
  return out;
}

describe('C25 round 2 flights: the relief factor and the cluster weighting reach the kernel', () => {
  it('single mount: g and R follow the probe sample by sample through every regime', () => {
    const rocket = OrkRocket.buildTree(rocketTree(true));
    rocket.setMotorById('mount', RELIEF_MOTOR);
    rocket.setRogersModifiedBarrowman(true);
    const on = rocket.simulate({ launchRodLength: 1.5, series: 'full', launchAltitude: 1500, maxTime: 3.2,
      pressureThrustTailoff: 'sp8039' });
    const curve = curveOf(RELIEF_MOTOR);
    const rows = realized(rocket, on, curve, k480.exitDiameterM!);
    let standOnly = 0, flightSep = 0, closing = 0;
    for (const x of rows) {
      const p = k480Probe('sp8039', curve(x.t), x.P);
      expect(Math.abs(x.g - p.fade), `g at t ${x.t}`).toBeLessThan(1e-6);
      expect(Math.abs(x.R - p.relief), `R at t ${x.t}`).toBeLessThan(1e-6);
      if (p.reason === 2 && p.fade < 0.99 && p.relief === 1) standOnly++;
      if (p.reason === 2 && p.relief < 0.99) flightSep++;
      if (p.reason === 3) closing++;
    }
    expect(standOnly).toBeGreaterThan(5);
    expect(flightSep).toBeGreaterThan(5);
    expect(closing).toBeGreaterThan(0);
    expect(on.summary.pressureThrustTailoff!.reliefFaded).toBeGreaterThan(0);
    expect(on.summary.pressureThrustTailoff!.reliefFaded).toBeLessThan(on.summary.pressureThrustTailoff!.faded);
  }, 120000);

  it('row 203: a motor without a throat keeps its own part in full, and the others fade beside it', () => {
    const tree = rocketTree(true);
    const holder = tree.components[0]!.children![1]!;
    const { nozzleThroatDiameter: _throat, ...plain } = holder.children!.find(n => n.id === 'mount')!;
    holder.children!.push({ ...plain, id: 'unknown' } as ComponentNode);
    const rocket = OrkRocket.buildTree(tree);
    for (const id of ['mount', 'unknown']) rocket.setMotorById(id, TAIL_MOTOR);
    rocket.setRogersModifiedBarrowman(true);
    const flight = rocket.simulate({ launchRodLength: 1.5, series: 'full', launchAltitude: 1500, maxTime: 4 });
    const ae = Math.PI * (tree.components[0]!['nozzleExitDiameter'] as number / 2) ** 2;
    let faded = 0;
    flight.series.time.forEach((t, i) => {
      const curve = curveAt(t), ambient = flight.series['P']![i] as number;
      if (!(curve > 0)) return;
      const { fade } = k480Probe('sep-linear', curve, ambient);
      expect((flight.series.thrust[i]! - 2 * curve) / (ae * (P_REF - ambient)), `t ${t}`).toBeCloseTo((fade + 1) / 2, 6);
      if (fade < 1) faded++;
    });
    expect(faded).toBeGreaterThan(5);
    expect(flight.summary.pressureThrustTailoff!.missingThroatStages).toBe(flight.summary.pressureThrustTailoff!.stageEvaluations);
  }, 60000);

  it.each([['known first', true], ['unknown first', false]])('row 203: a motor without a throat and without its part of the exit keeps the whole stage in full (%s)', (_, knownFirst) => {
    const fly = (tailoff: PressureThrustTailoff) => {
      const tree = rocketTree(true);
      const holder = tree.components[0]!.children![1]!;
      const known = holder.children!.find(n => n.id === 'mount')!;
      const { nozzleThroatDiameter: _t, nozzleCopyExitDiameter: _e, ...plain } = known;
      const unknown = { ...plain, id: 'unknown' } as ComponentNode;
      holder.children = [...holder.children!.filter(n => n.id !== 'mount'), ...(knownFirst ? [known, unknown] : [unknown, known])];
      const rocket = OrkRocket.buildTree(tree);
      for (const id of ['mount', 'unknown']) rocket.setMotorById(id, TAIL_MOTOR);
      rocket.setRogersModifiedBarrowman(true);
      return rocket.simulate({ launchRodLength: 1.5, launchAltitude: 1500, maxTime: 4, pressureThrustTailoff: tailoff });
    };
    const mixed = fly('sep-linear'), off = fly('off');
    expect(mixed.summary.maxAltitude).toBe(off.summary.maxAltitude);
    expect(mixed.summary.nozzleImpulses).toEqual(off.summary.nozzleImpulses);
    expect(mixed.summary.pressureThrustTailoff!.missingThroatStages).toBe(mixed.summary.pressureThrustTailoff!.stageEvaluations);
  }, 60000);

  it('a cluster (core + two pod copies, different nozzles): both factors are the copies x d_e^2 weighted means', () => {
    const pod = nozzleRows.find(m => m.exitDiameterM! >= 0.018 && m.exitDiameterM! <= 0.026
      && (m.exitDiameterM! / m.throatDiameterM!) ** 2 > 3 && (m.exitDiameterM! / m.throatDiameterM!) ** 2 < 8)!;
    expect(pod).toBeTruthy();
    const tree = rocketTree(true);
    const body = tree.components[0]!.children![1]!;
    // Larger fins and light pod motors keep the clustered rocket stable through the tail (no tumble abort).
    body.children![0] = { type: 'trapezoidfinset', finCount: 4, rootChord: 0.3, tipChord: 0.15, sweep: 0.12, height: 0.2, thickness: 0.004 };
    body.children!.push({ type: 'podset', id: 'pods', instanceCount: 2, radiusMethod: 'relative', radiusOffset: 0,
      position: { method: 'bottom', offset: 0 }, children: [
        { type: 'nosecone', length: 0.08, aftRadius: 0.02, thickness: 0.002 },
        { type: 'bodytube', length: 0.45, outerRadius: 0.02, thickness: 0.001, density: 1200, children: [
          { type: 'innertube', id: 'pod-mount', motorMount: true, length: 0.4, outerRadius: 0.0285, thickness: 0.001,
            position: { method: 'bottom', offset: 0 },
            nozzleThroatDiameter: pod.throatDiameterM!, nozzleCopyExitDiameter: pod.exitDiameterM! },
        ] },
      ] } as ComponentNode);
    const rocket = OrkRocket.buildTree(tree);
    rocket.setMotorById('mount', RELIEF_MOTOR);
    rocket.setMotorById('pod-mount', { ...RELIEF_MOTOR, designation: 'RELIEF-POD', masses: RELIEF_MOTOR.masses.map(m => m / 4) });
    rocket.setRogersModifiedBarrowman(true);
    const on = rocket.simulate({ launchRodLength: 1.5, series: 'full', launchAltitude: 1500, maxTime: 3.2,
      pressureThrustTailoff: 'sp8039' });
    const curve = curveOf(RELIEF_MOTOR);
    const rows = realized(rocket, on, t => 3 * curve(t), k480.exitDiameterM!);
    expect(on.events.some(e => e.type === 'SIM_ABORT')).toBe(false);
    const wc = 1 * k480.exitDiameterM! ** 2, wp = 2 * pod.exitDiameterM! ** 2;
    let differs = 0, reliefDiffers = 0;
    for (const x of rows) {
      const c = k480Probe('sp8039', curve(x.t), x.P);
      const p = probePressureThrustTailoff('sp8039', pod.throatDiameterM!, pod.exitDiameterM!, curve(x.t), x.P);
      const g = (wc * c.fade + wp * p.fade) / (wc + wp), R = (wc * c.relief + wp * p.relief) / (wc + wp);
      expect(Math.abs(x.g - g), `g at t ${x.t}`).toBeLessThan(1e-6);
      expect(Math.abs(x.R - R), `R at t ${x.t}`).toBeLessThan(1e-6);
      // Samples where copies alone, or exits alone, would weight differently by more than the tolerance.
      const gCopies = (c.fade + 2 * p.fade) / 3, gExits = (k480.exitDiameterM! ** 2 * c.fade + pod.exitDiameterM! ** 2 * p.fade)
        / (k480.exitDiameterM! ** 2 + pod.exitDiameterM! ** 2);
      if (Math.abs(gCopies - g) > 1e-4 && Math.abs(gExits - g) > 1e-4) differs++;
      if (Math.abs((c.relief + 2 * p.relief) / 3 - R) > 1e-4) reliefDiffers++;
    }
    expect(differs).toBeGreaterThan(5);
    expect(reliefDiffers).toBeGreaterThan(5);
  }, 120000);
});

/**
 * C25 round 3, candidate B (PREREG2 section 1, docs/research/c25-fade-2026-12-15/PREREG2.md): 'sep-linear' and its psi
 * sensitivity arms. Thrust half x min(1, F / F_sep,stand), relief x min(1, F / F_sep,flight); F_sep is the stand thrust
 * (the same stand model the SP-8039 inversion uses: gamma 1.20, eta_F 0.96, the reader's cfTotal against P_ref) at the
 * chamber pressure where the isentropic full-flow exit pressure q P_c equals psi P_ref (stand) or psi P_h (flight).
 * References computed here from those forms; nothing taken from the kernel.
 */
const SEP_ARMS: Array<[Exclude<PressureThrustTailoff, 'off'>, number]> = [['sep-linear', 0.4], ['sep-linear-p30', 0.3], ['sep-linear-p50', 0.5]];

/** The reference separation thrust for a nozzle (eps, A_t) at psi and ambient pa: stand thrust at P_c = psi pa / q. */
function sepThrustRef(ee: number, at: number, psi: number, pa: number): number {
  const ref = reference(1.2);
  const pc = psi * pa / ref.cfVac(ee).q;
  return 0.96 * pc * at * ref.cfTotal(ee, pc / P_REF).cf;
}
const linear = (F: number, Fsep: number) => (Fsep > 0 && Number.isFinite(Fsep) && F < Fsep ? Math.max(F, 0) / Fsep : 1);

describe('C25 round 3: candidate B, the one-parameter linear fade (probe)', () => {
  it('F_sep,stand and F_sep,flight are the stand thrust at q P_c = psi P_ref and psi P_h; f and r are min(1, F / F_sep)', () => {
    for (const [arm, psi] of SEP_ARMS) {
      const Fs = sepThrustRef(K480_EE, K480_AT, psi, P_REF);
      for (const ph of [89875, 54020, 23463]) {
        const Ff = sepThrustRef(K480_EE, K480_AT, psi, ph);
        expect(Ff).toBeLessThan(Fs);
        for (const F of [2 * Fs, 1.2 * Fs, 0.9 * Fs, 0.5 * Fs, 0.9 * Ff, 0.3 * Ff, 0.01 * Ff]) {
          const p = k480Probe(arm, F, ph);
          expect(Math.abs(p.sepThrustStand! / Fs - 1), `${arm} F_sep,stand`).toBeLessThan(1e-9);
          expect(Math.abs(p.sepThrustFlight! / Ff - 1), `${arm} F_sep,flight at ${ph}`).toBeLessThan(1e-9);
          expect(Math.abs(p.fade - linear(F, Fs)), `${arm} f at F ${F}, P_h ${ph}`).toBeLessThan(1e-9);
          expect(Math.abs(p.relief - linear(F, Ff)), `${arm} r at F ${F}, P_h ${ph}`).toBeLessThan(1e-9);
          expect(p.clamped).toBe(false);
          expect(p.chamberPressure).toBeNull();
          expect(p.reason).toBe(F < Fs ? 2 : 0);
        }
      }
    }
    // Near vacuum the separation chamber pressure psi P_h / q lies so far below the stand choke point that the stand model
    // (extrapolated there; the reader's forms are undefined) gives no positive thrust: the relief is whole for every F > 0.
    for (const [arm, psi] of SEP_ARMS) {
      const Fs = sepThrustRef(K480_EE, K480_AT, psi, P_REF);
      for (const F of [0.5 * Fs, 0.01 * Fs, 1e-6]) {
        const p = k480Probe(arm, F, 2000);
        expect(p.sepThrustFlight!).toBeLessThanOrEqual(0);
        expect(p.relief).toBe(1);
        expect(Math.abs(p.fade - F / Fs)).toBeLessThan(1e-9);
      }
    }
    // psi orders the separation thrust: a larger psi separates earlier in the tail.
    const fs = SEP_ARMS.map(([arm]) => k480Probe(arm, 100, 54020).sepThrustStand!);
    expect(fs[1]).toBeLessThan(fs[0]!);
    expect(fs[0]).toBeLessThan(fs[2]!);
  });

  it('full flow returns exactly 1 for both factors; exactly 0 at F = 0; continuous at F_sep', () => {
    for (const [arm, psi] of SEP_ARMS) {
      const Fs = sepThrustRef(K480_EE, K480_AT, psi, P_REF);
      for (const ph of [89875, 23463]) {
        const Ff = sepThrustRef(K480_EE, K480_AT, psi, ph);
        for (const F of [1.0001 * Fs, 1.5 * Fs, Math.max(450, 1.0001 * Fs)]) {
          const p = k480Probe(arm, F, ph);
          expect(p.fade).toBe(1);
          expect(p.relief).toBe(1);
          expect(p.reason).toBe(0);
        }
        const zero = k480Probe(arm, 0, ph);
        expect(zero.fade).toBe(0);
        expect(zero.relief).toBe(0);
        for (const Fsep of [Fs, Ff]) {
          const below = k480Probe(arm, Fsep * (1 - 1e-9), ph), above = k480Probe(arm, Fsep * (1 + 1e-9), ph);
          expect(Math.abs(below.fade - above.fade)).toBeLessThan(1e-8);
          expect(Math.abs(below.relief - above.relief)).toBeLessThan(1e-8);
        }
        expect(k480Probe(arm, 1e-9, ph).fade).toBeLessThan(1e-10);
      }
    }
  });

  it('relief >= thrust factor wherever P_h <= P_ref, over every shipped nozzle (sep-linear)', () => {
    let n = 0;
    for (const row of nozzleRows) {
      const ee = (row.exitDiameterM! / row.throatDiameterM!) ** 2;
      if (ee <= 1 + 1e-9) continue;
      const Fs = probePressureThrustTailoff('sep-linear', row.throatDiameterM!, row.exitDiameterM!, 1, P_REF).sepThrustStand;
      if (!(Fs! > 0)) continue;
      for (const ph of [P_REF, 90000, 60000, 30000, 10000, 1000]) {
        for (const s of [1e-3, 0.1, 0.5, 0.9, 0.999, 1.2]) {
          const p = probePressureThrustTailoff('sep-linear', row.throatDiameterM!, row.exitDiameterM!, s * Fs!, ph);
          expect(p.relief, `${row.designation} P_h ${ph} F/F_sep ${s}`).toBeGreaterThanOrEqual(p.fade);
          n++;
        }
      }
    }
    expect(n).toBeGreaterThan(1000);
  });

  it('a pad above 101,325 Pa: between F_sep,stand and F_sep,flight only the relief fades (reason 1)', () => {
    const ph = 104000;
    const Fs = sepThrustRef(K480_EE, K480_AT, 0.4, P_REF), Ff = sepThrustRef(K480_EE, K480_AT, 0.4, ph);
    expect(Ff).toBeGreaterThan(Fs);
    const F = 0.5 * (Fs + Ff);
    const p = k480Probe('sep-linear', F, ph);
    expect(p.reason).toBe(1);
    expect(p.fade).toBe(1);
    expect(Math.abs(p.relief - F / Ff)).toBeLessThan(1e-9);
  });

  it('eps <= 1 (G69N) is not faded, and the SP-8039 arms report no separation thrust', () => {
    const g69 = nozzleRows.find(m => m.catalogDesignation === 'G69N')!;
    const p = probePressureThrustTailoff('sep-linear', g69.throatDiameterM!, g69.exitDiameterM!, 1, 54020);
    expect(p.reason).toBe(4);
    expect(p.fade).toBe(1);
    expect(p.relief).toBe(1);
    expect(p.sepThrustStand).toBeNull();
    expect(k480Probe('sp8039', 100, 54020).sepThrustStand).toBeNull();
    expect(k480Probe('sp8039', 100, 54020).sepThrustFlight).toBeNull();
  });
});

describe('C25 round 3 flights: candidate B reaches the kernel', () => {
  it('single mount: g and R follow the probe sample by sample, the main burn is untouched, both reach zero with the curve', () => {
    const rocket = OrkRocket.buildTree(rocketTree(true));
    rocket.setMotorById('mount', RELIEF_MOTOR);
    rocket.setRogersModifiedBarrowman(true);
    const on = rocket.simulate({ launchRodLength: 1.5, series: 'full', launchAltitude: 1500, maxTime: 3.2,
      pressureThrustTailoff: 'sep-linear' });
    const curve = curveOf(RELIEF_MOTOR);
    const rows = realized(rocket, on, curve, k480.exitDiameterM!);
    const Fs = sepThrustRef(K480_EE, K480_AT, 0.4, P_REF);
    let thrustOnly = 0, both = 0, full = 0, low = 0;
    for (const x of rows) {
      const F = curve(x.t);
      const p = k480Probe('sep-linear', F, x.P);
      expect(Math.abs(x.g - p.fade), `g at t ${x.t}`).toBeLessThan(1e-6);
      expect(Math.abs(x.R - p.relief), `R at t ${x.t}`).toBeLessThan(1e-6);
      expect(Math.abs(p.fade - linear(F, Fs))).toBeLessThan(1e-9);
      if (p.fade < 0.99 && p.relief === 1) thrustOnly++;
      if (p.relief < 0.99) both++;
      if (p.fade === 1 && p.relief === 1) { full++; expect(x.g).toBeCloseTo(1, 9); }
      if (F < 0.05 * Fs) { low++; expect(x.g).toBeLessThanOrEqual(F / Fs + 1e-6); expect(x.R).toBeLessThanOrEqual(F / p.sepThrustFlight! + 1e-6); }
    }
    expect(thrustOnly).toBeGreaterThan(3);
    expect(both).toBeGreaterThan(5);
    expect(full).toBeGreaterThan(10);
    expect(low).toBeGreaterThan(0);
    const counts = on.summary.pressureThrustTailoff!;
    expect(counts.closingRamp).toBe(0);
    expect(counts.clampHits).toBe(0);
    expect(counts.faded).toBeGreaterThan(0);
    expect(counts.reliefFaded).toBeGreaterThan(0);
    expect(counts.reliefFaded).toBeLessThan(counts.faded);
  }, 120000);

  it('no throat on the mount, or Classic: sep-linear is the shipped term exactly', () => {
    const plain = flyTail(false, { pressureThrustTailoff: 'off' });
    const noThroat = flyTail(false, { pressureThrustTailoff: 'sep-linear' });
    expect({ ...noThroat, summary: { ...noThroat.summary, pressureThrustTailoff: undefined } })
      .toStrictEqual({ ...plain, summary: { ...plain.summary, pressureThrustTailoff: undefined } });
    expect(noThroat.summary.pressureThrustTailoff!.faded).toBe(0);
    const classic = (tailoff: PressureThrustTailoff) => {
      const rocket = OrkRocket.buildTree(rocketTree(true));
      rocket.setMotorById('mount', TAIL_MOTOR);
      return rocket.simulate({ launchRodLength: 1.5, launchAltitude: 1500, maxTime: 4, pressureThrustTailoff: tailoff });
    };
    expect(classic('sep-linear')).toStrictEqual(classic('off'));
  }, 60000);
});
