import { describe, expect, it } from 'vitest';
import { OrkRocket, type MotorSpec, type RocketTree } from './orkEngine.js';

/**
 * RASAero PRESSURE THRUST — F(h) = F_curve(t) + A_exit x (P_ref - P(h)), added once
 * per thrusting stage INSTANCE (once for a serial stage, N times for an N-strap-on
 * parallel stage — code review E2, 2026-09-22) in the kernel's
 * RK4SimulationStepper.calculateThrust (see engine-java/patches/LEDGER.md, feature #5, and
 * docs/research/thrust-with-altitude-2026-09-08.md).
 *
 * These are the BEHAVIOURAL guards. engine-java's goldens cannot be: difftest
 * compares a JVM run against a TeaVM run with no stored baseline, so a change that
 * moved both runtimes together — dropping a gate, crediting a cluster N times,
 * charging a booster's nozzle to the sustainer — passes it (LEDGER, 2026-08-25b).
 *
 * WHY THE FORMULA CAN BE ASSERTED TO THE BIT. The plateau of CONST_MOTOR is 32 N, a
 * POWER OF TWO, and that is not decoration. ThrustCurveMotor.interpolateAtIndex
 * reconstructs a value between two knots as `lower*(1-frac) + upper*frac`; with
 * lower == upper == F and F a power of two both products are exact, and
 * `fl(1-frac) + frac` rounds to exactly 1.0 for every frac in (0,1) (its error is
 * bounded by half an ulp of the subtraction, which is under half an ulp of 1), so
 * the curve returns EXACTLY 32.0 anywhere on the plateau. A non-dyadic plateau
 * would wobble by an ulp and this file would have to assert approximately.
 *
 * The assertions are therefore on the TOTAL, `curve + term`, never on the
 * difference `thrust - curve`: the kernel stores one rounded sum, and near the pad
 * the term is 1e-4 N against a 32 N curve, so differencing it back out costs up to
 * half an ulp of the SUM (7e-15 N) — thousands of ulps of the term. Comparing the
 * sums reproduces the kernel's own arithmetic exactly, `0 + curve` then `+= term`.
 */

/** The kernel's reference pressure (RK4SimulationStepper.PRESSURE_THRUST_REFERENCE_PRESSURE). */
const P_REF = 101325.0;

/**
 * Exit area exactly as the kernel spells it — `Math.PI * pow2(d / 2.0)`, evaluated
 * left to right. Written as the same expression rather than `Math.PI * (d/2)**2`
 * so the comparison cannot fail on an association difference instead of on physics.
 */
const exitArea = (d: number) => Math.PI * ((d / 2) * (d / 2));

/** The term the kernel must add, in the kernel's own multiplication order. */
const pressureTerm = (d: number, pressurePa: number) => exitArea(d) * (P_REF - pressurePa);

/**
 * A 32 N plateau between 0.001 s and 3.999 s. The leading and trailing zeros make
 * the "no term before ignition / after burnout" cases readable: the curve itself is
 * 0 there, so any term that appears is the bug being hunted.
 */
const PLATEAU_N = 32.0;
const CONST_MOTOR: MotorSpec = {
  designation: 'CONST32',
  diameter: 0.029,
  length: 0.2,
  times: [0, 0.001, 3.999, 4.0],
  thrusts: [0, PLATEAU_N, PLATEAU_N, 0],
  masses: [0.35, 0.3499, 0.1501, 0.15],
  cgX: 0.1,
  ejectionDelay: 8.0,
};

/** 29 mm airframe, ~1.5 kg, flies to a few hundred metres on the 128 N-s plateau. */
const oneStage = (nozzleExitDiameter: number): RocketTree => ({
  name: 'PThrust',
  components: [{
    type: 'stage', name: 'S', nozzleExitDiameter,
    children: [
      { type: 'nosecone', length: 0.2, aftRadius: 0.029, thickness: 0.002 },
      {
        type: 'bodytube', length: 0.8, outerRadius: 0.029, thickness: 0.001, density: 950,
        children: [
          { type: 'trapezoidfinset', finCount: 3, rootChord: 0.12, tipChord: 0.06, sweep: 0.06, height: 0.07, thickness: 0.003 },
          {
            type: 'innertube', id: 'mount', length: 0.2, outerRadius: 0.0155, thickness: 0.0005,
            motorMount: true, position: { method: 'bottom', offset: 0 },
          },
          { type: 'parachute', diameter: 0.6 },
        ],
      },
    ],
  }],
});

type Model = 'classic' | 'kbf' | 'supersonic' | 'hybrid';

