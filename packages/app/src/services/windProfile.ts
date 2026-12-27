import { KERNEL_WIND_FROM_RAD, type WindLevel } from '@online-openrocket/engine';
import type { PlaceMethod } from './openMeteo.js';
import { noticeQuantity } from '../prefs/units.js';

export const PAD_GUST_SETTING_LABEL = 'Wind gust setting at pad';

/** AGL metres, m/s, and FROM radians clockwise relative to the surface wind. */
export type RelativeWindLevel = WindLevel & {
  /** Saved only while an edited surface is calm, so zero cannot erase its shape. */
  calmSpeedRatio?: number;
  /** The speed of this level while the pad was calm. Present on every level after a pad wind was entered over a calm
   * pad: a calm pad gives no ratio to scale by, so later pad winds replace the pad level and leave the others alone. */
  calmPadSpeed?: number;
};
export type WindProfileSource =
  | {
    kind: 'open-meteo'; place: string; validUnix: number; surfaceFromDeg: number;
    /**
     * How `place` was chosen. A searched place's name is GeoNames data, owed
     * their credit wherever it is shown — and the profile is shown long after
     * the weather snapshot that knew this is gone (audit 2026-09-30). Absent
     * on a profile saved by v0.144, which did not record it.
     */
    method?: PlaceMethod;
    /** When the forecast was fetched (ISO 8601). Older profiles omit it. */
    retrievedAt?: string;
    /** The source's position to 3 decimals (requestDegrees), independent of the displayed place name. */
    latitudeDeg?: number;
    longitudeDeg?: number;
  }
  | { kind: 'ork' };

/** Every PlaceMethod, as a value the validator can check against — exhaustive by type. */
const PLACE_METHODS: Record<PlaceMethod, true> = { search: true, coordinates: true, device: true };

export interface WindProfileConditions {
  windLevels?: readonly RelativeWindLevel[];
  windProfileSource?: WindProfileSource;
}

/** Preserve precision inside a turn, including an exact zero. */
export function relativeWindDirection(rad: number): number {
  const r = rad % (2 * Math.PI);
  return r > Math.PI ? r - 2 * Math.PI : r <= -Math.PI ? r + 2 * Math.PI : r;
}

/** Register: Winds aloft in the app (Eric's weather item 5). Rotate the
 * surface to the kernel's fixed east wind so Rod aim keeps its pad meaning. */
export function kernelWindProfile(l: WindProfileConditions) {
  return l.windLevels?.length ? {
    windAltitudeReference: 'AGL' as const,
    windLevels: l.windLevels.map((v) => ({ altitude: v.altitude, speed: v.speed,
      direction: KERNEL_WIND_FROM_RAD + v.direction,
      ...(v.standardDeviation !== undefined ? { standardDeviation: v.standardDeviation } : {}) })),
  } : {};
}

export function scaleWindSigma(surfaceSigma: number, speed: number, surfaceSpeed: number): number {
  return surfaceSigma === 0 ? 0 : isCalmWind(surfaceSpeed) ? surfaceSigma : finiteWindScale(surfaceSigma, speed, surfaceSpeed);
}

function finiteWindScale(value: number, numerator: number, denominator: number): number {
  // A ratio may overflow even when the final product is finite.
  for (const result of [value * (numerator / denominator), (value / denominator) * numerator,
    (value * numerator) / denominator]) if (Number.isFinite(result)) return result;
  throw new RangeError('Wind profile scaling would produce a non-finite speed or gust value; the edit was not applied.');
}

/** Vector cancellation leaves roundoff even when opposing winds cancel at the pad. */
export function isCalmWind(speed: number): boolean {
  return Math.abs(speed) < 1e-9;
}

