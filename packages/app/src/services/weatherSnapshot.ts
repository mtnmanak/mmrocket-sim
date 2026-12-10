import { DEFAULT_CONDITIONS, validStoredLaunchNumber, type LaunchConditions } from './launchConditions.js';
import { padAir } from './atmosphere.js';
import { parseCoordinates, type Endpoint, type PlaceMethod } from './openMeteo.js';
import { editProfileSurface, reconcileProfileSurface, validWindLevels, validWindProfileSource, type WindProfileConditions, type WindProfileSource } from './windProfile.js';

/**
 * WHERE THE LAUNCH CONDITIONS' WEATHER CAME FROM (weather build, step 3).
 *
 * Applying a forecast writes ordinary launch conditions — they fly, save and
 * share exactly as typed ones do, and fly offline. What this module keeps
 * BESIDE them is the provenance: what was fetched, for where and when, what
 * was applied, and what each applied field held before. That is what lets the
 * panel say "forecast" or "edited — forecast said 22.9 °C" per field, offer
 * Undo, notice that the Site altitude moved out from under an applied
 * temperature and pressure, and (step 4) offer a gust-based σ.
 *
 * It is SESSION state, not design state: it is not in `designFingerprint`,
 * `conditionsKeyOf`, the .ork or a share link — where a number came from is
 * not physics, and a file handed to someone else carries the numbers, not the
 * story. The profile's own source marker travels with its levels; this richer
 * Apply/Undo receipt does not. It is cleared when an opened design brings launch conditions of its
 * own (App.applyImported).
 *
 * Everything here is pure; App owns the state.
 */

/** The launch fields Apply may write — and the only ones. Wind gusts σ is NEVER among them. */
export const APPLY_KEYS = [
  'temperatureC', 'pressureHPa', 'windAverage', 'launchAltitudeM', 'latitudeDeg', 'longitudeDeg',
] as const;
export type ApplyKey = (typeof APPLY_KEYS)[number];
const AIR_KEYS = ['temperatureC', 'pressureHPa'] as const;
type AirKey = (typeof AIR_KEYS)[number];
type AirOrigin = { value: number; forAltitudeM: number; endpoint: Endpoint; source?: WeatherSource };
type AirReadings = Partial<Record<AirKey, AirOrigin>>;

/** One Apply's write: ticked scalar fields and the optional profile. Empty levels clear it. */
export type WeatherPatch = Partial<Record<ApplyKey, number>> & WindProfileConditions;

/** The credit Open-Meteo's CC BY 4.0 licence asks for, shown wherever its numbers are. */
export const WEATHER_CREDIT = {
  source: { text: 'Weather data by Open-Meteo.com', href: 'https://open-meteo.com/' },
  licence: { text: 'CC BY 4.0', href: 'https://creativecommons.org/licenses/by/4.0/' },
  places: { text: 'GeoNames', href: 'https://www.geonames.org/' },
} as const;

interface SigmaEstimateOrigin {
  endpoint: Endpoint;
  windSpeedMs: number;
  windGustMs: number;
}

interface WeatherSource {
  v: 1;
  provider: 'open-meteo';
  endpoint: Endpoint;
  model: 'best_match';
  place: {
    label: string;
    latitudeDeg: number;
    longitudeDeg: number;
    method: PlaceMethod;
    countryCode?: string;
    accuracyM?: number;
    townCentre?: boolean;
  };
  /** The grid cell that answered — context, never applied. */
  grid: { latitudeDeg: number | null; longitudeDeg: number | null };
  /** The terrain model's ground height at the place (m), when it could be had. */
  demElevationM: number | null;
  /** The CLAMPED site altitude the applied temperature and pressure belong to (m). */
  forAltitudeM: number;
  /** The site's IANA zone — the valid time is shown in it. */
  timezone: string;
  /** The hour the forecast is for (unix s). */
  validUnix: number;
  /** When it was fetched (ISO 8601). */
  retrievedAt: string;
  /** What Open-Meteo said for that hour, whether or not it was applied. */
  fetched: {
    temperatureC: number | null;
    pressureHPa: number | null;
    windSpeedMs: number | null;
    windGustMs: number | null;
    windFromDeg: number | null;
  };
}

