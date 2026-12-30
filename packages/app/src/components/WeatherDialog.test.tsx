// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { DEFAULT_CONDITIONS, type LaunchConditions } from './LaunchPanel.js';
import { WeatherDialog, WEATHER_DIALOG_COPY } from './WeatherDialog.js';
import { WeatherSkyInfo } from './WeatherSkyInfo.js';
import { fieldText, gustNote } from './weatherText.js';
import { INITIAL_UNITS } from '../prefs/units.js';
import { ALOFT_VARS, HOURLY_VARS, SKY_VARS, clearWeatherCache, parseForecast, ymdInZone, type WeatherPlace } from '../services/openMeteo.js';
import { applyProposal, undoApply, validWeatherSnapshot, type WeatherPatch, type WeatherSnapshot } from '../services/weatherSnapshot.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The ☁ Get weather dialog end to end, on answers captured from Open-Meteo on
 * 2026-09-22 — no request leaves the test: every one goes to a fake fetch that
 * serves a fixture and records the URL. The clock is 18:00 UTC on 22 Sep 2026.
 */

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(here, '..', 'services', '__fixtures__', 'open-meteo', name), 'utf8'));
const NOW = Date.UTC(2026, 8, 22, 18);
const SAT_2PM = Date.UTC(2026, 8, 26, 21) / 1000;

type Route = (url: string) => { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>;
const GERLACH: Route = (u) => (u.includes('geocoding-api') ? { body: fixture('geocode-gerlach.json') }
  : u.includes('/v1/elevation') ? { body: { elevation: [1202.0] } }
    : { body: fixture('forecast-gerlach-0-1202m.json') });

let host: HTMLDivElement;
let root: Root;
let urls: string[];
let zoneUrls: string[];
let applied: { patch: WeatherPatch; snapshot: WeatherSnapshot }[];
let closed: number;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  urls = [];
  zoneUrls = [];
  applied = [];
  closed = 0;
  clearWeatherCache();
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
});

function render(opts: { launch?: LaunchConditions; route?: Route; geolocation?: Pick<Geolocation, 'getCurrentPosition'> | null;
    initialPlace?: WeatherPlace; initialHour?: { validUnix: number; timezone: string }; now?: () => number;
    siteClock?: { timezone: string; utc_offset_seconds?: number } } = {}) {
  const route = opts.route ?? GERLACH;
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    const params = new URL(url).searchParams;
    if (params.has('forecast_days')) {
      zoneUrls.push(url);
      const lon = Number(params.get('longitude'));
      const timezone = lon > 170 ? 'Pacific/Auckland' : lon > 130 ? 'Asia/Tokyo'
        : lon > 70 ? 'Asia/Kolkata' : lon > -100 ? 'America/New_York' : 'America/Los_Angeles';
      return Response.json(opts.siteClock ?? { timezone });
    }
    urls.push(url);
    const { status = 200, body } = await route(url);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  act(() => {
    root.render(
      <PrefsProvider>
        <WeatherDialog launch={opts.launch ?? DEFAULT_CONDITIONS} fetchImpl={fetchImpl} now={opts.now ?? (() => NOW)}
          geolocation={opts.geolocation === undefined ? null : opts.geolocation}
          initialPlace={opts.initialPlace} initialHour={opts.initialHour}
          onApply={(patch, snapshot) => { applied.push({ patch, snapshot }); }}
          onClose={() => { closed++; }} />
      </PrefsProvider>,
    );
  });
}

const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
it.each(['40.6524, -119.3551', 'Gerlach'])('BL-2 announces a single place selected from %s', async query => {
  const { results } = fixture('geocode-gerlach.json') as { results: unknown[] };
  render({ route: () => ({ body: { results: results.slice(0, 1) } }) });
  const regions = new Set(host.querySelectorAll('[role="status"]'));
  typeInto(q('input[aria-label="Place"]'), query);
  act(() => button('Search')!.click());
  if (query.startsWith('40')) {
    expect(host.textContent).not.toContain('Asking Open-Meteo');
    expect(urls).toEqual([]);
  }
  await settle();
  const note = [...regions].find(region => region.textContent?.includes('Selected'));
  expect(note?.textContent).toMatch(query.startsWith('40') ? /40\.652° N.*119\.355° W/ : /Gerlach/);
});
it('keeps the location outcome in an established status region', async () => {
  render({ geolocation: null });
  const regions = new Set(host.querySelectorAll('[role="status"]'));
  await act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Use my location'))!.click(); });
  const note = [...host.querySelectorAll('[role="status"]')].find(el => el.textContent?.includes('location') && el.textContent.trim());
  expect(note).toBeDefined();
  expect(regions.has(note!)).toBe(true);
});
const q = <T extends Element>(sel: string) => host.querySelector<T>(sel);
const button = (text: string | RegExp) => [...host.querySelectorAll('button')]
  .find((b) => (typeof text === 'string' ? b.textContent?.trim() === text : text.test(b.textContent ?? '')));
const click = async (el: Element | undefined | null) => {
  expect(el, 'element to click').toBeTruthy();
  await act(async () => { (el as HTMLElement).click(); });
  await settle();
};
function typeInto(el: HTMLInputElement | null, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el!.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
function choose(el: HTMLSelectElement | null, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value);
    el!.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
const row = (key: string) => q(`tr[data-row="${key}"]`);
const GERLACH_PLACE: WeatherPlace = { label: 'Gerlach, Nevada, US', latitudeDeg: 40.65157, longitudeDeg: -119.35519, method: 'search' };
const RENO: WeatherPlace = { label: 'Reno, Nevada, US', latitudeDeg: 39.52963, longitudeDeg: -119.8138,
  method: 'search', timezone: 'America/Los_Angeles' };

it('S3b-1 requires a new fetch if the site altitude changes during a fetch', async () => {
  const launch = { ...DEFAULT_CONDITIONS, launchAltitudeM: 1202 };
  let reply!: (response: { body: unknown }) => void;
  const route: Route = url => url.includes('/v1/elevation')
    ? { body: { elevation: [1202] } }
    : new Promise(resolve => { reply = resolve; });
  render({ launch, route, initialPlace: RENO });
  typeInto(q('input[type="date"]'), '2026-09-26');
  await click(button('Fetch'));
  render({ launch: DEFAULT_CONDITIONS, route, initialPlace: RENO });
  const variants = fixture('forecast-gerlach-0-1202m.json') as unknown[];
  await act(async () => { reply({ body: variants[1] }); });
  await settle();
  expect(row('pressureHPa')).toBeNull();
  expect(button('Apply')?.disabled ?? true).toBe(true);
  expect(button('Fetch')?.disabled).toBe(false);
  expect(applied).toEqual([]);
});

it('S3b-1 keeps October 8 for Tokyo coordinates when it is still September 22 in New York', async () => {
  const DateTimeFormat = Intl.DateTimeFormat;
  vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (locales, options) {
    return new DateTimeFormat(locales, { ...options, timeZone: options?.timeZone ?? 'America/New_York' });
  });
  expect(ymdInZone(NOW, undefined)).toBe('2026-09-22');
  expect(ymdInZone(NOW, 'Asia/Tokyo')).toBe('2026-09-23');
  const [captured] = fixture('forecast-gerlach-0-1202m.json') as { hourly: { time: number[] } }[];
  const firstHour = Date.UTC(2026, 9, 8, 0) / 1000;
  render({ route: url => url.includes('/v1/elevation') ? { body: { elevation: [0] } } : { body: {
    ...captured, latitude: 35.68, longitude: 139.69, timezone: 'Asia/Tokyo', utc_offset_seconds: 9 * 3600,
    hourly: { ...captured!.hourly, time: captured!.hourly.time.map((_, i) => firstHour + i * 3600) },
  } } });
  typeInto(q('input[aria-label="Place"]'), '35.68, 139.69');
  await click(button('Search'));
  typeInto(q('input[type="date"]'), '2026-10-08');
  await click(button('Fetch'));
  expect(zoneUrls).toHaveLength(1);
  expect(urls).toHaveLength(2);
  const forecast = new URL(urls[1]!);
  expect(forecast.searchParams.get('end_date')).toBe('2026-10-08');
  expect(forecast.searchParams.get('timezone')).toBe('auto');
  expect(q<HTMLInputElement>('input[type="date"]')?.value).toBe('2026-10-08');
  expect(row('pressureHPa')).not.toBeNull();
});

it('S7d-b8 uses Auckland’s date on Fetch for pasted coordinates, and keeps a typed date', async () => {
  const [captured] = fixture('forecast-gerlach-0-1202m.json') as Record<string, unknown>[];
  render({ now: () => Date.UTC(2026, 11, 5, 11, 30), route: url => url.includes('/v1/elevation')
    ? { body: { elevation: [0] } } : { body: { ...captured, timezone: 'Pacific/Auckland' } } });
  typeInto(q('input[aria-label="Place"]'), '-36.84846, 174.76333');
  await click(button('Search'));
  const date = q<HTMLInputElement>('input[type="date"]')!;
  expect(date.value).toBe('');
  expect(zoneUrls).toEqual([]);
  expect(urls).toEqual([]);
  await click(button('Fetch'));
  expect(date.value).toBe('2026-12-06');
  expect(urls.at(-1)).toContain('start_date=2026-12-05&end_date=2026-12-07');
  expect(zoneUrls).toHaveLength(1);
  expect(Object.fromEntries(new URL(zoneUrls[0]!).searchParams)).toEqual({
    latitude: '-36.848', longitude: '174.763', timezone: 'auto', forecast_days: '1',
  });
  typeInto(date, '2026-12-21');
  await click(button('Fetch'));
  expect(date.value).toBe('2026-12-21');
  expect(urls.at(-1)).toContain('start_date=2026-12-20&end_date=2026-12-21');
  expect(zoneUrls).toHaveLength(1);
});

it('S3b-13 ignores geolocation callbacks after unmount before reading the fix', async () => {
  let ok!: PositionCallback;
  const coords = vi.fn(() => ({ latitude: 40, longitude: -119, accuracy: 30 }));
  render({ geolocation: { getCurrentPosition: callback => { ok = callback; } } });
  await click(button(/Use my location/));
  act(() => root.render(null));
  act(() => ok({ get coords() { return coords(); }, timestamp: NOW } as GeolocationPosition));
  expect(coords).not.toHaveBeenCalled();
  expect(applied).toEqual([]);
});

it('S3b-14 offers the design site with a committed longitude at the default latitude', async () => {
  render({ launch: { ...DEFAULT_CONDITIONS, longitudeDeg: -81.38 } });
  await click(button(/^This design’s site/));
  expect(button('Fetch')?.disabled).toBe(false);
});

const LEM_SITE = { ...DEFAULT_CONDITIONS, latitudeDeg: 26.380273, longitudeDeg: 80.126879, launchAltitudeM: 3.048 };
// Synthetic terrain/zone evidence from the research, not measured Open-Meteo heights.
const LEM_WEATHER: Route = (u) => {
  const params = new URL(u).searchParams;
  const west = Number(params.get('longitude')!.split(',')[0]) < 0;
  if (u.includes('/v1/elevation')) return { body: { elevation: [west ? 4 : 125] } };
  const captured = fixture('forecast-gerlach-0-1202m.json') as Record<string, unknown>[];
  const variants = params.get('elevation')!.split(',').map((elevation, i): Record<string, unknown> => ({
    ...captured[i], latitude: 26.38, longitude: west ? -80.13 : 80.13,
    elevation: Number(elevation), timezone: west ? 'America/New_York' : 'Asia/Kolkata',
  }));
  for (const variant of variants) {
    const hourly = variant['hourly'] as Record<string, number[]>;
    const units = variant['hourly_units'] as Record<string, string>;
    hourly['wind_speed_80m'] = hourly['time']!.map(() => west ? 24 : 12);
    hourly['wind_direction_80m'] = hourly['time']!.map(() => west ? 180 : 90);
    units['wind_speed_80m'] = 'm/s';
    units['wind_direction_80m'] = '°';
  }
  return { body: variants.length === 1 ? variants[0] : variants };
};

