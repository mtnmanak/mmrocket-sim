import { describe, expect, it } from 'vitest';
import { OrkRocket, type FlightResult, type MotorSpec, type RocketTree } from './orkEngine.js';

// TUMBLE-GATE-1 (engine-java/patches/LEDGER.md): the detector of OR #3183 looks at one thing, a
// high angle of attack that lasts. In still air every rocket has that just after apogee, so a
// nose-heavy rocket whose recovery failed was handed to the slow tumble descent (11.9 m/s) although
// the same rocket in 2 m/s of wind came down nose first at 56.9 m/s. An airframe whose CP is behind
// its CG both nearly head-on and broadside no longer tumbles, unless a motor is burning.

const times = [0, 0.1, 0.3, 0.5, 1, 1.5, 1.85, 2];
const motor: MotorSpec = {
  designation: 'T2', diameter: 0.018, length: 0.07, times,
  thrusts: [0, 12, 6, 5.1, 4.9, 4.8, 4.5, 0],
  masses: times.map((t) => 0.024 - 0.0108 * t / 2), cgX: 0.035, ejectionDelay: 1000,
};

const tree = (ballastKg: number): RocketTree => ({
  name: 'Tumble gate',
  components: [
    {
      type: 'nosecone', shape: 'ogive', length: 0.07, aftRadius: 0.012, thickness: 0.002,
      children: [{ type: 'masscomponent', mass: ballastKg, length: 0.02, radius: 0.008 }],
    },
    {
      type: 'bodytube', length: 0.3, outerRadius: 0.012, thickness: 0.0003, density: 950,
      children: [
        { type: 'trapezoidfinset', finCount: 3, rotation: 0.2, rootChord: 0.05, tipChord: 0.03,
          sweep: 0.02, height: 0.03, thickness: 0.003, crossSection: 'rounded' },
        { type: 'innertube', id: 'mount', length: 0.07, outerRadius: 0.0095, thickness: 0.0005,
          motorMount: true, position: { method: 'bottom', offset: 0 } },
      ],
    },
  ],
} as unknown as RocketTree);

const MODELS = {
  Classic: () => {},
  'Rogers Kbf': (r: OrkRocket) => { r.setRogersModifiedBarrowman(true); },
  Hybrid: (r: OrkRocket) => { r.setRogersModifiedBarrowman(true); r.setHybridAero(true); },
  Supersonic: (r: OrkRocket) => { r.setRogersModifiedBarrowman(true); r.setSupersonicAero(true); },
} as const;

function fly(ballastKg: number, wind: number, model: keyof typeof MODELS): { flight: FlightResult; broadsideArm: number } {
  const r = OrkRocket.buildTree(tree(ballastKg));
  MODELS[model](r);
  r.setMotorById('mount', motor);
  const flight = r.simulate({ launchRodLength: 1, windAverage: wind, windStdDeviation: 0, randomSeed: 0x3183,
    timeStep: 0.01, maxTime: 200, series: 'full' });
  const cg = flight.series.cgLocation.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)).at(-1)!;
  return { flight, broadsideArm: r.forceSamples([0.06], Math.PI / 2)[0]![0]! - cg };
}

const has = (f: FlightResult, type: string) => f.events.some((e) => e.type === type);