export interface WeatherSnapshot extends WeatherSource {
  /** What Apply wrote. Never σ. */
  applied: WeatherPatch;
  /**
   * What those fields held before Apply — a key the launch did not have (a
   * longitude on a design from before the field) is absent here too, so Undo
   * restores the absence, not a null.
   */
  before: Partial<Record<ApplyKey, number | null>> & WindProfileConditions;
  /** Earlier Apply values that this Apply left in place. */
  retainedAir?: AirReadings;
  /** Earlier Apply values this Apply replaced and Undo may restore. */
  beforeAir?: AirReadings;
  /**
   * Wind gusts σ as the GUST CHIP wrote it from this record, and what σ held
   * just before that click — absent until the chip is clicked. Apply never
   * writes σ; the chip's click is a separate, later write, and this is its
   * receipt, so the strip's Undo can take back a σ that came from this
   * weather along with the fields Apply wrote (review of 2026-09-23: Undo
   * cleared the chip's explanation and left the forecast-derived σ in the box
   * with nothing saying where it came from). Dismiss keeps it, as it keeps
   * every value.
   */
  sigmaEstimate?: { applied: number; before: number; origin?: SigmaEstimateOrigin };
}

/** Two stored values the same for provenance purposes: equal, or equal to float noise. */
function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a !== 'number' || typeof b !== 'number') return a === b;
  return a === b || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
}

/**
 * The launch conditions with an Apply's scalar fields written — only the APPLY_KEYS,
 * only finite numbers, so a stray `windStdDev` or an `undefined` in the patch
 * cannot reach state. A profile is checked separately. Every other field keeps its value (the same object
 * reference where nothing changes). Apply goes through this inside App's
 * functional `setLaunch` updater, so a field edited while the dialog was open
 * is not overwritten from a stale copy.
 */
export function applyProposal(launch: LaunchConditions, patch: WeatherPatch): LaunchConditions {
  const write: Partial<Record<ApplyKey, number>> = {};
  for (const k of APPLY_KEYS) {
    const v = (patch as Record<string, unknown>)[k];
    if (typeof v === 'number' && Number.isFinite(v)) write[k] = v;
  }
  const next = Object.keys(write).length === 0 ? launch : { ...launch, ...write };
  if (!validWindLevels(patch.windLevels)) return editProfileSurface(launch, next);
  const withProfile = { ...next, windLevels: patch.windLevels.map((l) => ({ ...l })) };
  delete withProfile.windProfileSource;
  if (patch.windLevels.length && validWindProfileSource(patch.windProfileSource)) withProfile.windProfileSource = { ...patch.windProfileSource };
  return reconcileProfileSurface(withProfile);
}

/** The fields a patch will write, as they stand now — the snapshot's `before`. */
export function beforeOf(launch: LaunchConditions, patch: WeatherPatch): WeatherSnapshot['before'] {
  const out: WeatherSnapshot['before'] = {};
  if (patch.windLevels !== undefined) {
    out.windLevels = launch.windLevels?.map((l) => ({ ...l })) ?? [];
    if (launch.windProfileSource) out.windProfileSource = { ...launch.windProfileSource };
  }
  for (const k of APPLY_KEYS) {
    if (!(k in patch) || (k === 'longitudeDeg' && !Object.hasOwn(launch, k))) continue;
    const v = Object.hasOwn(launch, k) ? launch[k] : DEFAULT_CONDITIONS[k];
    out[k] = typeof v === 'number' ? v : null;
  }
  return out;
}

/**
 * Undo an Apply: each applied field goes back to what it held before — but
 * ONLY where it still holds the applied value. A field edited by hand since is
 * the user's newer decision and is left alone. Wind gusts σ goes back the same
 * way when the gust chip set it from this record (`sigmaEstimate`). An edited
 * profile keeps both surface fields; a restored profile follows surviving edits.
 */