interface Flown {
  time: number[];
  thrust: number[];
  pressure: number[];
  altitude: number[];
  apogee: number;
}

/** Flies `tree` in `model` and returns the series the pressure term is judged on. */
function fly(tree: RocketTree, model: Model, options: Record<string, unknown> = {},
             motor: MotorSpec = CONST_MOTOR, mountId = 'mount'): Flown {
  const rocket = OrkRocket.buildTree(tree);
  rocket.setMotorById(mountId, motor);
  if (model === 'kbf') rocket.setRogersModifiedBarrowman(true);
  if (model === 'supersonic') rocket.setSupersonicAero(true);
  if (model === 'hybrid') rocket.setHybridAero(true);
  // 'full' is what carries the "P" (air pressure) series, and P is the whole point:
  // it is read out of the SAME DataStore, at the same RK4 sub-step, that produced
  // the thrust value beside it, so the identity below is exact rather than nearly.
  const r = rocket.simulate({ launchRodLength: 1.0, series: 'full', ...options });
  const pressure = r.series['P'];
  expect(pressure, 'the kernel must emit the P (air pressure) series in full mode').toBeTruthy();
  return {
    time: r.series.time,
    thrust: r.series.thrust,
    pressure: pressure!.map((p) => p as number),
    altitude: r.series.altitude,
    apogee: r.summary.maxAltitude,
  };
}