async function reviewLem(opts: { launch?: LaunchConditions; route?: Route } = {}) {
  vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(240);
  render({ launch: LEM_SITE, route: LEM_WEATHER, ...opts });
  await click(button(/^This design’s site/));
  typeInto(q('input[type="date"]'), '2026-09-26');
  await click(button('Fetch'));
}

describe('device compared with the design site', () => {
  const geo = (longitude = -80.1269) => ({
    getCurrentPosition: vi.fn((ok: PositionCallback) => ok({
      coords: { latitude: 26.38029, longitude, accuracy: 30 },
    } as GeolocationPosition)),
  });

  it('asks only after the location click, selects the precise mirrored site without a request, and writes only on Apply', async () => {
    const geolocation = geo();
    render({ launch: LEM_SITE, route: LEM_WEATHER, geolocation });
    expect(geolocation.getCurrentPosition).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain('the same number, east');
    await click(button(WEATHER_DIALOG_COPY.locate));
    expect(geolocation.getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('You are at 26.38, -80.13; this design’s Longitude is +80.126879 — the same number, east.');
    expect(urls).toEqual([]);
    const useWest = button('Use this design’s site, west')!;
    useWest.focus();
    await click(useWest);
    expect(document.activeElement).toBe(q('input[type="date"]'));
    expect(urls).toEqual([]);
    expect(applied).toEqual([]);
    expect(host.textContent).not.toContain('the same number, east');
    typeInto(q('input[type="date"]'), '2026-09-26');
    await click(button('Fetch'));
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('latitude=26.380&longitude=-80.127');
    await click(button('Apply'));
    expect(applied[0]!.patch).toMatchObject({ latitudeDeg: 26.380273, longitudeDeg: -80.126879 });
    expect(applied[0]!.snapshot.place).toMatchObject({ latitudeDeg: 26.380273, longitudeDeg: -80.126879 });
    expect(LEM_SITE.longitudeDeg).toBe(80.126879);
  });

  it('does not ask for a real eastern design with an eastern device', async () => {
    render({ launch: LEM_SITE, geolocation: geo(80.1269) });
    await click(button(WEATHER_DIALOG_COPY.locate));
    expect(button('Use this design’s site, west')).toBeUndefined();
    expect(urls).toEqual([]);
  });

  it('does not reuse a device fix from a previous dialog or after another place is chosen', async () => {
    render({ launch: LEM_SITE, geolocation: geo(), initialPlace: {
      label: 'Device', method: 'device', latitudeDeg: 26.38, longitudeDeg: -80.13,
    } });
    expect(button('Use this design’s site, west')).toBeUndefined();
    await click(button(WEATHER_DIALOG_COPY.locate));
    expect(button('Use this design’s site, west')).toBeTruthy();
    await click(button(/^This design’s site/));
    expect(button('Use this design’s site, west')).toBeUndefined();
  });

  it('cancel after locating and selecting the mirror leaves the design unchanged', async () => {
    render({ launch: LEM_SITE, geolocation: geo() });
    await click(button(WEATHER_DIALOG_COPY.locate));
    await click(button('Use this design’s site, west'));
    await click(button('Cancel'));
    expect(applied).toEqual([]);
    expect(urls).toEqual([]);
    expect(closed).toBe(1);
  });
});

describe('the design-site longitude check', () => {
  it('announces the longitude check in a region established before the fetch', async () => {
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(240);
    render({ launch: LEM_SITE, route: LEM_WEATHER });
    const regions = new Set(host.querySelectorAll('[role="status"]'));
    await click(button(/^This design’s site/));
    typeInto(q('input[type="date"]'), '2026-09-26');
    await click(button('Fetch'));
    const warning = [...host.querySelectorAll('strong')].find(el => el.textContent === 'Check the longitude’s sign.')!;
    expect(warning).toBeDefined();
    expect(warning.closest('.weather-review')).not.toBeNull();
    expect(regions.has(warning.closest('[role="status"]')!)).toBe(true);
    expect(warning.closest('[role="status"]')!.textContent).not.toContain('Weather is ready to review.');
  });
  it('uses only the chosen site’s existing fetch and shows hemispheres in the review', async () => {
    await reviewLem();
    expect(host.textContent).toContain('Check the longitude’s sign.');
    expect(host.textContent).toContain('Asia/Kolkata');
    expect(host.textContent).toContain('125 m');
    expect(row('latitudeDeg')!.textContent).toContain('26.38027° N');
    expect(row('longitudeDeg')!.textContent).toContain('80.12688° E');
    expect(button('Fetch for 80.127° W instead')).toBeTruthy();
    expect(button('Keep 80.127° E')).toBeTruthy();
    expect(urls).toHaveLength(2);
    expect(urls.every((u) => new URL(u).searchParams.get('longitude')!.startsWith('80.127'))).toBe(true);
    expect(applied).toEqual([]);
    await click(button('Cancel'));
    expect(applied).toEqual([]);
  });

  it('fetches the opposite longitude on click and applies its FULL precision only on Apply', async () => {
    await reviewLem();
    expect(q<HTMLInputElement>('input[aria-label="Apply Winds aloft"]')!.checked).toBe(true);
    expect(q('.wind-profile-table')!.textContent).toContain('90° E');
    const fetchWest = button('Fetch for 80.127° W instead')!;
    fetchWest.focus();
    await click(fetchWest);
    expect(document.activeElement).toBe(q('input[type="date"]'));
    expect(applied).toEqual([]);
    expect(LEM_SITE.longitudeDeg).toBe(80.126879);
    expect(urls).toHaveLength(4);
    expect(urls[2]).toContain('latitude=26.380&longitude=-80.127');
    expect(q('.weather-chosen')!.textContent).toContain('26.380° N, 80.127° W');
    expect(host.textContent).not.toContain('Check the longitude’s sign.');
    expect(host.textContent).toContain('ground here 4 m');
    expect(q('.wind-profile-table')!.textContent).toContain('180° S');
    expect(q('.wind-profile-table')!.textContent).not.toContain('90° E');
    for (const url of urls.filter((u) => u.includes('/v1/forecast'))) {
      expect(new URL(url).searchParams.get('hourly')!.split(',')).toEqual([...HOURLY_VARS, ...ALOFT_VARS, ...SKY_VARS]);
    }
    await click(button('Apply'));
    expect(applied).toHaveLength(1);
    expect(applied[0]!.patch).toMatchObject({ latitudeDeg: 26.380273, longitudeDeg: -80.126879 });
    expect(applied[0]!.snapshot.place).toMatchObject({ latitudeDeg: 26.380273, longitudeDeg: -80.126879 });
    expect(applied[0]!.patch.windLevels).toHaveLength(2);
    expect(applied[0]!.patch.windLevels![1]).toMatchObject({ altitude: 80, speed: 24 });
    // The profile records how its place was chosen (audit 2026-09-30): it
    // outlives the snapshot, and only a searched place owes GeoNames a credit.
    expect(applied[0]!.patch.windProfileSource).toMatchObject({
      kind: 'open-meteo', place: applied[0]!.snapshot.place.label, validUnix: applied[0]!.snapshot.validUnix,
      method: 'coordinates',
    });
    expect(closed).toBe(1);
  });

  it('clears a preceding profile when the corrected site has only surface weather, and Undo restores it', async () => {
    const launch = { ...LEM_SITE, windAverage: 3, windStdDev: 0.2,
      windLevels: [{ altitude: 10, speed: 3, direction: 0, standardDeviation: 0.2 },
        { altitude: 80, speed: 30, direction: 0, standardDeviation: 2 }],
      windProfileSource: { kind: 'ork' as const } };
    await reviewLem({ launch, route: async (url) => {
      const answer = await LEM_WEATHER(url);
      if (url.includes('/v1/forecast') && new URL(url).searchParams.get('longitude')!.startsWith('-')) {
        const variant = answer.body as { hourly: Record<string, number[]> };
        delete variant.hourly['wind_speed_80m'];
        delete variant.hourly['wind_direction_80m'];
      }
      return answer;
    } });
    expect(q('input[aria-label="Apply Winds aloft"]')).toBeTruthy();
    await click(button('Fetch for 80.127° W instead'));
    expect(q('input[aria-label="Apply Winds aloft"]')).toBeNull();
    expect(host.textContent).toContain('Winds aloft are unavailable');
    await click(button('Apply'));
    const { patch, snapshot } = applied[0]!;
    expect(patch.longitudeDeg).toBe(-80.126879);
    expect(patch.windLevels).toEqual([]);
    const next = applyProposal(launch, patch);
    expect(next).not.toHaveProperty('windProfileSource');
    expect(undoApply(next, snapshot)).toEqual(launch);
  });

  it('S7d-b8 r2 preserves the reviewed default date when the corrected site is on a different day', async () => {
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(240);
    let now = Date.UTC(2026, 8, 26, 23, 59);
    render({ launch: LEM_SITE, route: LEM_WEATHER, now: () => now });
    await click(button(/^This design’s site/));
    expect(q<HTMLInputElement>('input[type="date"]')!.value).toBe('');
    await click(button('Fetch'));
    expect(q<HTMLInputElement>('input[type="date"]')!.value).toBe('2026-09-27');
    expect(q('.weather-review')).toBeTruthy();

    now = Date.UTC(2026, 8, 27, 0, 1);
    expect(ymdInZone(now, 'America/New_York')).toBe('2026-09-26');
    await click(button('Fetch for 80.127° W instead'));
    expect(q<HTMLInputElement>('input[type="date"]')!.value).toBe('2026-09-27');
    const requests = urls.filter((u) => u.includes('/v1/forecast')).map((u) => new URL(u).searchParams);
    expect(requests).toHaveLength(2);
    expect(requests[1]!.get('longitude')).toBe('-80.127');
    expect(requests[1]!.get('start_date')).toBe('2026-09-26');
    expect(requests[1]!.get('end_date')).toBe('2026-09-28');
    expect(q('.weather-review h3')!.textContent).toMatch(/27 Sep/);
    expect(button('Apply')!.disabled).toBe(false);
    await click(button('Apply'));
    expect(applied).toHaveLength(1);
    const { patch, snapshot } = applied[0]!;
    expect(patch.longitudeDeg).toBe(-80.126879);
    expect(snapshot.timezone).toBe('America/New_York');
    expect(ymdInZone(snapshot.validUnix * 1000, snapshot.timezone)).toBe('2026-09-27');
    expect(patch.windLevels![1]).toMatchObject({ altitude: 80, speed: 24 });
    expect(patch.windProfileSource).toMatchObject({ validUnix: snapshot.validUnix });
  });

  it('does not offer old east-site weather if the chosen west fetch fails', async () => {
    await reviewLem({ route: (u) => new URL(u).searchParams.get('longitude')!.startsWith('-')
      ? { status: 503, body: {} } : LEM_WEATHER(u) });
    await click(button('Fetch for 80.127° W instead'));
    expect(q('.weather-alert[role="alert"]')!.textContent).toContain('503');
    expect(q('.weather-review')).toBeNull();
    expect(q('.wind-profile')).toBeNull();
    expect(button('Apply')!.disabled).toBe(true);
    expect(applied).toEqual([]);
  });

  it('leaves Longitude out of Apply when its corrected row is unticked', async () => {
    await reviewLem();
    await click(button('Fetch for 80.127° W instead'));
    await click(q('input[aria-label="Apply Longitude"]'));
    await click(button('Apply'));
    expect(applied[0]!.patch).not.toHaveProperty('longitudeDeg');
    expect(applied[0]!.snapshot.place.longitudeDeg).toBe(-80.126879);
  });

  it('disables both sign choices during another request', async () => {
    await reviewLem({ route: (u) => u.includes('geocoding-api')
      ? new Promise(() => {}) : LEM_WEATHER(u) });
    typeInto(q('input[aria-label="Place"]'), 'Another town');
    await click(button('Search'));
    expect(button('Fetch for 80.127° W instead')!.disabled).toBe(true);
    expect(button('Keep 80.127° E')!.disabled).toBe(true);
    await click(q('form button'));
    expect(button('Fetch for 80.127° W instead')!.disabled).toBe(false);
    expect(button('Keep 80.127° E')!.disabled).toBe(false);
  });

  it('lets the user cancel a mirrored fetch and ignores its late answer', async () => {
    let finish: (() => void) | undefined;
    await reviewLem({ route: async (u) => {
      if (new URL(u).searchParams.get('longitude')!.startsWith('-')) {
        await new Promise<void>((resolve) => { finish = resolve; });
      }
      return LEM_WEATHER(u);
    } });
    await click(button('Fetch for 80.127° W instead'));
    expect(host.textContent).toContain('Asking Open-Meteo');
    expect(button('Apply')!.disabled).toBe(true);
    await click(q('.weather-when button'));
    finish!();
    await settle();
    expect(q('.weather-review')).toBeNull();
    expect(applied).toEqual([]);
  });

  it.each(['coordinates', 'device'] as const)('never checks a %s selection, even at the design coordinates', async (method) => {
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(240);
    const launch = { ...LEM_SITE, latitudeDeg: 26.38, longitudeDeg: 80.13 };
    render({ launch, route: LEM_WEATHER, geolocation: {
      getCurrentPosition: (ok) => ok({ coords: { latitude: 26.38, longitude: 80.13, accuracy: 30 } } as GeolocationPosition),
    } });
    await click(button(/^This design’s site/));
    if (method === 'coordinates') {
      typeInto(q('input[aria-label="Place"]'), '26.38, 80.13');
      await click(button('Search'));
    } else await click(button(WEATHER_DIALOG_COPY.locate));
    typeInto(q('input[type="date"]'), '2026-09-26');
    await click(button('Fetch'));
    expect(q('.weather-review')).toBeTruthy();
    expect(host.textContent).not.toContain('Check the longitude’s sign.');
  });

  it('does not flag Kanpur with a matching browser offset, even with an altitude mismatch', async () => {
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-330);
    render({ launch: LEM_SITE, route: LEM_WEATHER });
    await click(button(/^This design’s site/));
    typeInto(q('input[type="date"]'), '2026-09-26');
    await click(button('Fetch'));
    expect(q('.weather-review')).toBeTruthy();
    expect(host.textContent).not.toContain('Check the longitude’s sign.');
  });

  it('drops the suggestion if the design coordinates changed while the dialog was open', async () => {
    await reviewLem();
    render({ launch: { ...LEM_SITE, longitudeDeg: 81 }, route: LEM_WEATHER });
    expect(host.textContent).not.toContain('Check the longitude’s sign.');
    render({ launch: { ...LEM_SITE, latitudeDeg: 27 }, route: LEM_WEATHER });
    expect(host.textContent).not.toContain('Check the longitude’s sign.');
  });

  it('S3b-b7 Keep moves focus to Date, preserves the value and suppresses repeat prompts for that site', async () => {
    const launch = { ...LEM_SITE, longitudeDeg: 80.126881 };
    await reviewLem({ launch });
    const before = [...urls];
    const keep = button('Keep 80.127° E')!;
    keep.focus();
    await click(keep);
    expect(button('Keep 80.127° E')).toBeUndefined();
    expect(document.activeElement).toBe(q('input[type="date"]'));
    expect(urls).toEqual(before);
    expect(applied).toEqual([]);
    await click(button(/^This design’s site/));
    await click(button('Fetch'));
    expect(host.textContent).not.toContain('Check the longitude’s sign.');
    await click(button('Apply'));
    expect(applied[0]!.patch.longitudeDeg).toBe(launch.longitudeDeg);
    act(() => root.unmount());
    root = createRoot(host);
    await reviewLem({ launch });
    expect(host.textContent).not.toContain('Check the longitude’s sign.');
    render({ launch: LEM_SITE, route: LEM_WEATHER });
    await click(button(/^This design’s site/));
    await click(button('Fetch'));
    expect(host.textContent).toContain('Check the longitude’s sign.');
  });
});