export function undoApply(launch: LaunchConditions,
    snap: Pick<WeatherSnapshot, 'applied' | 'before' | 'sigmaEstimate'>): LaunchConditions {
  let next: LaunchConditions | null = null;
  const restoreProfile = snap.applied.windLevels !== undefined
    && JSON.stringify(launch.windLevels ?? []) === JSON.stringify(snap.applied.windLevels);
  // A manually edited profile and its surface controls are one decision.
  // Restoring either scalar alone would display weather the kernel never flies.
  const keepProfileSurface = !!launch.windLevels?.length && !restoreProfile
    && snap.applied.windLevels !== undefined;
  for (const k of APPLY_KEYS) {
    if (k === 'windAverage' && keepProfileSurface) continue;
    if (!(k in snap.applied) || !sameValue(launch[k], snap.applied[k])) continue;
    next ??= { ...launch };
    const rec = next as unknown as Record<string, unknown>;
    if (Object.hasOwn(snap.before, k)) rec[k] = snap.before[k];
    else delete rec[k];
  }
  const sigma = snap.sigmaEstimate;
  if (restoreProfile) {
    next = { ...(next ?? launch) };
    delete next.windLevels;
    delete next.windProfileSource;
    if (snap.before.windLevels?.length) next.windLevels = snap.before.windLevels.map((l) => ({ ...l }));
    if (snap.before.windProfileSource) next.windProfileSource = { ...snap.before.windProfileSource };
  }
  if (!keepProfileSurface && sigma && sameValue(launch.windStdDev, sigma.applied)) {
    next = { ...(next ?? launch), windStdDev: sigma.before };
  }
  if (!next) return launch;
  return restoreProfile ? reconcileProfileSurface(next) : editProfileSurface(launch, next);
}

/** The record after the gust chip writes `sigmaMs` over a σ of `beforeMs`: its receipt, for Undo. */
export function withSigmaEstimate(snap: WeatherSnapshot, sigmaMs: number, beforeMs: number, launch?: LaunchConditions): WeatherSnapshot {
  const applied = launch && snap.applied.windLevels
    && JSON.stringify(launch.windLevels) === JSON.stringify(snap.applied.windLevels)
    ? { ...snap.applied, windLevels: editProfileSurface(launch, { ...launch, windStdDev: sigmaMs }).windLevels }
    : snap.applied;
  const { windSpeedMs, windGustMs } = snap.fetched;
  const origin = windSpeedMs === null || windGustMs === null ? undefined : { endpoint: snap.endpoint, windSpeedMs, windGustMs };
  const carried = snap.sigmaEstimate;
  const before = carried && sameValue(beforeMs, sigmaMs) && sameValue(beforeMs, carried.applied) ? carried.before : beforeMs;
  return { ...snap, applied, sigmaEstimate: { applied: sigmaMs, before, ...(origin ? { origin } : {}) } };
}

/** Legacy receipts still support Undo, but lack a verified source and wind pair. */
export function sigmaEstimateForWeather(snap: WeatherSnapshot | null | undefined): number | undefined {
  const estimate = snap?.sigmaEstimate;
  const origin = estimate?.origin;
  if (estimate && origin && origin.endpoint === snap?.endpoint && origin.windSpeedMs === snap.fetched.windSpeedMs
    && origin.windGustMs === snap.fetched.windGustMs) return estimate.applied;
  return undefined;
}

/**
 * A second Apply replaces the weather record, and the record is where Undo
 * finds what Wind gusts σ held before the gust chip set it. Without this, a
 * Fetch again or any second Apply after taking the estimate left σ at the
 * estimate on Undo, with nothing on screen saying where it came from (claim
 * check of the v0.140 notes, 2026-09-23). So the new record inherits the old
 * one's estimate while σ still holds exactly the estimated value; once the
 * user has changed σ, it is theirs and nothing is carried.
 */
