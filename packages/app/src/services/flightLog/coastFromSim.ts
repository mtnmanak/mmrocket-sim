import type { FlightResult } from '@online-openrocket/engine';
import { COAST_SETTLING_S, clamp, collectBins, hasUsableUncertainty, segmentBins, type BinSample, type CoastBin } from './coastMath.js';

export type SimulatedCoastBin = Omit<CoastBin, 'cdaPerMassM2Kg' | 'uncertaintyM2Kg'> & { cdaM2: number };
interface SimSpeed { ms: number; timeS: number }
export interface SimulatedCoast {
  bins: SimulatedCoastBin[];
  coastMassKg: number | null;
  /** Peak air-relative speed through the last ascending coast. */
  topSpeed: SimSpeed | null;
  /** Peak ground-relative speed for comparison with the board. */
  groundTopSpeed: SimSpeed | null;
  coastWindow: { startS: number; endS: number } | null;
}
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function coastFromSim({ series: s, events }: Pick<FlightResult, 'series' | 'events'>): SimulatedCoast {
  // Top-level series and events are the main branch in both staged and
  // unstaged simulations. Use its last burnout before the ascent ends.
  let end = Infinity;
  let start = -Infinity;
  for (const e of events) {
    if (finite(e.time) && ['TUMBLE', 'RECOVERY_DEVICE_DEPLOYMENT', 'APOGEE'].includes(e.type))
      end = Math.min(end, e.time);
  }
  for (const e of events) if (e.type === 'BURNOUT' && finite(e.time) && e.time < end) start = Math.max(start, e.time);
  const climb = s['Vz'];
  const sound = s['Vs'];
  const drag = s['Cda'];
  const area = s['Ar'];
  let topSpeed: SimSpeed | null = null;
  let groundTopSpeed: SimSpeed | null = null;
  for (let i = 0; i < s.time.length; i++) {
    const t = s.time[i];
    if (!finite(t) || t < 0 || t >= end || !finite(climb?.[i]) || climb[i]! <= 0) continue;
    const c = sound?.[i];
    const mach = s.mach[i];
    const ground = s.velocity[i];
    if (finite(c) && finite(mach) && c > 0 && mach >= 0) {
      const ms = c * mach;
      if (!topSpeed || ms > topSpeed.ms) topSpeed = { ms, timeS: t };
    }
    if (finite(ground) && ground >= 0 && (!groundTopSpeed || ground > groundTopSpeed.ms))
      groundTopSpeed = { ms: ground, timeS: t };
  }
  if (!finite(start) || !finite(end) || !climb || !drag || !area)
    return { bins: [], coastWindow: null, coastMassKg: null, topSpeed, groundTopSpeed };
  let deepest = start;
  let peakDeceleration = -Infinity;
  let coastMassKg: number | null = null;
  for (let i = 0; i < s.time.length; i++) {
    const time = s.time[i], force = s.drag[i], mass = s.mass[i], thrust = s.thrust[i];
    if (!finite(time) || time < start || time >= Math.min(end, start + 3)
      || !finite(force) || !finite(mass) || mass <= 0 || !finite(thrust)) continue;
    const deceleration = (force - thrust) / mass;
    if (deceleration > peakDeceleration) { deepest = time; peakDeceleration = deceleration; }
    if (thrust <= 0) coastMassKg ??= mass;
  }
  start = deepest + COAST_SETTLING_S;
  const bins = collectBins(receive => {
    for (let i = 1; i < s.time.length; i++) {
      const a = s.time[i - 1], b = s.time[i];
      if (!finite(a) || !finite(b) || a < start - 1e-9 || b >= end) continue;
      const dt = b - a;
      if (dt <= 0) continue;
      const row = (j: number): BinSample | null => {
        const v = climb[j], c = drag[j], ar = area[j], m = s.mass[j], mach = s.mach[j], thrust = s.thrust[j];
        if (!finite(v) || v <= 0 || !finite(c) || c < 0 || !finite(ar) || ar <= 0 || !finite(m) || m <= 0
          || !finite(mach) || !finite(thrust) || thrust > 0) return null;
        return { mach, value: c * ar, uncertainty: 0, seconds: dt };
      };
      const from = row(i - 1), to = row(i);
      if (!from || !to) continue;
      segmentBins(from, to, dt, receive);
    }
  });
  return { bins: bins.map(({ value, mach, machLow, machHigh, seconds }) =>
    ({ cdaM2: value, mach, machLow, machHigh, seconds })), coastMassKg,
    coastWindow: { startS: start, endS: end }, topSpeed, groundTopSpeed };
}

export function compareCoastBins(measured: readonly CoastBin[], simulated: readonly SimulatedCoastBin[], measuredMassKg: number) {
  const sim = new Map(simulated.map(b => [b.machLow, b]));
  const pairs = measured.flatMap(b => {
    const model = sim.get(b.machLow);
    if (!model || model.machHigh !== b.machHigh || !(model.cdaM2 > 0) || !(b.cdaPerMassM2Kg > 0)
      || !(measuredMassKg > 0) || !hasUsableUncertainty(b)) return [];
    const scale = measuredMassKg / model.cdaM2;
    const ratio = b.cdaPerMassM2Kg * scale;
    const uncertainty = b.uncertaintyM2Kg * scale;
    const weight = Math.min(b.seconds, model.seconds);
    if (!Number.isFinite(ratio + uncertainty) || !Number.isFinite(weight) || weight <= 0) return [];
    return [{ machLow: b.machLow, machHigh: b.machHigh, ratio, uncertainty, seconds: weight }];
  });
  const total = pairs.reduce((sum, p) => sum + p.seconds, 0);
  return {
    pairs,
    weightedMean: total > 0 ? {
      ratio: pairs.reduce((sum, p) => sum + p.ratio * (p.seconds / total), 0),
      // Air, mounting and speed contribute across bins. Use the fully
      // correlated bound rather than treating each bin as a new experiment.
      uncertainty: pairs.reduce((sum, p) => sum + p.uncertainty * clamp(p.seconds / total, 0, 1), 0),
    } : null,
  };
}