/** Search Gerlach, pick the town, fetch Saturday, and show 2 PM. */
async function reviewGerlach(launch?: LaunchConditions) {
  render({ launch });
  typeInto(q('input[aria-label="Place"]'), 'Gerlach, NV');
  choose(q('.weather-country select'), 'US');
  await click(button('Search'));
  await click(button(/^Gerlach, Nevada, US/));
  typeInto(q('input[type="date"]'), '2026-09-26');
  await click(button('Fetch'));
  choose(q('.weather-when select'), String(SAT_2PM));
}

it('N005 weather review and gust note keep four-decimal wind digits', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ fieldPrecision: 4, units: { windspeed: 'm/s' } }));
  render({ initialPlace: GERLACH_PLACE, launch: { ...DEFAULT_CONDITIONS, windAverage: 1.0625 }, route: async u => {
    const response = await GERLACH(u);
    if (u.startsWith('https://api.open-meteo.com/v1/forecast?')) {
      for (const entry of (Array.isArray(response.body) ? response.body : [response.body])) {
        const hourly = (entry as { hourly: Record<string, number[]> }).hourly;
        hourly.wind_speed_10m = hourly.wind_speed_10m!.map(() => 1.0625);
        hourly.wind_gusts_10m = hourly.wind_gusts_10m!.map(() => 8.25);
      }
    }
    return response;
  } });
  typeInto(q('input[type="date"]'), '2026-09-26');
  await click(button('Fetch'));
  choose(q('.weather-when select'), String(SAT_2PM));
  expect(row('windAverage')!.textContent).toContain('1.0625 m/s');
  expect(q('.weather-context')!.textContent).toContain('σ from this gust ≈ 1.0625 m/s');
  expect(applied).toEqual([]);
});

describe('the highlighted button follows the next step (issues-2026-10-13a.md)', () => {
  const lit = () => [...host.querySelectorAll('button.file-btn-primary')].map((b) => b.textContent?.trim());

  it('Dec21:BL-3 announces matches and review in mounted statuses while lighting the next step', async () => {
    render();
    const statuses = [...host.querySelectorAll('[role="status"]')];
    // Before anything is typed: Search is the step, though it cannot be pressed yet.
    expect(lit()).toEqual(['Search']);
    expect(button('Apply')!.disabled).toBe(true);
    typeInto(q('input[aria-label="Place"]'), 'Gerlach, NV');
    choose(q('.weather-country select'), 'US');
    expect(lit()).toEqual(['Search']);
    await click(button('Search'));
    // A list to pick from: no place is chosen yet, so Search stays lit and Apply does not.
    expect(button(/^Gerlach, Nevada, US/)).toBeTruthy();
    const searchStatus = statuses.find(region => /^\d+ places found/.test(region.textContent ?? ''));
    expect(searchStatus?.textContent).toBe(`${q('.weather-places')!.querySelectorAll('li').length} places found. Choose a place.`);
    expect(lit()).toEqual(['Search']);
    const match = button(/^Gerlach, Nevada, US/)!;
    match.focus();
    await click(match);
    expect(document.activeElement).toBe(q('input[type="date"]'));
    expect(lit()).toEqual(['Fetch']);
    typeInto(q('input[type="date"]'), '2026-09-26');
    await click(button('Fetch'));
    expect(q('.weather-review')).toBeTruthy();
    expect(searchStatus?.textContent).toBe('');
    const reviewStatus = statuses.find(region => region.textContent === 'Weather is ready to review.');
    expect(reviewStatus).toBeDefined();
    expect(lit()).toEqual(['Apply']);
    expect(button('Apply')!.disabled).toBe(false);
    // A new date throws the answer away: Fetch is the step again.
    typeInto(q('input[type="date"]'), '2026-09-27');
    expect(reviewStatus?.textContent).toBe('');
    expect(lit()).toEqual(['Fetch']);
  });

  it('opens on Fetch for Fetch again, whose place is already known', () => {
    render({ initialPlace: RENO, initialHour: { validUnix: SAT_2PM, timezone: 'America/Los_Angeles' } });
    expect(lit()).toEqual(['Fetch']);
  });

  it('a disabled primary drops the accent fill, so an unlit step never looks like the next one', () => {
    const css = readFileSync(join(here, '..', 'styles.css'), 'utf8');
    // The disabled state also covers aria-disabled (v0.188: a busy menu opener keeps its focus).
    const dis = String.raw`:is\(:disabled, \[aria-disabled='true'\]\)`;
    const rule = new RegExp(String.raw`\.file-btn-primary${dis},\s*\.file-btn-primary${dis}:hover\s*\{([^}]*)\}`).exec(css);
    expect(rule, 'the disabled-primary rule').toBeTruthy();
    expect(rule![1]).toContain('background: var(--surface-3)');
    expect(css).toMatch(new RegExp(String.raw`\.file-btn${dis}\s*\{[^}]*opacity: 0\.5`));
  });
});