export function carrySigmaEstimate(prev: WeatherSnapshot | null, next: WeatherSnapshot,
    launch: Pick<LaunchConditions, 'windStdDev'>): WeatherSnapshot {
  const est = prev?.sigmaEstimate;
  if (!est || next.sigmaEstimate || !sameValue(launch.windStdDev, est.applied)) return next;
  return { ...next, sigmaEstimate: est };
}

function airOrigin(snap: WeatherSnapshot, key: AirKey): AirOrigin | undefined {
  const value = snap.applied[key];
  return value === undefined ? snap.retainedAir?.[key]
    : { value, forAltitudeM: snap.forAltitudeM, endpoint: snap.endpoint };
}

/** Matching readings to list separately when an earlier fetch still supplies the launch. */
export function weatherReceiptOrigins(launch: LaunchConditions, snap: WeatherSnapshot) {
  const sourceOf = (key: AirKey) => {
    const origin = airOrigin(snap, key);
    if (!origin || !sameValue(launch[key], origin.value)) return undefined;
    return snap.applied[key] === undefined ? origin.source : snap;
  };
  const temperature = sourceOf('temperatureC');
  const pressure = sourceOf('pressureHPa');
  const sourceKey = (source: WeatherSource) => JSON.stringify([
    source.endpoint, source.forAltitudeM, source.validUnix, source.retrievedAt,
    source.place.latitudeDeg, source.place.longitudeDeg, source.place.method,
  ]);
  const currentKey = sourceKey(snap);
  const origins = new Set([temperature, pressure].filter(source => source !== undefined).map(sourceKey));
  const profile = launch.windLevels?.length ? launch.windProfileSource : undefined;
  const appliedProfile = snap.applied.windProfileSource;
  // A surface edit can rescale the levels without changing their source.
  const sameProfileSource = profile?.kind === 'open-meteo' && appliedProfile?.kind === 'open-meteo'
    && profile.place === appliedProfile.place && profile.validUnix === appliedProfile.validUnix
    && profile.method === appliedProfile.method && profile.surfaceFromDeg === appliedProfile.surfaceFromDeg
    && (profile.retrievedAt === undefined || profile.retrievedAt === appliedProfile.retrievedAt);
  // The receipt that applied the profile may have been replaced or consumed by Undo.
  const profileSharesAirSource = profile?.kind === 'open-meteo' && [temperature, pressure].some(source =>
    source?.endpoint === 'forecast' && profile.place === source.place.label && profile.validUnix === source.validUnix
    && (profile.retrievedAt === undefined || profile.retrievedAt === source.retrievedAt)
    && (profile.method === undefined || profile.method === source.place.method)
    && profile.surfaceFromDeg === source.fetched.windFromDeg);
  const aloft = sameProfileSource || profileSharesAirSource ? undefined : profile;
  if (!aloft && (!origins.size || (origins.size === 1 && origins.has(currentKey)))) return null;
  const estimatedSigma = sigmaEstimateForWeather(snap);
  const suppliesOtherFields = APPLY_KEYS.some(key => key !== 'temperatureC' && key !== 'pressureHPa'
    && snap.applied[key] !== undefined && sameValue(launch[key], snap.applied[key]))
    || sameProfileSource
    || (!profile && snap.applied.windLevels?.length && JSON.stringify(launch.windLevels) === JSON.stringify(snap.applied.windLevels))
    || (estimatedSigma !== undefined && sameValue(launch.windStdDev, estimatedSigma));
  const other = suppliesOtherFields && !origins.has(currentKey) ? snap : undefined;
  if (other) origins.add(currentKey);
  return { temperature, pressure, other, aloft, mixed: origins.size + (aloft ? 1 : 0) > 1 };
}

/** A dialog can reuse a place and hour when the receipt points to one fetch. */
export function weatherDialogSource(launch: LaunchConditions, snap: WeatherSnapshot) {
  const origins = weatherReceiptOrigins(launch, snap);
  return origins?.mixed || origins?.aloft ? null : origins?.temperature ?? origins?.pressure ?? snap;
}