describe('independent flight nozzle terms', () => {
  it.each(['kbf', 'supersonic', 'hybrid'] as const)('keeps both terms on by default and isolates each one in %s', model => {
    const setup = (diameter: number) => {
      const rocket = OrkRocket.buildTree(oneStage(diameter));
      rocket.setMotorById('mount', CONST_MOTOR);
      if (model === 'kbf') rocket.setRogersModifiedBarrowman(true);
      if (model === 'supersonic') rocket.setSupersonicAero(true);
      if (model === 'hybrid') {
        rocket.setHybridAero(true);
        rocket.setHybridBand(0.06, 0.15);
      }
      return rocket;
    };
    const rocket = setup(0.02);
    const pad = { launchAltitude: 1400, temperature: 303.15, pressure: 86000, maxTime: 4.2 };
    const defaults = rocket.simulate(pad);
    const noExit = setup(0).simulate(pad);
    const on = rocket.simulate({ ...pad, pressureThrustEnabled: true, nozzleBaseReliefEnabled: true });
    expect(on).toStrictEqual(defaults);
    const pressureOff = rocket.simulate({ ...pad, pressureThrustEnabled: false });
    const reliefOff = rocket.simulate({ ...pad, nozzleBaseReliefEnabled: false });
    for (const flight of [defaults, pressureOff, reliefOff]) {
      expect(flight.summary.nozzleTermsEvaluated).toBe(true);
      if (model === 'hybrid') {
        const poweredMach = flight.series.mach.filter((_, i) => flight.series.thrust[i]! > 0);
        expect(poweredMach.some(mach => mach > 0.06 && mach < 0.15)).toBe(true);
        expect(poweredMach.some(mach => mach > 0.15)).toBe(true);
      }
    }
    expect(on.summary.nozzleImpulses!.pressureThrustNs).toBeGreaterThan(0);
    expect(on.summary.nozzleImpulses!.baseReliefNs).toBeGreaterThan(0);
    const curveImpulse = PLATEAU_N * (4 - 0.001);
    expect(on.summary.nozzleImpulses!.curveImpulseNs / curveImpulse).toBeCloseTo(1, 12);
    expect(on.summary.nozzleImpulses!.pressureThrustPercent)
      .toBeCloseTo(100 * on.summary.nozzleImpulses!.pressureThrustNs / curveImpulse, 12);
    expect(pressureOff.summary.nozzleImpulses!.pressureThrustNs).toBe(0);
    expect(pressureOff.summary.nozzleImpulses!.baseReliefNs).toBeGreaterThan(0);
    const curveRows = pressureOff.series.time.map((t, i) => ({ t, thrust: pressureOff.series.thrust[i] }))
      .filter(({ t }) => t >= 0.001 && t <= 3.999);
    expect(curveRows.length).toBeGreaterThan(0);
    for (const { thrust } of curveRows) expect(thrust).toBe(PLATEAU_N);
    expect(reliefOff.summary.nozzleImpulses!.baseReliefNs).toBe(0);
    expect(reliefOff.summary.nozzleImpulses!.pressureThrustNs).toBeGreaterThan(0);

    rocket.setPressureThrustEnabled(false);
    expect(rocket.simulate(pad)).toStrictEqual(pressureOff);
    rocket.setNozzleBaseReliefEnabled(false);
    const bothOff = rocket.simulate(pad);
    expect(bothOff.summary.nozzleTermsEvaluated).toBe(false);
    expect(noExit.summary.nozzleTermsEvaluated).toBe(false);
    expect(bothOff.summary.nozzleImpulses!.pressureThrustNs).toBe(0);
    expect(bothOff.summary.nozzleImpulses!.baseReliefNs).toBe(0);
    expect(noExit.summary.nozzleImpulses).toEqual({
      pressureThrustNs: 0, pressureThrustPercent: 0, baseReliefNs: 0, curveImpulseNs: 0,
    });
    // The fade counts its stages also while both terms are off.
    expect({ ...bothOff, summary: { ...bothOff.summary, nozzleImpulses: noExit.summary.nozzleImpulses, pressureThrustTailoff: undefined } })
      .toEqual(noExit);
    expect(rocket.simulate({ ...pad, pressureThrustEnabled: true, nozzleBaseReliefEnabled: true }))
      .toStrictEqual(defaults);
  }, 60000);

  it('integrates base relief when all nonzero Mach samples are in the Hybrid blend', () => {
    const rocket = OrkRocket.buildTree(oneStage(0.02));
    rocket.setMotorById('mount', CONST_MOTOR);
    rocket.setHybridAero(true);
    rocket.setHybridBand(0, 1.2);
    const options = { windAverage: 0, windStdDev: 0, pressureThrustEnabled: false, maxTime: 4.2 };
    const blended = rocket.simulate(options);
    expect(blended.summary.maxMachNumber).toBeLessThan(1.2);
    expect(blended.series.mach.some((mach, i) => mach > 0.06 && blended.series.thrust[i]! > 0)).toBe(true);
    expect(blended.summary.nozzleTermsEvaluated).toBe(true);
    expect(blended.summary.nozzleImpulses!.baseReliefNs).toBeGreaterThan(0);
    const disabled = rocket.simulate({ ...options, nozzleBaseReliefEnabled: false });
    expect(disabled.summary.nozzleTermsEvaluated).toBe(false);
    expect(disabled.summary.nozzleImpulses!.baseReliefNs).toBe(0);
  }, 60000);

  it('records full curve impulse without an evaluated term when capped before thrust starts', () => {
    const rocket = OrkRocket.buildTree(oneStage(0.02));
    rocket.setRogersModifiedBarrowman(true);
    rocket.setMotorById('mount', {
      ...CONST_MOTOR,
      times: [0, 0.4, 0.401, 3.999, 4],
      thrusts: [0, 0, PLATEAU_N, PLATEAU_N, 0],
      masses: [0.35, 0.35, 0.3499, 0.1501, 0.15],
    });
    const options = { pressure: 86000, temperature: 293.15, launchAltitude: 1400 };
    const capped = rocket.simulate({ ...options, maxTime: 0.2 });
    expect(capped.events.some(event => event.type === 'IGNITION')).toBe(true);
    expect(capped.series.thrust.length).toBeGreaterThan(0);
    expect(capped.series.thrust.every(thrust => thrust === 0)).toBe(true);
    expect(capped.summary.nozzleImpulses).toMatchObject({ pressureThrustNs: 0, baseReliefNs: 0 });
    expect(capped.summary.nozzleImpulses!.curveImpulseNs).toBeGreaterThan(0);
    expect(capped.summary.nozzleTermsEvaluated).toBe(false);
    expect(rocket.simulate({ ...options, maxTime: 1 }).summary.nozzleTermsEvaluated).toBe(true);
  }, 60000);
});

/** Row indices where the motor is on the plateau (the only rows carrying a term). */
const plateauRows = (f: Flown) =>
  f.time.map((_t, i) => i).filter((i) => f.time[i]! > 0.05 && f.time[i]! < 3.9);