/** The kernel clamps outside the profile and interpolates wind vectors at the pad. */
export function profileSurface(levels: readonly RelativeWindLevel[]) {
  const sorted = [...levels].sort((a, b) => a.altitude - b.altitude);
  const lo = sorted.filter((l) => l.altitude <= 0).pop() ?? sorted[0]!;
  const hi = sorted.find((l) => l.altitude >= 0) ?? sorted[sorted.length - 1]!;
  // A clamped endpoint (including an exact pad row) already has its magnitude
  // and bearing. Rebuilding them with trig loses orientation-dependent low bits.
  if (lo === hi) return { windAverage: lo.speed, windStdDev: lo.standardDeviation ?? 0, direction: lo.direction };
  const gap = hi.altitude - lo.altitude;
  const heightScale = Math.max(Math.abs(lo.altitude), Math.abs(hi.altitude));
  const f = hi.altitude > lo.altitude ? Number.isFinite(gap) ? -lo.altitude / gap
    : (-lo.altitude / heightScale) / (hi.altitude / heightScale - lo.altitude / heightScale) : 0;
  let x = lo.speed * Math.sin(lo.direction) * (1 - f) + hi.speed * Math.sin(hi.direction) * f;
  let y = lo.speed * Math.cos(lo.direction) * (1 - f) + hi.speed * Math.cos(hi.direction) * f;
  let windAverage = Math.hypot(x, y);
  // A convex combination cannot exceed the larger input magnitude. Normalize
  // only on overflow, keeping ordinary profile round trips byte-for-byte.
  if (!Number.isFinite(windAverage)) {
    const scale = Math.max(lo.speed, hi.speed);
    const nx = (lo.speed / scale) * Math.sin(lo.direction) * (1 - f) + (hi.speed / scale) * Math.sin(hi.direction) * f;
    const ny = (lo.speed / scale) * Math.cos(lo.direction) * (1 - f) + (hi.speed / scale) * Math.cos(hi.direction) * f;
    windAverage = Math.min(1, Math.hypot(nx, ny)) * scale;
    x = nx;
    y = ny;
  }
  // Blend the level settings by height. The kernel blends wind vectors, so
  // turning winds can produce smaller gusts than this scalar setting.
  const a = lo.standardDeviation ?? 0, b = hi.standardDeviation ?? 0;
  const sigma = a * (1 - f) + b * f;
  return {
    windAverage,
    windStdDev: Number.isFinite(sigma) ? sigma : a + (b - a) * f,
    direction: isCalmWind(windAverage) ? lo.direction : Math.atan2(x, y),
  };
}

/** A restored/replaced profile must use the surface fields that survive the write. */
export function reconcileProfileSurface<T extends WindProfileConditions & { windAverage: number; windStdDev: number }>(launch: T): T {
  if (!launch.windLevels?.length) return launch;
  const { windAverage, windStdDev } = profileSurface(launch.windLevels);
  const surface = { windAverage, windStdDev };
  // Import samples absolute bearings; restoration samples relative bearings.
  // Roundoff is not a manual edit: preserve saved levels verbatim, including
  // desktop turbulence that need not follow constant intensity.
  for (const key of ['windAverage', 'windStdDev'] as const) {
    if (Math.abs(surface[key] - launch[key]) <= 1e-9 * Math.max(1, Math.abs(surface[key]), Math.abs(launch[key]))) {
      surface[key] = launch[key];
    }
  }
  const unchanged = surface.windAverage === launch.windAverage && surface.windStdDev === launch.windStdDev;
  return unchanged ? launch : editProfileSurface({ ...launch, ...surface }, launch);
}

/** Editing the surface fields keeps the speed ratios and the chosen intensity. */
const MAX_WIND_LEVELS = 500;

function hasCalmSpeedRatios(levels: readonly RelativeWindLevel[]): boolean {
  return levels.every(l => Number.isFinite(l.calmSpeedRatio) && l.calmSpeedRatio! >= 0);
}

function raisedFromCalm(levels: readonly RelativeWindLevel[]): boolean {
  return levels.every(l => Number.isFinite(l.calmPadSpeed) && l.calmPadSpeed! >= 0);
}

/** The level that carries the pad wind: the lowest one, or the pad level put between winds below and above the pad. */
export function isPadLevel(sorted: readonly RelativeWindLevel[], i: number): boolean {
  return sorted[0]!.altitude >= 0 ? i === 0 : sorted[i]!.altitude === 0;
}

export function windProfileNeedsRoomForPad(launch: WindProfileConditions & { windAverage: number }): boolean {
  const levels = launch.windLevels;
  return levels?.length === MAX_WIND_LEVELS && isCalmWind(launch.windAverage)
    && levels.some(l => l.altitude < 0) && levels.every(l => l.altitude !== 0)
    && !hasCalmSpeedRatios(levels);
}

export function editProfileSurface<T extends WindProfileConditions & { windAverage: number; windStdDev: number }>(before: T, after: T): T {
  try { return rescaleProfileSurface(before, after); }
  catch (error) {
    if (error instanceof RangeError) return before;
    throw error;
  }
}