describe('the weather dialog', () => {
  it('omits the information block when the API omits its fields', async () => {
    await reviewGerlach();
    expect(q('section[aria-label="Cloud and visibility information"]')).toBeNull();
    expect(button('Apply')!.disabled).toBe(false);
  });

  it.each([
    ['m', '8.05 km', '1,000 m'], ['ft', '5.00 mi', '3,281 ft'],
    ['km', '8.05 km', '1 km'], ['yd', '5.00 mi', '1,094 yd'], ['mi', '5.00 mi', '0.62 mi'],
  ])('shows the chosen hour in %s units and never applies the readouts', async (distance, visibility, base) => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { distance } }));
    const route: Route = (u) => {
      if (u.includes('/v1/elevation')) return { body: { elevation: [1202] } };
      const body = fixture('forecast-gerlach-0-1202m.json') as {
        hourly: Record<string, number[]>; hourly_units: Record<string, string>;
      }[];
      for (const variant of body) {
        const h = variant.hourly;
        for (const [key, unit, val] of [
          ['cloud_cover', '%', 65], ['cloud_cover_low', '%', 20], ['visibility', 'm', 8046.72],
        ] as const) {
          variant.hourly_units[key] = unit;
          h[key] = h.time!.map((t) => t === SAT_2PM ? val : 0);
        }
        variant.hourly_units.dew_point_2m = '°C';
        h.dew_point_2m = h.temperature_2m!.map((t) => t - 8);
      }
      return { body };
    };
    render({ initialPlace: GERLACH_PLACE, route });
    typeInto(q('input[type="date"]'), '2026-09-26');
    await click(button('Fetch'));
    choose(q('.weather-when select'), String(SAT_2PM));
    const info = () => q('section[aria-label="Cloud and visibility information"]')!;
    expect(info().textContent).toContain('Cloud cover (total): 65%');
    expect(info().textContent).toContain('Cloud cover (low): 20%');
    expect(info().textContent).toContain(`Visibility: ${visibility}`);
    expect(info().textContent).toContain(`Cloud base (estimate): ${base} above the site`);
    expect(info().textContent).toContain('information only');
    expect(info().textContent).toContain('The waiver holder / RSO decides.');
    expect(info().textContent).toContain('At any altitude where clouds or obscuring phenomena of more than five-tenths coverage prevails;');
    expect(info().textContent).toContain('At any altitude where the horizontal visibility is less than five miles;');
    expect(info().textContent).toContain('Into any cloud;');
    expect(info().querySelector('input, button, [role="alert"]')).toBeNull();
    expect(info().querySelector('a')!.href).toBe('https://www.ecfr.gov/current/title-14/chapter-I/subchapter-F/part-101/subpart-C/section-101.25');
    choose(q('.weather-when select'), String(SAT_2PM + 3600));
    expect(info().textContent).toContain('Cloud cover (total): 0%');
    expect(info().textContent).toContain(`Visibility: 0.00 ${distance === 'm' || distance === 'km' ? 'km' : 'mi'}`);
    expect(button('Apply')!.disabled).toBe(false);
    expect(applied).toHaveLength(0);
    await click(button('Apply'));
    expect(applied).toHaveLength(1);
    expect(JSON.stringify(applied[0])).not.toMatch(/cloudCover|visibilityM|dewPointC|cloudBase/);
    expect(Object.keys(applied[0]!.patch).sort()).toEqual([
      'latitudeDeg', 'launchAltitudeM', 'longitudeDeg', 'pressureHPa', 'temperatureC', 'windAverage',
    ]);
    expect(urls.filter((u) => u.includes('/v1/forecast'))).toHaveLength(1);
  });

  it('keeps sky readouts attached to both the selected elevation and hour', async () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { distance: 'm' } }));
    const route: Route = (u) => {
      if (u.includes('/v1/elevation')) return { body: { elevation: [1202] } };
      const body = fixture('forecast-gerlach-0-1202m.json') as {
        hourly: Record<string, (number | null)[]>; hourly_units: Record<string, string>;
      }[];
      body.forEach((variant, elevation) => {
        const h = variant.hourly;
        // Four distinct spreads: site 4/12 °C, ground 8/16 °C at 2/3 PM.
        // At 3 PM different fields disappear at each elevation; 4 PM has none.
        const at = (t: number | null) => t === SAT_2PM ? 0 : t === SAT_2PM + 3600 ? 1 : 2;
        h.temperature_2m = h.time!.map(() => 24);
        for (const [key, unit, values] of [
          ['cloud_cover', '%', elevation ? [65, 85, null] : [15, 35, null]],
          ['cloud_cover_low', '%', elevation ? [20, null, null] : [5, 10, null]],
          ['visibility', 'm', elevation ? [8000, 12000, null] : [4000, null, null]],
          ['dew_point_2m', '°C', elevation ? [16, 8, null] : [20, 12, null]],
        ] as const) {
          variant.hourly_units[key] = unit;
          h[key] = h.time!.map((t) => values[at(t)]!);
        }
      });
      return { body };
    };
    render({ initialPlace: GERLACH_PLACE, route });
    typeInto(q('input[type="date"]'), '2026-09-26');
    await click(button('Fetch'));
    const assertReadouts = (lines: string[]) => {
      const info = q('section[aria-label="Cloud and visibility information"]')!;
      expect([...info.querySelectorAll('ul:first-of-type li')].map((li) => li.textContent)).toEqual(lines);
    };
    const ground2 = ['Cloud cover (total): 65%', 'Cloud cover (low): 20%', 'Visibility: 8.00 km',
      'Cloud base (estimate): 1,000 m above the site.'];
    const site2 = ['Cloud cover (total): 15%', 'Cloud cover (low): 5%', 'Visibility: 4.00 km',
      'Cloud base (estimate): 500 m above the site.'];
    const site3 = ['Cloud cover (total): 35%', 'Cloud cover (low): 10%',
      'Cloud base (estimate): 1,500 m above the site.'];
    const ground3 = ['Cloud cover (total): 85%', 'Visibility: 12.00 km',
      'Cloud base (estimate): 2,000 m above the site.'];
    const altitude = (index: number) => host.querySelectorAll('.weather-altitude input[type="radio"]')[index];
    choose(q('.weather-when select'), String(SAT_2PM));
    assertReadouts(ground2);
    await click(altitude(0));
    assertReadouts(site2);
    choose(q('.weather-when select'), String(SAT_2PM + 3600));
    assertReadouts(site3);
    await click(altitude(1));
    assertReadouts(ground3);
    choose(q('.weather-when select'), String(SAT_2PM));
    assertReadouts(ground2);
    choose(q('.weather-when select'), String(SAT_2PM + 7200));
    expect(q('section[aria-label="Cloud and visibility information"]')).toBeNull();
    await click(altitude(0));
    expect(q('section[aria-label="Cloud and visibility information"]')).toBeNull();
    choose(q('.weather-when select'), String(SAT_2PM));
    assertReadouts(site2);
    expect(urls.filter((u) => u.includes('/v1/forecast'))).toHaveLength(1);
    expect(applied).toHaveLength(0);
  });

  it('writes NOTHING until Apply — a search, a fetch and a Cancel call onApply zero times', async () => {
    await reviewGerlach();
    expect(q('.weather-review')).toBeTruthy();
    await click(button('Cancel'));
    expect(applied).toHaveLength(0);
    expect(closed).toBe(1);
  });

  it('shows Now beside the forecast, and marks the site’s standard fill as such', async () => {
    await reviewGerlach();
    expect(q('.weather-review h3')!.textContent).toBe('Forecast for Gerlach, Nevada, US · 2:00 PM PDT, Sat 26 Sep');
    const t = row('temperatureC')!.textContent!;
    expect(t).toContain('15 °C');
    expect(t).toContain('(standard for 0 m [0 ft])');
    // The terrain was fetched too, and at the default Site altitude of 0 the
    // review starts on the ground height — so the air offered is 1,202 m's.
    expect(t).toContain('23.3 °C');
    expect(row('pressureHPa')!.textContent).toContain('877.2 mbar');
    expect(q<HTMLInputElement>('.weather-altitude input[type="radio"]:checked')!.parentElement!.textContent)
      .toMatch(/Use the ground height, 1,202 m \(3,943\.6 ft\) \(terrain model\)/);
    expect(row('windAverage')!.textContent).toContain('(forecast at 10 m [32.8 ft])');
    expect(row('longitudeDeg')!.textContent).toContain('blank (80.6° W flown)');
    expect(row('latitudeDeg')!.textContent).toContain('(Gerlach, Nevada, US — town centre)');
    const context = q('.weather-context')!.textContent!;
    // The app's wind DOES have a direction — always from the east, the frame
    // Rod aim is measured in — so the line says that, not "no direction"
    // (review of 2026-09-23: the guide said both).
    expect(context).toMatch(new RegExp(`Wind from 294° \\(WNW\\) — ${WEATHER_DIALOG_COPY.windNotApplied}`));
    expect(WEATHER_DIALOG_COPY.windNotApplied).toMatch(/always blows from the east/);
    expect(context).not.toMatch(/no direction/);
    expect(context).toMatch(/Gust 4\.6 m\/s \(15\.092 ft\/s\) \(strongest in the hour before\) — see Wind gusts σ\./);
    // Step 4's preview: offered in the panel after Apply, never set by it.
    // The σ the chip will write, with the digits the σ box will show.
    expect(context).toMatch(/σ from this gust ≈ 0\.95 m\/s \(3\.117 ft\/s\) — offered beside Wind gusts σ\s+once this wind is applied; Apply never sets σ\./);
    expect(context).toMatch(/Forecast grid point 1\.4 km \(0\.9 mi\) from your site\./);
    expect(context).toMatch(/Density altitude 0 m \(0 ft\) → /);
  });

  // A gust no stronger than the wind is common — 30 of the 72 captured hours —
  // and it offers no σ. The review used to point at "Wind gusts σ" anyway, a
  // row that never appears (review of 2026-09-23); it says why there is none.
  it('says there is no σ estimate when the gust is no stronger than the wind', async () => {
    await reviewGerlach();
    choose(q('.weather-when select'), String(Date.UTC(2026, 8, 26, 18) / 1000)); // 11 AM: wind 2.12, gust 1.8
    await settle();
    const context = q('.weather-context')!.textContent!;
    expect(context).toMatch(/Gust 1\.8 m\/s \(5\.906 ft\/s\) \(strongest in the hour before\) — no stronger than this hour’s wind, so there is no σ estimate\./);
    expect(context).not.toMatch(/σ from this gust|see Wind gusts σ/);
  });

  // A date more than 92 days back is answered by the ERA5 archive: the weather
  // as it was, which no heading, column or note may call a forecast (spec
  // §3.1; review of 2026-09-23). The real archive capture for Black Rock.
  it('calls an ERA5 answer a reanalysis, never a forecast', async () => {
    render({
      launch: { ...DEFAULT_CONDITIONS, launchAltitudeM: 1190 },
      route: (u) => (u.includes('/v1/elevation') ? { body: fixture('elevation-blackrock.json') }
        : u.startsWith('https://archive-api.open-meteo.com/v1/archive?') ? { body: fixture('archive-blackrock-2025-06-14.json') }
          : { status: 404, body: { reason: `unexpected ${u}` } }),
    });
    typeInto(q('input[aria-label="Place"]'), '40.87, -119.06');
    await click(button('Search'));
    typeInto(q('input[type="date"]'), '2025-06-14');
    await click(button('Fetch'));
    choose(q('.weather-when select'), String(Date.UTC(2025, 5, 14, 21) / 1000));
    await settle();
    expect(q('.weather-review h3')!.textContent).toBe('ERA5 reanalysis for 40.870° N, 119.060° W · 2:00 PM PDT, Sat 14 Jun 2025');
    expect([...host.querySelectorAll('.weather-review thead th')].at(-1)!.textContent).toBe('Reanalysis');
    expect(row('windAverage')!.textContent).toContain('(reanalysis at 10 m [32.8 ft])');
    expect(q('.weather-context')!.textContent).toMatch(/Reanalysis grid point [\d.]+ km \([\d.]+ mi\) from your site\./);
    // The archive tag is the one place the word may appear: "…not a forecast".
    expect(q('.weather-review')!.textContent!.replace(WEATHER_DIALOG_COPY.archive, '')).not.toMatch(/forecast/i);
  });

  it('applies only the ticked rows, in one write, and never σ', async () => {
    await reviewGerlach({ ...DEFAULT_CONDITIONS, windStdDev: 0.7 });
    await click(q('input[aria-label="Apply Wind avg"]'));
    await click(button('Apply'));
    expect(applied).toHaveLength(1);
    const { patch, snapshot } = applied[0]!;
    expect(patch).toEqual({
      temperatureC: 23.3, pressureHPa: 877.2, latitudeDeg: 40.65157, longitudeDeg: -119.35519, launchAltitudeM: 1202,
    });
    expect(snapshot.applied).toEqual(patch);
    expect(snapshot.fetched).toMatchObject({ windSpeedMs: 1.75, windGustMs: 4.6 });
    expect(snapshot).toMatchObject({ forAltitudeM: 1202, validUnix: SAT_2PM, retrievedAt: new Date(NOW).toISOString() });
    expect(closed).toBe(1);
    // What the dialog remembers for next time: the country, the query, the hour.
    expect(JSON.parse(localStorage.getItem('online-openrocket.weather.v1')!))
      .toEqual({ country: 'US', lastQuery: 'Gerlach, NV', lastHour: 14 });
  });

  it('keeping your own Site altitude applies the air fetched for it', async () => {
    await reviewGerlach();
    await click(q('.weather-altitude input[type="radio"]'));
    expect(row('pressureHPa')!.textContent).toContain('1005.7 mbar');
    await click(button('Apply'));
    expect(applied[0]!.patch).not.toHaveProperty('launchAltitudeM');
    expect(applied[0]!.snapshot.forAltitudeM).toBe(0);
  });

  it('asks three things and no more: the search, the terrain, one forecast at two elevations', async () => {
    await reviewGerlach();
    expect(urls).toHaveLength(3);
    expect(urls[0]).toContain('geocoding-api.open-meteo.com/v1/search?name=Gerlach%2C%20NV&countryCode=US');
    expect(urls[1]).toContain('/v1/elevation?latitude=40.652&longitude=-119.355');
    expect(urls[2]).toContain('elevation=0,1202');
    expect(urls[2]).toContain('start_date=2026-09-25&end_date=2026-09-27');
    // Changing the hour asks for nothing.
    choose(q('.weather-when select'), String(SAT_2PM + 3600));
    await settle();
    expect(urls).toHaveLength(3);
  });

  // THE PRIVACY COPY, held to its two sources (review of 2026-09-23). What the
  // app sends is what these requests carry, so every parameter of every one
  // is named here: a searched name (and country), coordinates, the dates and
  // the elevations, plus fixed settings — nothing else, and nothing from the
  // design. What Open-Meteo does with a request is only ever attributed to
  // its terms, which scripts/check-upstream.mjs §6 re-reads before a release.
  it('sends what the intro says and nothing else, and says what Open-Meteo does only as its terms do', async () => {
    await reviewGerlach({ ...DEFAULT_CONDITIONS, windStdDev: 0.7, launchRodAngleDeg: 5 });
    const DATA = new Set(['name', 'countryCode', 'latitude', 'longitude', 'elevation', 'start_date', 'end_date']);
    const FIXED: Record<string, string> = {
      count: '10', language: 'en', format: 'json', wind_speed_unit: 'ms', temperature_unit: 'celsius',
      timeformat: 'unixtime', timezone: 'auto',
      hourly: [...HOURLY_VARS, ...ALOFT_VARS, ...SKY_VARS].join(','),
    };
    for (const u of urls) {
      for (const [k, v] of new URL(u).searchParams) {
        if (!DATA.has(k)) expect(FIXED[k], `${k}=${v} in ${u}`).toBe(v);
      }
    }
    const { intro } = WEATHER_DIALOG_COPY;
    expect(intro).toMatch(/one hour’s weather/);
    expect(intro).not.toMatch(/forecast/); // an older date is a reanalysis
    expect(intro).toMatch(/a place name you search for, the chosen place’s coordinates, the date and your site altitude — nothing about your rocket/);
    const guide = readFileSync(join(here, '..', '..', 'user-guide.md'), 'utf8');
    const leaves = guide.split('\n').find((l) => l.startsWith('**What leaves your browser.**')) ?? '';
    expect(leaves).toContain('[terms](https://open-meteo.com/en/terms)');
    // Every sentence about Open-Meteo's own handling names the terms as its source.
    const ABOUT_OPEN_METEO = /\blogs?\b|third part|90 days|collect|retain|keeps?\b/i;
    for (const text of [intro, leaves]) {
      const about = text.split(/(?<=\.) (?=[A-Z])/).filter((s) => ABOUT_OPEN_METEO.test(s));
      expect(about.length, text).toBeGreaterThan(0);
      for (const s of about) expect(s, s).toMatch(/terms/);
    }
  });

  it('credits Open-Meteo under CC BY 4.0, and GeoNames once a search was used', async () => {
    render();
    const links = () => [...host.querySelectorAll('.weather-credit a')].map((a) => a.getAttribute('href'));
    expect(links()).toEqual(['https://open-meteo.com/', 'https://creativecommons.org/licenses/by/4.0/']);
    typeInto(q('input[aria-label="Place"]'), 'Gerlach, NV');
    choose(q('.weather-country select'), 'US');
    await click(button('Search'));
    expect(links()).toContain('https://www.geonames.org/');
  });

  it('W4-r42(d) drops the GeoNames credit when typed coordinates replace a searched town', async () => {
    render();
    const links = () => [...host.querySelectorAll('.weather-credit a')].map((a) => a.getAttribute('href'));
    typeInto(q('input[aria-label="Place"]'), 'Gerlach, NV');
    choose(q('.weather-country select'), 'US');
    await click(button('Search'));
    expect(links()).toContain('https://www.geonames.org/');
    typeInto(q('input[aria-label="Place"]'), '40.87, -119.06');
    await click(button('Search'));
    expect(links()).toEqual(['https://open-meteo.com/', 'https://creativecommons.org/licenses/by/4.0/']);
  });

  it('W4-r42(d) keeps the weather credit when a saved place has no label to credit to GeoNames', () => {
    render({ initialPlace: { method: 'search', label: '', latitudeDeg: 40.87, longitudeDeg: -119.06 } });
    const links = [...host.querySelectorAll('.weather-credit a')].map(a => a.getAttribute('href'));
    expect(links).toEqual(['https://open-meteo.com/', 'https://creativecommons.org/licenses/by/4.0/']);
  });

  it('refuses a postal code with no country before asking anyone', async () => {
    render();
    typeInto(q('input[aria-label="Place"]'), '10115');
    choose(q('.weather-country select'), '');
    await click(button('Search'));
    expect(q('.weather-note')!.textContent).toMatch(/^Pick a country first/);
    expect(urls).toEqual([]);
  });

  it('S7d-b8 r2 refuses a date beyond every site’s forecast window without making a request', async () => {
    render();
    const regions = new Set(host.querySelectorAll('[role="status"]'));
    typeInto(q('input[aria-label="Place"]'), '40.87, -119.06');
    await click(button('Search'));
    typeInto(q('input[type="date"]'), '2026-10-09');
    await click(button('Fetch'));
    expect(q('.weather-note')!.textContent).toBe('Open-Meteo forecasts up to 15 days after today at the site.');
    expect(q('.weather-note')!.closest('.weather-when')).not.toBeNull();
    expect(regions.has(q('.weather-note')!.closest('[role="status"]')!)).toBe(true);
    expect(urls).toEqual([]);
    expect(zoneUrls).toEqual([]);
  });

  it('says a failure left everything unchanged, and applies nothing', async () => {
    await (async () => {
      render({ route: (u) => (u.includes('/v1/forecast') ? { status: 500, body: {} } : GERLACH(u)) });
      typeInto(q('input[aria-label="Place"]'), '40.87, -119.06');
      await click(button('Search'));
      await click(button('Fetch'));
    })();
    expect(q('.weather-error')!.textContent).toBe('Open-Meteo answered HTTP 500. Your launch conditions are unchanged.');
    expect(button('Apply')!.hasAttribute('disabled')).toBe(true);
    expect(applied).toHaveLength(0);
  });

  it.each(['cancels', 'settles'])('W4-r44 returns focus to Place when a search %s with an empty query', async outcome => {
    let reply!: (value: { body: unknown }) => void;
    render({ route: () => new Promise(resolve => { reply = resolve; }) });
    const place = q<HTMLInputElement>('input[aria-label="Place"]')!;
    typeInto(place, 'Gerlach, NV');
    await click(button('Search'));
    typeInto(place, '');
    const cancel = q<HTMLButtonElement>('.weather-place button')!;
    cancel.focus();
    if (outcome === 'cancels') await click(cancel);
    reply({ body: fixture('geocode-none.json') });
    await settle();
    expect(button('Search')?.disabled).toBe(true);
    expect(document.activeElement === place).toBe(true);
  });

  it('shows only the LATEST search’s answer, however the network orders them', async () => {
    const pending: Array<(v: { body: unknown }) => void> = [];
    render({ route: () => new Promise((resolve) => { pending.push(resolve); }) });
    typeInto(q('input[aria-label="Place"]'), 'Gerlach, NV');
    choose(q('.weather-country select'), 'US');
    await click(button('Search'));
    // The first search is still out when the second goes; Cancel/Search again.
    await click(button('Cancel'));
    typeInto(q('input[aria-label="Place"]'), 'Nowhere');
    await click(button('Search'));
    expect(pending).toHaveLength(2);
    pending[1]!({ body: fixture('geocode-none.json') });
    await settle();
    pending[0]!({ body: fixture('geocode-gerlach.json') });
    await settle();
    expect(q('.weather-note')!.textContent).toMatch(/^Nothing found/);
    expect(q('.weather-places')).toBeNull();
  });

  it('never shows, or applies, a day the Date box no longer says — a date change cancels a fetch still out', async () => {
    // The forecast request is held; the search and the terrain answer at once.
    const held: Array<(v: { body: unknown }) => void> = [];
    render({ route: (u) => (u.includes('/v1/forecast')
      ? new Promise((resolve) => { held.push(resolve); })
      : GERLACH(u)) });
    typeInto(q('input[aria-label="Place"]'), 'Gerlach, NV');
    choose(q('.weather-country select'), 'US');
    await click(button('Search'));
    await click(button(/^Gerlach, Nevada, US/));
    typeInto(q('input[type="date"]'), '2026-09-26');
    await click(button('Fetch'));
    expect(held).toHaveLength(1);
    expect(urls.at(-1)).toContain('start_date=2026-09-25&end_date=2026-09-27');
    // A slow connection: the user moves the date on before Saturday's answer lands.
    typeInto(q('input[type="date"]'), '2026-09-28');
    await settle();
    held[0]!({ body: fixture('forecast-gerlach-0-1202m.json') });
    await settle();
    expect(q<HTMLInputElement>('input[type="date"]')!.value).toBe('2026-09-28');
    expect(q('.weather-review')).toBeNull();
    expect(button('Apply')!.hasAttribute('disabled')).toBe(true);
    // ...and nothing is left running: Fetch is back, for the new date.
    expect(button('Fetch')).toBeTruthy();
    expect(applied).toHaveLength(0);
  });

  // A PICK FROM THE LIST ENDS A FETCH STILL OUT (audit 2026-09-30). The list
  // was the one place control left live while a fetch ran, and a pick
  // cancelled nothing: the earlier place's answer then passed the sequencer,
  // and Reno's air sat under "Forecast for Gerlach" with Gerlach's
  // coordinates, one Apply away from the launch conditions.
  it('never shows, or applies, one place’s weather under a place picked while it was out', async () => {
    // Reno's air, unmistakable: 31.7 °C every hour.
    const renoAir = (fixture('forecast-gerlach-0-1202m.json') as { hourly: { temperature_2m: number[] } }[])
      .map((v) => ({ ...v, hourly: { ...v.hourly, temperature_2m: v.hourly.temperature_2m.map(() => 31.7) } }));
    const held: Array<(v: { body: unknown }) => void> = [];
    render({ initialPlace: RENO, route: (u) => (u.includes('/v1/forecast')
      ? new Promise((resolve) => { held.push(resolve); })
      : GERLACH(u)) });
    typeInto(q('input[type="date"]'), '2026-09-26');
    typeInto(q('input[aria-label="Place"]'), 'Gerlach, NV');
    choose(q('.weather-country select'), 'US');
    await click(button('Search'));
    // Reno is still the place; Gerlach's results wait in the list.
    expect(q('.weather-chosen')!.textContent).toContain('Reno, Nevada, US');
    await click(button('Fetch'));
    expect(held).toHaveLength(1);
    expect(urls.at(-1)).toContain('latitude=39.530,39.530');
    // A slow connection: the user picks Gerlach before Reno's answer lands.
    await click(button(/^Gerlach, Nevada, US/));
    expect(q('.weather-chosen')!.textContent).toContain('Gerlach, Nevada, US');
    expect(button('Fetch'), 'Fetch is back: nothing is left running').toBeTruthy();
    held[0]!({ body: renoAir });
    await settle();
    expect(q('.weather-review')).toBeNull();
    expect(button('Apply')!.hasAttribute('disabled')).toBe(true);
    // Gerlach's own fetch shows Gerlach's own air, and applies it.
    await click(button('Fetch'));
    expect(urls.at(-1)).toContain('latitude=40.652,40.652');
    held[1]!({ body: fixture('forecast-gerlach-0-1202m.json') });
    await settle();
    expect(q('.weather-review h3')!.textContent).toMatch(/^Forecast for Gerlach, Nevada, US · /);
    expect(row('temperatureC')!.textContent).not.toContain(fieldText('temperatureC', 31.7, INITIAL_UNITS));
    await click(button('Apply'));
    expect(applied).toHaveLength(1);
    expect(applied[0]!.patch.temperatureC).not.toBe(31.7);
    expect(applied[0]!.patch.latitudeDeg).toBe(40.65157);
  });

  it('keeps a place picked while the browser was still locating, whatever the browser answers later', async () => {
    let answer: PositionCallback | undefined;
    render({ geolocation: { getCurrentPosition: (ok) => { answer = ok; } } });
    typeInto(q('input[aria-label="Place"]'), 'Gerlach, NV');
    choose(q('.weather-country select'), 'US');
    await click(button('Search'));
    await click(button(WEATHER_DIALOG_COPY.locate));
    // The permission prompt is still up when the user picks from the list instead.
    await click(button(/^Gerlach, Nevada, US/));
    expect(button(WEATHER_DIALOG_COPY.locate), 'the location request is over').toBeTruthy();
    expect(button(WEATHER_DIALOG_COPY.locate)!.hasAttribute('disabled')).toBe(false);
    await act(async () => { answer!({ coords: { latitude: 39.52963, longitude: -119.8138, accuracy: 30 } } as GeolocationPosition); });
    await settle();
    expect(q('.weather-chosen')!.textContent).toContain('Gerlach, Nevada, US');
    expect(host.textContent).not.toContain('Located to within');
  });

  it.each(['match', 'place field'])('S3b-b7 handles focus on the %s when a device reply clears the matches', async target => {
    let answer!: PositionCallback;
    render({ geolocation: { getCurrentPosition: (ok) => { answer = ok; } } });
    const field = q<HTMLInputElement>('input[aria-label="Place"]')!;
    typeInto(field, 'Gerlach, NV');
    choose(q('.weather-country select'), 'US');
    await click(button('Search'));
    await click(button(WEATHER_DIALOG_COPY.locate));
    const match = button(/^Gerlach, Nevada, US/)!;
    const focused = target === 'match' ? match : field;
    focused.focus();
    expect(document.activeElement).toBe(focused);
    await act(async () => answer({ coords: { latitude: 39.52963, longitude: -119.8138, accuracy: 30 } } as GeolocationPosition));
    expect(host.contains(match)).toBe(false);
    expect(document.activeElement).toBe(target === 'match' ? q('input[type="date"]') : field);
  });

  // A DATE TYPED WHILE A PLACE IS STILL COMING STAYS (review of the audit
  // fixes, 2026-10-01). The place a location fix or a search's one answer
  // brings lands through the render that STARTED the request, whose date had
  // not been touched yet, so it put the Date box back on today — and Fetch
  // then asked for today's weather, not the launch day typed into the box.
  it('keeps a date typed while the browser was still locating', async () => {
    let answer: PositionCallback | undefined;
    render({ initialPlace: RENO, geolocation: { getCurrentPosition: (ok) => { answer = ok; } } });
    expect(q<HTMLInputElement>('input[type="date"]')!.value).toBe('2026-09-22');
    await click(button(WEATHER_DIALOG_COPY.locate));
    // The permission prompt is still up when the user types Saturday.
    typeInto(q('input[type="date"]'), '2026-09-26');
    await act(async () => { answer!({ coords: { latitude: 40.869712, longitude: -119.061288, accuracy: 30 } } as GeolocationPosition); });
    await settle();
    expect(q('.weather-chosen')!.textContent).toContain('40.870° N, 119.060° W');
    expect(q<HTMLInputElement>('input[type="date"]')!.value).toBe('2026-09-26');
    await click(button('Fetch'));
    expect(urls.at(-1)).toContain('start_date=2026-09-25&end_date=2026-09-27');
  });

  it('keeps a date typed while a search was still out', async () => {
    const held: Array<(v: { body: unknown }) => void> = [];
    const gerlachOnly = fixture('geocode-gerlach.json') as { results: unknown[] };
    render({ initialPlace: RENO, route: (u) => (u.includes('geocoding-api')
      ? new Promise((resolve) => { held.push(resolve); })
      : GERLACH(u)) });
    typeInto(q('input[aria-label="Place"]'), 'Gerlach, NV');
    choose(q('.weather-country select'), 'US');
    await click(button('Search'));
    expect(held).toHaveLength(1);
    typeInto(q('input[type="date"]'), '2026-09-26');
    // One place found, so it is chosen without a list.
    held[0]!({ body: { ...gerlachOnly, results: gerlachOnly.results.slice(0, 1) } });
    await settle();
    expect(q('.weather-chosen')!.textContent).toContain('Gerlach, Nevada, US');
    expect(q<HTMLInputElement>('input[type="date"]')!.value).toBe('2026-09-26');
    await click(button('Fetch'));
    expect(urls.at(-1)).toContain('start_date=2026-09-25&end_date=2026-09-27');
  });

  it('can cancel a location request the browser never answers', async () => {
    // A permission prompt left unanswered: neither callback ever runs.
    const silent = { getCurrentPosition: vi.fn() };
    render({ geolocation: silent, initialPlace: { label: 'Gerlach, Nevada, US', latitudeDeg: 40.65157, longitudeDeg: -119.35519, method: 'search' } });
    await click(button(WEATHER_DIALOG_COPY.locate));
    expect(silent.getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(button('Fetch')!.hasAttribute('disabled')).toBe(true);
    await click(button('Cancel'));
    expect(button(WEATHER_DIALOG_COPY.locate)!.hasAttribute('disabled')).toBe(false);
    expect(button('Fetch')!.hasAttribute('disabled')).toBe(false);
    expect(host.textContent).not.toContain('Waiting for your browser’s location');
    expect(closed).toBe(0);
  });

  it('rounds a device position to about 1 km before it is used, and says how close it is', async () => {
    const geo = { getCurrentPosition: vi.fn((ok: PositionCallback) => ok({
      coords: { latitude: 40.869712, longitude: -119.061288, accuracy: 30 },
    } as GeolocationPosition)) };
    render({ geolocation: geo });
    await click(button(WEATHER_DIALOG_COPY.locate));
    expect(q('.weather-chosen')!.textContent).toContain('40.870° N, 119.060° W');
    expect(host.textContent).toContain('Located to within 1.0 km (0.6 mi).');
    expect(urls).toEqual([]);
  });

  it('says so when the browser refuses a location, or has none to give', async () => {
    const refused = { getCurrentPosition: (_ok: PositionCallback, bad?: PositionErrorCallback | null) =>
      bad?.({ code: 1, message: 'denied' } as GeolocationPositionError) };
    render({ geolocation: refused });
    await click(button(WEATHER_DIALOG_COPY.locate));
    expect(host.textContent).toContain(WEATHER_DIALOG_COPY.refused);
    act(() => root.unmount());
    root = createRoot(host);
    render({ geolocation: null });
    await click(button(WEATHER_DIALOG_COPY.locate));
    expect(host.textContent).toContain(WEATHER_DIALOG_COPY.unavailable);
  });

  // FETCH AGAIN (review of 2026-09-23): it opened on TODAY, so a user who
  // applied Saturday 2 PM, moved Site altitude and fetched again got today's
  // 2 PM air for Saturday's launch — and an ERA5 re-fly lost its date
  // altogether. It opens on the applied hour's own date now, and picks that
  // hour, ahead of the hour the dialog last remembered.
  // Stored-state sweep: the remembered country is anything's to write. One the
  // picker cannot show read "Any country" while every search sent it.
  it.each(['ZZ', 'us', ' US'])('forgets a remembered country %j that is not a country code', async country => {
    localStorage.setItem('online-openrocket.weather.v1', JSON.stringify({ country }));
    render({});
    const picked = q<HTMLSelectElement>('.weather-country select')!.value;
    expect(picked).not.toBe(country);
    typeInto(q('input[aria-label="Place"]'), 'Gerlach, NV');
    await click(button('Search'));
    expect(urls[0]).not.toContain(`countryCode=${encodeURIComponent(country)}`);
  });

  it.each(['US', ''])('keeps a remembered country %j', country => {
    localStorage.setItem('online-openrocket.weather.v1', JSON.stringify({ country }));
    render({});
    expect(q<HTMLSelectElement>('.weather-country select')!.value).toBe(country);
  });

  it('opens Fetch again on the applied weather’s date, and picks its hour', async () => {
    localStorage.setItem('online-openrocket.weather.v1', JSON.stringify({ lastHour: 9 }));
    render({
      launch: { ...DEFAULT_CONDITIONS, latitudeDeg: 40.87, longitudeDeg: -119.06 },
      initialPlace: { ...GERLACH_PLACE, timezone: 'America/Los_Angeles' },
      initialHour: { validUnix: SAT_2PM, timezone: 'America/Los_Angeles' },
    });
    expect(q<HTMLInputElement>('input[type="date"]')!.value).toBe('2026-09-26');
    await click(button('Fetch'));
    expect(urls.at(-1)).toContain('start_date=2026-09-25&end_date=2026-09-27');
    expect(q<HTMLSelectElement>('.weather-when select')!.value).toBe(String(SAT_2PM));
    expect(q('.weather-review h3')!.textContent).toBe('Forecast for Gerlach, Nevada, US · 2:00 PM PDT, Sat 26 Sep');
    // Another place keeps the date: it is the launch's, not today's.
    await click(button(/^This design’s site/));
    expect(q<HTMLInputElement>('input[type="date"]')!.value).toBe('2026-09-26');
  });

  it('opens an ERA5 re-fly’s Fetch again on its own date, and asks the archive again', async () => {
    const JUNE_2PM = Date.UTC(2025, 5, 14, 21) / 1000;
    render({
      launch: { ...DEFAULT_CONDITIONS, launchAltitudeM: 1190 },
      route: (u) => (u.includes('/v1/elevation') ? { body: fixture('elevation-blackrock.json') }
        : u.startsWith('https://archive-api.open-meteo.com/v1/archive?') ? { body: fixture('archive-blackrock-2025-06-14.json') }
          : { status: 404, body: { reason: `unexpected ${u}` } }),
      initialPlace: { label: '40.870, −119.060', latitudeDeg: 40.87, longitudeDeg: -119.06, method: 'coordinates', timezone: 'America/Los_Angeles' },
      initialHour: { validUnix: JUNE_2PM, timezone: 'America/Los_Angeles' },
    });
    expect(q<HTMLInputElement>('input[type="date"]')!.value).toBe('2025-06-14');
    await click(button('Fetch'));
    expect(urls.at(-1)).toMatch(/^https:\/\/archive-api\.open-meteo\.com\/v1\/archive\?/);
    expect(q<HTMLSelectElement>('.weather-when select')!.value).toBe(String(JUNE_2PM));
    expect(q('.weather-review h3')!.textContent).toBe('ERA5 reanalysis for 40.870° N, 119.060° W · 2:00 PM PDT, Sat 14 Jun 2025');
  });

  // ☁ Get weather opens on today — the SITE's today, once the last place's
  // zone is known: 18:00 UTC on the 22nd is already the 23rd at UTC+14.
  it('opens ☁ Get weather on today at the last place', () => {
    render({ initialPlace: { ...GERLACH_PLACE, timezone: 'Pacific/Kiritimati' } });
    expect(q<HTMLInputElement>('input[type="date"]')!.value).toBe('2026-09-23');
  });

  it.each(['America/Los_Angeles', 'Not/AZone'])('Dec21:S7d-4 fetches the saved instant with metadata zone %s', async timezone => {
    const saved = Date.UTC(2025, 5, 15, 4) / 1000;
    render({
      launch: { ...DEFAULT_CONDITIONS, launchAltitudeM: 1190 },
      route: u => {
        if (u.includes('/v1/elevation')) return { body: fixture('elevation-blackrock.json') };
        const archive = fixture('archive-blackrock-2025-06-14.json') as Record<string, unknown>;
        return { body: { ...archive, timezone } };
      },
      initialPlace: { ...GERLACH_PLACE, timezone: 'Not/AZone' },
      initialHour: { validUnix: saved, timezone: 'Not/AZone' },
      siteClock: { timezone, utc_offset_seconds: -7 * 3600 },
    });
    expect(q<HTMLInputElement>('input[type="date"]')!.value).toBe('');
    await click(button('Fetch'));
    const utc = timezone === 'Not/AZone';
    expect(urls.at(-1)).toContain('archive-api.open-meteo.com');
    expect(new URL(urls.at(-1)!).searchParams.get('start_date')).toBe(utc ? '2025-06-14' : '2025-06-13');
    expect(q<HTMLInputElement>('input[type="date"]')!.value).toBe(utc ? '2025-06-15' : '2025-06-14');
    expect(q<HTMLSelectElement>('.weather-when select')!.value).toBe(String(saved));
    expect(host.textContent!.includes('Date and hours shown in UTC.')).toBe(utc);
  });

  it.each(['initial place', 'chosen place'] as const)('Dec21:S7d-4 defers today for an unusable zone at the %s', async entry => {
    const initialPlace = { ...GERLACH_PLACE, timezone: entry === 'initial place' ? 'Not/AZone' : 'America/Los_Angeles' };
    const geocode = fixture('geocode-gerlach.json') as { results: Record<string, unknown>[] };
    render({ initialPlace, route: u => u.includes('geocoding-api')
      ? { body: { results: [{ ...geocode.results[0], timezone: 'Not/AZone' }] } } : GERLACH(u) });
    if (entry === 'chosen place') {
      typeInto(q('input[aria-label="Place"]'), 'Gerlach');
      await click(button('Search'));
    }
    expect(q<HTMLInputElement>('input[type="date"]')!.value).toBe('');
    expect(host.textContent).toContain('Fetch uses today at the selected site.');
    expect(zoneUrls).toEqual([]);
  });

  it('offers this design’s own site when it has one, and starts from the last place on Fetch again', async () => {
    render({ launch: { ...DEFAULT_CONDITIONS, latitudeDeg: 40.87, longitudeDeg: -119.06 } });
    expect(button(/^This design’s site \(40\.870° N, 119\.060° W\)$/)).toBeTruthy();
    act(() => root.unmount());
    root = createRoot(host);
    render({ initialPlace: { label: 'Gerlach, Nevada, US', latitudeDeg: 40.65157, longitudeDeg: -119.35519, method: 'search' } });
    expect(q('.weather-chosen')!.textContent).toContain('Gerlach, Nevada, US');
    expect(button('Fetch')).toBeTruthy();
  });
});

