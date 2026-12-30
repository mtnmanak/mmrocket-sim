import type { FlightSeries } from '@online-openrocket/engine';
import { expect, it } from 'vitest';
import { coastFromSim, compareCoastBins } from './coastFromSim.js';
import type { CoastBin } from './coastMath.js';

const time = Array.from({ length: 21 }, (_, i) => i * .1);
const values = (v: number) => time.map(() => v);
function replay(overrides: Partial<FlightSeries> = {}): FlightSeries {
  return {
    time, velocity: values(108), altitude: time.map(t => 108 * t), acceleration: values(0), mass: values(2),
    thrust: values(0), drag: values(20), mach: values(.32), stability: values(1), cpLocation: values(1),
    cgLocation: values(.8), aoa: values(0), Cd: values(.4), Cda: values(.9), Ar: values(.02), Vz: values(100),
    Vs: values(340), ...overrides,
  };
}
const burnout = { type: 'BURNOUT', time: .2 };

it.each(['RECOVERY_DEVICE_DEPLOYMENT', 'APOGEE', 'TUMBLE'])('settles after deepest deceleration and cuts at %s', type => {
  const drag = values(4);
  drag[4] = 20;
  const axial = values(.9);
  axial[7] = 4;
  axial[15] = 4;
  const res = coastFromSim({ series: replay({ drag, Cda: axial }), events: [burnout, { type, time: 1.5 }] });
  expect(res.coastWindow?.startS).toBeCloseTo(.8);
  expect(res.coastMassKg).toBe(2);
  expect(res.bins).toHaveLength(1);
  expect(res.bins[0]!.seconds).toBeCloseTo(.6);
  expect(res.bins[0]!.cdaM2).toBeCloseTo(.018);
  expect(res.topSpeed?.ms).toBeCloseTo(108.8);
  expect(res.groundTopSpeed?.ms).toBe(108);
});

it('only uses upward unpowered intervals with finite axial coefficient, area and mass', () => {
  const thrust = values(0), climb = values(100);
  thrust[8] = 10;
  climb[12] = -10;
  const event = { type: 'APOGEE', time: 1.5 };
  const result = coastFromSim({ series: replay({ thrust, Vz: climb }), events: [burnout, event] });
  expect(result.bins[0]!.seconds).toBeCloseTo(.4);
  expect(coastFromSim({ series: replay({ Cda: [] }), events: [burnout, event] }).bins).toEqual([]);
  expect(coastFromSim({ series: replay(), events: [event] }).bins).toEqual([]);
});
it('weights overlap by common dwell and preserves common uncertainty across bins', () => {
  const bin = (lo: number, hi: number, value: number, seconds: number, uncertainty = 0): CoastBin =>
    ({ machLow: lo, machHigh: hi, mach: (lo + hi) / 2, cdaPerMassM2Kg: value, seconds, uncertaintyM2Kg: uncertainty });
  const real = [bin(.2, .25, .02, .4, .001), bin(.25, .3, .014, .2, .002), bin(.3, .35, .01, 1)];
  const model = [bin(.2, .25, .01, .6), bin(.25, .3, .02, .1), bin(.35, .4, .03, 1)];
  const simulated = model.map(({ cdaPerMassM2Kg, machLow, machHigh, mach, seconds }) =>
    ({ cdaM2: cdaPerMassM2Kg * 2, machLow, machHigh, mach, seconds }));
  const { pairs, weightedMean } = compareCoastBins(real, simulated, 2);
  expect(pairs.map(p => p.ratio)).toEqual([expect.closeTo(2), expect.closeTo(.7)]);
  expect(weightedMean?.ratio).toBeCloseTo(1.74);
  expect(weightedMean?.uncertainty).toBeCloseTo(.1);
  expect(compareCoastBins(real, simulated, 4).weightedMean?.ratio).toBeCloseTo(2 * weightedMean!.ratio);
  expect(compareCoastBins(real, [], 2).weightedMean).toBeNull();
});

it('excludes a legacy archive bin above 15% uncertainty', () => {
  const measured = [{ machLow: .2, machHigh: .25, mach: .23, seconds: .2, cdaPerMassM2Kg: .01, uncertaintyM2Kg: .00151 }];
  const model = [{ machLow: .2, machHigh: .25, mach: .23, seconds: .2, cdaM2: .01 }];
  expect(compareCoastBins(measured, model, 1).pairs).toEqual([]);
  expect(compareCoastBins([{ ...measured[0]!, uncertaintyM2Kg: .0015 }], model, 1).pairs).toHaveLength(1);
});
