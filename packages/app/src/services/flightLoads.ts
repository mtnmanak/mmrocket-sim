import type { FlightEvent, FlightResult, FlightSeries } from '@online-openrocket/engine';

export const LOAD_WINDOW = 'Launch through apogee, stopping before recovery deployment or tumbling';
export const PARTIAL_LOAD_WINDOW = 'Loads cover only the recorded part of the climb, stopping before recovery deployment or tumbling';
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export interface LoadPeak {
  value: number;
  time: number;
  altitude: number | null;
  mach: number | null;
  aoa: number | null;
}
export interface FlightLoads { maxQ: LoadPeak | null; maxQAlpha: LoadPeak | null }

export function ascentWindow(series: FlightSeries, events: readonly FlightEvent[], recordedApogeeOnly = false) {
  const eventTime = (types: string[]) => Math.min(Infinity,
    ...events.filter(e => types.includes(e.type) && finite(e.time)).map(e => e.time));
  const stop = eventTime(['RECOVERY_DEVICE_DEPLOYMENT', 'TUMBLE']);
  // Aborted/older recordings may lack an apogee event. End at the highest
  // recorded altitude; a still-rising aborted flight includes its last sample.
  // The kernel also records APOGEE once only, at the first peak. A motor that lights just after it can
  // carry the rocket higher (S7a-b7): when the recording fell after that event and then passed the first
  // peak, the ascent ends at the later one. An ordinary flight never does both, so its window stays.
  const firstPeak = eventTime(['APOGEE']);
  let apogee = firstPeak;
  let before = -Infinity, highest = -Infinity, fell = false;
  if (!recordedApogeeOnly || finite(firstPeak)) series.altitude?.forEach((h, i) => {
    const t = series.time[i];
    if (!finite(h) || !finite(t) || (finite(firstPeak) && t >= stop)) return;
    if (finite(firstPeak)) {
      if (t <= firstPeak) { before = Math.max(before, h); return; }
      if (h < before) fell = true;
      if (!fell || h <= before) return;
    }
    if (h > highest) { highest = h; apogee = t; }
  });
  return { apogee, stop };
}

/** Kernel Mach = air-relative speed / local sound speed. Never use ground velocity.
 * Density and sound speed are full-series outputs from the atmosphere actually flown.
 * Keep gaps as null, including the deployment sample: its AoA may already be stale.
 */
export function loadSeries(series: FlightSeries, events: FlightEvent[]): FlightSeries {
  if (!series['ρ'] || !series['Vs']) return series;
  const { apogee, stop } = ascentWindow(series, events);
  const q = series.time.map((t, i) => {
    const rho = series['ρ']?.[i], sound = series['Vs']?.[i], mach = series.mach[i];
    if (!finite(t) || !finite(apogee) || t < 0 || t > apogee || t >= stop) return null;
    if (!finite(rho) || rho <= 0 || !finite(sound) || sound <= 0 || !finite(mach) || mach < 0) return null;
    const value = 0.5 * rho * (mach * sound) ** 2;
    return finite(value) ? value : null;
  });
  const qAlpha = q.map((value, i) => {
    const alpha = series.aoa[i];
    const product = value != null && finite(alpha) && alpha >= 0 ? value * alpha : null;
    return finite(product) ? product : null;
  });
  return { ...series, dynamicPressure: q, qAlpha };
}

export function flightLoads(result: Pick<FlightResult, 'series' | 'events'>): FlightLoads {
  const s = loadSeries(result.series, result.events);
  const peak = (key: string): LoadPeak | null => {
    let found: LoadPeak | null = null;
    s[key]?.forEach((value, i) => {
      if (!finite(value) || (found && value <= found.value)) return;
      found = { value, time: s.time[i]!, altitude: finite(s.altitude[i]) ? s.altitude[i]! : null,
        mach: finite(s.mach[i]) ? s.mach[i]! : null, aoa: finite(s.aoa[i]) ? s.aoa[i]! : null };
    });
    return found;
  };
  return { maxQ: peak('dynamicPressure'), maxQAlpha: peak('qAlpha') };
}

/** One decoration for Launch, replay, and exports; no mutation of kernel arrays. */
export function withLoadSeries(result: FlightResult): FlightResult {
  return { ...result, series: loadSeries(result.series, result.events),
    ...(result.branches ? { branches: result.branches.map(b => ({ ...b, series: loadSeries(b.series, b.events) })) } : {}) };
}
