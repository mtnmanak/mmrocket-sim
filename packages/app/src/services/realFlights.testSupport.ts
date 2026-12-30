import type { FlightResult } from '@online-openrocket/engine';
import { BLUE_RAVEN_HIGH_HEADER, BLUE_RAVEN_LOW_HEADER } from './flightLog/blueRaven.js';
import type { CoastConditions } from './flightLog/coastReduction.js';
import { freezeRealFlightSimulation } from './realFlightComparison.js';
import type { RealFlight } from './realFlights.js';
import type { SimRun } from './simReport.js';

// Synthetic Blue Raven export from a public example flown by the app kernel.
const BOARD_DELAY = .15;
const FT = .3048;
const ATM = 101325;
const G0 = 9.80665;
function sample(time: number[], series: (number | null)[], x: number) {
  const next = time.findIndex(t => t >= x);
  if (next <= 0) return series[next < 0 ? series.length - 1 : 0]!;
  if (time[next] === x) return series[next]!;
  return series[next - 1]! + (series[next]! - series[next - 1]!) * (x - time[next - 1]!) / (time[next]! - time[next - 1]!);
}

export const savedRun = {
  id: 'saved', rocket: 'Test rocket', flightConfig: 'Flight day', motor: 'C6', when: 1000,
  maxAltitude: 101, barometricApogeeM: 98, maxVelocity: 87, maxAirspeedMs: 88,
  burnoutMass: .15, launchMass: .2, appVersion: '0.286', aeroModel: 'classic', rogersKbf: false,
} as SimRun;

export function recordedFlight(id = 'real', runId = savedRun.id): RealFlight {
  return { id, runId, rocket: savedRun.rocket, configuration: 'Flight day', motor: 'C6', recordedAt: 123,
    date: '2026-12-29', altimeter: 'GPS', apogeeM: 100, topSpeedMs: 90, notes: '', log: null,
    simulated: freezeRealFlightSimulation(savedRun, 'This simulation is Changed.') };
}

export function recordedLog(apogeeM = 123, topSpeedMs = 150): NonNullable<RealFlight['log']> {
  return { names: ['high.csv', 'low.csv'], padTemperatureK: 290, padTemperatureFromSimulation: false, gravityMs2: 9.8,
    liftoff: null, burnout: null, apogeeM, pressureApogeeM: apogeeM, topSpeed: { ms: topSpeedMs, uncertaintyMs: 2 },
    boardTopSpeedMs: 149, bins: [], notes: [], reasons: [] };
}

export function sharedRealFlightDatabase() {
  const rows = new Map<string, RealFlight>();
  return { open: () => {
    const result = { close() {}, transaction: () => {
      let aborted = false;
      const tx = { oncomplete() {}, onabort() {}, abort() { aborted = true; tx.onabort(); }, objectStore: () => ({
        getAll: () => {
          const request = { result: [] as RealFlight[], onsuccess() {} };
          queueMicrotask(() => {
            request.result = structuredClone([...rows.values()]);
            request.onsuccess();
            if (!aborted) tx.oncomplete();
          });
          return request;
        },
        put: (row: RealFlight) => rows.set(row.id, structuredClone(row)),
        delete: (id: string) => rows.delete(id),
      }) };
      return tx;
    } };
    const request = { result, onsuccess() {} };
    queueMicrotask(() => request.onsuccess());
    return request;
  } };
}

type Change = 'quiet' | 'clip' | 'second burn' | 'port' | 'short' | 'backward';
export function makeRealFlightCsv(flight: FlightResult, scale = 1, invert = false, change?: Change) {
  const s = flight.series;
  const read = (key: string, t: number) => sample(s.time, s[key]!, t);
  const apo = flight.events.find(e => e.type === 'APOGEE')!.time;
  const burnout = flight.events.find(e => e.type === 'BURNOUT')!.time;
  const end = apo + 1;
  const deployment = flight.events.find(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT')?.time ?? Infinity;
  const sign = invert ? -1 : 1;
  const g = read('g', 0);
  const padTilt = Math.PI / 2 - read('\u0398', 0);
  const high = [BLUE_RAVEN_HIGH_HEADER];
  const low = [BLUE_RAVEN_LOW_HEADER];
  for (let i = -1075; i <= (end - BOARD_DELAY) * 500; i++) {
    const clock = i / 500;
    const t = clock + BOARD_DELAY;
    const tilt = t < 0 ? padTilt : Math.PI / 2 - read('\u0398', t);
    const orientation = tilt + (invert ? Math.PI : 0);
    const ax = t < 0 ? g : (read('Az', t) + read('g', t)) / Math.max(.3, Math.cos(tilt));
    const noise = .001 * (Math.sin(i * 2.35) + Math.cos(i * .623));
    let accel = sign * (scale * ax / G0 * (t < 0 ? Math.cos(padTilt) : 1) + .03 + noise);
    const lateral = t < 0 ? g / G0 * Math.sin(orientation) : 0;
    if (change === 'quiet' && t < 0) accel += .35 * Math.sin(i * 1.23);
    if (change === 'clip' && t > .2 && t < .3) accel = 120;
    if (change === 'second burn' && t > burnout + .7 && t < burnout + .98) accel = 8 + noise;
    // Alternating quaternion signs are physically equivalent.
    const qsign = i % 2 ? -1 : 1;
    const seconds = 54 + clock;
    const minute = 34 + Math.floor(seconds / 60);
    const stamp = [2026, 12, 29, `12:${minute}:${(seconds % 60).toFixed(3).padStart(6, '0')}`, clock, i & 255];
    high.push([...stamp, 0, 0, 0, accel.toFixed(7), 0, lateral.toFixed(7),
      (qsign * Math.cos(orientation / 2)).toFixed(8), 0, (qsign * Math.sin(orientation / 2)).toFixed(8), 0, 0, 0].join(','));
    if (i % 10 !== 0) continue;
    const row = Array<string | number>(101).fill(0);
    row.splice(0, 6, ...stamp);
    row[6] = 112; // Deliberately unrelated to the ambient air.
    let pressure = read('P', Math.max(0, t));
    if (change === 'backward' && t > apo - 3 && t < apo + .25)
      pressure *= 1 + .0018 * (t - apo + 3);
    if (change === 'port' && t > burnout && t < deployment) pressure += .45 * read('dynamicPressure', t);
    row[7] = (pressure / ATM).toFixed(9);
    row[9] = (read('altitude', t) / FT).toFixed(6);
    row[15] = (t < 0 ? 0 : read('Vz', t) / FT).toFixed(6);
    row[16] = (t < 0 ? 0 : read('Vl', t) / FT).toFixed(6);
    row[21] = (tilt * 180 / Math.PI).toFixed(6);
    row[32] = +(clock >= 0);
    row[33] = +(t >= apo);
    row[35] = +(t >= burnout);
    row[36] = +(t >= (change === 'short' ? burnout + .55 : deployment));
    low.push(row.join(','));
  }
  return { csv: [high.join('\n'), low.join('\n')] as const, options: {
    gravityMs2: g, padAirTemperatureK: read('T', 0), coastingMassKg: read('mass', burnout + .1),
  } satisfies CoastConditions };
}