export function weatherPlaceUsesGeoNames(place: { label?: unknown; method?: unknown } | null | undefined): boolean {
  return place?.method === 'search' && typeof place.label === 'string' && !!place.label.trim();
}

/** v0.144 profiles did not record the selection method. */
export function windProfileUsesGeoNames(source: WindProfileSource | undefined): boolean {
  return source?.kind === 'open-meteo' && typeof source.place === 'string' && !!source.place.trim()
    && (source.method === undefined ? parseCoordinates(source.place)?.ok !== true : source.method === 'search');
}

/** A bundle carries the current receipt and both sets of earlier readings. */
export function weatherUsesGeoNames(snap: WeatherSnapshot): boolean {
  return weatherPlaceUsesGeoNames(snap.place) || AIR_KEYS.some(key =>
    weatherPlaceUsesGeoNames(snap.retainedAir?.[key]?.source?.place) || weatherPlaceUsesGeoNames(snap.beforeAir?.[key]?.source?.place));
}

export function carryWeatherProvenance(prev: WeatherSnapshot | null, next: WeatherSnapshot,
    launch: Pick<LaunchConditions, 'windStdDev' | AirKey>): WeatherSnapshot {
  const receipt = carrySigmaEstimate(prev, next, launch);
  if (!prev) return receipt;
  const { applied, before: _before, retainedAir: _retainedAir, beforeAir: _beforeAir, sigmaEstimate: _sigmaEstimate, ...source } = prev;
  const retainedAir: AirReadings = {};
  const beforeAir: AirReadings = {};
  for (const key of AIR_KEYS) {
    const origin = airOrigin(prev, key);
    if (!origin || !sameValue(launch[key], origin.value)) continue;
    const origins = next.applied[key] === undefined ? retainedAir : beforeAir;
    origins[key] = applied[key] === undefined ? origin : { ...origin, source };
  }
  return { ...receipt,
    ...(Object.keys(retainedAir).length > 0 ? { retainedAir } : {}),
    ...(Object.keys(beforeAir).length > 0 ? { beforeAir } : {}),
  };
}

/** Undo consumes its receipt, but earlier weather still in use keeps its origin. */
export function weatherAfterUndo(launch: LaunchConditions, snap: WeatherSnapshot): WeatherSnapshot | null {
  const restored = undoApply(launch, snap);
  const retainedAir: AirReadings = {};
  let source: WeatherSource | undefined;
  for (const key of AIR_KEYS) {
    const origin = snap.applied[key] === undefined ? snap.retainedAir?.[key]
      : sameValue(launch[key], snap.applied[key]) ? snap.beforeAir?.[key] : undefined;
    if (!origin || !sameValue(restored[key], origin.value)) continue;
    retainedAir[key] = origin;
    if (origin.source && (!source || origin.source.retrievedAt > source.retrievedAt)) source = origin.source;
  }
  return source ? { ...source, applied: {}, before: {}, retainedAir } : null;
}

/**
 * The applied temperature and pressure belong to one site altitude; this says
 * when the Site altitude has moved away from it while either still holds its
 * applied value — they are then that altitude's air flown at another pad.
 * Null when there is nothing to say.
 */
export function staleness(launch: LaunchConditions, snap: WeatherSnapshot, key?: AirKey): { forAltitudeM: number; nowAltitudeM: number } | null {
  const now = padAir(launch).altitudeM;
  for (const field of key ? [key] : AIR_KEYS) {
    const origin = airOrigin(snap, field);
    if (origin && Math.abs(now - origin.forAltitudeM) >= 1e-6 && sameValue(launch[field], origin.value)) {
      return { forAltitudeM: origin.forAltitudeM, nowAltitudeM: now };
    }
  }
  return null;
}

/** What one field says about where its number came from, or null for a field the forecast did not set. */
export type FieldProvenance = { kind: 'forecast' } | { kind: 'edited'; said: number };

