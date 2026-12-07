import { MAX_EVENT_ALTITUDE_M } from '../tree/schema.js';

/** N007/N010: personal advice only. SI inputs never reach the simulator. */
export interface FlightAdvisories {
  maxAirspeedMs?: number;
  maxMach?: number;
  armingAltitudeM?: number;
  armingCautionBandM?: number;
}

// Leave headroom for conversion to km/h, the largest velocity multiplier.
const MAX_CRITERIA_VELOCITY_MS = Number.MAX_VALUE / 4;
export const FLIGHT_ADVISORY_MAX: Record<keyof FlightAdvisories, number> = {
  maxAirspeedMs: MAX_CRITERIA_VELOCITY_MS,
  maxMach: Number.MAX_VALUE,
  armingAltitudeM: MAX_EVENT_ALTITUDE_M,
  armingCautionBandM: MAX_EVENT_ALTITUDE_M,
};

export function normalizeFlightAdvisories(value: unknown): FlightAdvisories | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  const out: FlightAdvisories = {};
  for (const key of ['maxAirspeedMs', 'maxMach', 'armingAltitudeM', 'armingCautionBandM'] as const) {
    const v = input[key];
    const min = key === 'maxAirspeedMs' || key === 'maxMach' ? Number.MIN_VALUE : 0;
    if (typeof v === 'number' && Number.isFinite(v) && v >= min) out[key] = Math.min(v, FLIGHT_ADVISORY_MAX[key]);
  }
  return Object.keys(out).length ? out : undefined;
}
