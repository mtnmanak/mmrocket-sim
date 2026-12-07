/** N007/N010: personal advice only. SI inputs never reach the simulator. */
export interface FlightAdvisories {
  maxAirspeedMs?: number;
  maxMach?: number;
  armingAltitudeM?: number;
  armingCautionBandM?: number;
}

/** Generous input limits in SI, well above hobby flight conditions. */
export const FLIGHT_ADVISORY_MAX: Record<keyof FlightAdvisories, number> = {
  maxAirspeedMs: 20_000,
  maxMach: 100,
  armingAltitudeM: 1_000_000,
  armingCautionBandM: 1_000_000,
};

/**
 * `recorded`: a saved flight's own limits — any finite value is what that
 * flight was judged against, so the editing caps (FLIGHT_ADVISORY_MAX) apply
 * only to preferences (review of the W3C merge).
 */
export function normalizeFlightAdvisories(value: unknown, { recorded = false }: { recorded?: boolean } = {}): FlightAdvisories | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  const out: FlightAdvisories = {};
  for (const key of ['maxAirspeedMs', 'maxMach', 'armingAltitudeM', 'armingCautionBandM'] as const) {
    const v = input[key];
    const min = key === 'maxAirspeedMs' || key === 'maxMach' ? Number.MIN_VALUE : 0;
    if (typeof v === 'number' && Number.isFinite(v) && v >= min && (recorded || v <= FLIGHT_ADVISORY_MAX[key])) out[key] = v;
  }
  return Object.keys(out).length ? out : undefined;
}
