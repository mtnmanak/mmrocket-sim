import { describe, expect, it } from 'vitest';
import { OrkRocket, type ComponentNode, type MotorSpec, type RocketTree } from './orkEngine.js';

// BUTTON-FRONT-1 (engine-java/patches/LEDGER.md): the boundary layer at the front of the rocket is 0 / 0 in 24.12.
const times = [0, 0.1, 0.3, 0.5, 1, 1.5, 1.85, 2];
const motor: MotorSpec = {
  designation: 'T2', diameter: 0.018, length: 0.07, times, thrusts: [0, 12, 6, 5.1, 4.9, 4.8, 4.5, 0],
  masses: times.map(t => 0.024 - 0.0108 * t / 2), cgX: 0.035, ejectionDelay: 1000,
};
/** No nose cone, so the tube's front end is the front of the rocket. */
const tree = (offset: number): RocketTree => ({ name: 'Button at the front', components: [
  { type: 'bodytube', length: 0.37, outerRadius: 0.012, thickness: 0.0003, density: 950, children: [
    { type: 'masscomponent', mass: 0.03, length: 0.02, radius: 0.01, position: { method: 'top', offset: 0 } },
    { type: 'trapezoidfinset', finCount: 3, rootChord: 0.05, tipChord: 0.03, sweep: 0.02, height: 0.03, thickness: 0.003 },
    { type: 'innertube', id: 'mount', length: 0.07, outerRadius: 0.0095, thickness: 0.0005, motorMount: true,
      position: { method: 'bottom', offset: 0 } },
    { type: 'railbutton', outerDiameter: 0.01, innerDiameter: 0.006, height: 0.009, instanceCount: 1, position: { method: 'top', offset } } as ComponentNode,
  ] },
] });
const apogee = (offset: number, kbf: boolean) => {
  const r = OrkRocket.buildTree(tree(offset));
  r.setRogersModifiedBarrowman(kbf);
  r.setMotorById('mount', motor);
  return r.simulate({ launchRodLength: 1, windAverage: 0, windStdDeviation: 0, randomSeed: 1, maxTime: 60 }).summary.maxAltitude;
};

describe('a rail button at the front of a rocket without a nose cone', () => {
  it.each([['Classic', false], ['Rogers Kbf', true]])('flies in %s, next to the flight with the button a hair behind it', (_name, kbf) => {
    const front = apogee(0, kbf as boolean), behind = apogee(1e-6, kbf as boolean);
    expect(front).toBeGreaterThan(10);
    expect(Math.abs(front - behind) / behind).toBeLessThan(1e-3);
  }, 60_000);

  it('flies with a button that stands ahead of the front', () => {
    expect(apogee(-0.002, false)).toBeGreaterThan(10);
  }, 60_000);
});
