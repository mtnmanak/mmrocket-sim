import { expect, it } from 'vitest';
import { OrkRocket, type ComponentNode, type MotorSpec, type RocketTree } from './orkEngine.js';

const motor = (burn: number): MotorSpec => ({ designation: 'Share32', diameter: 0.018, length: 0.07,
  times: [0, 0.001, burn - 0.001, burn], thrusts: [0, 32, 32, 0],
  masses: [0.04, 0.0399, 0.0201, 0.02], cgX: 0.035, ejectionDelay: 5 });

function fly(weighted: boolean, shortBurn = 1, delay = 0, single = false, podsOnly = false, exit = 0.012) {
  const tree: RocketTree = { components: [{ type: 'stage', nozzleExitDiameter: exit, children: [
    { type: 'nosecone', length: 0.15, aftRadius: 0.03, thickness: 0.001, overrideMass: 0.5 },
    { type: 'bodytube', length: 0.6, outerRadius: 0.03, thickness: 0.001, density: 500, children: [
      { type: 'freeformfinset', finCount: 3, points: [[0, 0], [0.04, 0.06], [0.1, 0.03], [0.1, 0]],
        thickness: 0.003, crossSection: 'rounded' },
      { type: 'innertube', id: 'long', length: 0.07, outerRadius: 0.01, thickness: 0.0005,
        motorMount: true, ...(weighted ? { nozzleExitWeight: 4 } : {}) },
      ...(!single ? [{ type: 'innertube' as const, id: 'short', length: 0.07, outerRadius: 0.01,
        thickness: 0.0005, motorMount: true, cluster: '3-ring', ...(weighted ? { nozzleExitWeight: 1 } : {}) }] : []),
    ] },
  ] }] };
  if (podsOnly) {
    const body = tree.components[0]!.children![1]!;
    body.children = body.children!.map((n): ComponentNode => n['motorMount'] ? {
      type: 'podset', instanceCount: 1, radialPosition: 0.045, children: [{
        type: 'bodytube', length: 0.1, outerRadius: 0.012, thickness: 0.001,
        position: { method: 'bottom', offset: 0 }, children: [n],
      }],
    } : n);
  }
  const rocket = OrkRocket.buildTree(tree);
  rocket.setRogersModifiedBarrowman(true);
  rocket.setMotorById('long', motor(4));
  if (!single) {
    rocket.setMotorById('short', motor(shortBurn));
    rocket.setMotorIgnitionById('short', 'launch', delay);
  }
  const result = rocket.simulate({ series: 'full', maxTime: 3.5, windAverage: 0, windStdDeviation: 0,
    launchAltitude: 1000, launchRodLength: 1 });
  expect(result.series.time.at(-1)).toBeGreaterThan(3.4);
  return result;
}

it.each([0, 1])('S7b-2 pressure term uses 1 long plus 3 short copies (airstart delay %s s)', delay => {
  const result = fly(true, 1, delay);
  let partial = 0, together = 0;
  result.series.time.forEach((time, i) => {
    // Event-only rows carry no aerodynamic sample. They cannot establish a force identity.
    if (result.series.thrust[i] == null || result.series['P']![i] == null) return;
    if (time < 0.05 || Math.abs(time - delay) < 0.05 || Math.abs(time - delay - 1) < 0.05) return;
    const shortBurning = time > delay && time < delay + 1;
    if (shortBurning) together++; else partial++;
    const curve = shortBurning ? 4 * 32 : 32;
    const deficit = 101325 - result.series['P']![i]!;
    const term = Math.PI * (0.012 / 2) ** 2 * deficit;
    // N: tolerance covers arithmetic association and subtraction, not a kernel literal.
    expect(result.series.thrust[i]).toBeCloseTo(curve + term * (shortBurning ? 1 : 4 / 7), 10);
  });
  expect(partial).toBeGreaterThan(5);
  expect(together).toBeGreaterThan(5);
});

it.each([false, true])('S7b-2 all-burning/single flights retain every series bit (single %s)', single => {
  expect(fly(true, 4, 0, single).series).toEqual(fly(false, 4, 0, single).series);
});

it.each([false, true])('S7b-2 artifact base-drag relief follows unequal burnout (pods-only %s)', podsOnly => {
  const weighted = fly(true, 1, 0, false, podsOnly);
  const legacy = fly(false, 1, 0, false, podsOnly);
  const off = fly(false, 1, 0, false, podsOnly, 0);
  // At subsonic speeds the Kbf body-base law is min(0.12 + 0.13 M^2, A(M)),
  // A = C17's candidate A (the default since 2026-12-14): 0.136 to M0.9, then
  // linear to 0.25/1.05 at M1.05. Divide it out so trajectories with slightly
  // different speeds compare the same base area.
  const baseLaw = (mach: number) => Math.min(0.12 + 0.13 * mach ** 2,
    mach <= 0.9 ? 0.136 : 0.136 + (0.25 / 1.05 - 0.136) * (mach - 0.9) / 0.15);
  const normalized = (flight: typeof weighted, from: number, to: number) => {
    const values = flight.series.time.flatMap((t, i) => {
      const cd = flight.series['Cdb']?.[i];
      if (t < from || t > to || cd == null) return [];
      const mach = flight.series.mach[i]!;
      expect(mach).toBeLessThan(1);
      return [cd / baseLaw(mach)];
    });
    expect(values.length).toBeGreaterThan(5);
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  };
  for (const [from, to, share] of [[0.1, 0.8, 1], [1.2, 3.2, 4 / 7]] as const) {
    const unpowered = normalized(off, from, to);
    const fullRelief = unpowered - normalized(legacy, from, to);
    expect(fullRelief).toBeGreaterThan(0);
    expect(unpowered - normalized(weighted, from, to)).toBeCloseTo(fullRelief * share, 11);
  }
});
