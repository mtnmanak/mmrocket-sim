import { INITIAL_UNITS, noticeEqual, noticeNumber, noticeComparison, type UnitSelection } from '../prefs/units.js';
import { NETWORK_HOSTS, getJsonCapped, NetError, type NetErrorKind } from './net.js';
import { coordinatesLabel } from './coordinates.js';
import { ISA_RADIUS_M } from './atmosphere.js';
export { coordinatesLabel } from './coordinates.js';

/**
 * OPEN-METEO — one hour's weather for one place (weather build, step 3).
 *
 * Pure functions (URLs, parsers, the date window, the hour list, coordinate
 * parsing) plus thin fetchers that take a `fetchImpl`, so no test ever touches
 * the network: every parser here is exercised against captured answers in
 * `__fixtures__/open-meteo/`. Nothing in this module knows the launch panel;
 * `weatherProposal.ts` turns an answer into rows to review, and nothing is
 * written anywhere until the user presses Apply.
 *
 * THE FREE TIER, ON PURPOSE. The owner ruled it usable (2026-09-21):
 * mountainmanrockets.com sells nothing and is non-profit. No API key, no proxy,
 * no paid endpoint. Their data is CC BY 4.0 and the credit line ships
 * wherever their numbers are shown (the weather dialog, the Launch panel's
 * strip, the Fly screen).
 *
 * What is asked for, and what never is:
 *  - `surface_pressure` — STATION pressure at the elevation asked about. NEVER
 *    `pressure_msl`: the sea-level-reduced figure is exactly the number the
 *    Station pressure field's help warns against (15 % dense at 3,900 ft).
 *  - A weather request always sends an ELEVATION. Without it Open-Meteo answers for its own
 *    terrain model's height of the grid cell, and with the Site altitude at
 *    its default 0 the app would fly sea-level air at a high pad (1005.6
 *    against 878.1 hPa at Black Rock, 14.5 % too dense). See
 *    `requestElevations`.
 *  - `timeformat=unixtime` with `timezone=auto`, and the local labels made
 *    here with `Intl`. The answer's `utc_offset_seconds` is TODAY's offset
 *    stamped onto every hour, even across a DST change, so it is never read.
 *  - `wind_speed_unit=ms`, and the units every answer states are CHECKED
 *    (`HOURLY_UNITS`): a km/h answer read as m/s is 3.6x the wind, and nothing
 *    downstream could tell.
 *  - Weather uses one explicit date window. The separate site time zone lookup
 *    requests only metadata and uses no date or elevation from the design.
 */

export const FORECAST_API = 'https://api.open-meteo.com/v1/forecast';
const ARCHIVE_API = 'https://archive-api.open-meteo.com/v1/archive';
const ELEVATION_API = 'https://api.open-meteo.com/v1/elevation';
const GEOCODE_API = 'https://geocoding-api.open-meteo.com/v1/search';

for (const u of [FORECAST_API, ARCHIVE_API, ELEVATION_API, GEOCODE_API]) {
  // A structural guard, not decoration: net.ts's host list is what any future
  // CSP and the guide's network paragraph are held to.
  if (!NETWORK_HOSTS.some((h) => u.startsWith(`${h}/`))) throw new Error(`${u} is not in NETWORK_HOSTS`);
}

/** Each request's own deadline. Open-Meteo answers in well under a second. */
export const REQUEST_TIMEOUT_MS = 12_000;

/** Surface variables, also available on the archive path. */
export const HOURLY_VARS = [
  'temperature_2m', 'surface_pressure', 'wind_speed_10m', 'wind_gusts_10m', 'wind_direction_10m',
] as const;

/** Optional forecast context only; visibility is not available from the ERA5 archive. */
export const SKY_VARS = ['cloud_cover', 'cloud_cover_low', 'visibility', 'dew_point_2m'] as const;

// Open-Meteo's documented pressure levels: https://open-meteo.com/en/docs#pressure_level_variables
const PRESSURE_LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300, 250, 200, 150, 100, 70, 50, 30] as const;
const FIXED_WIND_HEIGHTS = [80, 120, 180] as const;
export const ALOFT_VARS = [
  ...FIXED_WIND_HEIGHTS.flatMap((h) => [`wind_speed_${h}m`, `wind_direction_${h}m`]),
  ...PRESSURE_LEVELS.flatMap((p) => [`wind_speed_${p}hPa`, `wind_direction_${p}hPa`, `geopotential_height_${p}hPa`]),
];

/** The unit each hourly series must arrive in — asserted, never assumed. */
export const HOURLY_UNITS: Readonly<Record<'time' | (typeof HOURLY_VARS)[number], string>> = {
  time: 'unixtime',
  temperature_2m: '°C',
  surface_pressure: 'hPa',
  wind_speed_10m: 'm/s',
  wind_gusts_10m: 'm/s',
  wind_direction_10m: '°',
};

/**
 * The forecast endpoint's window, in days either side of today at the SITE:
 * its archive of past forecasts reaches back 92 days, and it forecasts 16 days
 * including today. Before that, the ERA5 reanalysis — the weather as it was,
 * not a forecast — back to its first year.
 */
const FORECAST_DAYS_BACK = 92;
const FORECAST_DAYS_AHEAD = 15;
const ARCHIVE_FIRST_DATE = '1940-01-01';

/**
 * The difference between the site altitude and the terrain model's ground
 * height below which the two are called the same (m). Open-Meteo's terrain is
 * a 90 m model; 30 m of disagreement is the model, not a different pad.
 */
export const ELEVATION_AGREE_M = 30;

/** How long an answer is reused for the same place, elevations and date. */
const CACHE_TTL_MS = 10 * 60 * 1000;

// ------------------------------------------------------------------- dates

function formatYmd(fmt: Intl.DateTimeFormat, ms: number): string {
  const parts = fmt.formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function usableTimeZone(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return value;
  } catch { return undefined; }
}

/** "YYYY-MM-DD" of an instant as the calendar reads in `timeZone` (the browser's own when absent or unknown). */
export function ymdInZone(ms: number, timeZone: string | undefined): string {
  // formatToParts, never a locale's whole-date string: 'en-CA' happens to
  // print ISO order today, and nothing promises it will tomorrow.
  const makeFmt = (tz: string | undefined) => new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  });
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = makeFmt(timeZone);
  } catch {
    fmt = makeFmt(undefined); // an unknown zone name: the browser's own
  }
  return formatYmd(fmt, ms);
}

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A valid calendar date as "YYYY-MM-DD", else null. */
function parseYmd(ymd: string): { y: number; m: number; d: number } | null {
  const m = YMD.exec(ymd);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? { y, m: mo, d } : null;
}

/** `ymd` moved by `days` calendar days (pure calendar arithmetic, no zone). */
export function addDaysYmd(ymd: string, days: number): string {
  const p = parseYmd(ymd);
  if (!p) return ymd;
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + days));
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

export type Endpoint = 'forecast' | 'archive';

export type DateWindow =
  | { ok: true; endpoint: Endpoint; startDate: string; endDate: string }
  | { ok: false; reason: 'too-far-ahead' | 'too-early' | 'bad-date' };

/**
 * Which endpoint answers for `date`, and the dates to ask it for — D−1 to D+1,
 * clamped into that endpoint's window, so every hour of the SITE's calendar
 * day is in the answer whatever the zone. Both dates are the site's calendar
 * (`timezone=auto` reads them that way), as is `today`.
 *
 * Refused before any request: more than 15 days ahead (Open-Meteo forecasts no
 * further) or before 1940.
 */
export function planDateWindow(date: string, today: string): DateWindow {
  if (!parseYmd(date) || !parseYmd(today)) return { ok: false, reason: 'bad-date' };
  const last = addDaysYmd(today, FORECAST_DAYS_AHEAD);
  const firstForecast = addDaysYmd(today, -FORECAST_DAYS_BACK);
  if (date > last) return { ok: false, reason: 'too-far-ahead' };
  const lo = (a: string, b: string) => (a > b ? a : b);
  const hi = (a: string, b: string) => (a < b ? a : b);
  if (date >= firstForecast) {
    return {
      ok: true, endpoint: 'forecast',
      startDate: lo(addDaysYmd(date, -1), firstForecast), endDate: hi(addDaysYmd(date, 1), last),
    };
  }
  if (date < ARCHIVE_FIRST_DATE) return { ok: false, reason: 'too-early' };
  const lastArchive = addDaysYmd(firstForecast, -1);
  return {
    ok: true, endpoint: 'archive',
    startDate: lo(addDaysYmd(date, -1), ARCHIVE_FIRST_DATE), endDate: hi(addDaysYmd(date, 1), lastArchive),
  };
}

/** What the dialog says for a date no endpoint answers. */
const DATE_REFUSAL: Readonly<Record<'too-far-ahead' | 'too-early' | 'bad-date', string>> = {
  'too-far-ahead': 'Open-Meteo forecasts up to 15 days after today at the site.',
  'too-early': 'Open-Meteo’s records go back to 1 January 1940.',
  'bad-date': 'Pick a date.',
};

// -------------------------------------------------------------------- URLs