describe('partial cloud and visibility information', () => {
  const skyFields = [
    ['cloud_cover', '%', 65, 'cloudCoverPct', 'Cloud cover (total): 65%'],
    ['cloud_cover_low', '%', 20, 'cloudCoverLowPct', 'Cloud cover (low): 20%'],
    ['visibility', 'm', 8000, 'visibilityM', 'Visibility: 8.00 km'],
    ['dew_point_2m', '°C', 12, 'dewPointC', 'Cloud base (estimate): 1,000 m above the site.'],
  ] as const;
  const partialCases = skyFields.flatMap(([key]) =>
    (['invalid', 'omitted', 'ragged', 'wrong-unit'] as const).map((kind) => ({ key, kind })));
  it.each(partialCases)('parses and renders valid companions beside $kind $key', ({ key, kind }) => {
    const body = fixture('forecast-blackrock-1190m.json') as { hourly: Record<string, unknown[]>; hourly_units: Record<string, string> };
    body.hourly.temperature_2m = body.hourly.time!.map(() => 20);
    for (const [field, unit, value] of skyFields) {
      body.hourly_units[field] = unit;
      body.hourly[field] = body.hourly.time!.map(() => value);
    }
    if (kind === 'omitted') {
      delete body.hourly[key];
      delete body.hourly_units[key];
    } else if (kind === 'ragged') body.hourly[key]!.pop();
    else if (kind === 'wrong-unit') body.hourly_units[key] = 'wrong';
    else body.hourly[key]![0] = key === 'dew_point_2m' ? -274 : -1;
    const parsed = parseForecast(body, [1190])[0]!.samples[0]!;
    const html = renderToStaticMarkup(<WeatherSkyInfo sample={parsed} distanceUnit="m" />);
    for (const [field, , value, output, line] of skyFields) {
      expect(parsed[output], output).toBe(field === key ? null : value);
      if (field === key) expect(html).not.toContain(line.split(':')[0] + ':');
      else expect(html).toContain(line);
    }
    expect(html).toContain('information only');
  });

  const sample = { unix: SAT_2PM, temperatureC: 20, pressureHPa: 900, windSpeedMs: 1, windGustMs: 2, windFromDeg: 0,
    cloudCoverPct: 65, cloudCoverLowPct: 20, visibilityM: 8000, dewPointC: 12 };
  it('N032 cloud-base altitude is independent of horizontal visibility units', () => {
    const html = renderToStaticMarkup(<WeatherSkyInfo sample={sample} distanceUnit="km" altitudeUnit="ft" />);
    expect(html).toContain('Visibility: 8.00 km');
    expect(html).toContain('Cloud base (estimate): 3,281 ft');
  });
  it.each([
    ['mi', 8000, '4.97 mi'], ['km', 8000, '8.00 km'],
    ['mi', 8046.72, '5.00 mi'], ['km', 8046.72, '8.05 km'],
  ])('renders visibility near five miles in %s at %s m as %s', (distanceUnit, visibilityM, expected) => {
    const html = renderToStaticMarkup(<WeatherSkyInfo sample={{ ...sample, visibilityM }} distanceUnit={distanceUnit} />);
    expect(html).toContain(`<li>Visibility: ${expected}</li>`);
    expect(html).toContain('horizontal visibility is less than five miles');
  });

  it.each([
    ['cloudCoverPct', 'Cloud cover (total):'], ['cloudCoverLowPct', 'Cloud cover (low):'],
    ['visibilityM', 'Visibility:'], ['dewPointC', 'Cloud base (estimate):'], ['temperatureC', 'Cloud base (estimate):'],
  ])('omits only the unavailable %s line', (key, label) => {
    const html = renderToStaticMarkup(<WeatherSkyInfo sample={{ ...sample, [key]: null }} distanceUnit="m" />);
    expect(html).not.toContain(label);
    expect(html).toContain('information only');
    expect(html).toContain(key === 'cloudCoverPct' ? 'Cloud cover (low):' : 'Cloud cover (total):');
  });
  it('does not present supersaturated input as a zero-height cloud base', () => {
    const html = renderToStaticMarkup(<WeatherSkyInfo sample={{ ...sample, dewPointC: 21 }} distanceUnit="m" />);
    expect(html).not.toContain('Cloud base (estimate):');
    expect(html).toContain('Visibility: 8.00 km');
  });
});