export function fieldProvenance(launch: LaunchConditions, snap: WeatherSnapshot | null, key: ApplyKey): FieldProvenance | null {
  const said = snap?.applied[key] ?? ((key === 'temperatureC' || key === 'pressureHPa') ? snap?.retainedAir?.[key]?.value : undefined);
  if (said === undefined) return null;
  return sameValue(launch[key], said) ? { kind: 'forecast' } : { kind: 'edited', said };
}

// -------------------------------------------------------------- validation

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
/**
 * A finite number, null, or undefined for anything else (a string, NaN, a
 * missing key), which validWeatherSnapshot reads as a malformed record and
 * drops. Three states, where openMeteo.ts's finiteOrNull has two (anything not
 * finite is null there): named apart, so a call copied from one file to the
 * other cannot quietly accept what this one refuses.
 */
const finiteNullOrInvalid = (x: unknown): number | null | undefined => (x === null ? null : finite(x) ? x : undefined);

function validWeatherSource(x: unknown): WeatherSource | null {
  if (!isObj(x) || x['v'] !== 1 || x['provider'] !== 'open-meteo' || x['model'] !== 'best_match') return null;
  if (x['endpoint'] !== 'forecast' && x['endpoint'] !== 'archive') return null;
  const p = x['place'];
  if (!isObj(p) || typeof p['label'] !== 'string' || !finite(p['latitudeDeg']) || !finite(p['longitudeDeg'])) return null;
  if (p['method'] !== 'search' && p['method'] !== 'coordinates' && p['method'] !== 'device') return null;
  const g = x['grid'];
  if (!isObj(g)) return null;
  const gLat = finiteNullOrInvalid(g['latitudeDeg']);
  const gLon = finiteNullOrInvalid(g['longitudeDeg']);
  const dem = finiteNullOrInvalid(x['demElevationM']);
  if (gLat === undefined || gLon === undefined || dem === undefined) return null;
  if (!finite(x['forAltitudeM']) || typeof x['timezone'] !== 'string' || !finite(x['validUnix']) || typeof x['retrievedAt'] !== 'string') return null;
  // Finite is not enough: an hour the strip is to name must be one a Date can
  // hold (±8.64e12 s), or the strip has no time to show for it.
  if (!Number.isFinite(new Date(x['validUnix'] * 1000).getTime())) return null;
  const f = x['fetched'];
  if (!isObj(f)) return null;
  const fetched = {
    temperatureC: finiteNullOrInvalid(f['temperatureC']), pressureHPa: finiteNullOrInvalid(f['pressureHPa']),
    windSpeedMs: finiteNullOrInvalid(f['windSpeedMs']), windGustMs: finiteNullOrInvalid(f['windGustMs']), windFromDeg: finiteNullOrInvalid(f['windFromDeg']),
  };
  if (Object.values(fetched).some((v) => v === undefined)) return null;
  return {
    v: 1, provider: 'open-meteo', endpoint: x['endpoint'], model: 'best_match',
    place: {
      label: p['label'], latitudeDeg: p['latitudeDeg'], longitudeDeg: p['longitudeDeg'], method: p['method'],
      ...(typeof p['countryCode'] === 'string' ? { countryCode: p['countryCode'] } : {}),
      ...(finite(p['accuracyM']) ? { accuracyM: p['accuracyM'] } : {}),
      ...(p['townCentre'] === true ? { townCentre: true } : {}),
    },
    grid: { latitudeDeg: gLat, longitudeDeg: gLon },
    demElevationM: dem,
    forAltitudeM: x['forAltitudeM'],
    timezone: x['timezone'],
    validUnix: x['validUnix'],
    retrievedAt: x['retrievedAt'],
    fetched: fetched as WeatherSnapshot['fetched'],
  };
}

/**
 * A stored snapshot, checked — or null, and the caller drops it. The session
 * is localStorage, which anything can have written; a malformed provenance
 * record must not be able to put a wrong "forecast said" beside a field, and
 * dropping it loses nothing that flies.
 */