/** Coordinates to 3 decimals (~100 m), which is finer than any grid answering. */
const dp3 = (x: number) => x.toFixed(3);
/** A position as it is sent and shown, about 100 m: one place for the forecast, and all that a saved profile tells. */
export const requestDegrees = (x: number): number => Number(dp3(x));
/** An elevation to 0.1 m — the answer echoes it, and is checked against it. */
const elev = (m: number) => String(Math.round(m * 10) / 10);

/**
 * The forecast (or archive) request: one place, one or two elevations, surface
 * weather plus available winds aloft, a three-day window. Two elevations ask for the SAME point
 * twice, which Open-Meteo answers as an array in request order.
 */
export function forecastUrl(q: {
  endpoint: Endpoint; latitudeDeg: number; longitudeDeg: number; elevationsM: readonly number[];
  startDate: string; endDate: string;
}): string {
  const n = q.elevationsM.length;
  const rep = (s: string) => Array.from({ length: n }, () => s).join(',');
  return `${q.endpoint === 'archive' ? ARCHIVE_API : FORECAST_API}`
    + `?latitude=${rep(dp3(q.latitudeDeg))}&longitude=${rep(dp3(q.longitudeDeg))}`
    + `&elevation=${q.elevationsM.map(elev).join(',')}`
    + `&hourly=${[...HOURLY_VARS, ...(q.endpoint === 'archive' ? [] : [...ALOFT_VARS, ...SKY_VARS])].join(',')}`
    + '&wind_speed_unit=ms&temperature_unit=celsius&timeformat=unixtime&timezone=auto'
    + `&start_date=${q.startDate}&end_date=${q.endDate}`;
}

/** The terrain model's ground height at a point. */
export function elevationUrl(latitudeDeg: number, longitudeDeg: number): string {
  return `${ELEVATION_API}?latitude=${dp3(latitudeDeg)}&longitude=${dp3(longitudeDeg)}`;
}

/** A place search (GeoNames data, through Open-Meteo). */
export function geocodeUrl(name: string, countryCode?: string): string {
  return `${GEOCODE_API}?name=${encodeURIComponent(name.trim())}`
    + `${countryCode ? `&countryCode=${encodeURIComponent(countryCode)}` : ''}`
    + '&count=10&language=en&format=json';
}

// ------------------------------------------------------------------ errors

/** Every way a weather lookup fails, the network's included. */
export type WeatherErrorKind = NetErrorKind | 'refused' | 'http' | 'shape' | 'units' | 'no-data';

export class WeatherError extends Error {
  readonly kind: WeatherErrorKind;
  constructor(kind: WeatherErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'WeatherError';
    this.kind = kind;
  }
}

/** Where every failure message ends: the dialog writes only on Apply, so nothing did change. */
const UNCHANGED_TAIL = ' Your launch conditions are unchanged.';

/** What the user reads for a failure. */
export function weatherErrorText(err: unknown): string {
  if (err instanceof WeatherError) return `${err.message}${UNCHANGED_TAIL}`;
  if (err instanceof NetError) {
    switch (err.kind) {
      case 'timeout': return `Open-Meteo did not answer within ${REQUEST_TIMEOUT_MS / 1000} s.${UNCHANGED_TAIL}`;
      case 'not-json': return 'Open-Meteo sent a web page instead of weather — a Wi-Fi sign-in page? '
        + `Open any site to sign in, then try again.${UNCHANGED_TAIL}`;
      case 'too-large': return `Open-Meteo sent far more than one hour’s weather, so it was not read.${UNCHANGED_TAIL}`;
      case 'aborted': return `Cancelled.${UNCHANGED_TAIL}`;
      default: return `Could not reach Open-Meteo.${UNCHANGED_TAIL}`;
    }
  }
  return `Could not reach Open-Meteo.${UNCHANGED_TAIL}`;
}

/** Was this failure the user's own cancel (which the dialog does not report)? */
export const isCancel = (err: unknown): boolean => err instanceof NetError && err.kind === 'aborted';

// ------------------------------------------------------------------ parsing

/** One hour of one elevation's answer. Null is MISSING — never zero. */
export interface HourSample {
  unix: number;
  temperatureC: number | null;
  pressureHPa: number | null;
  windSpeedMs: number | null;
  /** The strongest gust in the HOUR BEFORE `unix` (Open-Meteo's hourly gust). */
  windGustMs: number | null;
  /**
   * Where the surface wind blows FROM, compass degrees. This anchors the
   * profile's relative bearings; Rod aim remains the user's angle to it.
   */
  windFromDeg: number | null;
  /** Optional information for the review only, never launch-condition inputs. */
  cloudCoverPct?: number | null;
  cloudCoverLowPct?: number | null;
  visibilityM?: number | null;
  dewPointC?: number | null;
  /** Valid levels above the surface, AGL; bearings still absolute FROM degrees. */
  windsAloft?: { altitude: number; speed: number; fromDeg: number }[];
}

