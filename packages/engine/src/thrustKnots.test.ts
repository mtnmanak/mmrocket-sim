import { describe, expect, it } from 'vitest';
import { OrkRocket, type ComponentNode, type MotorSpec } from './index.js';

const motor: MotorSpec = {
  designation: 'Knot fixture',
  diameter: 0.018,
  length: 0.07,
  times: [0, 0.017, 0.044, 0.087, 0.131, 0.221, 0.337, 0.469, 0.606, 0.727, 0.839, 0.94, 1.097],
  thrusts: [0, 18, 30, 22, 7, 12, 8, 11, 6, 9, 4, 5, 0],
  masses: [0.026, 0.026, 0.025, 0.023, 0.022, 0.021, 0.020, 0.019, 0.018, 0.017, 0.016, 0.015, 0.014],
  cgX: 0.035,
  ejectionDelay: Infinity,
};

const shortMotor: MotorSpec = {
  ...motor,
  times: [0, 0.014, 0.038, 0.062, 0.081, 0.123, 0.151, 0.189, 0.231, 0.281, 0.32],
  thrusts: [0, 35, 8, 39, 9, 29, 7, 31, 3, 17, 0],
  masses: [0.026, 0.025, 0.024, 0.023, 0.022, 0.021, 0.020, 0.019, 0.018, 0.017, 0.014],
};

function stage(id: string, booster = false): ComponentNode {
  return {
    type: 'stage',
    name: id,
    ...(booster ? { separationEvent: 'burnout' } : {}),
    children: [
      ...(booster ? [] : [{ type: 'nosecone' as const, length: 0.07, aftRadius: 0.012, thickness: 0.001 }]),
      { type: 'bodytube', length: booster ? 0.17 : 0.42, outerRadius: 0.012, thickness: 0.0005, children: [
        { type: 'trapezoidfinset', finCount: 3, rootChord: 0.05, tipChord: 0.03, sweep: 0.02,
          height: booster ? 0.052 : 0.05, thickness: 0.002, crossSection: 'rounded' },
        { type: 'innertube', id, length: 0.07, outerRadius: 0.0095, thickness: 0.0005,
          motorMount: true, position: { method: 'bottom', offset: 0 } },
      ] },
    ],
  };
}

function trapezoids(times: number[], thrust: number[]): number {
  return times.slice(1).reduce((sum, time, i) =>
    sum + (time - times[i]!) * (thrust[i]! + thrust[i + 1]!) / 2, 0);
}

describe('motor thrust-curve knot timing', () => {
  it.each([
    ['Classic', 0.05], ['Classic', 0.1], ['Kbf', 0.05], ['Kbf', 0.1],
  ] as const)('preserves %s apogee when delaying launch ignition at a %s s step', (model, timeStep) => {
    const rocket = OrkRocket.buildTree({ components: [stage('upper')] });
    rocket.setMotorById('upper', motor);
    rocket.setRogersModifiedBarrowman(model === 'Kbf');
    // The test is about thrust-knot timing, so Kbf flies the pre-C12 damping ('off'; Classic
    // ignores it). Under the shipped arm+linear1 this calm 3-fin flight's apogee is ill-conditioned
    // at about 1e-4: a 1e-12 relative change in rod length moves it 2.5e-5, and a 0.537 s delay
    // 1.8e-4, against 3-4e-4 for the defect this guards (knots at absolute curve times, measured
    // by mutation in lane C12S). 'off' keeps the guard's margin; Classic covers the same code.
    const fly = (delay: number): number => {
      rocket.setMotorIgnitionById('upper', 'launch', delay);
      const result = rocket.simulate({ timeStep, launchRodLength: 1.5, maxTime: 20, pitchDampingCandidate: 'off' });
      expect(result.events.find(e => e.type === 'IGNITION')?.time).toBe(delay);
      expect(result.events.some(e => e.type === 'APOGEE')).toBe(true);
      return result.summary.maxAltitude;
    };
    const reference = fly(0);
    expect(reference).toBeGreaterThan(0);
    for (const delay of [0.537, 1.013]) {
      expect(Math.abs(fly(delay) / reference - 1), `delay ${delay} s`).toBeLessThan(0.00005);
    }
  }, 60000);

  it.each([0.05, 0.1])('resolves a short sustainer curve at a %s s step', (timeStep) => {
    const rocket = OrkRocket.buildTree({ components: [stage('upper'), stage('lower', true)] });
    rocket.setMotorById('upper', shortMotor);
    rocket.setMotorById('lower', motor);
    rocket.setMotorIgnitionById('upper', 'burnout', 0.137);
    const flight = rocket.simulate({ timeStep, launchRodLength: 1.5, maxTime: 5 });
    const ignition = flight.events.find(e => e.type === 'IGNITION' && e.motorMountId === 'upper');
    const burnout = flight.events.find(e => e.type === 'BURNOUT' && e.motorMountId === 'upper');
    expect(ignition?.time).toBeGreaterThan(motor.times.at(-1)!);
    expect(burnout?.time).toBeGreaterThan(ignition!.time);

    const times: number[] = [];
    const thrust: number[] = [];
    // The 1e-8 s endpoint margin allows floating-point time sums at the two events.
    flight.series.time.forEach((time, i) => {
      if (time >= ignition!.time - 1e-8 && time <= burnout!.time + 1e-8) {
        times.push(time);
        thrust.push(flight.series.thrust[i]!);
      }
    });
    const expected = trapezoids(shortMotor.times, shortMotor.thrusts);
    // Recorded thrust is a start-of-step sample. With the knots aligned,
    // trapezoids integrate the piecewise-linear curve to rounding precision.
    expect(Math.abs(trapezoids(times, thrust) / expected - 1)).toBeLessThan(0.001);
  }, 60000);
});