describe('gustNote', () => {
  it('points at the σ row only when there is one, and otherwise says why not', () => {
    expect(gustNote(1.75, 4.6)).toBe('see Wind gusts σ.');
    expect(gustNote(3.4, 3.2)).toBe('no stronger than this hour’s wind, so there is no σ estimate.');
    expect(gustNote(3.4, 3.4)).toBe('no stronger than this hour’s wind, so there is no σ estimate.');
    expect(gustNote(2.4, 2.5)).toBe('within Open-Meteo’s 0.1 m/s (0.328 ft/s) resolution of this hour’s wind, so there is no σ estimate.');
    expect(gustNote(0, 2)).toBe('the wind is calm this hour, so there is no σ estimate.');
    expect(gustNote(null, 2)).toBe('Open-Meteo has no wind for this hour, so there is no σ estimate.');
  });
});

// Review of 2026-09-23: in inHg the review's Now read "29.92 inHg" beside
// "25.9 inHg" — the promised two decimals, with the trailing zero stripped.
describe('fieldText, for a pressure', () => {
  const inHg = { ...INITIAL_UNITS, pressure: 'inHg' };
  it('keeps each unit’s decimals, trailing zero included, so the columns line up', () => {
    expect(fieldText('pressureHPa', 1013.25, inHg)).toBe('29.92 inHg');
    expect(fieldText('pressureHPa', 877.2, inHg)).toBe('25.90 inHg');
    expect(fieldText('pressureHPa', 877.2, { ...INITIAL_UNITS, pressure: 'bar' })).toBe('0.8772 bar');
  });
  it('prints a whole number whole, as a field’s bounds are', () => {
    expect(fieldText('pressureHPa', 300, { ...INITIAL_UNITS, pressure: 'mbar' })).toBe('300 mbar');
    expect(fieldText('pressureHPa', 1100, { ...INITIAL_UNITS, pressure: 'mbar' })).toBe('1100 mbar');
  });
});