/** One elevation's answer. */
export interface ForecastVariant {
  /** The elevation asked for, as the answer echoed it (m). */
  elevationM: number;
  /** The grid cell that answered — shown for its distance, never applied. */
  gridLatitudeDeg: number | null;
  gridLongitudeDeg: number | null;
  /** The site's IANA zone, from `timezone=auto`. */
  timezone: string | null;
  samples: HourSample[];
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const finiteOrNull = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** An Open-Meteo 400 answer — `{"error": true, "reason": "…"}` — or null. */
export function refusalReason(body: unknown): string | null {
  const one = Array.isArray(body) ? body[0] : body;
  return isObj(one) && one['error'] === true ? (typeof one['reason'] === 'string' ? one['reason'] : 'no reason given') : null;
}

/**
 * A forecast/archive answer, checked. An array (one element per requested
 * elevation, in request order — the first carries no `location_id`) or a
 * single object for one elevation.
 *
 * Throws `WeatherError`:
 *  - `refused` for Open-Meteo's own `{"error": true}` body;
 *  - `units` when any series is not in the unit asked for (`HOURLY_UNITS`);
 *  - `shape` for a wrong element count, a missing or ragged series, or an
 *    elevation that does not echo the one asked for within 0.5 m (the
 *    variants would be read against the wrong altitude);
 *  - `no-data` when every temperature, pressure and wind in every series is
 *    null (HTTP 200 can carry exactly that for a date the model lacks).
 */
export function parseForecast(body: unknown, elevationsM: readonly number[], noticeUnits: UnitSelection = INITIAL_UNITS): ForecastVariant[] {
  const reason = refusalReason(body);
  if (reason !== null) throw new WeatherError('refused', `Open-Meteo refused the request: ${reason}.`);
  const items = Array.isArray(body) ? body : [body];
  if (items.length !== elevationsM.length) {
    throw new WeatherError('shape',
      `Open-Meteo answered for ${items.length} ${items.length === 1 ? 'place' : 'places'}, not ${elevationsM.length}.`);
  }
  let anyValue = false;
  const variants = items.map((item, i): ForecastVariant => {
    if (!isObj(item) || !isObj(item['hourly_units']) || !isObj(item['hourly'])) {
      throw new WeatherError('shape', 'Open-Meteo’s answer was not in the shape the app reads.');
    }
    const units = item['hourly_units'];
    for (const [k, want] of Object.entries(HOURLY_UNITS)) {
      if (units[k] !== want) {
        throw new WeatherError('units', `Open-Meteo sent ${k} in ${String(units[k] ?? 'no unit')}, not ${want}.`);
      }
    }
    const e = finiteOrNull(item['elevation']);
    if (e === null || Math.abs(e - elevationsM[i]!) > 0.5) {
      const [actual, requested] = noticeComparison('altitude', e ?? elevationsM[i]!, elevationsM[i]!, noticeUnits);
      if (e !== null && actual.startsWith('just ')) throw new WeatherError('shape', `Open-Meteo answered for an elevation just ${e > elevationsM[i]! ? 'above' : 'below'} the requested ${requested}.`);
      throw new WeatherError('shape', `Open-Meteo answered for ${e === null ? 'no elevation' : actual}, not the ${requested} asked for.`);
    }
    const h = item['hourly'];
    const time = h['time'];
    if (!Array.isArray(time) || time.some((t) => {
      const unix = finiteOrNull(t);
      return unix === null || !Number.isFinite(new Date(unix * 1000).getTime());
    })) {
      throw new WeatherError('shape', 'Open-Meteo’s answer had no usable hours.');
    }
    const series = HOURLY_VARS.map((v) => {
      const a = h[v];
      if (!Array.isArray(a) || a.length !== time.length) {
        throw new WeatherError('shape', `Open-Meteo’s ${v} series did not match its hours.`);
      }
      return a.map(finiteOrNull);
    });
    const [tC, pH, ws, wg, wd] = series as [(number | null)[], (number | null)[], (number | null)[], (number | null)[], (number | null)[]];
    // Optional context must not discard usable launch weather. Missing, ragged,
    // wrong-unit or invalid values stay absent, independently for each field.
    const context = (key: string, unit: string, j: number, min = -Infinity, max = Infinity) => {
      const a = h[key];
      const v = units[key] === unit && Array.isArray(a) && a.length === time.length ? finiteOrNull(a[j]) : null;
      return v !== null && v >= min && v <= max ? v : null;
    };
    const samples = (time as number[]).map((unix, j): HourSample => {
      const s = {
        unix, temperatureC: tC[j]!, pressureHPa: pH[j]!, windSpeedMs: ws[j]!, windGustMs: wg[j]!, windFromDeg: wd[j]!,
        cloudCoverPct: context('cloud_cover', '%', j, 0, 100),
        cloudCoverLowPct: context('cloud_cover_low', '%', j, 0, 100),
        visibilityM: context('visibility', 'm', j, 0),
        dewPointC: context('dew_point_2m', '°C', j, -273.15),
        windsAloft: readWindsAloft(h, units, j, e),
      };
      if (s.temperatureC !== null || s.pressureHPa !== null || s.windSpeedMs !== null) anyValue = true;
      return s;
    });
    return {
      elevationM: e,
      gridLatitudeDeg: finiteOrNull(item['latitude']),
      gridLongitudeDeg: finiteOrNull(item['longitude']),
      timezone: typeof item['timezone'] === 'string' ? item['timezone'] : null,
      samples,
    };
  });
  if (!anyValue) throw new WeatherError('no-data', 'Open-Meteo has no data for that date here.');
  return variants;
}

/** Surface-air lifting condensation estimate, metres ABOVE THE SITE, not a measured ceiling. */
export function estimatedCloudBaseM(temperatureC: number | null | undefined, dewPointC: number | null | undefined): number | null {
  if (temperatureC == null || dewPointC == null || !Number.isFinite(temperatureC) || !Number.isFinite(dewPointC)
      || temperatureC < -273.15 || dewPointC < -273.15 || dewPointC > temperatureC) return null;
  // CBH ~= 125 * (T - Td), with T and Td in degrees C, height in metres AGL.
  // Source: "Estimating Cloud Base Height via Shadow-Based Remote Sensing",
  // Appendix A, equation A4: https://ntrs.nasa.gov/citations/20260000089
  // This estimates lifted surface air's condensation level, not every cloud layer.
  const height = 125 * (temperatureC - dewPointC);
  return Number.isFinite(height) ? height : null;
}

/** Missing aloft values do not discard usable surface weather. Units are
 * checked independently because the archive cannot supply these variables. */
export function readWindsAloft(h: Record<string, unknown>, units: Record<string, unknown>, hour: number, elevation: number): NonNullable<HourSample['windsAloft']> {
  const hours = Array.isArray(h['time']) ? h['time'].length : undefined;
  const value = (key: string, unit: string): number | null => {
    const a = h[key];
    return units[key] === unit && Array.isArray(a) && (hours === undefined || a.length === hours)
      ? finiteOrNull(a[hour]) : null;
  };
  const levels: NonNullable<HourSample['windsAloft']> = [];
  const add = (altitude: number, suffix: string) => {
    const speed = value(`wind_speed_${suffix}`, 'm/s');
    const fromDeg = value(`wind_direction_${suffix}`, '°');
    if (Number.isFinite(altitude) && speed !== null && speed >= 0 && fromDeg !== null) {
      levels.push({ altitude, speed, fromDeg });
    }
  };
  for (const height of FIXED_WIND_HEIGHTS) add(height, `${height}m`);
  const highestFixed = Math.max(10, ...levels.map((l) => l.altitude));
  for (const pressure of PRESSURE_LEVELS) {
    const height = value(`geopotential_height_${pressure}hPa`, 'm');
    const geometric = height !== null ? ISA_RADIUS_M * height / (ISA_RADIUS_M - height) : null;
    if (geometric !== null && geometric - elevation > highestFixed) add(geometric - elevation, `${pressure}hPa`);
  }
  return levels.sort((a, b) => a.altitude - b.altitude)
    .filter((l, i, a) => i === 0 || l.altitude !== a[i - 1]!.altitude);
}

/** The terrain model's ground height from an elevation answer, rounded to 1 m, or null. */
export function parseElevation(body: unknown): number | null {
  if (!isObj(body) || !Array.isArray(body['elevation'])) return null;
  const e = finiteOrNull(body['elevation'][0]);
  return e === null ? null : Math.round(e);
}

/** One place-search result. */
export interface GeoPlace {
  name: string;
  /** State / province. */
  admin1: string | null;
  country: string | null;
  countryCode: string | null;
  latitudeDeg: number;
  longitudeDeg: number;
  /** GeoNames' own height of the place (m) — shown in the list, never applied. */
  elevationM: number | null;
  timezone: string | null;
  /** GeoNames feature code: PPL* is a populated place (a town centre). */
  featureCode: string | null;
}

/**
 * A place-search answer. A missing `results` is no match (Open-Meteo sends no
 * key at all then), and a row with no usable coordinates is dropped rather
 * than offered.
 */
export function parseGeocode(body: unknown): GeoPlace[] {
  if (!isObj(body) || !Array.isArray(body['results'])) return [];
  const str = (x: unknown) => (typeof x === 'string' && x.trim() !== '' ? x : null);
  const out: GeoPlace[] = [];
  for (const r of body['results']) {
    if (!isObj(r)) continue;
    const lat = finiteOrNull(r['latitude']);
    const lon = finiteOrNull(r['longitude']);
    const name = str(r['name']);
    if (lat === null || lon === null || name === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    out.push({
      name, admin1: str(r['admin1']), country: str(r['country']), countryCode: str(r['country_code']),
      latitudeDeg: lat, longitudeDeg: lon, elevationM: finiteOrNull(r['elevation']),
      timezone: str(r['timezone']), featureCode: str(r['feature_code']),
    });
  }
  return out;
}

/** A town centre, as GeoNames codes one (PPL, PPLA, PPLC, …). */
export const isTownCentre = (p: Pick<GeoPlace, 'featureCode'>): boolean => /^PPL/.test(p.featureCode ?? '');

/**
 * A query that is only a postal code. Open-Meteo matches postcodes mainly in
 * the US (a few other countries' too); with no country it silently picks one —
 * `10115`, Berlin's, comes back as New York.
 */
export const isDigitsOnly = (q: string): boolean => /^[\d\s-]+$/.test(q.trim()) && /\d/.test(q);

/**
 * "Town ST" with no comma finds nothing; "Town, ST" does. For a US search that
 * ends in a bare two-letter token, the one retry worth making. Null when the
 * query does not have that shape.
 */
export function usCommaRetry(q: string): string | null {
  const m = /^(.*\S)\s+([A-Za-z]{2})$/.exec(q.trim());
  // An ordinal followed by "St" is a numbered street.
  if (m && /^st$/i.test(m[2]!) && /\d+(?:st|nd|rd|th)$/i.test(m[1]!)) return null;
  return m && !m[1]!.includes(',') ? `${m[1]!}, ${m[2]!}` : null;
}

// -------------------------------------------------------------- coordinates

export type ParsedCoordinates =
  | { ok: true; latitudeDeg: number; longitudeDeg: number }
  | { ok: false; error: string };

/** A signed number for a message, with a real minus sign. */
const signed = (x: number) => (x < 0 ? `−${noticeNumber(Math.abs(x), 6)}` : noticeNumber(x, 6));

/** What the place box says about a map link that carries no coordinates. */
export const MAP_LINK_WITHOUT_COORDINATES = 'That link has no coordinates in it (a short share link only points at '
  + 'a page). Open it, then paste the link from the address bar — or right-click the spot in Google Maps and copy '
  + 'the coordinates at the top of the menu.';

/**
 * Text that is a web address rather than a place: a scheme, or a bare
 * host-and-path such as `maps.app.goo.gl/abc`.
 */
const isLink = (t: string): boolean => /^https?:\/\//i.test(t) || /^(?:[\w-]+\.)+[a-z]{2,}\/\S*$/i.test(t);

function decodeMapText(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // A stray '%': read the text as it stands.
  }
}

const mapValue = (text: string): string => decodeMapText(text.replace(/\+/g, ' '));
const withoutGpsAltitude = (text: string): string =>
  text.replace(/(?:[,;]\s*|\s+)[+\-−]?\d+(?:[.,]\d+)?\s*(?:m|met(?:er|re)s?|ft|foot|feet)\s*$/i, '');

/**
 * Typed or pasted coordinates, in any of the common forms — or null when the
 * text is not coordinates at all and should be searched as a place:
 *
 *   40.87, -119.06 · 40.87 -119.06 · 40.87N 119.06W · N40.87 W119.06
 *   40°52'12"N 119°03'36"W · 40° 52.2' N, 119° 3.6' W
 *   …/maps/@40.87,-119.06,15z (a Google Maps link) · 40,87; -119,06
 *   …/maps?q=40.87,-119.06 · …?api=1&query=40.87%2C-119.06 · …?ll=40.87,-119.06
 *
 * It needs a decimal point, a degree or minute mark, a hemisphere letter or a
 * comma before it will read two numbers as coordinates, so a ZIP (`89412`),
 * a postcode (`10115`) or `12 34` is a search, not a place in the ocean. The
 * errors it reports are ones a human can act on: a latitude past ±90, which
 * almost always means the pair was pasted the other way round, and a link
 * with no coordinates in it.
 */
function normalizeCoordinateText(text: string): string {
  return text.trim()
    .replace(/[′’‘`]/g, "'").replace(/[″”“]/g, '"').replace(/''/g, '"')
    .replace(/[º˚]/g, '°').replace(/−/g, '-');
}

export function parseCoordinates(text: string): ParsedCoordinates | null {
  const t = normalizeCoordinateText(text);
  if (t === '') return null;
  // A map link that states the point as a query instead — Google's ?q=, the
  // Maps URLs API's ?query=, Apple's ?ll= — its comma often percent-encoded
  // and its space a '+'. Any OTHER link has no coordinates to read: a
  // maps.app.goo.gl share link is a redirect, and a place link carries a name.
  // It says so, because returning null sent the whole URL to the geocoder as
  // a town name, which answered "Nothing found. Put a comma between town and
  // state" (review of 2026-09-23).
  if (isLink(t)) {
    const link = t.split('#', 1)[0]!;
    const queryAt = link.indexOf('?');
    const address = queryAt === -1 ? link : link.slice(0, queryAt);
    const query = queryAt === -1 ? '' : link.slice(queryAt + 1);
    const place = /^(?:https?:\/\/)?(?:[\w-]+\.)?google\.(?:com|[a-z]{2}|(?:com|co)\.[a-z]{2})\/maps\/place\/([^/]*)/i.exec(address);
    if (place) {
      const path = address.slice(place[0].length);
      const data = /\/data=([^/]*)/i.exec(path);
      const pin = data && /!3d([+-]?\d+(?:\.\d+)?)!4d([+-]?\d+(?:\.\d+)?)(?=!|$)/.exec(decodeMapText(data[1]!));
      if (pin) return checked(Number(pin[1]), Number(pin[2]));
      const label = mapValue(place[1]!);
      const namedPin = readCoordinatePair(normalizeCoordinateText(label));
      if (namedPin) return namedPin;
    }
    for (const [, value] of query.matchAll(/(?:^|&)(?:q|query|ll|daddr|destination)=([^&]*)/gi)) {
      const q = /^\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)(?:\s*\([^()]*\))?(?=\s*(?:\/|$))/.exec(mapValue(value!));
      if (q) return checked(Number(q[1]), Number(q[2]));
    }
    const centre = /(?:^|&)center=([^&]*)/i.exec(query);
    const path = address.replace(/^(?:https?:\/\/)?[^/]+/i, '');
    // Encoded search text cannot introduce a viewport marker or delimiters.
    const viewport = path.split('/')
      .map(segment => /^@([+-]?\d+(?:\.\d+)?),\s*([+-]?\d+(?:\.\d+)?)(?=\s*(?:,|$))/.exec(segment))
      .find(match => match !== null)
      ?? (centre && /^\s*([+-]?\d+(?:\.\d+)?),\s*([+-]?\d+(?:\.\d+)?)(?=\s*(?:[,/]|$))/.exec(mapValue(centre[1]!)));
    if (viewport) return place
      ? { ok: false, error: 'This place link only gives the map centre. Copy the selected pin’s coordinates and paste them here.' }
      : checked(Number(viewport[1]), Number(viewport[2]));
    return { ok: false, error: MAP_LINK_WITHOUT_COORDINATES };
  }
  return readCoordinatePair(t);
}

const AXIS = 'lat(?:itude)?|lon(?:gitude|g)?|lng';
const POSITION_LABEL = 'gps|coords?|coordinates|position';
const LABEL = `(?:${AXIS}|${POSITION_LABEL})`;
const AXIS_LABELS = new RegExp(`\\b(?:${AXIS})\\b`, 'gi');
const LEADING_POSITION = new RegExp(`^(?:${POSITION_LABEL})\\b\\s*[:=]?\\s*`, 'i');
const LEADING_SITE = /^(?:launch\s+)?site\b\s*[:=]?\s*(?=.*(?:[.,]\d{3,}|[°º˚]|\d\s*[NSEW]\b))/i;
// No lookbehind in this file: Safari before 16.4 refuses the pattern while the app loads, and the app does not start.
// \p{Cs}: Safari 15.4 also tries a match inside a surrogate pair, where half of a rare letter would count as no letter.
const DEGREE_WORD = /(\d)\s*(?:deg|degrees)\b/gi;
const HEMISPHERE_WORD = /(^|[^a-z])(north|south|east|west)\b/gi;

/** Each labelled half must read as one coordinate with a compatible hemisphere. */
function readLabelledPair(t: string): ParsedCoordinates | null {
  const labels = [...t.matchAll(AXIS_LABELS)];
  const [first, second] = labels;
  if (!first || labels.length > 2) return null;
  const part = (s: string) => s.trim().replace(/^[=:;,]\s*|\s*[=:;,]$/g, '');
  const coordinate = (s: string, label?: string): Coord | null => {
    const c = oneCoordinate(part(s).replace(/(\d),(?=\d)/g, '$1.'));
    if (!c || !label) return c;
    const hemi = /^lat/i.test(label) ? 'NS' : 'EW';
    return !c.hemi || c.hemi === hemi ? { ...c, hemi } : null;
  };
  const pair = (a: Coord | null, b: Coord | null) => a && b ? assign(a, b) : null;
  const splitPair = (chunk: string, firstLabel?: string, secondLabel?: string) => {
    const candidates = [...chunk.matchAll(/[,;]/g)].flatMap(separator => {
      const a = coordinate(chunk.slice(0, separator.index), firstLabel);
      const b = coordinate(chunk.slice(separator.index + 1), secondLabel);
      const result = pair(a, b);
      return result ? [result] : [];
    });
    return candidates.length === 1 ? candidates[0]! : null;
  };
  const before = t.slice(0, first.index);
  const afterFirst = t.slice(first.index + first[0].length);
  if (second) {
    const middle = t.slice(first.index + first[0].length, second.index);
    const after = t.slice(second.index + second[0].length);
    if (!part(before) && !part(after)) return splitPair(part(middle), first[0], second[0]);
    if (!part(middle)) return pair(coordinate(before, first[0]), coordinate(after, second[0]));
    if (!part(before)) return pair(coordinate(middle, first[0]), coordinate(after, second[0]));
    if (!part(after)) return pair(coordinate(before, first[0]), coordinate(middle, second[0]));
    return null;
  }
  if (part(before) && part(afterFirst) && /[,;]\s*$/.test(before)) {
    return pair(coordinate(before), coordinate(afterFirst, first[0]));
  }
  if (part(before) && part(afterFirst) && /^\s*[,;]/.test(afterFirst)) {
    return pair(coordinate(before, first[0]), coordinate(afterFirst));
  }
  // A single label on the outside can mark one half of a delimited pair.
  const prefix = !part(before);
  const suffix = !part(afterFirst);
  if (!prefix && !suffix) return null;
  return splitPair(part(prefix ? afterFirst : before), prefix ? first[0] : undefined, suffix ? first[0] : undefined);
}

/** Coordinates only, including when reading the label on a map pin. */
function readCoordinatePair(text: string): ParsedCoordinates | null {
  let t = withoutGpsAltitude(text.replace(/[()[\]]/g, ' ').trim())
    .replace(LEADING_POSITION, '').replace(LEADING_SITE, '').replace(DEGREE_WORD, '$1°')
    .replace(HEMISPHERE_WORD, (_, before: string, word: string) => before + word[0]!);
  // Bare DMS needs both complete, hemisphere-marked triples to identify it.
  const bareDms = /^(\d+)\s+(\d+)\s+(\d+(?:\.\d+)?)\s*([NS])\s*[,;]?\s*(\d+)\s+(\d+)\s+(\d+(?:\.\d+)?)\s*([EW])$/i;
  t = t.replace(bareDms, '$1°$2\'$3"$4, $5°$6\'$7"$8');
  if (t.search(AXIS_LABELS) !== -1) return readLabelledPair(t);
  // Decimal commas, the pair split by ';'.
  if (t.includes(';')) {
    const halves = t.split(';');
    if (halves.length !== 2) return null;
    const a = oneCoordinate(halves[0]!.replace(',', '.'));
    const b = oneCoordinate(halves[1]!.replace(',', '.'));
    return a && b ? assign(a, b) : null;
  }
  if (!/[.°'",NSEWnsew]/.test(t)) return null;
  t = t.toUpperCase();
  const coords = coordinateList(t);
  return coords && coords.length === 2 ? assign(coords[0]!, coords[1]!) : null;
}

interface Coord { value: number; hemi: 'NS' | 'EW' | null }

/** Exactly one coordinate in `s`, or null. */
function oneCoordinate(s: string): Coord | null {
  const list = coordinateList(s.trim().toUpperCase());
  return list && list.length === 1 ? list[0]! : null;
}

/**
 * Reads a run of coordinates: numbers with optional °, ' and " marks and an
 * N/S/E/W letter before or after. Anything else in the text — another letter,
 * a stray symbol — and it is not coordinates (null).
 */
function coordinateList(s: string): Coord[] | null {
  const tokens = s.match(/[+-]?\d+(?:\.\d+)?|[°'"]|[NSEW]|,|\s+|./g) ?? [];
  const lastMarker = tokens.reduce((last, token, i) => /^[NSEW,]$/.test(token) ? i : last, -1);
  const out: Coord[] = [];
  let cur: { deg: number | null; min: number | null; sec: number | null; hemi: string | null } =
    { deg: null, min: null, sec: null, hemi: null };
  const flush = (): boolean => {
    if (cur.deg === null) return cur.hemi === null;
    if ((cur.min !== null && (cur.min < 0 || cur.min >= 60)) || (cur.sec !== null && (cur.sec < 0 || cur.sec >= 60))) return false;
    if ((cur.min !== null || cur.sec !== null) && !Number.isInteger(cur.deg)) return false;
    if (cur.min !== null && cur.sec !== null && !Number.isInteger(cur.min)) return false;
    const mag = Math.abs(cur.deg) + (cur.min ?? 0) / 60 + (cur.sec ?? 0) / 3600;
    const negative = cur.deg < 0 || Object.is(cur.deg, -0) || cur.hemi === 'S' || cur.hemi === 'W';
    out.push({ value: negative ? -mag : mag, hemi: cur.hemi === null ? null : /[NS]/.test(cur.hemi) ? 'NS' : 'EW' });
    cur = { deg: null, min: null, sec: null, hemi: null };
    return true;
  };
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (/^\s+$/.test(tok)) continue;
    if (tok === ',') {
      if (!flush()) return null;
      continue;
    }
    if (/^[NSEW]$/.test(tok)) {
      const separated = /^\s+$/.test(tokens[i - 1] ?? '');
      const touchesNext = /^\d/.test(tokens[i + 1] ?? '');
      if (cur.deg === null) {
        if (cur.hemi !== null) return null;
        cur.hemi = tok; // a prefix: N40.87
      } else if (cur.hemi !== null) {
        // The first coordinate already has its own prefix.
        if (!flush()) return null;
        cur.hemi = tok;
      } else {
        // A lone spaced letter can prefix an unsigned coordinate only if the
        // resulting latitude and longitude are both in range.
        const spacedNext = /^\s+$/.test(tokens[i + 1] ?? '') && /^\d/.test(tokens[i + 2] ?? '');
        if (i === lastMarker && separated && (touchesNext || spacedNext)) {
          const before = tokens.slice(0, i).join('');
          const after = tokens.slice(i + 1).join('');
          const suffix = coordinateHalves(before + tok, after);
          const prefix = coordinateHalves(before, tok + after);
          if (spacedNext && prefix?.ok && suffix?.ok) return null;
          if ((touchesNext && !suffix?.ok) || prefix?.ok) {
            if (!flush()) return null;
            cur.hemi = tok;
            continue;
          }
        }
        cur.hemi = tok; // a suffix: 40.87N — it closes the coordinate
        if (!flush()) return null;
      }
      continue;
    }
    if (/^[+-]?\d/.test(tok)) {
      let j = i + 1;
      while (j < tokens.length && /^\s+$/.test(tokens[j]!)) j++;
      const mark = tokens[j];
      const v = Number(tok);
      if (mark === "'" || mark === '"') {
        if (cur.deg === null) return null;
        if (cur.sec !== null) return null;
        if (mark === "'") {
          if (cur.min !== null) return null;
          cur.min = v;
        } else cur.sec = v;
        i = j;
      } else {
        // A second marked degree figure needs a separator from the first coordinate.
        if (cur.deg !== null && mark === '°' && !/^\s+$/.test(tokens[i - 1]!)) return null;
        // A degree figure, marked or not; a second one starts the next coordinate.
        if (cur.deg !== null && !flush()) return null;
        cur.deg = v;
        if (mark === '°') i = j;
      }
      continue;
    }
    return null; // any other character: not coordinates
  }
  if (!flush()) return null;
  return out;
}

function coordinateHalves(before: string, after: string): ParsedCoordinates | null {
  const a = oneCoordinate(before);
  const b = oneCoordinate(after);
  return a && b ? assign(a, b) : null;
}

/** Two read coordinates as (latitude, longitude), by their letters or their order. */
function assign(a: Coord, b: Coord): ParsedCoordinates | null {
  if (a.hemi !== null && a.hemi === b.hemi) return null; // both N/S, or both E/W
  const aIsLon = a.hemi === 'EW' || b.hemi === 'NS';
  return aIsLon ? checked(b.value, a.value) : checked(a.value, b.value);
}

function checked(lat: number, lon: number): ParsedCoordinates {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { ok: false, error: 'Those are not coordinates.' };
  if (noticeEqual(Math.abs(lat), 90)) lat = Math.sign(lat) * 90;
  if (noticeEqual(Math.abs(lon), 180)) lon = Math.sign(lon) * 180;
  if (Math.abs(lat) > 90) {
    return { ok: false, error: `Latitude ${noticeNumber(Math.abs(lat), 6) === '90' ? `is just outside the ${lat < 0 ? '−' : '+'}90° limit` : `${signed(lat)} is outside ±90`} — are these the other way round?` };
  }
  if (Math.abs(lon) > 180) return { ok: false, error: `Longitude ${noticeNumber(Math.abs(lon), 6) === '180' ? `is just outside the ${lon < 0 ? '−' : '+'}180° limit` : `${signed(lon)} is outside ±180`}.` };
  return { ok: true, latitudeDeg: lat, longitudeDeg: lon };
}

// ------------------------------------------------------------------ places

/** How the place was chosen — kept, because a town centre and a pasted pad are not the same claim. */
export type PlaceMethod = 'search' | 'coordinates' | 'device';

/**
 * The place a forecast is for. Its latitude and longitude are what Apply
 * offers for the Latitude and Longitude fields — NEVER the answering grid
 * point, which is up to a few km away and is not where anyone launches.
 */
export interface WeatherPlace {
  label: string;
  latitudeDeg: number;
  longitudeDeg: number;
  method: PlaceMethod;
  countryCode?: string;
  /** A device fix's accuracy (m), after rounding. */
  accuracyM?: number;
  /** A search result that is a town centre, not a field. */
  townCentre?: boolean;
  /** The place's zone when the search knew it; the forecast's own answer wins once there is one. */
  timezone?: string;
}

/** A search result as the place a forecast is fetched for. */
export function placeFromGeo(g: GeoPlace): WeatherPlace {
  return {
    label: [g.name, g.admin1, g.countryCode].filter((s) => s !== null && s !== '').join(', '),
    latitudeDeg: g.latitudeDeg,
    longitudeDeg: g.longitudeDeg,
    method: 'search',
    ...(g.countryCode ? { countryCode: g.countryCode } : {}),
    ...(isTownCentre(g) ? { townCentre: true } : {}),
    ...(g.timezone ? { timezone: g.timezone } : {}),
  };
}

/**
 * A device position, rounded to 2 decimals (about 1.1 km) BEFORE anything is
 * sent or kept: latitude and longitude travel with every .ork and share link
 * made from the design, and a home's exact position has no business in one.
 * The stated accuracy is widened to the rounding it now carries.
 */
export function placeFromDevice(latitudeDeg: number, longitudeDeg: number, accuracyM: number): WeatherPlace {
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const lat = r2(latitudeDeg);
  const lon = r2(longitudeDeg);
  // Half a 0.01° step on each axis, at most ~785 m on the diagonal.
  const roundingM = 0.005 * 111_320 * Math.SQRT2;
  const acc = Number.isFinite(accuracyM) && accuracyM > 0 ? accuracyM + roundingM : roundingM;
  return { label: coordinatesLabel(lat, lon), latitudeDeg: lat, longitudeDeg: lon, method: 'device', accuracyM: acc };
}

/** What a place search came to. */
export type SearchOutcome =
  | { kind: 'place'; place: WeatherPlace }
  | { kind: 'places'; places: GeoPlace[] }
  | { kind: 'none'; message: string };

export const SEARCH_COPY = {
  pickCountry: 'Pick a country first — a postal code alone matches places in several countries.',
  nothing: 'Nothing found. Put a comma between town and state ("Gerlach, NV").',
  postcodes: 'Postal-code search covers the US and a few other countries — try the town name.',
} as const;

function coordinateShape(text: string): 'pair' | 'prefix' | null {
  const pair = withoutGpsAltitude(text.replace(/[()[\]]/g, '').trim());
  if (/^[+-]?\d+\s*[NSEW]\s*[+-]?\d+$/i.test(pair)) return 'pair';
  if (/^[\d\sNSEW.,;+'"°º˚′’‘″”“−/-]+$/i.test(pair)
    && /[.,;°º˚'"′″]/.test(pair) && /\d\D+\d/.test(pair)) return 'pair';

  // A readable pair at the front still needs a local correction when it has
  // trailing text, with or without an altitude number before the text.
  const prefix = pair.split(/[a-z]{2,}|[^\d\sNSEW.,;+'"°º˚′’‘″”“−-]/i, 1)[0]!;
  if (prefix === pair) return null;
  const head = prefix.replace(/[\s,;+−-]+$/, '');
  if (!/[.,;°º˚'"′″]/.test(head)) return null;
  // Two numbers with coordinate punctuation are refused even when the pair does not parse
  // ("40.123456, ++12.654321, 100 furlongs"): its digits never go to the geocoder.
  if ((head.match(/\d+(?:[.,]\d+)?/g)?.length ?? 0) >= 2) return 'prefix';
  const beforeAltitude = head.replace(/(?:[,;]\s*|\s+)[+\-−]?\d+(?:[.,]\d+)?\s*$/, '');
  return readCoordinatePair(normalizeCoordinateText(head)) !== null
    || (head !== beforeAltitude && readCoordinatePair(normalizeCoordinateText(beforeAltitude)) !== null)
    ? 'prefix' : null;
}

const POSITION_NUMBER = /[-+]?(?:\d+(?:[.,]\d+)?|[.,]\d+)/g;
// Degree figures followed by ordinary words may be ordinals, as in "1° Maggio".
const POSITION_DEGREES = /\d\s*°(?!\s*(?!(?:lat|latitude|lon|long|lng|longitude)(?!\p{L}))\p{L}{2,})/giu;
// A minute mark following a degree figure identifies a position.
const POSITION_MINUTES = /\d\s*°\s*\d+(?:[.,]\d+)?\s*['′’]/;
// A degree figure with only punctuation or hemispheres is a partial position.
const BARE_DEGREES = /^[\d\s.,;:+°'"′″’”/-]*$/;
const POSITION_HEMISPHERES = /(^|[^\p{L}\p{Cs}])(?:north|south|east|west|[nsew])(?!\p{L})/giu;
// Axis labels can run directly into a hemisphere and number.
const LATITUDE_INDICATOR = /(?:^|[^\p{L}\p{Cs}])lat(?:itude)?(?:(?!\p{L})|(?=[NS][\s\d]))/iu;
const LONGITUDE_INDICATOR = /(?:^|[^\p{L}\p{Cs}])(?:lon(?:g(?:itude)?)?|lng)(?:(?!\p{L})|(?=[EW][\s\d]))/iu;
// One label next to a fraction or a marked degree figure is enough. (Escaped sign: a tagged template reaches the API's ASCII bundle as written.)
const LABELLED_FRACTION_OR_DEGREE = new RegExp(
  String.raw`(?:^|[^\p{L}\p{Cs}])${LABEL}[\s.:=]*(?:[NSEW](?=[\s\d.+-]))?\s*[-+]?(?:\d*[.,]\d+|\d+\s*\u00b0)|(?:\d[.,]\d+|\d\s*\u00b0)\s*(?:[NSEW]\s*)?[:=]?\s*${LABEL}(?!\p{L})`, 'iu',
);
// General position labels also identify whole-number pairs without other words.
const POSITION_INDICATOR = new RegExp(String.raw`(?:^|[^\p{L}\p{Cs}])(?:${POSITION_LABEL})(?!\p{L})`, 'iu');
const POSITION_WORDS = /gps|coordinates|coords?|position|north|south|east|west/giu;
// Whole numbers with compass letters are also used in street addresses.
const HEMISPHERE_NUMBER = String.raw`\d+(?:[.,]\d+)?`;
const HEMISPHERE_FRACTION = String.raw`\d+[.,]\d+`;
// Parted by spaces, or all three parts by hyphens or colons.
const HEMISPHERE_DMS = String.raw`\d{1,3}(?:\s+[0-5]?\d(?:\s+[0-5]?\d(?:[.,]\d+)?)?|(?:-[0-5]?\d-|:[0-5]?\d:)[0-5]?\d(?:[.,]\d+)?)`;
/** `before`: what may stand in front of a number that comes before its hemisphere. */
function hemisphereFigure(hemisphere: string, number: string, before = ''): RegExp {
  return new RegExp(String.raw`(?:^|[^\p{L}\p{Cs}])(?:${hemisphere})\s*${number}|${before}${number}\s*\u00b0?\s*(?:${hemisphere})(?!\p{L})`, 'iu');
}
const NS_NUMBER = hemisphereFigure('north|south|[ns]', HEMISPHERE_NUMBER);
const EW_NUMBER = hemisphereFigure('east|west|[ew]', HEMISPHERE_NUMBER);
const NS_FRACTION = hemisphereFigure('north|south|[ns]', HEMISPHERE_FRACTION);
const EW_FRACTION = hemisphereFigure('east|west|[ew]', HEMISPHERE_FRACTION);
const NS_DMS = hemisphereFigure('north|south|[ns]', HEMISPHERE_DMS, String.raw`(?:^|[^\d.,-])`);
const EW_DMS = hemisphereFigure('east|west|[ew]', HEMISPHERE_DMS, String.raw`(?:^|[^\d.,-])`);
// Adjacent decimal numbers can be a pair even with a place name before them.
const ADJACENT_DECIMALS = /(?:^|[^\d.])[-+]?\d{1,3}\.\d+\s*[,;/|\s]\s*[-+]?\d{1,3}\.\d+(?![\d.])/;
// The same with decimal commas, where a semicolon or a space parts the numbers.
const ADJACENT_COMMA_DECIMALS = /(?:^|[^\d.,])[-+]?\d{1,3}(?:,\d+\s*;\s*[-+]?\d{1,3},\d+|,\d{2,}\s+[-+]?\d{1,3},\d{2,})(?![\d.,])/;
// Two high-precision numbers can be a pair even with words between them.
const PRECISE_DECIMAL = /[.,]\d{3,}$/;

function hasPositionIndicators(text: string): boolean {
  text = text.replace(/[()[\]_]/g, ' ').replace(/[–−]/g, '-').replace(/[º˚]/g, '°')
    .replace(/(\d)\s*deg(?:rees?)?\b/gi, '$1°')
    .replace(/(^|[^\p{L}\p{Cs}])(north|south|east|west)(?!\p{L})/giu, (_, before: string, word: string) => before + word[0]!);
  if ((text.includes('°') && BARE_DEGREES.test(text.replace(POSITION_HEMISPHERES, '$1')))
    || [...text.matchAll(POSITION_DEGREES)].length >= 2 || POSITION_MINUTES.test(text)) return true;

  const numbers = [...text.matchAll(POSITION_NUMBER)];
  if (numbers.length >= 2 && LATITUDE_INDICATOR.test(text) && LONGITUDE_INDICATOR.test(text)) return true;
  if (LABELLED_FRACTION_OR_DEGREE.test(text)) return true;
  if (numbers.length >= 2 && POSITION_INDICATOR.test(text) && !/\p{L}{3,}/u.test(text.replace(POSITION_WORDS, ''))) return true;

  if (NS_NUMBER.test(text) && EW_NUMBER.test(text)
    && (NS_FRACTION.test(text) || EW_FRACTION.test(text) || (NS_DMS.test(text) && EW_DMS.test(text)))) return true;
  return ADJACENT_DECIMALS.test(text) || ADJACENT_COMMA_DECIMALS.test(text) || numbers.filter(([number]) => PRECISE_DECIMAL.test(number)).length >= 2;
}

/** A house number and compass abbreviation followed by a street name or number. */
function isCompassStreetAddress(text: string): boolean {
  const prefix = /^\d+(?:-\d+)?\s+([NS]\.?[EW]|[NSEW])\.?\s+/i.exec(text);
  if (!prefix) return false;
  const street = text.slice(prefix[0].length);
  // A dotted latitude followed by a launch-site description or a three-digit
  // longitude and ambiguous suffix still needs the coordinate correction.
  const site = /^(?:launch|landing)\s+(?:field|site|pad)\p{P}*$/iu;
  if (/^\d{1,2}-[0-5]?\d\s+[NS]\.\s/i.test(prefix[0]) && site.test(street)) return false;
  if (/^(?:[0-8]?\d|90)\s+[NS]\.\s/i.test(prefix[0])) {
    if (/^(?:1[0-7]\d|180)\s+place\.?$/i.test(street)) return false;
    const trailingSite = /^\d{1,3}(?:st|nd|rd|th)?,\s*/i.exec(street);
    if (trailingSite && site.test(street.slice(trailingSite[0].length))) return false;
  }
  if (/^\p{L}{2,}(?![\p{L}\p{N}])/u.test(street)
    // An ordinal ends at a space, comma or the end, and no lone hemisphere letter follows it: "119th° W" and
    // "119th W, 500 ft" are malformed coordinates, not streets.
    || /^\d+(?:st|nd|rd|th)(?=[\s,]|$)(?![\s,]*[NSEW]\.?(?:[\s,]|$))/i.test(street)
    || /^\d+\s+(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|way|ct|court|pl|place|hwy|highway|pkwy|parkway|cir|circle|ter|terrace|trl|trail|aly|alley)\b/i.test(street)) return true;

  // A bare numbered east/west street needs a locality, optionally followed by a state and ZIP.
  const locality = /^[EW]$/i.test(prefix[1]!) ? /^\d+,\s*(.+)$/u.exec(street)?.[1] : undefined;
  const names = locality?.replace(/,\s*[a-z]{2}\s+\d{5}(?:-?\d{4})?$/i, '');
  return names !== undefined && names.split(',').every(part => {
    const name = part.trim();
    return /^\p{L}[\p{L}\p{M}\s.'’-]*$/u.test(name)
      && !/^(?:[NSEW]|m|km|met(?:er|re)s?|kilomet(?:er|re)s?|ft|foot|feet|yd|yards?|mi|miles?|furlongs?)\.?$/i.test(name);
  });
}

/**
 * Resolves what was typed in the place box: coordinates are read here with no
 * request at all; anything else is a place search. At most two requests (the
 * US comma retry is the second). A postal code with no country is refused
 * BEFORE any request — Open-Meteo would silently pick one country's match.
 */
export async function searchPlace(text: string, countryCode: string | undefined,
  o: FetchOpts & { onRequest?: () => void } = {}): Promise<SearchOutcome> {
  const q = text.trim();
  if (q === '') return { kind: 'none', message: SEARCH_COPY.nothing };
  const c = parseCoordinates(q);
  if (c) {
    return c.ok
      ? { kind: 'place', place: { label: coordinatesLabel(c.latitudeDeg, c.longitudeDeg), latitudeDeg: c.latitudeDeg, longitudeDeg: c.longitudeDeg, method: 'coordinates' } }
      : { kind: 'none', message: c.error };
  }
  const shape = coordinateShape(q);
  const streetAddress = isCompassStreetAddress(q);
  if (shape === 'pair' || (shape === 'prefix' && !streetAddress) || hasPositionIndicators(q)) {
    return { kind: 'none', message: 'Could not read those coordinates. Enter latitude and longitude separated by a comma.' };
  }
  const digits = isDigitsOnly(q);
  if (digits && !countryCode) return { kind: 'none', message: SEARCH_COPY.pickCountry };
  o.onRequest?.();
  let found = await fetchGeocode(q, countryCode, o);
  const retry = countryCode === 'US' && found.length === 0 && !streetAddress ? usCommaRetry(q) : null;
  if (retry !== null) found = await fetchGeocode(retry, countryCode, o);
  if (found.length === 0) {
    return { kind: 'none', message: digits ? `${SEARCH_COPY.nothing} ${SEARCH_COPY.postcodes}` : SEARCH_COPY.nothing };
  }
  return { kind: 'places', places: found };
}

// ----------------------------------------------------------------- the hour

/**
 * Intl's own spaces, made plain. Newer ICU puts a NARROW no-break space before
 * "PM" and older ICU a plain one, so the same hour read differently on two
 * browsers — and in a test, on two machines.
 */
const plainSpaces = (s: string): string => s.replace(/[\u202f\u00a0]/g, ' ');

/** One selectable hour on the site's calendar date. */
export interface LocalHour {
  unix: number;
  /** "2:00 PM PDT" — the zone abbreviation tells the two 1 AMs of a DST fall-back apart. */
  label: string;
  /** 0-23 on the site's clock — what the dialog remembers between visits. */
  hour: number;
}

/**
 * The hours of `samples` that fall on `ymd` in `timeZone`, labelled there by
 * `Intl` — 23, 24 or 25 of them around a DST change. Never from the answer's
 * `utc_offset_seconds`, which is today's offset stamped on every hour: a
 * 15 December hour fetched in September would read PDT. An unknown zone name
 * falls back to UTC rather than throwing.
 */
export function hoursOnLocalDate(samples: readonly HourSample[], timeZone: string, ymd: string): LocalHour[] {
  let tz = timeZone;
  let ymdFmt: Intl.DateTimeFormat;
  try {
    ymdFmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    });
  } catch {
    tz = 'UTC';
    ymdFmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    });
  }
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
  const hourOf = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' });
  return samples
    .filter((s) => formatYmd(ymdFmt, s.unix * 1000) === ymd)
    .map((s) => {
      const d = new Date(s.unix * 1000);
      return { unix: s.unix, label: plainSpaces(fmt.format(d)), hour: Number(hourOf.formatToParts(d).find((p) => p.type === 'hour')?.value ?? 0) };
    });
}

/** `Intl` parts of `d` in `timeZone` — UTC for a zone name it does not know, rather than throwing. */
function partsIn(d: Date, timeZone: string | undefined, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormatPart[] {
  try {
    return new Intl.DateTimeFormat('en-US', { ...opts, timeZone }).formatToParts(d);
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' }).formatToParts(d);
  }
}

/**
 * "Sat 26 Sep", or "Sat 14 Jun 2025" with its year — THE way the weather UI
 * writes a date, in `timeZone` (the browser's own when undefined); "—" for a
 * time no Date can hold. One formatter, from `Intl`'s en-US parts, because
 * the strip used to write its fetch date with en-GB's whole-date string, and
 * current ICU abbreviates September there as "Sept": "Sat 26 Sep · fetched
 * 23 Sept" (review of 2026-09-23).
 */
export function formatDay(ms: number, timeZone: string | undefined, withYear = false): string {
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return '—';
  const parts = partsIn(d, timeZone, {
    weekday: 'short', day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}),
  });
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return plainSpaces(`${get('weekday')} ${get('day')} ${get('month')}${withYear ? ` ${get('year')}` : ''}`);
}

/**
 * "2:00 PM PDT, Sat 26 Sep" — the valid time of a forecast, in the site's
 * zone, with the year when `withYear` (an ERA5 date, which can be any day
 * back to 1940); "—" for a time no Date can hold. The strip renders this from
 * a session record, where a finite but enormous `validUnix` made both Intl
 * calls throw (the UTC retry included) and took the Launch panel down on
 * every load of that session. `validWeatherSnapshot` refuses such a record
 * now; this refuses to be the thing that throws whatever reaches it.
 */
export function formatValidTime(unix: number, timeZone: string, withYear = false): string {
  const d = new Date(unix * 1000);
  if (!Number.isFinite(d.getTime())) return '—';
  // The time and the day in the SAME zone: an unknown name is UTC for both.
  let zone: string = timeZone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
  } catch {
    zone = 'UTC';
  }
  const time = partsIn(d, zone, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
    .map((p) => p.value).join('');
  return plainSpaces(`${time}, ${formatDay(d.getTime(), zone, withYear)}`);
}

/** Great-circle distance (m) — how far the answering grid point is from the place. */
export function distanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = 6371008.8;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * "NNW" for 331° — one of 16 compass points, for the wind-from context line and
 * the wind profile. The landing bearing names 8 on purpose (SimResults.tsx's
 * compassPoint8 says why).
 */
export function compassPoint(deg: number): string {
  const points = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  return points[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16]!;
}

// --------------------------------------------------------- the elevations

/**
 * The elevation(s) to ask the forecast for. The app flies the pad at its SITE
 * altitude, so that is always one of them; the terrain model's ground height
 * is the other when the two disagree by more than the model's own noise —
 * one request either way, and the review offers the choice. Asking at the
 * ground height alone would hand back air for a pad the app is not flying;
 * asking at the site alone, when the site is the default 0, is sea-level air
 * at a high pad (the trap this module's header describes).
 */
export function requestElevations(siteM: number, demM: number | null): number[] {
  if (demM === null || Math.abs(siteM - demM) <= ELEVATION_AGREE_M) return [siteM];
  return [siteM, demM];
}

// ---------------------------------------------------------------- fetchers

/** How the thin fetchers below are called — every one cancellable and injectable. */
export interface FetchOpts {
  units?: UnitSelection;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/**
 * The request options every Open-Meteo call uses: never cached by the browser
 * (a forecast served stale as fresh is the worst failure this feature has — the
 * short in-memory reuse below is keyed and timed), no cookies, no referrer —
 * the place is the only thing that should travel.
 */
const REQUEST = { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' } as const;

/**
 * The status line of a non-2xx answer, in the user's words. A body that was
 * not JSON (`json` undefined — a server's error page, see `getJsonCapped`)
 * has no reason to quote, so it reads as the bare status whatever it is.
 */
function httpError(status: number, json: unknown): WeatherError {
  if (json === undefined) return new WeatherError('http', `Open-Meteo answered HTTP ${status}.`);
  const reason = refusalReason(json) ?? (isObj(json) && typeof json['reason'] === 'string' ? json['reason'] : null);
  if (status === 400) return new WeatherError('refused', `Open-Meteo refused the request: ${reason ?? 'no reason given'}.`);
  // The status first, and the reason after it: a 500's reason alone read
  // "Internal. Your launch conditions are unchanged." — naming neither
  // Open-Meteo nor what went wrong (review of 2026-09-23).
  return new WeatherError('http', `Open-Meteo answered HTTP ${status}${reason !== null ? `: ${reason}` : ''}.`);
}

/**
 * Answers reused for ten minutes, keyed on the whole request URL — so on the
 * place (3 dp), the elevations, the dates and the endpoint. Changing the hour
 * asks for nothing; pressing Fetch twice in a minute asks once. Only
 * successful answers are kept.
 */
const answers = new Map<string, { at: number; value: unknown }>();

/** Forget every reused answer (tests; nothing in the app needs it). */
export function clearWeatherCache(): void {
  answers.clear();
}

async function cachedWithTime<T>(url: string, load: () => Promise<T>, now: () => number = Date.now): Promise<{ at: number; value: T }> {
  const nowMs = now();
  const hit = answers.get(url);
  if (hit && nowMs >= hit.at && nowMs - hit.at < CACHE_TTL_MS) return { at: hit.at, value: hit.value as T };
  const value = await load();
  const at = now();
  for (const [key, entry] of answers) {
    if (at - entry.at >= CACHE_TTL_MS) answers.delete(key);
  }
  answers.set(url, { at, value });
  return { at, value };
}

async function cached<T>(url: string, load: () => Promise<T>, now: () => number = Date.now): Promise<T> {
  return (await cachedWithTime(url, load, now)).value;
}

/** A place search. Throws NetError / WeatherError. */
async function fetchGeocode(name: string, countryCode: string | undefined, o: FetchOpts = {}): Promise<GeoPlace[]> {
  const a = await getJsonCapped(geocodeUrl(name, countryCode), { ...REQUEST, ...o, timeoutMs: REQUEST_TIMEOUT_MS });
  if (a.status < 200 || a.status >= 300) throw httpError(a.status, a.json);
  return parseGeocode(a.json);
}

/** Ask only for the metadata needed to plan a date on the site's calendar. */
async function fetchSiteTimezone(latitudeDeg: number, longitudeDeg: number, o: FetchOpts):
    Promise<{ timezone: string } | { offsetSeconds: number }> {
  const url = `${FORECAST_API}?latitude=${dp3(latitudeDeg)}&longitude=${dp3(longitudeDeg)}&timezone=auto&forecast_days=1`;
  return cached(url, async () => {
    const a = await getJsonCapped(url, { ...REQUEST, ...o, timeoutMs: REQUEST_TIMEOUT_MS });
    if (a.status < 200 || a.status >= 300) throw httpError(a.status, a.json);
    const timezone = usableTimeZone(isObj(a.json) ? a.json['timezone'] : undefined);
    if (timezone) return { timezone };
    const offsetSeconds = isObj(a.json) ? finiteOrNull(a.json['utc_offset_seconds']) : null;
    if (offsetSeconds !== null && offsetSeconds >= -12 * 3600 && offsetSeconds <= 14 * 3600) return { offsetSeconds };
    throw new WeatherError('shape', 'Open-Meteo’s answer had no usable time zone for this site.');
  }, o.now);
}

/** The terrain model's ground height, or null on ANY failure but a cancel — it is advice, not data. */
export async function fetchElevation(latitudeDeg: number, longitudeDeg: number, o: FetchOpts = {}): Promise<number | null> {
  const url = elevationUrl(latitudeDeg, longitudeDeg);
  try {
    return await cached(url, async () => {
      const a = await getJsonCapped(url, { ...REQUEST, ...o, timeoutMs: REQUEST_TIMEOUT_MS });
      const e = a.status >= 200 && a.status < 300 ? parseElevation(a.json) : null;
      if (e === null) throw new WeatherError('shape', 'no elevation'); // not cached
      return e;
    }, o.now);
  } catch (err) {
    if (isCancel(err)) throw err;
    return null;
  }
}

async function fetchForecastWithTime(q: Parameters<typeof forecastUrl>[0], o: FetchOpts = {}): Promise<{ at: number; value: ForecastVariant[] }> {
  const url = forecastUrl(q);
  return cachedWithTime(url, async () => {
    const a = await getJsonCapped(url, { ...REQUEST, ...o, timeoutMs: REQUEST_TIMEOUT_MS });
    if (a.status < 200 || a.status >= 300) throw httpError(a.status, a.json);
    return parseForecast(a.json, q.elevationsM, o.units);
  }, o.now);
}

/** The forecast (or archive) for one place at one or two elevations. Throws NetError / WeatherError. */
// Exported as the error-text tests' entry point to the forecast fetcher.
export async function fetchForecast(q: Parameters<typeof forecastUrl>[0], o: FetchOpts = {}): Promise<ForecastVariant[]> {
  return (await fetchForecastWithTime(q, o)).value;
}

/** Everything one Fetch press brings back. */
export interface WeatherAnswer {
  endpoint: Endpoint;
  /** The site's calendar date asked about. */
  date: string;
  /** The terrain model's ground height at the place, or null when it could not be had. */
  demM: number | null;
  /** The elevations asked for, in request order — `variants` matches it index for index. */
  elevationsM: number[];
  variants: ForecastVariant[];
  /** The usable zone from the answer or place, or UTC when neither is usable. */
  timezone: string;
  /** ISO 8601 UTC timestamp when the forecast response was retrieved (or originally cached). */
  retrievedAt: string;
}

/** A date no endpoint answers. */
export class DateRefusal extends Error {
  readonly reason: 'too-far-ahead' | 'too-early' | 'bad-date';
  constructor(reason: 'too-far-ahead' | 'too-early' | 'bad-date', lastDate?: string) {
    super(reason === 'too-far-ahead' && lastDate
      ? `Open-Meteo forecasts up to ${new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC',
        day: 'numeric', month: 'long' }).format(new Date(`${lastDate}T00:00:00Z`))}.`
      : DATE_REFUSAL[reason]);
    this.name = 'DateRefusal';
    this.reason = reason;
  }
}

/**
 * One Fetch press: resolve the site's date window and get the terrain height
 * and weather. Only dates that depend on an unknown zone need its metadata.
 */
export async function fetchWeather(q: {
  place: Pick<WeatherPlace, 'latitudeDeg' | 'longitudeDeg' | 'timezone'>;
  /** The site altitude the flight flies (padAir's, clamped). */
  siteM: number;
  date: string | undefined;
  /** Fetch again can carry the original instant before its site zone is known. */
  dateInstantMs?: number;
  /** An explicit calendar date for callers that already know the site's today. */
  today?: string;
}, o: FetchOpts = {}): Promise<WeatherAnswer> {
  if (q.date !== undefined) {
    if (!parseYmd(q.date)) throw new DateRefusal('bad-date');
    if (q.date < ARCHIVE_FIRST_DATE) throw new DateRefusal('too-early');
  }
  const { latitudeDeg, longitudeDeg } = q.place;
  const now = (o.now ?? Date.now)();
  let timezone = usableTimeZone(q.place.timezone);
  let today = q.today;
  if (today === undefined && timezone === undefined && q.date !== undefined) {
    // Site calendars span UTC−12 to UTC+14. The earliest archive window is
    // valid at any site. A forecast window needs the zone if its bounds vary.
    const earliest = ymdInZone(now - 12 * 3600_000, 'UTC');
    const latest = ymdInZone(now + 14 * 3600_000, 'UTC');
    if (q.date > addDaysYmd(latest, FORECAST_DAYS_AHEAD)) throw new DateRefusal('too-far-ahead');
    const window = planDateWindow(q.date, earliest);
    if (window.ok && window.endpoint === 'archive') today = earliest;
    else if (window.ok) {
      const latestWindow = planDateWindow(q.date, latest);
      if (latestWindow.ok && latestWindow.endpoint === 'forecast'
        && latestWindow.startDate === window.startDate && latestWindow.endDate === window.endDate) today = earliest;
    }
  }
  const dateInstantMs = q.date === undefined ? q.dateInstantMs : undefined;
  if (today === undefined || (dateInstantMs !== undefined && timezone === undefined)) {
    if (timezone) today = ymdInZone(now, timezone);
    else {
      const siteClock = await fetchSiteTimezone(latitudeDeg, longitudeDeg, o).catch((err: unknown) => {
        if (dateInstantMs === undefined || isCancel(err)) throw err;
        return null;
      });
      timezone = siteClock && 'timezone' in siteClock ? siteClock.timezone : undefined;
      // An offset from the metadata is for today only.
      const offset = siteClock && 'offsetSeconds' in siteClock ? siteClock.offsetSeconds : 0;
      today ??= timezone ? ymdInZone(now, timezone) : ymdInZone(now + offset * 1000, 'UTC');
    }
  }
  const date = q.date ?? (dateInstantMs === undefined ? today : ymdInZone(dateInstantMs, timezone ?? 'UTC'));
  const w = planDateWindow(date, today);
  if (!w.ok) throw new DateRefusal(w.reason, timezone ? addDaysYmd(today, FORECAST_DAYS_AHEAD) : undefined);
  const demM = await fetchElevation(q.place.latitudeDeg, q.place.longitudeDeg, o);
  const elevationsM = requestElevations(q.siteM, demM);
  const { at, value: variants } = await fetchForecastWithTime({
    endpoint: w.endpoint, latitudeDeg: q.place.latitudeDeg, longitudeDeg: q.place.longitudeDeg,
    elevationsM, startDate: w.startDate, endDate: w.endDate,
  }, o);
  const answerZone = variants.map(variant => usableTimeZone(variant.timezone)).find(zone => zone !== undefined);
  const resolvedZone = answerZone ?? timezone ?? 'UTC';
  return {
    endpoint: w.endpoint,
    date: dateInstantMs === undefined ? date : ymdInZone(dateInstantMs, resolvedZone),
    demM, elevationsM, variants, timezone: resolvedZone,
    retrievedAt: new Date(at).toISOString(),
  };
}