describe('an airframe that turns nose first even broadside does not tumble', () => {
  it.each(Object.keys(MODELS) as (keyof typeof MODELS)[])('%s: calm air and a light wind give the same fall', (model) => {
    const calm = fly(0.03, 0, model);
    const breeze = fly(0.03, 2, model);
    expect(calm.broadsideArm, 'precondition: broadside CP behind the CG').toBeGreaterThan(0.01);
    for (const { flight } of [calm, breeze]) {
      expect(flight.events.filter((e) => e.type === 'SIM_ABORT')).toEqual([]);
      expect(has(flight, 'GROUND_HIT')).toBe(true);
      expect(has(flight, 'TUMBLE'), flight.events.map((e) => e.type).join(',')).toBe(false);
    }
    const [a, b] = [calm.flight.summary.groundHitVelocity!, breeze.flight.summary.groundHitVelocity!];
    // The old kernel: about a fifth of the windy figure in Classic.
    expect(Math.abs(a / b - 1)).toBeLessThan(0.05);
  }, 60_000);

  it('a rocket whose broadside CP is ahead of its CG still tumbles in calm air, and lands slowly', () => {
    const light = fly(0.01, 0, 'Classic');
    expect(light.broadsideArm, 'precondition: broadside CP ahead of the CG').toBeLessThan(-0.005);
    expect(has(light.flight, 'TUMBLE')).toBe(true);
    const heavy = fly(0.03, 0, 'Classic');
    expect(light.flight.summary.groundHitVelocity!).toBeLessThan(0.4 * heavy.flight.summary.groundHitVelocity!);
  }, 60_000);

  it('a small booster that only just turns nose first still tumbles after it separates', () => {
    // 14 g, 18 mm tube, a spent B6-0: broadside its CP lies 6 mm behind its CG, a third of a caliber.
    const tube = { outerRadius: 0.00935, thickness: 0.00033, density: 680 };
    const mountTube = (id: string) => ({ type: 'innertube', id, length: 0.07, outerRadius: 0.00892, thickness: 0.0002,
      density: 680, motorMount: true, position: { method: 'bottom', offset: 0 } });
    const fins = (o: object) => ({ type: 'trapezoidfinset', crossSection: 'square', position: { method: 'bottom', offset: 0 }, ...o });
    const input = { name: 'Small booster', components: [
      { type: 'stage', name: 'Sustainer', children: [
        { type: 'nosecone', shape: 'ellipsoid', length: 0.05588, aftRadius: 0.00935, thickness: 0.0015, density: 130 },
        { type: 'bodytube', length: 0.2265, ...tube, children: [mountTube('upper'),
          fins({ finCount: 3, rootChord: 0.06127, tipChord: 0.03619, sweep: 0.033, height: 0.04901, thickness: 0.0016, density: 130 }),
          { type: 'parachute', diameter: 0.3, cd: 0.8, deployEvent: 'ejection' }] }] },
      { type: 'stage', name: 'Booster', separationEvent: 'ejection', separationDelay: 0, children: [
        { type: 'bodytube', length: 0.07374, ...tube, children: [mountTube('lower'),
          fins({ finCount: 4, rootChord: 0.04509, tipChord: 0.02935, sweep: 0.03133, height: 0.03125, thickness: 0.0024, density: 150 }),
          { type: 'tubecoupler', length: 0.025, outerRadius: 0.00902, thickness: 0.0005, density: 680,
            position: { method: 'top', offset: -0.012 } }] }] },
    ] } as unknown as RocketTree;
    const curve = [0, 0.03, 0.18, 0.25, 0.75, 0.83, 0.86];
    const b6 = (loaded: number, ejectionDelay: number): MotorSpec => ({ designation: 'B6', diameter: 0.018, length: 0.07,
      times: curve, thrusts: [0, 2, 12, 5, 4.6, 4.2, 0], masses: curve.map((t) => loaded - 0.0056 * t / 0.86), cgX: 0.035, ejectionDelay });
    const r = OrkRocket.buildTree(input);
    r.setMotorById('lower', b6(0.0158, 0));
    r.setMotorById('upper', b6(0.0182, 6));
    const f = r.simulate({ launchRodLength: 0.9, windAverage: 0, windStdDeviation: 0, randomSeed: 6, series: 'full', maxTime: 60 });
    const booster = f.branches!.find((b) => b.name === 'Booster')!;
    expect(booster.events.map((e) => e.type)).toContain('TUMBLE');
    expect(booster.events.map((e) => e.type)).toContain('GROUND_HIT');
  }, 60_000);

  it('two fins are judged from every side, whichever way they point', () => {
    // At 90 degrees of roll the two fins stand edge-on and the CP lies far ahead of the CG.
    const flights = [Math.PI / 4, Math.PI / 2].map((rotation) => {
      const input = tree(0.05);
      const fins = input.components[1]!.children![0]!;
      Object.assign(fins, { finCount: 2, rotation });
      const r = OrkRocket.buildTree(input);
      r.setMotorById('mount', motor);
      const arm = (theta: number) => r.forceSamples([0.06], Math.PI / 2, 0, 0, 0, undefined, theta)[0]![0]!;
      const arms = [0, 1, 2, 3].map(i => arm(i * Math.PI / 4));
      return { spread: Math.max(...arms) - Math.min(...arms), flight: r.simulate({ launchRodLength: 1, windAverage: 0,
        windStdDeviation: 0, randomSeed: 0x3183, timeStep: 0.01, maxTime: 200, series: 'full' }) };
    });
    expect(flights[0]!.spread, 'precondition: the side matters').toBeGreaterThan(0.005);
    // Asked from one side only, the rule would let one of these two come down nose first.
    for (const { flight } of flights) expect(has(flight, 'TUMBLE')).toBe(true);
  }, 60_000);

  it('under thrust the detector still stops the flight: a motor lit while the rocket falls broadside', () => {
    // The gate lets the falling rocket through; the late motor lights before it has swung round.
    const input = tree(0.05);
    const body = input.components[1]!;
    body.children!.push({ type: 'innertube', id: 'late', length: 0.07, outerRadius: 0.0095, thickness: 0.0005,
      motorMount: true, position: { method: 'bottom', offset: 0 } } as never);
    const fallAt = (late: number) => {
      const r = OrkRocket.buildTree(input);
      r.setMotorById('mount', motor);
      r.setMotorById('late', motor);
      r.setMotorIgnitionById('late', 'launch', late);
      return r.simulate({ launchRodLength: 1, windAverage: 0, windStdDeviation: 0, randomSeed: 0x3183,
        timeStep: 0.01, maxTime: 200, series: 'full' });
    };
    // 9.5 s: about 1.2 s after apogee, still broadside. 11 s: nose down again, so the motor burns out.
    const broadside = fallAt(9.5);
    expect(broadside.events.filter((e) => e.type === 'SIM_ABORT').map((e) => e.cause)).toEqual(['TUMBLE_UNDER_THRUST']);
    expect(fallAt(11).events.filter((e) => e.type === 'SIM_ABORT')).toEqual([]);
  }, 60_000);
});
