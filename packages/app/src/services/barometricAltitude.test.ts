import { expect, it } from 'vitest';
import type { FlightResult, FlightSeries } from '@online-openrocket/engine';
import { isaAltitudeForPressure, isaPressurePa } from './atmosphere.js';
import { barometricApogee, barometricAltitudeSeries, barometricPadAltitude } from './barometricAltitude.js';

it('inverts both lapse-rate and isothermal layers, including the 16 km case', () => {
  for (const height of [0, 11000, 16000, 20000, 31500, 50000]) {
    expect(isaAltitudeForPressure(isaPressurePa(height))).toBeCloseTo(height, 7);
  }
  expect(isaAltitudeForPressure(105000)).toBeLessThan(0);
  expect(isaAltitudeForPressure(0)).toBeNaN();
  expect(isaAltitudeForPressure(Infinity)).toBeNaN();
});

it('uses the geometric peak sample, leaves pressure gaps blank and needs a pad and apogee', () => {
  const series = { time: [0, 1, 2, 3, 4, 5], altitude: [0, 0, 350, 600, 550, 10],
    P: [null, isaPressurePa(1500), null, isaPressurePa(2000), isaPressurePa(2010), isaPressurePa(1505)] } as unknown as FlightSeries;
  const result = { series, events: [{ type: 'APOGEE', time: 3 }] } as FlightResult;
  expect(barometricApogee(result)).toBeCloseTo(500, 7);
  const samples = barometricAltitudeSeries(series, barometricPadAltitude(series));
  expect(samples[0]).toBeNull();
  expect(samples[1]).toBe(0);
  expect(samples[2]).toBeNull();
  expect(samples[4]).toBeCloseTo(510, 7);
  expect(barometricApogee({ ...result, events: [] })).toBeNull();
  expect(barometricApogee({ ...result, series: { ...series, P: [null, null, 80000, 79000, 80000, 81000] } })).toBeNull();
  expect(barometricApogee({ ...result, series: { ...series, P: [null, 80000, 79000, null, 79000, 80000] } })).toBeNull();
  expect(barometricApogee({ ...result, series: undefined } as unknown as FlightResult)).toBeNull();
  expect(barometricPadAltitude(undefined)).toBeNaN();
});

it.each(['SIMULATION_END', 'SIM_ABORT'] as const)(
  'BARO-STOP-1 withholds a fresh high at %s even after an earlier APOGEE', stop => {
    const flight = (altitude: number[]): FlightResult => ({
      series: { time: [0, 1, 2, 3, 4], altitude, P: altitude.map(height => isaPressurePa(height)) },
      events: [{ type: 'APOGEE', time: 2 }, { type: stop, time: 4 }],
    } as unknown as FlightResult);
    expect.soft(barometricApogee(flight([0, 200, 199.98, 300, 400]))).toBeNull();
    expect.soft(barometricApogee(flight([0, 200, 199.98, 400, 400 - 5e-7]))).toBeNull();
    expect(barometricApogee(flight([0, 200, 199.98, 180, 150]))).toBeCloseTo(200, 7);
    expect.soft(barometricApogee(flight([0, 200, 199.98, 400, null as unknown as number]))).toBeNull(); // a gap at the end
    const landed = flight([0, 200, 199.98, 300, 400]);
    landed.events!.push({ type: 'GROUND_HIT', time: 4 } as never);
    expect(barometricApogee(landed)).toBeCloseTo(400, 7);
  },
);

it.each([0, 1000, 2000])('matches geometric height within 0.1%% in standard air at a %i m pad', launchAltitudeM => {
  const model = { effectiveKbf: true };
  for (const height of [50, 79, 300, 1500, 10000]) {
    const z = launchAltitudeM + height;
    const low = Math.floor(z / 500) * 500;
    const p0 = isaPressurePa(low, model);
    const p1 = isaPressurePa(low + 500, model);
    const result = { series: { time: [0, 1], altitude: [0, height],
      P: [isaPressurePa(launchAltitudeM, model), p0 + (p1 - p0) * (z - low) / 500] },
    events: [{ type: 'APOGEE', time: 1 }] } as unknown as FlightResult;
    const readout = barometricApogee(result, { launch: { launchAltitudeM }, model });
    expect(readout).not.toBeNull();
    expect(Math.abs(readout! / height - 1)).toBeLessThan(0.001);
  }
});