describe('winds aloft review', () => {
  const route: Route = async (url) => {
    const answer = await GERLACH(url);
    if (!url.includes('/v1/forecast')) return answer;
    const variants = answer.body as { hourly: Record<string, number[]>; hourly_units: Record<string, string> }[];
    for (const v of variants) {
      v.hourly['wind_speed_80m'] = v.hourly['time']!.map(() => 12);
      v.hourly['wind_direction_80m'] = v.hourly['time']!.map(() => 10);
      v.hourly_units['wind_speed_80m'] = 'm/s'; v.hourly_units['wind_direction_80m'] = '°';
    }
    return answer;
  };
  const review = async (launch?: LaunchConditions, weatherRoute = route, archive = false) => {
    render({ launch, route: weatherRoute, initialPlace: GERLACH_PLACE });
    if (archive) {
      typeInto(q('input[type="date"]'), '2025-06-14');
      await click(button('Fetch'));
      return;
    }
    typeInto(q('input[type="date"]'), '2026-09-26');
    await click(button('Fetch'));
    choose(q('.weather-when select'), String(SAT_2PM));
  };
  const existingProfile = (source: 'ork' | 'open-meteo'): LaunchConditions => ({
    ...DEFAULT_CONDITIONS, windAverage: 3, windStdDev: 0.2,
    windLevels: [
      { altitude: 10, speed: 3, direction: 0, standardDeviation: 0.2 },
      { altitude: 800, speed: 20, direction: 0.7, standardDeviation: 0.2 },
    ],
    windProfileSource: source === 'ork' ? { kind: 'ork' }
      : { kind: 'open-meteo', place: 'Previous site', validUnix: SAT_2PM - 3600, surfaceFromDeg: 270 },
  });
  const archiveRoute: Route = (url) => url.includes('/v1/elevation')
    ? { body: { elevation: [1190] } }
    : { body: fixture('archive-blackrock-2025-06-14.json') };
  const selections = [
    ['temperatureC'], ['pressureHPa'], ['latitudeDeg', 'longitudeDeg'],
    ['temperatureC', 'pressureHPa', 'latitudeDeg', 'longitudeDeg'], [],
  ];
  const preservationCases = (['ork', 'open-meteo'] as const).flatMap((source) =>
    (['aloft', 'surface', 'archive'] as const).flatMap((weather) =>
      selections.map((keys) => ({ source, weather, keys }))));

  it.each(preservationCases)('preserves $source winds for $weather weather when only $keys are selected', async ({ source, weather, keys }) => {
    const launch = { ...existingProfile(source), launchAltitudeM: weather === 'archive' ? 1190 : 0 };
    await review(launch, weather === 'aloft' ? route : weather === 'surface' ? GERLACH : archiveRoute, weather === 'archive');
    if (weather !== 'archive') await click(q('.weather-altitude input[type="radio"]'));
    for (const input of host.querySelectorAll<HTMLInputElement>('.weather-review tr input[type="checkbox"]')) {
      const key = input.closest('tr')!.getAttribute('data-row')!;
      if (input.checked !== keys.includes(key)) await click(input);
    }
    // Keep the site altitude too, so an empty row selection is truly empty.
    expect(button('Apply')!.disabled).toBe(keys.length === 0);
    await click(button('Apply'));
    if (!keys.length) {
      expect(applied).toEqual([]);
      expect(closed).toBe(0);
      return;
    }
    const { patch, snapshot } = applied[0]!;
    expect(Object.keys(patch).sort()).toEqual([...keys].sort());
    for (const receipt of [snapshot.before, snapshot.applied]) {
      expect(receipt).not.toHaveProperty('windLevels');
      expect(receipt).not.toHaveProperty('windProfileSource');
    }
    const next = applyProposal(launch, patch);
    expect(next.windLevels).toBe(launch.windLevels);
    expect(next.windProfileSource).toBe(launch.windProfileSource);
    expect(next.windAverage).toBe(launch.windAverage);
    expect(next.windStdDev).toBe(launch.windStdDev);
    expect(undoApply(next, snapshot)).toEqual(launch);
  });

  it.each([null, -1])('preserves existing winds when the selected hour refuses surface wind %s', async (speed) => {
    const launch = existingProfile('ork');
    await review(launch, async (url) => {
      const answer = await route(url);
      if (url.includes('/v1/forecast')) {
        for (const variant of answer.body as { hourly: Record<string, (number | null)[]> }[]) {
          variant.hourly['wind_speed_10m'] = variant.hourly['time']!.map(() => speed);
        }
      }
      return answer;
    });
    expect(q<HTMLInputElement>('input[aria-label="Apply Wind avg"]')!.disabled).toBe(true);
    await click(button('Apply'));
    const { patch, snapshot } = applied[0]!;
    expect(patch).not.toHaveProperty('windAverage');
    expect(patch).not.toHaveProperty('windLevels');
    expect(patch).not.toHaveProperty('windProfileSource');
    const next = applyProposal(launch, patch);
    expect(next.windLevels).toBe(launch.windLevels);
    expect(next.windProfileSource).toBe(launch.windProfileSource);
    expect(undoApply(next, snapshot)).toEqual(launch);
  });

  it.each(['surface', 'archive', 'calm'] as const)('clears an old profile when applying %s surface wind, with Undo', async (weather) => {
    const launch = { ...existingProfile('open-meteo'), launchAltitudeM: weather === 'archive' ? 1190 : 0 };
    const calmRoute: Route = async (url) => {
      const answer = await GERLACH(url);
      if (url.includes('/v1/forecast')) {
        for (const variant of answer.body as { hourly: Record<string, number[]> }[]) {
          variant.hourly['wind_speed_10m'] = variant.hourly['time']!.map(() => 0);
        }
      }
      return answer;
    };
    await review(launch, weather === 'archive' ? archiveRoute : weather === 'calm' ? calmRoute : GERLACH, weather === 'archive');
    await click(button('Apply'));
    const { patch, snapshot } = applied[0]!;
    expect(patch.windAverage).toBeDefined();
    if (weather === 'calm') expect(patch.windAverage).toBe(0);
    expect(patch.windLevels).toEqual([]);
    const next = applyProposal(launch, patch);
    expect(next.windLevels).toEqual([]);
    expect(next).not.toHaveProperty('windProfileSource');
    expect(undoApply(next, snapshot)).toEqual(launch);
  });

  it('preserves winds through an altitude-only Apply when every weather row is unchecked', async () => {
    const launch = { ...existingProfile('ork'), launchAltitudeM: 0 };
    await review(launch);
    for (const input of host.querySelectorAll<HTMLInputElement>('.weather-review tr input:checked')) await click(input);
    expect(button('Apply')!.disabled).toBe(false);
    await click(button('Apply'));
    const { patch, snapshot } = applied[0]!;
    expect(patch).toEqual({ launchAltitudeM: 1202 });
    const next = applyProposal(launch, patch);
    expect(next.windLevels).toBe(launch.windLevels);
    expect(next.windProfileSource).toBe(launch.windProfileSource);
    expect(undoApply(next, snapshot)).toEqual(launch);
  });

  it.each([false, true])('retains the aloft choice %s while Wind avg is unchecked and rechecked', async (aloft) => {
    const launch = existingProfile('ork');
    await review(launch);
    if (!aloft) await click(q('input[aria-label="Apply Winds aloft"]'));
    await click(q('input[aria-label="Apply Wind avg"]'));
    expect(q<HTMLInputElement>('input[aria-label="Apply Winds aloft"]')!.disabled).toBe(true);
    await click(button('Apply'));
    expect(applied[0]!.patch).not.toHaveProperty('windLevels');
    expect(applyProposal(launch, applied[0]!.patch).windLevels).toBe(launch.windLevels);
    // The harness keeps the dialog mounted after Apply so we can recheck it.
    await click(q('input[aria-label="Apply Wind avg"]'));
    expect(q<HTMLInputElement>('input[aria-label="Apply Winds aloft"]')!.checked).toBe(aloft);
    await click(button('Apply'));
    const { patch, snapshot } = applied[1]!;
    expect(patch.windLevels).toHaveLength(aloft ? 2 : 0);
    const next = applyProposal(launch, patch);
    if (aloft) expect(next.windProfileSource).toMatchObject({ kind: 'open-meteo', place: GERLACH_PLACE.label, method: 'search' });
    else expect(next).not.toHaveProperty('windProfileSource');
    expect(undoApply(next, snapshot)).toEqual(launch);
  });
  it('defaults to ticked, shows levels, strongest wind and compass bearings, and applies and undoes the profile', async () => {
    await review();
    expect(q<HTMLInputElement>('input[aria-label="Apply Winds aloft"]')!.checked).toBe(true);
    expect(q('.wind-profile')!.textContent).toContain('2 levels to 80 m (262.5 ft) above ground, strongest');
    expect(q('.wind-profile-table')!.textContent).toContain('10° N');
    expect(urls).toHaveLength(2);
    await click(button('Apply'));
    const { patch, snapshot } = applied[0]!;
    expect(patch.windLevels).toHaveLength(2);
    expect(patch.windLevels![0]!.speed).toBe(patch.windAverage);
    expect(patch.windProfileSource).toMatchObject({ kind: 'open-meteo', validUnix: SAT_2PM });
    expect(validWeatherSnapshot(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
    expect(undoApply(applyProposal(DEFAULT_CONDITIONS, patch), snapshot)).toEqual(DEFAULT_CONDITIONS);
  });
  it('unticking winds aloft applies surface weather and clears a preceding profile, with Undo', async () => {
    const launch = { ...DEFAULT_CONDITIONS, windAverage: 3, windLevels: [{ altitude: 0, speed: 3, direction: 0 }], windProfileSource: { kind: 'ork' as const } };
    await review(launch);
    await click(q('input[aria-label="Apply Winds aloft"]'));
    await click(button('Apply'));
    expect(applied[0]!.patch.windLevels).toEqual([]);
    expect(undoApply(applyProposal(launch, applied[0]!.patch), applied[0]!.snapshot)).toEqual(launch);
  });
  it('requires the surface wind with the profile and says when levels are unavailable', async () => {
    await review();
    await click(q('input[aria-label="Apply Wind avg"]'));
    expect(q<HTMLInputElement>('input[aria-label="Apply Winds aloft"]')!.disabled).toBe(true);
    await click(button('Apply'));
    expect(applied[0]!.patch.windLevels).toBeUndefined();
    expect(applied[0]!.patch.windAverage).toBeUndefined();
    render({ initialPlace: GERLACH_PLACE });
    clearWeatherCache();
    await click(button('Fetch'));
    expect(host.textContent).toContain('Winds aloft are unavailable');
  });
  it('stamps retrievedAt from the forecast fetch or cache time rather than the Apply click time', async () => {
    let clock = NOW;
    render({ initialPlace: GERLACH_PLACE, initialHour: { validUnix: SAT_2PM, timezone: 'America/Los_Angeles' }, now: () => clock });
    await click(button('Fetch'));
    expect(urls).toHaveLength(2);
    // Advance clock by 7 hours, past midnight UTC, before pressing Apply.
    clock = NOW + 7 * 3600 * 1000;
    await click(button('Apply'));
    expect(applied[0]!.snapshot.retrievedAt).toBe(new Date(NOW).toISOString());

    // Re-fetching within the 10-minute cache window preserves the original fetch timestamp.
    clock = NOW + 5 * 60 * 1000;
    await click(button('Fetch'));
    clock = NOW + 8 * 60 * 1000;
    await click(button('Apply'));
    expect(urls).toHaveLength(2);
    expect(applied[1]!.snapshot.retrievedAt).toBe(new Date(NOW).toISOString());
  });
});


it.each([
  { key: 'pressureHPa', field: 'surface_pressure', value: 299.9, pressure: 'inHg', temperature: '°C', endpoint: 1, sign: -1 },
  { key: 'pressureHPa', field: 'surface_pressure', value: 1100.1, pressure: 'atm', temperature: '°F', endpoint: 2, sign: 1 },
  { key: 'temperatureC', field: 'temperature_2m', value: 60.02, pressure: 'mbar', temperature: '°F', endpoint: 2, sign: 1 },
  { key: 'temperatureC', field: 'temperature_2m', value: -60.02, pressure: 'mbar', temperature: '°C', endpoint: 1, sign: -1 },
])('keeps a refused weather cell outside its displayed range ($field $value)', async c => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { pressure: c.pressure, temperature: c.temperature } }));
  render({ initialPlace: GERLACH_PLACE, route: async u => {
    const answer = await GERLACH(u);
    if (u.includes('/v1/forecast')) {
      for (const variant of answer.body as { hourly: Record<string, number[]> }[]) {
        variant.hourly[c.field] = variant.hourly['time']!.map(() => c.value);
      }
    }
    return answer;
  } });
  typeInto(q('input[type="date"]'), '2026-09-26');
  await click(button('Fetch'));
  const row = q<HTMLTableRowElement>('tr[data-row="' + c.key + '"]')!;
  expect(row.querySelector<HTMLInputElement>('input')!.disabled).toBe(true);
  const cell = row.querySelector('td:last-child')!.textContent!;
  const p = [...cell.matchAll(/([-+\d.,e]+) ([^\s()[\]]+) [([]([-+\d.,e]+) ([^\s()[\]]+)[)\]]/g)];
  if (cell.includes('just above') || cell.includes('just below')) {
    expect(cell).toContain(c.sign < 0 ? 'just below the minimum' : 'just above the maximum');
    expect(p, cell).toHaveLength(2);
    expect(p[0]![0]).not.toBe(p[1]![0]);
    return;
  }
  expect(p, cell).toHaveLength(3);
  for (const i of [1, 3]) {
    const number = (s: string) => Number(s.replaceAll(',', ''));
    expect((number(p[0]![i]!) - number(p[c.endpoint]![i]!)) * c.sign, cell).toBeGreaterThan(0);
  }
});