export function validWeatherSnapshot(x: unknown): WeatherSnapshot | null {
  const source = validWeatherSource(x);
  if (!source || !isObj(x) || !isObj(x['applied']) || !isObj(x['before'])) return null;
  const applied: WeatherPatch = {};
  for (const [k, v] of Object.entries(x['applied'])) {
    if (k === 'windLevels' || k === 'windProfileSource') continue;
    if (!(APPLY_KEYS as readonly string[]).includes(k) || !validStoredLaunchNumber(k, v)) return null;
    applied[k as ApplyKey] = v;
  }
  const before: WeatherSnapshot['before'] = {};
  for (const [k, v] of Object.entries(x['before'])) {
    if (k === 'windLevels' || k === 'windProfileSource') continue;
    const n = finiteNullOrInvalid(v);
    if (!(APPLY_KEYS as readonly string[]).includes(k) || n === undefined
      || (n === null ? !['temperatureC', 'pressureHPa', 'longitudeDeg'].includes(k) : !validStoredLaunchNumber(k, n))) return null;
    before[k as ApplyKey] = n;
  }
  for (const key of APPLY_KEYS) {
    // Older receipts omitted atmosphere fields that were absent before Apply.
    // Undo restores that absence (automatic air), just as it does longitude.
    if (key in applied && !['temperatureC', 'pressureHPa', 'longitudeDeg'].includes(key) && !(key in before)) return null;
  }
  for (const [input, output] of [[x['applied'], applied], [x['before'], before]] as const) {
    if ('windLevels' in input) {
      if (!validWindLevels(input['windLevels'])) return null;
      output.windLevels = input['windLevels'].map((l) => ({ ...l }));
    }
    if ('windProfileSource' in input) {
      if (!output.windLevels?.length || !validWindProfileSource(input['windProfileSource'])) return null;
      output.windProfileSource = { ...input['windProfileSource'] };
    }
  }
  // Optional; when present, two non-negative finite speeds, or the record goes
  // — a malformed receipt must not let Undo write a σ nobody had.
  const s = x['sigmaEstimate'];
  if (s !== undefined && (!isObj(s) || !finite(s['applied']) || !finite(s['before'])
    || s['applied'] < 0 || s['before'] < 0)) return null;
  const origin = isObj(s) ? s['origin'] : undefined;
  const knownOrigin = isObj(origin) && (origin['endpoint'] === 'forecast' || origin['endpoint'] === 'archive')
    && finite(origin['windSpeedMs']) && finite(origin['windGustMs'])
    ? { endpoint: origin['endpoint'], windSpeedMs: origin['windSpeedMs'], windGustMs: origin['windGustMs'] } satisfies SigmaEstimateOrigin
    : undefined;
  const readAir = (input: unknown, overwritten: boolean): AirReadings => {
    const air: AirReadings = {};
    if (!isObj(input)) return air;
    for (const key of AIR_KEYS) {
      const item = input[key];
      if ((applied[key] !== undefined) !== overwritten || !isObj(item) || !validStoredLaunchNumber(key, item['value'])
        || !finite(item['forAltitudeM']) || (item['endpoint'] !== 'forecast' && item['endpoint'] !== 'archive')) continue;
      const originSource = validWeatherSource(item['source']);
      air[key] = { value: item['value'], forAltitudeM: item['forAltitudeM'], endpoint: item['endpoint'],
        ...(originSource?.endpoint === item['endpoint'] && originSource.forAltitudeM === item['forAltitudeM'] ? { source: originSource } : {}) };
    }
    return air;
  };
  const retainedAir = readAir(x['retainedAir'], false);
  const beforeAir = readAir(x['beforeAir'], true);
  return {
    ...source, applied, before,
    ...(Object.keys(retainedAir).length > 0 ? { retainedAir } : {}),
    ...(Object.keys(beforeAir).length > 0 ? { beforeAir } : {}),
    ...(isObj(s) ? { sigmaEstimate: { applied: s['applied'] as number, before: s['before'] as number,
      ...(knownOrigin ? { origin: knownOrigin } : {}) } } : {}),
  };
}