function rescaleProfileSurface<T extends WindProfileConditions & { windAverage: number; windStdDev: number }>(before: T, after: T): T {
  if (!before.windLevels?.length || (before.windAverage === after.windAverage && before.windStdDev === after.windStdDev)) return after;
  const padSpeedChanged = before.windAverage !== after.windAverage;
  const calm = isCalmWind(before.windAverage);
  const retained = calm && hasCalmSpeedRatios(before.windLevels);
  const raised = !calm && raisedFromCalm(before.windLevels);
  const calmAfter = isCalmWind(after.windAverage);
  const levels = [...before.windLevels].sort((a, b) => a.altitude - b.altitude).map((l, i, sorted) => {
    const speed = retained ? l.calmSpeedRatio! * after.windAverage
      : raised ? (isPadLevel(sorted, i) && !calmAfter ? after.windAverage : l.calmPadSpeed!)
      : calm ? (padSpeedChanged && i === 0 && l.altitude >= 0 ? after.windAverage : l.speed)
      : finiteWindScale(l.speed, after.windAverage, before.windAverage);
    const next = { ...l, speed, standardDeviation: scaleWindSigma(after.windStdDev, speed, after.windAverage) };
    // NumField commits each valid keystroke (including the 0 in 0.5).
    // Keep ratios in the profile itself: autosave, receipts and Clear/Undo
    // must retain them even if the field unmounts while the wind is zero.
    if (raised ? calmAfter : !calm || retained || !padSpeedChanged) delete next.calmPadSpeed;
    else if (!raised) next.calmPadSpeed = l.speed;
    if (calmAfter && !raised && (!calm || retained)) {
      next.calmSpeedRatio = retained ? l.calmSpeedRatio : l.speed / before.windAverage;
    } else delete next.calmSpeedRatio;
    return next;
  });
  // A desktop MSL profile can straddle a calm pad with opposing winds.
  // Changing σ must leave those winds alone. Setting a nonzero surface wind
  // needs a pad level; changing a below-ground row would also turn Rod aim.
  if (calm && !retained && padSpeedChanged && levels[0]!.altitude < 0) {
    const aboveAndBelow = levels.filter((l) => l.altitude !== 0);
    aboveAndBelow.push({ altitude: 0, speed: after.windAverage, direction: 0, standardDeviation: after.windStdDev, calmPadSpeed: 0 });
    if (!validWindLevels(aboveAndBelow)) return before;
    return { ...after, windLevels: aboveAndBelow.sort((a, b) => a.altitude - b.altitude) };
  }
  // Below-pad desktop levels may veer: their interpolated speed magnitudes
  // exceed the pad's vector speed. Match the same blended gust setting the
  // surface field and saved runs show.
  const surfaceSigma = profileSurface(levels).windStdDev;
  if (surfaceSigma > 0 && surfaceSigma !== after.windStdDev) {
    for (const l of levels) l.standardDeviation *= after.windStdDev / surfaceSigma;
  }
  // Refuse the edit as a whole: retaining old levels under new surface fields
  // would misstate the wind the kernel receives.
  return validWindLevels(levels) ? { ...after, windLevels: levels } : before;
}

export function validWindProfileSource(x: unknown): x is WindProfileSource {
  if (typeof x !== 'object' || x === null) return false;
  const s = x as WindProfileSource;
  return s.kind === 'ork' || (s.kind === 'open-meteo' && typeof s.place === 'string'
    && Number.isFinite(s.validUnix) && Number.isFinite(s.surfaceFromDeg)
    && ((s.latitudeDeg === undefined && s.longitudeDeg === undefined)
      || (Number.isFinite(s.latitudeDeg) && Math.abs(s.latitudeDeg!) <= 90
        && Number.isFinite(s.longitudeDeg) && Math.abs(s.longitudeDeg!) <= 180))
    && (s.retrievedAt === undefined || typeof s.retrievedAt === 'string')
    && (s.method === undefined || (typeof s.method === 'string' && Object.hasOwn(PLACE_METHODS, s.method))));
}

/** Used for stored weather receipts as well as imported app metadata. */
export function validWindLevels(x: unknown): x is RelativeWindLevel[] {
  if (!Array.isArray(x) || x.length > MAX_WIND_LEVELS) return false;
  const heights = new Set<number>();
  return x.every((v: unknown) => {
    if (typeof v !== 'object' || v === null) return false;
    const l = v as RelativeWindLevel;
    if (![l.altitude, l.speed, l.direction].every((n) => typeof n === 'number' && Number.isFinite(n))
      || l.speed < 0 || (l.standardDeviation !== undefined
        && (!Number.isFinite(l.standardDeviation) || l.standardDeviation < 0))
      || (l.calmSpeedRatio !== undefined && (!Number.isFinite(l.calmSpeedRatio) || l.calmSpeedRatio < 0))
      || (l.calmPadSpeed !== undefined && (!Number.isFinite(l.calmPadSpeed) || l.calmPadSpeed < 0))
      || heights.has(l.altitude)) return false;
    heights.add(l.altitude);
    return true;
  });
}

export function windProfileSummary(levels: readonly RelativeWindLevel[], altitudeUnit = 'm'): string {
  const top = levels.reduce((max, l) => Math.max(max, l.altitude), -Infinity);
  return `${levels.length} levels to ${noticeQuantity('altitude', top, altitudeUnit, { grouped: true })} above ground`;
}

export function windProfileSaveNotes(l: WindProfileConditions, format: '.rkt' | '.CDX1'): string[] {
  return l.windLevels?.length ? [`Winds aloft are not kept in ${format} files.`] : [];
}