describe('RASAero pressure thrust (kernel feature #5)', () => {
  it('adds exactly A_exit x (101325 - P(h)) to the curve, at every altitude in a burn', () => {
    const d = 0.02;
    for (const model of ['kbf', 'supersonic', 'hybrid'] as const) {
      const f = fly(oneStage(d), model);
      const rows = plateauRows(f);
      expect(rows.length).toBeGreaterThan(30);

      // The burn must actually sweep a useful pressure range, or this asserts a
      // constant and proves nothing about the SLOPE, which is the whole feature.
      const deficits = rows.map((i) => P_REF - f.pressure[i]!);
      expect(Math.min(...deficits)).toBeLessThan(200);        // still near the pad
      expect(Math.max(...deficits)).toBeGreaterThan(3000);    // ~300 m up, a 20x span

      for (const i of rows) {
        // Bit-exact: the kernel's `thrust = 0; thrust += 32.0; thrust += term`,
        // reproduced here as the same sum. See the file header on why this is the
        // total and not the difference.
        expect(f.thrust[i]).toBe(PLATEAU_N + pressureTerm(d, f.pressure[i]!));
      }
      // The term is genuinely doing something: it must exceed a newton somewhere
      // in this burn, not merely survive at the level of a rounding.
      expect(Math.max(...rows.map((i) => f.thrust[i]! - PLATEAU_N))).toBeGreaterThan(1);
    }
    // Up to 3.1 s on the deploy runner (v0.138-v0.140). Vitest 2 never timed out
    // a synchronous test; vitest 3.1 and later fail one past 5 s (AUDIT row 528).
  }, 60000);

  it('approaches the vacuum limit A_exit x 101325', () => {
    // An 80 km "pad" is inside ExtendedISAModel's 84,852 m ceiling and puts the
    // ambient pressure near 1 Pa, so the term is within 0.002 % of its vacuum
    // value. maxTime keeps it to the boost; nothing here depends on the trajectory.
    const d = 0.02;
    const f = fly(oneStage(d), 'kbf', { launchAltitude: 80000, maxTime: 3 });
    const rows = plateauRows(f);
    expect(rows.length).toBeGreaterThan(5);

    const vacuum = exitArea(d) * P_REF;
    for (const i of rows) {
      expect(f.thrust[i]).toBe(PLATEAU_N + pressureTerm(d, f.pressure[i]!));
    }
    const last = rows[rows.length - 1]!;
    expect(f.pressure[last]!).toBeLessThan(1);                     // 0.81 Pa at 80 km
    // 31.83 N for a 20 mm exit — the vacuum ceiling, approached from below. The
    // differenced term is only good to ~7e-15 N here (see the header), so this one
    // is deliberately a closeness, unlike the sums above.
    expect(f.thrust[last]! - PLATEAU_N).toBeCloseTo(vacuum, 3);
    expect(f.thrust[last]! - PLATEAU_N).toBeLessThan(vacuum);      // never exceeds it
  });

  it('is exactly zero before ignition and after burnout, even on a high pad', () => {
    // 2,000 m of standard ISA is a ~22 kPa deficit, so an ungated term would put
    // 6.9 N on the pad and 6.9 N on the whole coast for this 20 mm exit. Both must
    // read a bit-exact zero: the gate is the motor's own CURVE thrust being above
    // zero, the same predicate the base-drag half switches on.
    const d = 0.02;
    const f = fly(oneStage(d), 'kbf', { launchAltitude: 2000 });
    expect(P_REF - f.pressure[0]!).toBeGreaterThan(20000);
    expect(pressureTerm(d, f.pressure[0]!)).toBeGreaterThan(6);

    expect(f.thrust[0]).toBe(0);                       // t = 0, curve knot is 0 N
    const coast = f.time.map((_t, i) => i).filter((i) => f.time[i]! > 4.2);
    expect(coast.length).toBeGreaterThan(20);
    for (const i of coast) {
      expect(f.thrust[i]).toBe(0);
    }
  });

  /**
   * THE TERM IS SIGNED, and the exit diameter is a free 1-200 mm field. A pad
   * above 101,325 Pa — an altimeter setting typed into the pressure box is the
   * everyday way to get one, and four corpus files carry 1,013-1,019 hPa — makes
   * the deficit negative, and a large enough exit then drove a BURNING 32 N motor
   * to −9.6 N and returned a 0.000 m apogee with no reason attached. A burning
   * motor cannot push the rocket backwards: in reality an over-expanded nozzle
   * separates and thrust floors near zero. The kernel clamps the corrected TOTAL
   * at zero, inside the term's own guard so nothing on the flags-off path moves
   * (2026-09-08, review). RASAero does not clamp; this is a stated deviation.
   */
  it('never lets the corrected total go negative while the motor burns', () => {
    // 0.12 m against a 105,000 Pa pad: A_e x (101325 - 105000) = -41.6 N on a
    // 32 N plateau, so every plateau row would be about -9.6 N without the floor.
    const d = 0.12;
    const f = fly(oneStage(d), 'kbf', { launchAltitude: 0, temperature: 288.15, pressure: 105000 });
    expect(pressureTerm(d, f.pressure[0]!)).toBeLessThan(-40);
    expect(Math.min(...f.thrust)).toBe(0);
    for (const i of plateauRows(f)) {
      expect(f.thrust[i]).toBe(0);
    }

    // And the clamp is a FLOOR, not a truncation: a smaller exit whose negative
    // term does not swamp the curve still reads the signed sum, bit for bit.
    const small = 0.02;
    const g = fly(oneStage(small), 'kbf',
      { launchAltitude: 0, temperature: 288.15, pressure: 105000 });
    const rows = plateauRows(g);
    expect(pressureTerm(small, g.pressure[rows[0]!]!)).toBeLessThan(0);
    expect(g.thrust[rows[0]!]).toBe(PLATEAU_N + pressureTerm(small, g.pressure[rows[0]!]!));
    expect(g.thrust[rows[0]!]).toBeLessThan(PLATEAU_N);
  });

  it('is off in the desktop-parity model, and off when no nozzle is named', () => {
    // Same gate as the nozzle's OTHER half (power-on base drag): desktop
    // OpenRocket 24.12 has no nozzle-exit model at all, so "OpenRocket — Extended
    // Barrowman" must compute what it computes with the nozzle deleted.
    // Asserted at 2,000 m so a leak would be 6.9 N, not a rounding.
    const d = 0.02;
    const classic = fly(oneStage(d), 'classic', { launchAltitude: 2000 });
    for (const i of plateauRows(classic)) {
      expect(classic.thrust[i]).toBe(PLATEAU_N);
    }

    // Flag on, nozzle absent: the input gate, asserted separately from the model
    // gate so neither can cover for the other.
    for (const model of ['kbf', 'supersonic', 'hybrid'] as const) {
      const bare = fly(oneStage(0), model, { launchAltitude: 2000 });
      for (const i of plateauRows(bare)) {
        expect(bare.thrust[i]).toBe(PLATEAU_N);
      }
    }
    // Up to 2.2 s on the deploy runner (v0.138-v0.140). Vitest 2 never timed out
    // a synchronous test; vitest 3.1 and later fail one past 5 s (AUDIT row 528).
  }, 60000);

  it('credits a stage ONCE, not once per motor in a cluster', () => {
    // The stage field holds the cluster's SINGLE EQUIVALENT nozzle, with the exit
    // AREAS summed (the FIELDS.stage entry in packages/app/src/tree/schema.ts; RASAero Manual p.50), so
    // three 20 mm nozzles are typed as one 34.64 mm exit. Multiplying by
    // MotorClusterState.motorCount — which is what the per-motor reading of the
    // formula would do — would then count the cluster twice over.
    const single = 0.02;
    const equivalent = single * Math.sqrt(3);        // same total exit area
    const tree: RocketTree = {
      name: 'Cluster3',
      components: [{
        type: 'stage', name: 'S', nozzleExitDiameter: equivalent,
        children: [
          { type: 'nosecone', length: 0.2, aftRadius: 0.045, thickness: 0.002 },
          {
            type: 'bodytube', length: 0.9, outerRadius: 0.045, thickness: 0.0015, density: 950,
            children: [
              { type: 'trapezoidfinset', finCount: 3, rootChord: 0.14, tipChord: 0.07, sweep: 0.07, height: 0.09, thickness: 0.004 },
              {
                type: 'innertube', id: 'mount', length: 0.2, outerRadius: 0.0155, thickness: 0.0005,
                motorMount: true, cluster: '3-ring', clusterScale: 1.0,
                position: { method: 'bottom', offset: 0 },
              },
              { type: 'parachute', diameter: 0.9 },
            ],
          },
        ],
      }],
    };
    const f = fly(tree, 'kbf');
    const rows = plateauRows(f);
    expect(rows.length).toBeGreaterThan(30);

    // MotorClusterState.getThrust already scales the CURVE by the instance count,
    // so the baseline here is 3 x 32 N — also dyadic, so still bit-exact.
    const clusterCurve = 3 * PLATEAU_N;
    for (const i of rows) {
      expect(f.thrust[i]).toBe(clusterCurve + pressureTerm(equivalent, f.pressure[i]!));
      // And it is emphatically NOT three times that.
      expect(f.thrust[i]).not.toBe(clusterCurve + 3 * pressureTerm(equivalent, f.pressure[i]!));
    }
    expect(Math.max(...rows.map((i) => f.thrust[i]! - clusterCurve))).toBeGreaterThan(1);
  });

  it("never credits a booster's nozzle to the sustainer", () => {
    // Booster carries a 30 mm exit; the sustainer carries none. The sustainer
    // lights 1 s after booster burnout, by which time the booster has separated
    // and is a branch of its own — but the stage lookup is the burning motor
    // mount's OWN stage, so even an overlapping burn could not leak.
    const sustainer = {
      type: 'stage', name: 'Sustainer',
      children: [
        { type: 'nosecone', length: 0.2, aftRadius: 0.029, thickness: 0.002 },
        {
          type: 'bodytube', length: 0.8, outerRadius: 0.029, thickness: 0.001, density: 950,
          children: [
            { type: 'trapezoidfinset', finCount: 3, rootChord: 0.12, tipChord: 0.06, sweep: 0.06, height: 0.07, thickness: 0.003 },
            {
              type: 'innertube', id: 'smount', length: 0.2, outerRadius: 0.0155, thickness: 0.0005,
              motorMount: true, position: { method: 'bottom', offset: 0 },
            },
            { type: 'parachute', diameter: 0.6 },
          ],
        },
      ],
    } as const;
    const booster = {
      type: 'stage', name: 'Booster', separationEvent: 'burnout', nozzleExitDiameter: 0.03,
      children: [
        {
          type: 'bodytube', length: 0.5, outerRadius: 0.029, thickness: 0.001, density: 950,
          children: [
            { type: 'trapezoidfinset', finCount: 3, rootChord: 0.12, tipChord: 0.06, sweep: 0.07, height: 0.09, thickness: 0.003 },
            {
              type: 'innertube', id: 'bmount', length: 0.2, outerRadius: 0.0155, thickness: 0.0005,
              motorMount: true, position: { method: 'bottom', offset: 0 },
            },
          ],
        },
      ],
    } as const;

    const rocket = OrkRocket.buildTree({
      name: 'TwoStage', components: [sustainer, booster],
    } as unknown as RocketTree);
    rocket.setMotorById('bmount', CONST_MOTOR);
    rocket.setMotorById('smount', CONST_MOTOR);
    rocket.setMotorIgnitionById('smount', 'burnout', 1.0);
    rocket.setRogersModifiedBarrowman(true);
    const r = rocket.simulate({ launchRodLength: 1.0, series: 'full' });
    const f: Flown = {
      time: r.series.time,
      thrust: r.series.thrust,
      pressure: r.series['P']!.map((p) => p as number),
      altitude: r.series.altitude,
      apogee: r.summary.maxAltitude,
    };

    // Booster burn: the term is present, and it is the BOOSTER's 30 mm exit.
    const boosterRows = f.time.map((_t, i) => i).filter((i) => f.time[i]! > 0.05 && f.time[i]! < 3.9);
    expect(boosterRows.length).toBeGreaterThan(30);
    for (const i of boosterRows) {
      expect(f.thrust[i]).toBe(PLATEAU_N + pressureTerm(0.03, f.pressure[i]!));
    }

    // Sustainer burn, well above the pad and with the booster's nozzle gone with
    // the booster: the curve, and nothing else. Ungated it would be ~2 N here.
    const sustainerRows = f.time.map((_t, i) => i)
      .filter((i) => f.time[i]! > 5.1 && f.time[i]! < 8.9 && f.thrust[i]! > 0);
    expect(sustainerRows.length).toBeGreaterThan(20);
    for (const i of sustainerRows) {
      expect(f.thrust[i]).toBe(PLATEAU_N);
      expect(pressureTerm(0.03, f.pressure[i]!)).toBeGreaterThan(1); // would have shown
    }
    // Up to 2.8 s on the deploy runner (v0.138-v0.140). Vitest 2 never timed out
    // a synchronous test; vitest 3.1 and later fail one past 5 s (AUDIT row 528).
  }, 60000);

  it('leaves the minimum-diameter parity flight at 328.6945074324822 m', () => {
    // The regression that pins the WHOLE gate end to end: the mindia design carries
    // a 14 mm nozzle exit and flies flags-off, so neither half of the nozzle model
    // may touch it. Same number as orkEngine.test.ts and the flight.mindia golden.
    const rocket = OrkRocket.buildTree({
      name: 'MinDia',
      components: [{
        type: 'stage', name: 'S', nozzleExitDiameter: 0.014,
        children: [
          { type: 'nosecone', length: 0.10, aftRadius: 0.012, thickness: 0.002 },
          {
            type: 'bodytube', id: 'body', length: 0.45, outerRadius: 0.012,
            thickness: 0.0005, density: 950, motorMount: true, motorOverhang: 0.006,
            children: [
              { type: 'trapezoidfinset', finCount: 3, rootChord: 0.05, tipChord: 0.03, sweep: 0.02, height: 0.025, thickness: 0.003 },
              { type: 'parachute', diameter: 0.30 },
            ],
          },
        ],
      }],
    });
    rocket.setMotorById('body', {
      designation: 'C6', diameter: 0.018, length: 0.07,
      times: [0, 0.1, 0.3, 0.5, 1.0, 1.5, 1.85, 2.0],
      thrusts: [0, 12.0, 6.0, 5.1, 4.9, 4.8, 4.5, 0],
      masses: [0.024, 0.0231, 0.0215, 0.0202, 0.0174, 0.0147, 0.0133, 0.0132],
      cgX: 0.035, ejectionDelay: 5.0,
    });
    // 329.6097045289919 before OpenRocket #3237 (2026-10-08, body friction fineness on the diameter).
    expect(rocket.simulate({}).summary.maxAltitude).toBeCloseTo(328.6945074324822, 4);
  });

  /**
   * PARALLEL STAGES — code review E2 (2026-09-19), fixed 2026-09-22. The kernel
   * de-duplicated the term by stage NUMBER, which is ONE number for a whole
   * ParallelStage, so N strap-ons collected one nozzle's worth of pressure thrust
   * while MotorClusterState flew N curves and the power-on base-drag half removed
   * N nozzle areas (`total += instanceCount * cd`). Measured through the raw API at
   * ~86 kPa: two of these 32 N strap-ons behind a 10 mm exit flew 65.203822 N where
   * per-instance accounting gives 66.407645 N. v0.136 refused the field on a
   * parallel stage rather than fly it short; the kernel now charges one area per
   * stage INSTANCE, so on a parallel stage the field is ONE strap-on's equivalent
   * exit — what it always meant to the drag half.
   */
  const strapOns = (instanceCount: number, nozzleExitDiameter: number): RocketTree => ({
    name: 'StrapOns',
    components: [{
      type: 'stage', name: 'Core',
      children: [
        { type: 'nosecone', length: 0.2, aftRadius: 0.029, thickness: 0.002 },
        {
          type: 'bodytube', length: 0.8, outerRadius: 0.029, thickness: 0.001, density: 950,
          children: [
            // Four large fins: with the 0.07 m three-fin set the other tests use,
            // three strap-ons tumbled under thrust and the flight aborted mid-plateau.
            { type: 'trapezoidfinset', finCount: 4, rootChord: 0.15, tipChord: 0.08, sweep: 0.07, height: 0.10, thickness: 0.003 },
            { type: 'parachute', diameter: 0.6 },
            {
              type: 'parallelstage', id: 'boost', instanceCount, nozzleExitDiameter,
              radiusMethod: 'relative', radiusOffset: 0, angleOffset: 0, angleMethod: 'relative',
              separationEvent: 'burnout', separationDelay: 0, position: { method: 'bottom', offset: 0 },
              children: [
                { type: 'nosecone', length: 0.06, aftRadius: 0.0155, thickness: 0.002 },
                {
                  type: 'bodytube', id: 'bmount', length: 0.3, outerRadius: 0.0155, thickness: 0.0005,
                  density: 950, motorMount: true,
                },
              ],
            },
          ],
        },
      ],
    }],
  } as unknown as RocketTree);

  it('credits a parallel stage one nozzle area per strap-on, not one per ring (review E2)', () => {
    const d = 0.010;
    // The conditionsScenarios pad (1,400 m, 86,000 Pa), where the review measured it.
    const pad = { launchAltitude: 1400, temperature: 303.15, pressure: 86000 };
    for (const n of [1, 2, 3]) {
      const f = fly(strapOns(n, d), 'kbf', pad, CONST_MOTOR, 'bmount');
      const rows = plateauRows(f);
      expect(rows.length).toBeGreaterThan(30);
      expect(P_REF - f.pressure[rows[0]!]!).toBeGreaterThan(15000);

      // MotorClusterState flies n curves: n x 32 N, dyadic for n = 1 and 2 and an
      // exact integer for 3, so the curve still reconstructs to the bit.
      const curve = n * PLATEAU_N;
      for (const i of rows) {
        const term = pressureTerm(d, f.pressure[i]!);
        // The kernel's own arithmetic: `term *= n` (skipped at n = 1, where 1 x term
        // is term anyway), `sum = 0.0 + term`, then `thrust += sum`.
        expect(f.thrust[i]).toBe(curve + n * term);
        // And NOT the pre-fix accounting, one area however many strap-ons burn.
        if (n > 1) expect(f.thrust[i]).not.toBe(curve + term);
      }
      expect(Math.max(...rows.map((i) => f.thrust[i]! - curve))).toBeGreaterThan(n * 1.2);
    }
    // Up to 4.9 s on the deploy runner (v0.138-v0.140). Vitest 2 never timed out
    // a synchronous test; vitest 3.1 and later fail one past 5 s (AUDIT row 528).
  }, 60000);

  it('charges a clustered strap-on’s equivalent exit once per instance, not once per motor', () => {
    const n = 3;
    const d = 0.008; // four 4 mm exits in ONE strap-on
    const tree = strapOns(n, d);
    const strap = tree.components[0]!.children![1]!.children!.find((c) => c.type === 'parallelstage')!;
    const body = strap.children![1]!;
    body.id = 'booster-body';
    body['outerRadius'] = 0.0155;
    body['motorMount'] = false;
    body.children = [{ type: 'innertube', id: 'bmount', motorMount: true,
      cluster: '4-ring', length: 0.2, outerRadius: 0.0055, thickness: 0.0005 }];
    strap.children![0]!['aftRadius'] = 0.0155;
    const quarterMotor = { ...CONST_MOTOR, diameter: 0.01,
      thrusts: CONST_MOTOR.thrusts.map((v) => v / 4), masses: CONST_MOTOR.masses.map((v) => v / 4) };
    const f = fly(tree, 'kbf', { launchAltitude: 1400, temperature: 303.15, pressure: 86000 }, quarterMotor, 'bmount');
    const rows = plateauRows(f);
    expect(rows.length).toBeGreaterThan(30);
    for (const i of rows) {
      // Newton tolerance covers cross-runtime summation, far below curve precision.
      expect(f.thrust[i]).toBeCloseTo(n * PLATEAU_N + n * pressureTerm(d, f.pressure[i]!), 9);
    }
  }, 60000);

  it('keeps the full pods-only pressure term even when exit area exceeds all pod bases', () => {
    const n = 2;
    const d = 0.06;
    const tree = strapOns(n, 0);
    const stage = tree.components[0]!;
    stage['nozzleExitDiameter'] = d;
    const assembly = stage.children![1]!.children!.find((c) => c.type === 'parallelstage')!;
    assembly.type = 'podset';
    delete assembly['nozzleExitDiameter'];
    stage.children!.push({ type: 'transition', foreRadius: 0.029, aftRadius: 0,
      length: 0.1, thickness: 0.001, shape: 'conical' });
    // (d/2)^2 > n * (0.0155)^2: the drag cap must not become a thrust cap.
    expect((d / 2) ** 2).toBeGreaterThan(n * 0.0155 ** 2);
    for (const model of ['kbf', 'supersonic', 'hybrid'] as const) {
      const f = fly(tree, model, { launchAltitude: 1400, temperature: 303.15, pressure: 86000 }, CONST_MOTOR, 'bmount');
      const rows = plateauRows(f);
      expect(rows.length).toBeGreaterThan(30);
      for (const i of rows) expect(f.thrust[i]).toBeCloseTo(n * PLATEAU_N + pressureTerm(d, f.pressure[i]!), 9);
    }
  }, 60000);

  /**
   * A POD SET is still refused: it is not a stage, the bridge never hands the
   * field to one, and its pods' motors burn as part of the ENCLOSING stage — so
   * the value would be dropped without a word. That half of the v0.136 guard is
   * unchanged by E2.
   */
  it('still refuses a nozzle exit diameter on a pod set', () => {
    const podNozzle: RocketTree = {
      name: 'Pod nozzle',
      components: [{
        type: 'stage', name: 'S',
        children: [
          { type: 'nosecone', length: 0.10, aftRadius: 0.012, thickness: 0.002 },
          {
            type: 'bodytube', id: 'body', length: 0.45, outerRadius: 0.012, thickness: 0.0005,
            children: [{
              type: 'podset', id: 'pod', instanceCount: 2, nozzleExitDiameter: 0.010,
              children: [{
                type: 'bodytube', id: 'pod-body', length: 0.3, outerRadius: 0.010,
                thickness: 0.0005, motorMount: true,
              }],
            }],
          },
        ],
      }],
    } as unknown as RocketTree;
    expect(() => OrkRocket.buildTree(podNozzle)).toThrow(/nozzleExitDiameter on a podset/);
  });
});
