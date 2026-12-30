import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { INITIAL_UNITS } from '../prefs/units.js';
import { NETWORK_HOSTS, NetError } from './net.js';
import * as openMeteoModule from './openMeteo.js';
import {
  addDaysYmd, clearWeatherCache, compassPoint, DateRefusal, distanceM, fetchElevation, fetchForecast, fetchWeather,
  forecastUrl, formatDay, formatValidTime, geocodeUrl, hoursOnLocalDate, isDigitsOnly, parseCoordinates, parseElevation,
  MAP_LINK_WITHOUT_COORDINATES, estimatedCloudBaseM,
  parseForecast, parseGeocode, placeFromDevice, placeFromGeo, planDateWindow, requestElevations, searchPlace, SEARCH_COPY,
  usCommaRetry, WeatherError, weatherErrorText, ymdInZone, type HourSample, type WeatherAnswer,
} from './openMeteo.js';

/**
 * services/openMeteo.ts against answers captured from Open-Meteo on
 * 2026-09-22 (`__fixtures__/open-meteo/`). No test here reaches the network:
 * every request goes to a fake `fetchImpl` that serves a fixture, and counts.
 */

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(here, '__fixtures__', 'open-meteo', name), 'utf8'));

/** 14:00 PDT on Sat 26 Sep 2026, the hour the review tests read. */
const SAT_2PM = Date.UTC(2026, 8, 26, 21) / 1000;

/** A fake fetch that answers each request from `route(url)` and records the URLs asked for. */
function fakeFetch(route: (url: string) => { status?: number; body: unknown }) {
  const urls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    urls.push(url);
    const { status = 200, body } = route(url);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  return { fetchImpl, urls };
}

beforeEach(() => { clearWeatherCache(); });
afterEach(() => { vi.useRealTimers(); });

describe('the forecast request', () => {
  const url = forecastUrl({
    endpoint: 'forecast', latitudeDeg: 40.65157, longitudeDeg: -119.35519, elevationsM: [0, 1202],
    startDate: '2026-09-25', endDate: '2026-09-27',
  });

  it('asks for STATION pressure in m/s, unix time and the site’s own zone — and nothing that would mislead', () => {
    expect(url).toContain('surface_pressure');
    expect(url).toContain('wind_speed_unit=ms');
    expect(url).toContain('timeformat=unixtime');
    expect(url).toContain('timezone=auto');
    expect(url).not.toMatch(/pressure_msl|forecast_days|past_days|current=/);
  });

  it('sends the place to 3 decimals, once per elevation', () => {
    expect(url).toContain('latitude=40.652,40.652&longitude=-119.355,-119.355&elevation=0,1202');
    expect(url).toContain('&start_date=2026-09-25&end_date=2026-09-27');
  });

  it('uses only hosts the network surface lists', () => {
    for (const u of [url, geocodeUrl('Gerlach, NV', 'US')]) {
      expect(NETWORK_HOSTS).toContain(new URL(u).origin);
    }
    expect(forecastUrl({ endpoint: 'archive', latitudeDeg: 0, longitudeDeg: 0, elevationsM: [0], startDate: '2000-01-01', endDate: '2000-01-02' }))
      .toMatch(/^https:\/\/archive-api\.open-meteo\.com\//);
  });
});

describe('the date window', () => {
  const today = '2026-09-22';

  it('is the forecast endpoint back to today−92, and the ERA5 archive before that', () => {
    const back92 = addDaysYmd(today, -92);
    expect(planDateWindow(back92, today)).toMatchObject({ ok: true, endpoint: 'forecast', startDate: back92 });
    expect(planDateWindow(addDaysYmd(today, -93), today)).toMatchObject({
      ok: true, endpoint: 'archive', startDate: addDaysYmd(today, -94), endDate: addDaysYmd(today, -93),
    });
  });

  it('asks for D−1 to D+1, clamped to what the endpoint forecasts', () => {
    expect(planDateWindow('2026-09-26', today)).toEqual({ ok: true, endpoint: 'forecast', startDate: '2026-09-25', endDate: '2026-09-27' });
    expect(planDateWindow(addDaysYmd(today, 15), today)).toEqual({
      ok: true, endpoint: 'forecast', startDate: addDaysYmd(today, 14), endDate: addDaysYmd(today, 15),
    });
  });

  it('refuses more than 15 days ahead, and 1939, before any request', async () => {
    expect(planDateWindow(addDaysYmd(today, 16), today)).toEqual({ ok: false, reason: 'too-far-ahead' });
    expect(planDateWindow('1939-12-31', today)).toEqual({ ok: false, reason: 'too-early' });
    expect(planDateWindow('2026-02-30', today)).toEqual({ ok: false, reason: 'bad-date' });
    const f = fakeFetch(() => ({ body: {} }));
    await expect(fetchWeather({
      place: { latitudeDeg: 40.87, longitudeDeg: -119.06 }, siteM: 1190, date: addDaysYmd(today, 16), today,
    }, { fetchImpl: f.fetchImpl })).rejects.toBeInstanceOf(DateRefusal);
    expect(f.urls).toEqual([]);
  });

  it('reads today on the SITE’s calendar, not the browser’s', () => {
    // 03:30 UTC on 23 Sep is still the 22nd in Nevada.
    const ms = Date.UTC(2026, 8, 23, 3, 30);
    expect(ymdInZone(ms, 'America/Los_Angeles')).toBe('2026-09-22');
    expect(ymdInZone(ms, 'Europe/Berlin')).toBe('2026-09-23');
  });
});

describe('parseForecast', () => {
  it('S7d-g2 drops a ragged aloft series while keeping surface weather', () => {
    const body = fixture('forecast-blackrock-1190m.json') as { hourly: Record<string, unknown[]>; hourly_units: Record<string, string> };
    body.hourly_units.wind_speed_80m = 'm/s';
    body.hourly_units.wind_direction_80m = '°';
    body.hourly.wind_speed_80m = body.hourly.time!.slice(1).map(() => 12);
    body.hourly.wind_direction_80m = body.hourly.time!.map(() => 90);
    const sample = parseForecast(body, [1190])[0]!.samples[0]!;
    expect(sample.windsAloft).toEqual([]);
    expect(sample.windSpeedMs).not.toBeNull();
  });
  const skyFields = [
    ['cloud_cover', '%', 65, 'cloudCoverPct'], ['cloud_cover_low', '%', 20, 'cloudCoverLowPct'],
    ['visibility', 'm', 8000, 'visibilityM'], ['dew_point_2m', '°C', 12, 'dewPointC'],
  ] as const;
  const skyFixture = () => {
    const body = fixture('forecast-blackrock-1190m.json') as { hourly: Record<string, unknown[]>; hourly_units: Record<string, string> };
    for (const [key, unit, value] of skyFields) {
      body.hourly_units[key] = unit;
      body.hourly[key] = body.hourly.time!.map(() => value);
    }
    return body;
  };
  const expectOnlySkyFieldMissing = (body: ReturnType<typeof skyFixture>, missing: string) => {
    const sample = parseForecast(body, [1190])[0]!.samples[0]!;
    for (const [key, , value, output] of skyFields) {
      expect(sample[output], output).toBe(key === missing ? null : value);
    }
    expect(sample.temperatureC).not.toBeNull();
  };

  it('requests sky context in the same forecast request, but leaves the archive request unchanged', () => {
    const q = { latitudeDeg: 40.87, longitudeDeg: -119.06, elevationsM: [1190], startDate: '2026-10-07', endDate: '2026-10-09' };
    const vars = new URL(forecastUrl({ ...q, endpoint: 'forecast' })).searchParams.get('hourly')!.split(',');
    for (const key of ['cloud_cover', 'cloud_cover_low', 'visibility', 'dew_point_2m']) {
      expect(vars.filter((v) => v === key)).toHaveLength(1);
      expect(forecastUrl({ ...q, endpoint: 'archive' })).not.toContain(key);
    }
  });

  it('parses sky fields by hour, including valid zero values', () => {
    const body = fixture('forecast-blackrock-1190m.json') as { hourly: Record<string, unknown[]>; hourly_units: Record<string, string> };
    const n = body.hourly.time!.length;
    for (const [key, unit, value] of [
      ['cloud_cover', '%', 65], ['cloud_cover_low', '%', 20], ['visibility', 'm', 8046.72], ['dew_point_2m', '°C', -5],
    ] as const) {
      body.hourly_units[key] = unit;
      body.hourly[key] = Array.from({ length: n }, (_, i) => i === 0 ? 0 : value);
    }
    const [v] = parseForecast(body, [1190]);
    expect(v!.samples[0]).toMatchObject({ cloudCoverPct: 0, cloudCoverLowPct: 0, visibilityM: 0, dewPointC: 0 });
    expect(v!.samples[1]).toMatchObject({ cloudCoverPct: 65, cloudCoverLowPct: 20, visibilityM: 8046.72, dewPointC: -5 });
  });

  it('keeps omitted sky fields absent without losing surface weather', () => {
    const [v] = parseForecast(fixture('forecast-blackrock-1190m.json'), [1190]);
    expect(v!.samples[0]).toMatchObject({ cloudCoverPct: null, cloudCoverLowPct: null, visibilityM: null, dewPointC: null });
    expect(v!.samples[0]!.temperatureC).not.toBeNull();
  });

  it.each([
    ['cloud_cover', '%', -1], ['cloud_cover', '%', 101], ['cloud_cover_low', '%', 101],
    ['visibility', 'm', -1], ['dew_point_2m', '°C', -274],
    ['cloud_cover', 'fraction', 0.5], ['cloud_cover_low', 'fraction', 0.5],
    ['visibility', 'km', 8], ['dew_point_2m', '°F', 50], ['dew_point_2m', '', 10],
    ['visibility', 'm', null], ['visibility', 'm', '8000'], ['visibility', 'm', Infinity],
  ])('omits invalid optional %s (%s, %s) without losing valid companions', (key, unit, value) => {
    const body = skyFixture();
    body.hourly_units[key] = unit;
    body.hourly[key] = body.hourly.time!.map(() => value);
    expectOnlySkyFieldMissing(body, key);
  });

  it.each(skyFields)('omits only the omitted optional %s field', (key) => {
    const body = skyFixture();
    delete body.hourly[key];
    delete body.hourly_units[key];
    expectOnlySkyFieldMissing(body, key);
  });

  it.each(skyFields)('omits only the ragged optional %s series', (key) => {
    const body = skyFixture();
    body.hourly[key]!.pop();
    expectOnlySkyFieldMissing(body, key);
  });

  it('reads a two-elevation answer in request order', () => {
    const [low, high] = parseForecast(fixture('forecast-gerlach-0-1202m.json'), [0, 1202]);
    expect(low!.elevationM).toBe(0);
    expect(high!.elevationM).toBe(1202);
    expect(high!.timezone).toBe('America/Los_Angeles');
    const at = (v: typeof low) => v!.samples.find((s) => s.unix === SAT_2PM)!;
    // The same hour, the same grid cell, two elevations: the high pad's
    // station pressure is not the sea-level one.
    expect(at(low)).toMatchObject({ temperatureC: 31.1, pressureHPa: 1005.7, windSpeedMs: 1.75, windGustMs: 4.6, windFromDeg: 294 });
    expect(at(high)).toMatchObject({ temperatureC: 23.3, pressureHPa: 877.2, windSpeedMs: 1.75, windGustMs: 4.6 });
  });

  it('reads a single-object answer for one elevation', () => {
    const [v] = parseForecast(fixture('forecast-blackrock-1190m.json'), [1190]);
    expect(v!.samples).toHaveLength(72);
    expect(v!.samples.find((s) => s.unix === SAT_2PM)).toMatchObject({ temperatureC: 19.5, pressureHPa: 879.6 });
  });

  it('refuses a 400 body with Open-Meteo’s own reason', () => {
    expect(() => parseForecast(fixture('forecast-400.json'), [1190])).toThrow(/refused the request: Invalid value/);
  });

  it('refuses a wrong unit — km/h read as m/s would be 3.6x the wind', () => {
    const body = fixture('forecast-blackrock-1190m.json') as { hourly_units: Record<string, string> };
    body.hourly_units.wind_speed_10m = 'km/h';
    expect(() => parseForecast(body, [1190])).toThrow(WeatherError);
    expect(() => parseForecast(body, [1190])).toThrow(/wind_speed_10m in km\/h, not m\/s/);
    const f = fixture('forecast-blackrock-1190m.json') as { hourly_units: Record<string, string> };
    f.hourly_units.temperature_2m = '°F';
    try {
      parseForecast(f, [1190]);
      expect.unreachable();
    } catch (err) {
      expect((err as WeatherError).kind).toBe('units');
    }
  });

  it('refuses ragged series, a wrong element count and an elevation that does not echo', () => {
    const ragged = fixture('forecast-blackrock-1190m.json') as { hourly: { surface_pressure: number[] } };
    ragged.hourly.surface_pressure.pop();
    const kind = (body: unknown, elevations: number[]) => {
      try {
        parseForecast(body, elevations);
        return 'parsed';
      } catch (err) {
        return (err as WeatherError).kind;
      }
    };
    expect(kind(ragged, [1190])).toBe('shape');
    expect(kind(fixture('forecast-gerlach-0-1202m.json'), [0])).toBe('shape');
    expect(kind(fixture('forecast-blackrock-1190m.json'), [1219.2])).toBe('shape');
    // The count in the user's words, singular included — not "1 places".
    expect(() => parseForecast(fixture('forecast-blackrock-1190m.json'), [0, 1190]))
      .toThrow('Open-Meteo answered for 1 place, not 2.');
    expect(() => parseForecast(fixture('forecast-gerlach-0-1202m.json'), [0]))
      .toThrow('Open-Meteo answered for 2 places, not 1.');
  });

  it('calls an all-null answer no data, never zeros', () => {
    expect(() => parseForecast(fixture('historical-2016-all-null.json'), [1190]))
      .toThrow(/no data for that date here/);
  });

  it('keeps a null hour null and a calm 0.0 m/s as 0', () => {
    const body = fixture('forecast-blackrock-1190m.json') as { hourly: Record<string, (number | null)[]> };
    body.hourly.temperature_2m![0] = null;
    body.hourly.wind_speed_10m![1] = 0;
    const [v] = parseForecast(body, [1190]);
    expect(v!.samples[0]!.temperatureC).toBeNull();
    expect(v!.samples[1]!.windSpeedMs).toBe(0);
  });

  // The guide's "Wind gusts from a forecast" quotes this count: a gust no
  // stronger than the wind is common in a forecast — the wind is the value at
  // the hour, the gust the strongest in the hour before — and the σ chip then
  // offers nothing (review of 2026-09-23). The ERA5 capture has none.
  it('finds a gust no stronger than the wind in 30 of the 72 captured Gerlach hours', () => {
    const count = (name: string, elevations: number[]) => {
      const s = parseForecast(fixture(name), elevations)[0]!.samples;
      return [s.filter((h) => h.windGustMs! <= h.windSpeedMs!).length, s.length];
    };
    expect(count('forecast-gerlach-0-1202m.json', [0, 1202])).toEqual([30, 72]);
    expect(count('archive-blackrock-2025-06-14.json', [1190])).toEqual([0, 72]);
  });
});

describe('cloud-base estimate above the site', () => {
  it('uses 125 metres per degree C of spread, including freezing and saturated air', () => {
    expect(estimatedCloudBaseM(20, 12)).toBe(1000);
    expect(estimatedCloudBaseM(-5, -9)).toBe(500);
    expect(estimatedCloudBaseM(0, 0)).toBe(0);
    expect(estimatedCloudBaseM(12.3, 10.1)).toBeCloseTo(275, 10);
  });
  it.each([[null, 10], [20, undefined], [NaN, 10], [20, Infinity], [10, 11], [-274, -275], [1e308, 0]])(
    'omits an estimate for missing or invalid temperatures (%s, %s)', (t, td) => {
      expect(estimatedCloudBaseM(t, td)).toBeNull();
    },
  );
});

describe('the hours of the site’s day', () => {
  const hourly = (fromUtc: number, n: number): HourSample[] => Array.from({ length: n }, (_, i) => ({
    unix: fromUtc / 1000 + i * 3600,
    temperatureC: 10, pressureHPa: 900, windSpeedMs: 1, windGustMs: 2, windFromDeg: 0,
  }));

  it('has 25 hours on the fall-back day, two 1 AMs told apart by their zone', () => {
    const hours = hoursOnLocalDate(hourly(Date.UTC(2025, 10, 1), 96), 'America/Los_Angeles', '2025-11-02');
    expect(hours).toHaveLength(25);
    const oneAm = hours.filter((h) => h.label.startsWith('1:00 AM'));
    expect(oneAm.map((h) => h.label)).toEqual(['1:00 AM PDT', '1:00 AM PST']);
  });

  it('has 23 hours on the spring-forward day, and no 2 AM', () => {
    const hours = hoursOnLocalDate(hourly(Date.UTC(2026, 2, 7), 96), 'America/Los_Angeles', '2026-03-08');
    expect(hours).toHaveLength(23);
    expect(hours.some((h) => h.label.startsWith('2:00 AM'))).toBe(false);
  });

  it('labels a December hour PST even though the answer’s offset says PDT', () => {
    const hours = hoursOnLocalDate(hourly(Date.UTC(2026, 11, 15), 48), 'America/Los_Angeles', '2026-12-15');
    expect(hours).toHaveLength(24);
    expect(hours.every((h) => h.label.endsWith('PST'))).toBe(true);
    expect(hours[14]).toMatchObject({ label: '2:00 PM PST', hour: 14 });
  });

  it('reads the captured answer’s Saturday, and names the review’s hour', () => {
    const [, v] = parseForecast(fixture('forecast-gerlach-0-1202m.json'), [0, 1202]);
    const hours = hoursOnLocalDate(v!.samples, v!.timezone!, '2026-09-26');
    expect(hours).toHaveLength(24);
    expect(hours.find((h) => h.unix === SAT_2PM)).toMatchObject({ label: '2:00 PM PDT', hour: 14 });
    expect(formatValidTime(SAT_2PM, 'America/Los_Angeles')).toBe('2:00 PM PDT, Sat 26 Sep');
  });

  it('falls back to UTC for a zone name it does not know, rather than throwing', () => {
    expect(hoursOnLocalDate(hourly(Date.UTC(2026, 8, 26), 24), 'Not/AZone', '2026-09-26')).toHaveLength(24);
    expect(formatValidTime(SAT_2PM, 'Not/AZone')).toBe('9:00 PM UTC, Sat 26 Sep');
    expect(formatDay(SAT_2PM * 1000, 'Not/AZone')).toBe('Sat 26 Sep');
  });

  // An ERA5 date can be any day back to 1940, and the strip outlives the
  // dialog's Date box: with its year, or a re-fly reads as this year's
  // (review of 2026-09-23). The day and the time stay in the same zone.
  it('writes the year when asked, in the site’s zone', () => {
    const archive = Date.UTC(2025, 5, 14, 21) / 1000;
    expect(formatValidTime(archive, 'America/Los_Angeles', true)).toBe('2:00 PM PDT, Sat 14 Jun 2025');
    // 11 PM on New Year's Eve in Los Angeles is already 1 January in UTC.
    const eve = Date.UTC(2020, 0, 1, 7) / 1000;
    expect(formatValidTime(eve, 'America/Los_Angeles', true)).toBe('11:00 PM PST, Tue 31 Dec 2019');
    expect(formatDay(eve * 1000, 'UTC', true)).toBe('Wed 1 Jan 2020');
  });

  // ONE date format for the weather UI (review of 2026-09-23): the strip wrote
  // its fetch date with en-GB's whole-date string, which current ICU spells
  // "Sept", beside the valid time's "Sep".
  it('abbreviates every month one way, whatever the locale would', () => {
    const months = Array.from({ length: 12 }, (_, m) => formatDay(Date.UTC(2026, m, 15, 12), 'UTC').split(' ')[2]);
    expect(months).toEqual(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
    expect(formatDay(NaN, 'UTC')).toBe('—');
    expect(formatDay(1e19, undefined, true)).toBe('—');
  });

  // The strip renders this from a session record; a time past Date's range
  // made both Intl calls throw — the UTC retry too — and took the Launch panel
  // down on every load of that session (review of 2026-09-23).
  it('reads a time no calendar can hold as unknown, and never throws', () => {
    for (const unix of [1e16, -1e16, NaN, Infinity]) expect(formatValidTime(unix, 'UTC'), String(unix)).toBe('—');
  });
});

describe('parseCoordinates', () => {
  it('S7d-b1 associates a hemisphere letter with the number it touches', () => {
    expect(parseCoordinates('42.50 W71.10')).toMatchObject({ ok: true, latitudeDeg: 42.5, longitudeDeg: -71.1 });
    expect(parseCoordinates('42.50W 71.10')).toMatchObject({ ok: true, latitudeDeg: 71.1, longitudeDeg: -42.5 });
    expect(parseCoordinates('42.50 N 71.10 W')).toMatchObject({ ok: true, latitudeDeg: 42.5, longitudeDeg: -71.1 });
    expect(parseCoordinates('42.50 W 71.10')).toBeNull();
  });
  it.each(['40.87N119.06W', '+40.87N119.06W', '40.87N119.06W−pin'])(
  'Dec21:S7d-g2 does not resolve a URL embedded in a Google Maps place label (%s)', prefix => {
    const label = `${prefix}.example.com%2Fmaps%3Fq%3D1%2C2`;
    expect(parseCoordinates(`https://www.google.com/maps/place/${label}/@40.111,-119.222,15z`))
      .toMatchObject({ ok: false, error: expect.stringMatching(/map centre/) });
  });
  it('S7d-b2 uses the selected Google Maps pin and refuses a place link with only a viewport', () => {
    const viewport = 'https://www.google.com/maps/place/Field/@40.111,-119.222,15z';
    expect(parseCoordinates(`${viewport}/data=!4m6!3m5!1sfield!8m2!3d40.87!4d-119.06!16sfield`))
      .toMatchObject({ ok: true, latitudeDeg: 40.87, longitudeDeg: -119.06 });
    expect(parseCoordinates(viewport)).toMatchObject({ ok: false, error: expect.stringMatching(/map centre/i) });
  });

  it('W4M post-cap reads coordinate parameters only from the link query, not its fragment', () => {
    const viewport = 'https://www.google.com/maps/place/Field/@40.111,-119.222,15z';
    expect(parseCoordinates(`${viewport}#?q=1,2`)).toMatchObject({ ok: false, error: expect.stringMatching(/map centre/i) });
    expect(parseCoordinates('https://www.google.com/maps?q=40.87,-119.06#?q=1,2'))
      .toMatchObject({ ok: true, latitudeDeg: 40.87, longitudeDeg: -119.06 });
  });

  it.each(['?foo=!3d1!4d2', '?foo=/data=!3d1!4d2', '#/data=!3d1!4d2'])(
    'S7d-b2 r3 keeps an unrelated URL field %s out of the pin parser', suffix => {
      const viewport = 'https://www.google.com/maps/place/Field/@40.111,-119.222,15z';
      expect(parseCoordinates(viewport + suffix)).toMatchObject({ ok: false, error: expect.stringMatching(/map centre/i) });
    },
  );

  const at = (t: string) => {
    const c = parseCoordinates(t);
    if (!c || !c.ok) throw new Error(`${t}: ${JSON.stringify(c)}`);
    return [c.latitudeDeg, c.longitudeDeg] as const;
  };

  it.each([
    ['https://www.google.com/maps/@40.87,-119.06?entry=ttu', -119.06],
    ['https://maps.google.com/?q=40.87,-119.06(Black+Rock)', -119.06],
    ['https://www.google.com/maps/place/Field/@40.111,-119.222,15z/data=!3d40.87!4d+119.06', 119.06],
  ])('S7d-b2 r2 reads the exact point in %s', (url, longitude) => {
    expect(at(url)).toEqual([40.87, longitude]);
  });

  it.each([
    'https://www.google.com/maps/@40.87,-119.06abc',
    'https://maps.google.com/?q=40.87,-119.06abc',
    'https://maps.google.com/?q=40.87,-119.06(Black+Rock)abc',
    'https://www.google.com/maps/place/Field/data=!3d40.87!4d119.06abc',
  ])('S7d-b2 r2 refuses a partial match in %s', (url) => {
    expect(parseCoordinates(url)).toEqual({ ok: false, error: MAP_LINK_WITHOUT_COORDINATES });
  });

  it('reads every common form to the same place', () => {
    const want = [40.87, -119.06];
    for (const t of [
      '40.87, -119.06', '40.87 -119.06', '40.87N 119.06W', 'N40.87 W119.06', '40.87N119.06W',
      '40° 52.2\' N, 119° 3.6\' W', '40.87°, −119.06°', '119.06W 40.87N',
      'https://www.google.com/maps/@40.87,-119.06,15z', '40,87; -119,06',
    ]) {
      const [lat, lon] = at(t);
      expect(lat, t).toBeCloseTo(want[0]!, 9);
      expect(lon, t).toBeCloseTo(want[1]!, 9);
    }
  });

  it('reads degrees, minutes and seconds', () => {
    const [lat, lon] = at('40°52\'12"N 119°03\'36"W');
    const [lat2, lon2] = at('40.87, -119.06');
    expect(Math.abs(lat - lat2)).toBeLessThan(1e-4);
    expect(Math.abs(lon - lon2)).toBeLessThan(1e-4);
  });

  it('says so when the pair is the other way round', () => {
    expect(parseCoordinates('-119.06, 40.87')).toEqual({
      ok: false, error: 'Latitude −119.06 is outside ±90 — are these the other way round?',
    });
  });

  // Review of 2026-09-23: only the '@lat,lon' form parsed, so every other map
  // link went whole — coordinates and all — to the geocoder as a place NAME,
  // and came back "Nothing found. Put a comma between town and state".
  it('reads a map link that states the point as a query, however its comma is spelled', () => {
    for (const t of [
      'https://maps.google.com/?q=40.87,-119.06',
      'https://www.google.com/maps/search/?api=1&query=40.87,-119.06',
      'https://www.google.com/maps/search/?api=1&query=40.87%2C-119.06',
      'https://www.google.com/maps?q=40.87,+-119.06&z=15',
      'https://www.google.com/maps?ll=40.87,-119.06',
      'https://www.google.com/maps/place/40%C2%B052%2712.0%22N+119%C2%B003%2736.0%22W/@41.87,-120.06,17z',
      'https://maps.apple.com/?ll=40.87,-119.06&q=Dropped%20Pin',
    ]) {
      const [lat, lon] = at(t);
      expect(lat, t).toBeCloseTo(40.87, 9);
      expect(lon, t).toBeCloseTo(-119.06, 9);
    }
  });

  it('says a link with no coordinates in it has none, rather than searching it as a town', () => {
    for (const t of [
      'https://maps.app.goo.gl/abcdEFGH', 'https://goo.gl/maps/xyz123', 'maps.app.goo.gl/abcdEFGH',
      'https://www.google.com/maps/place/Black+Rock+City', 'https://maps.google.com/?q=Gerlach+NV',
    ]) {
      expect(parseCoordinates(t), t).toEqual({ ok: false, error: MAP_LINK_WITHOUT_COORDINATES });
    }
    expect(MAP_LINK_WITHOUT_COORDINATES).toMatch(/^That link has no coordinates in it/);
  });

  it('W4-r31 reads a map pin with an encoded backtick minute mark', () => {
    const [lat, lon] = at('https://www.google.com/maps/place/40%20N%20W119%C2%B03%60');
    expect(lat).toBeCloseTo(40, 9);
    expect(lon).toBeCloseTo(-119.05, 9);
  });

  it('W4-r41(c) reads a coordinate pin with a trailing comma', () => {
    const pin = encodeURIComponent('5 E 10,');
    expect(parseCoordinates(`https://www.google.com/maps/place/${pin}/@40.111,-119.222,15z`))
      .toEqual({ ok: true, latitudeDeg: 10, longitudeDeg: 5 });
  });

  it('W4-r41(c) reads a selected pin with a street address label', () => {
    const label = encodeURIComponent('100 W. 2nd St');
    const viewport = `https://www.google.com/maps/place/${label}/@40.111,-119.222,15z`;
    expect(parseCoordinates(`${viewport}/data=!3d40.87!4d-119.06`))
      .toEqual({ ok: true, latitudeDeg: 40.87, longitudeDeg: -119.06 });
  });

  it.each([
    ['https://www.google.com/maps/place/A&q=1,2/@40.111,-119.222,15z', /map centre/],
    ['https://www.google.com/maps#@1,2', /no coordinates/i],
    ['https://www.google.com/maps?ref=@1,2', /no coordinates/i],
    ['https://www.google.com/maps?ref=?q=1,2', /no coordinates/i],
    ['https://pin@1,2/maps', /no coordinates/i],
    ['https://www.google.com/maps/search/Picnic%40%31%2C%32', /no coordinates/i],
    ['https://www.google.com/maps/search/Picnic%2F%40%31%2C%32', /no coordinates/i],
    ['https://www.google.com/maps/search/%401%2C2%2Fpicnic', /no coordinates/i],
    ['https://www.google.com/maps/search/%401,2', /no coordinates/i],
    ['https://www.google.com/maps/search/@1%2C2', /no coordinates/i],
    ['https://www.google.com/maps/search/@1,2%2Fpicnic', /no coordinates/i],
  ])('W4-r32 excludes coordinates in the wrong URL component (%s)', (url, error) => {
    expect(parseCoordinates(url)).toMatchObject({ ok: false, error: expect.stringMatching(error) });
  });

  it('W4-r32 finds the real viewport after an encoded search segment', () => {
    expect(at('https://www.google.com/maps/search/%401,2/@40.87,-119.06,15z')).toEqual([40.87, -119.06]);
  });

  it('leaves a ZIP, a postcode, two bare numbers and a town name for the place search', () => {
    for (const t of ['89412', '10115', '12 34', 'Gerlach, NV', 'New York', 'Salt Lake City', '']) {
      expect(parseCoordinates(t), t).toBeNull();
    }
  });
});

describe('place search', () => {
  it('reads the Gerlach answer', () => {
    const [g] = parseGeocode(fixture('geocode-gerlach.json'));
    expect(g).toMatchObject({
      name: 'Gerlach', admin1: 'Nevada', countryCode: 'US', latitudeDeg: 40.65157, longitudeDeg: -119.35519,
      elevationM: 1202, timezone: 'America/Los_Angeles', featureCode: 'PPL',
    });
    expect(placeFromGeo(g!)).toMatchObject({ label: 'Gerlach, Nevada, US', method: 'search', townCentre: true });
  });

  it('reads no results, and a row without coordinates, as nothing', () => {
    expect(parseGeocode(fixture('geocode-none.json'))).toEqual([]);
    expect(parseGeocode({ results: [{ name: 'X', latitude: null, longitude: 3 }] })).toEqual([]);
  });

  it('refuses a postal code with no country, with no request — Open-Meteo would pick New York for Berlin’s', async () => {
    const f = fakeFetch(() => ({ body: fixture('geocode-10115-any-country.json') }));
    expect(await searchPlace('10115', undefined, { fetchImpl: f.fetchImpl }))
      .toEqual({ kind: 'none', message: SEARCH_COPY.pickCountry });
    expect(f.urls).toEqual([]);
    expect(isDigitsOnly('89412')).toBe(true);
    expect(isDigitsOnly('Gerlach 89412')).toBe(false);
  });

  it('answers a link with no coordinates with no request at all', async () => {
    const f = fakeFetch(() => ({ body: fixture('geocode-none.json') }));
    expect(await searchPlace('https://maps.app.goo.gl/abcdEFGH', 'US', { fetchImpl: f.fetchImpl }))
      .toEqual({ kind: 'none', message: MAP_LINK_WITHOUT_COORDINATES });
    expect(f.urls).toEqual([]);
  });

  it.each([
    ['35 N -106', 35, -106],
    ['40.87 N 119.06', 40.87, 119.06],
    ['40.87 N119.06', 40.87, 119.06],
    ['40.87 N119.06 W', 40.87, -119.06],
    [`40° 52' 12" N119° 3' 36" W`, 40.87, -119.06],
    ['42.50 N71.10 W', 42.5, -71.1],
    ['42.50 N -71.10', 42.5, -71.1],
    ['42.50 W71.10', 42.5, -71.1],
  ])('round 2 S7d-b1 reads %s without geocoding', async (input, latitudeDeg, longitudeDeg) => {
    const f = fakeFetch(() => ({ body: {} }));
    expect(await searchPlace(input, undefined, f)).toMatchObject({
      kind: 'place', place: { latitudeDeg: expect.closeTo(latitudeDeg, 9), longitudeDeg: expect.closeTo(longitudeDeg, 9), method: 'coordinates' },
    });
    expect(f.urls).toEqual([]);
  });

  it.each(['42.50 W 71.10', '35 W 71', '95 N -106'])('round 2 S7d-b1 refuses %s locally', async input => {
    const f = fakeFetch(() => ({ body: {} }));
    expect(await searchPlace(input, undefined, f)).toMatchObject({ kind: 'none', message: expect.stringMatching(/coordinates|latitude/i) });
    expect(f.urls).toEqual([]);
  });

  it('reads coordinates with no request at all', async () => {
    const f = fakeFetch(() => ({ body: {} }));
    const r = await searchPlace('40.87, -119.06', undefined, { fetchImpl: f.fetchImpl });
    expect(r).toMatchObject({ kind: 'place', place: { latitudeDeg: 40.87, longitudeDeg: -119.06, method: 'coordinates' } });
    expect(f.urls).toEqual([]);
  });

  it('S11-1 keeps signed coordinates and malformed coordinate pairs out of the geocoder', async () => {
    const f = fakeFetch(() => ({ body: {} }));
    expect(await searchPlace('40.123456, +12.654321', undefined, f)).toMatchObject({
      kind: 'place', place: { latitudeDeg: 40.123456, longitudeDeg: 12.654321 },
    });
    for (const text of ['40.123456, ++12.654321', '40.123456N, 12.654321N', '40,123456; +12,654321;']) {
      expect(await searchPlace(text, undefined, f)).toMatchObject({ kind: 'none', message: expect.stringMatching(/coordinates/i) });
    }
    expect(f.urls).toEqual([]);
  });

  it.each([
    ['40.123456, +12.654321, 100 m', 12.654321],
    ['(40.123456, -119.065432)', -119.065432],
    ['[40.123456, +12.654321, 100 m]', 12.654321],
  ])('S11-1 r2 resolves %s without sending a request', async (text, longitudeDeg) => {
    const f = fakeFetch(() => ({ body: {} }));
    expect(await searchPlace(text, undefined, f)).toMatchObject({
      kind: 'place', place: { latitudeDeg: 40.123456, longitudeDeg, method: 'coordinates' },
    });
    expect(f.urls).toEqual([]);
  });

  it('S11-1 r2 refuses malformed wrapped GPS coordinates without sending a request', async () => {
    const f = fakeFetch(() => ({ body: {} }));
    expect(await searchPlace('(40.123456, ++12.654321, 100 m)', undefined, f)).toMatchObject({
      kind: 'none', message: expect.stringMatching(/coordinates/i),
    });
    expect(f.urls).toEqual([]);
  });

  it.each(['meters', 'feet', 'metre', 'foot'])('S11-1 r3 reads a GPS altitude in %s locally', async unit => {
    const f = fakeFetch(() => ({ body: {} }));
    expect(await searchPlace(`40.123456, +12.654321, 100 ${unit}`, undefined, f)).toMatchObject({
      kind: 'place', place: { latitudeDeg: 40.123456, longitudeDeg: 12.654321, method: 'coordinates' },
    });
    expect(f.urls).toEqual([]);
  });

  it.each([
    '40.123456, +12.654321, 100 furlongs', '40.123456 +12.654321 launch field',
    '[40,123456; +12,654321; 100 furlongs]', `40°52'12"N 119°03'36"W, 100 furlongs`,
  ])('S11-1 r3 refuses trailing text after %s locally', async input => {
    const f = fakeFetch(() => ({ body: {} }));
    expect(await searchPlace(input, undefined, f)).toEqual({
      kind: 'none', message: 'Could not read those coordinates. Enter latitude and longitude separated by a comma.',
    });
    expect(f.urls).toEqual([]);
  });

  it('W4M post-cap refuses an unparseable pair with coordinate punctuation locally', async () => {
    const f = fakeFetch(() => ({ body: {} }));
    expect(await searchPlace('40.123456, ++12.654321, 100 furlongs', undefined, f)).toMatchObject({ kind: 'none' });
    expect(f.urls).toEqual([]);
  });

  it.each([['E1 6AN', 'GB'], ['N1 9GU', 'GB'], ['100 N 2nd St', 'US']])(
    'W4M post-cap sends the postcode or address %s to the geocoder', async (input, country) => {
      const f = fakeFetch(() => ({ body: fixture('geocode-gerlach.json') }));
      expect(await searchPlace(input, country, f)).toMatchObject({ kind: 'places' });
      expect(f.urls.length).toBeGreaterThan(0);
    });

  it.each([
    '100 W. 2nd St', '100 W 2nd St', 'St. Paul, MN', '1600 Pennsylvania Ave. 2', 'Mt. Hood 2',
    '12 N. 3rd Ave', '5 E. 10 Rd', '100 N.W. 2nd St', '100-102 W. 2nd St', '42-10 E. Main St',
    '5 E. 10 Road', '100 W. 2 Street', '5 E. 10 Trail, Helena', '100 W. 2 Alley',
    '100 N. 2nd Way', '100 N. 2nd S.W.', '100 E. 2nd, Helena', '5 E. 10, Austin',
    '40-52 N. Launch Field Rd', '40 N. 119th Street, Austin', '40 N. 119 Place, Austin',
    '5 E. 10, Austin, TX 78701', '5 E. 10, Austin, TX 78701-1234',
  ])('W4-r31 searches for %s as a place and never uses it as a map pin', async input => {
    const f = fakeFetch(() => ({ body: fixture('geocode-none.json') }));
    const result = await searchPlace(input, undefined, f);
    expect(f.urls).toEqual([geocodeUrl(input)]);
    expect(result).toEqual({ kind: 'none', message: SEARCH_COPY.nothing });
    expect(parseCoordinates(input)).toBeNull();
    const link = `https://www.google.com/maps/place/${encodeURIComponent(input)}`;
    expect(parseCoordinates(link)).toEqual({ ok: false, error: MAP_LINK_WITHOUT_COORDINATES });
    expect(parseCoordinates(`${link}/@40.111,-119.222,15z`))
      .toMatchObject({ ok: false, error: expect.stringMatching(/map centre/i) });
  });

  it.each([
    '40 N. 119 launch field', '40 N. 119 north gate', '40 N. 119 W', '40 N. 119, launch field',
    '40 N. W 119', '40 N W119.25, launch field', '40 N W119.06 launch field',
    '40 N W119.06, 100 furlongs', '40 N. W 119 launch field', '40 S E12.3456 pad',
    '40 N. 119th° W',
    '40 N. 119th W, 500 ft',
    '40 N. 119th W',
    '40-52 N. launch field', '40 N. 119 place', '40 N. 119th, launch field',
    '40-52 N. launch field.', '40 N. 119th, launch field.', '40 N. 119th, launch field!',
    '40 N. 119, north gate', '40 N. 119, 100 furlongs', '40 N. 119, W, 100 furlongs',
    '5 N. 10, Austin', '5 E. 10, W', '5 E. 10, W, Austin', '5 E. 10, feet', '5 E. 10, Austin 2',
  ])('W4-r31 refuses malformed coordinates in %s locally', async input => {
    const f = fakeFetch(() => ({ body: fixture('geocode-none.json') }));
    const result = await searchPlace(input, undefined, f);
    expect(f.urls).toEqual([]);
    expect(result).toEqual({
      kind: 'none', message: 'Could not read those coordinates. Enter latitude and longitude separated by a comma.',
    });
  });

  it('W4-r31 makes one request for a street address with US selected', async () => {
    const input = '100 W. 2nd St';
    const f = fakeFetch(() => ({ body: fixture('geocode-none.json') }));
    expect(await searchPlace(input, 'US', f)).toEqual({ kind: 'none', message: SEARCH_COPY.nothing });
    expect(f.urls).toEqual([geocodeUrl(input, 'US')]);
  });

  it('retries a US "Town ST" once with the comma it needs', async () => {
    expect(usCommaRetry('Gerlach NV')).toBe('Gerlach, NV');
    expect(usCommaRetry('Gerlach, NV')).toBeNull();
    const f = fakeFetch((u) => ({ body: u.includes('%2C') ? fixture('geocode-gerlach.json') : fixture('geocode-none.json') }));
    const r = await searchPlace('Gerlach NV', 'US', { fetchImpl: f.fetchImpl });
    expect(r.kind).toBe('places');
    expect(f.urls).toHaveLength(2);
    expect(f.urls[1]).toContain('name=Gerlach%2C%20NV&countryCode=US');
  });

  it('says what to try when nothing matches — and never promises worldwide postcodes', async () => {
    const f = fakeFetch(() => ({ body: fixture('geocode-none.json') }));
    expect(await searchPlace('Nowhere Special', 'US', { fetchImpl: f.fetchImpl }))
      .toEqual({ kind: 'none', message: SEARCH_COPY.nothing });
    expect(await searchPlace('01234', 'DE', { fetchImpl: f.fetchImpl }))
      .toEqual({ kind: 'none', message: `${SEARCH_COPY.nothing} ${SEARCH_COPY.postcodes}` });
  });
});

it.each([
  ['Lat 40.123456, Lon -119.123456', 0, [40.123456, -119.123456]],
  ['lNg: -119.123456 LATITUDE: 40.123456', 0, [40.123456, -119.123456]],
  ['Long -119.123456; Lat: 40.123456', 0, [40.123456, -119.123456]],
  ['Longitude: -119.123456, lat 40.123456', 0, [40.123456, -119.123456]],
  ['Black Rock 40.123456, -119.123456', 0, null],
  ['Lat 40.123456, Lat -119.123456', 0, null],
  // Dec21:S7d-b4 keeps malformed degree, minute and second figures local.
  ['40.5°30′ N, 119° W', 0, null],
  ['40°30.5′30″ N, 119° W', 0, null],
  ['40.5°30″ N, 119° W', 0, null],
  ['40°30.5″30′ N, 119° W', 0, null],
  ['40°30′31′ N, 119° W', 0, null],
  ['40°30″31″ N, 119° W', 0, null],
  ['Lat 40°, Lon 119°119°', 0, null],
  ['Lat 40 E, Lon 119 N', 0, null],
  ['40°41° N', 0, null],
  ['40°N119°W', 0, [40, -119]],
  ['Lat 40°52\'12"N, Lon 119°03\'36"W', 0, [40.87, -119.06]],
  ['Lat: 40° N, Lon: 119° W', 0, [40, -119]],
  ['GPS 40°52\'12"N 119°03\'36"W', 0, [40.87, -119.06]],
  ['Launch site 40 52 12 N 119 03 36 W', 0, [40.87, -119.06]],
  ['40.123456 Lat, -119.654321 Lon', 0, [40.123456, -119.654321]],
  ['40.123456 North, 119.123456 West', 0, [40.123456, -119.123456]],
  ['40.123456 deg N, 119.123456 deg W', 0, [40.123456, -119.123456]],
  ['40.123456, Lon -119.123456', 0, [40.123456, -119.123456]],
  ['Site 40.123456, -119', 0, [40.123456, -119]],
  ['Lat 40.123456', 0, null],
  ['Note: 40 º', 1, null],
  ['Location 40 degrees', 1, null],
  ['Marker 40 N 119 W', 1, null],
  ['119° W', 0, null],
  ['Marker 40° 52\' N', 0, null],
  ['Marker 40 52 N 119 03 W', 0, null],
  ['Marker 40.5 N 119 W', 0, null],
  ['Location 40.123 119.456', 0, null],
  ['GPS 40,123456; -119,123456', 0, [40.123456, -119.123456]],
  ['(GPS 40.123456, -119.123456)', 0, [40.123456, -119.123456]],
  ['Lat=40.123456, Lon=-119,654321', 0, [40.123456, -119.654321]],
  ['Lat 40.123456, -119.654321 Lon', 0, [40.123456, -119.654321]],
  ['Lat. 40.1, Long. -119.2', 0, null],
  ['Lat–40.12, Lon–119.65', 0, null],
  ['LatN40.87 LonW119.06', 0, null],
  ['lat_40.12 lon_119.65', 0, null],
  ['latitude is 40.12, longitude is -119.65', 0, null],
  ['Latitude (deg): 40.12, Longitude (deg): -119.65', 0, null],
  ['Black Rock 40.87, -119.06', 0, null],
  ['See https://www.google.com/maps/@40.87,-119.06,15z', 0, null],
  ['Black Rock 40,87; -119,06', 0, null],
  ['Black Rock 40,87 -119,06', 0, null],
  ['Pad 40.87° N 119 W', 0, null],
  ['Black Rock 40.87° North, 119.06° West', 0, null],
  ['Black Rock 40.87 degrees North, 119.06 degrees West', 0, null],
  ['Black Rock 40° North, 119° West', 0, null],
  ['40 West 4th St, Apt 2 South', 1, null],
  ['North 5th St and East 12th Ave', 1, null],
  ['Lat40.1', 0, null],
  ['GPS40.1, -119.1', 0, null],
  ['Lat/Lon 40.123456, -119.123456', 0, null],
  ['40-52-11N 119-03-41W', 0, null],
  ['Pad at 40:52:11N 119:03:41W', 0, null],
  ['112-15 34th Ave, Queens', 1, null],
  ['12-34-56 Main St, Queens', 1, null],
  ['N40-52-11.5, W119-03-41', 0, null],
  ['40:52:11 North, 119:03:41 West', 0, null],
  ['1-2-3 Shibuya, Building 4-5-6, Tokyo', 1, null],
  ['6-3-1 Somajiguda, 5-9-22 Secretariat Rd, Hyderabad', 1, null],
  ['BALLS 9-18-26, 9-19-26, 9-20-26', 1, null],
  ['Launch window 8:00-10:30, 12:00-2:30', 1, null],
  ['Milepost 0.5 to -0.5', 1, null],
  ['40 -119 launch field', 1, null],
  ['11T 326123 4526123', 1, null],
  ['Coordinates [40, 119, 10]', 0, null],
  ['Lat=40.123456, Lon=-119.654321, 10', 0, null],
  ['Long 12, Lat 5', 0, [5, 12]],
  ['12 Long Lane, Austin', 1, null],
  ['Long Beach', 1, null],
  ['Area 51', 1, null],
  ['Site 1,2', 1, null],
  ['Hwy 1 MP 12.5 to 14.5, Big Sur', 1, null],
  ['Lot 1,2 Block 3,4, Austin, TX', 1, null],
  ['Route 66, Kingman', 1, null],
  ['E 5th St, 78702', 1, null],
  ['1234 N 500 W, Provo', 1, null],
  ['100 S 200 E, Moab, UT', 1, null],
  ['450 S 300 W, Salt Lake City', 1, null],
  ['1200 E 300 N, Logan, UT 84321', 1, null],
  ['W140 N8981 Lilly Rd, Menomonee Falls', 1, null],
  ['1º de Mayo, Buenos Aires', 1, null],
  ['2º Distrito', 1, null],
  ['Calle Mayor nº 5, Madrid', 1, null],
  ['Rua 25 de Abril, n.º 12', 1, null],
  ['1° Maggio, Roma', 1, null],
  ['K1N 6E5', 1, null],
  ['L4N 1E5', 1, null],
  ['I-5 N Exit 12 E', 1, null],
  ['12 N Main St, Unit 4 E', 1, null],
  ['Long 12th St', 1, null],
  ['12 Long, Austin', 1, null],
  ['Position 5, Texas', 1, null],
  ['360 Degrees, Austin', 1, null],
  ['Lat 5', 1, null],
] as const)('Dec21:S11-1 treats %s as a position or a place name (%i requests)', async (input, requests, coords) => {
  const f = fakeFetch(() => ({ body: fixture('geocode-none.json') }));
  const outcome = await searchPlace(input, 'US', f);
  expect(f.urls.map(url => new URL(url).searchParams.get('name'))).toEqual(requests ? [input] : []);
  if (coords) expect(outcome).toMatchObject({
    kind: 'place', place: { method: 'coordinates', latitudeDeg: coords[0], longitudeDeg: coords[1] },
  });
  else if (!requests) expect(outcome).toMatchObject({ kind: 'none', message: expect.stringContaining('Could not read those coordinates') });
});

describe('a device position', () => {
  it('is rounded to about 1 km before it is sent or kept', () => {
    const p = placeFromDevice(40.869712, -119.061288, 30);
    expect(p).toMatchObject({ latitudeDeg: 40.87, longitudeDeg: -119.06, method: 'device', label: '40.870° N, 119.060° W' });
    // The accuracy stated is widened by the rounding it now carries.
    expect(p.accuracyM!).toBeGreaterThan(30 + 700);
  });
});

describe('the elevations asked for', () => {
  it('is the site alone when the terrain agrees within 30 m, or is unknown', () => {
    expect(requestElevations(1190, 1202)).toEqual([1190]);
    expect(requestElevations(1190, null)).toEqual([1190]);
  });

  it('is the site AND the ground when they disagree — one request, the review picks', () => {
    expect(requestElevations(0, 1202)).toEqual([0, 1202]);
    expect(requestElevations(0, -86)).toEqual([0, -86]);
  });
});

describe('fetchWeather', () => {
  const place = { latitudeDeg: 40.65157, longitudeDeg: -119.35519, timezone: 'America/Los_Angeles' };
  const route = (u: string) => (u.includes('/v1/elevation')
    ? { body: { elevation: [1202.0] } }
    : { body: fixture('forecast-gerlach-0-1202m.json') });

  it.each(['Pacific/Auckland', 'Not/AZone'])('Dec21:S7d-4 plans the last site day with metadata zone %s', async zone => {
    const site = { latitudeDeg: -36.84, longitudeDeg: 174.76, timezone: 'Not/AZone' };
    const now = () => Date.UTC(2026, 11, 5, 11, 30);
    const f = fakeFetch(u => u.includes('forecast_days')
      ? { body: { timezone: zone, utc_offset_seconds: 13 * 3600 } } : route(u));
    await expect(fetchWeather({ place: site, siteM: 0, date: '2026-12-21' }, { ...f, now }))
      .resolves.toMatchObject({ date: '2026-12-21', endpoint: 'forecast' });
    expect(f.urls.map(u => new URL(u).searchParams.get('end_date'))).toEqual([null, null, '2026-12-21']);
  });

  it.each(['', 'Not/AZone'])('Dec21:S7d-b3 retains the site zone when the response sends %j', async timezone => {
    const f = fakeFetch(u => u.includes('/v1/elevation') ? route(u) : {
      body: (fixture('forecast-gerlach-0-1202m.json') as object[]).map(v => ({ ...v, timezone })),
    });
    const a = await fetchWeather({ place, siteM: 0, date: '2026-09-26', today: '2026-09-22' }, f);
    expect(a.timezone).toBe(place.timezone);
    const hours = hoursOnLocalDate(a.variants[0]!.samples, a.timezone, a.date);
    expect(hours.at(-1)?.label).toBe('11:00 PM PDT');
  });

  it('Dec21:S7d-b3 uses a usable zone from the second elevation', async () => {
    const f = fakeFetch(u => u.includes('/v1/elevation') ? route(u) : {
      body: (fixture('forecast-gerlach-0-1202m.json') as object[]).map((v, i) => ({ ...v, timezone: i ? place.timezone : '' })),
    });
    const a = await fetchWeather({ place: { ...place, timezone: undefined }, siteM: 0, date: '2026-09-26', today: '2026-09-22' }, f);
    expect(a.timezone).toBe(place.timezone);
    expect(hoursOnLocalDate(a.variants[0]!.samples, a.timezone, a.date).at(-1)?.label).toBe('11:00 PM PDT');
  });

  it('Dec21:S7d-b11 names the last date for a known site zone', async () => {
    const f = fakeFetch(route);
    await expect(fetchWeather({ place, siteM: 0, date: '2027-01-07', today: '2026-12-22' }, f))
      .rejects.toMatchObject({ reason: 'too-far-ahead', message: 'Open-Meteo forecasts up to 6 January.' });
    expect(f.urls).toEqual([]);
  });

  it('S7d-b8 r2 fetches unambiguously historical dates when the forecast endpoint is down', async () => {
    const f = fakeFetch(u => u.includes('/v1/forecast') ? { status: 503, body: {} } : route(u));
    const now = () => Date.UTC(2026, 11, 5, 11, 30);
    await expect(fetchWeather({ place: { latitudeDeg: place.latitudeDeg, longitudeDeg: place.longitudeDeg },
      siteM: 0, date: '2026-09-01' }, { ...f, now }))
      .resolves.toMatchObject({ date: '2026-09-01', endpoint: 'archive', timezone: place.timezone });
    expect(f.urls.map(u => new URL(u).pathname)).toEqual(['/v1/elevation', '/v1/archive']);
    expect(f.urls[1]).toContain('start_date=2026-08-31&end_date=2026-09-02');
  });

  it('S7d-b8 r3 fetches the same explicit forecast window across site calendars despite a metadata outage', async () => {
    const f = fakeFetch(u => u.includes('forecast_days') ? { status: 503, body: {} } : route(u));
    const now = () => Date.UTC(2026, 11, 5, 11, 30);
    await expect(fetchWeather({ place: { latitudeDeg: place.latitudeDeg, longitudeDeg: place.longitudeDeg },
      siteM: 0, date: '2026-12-10' }, { ...f, now }))
      .resolves.toMatchObject({ date: '2026-12-10', endpoint: 'forecast', timezone: place.timezone });
    expect(f.urls.map(u => new URL(u).pathname)).toEqual(['/v1/elevation', '/v1/forecast']);
    expect(f.urls[1]).toContain('start_date=2026-12-09&end_date=2026-12-11');
  });

  it('S7d-b8 resolves the site zone before applying the default and forecast limit', async () => {
    const site = { latitudeDeg: -36.84846, longitudeDeg: 174.76333 };
    const now = () => Date.UTC(2026, 11, 5, 11, 30);
    const f = fakeFetch(u => u.includes('start_date') || u.includes('/v1/elevation')
      ? route(u) : { body: { timezone: 'Pacific/Auckland' } });
    expect(ymdInZone(now(), 'America/Los_Angeles')).toBe('2026-12-05');
    await expect(fetchWeather({ place: site, siteM: 0, date: undefined }, { ...f, now }))
      .resolves.toMatchObject({ date: '2026-12-06' });
    await expect(fetchWeather({ place: site, siteM: 0, date: '2026-12-21' }, { ...f, now }))
      .resolves.toMatchObject({ date: '2026-12-21' });
    await expect(fetchWeather({ place: site, siteM: 0, date: '2026-12-22' }, { ...f, now }))
      .rejects.toMatchObject({ reason: 'too-far-ahead' });
    const [zoneUrl] = f.urls;
    expect(zoneUrl).toContain('latitude=-36.848&longitude=174.763&timezone=auto');
    expect(f.urls.filter(u => u.includes('start_date')).map(u => new URL(u).searchParams.get('end_date')))
      .toEqual(['2026-12-07', '2026-12-21']);
  });

  it.each([8.64e12 + 1, -8.64e12 - 1])('S7d-7 r3 rejects timestamp %s before caching the answer', async unix => {
    const url = { ...place, endpoint: 'forecast' as const, elevationsM: [0],
      startDate: '2026-09-25', endDate: '2026-09-27' };
    const [body] = fixture('forecast-gerlach-0-1202m.json') as [{ hourly: { time: number[] } }];
    const bad = { ...body, hourly: { ...body.hourly, time: [unix, ...body.hourly.time.slice(1)] } };
    let response = bad;
    const f = fakeFetch(() => ({ body: response }));
    await expect(fetchForecast(url, f)).rejects.toMatchObject({ kind: 'shape' });
    response = body;
    await expect(fetchForecast(url, f)).resolves.toHaveLength(1);
    expect(f.urls).toHaveLength(2);
  });

  it.each([
    { browserZone: 'Asia/Tokyo', zone: 'America/Los_Angeles', latitudeDeg: 40.87, longitudeDeg: -119.06, date: '2026-10-07', endpoint: 'forecast', browserDate: '2026-09-23', end: '2026-10-07' },
    { browserZone: 'America/New_York', zone: 'Asia/Tokyo', latitudeDeg: 35.68, longitudeDeg: 139.69, date: '2026-06-22', endpoint: 'archive', browserDate: '2026-09-22', end: '2026-06-22' },
    { browserZone: 'Asia/Tokyo', zone: 'Pacific/Honolulu', latitudeDeg: 21.31, longitudeDeg: -157.86, date: '2026-10-07', endpoint: 'forecast', browserDate: '2026-09-23', end: '2026-10-07' },
  ])('S3b-1 uses $zone for the request window in a $browserZone browser', async ({
    browserZone, zone, latitudeDeg, longitudeDeg, date, endpoint, browserDate, end,
  }) => {
    const DateTimeFormat = Intl.DateTimeFormat;
    const format = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (locales, options) {
      return new DateTimeFormat(locales, { ...options, timeZone: options?.timeZone ?? browserZone });
    });
    try {
      const now = Date.UTC(2026, 8, 22, 18);
      expect(ymdInZone(now, undefined)).toBe(browserDate);
      const f = fakeFetch(u => u.includes('forecast_days') ? { body: { timezone: zone } } : route(u));
      await fetchWeather({ place: { latitudeDeg, longitudeDeg }, siteM: 0, date }, { fetchImpl: f.fetchImpl, now: () => now });
      expect(f.urls).toHaveLength(3);
      const request = new URL(f.urls[2]!);
      expect(request.pathname).toBe(`/v1/${endpoint}`);
      expect(request.searchParams.get('start_date')).toBe(addDaysYmd(date, -1));
      expect(request.searchParams.get('end_date')).toBe(end);
      expect(request.searchParams.get('timezone')).toBe('auto');
      if (endpoint === 'forecast') {
        await expect(fetchWeather({ place: { latitudeDeg, longitudeDeg }, siteM: 0, date: addDaysYmd(date, 1) },
          { fetchImpl: f.fetchImpl, now: () => now })).rejects.toMatchObject({ reason: 'too-far-ahead' });
        expect(f.urls).toHaveLength(3);
      }
    } finally {
      format.mockRestore();
    }
  });

  it('refreshes both answers after the device clock moves backward', async () => {
    let now = Date.UTC(2026, 8, 22, 14);
    const f = fakeFetch(route);
    const q = { place, siteM: 0, date: '2026-09-26', today: '2026-09-22' };
    const first = await fetchWeather(q, { fetchImpl: f.fetchImpl, now: () => now });
    now -= 3600_000;
    const refreshed = await fetchWeather(q, { fetchImpl: f.fetchImpl, now: () => now });
    expect(f.urls).toHaveLength(4);
    expect(refreshed.retrievedAt).not.toBe(first.retrievedAt);
    expect(refreshed.retrievedAt).toBe(new Date(now).toISOString());
  });

  it('asks the terrain first, then one forecast at the site and the ground', async () => {
    const f = fakeFetch(route);
    const a = await fetchWeather({ place, siteM: 0, date: '2026-09-26', today: '2026-09-22' }, { fetchImpl: f.fetchImpl });
    expect(f.urls).toHaveLength(2);
    expect(f.urls[0]).toMatch(/\/v1\/elevation\?latitude=40\.652&longitude=-119\.355$/);
    expect(f.urls[1]).toContain('elevation=0,1202');
    expect(a).toMatchObject({ endpoint: 'forecast', demM: 1202, elevationsM: [0, 1202], timezone: 'America/Los_Angeles' });
    expect(a.variants).toHaveLength(2);
  });

  it('reuses the same answer and its original retrievedAt for ten minutes, and asks again after', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 8, 22, 20));
    const f = fakeFetch(route);
    const q = { place, siteM: 0, date: '2026-09-26', today: '2026-09-22' };
    const first = await fetchWeather(q, { fetchImpl: f.fetchImpl });
    vi.setSystemTime(Date.UTC(2026, 8, 22, 20, 5));
    const cachedHit = await fetchWeather(q, { fetchImpl: f.fetchImpl });
    expect(f.urls).toHaveLength(2);
    expect(first.retrievedAt).toBe(new Date(Date.UTC(2026, 8, 22, 20)).toISOString());
    expect(cachedHit.retrievedAt).toBe(first.retrievedAt);
    vi.setSystemTime(Date.UTC(2026, 8, 22, 20, 10, 1));
    const refreshed = await fetchWeather(q, { fetchImpl: f.fetchImpl });
    expect(f.urls).toHaveLength(4);
    expect(refreshed.retrievedAt).toBe(new Date(Date.UTC(2026, 8, 22, 20, 10, 1)).toISOString());
  });

  it('Dec21:S7d-6 evicts expired URLs on a new answer and reuses a fresh answer offline', async () => {
    const start = Date.UTC(2026, 8, 22, 20);
    let now = start;
    const f = fakeFetch(url => {
      if (url.includes('/v1/elevation')) return route(url);
      const elevations = new URL(url).searchParams.get('elevation')!.split(',').map(Number);
      const captured = fixture('forecast-gerlach-0-1202m.json') as { elevation: number }[];
      return { body: captured.map((variant, i) => ({ ...variant, elevation: elevations[i] })) };
    });
    const q = { place, siteM: 0, date: '2026-09-26', today: '2026-09-22' };
    const request = (siteM: number, fetchImpl = f.fetchImpl) => fetchWeather({ ...q, siteM }, { fetchImpl, now: () => now });
    await request(0);
    const expired = f.urls[1]!;
    now = start + 5 * 60_000;
    const fresh = await request(100);
    const freshUrl = f.urls[2]!;
    now = start + 11 * 60_000;
    const remove = vi.spyOn(Map.prototype, 'delete');
    try {
      await request(200);
      expect(remove).toHaveBeenCalledWith(expired);
      expect(remove).not.toHaveBeenCalledWith(freshUrl);
      // Refreshing the shared terrain request above leaves both fresh URLs usable.
      const offline = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
      await expect(request(100, offline)).resolves.toMatchObject({ retrievedAt: fresh.retrievedAt, variants: fresh.variants });
      expect(offline).not.toHaveBeenCalled();
    } finally { remove.mockRestore(); }
  });

  // The ERA5 archive is another host and another dataset; read here from a
  // real archive answer, with the real terrain answer for the same place.
  it('asks the ERA5 archive for a date more than 92 days back, and reads its answer', async () => {
    expect(parseElevation(fixture('elevation-blackrock.json'))).toBe(1191);
    const f = fakeFetch((u) => (u.includes('/v1/elevation')
      ? { body: fixture('elevation-blackrock.json') }
      : u.startsWith('https://archive-api.open-meteo.com/v1/archive?')
        ? { body: fixture('archive-blackrock-2025-06-14.json') }
        : { status: 404, body: { reason: `unexpected ${u}` } }));
    const a = await fetchWeather({
      place: { latitudeDeg: 40.87, longitudeDeg: -119.06, timezone: 'America/Los_Angeles' },
      siteM: 1190, date: '2025-06-14', today: '2026-09-22',
    }, { fetchImpl: f.fetchImpl });
    expect(f.urls).toHaveLength(2);
    expect(f.urls[1]).toContain('elevation=1190&');
    expect(f.urls[1]).toContain('&start_date=2025-06-13&end_date=2025-06-15');
    // Terrain 1191 m agrees with the 1190 m site within 30 m: one elevation.
    expect(a).toMatchObject({ endpoint: 'archive', demM: 1191, elevationsM: [1190], timezone: 'America/Los_Angeles' });
    const [v] = a.variants;
    expect(v!.samples).toHaveLength(72);
    // 2:00 PM PDT on Sat 14 Jun 2025, as ERA5 has it.
    expect(v!.samples.find((s) => s.unix === Date.UTC(2025, 5, 14, 21) / 1000)).toEqual({
      unix: Date.UTC(2025, 5, 14, 21) / 1000,
      cloudCoverPct: null, cloudCoverLowPct: null, visibilityM: null, dewPointC: null,
      windsAloft: [], temperatureC: 27.3, pressureHPa: 884.5, windSpeedMs: 2.02, windGustMs: 5.3, windFromDeg: 277,
    });
    expect(hoursOnLocalDate(v!.samples, a.timezone, '2025-06-14')).toHaveLength(24);
  });

  it('flies on without the terrain height when that request fails', async () => {
    const f = fakeFetch((u) => (u.includes('/v1/elevation') ? { status: 500, body: 'oops' } : { body: fixture('forecast-blackrock-1190m.json') }));
    const a = await fetchWeather({ place, siteM: 1190, date: '2026-09-26', today: '2026-09-22' }, { fetchImpl: f.fetchImpl });
    expect(a.demM).toBeNull();
    expect(a.elevationsM).toEqual([1190]);
    expect(await fetchElevation(1, 2, { fetchImpl: fakeFetch(() => ({ body: { elevation: [] } })).fetchImpl })).toBeNull();
  });

  it('passes a cancel through rather than reading it as "no terrain"', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const fetchImpl: typeof fetch = async (_u, init) => {
      if (init?.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      return new Response('{}');
    };
    await expect(fetchElevation(1, 2, { fetchImpl, signal: ctrl.signal })).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('words every failure for a rocketeer, and says nothing changed', async () => {
    const f400 = fakeFetch(() => ({ status: 400, body: fixture('forecast-400.json') }));
    const q = { endpoint: 'forecast' as const, latitudeDeg: 1, longitudeDeg: 2, elevationsM: [0], startDate: '2026-09-25', endDate: '2026-09-27' };
    const err400 = await fetchForecast(q, { fetchImpl: f400.fetchImpl }).catch((e: unknown) => e);
    expect(weatherErrorText(err400)).toMatch(/^Open-Meteo refused the request: Invalid value.*Your launch conditions are unchanged\.$/);
    // A server's own error page while it is down: not JSON, but an ERROR
    // status, so it reads as the status — never as a Wi-Fi sign-in page.
    const f503 = fakeFetch(() => ({ status: 503, body: '<html><h1>503 Service Unavailable</h1></html>' }));
    const err503 = await fetchForecast(q, { fetchImpl: f503.fetchImpl }).catch((e: unknown) => e);
    expect(weatherErrorText(err503)).toBe('Open-Meteo answered HTTP 503. Your launch conditions are unchanged.');
    const f400html = fakeFetch(() => ({ status: 400, body: '<html>Bad Request</html>' }));
    expect(weatherErrorText(await fetchForecast(q, { fetchImpl: f400html.fetchImpl }).catch((e: unknown) => e)))
      .toBe('Open-Meteo answered HTTP 400. Your launch conditions are unchanged.');
    // A sign-in page at 200 — or at 511, the captive-portal status — is the captive-portal wording.
    for (const status of [200, 511]) {
      const portal = fakeFetch(() => ({ status, body: '<!doctype html><title>Sign in to Wi-Fi</title>' }));
      expect(weatherErrorText(await fetchForecast(q, { fetchImpl: portal.fetchImpl }).catch((e: unknown) => e)))
        .toMatch(/^Open-Meteo sent a web page instead of weather — a Wi-Fi sign-in page\?/);
    }
    // A reason with a non-400 status follows the status: alone, "Internal."
    // named neither Open-Meteo nor what failed (review of 2026-09-23).
    const f502 = fakeFetch(() => ({ status: 502, body: { reason: 'Upstream busy' } }));
    expect(weatherErrorText(await fetchForecast(q, { fetchImpl: f502.fetchImpl }).catch((e: unknown) => e)))
      .toBe('Open-Meteo answered HTTP 502: Upstream busy. Your launch conditions are unchanged.');
    const f500why = fakeFetch(() => ({ status: 500, body: { error: true, reason: 'Internal' } }));
    expect(weatherErrorText(await fetchForecast(q, { fetchImpl: f500why.fetchImpl }).catch((e: unknown) => e)))
      .toBe('Open-Meteo answered HTTP 500: Internal. Your launch conditions are unchanged.');
    const f500 = fakeFetch(() => ({ status: 500, body: {} }));
    expect(weatherErrorText(await fetchForecast(q, { fetchImpl: f500.fetchImpl }).catch((e: unknown) => e)))
      .toBe('Open-Meteo answered HTTP 500. Your launch conditions are unchanged.');
    expect(weatherErrorText(new NetError('network', 'x'))).toBe('Could not reach Open-Meteo. Your launch conditions are unchanged.');
    expect(weatherErrorText(new NetError('timeout', 'x'))).toBe('Open-Meteo did not answer within 12 s. Your launch conditions are unchanged.');
  });
});

describe('context helpers', () => {
  it('requires the original fetch timestamp on every weather answer', () => {
    expectTypeOf<WeatherAnswer['retrievedAt']>().toEqualTypeOf<string>();
  });

  it('names a compass point and a grid distance', () => {
    expect(compassPoint(331)).toBe('NNW');
    expect(compassPoint(-10)).toBe('N');
    expect(compassPoint(294)).toBe('WNW');
    // The captured answer's grid cell is 1.4 km from Gerlach's town centre.
    expect(distanceM(40.65157, -119.35519, 40.66386, -119.35593) / 1000).toBeCloseTo(1.37, 2);
  });

  it('reuses a single date formatter across all samples in hoursOnLocalDate and keeps fetchGeocode internal', () => {
    const RealDtf = Intl.DateTimeFormat;
    let dtfCalls = 0;
    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (...args: Parameters<typeof Intl.DateTimeFormat>) {
      dtfCalls++;
      return new RealDtf(...args);
    } as typeof Intl.DateTimeFormat);
    try {
      const [v] = parseForecast(fixture('forecast-blackrock-1190m.json'), [1190]);
      expect(v!.samples).toHaveLength(72);
      dtfCalls = 0;
      const hours = hoursOnLocalDate(v!.samples, 'America/Los_Angeles', '2026-09-26');
      expect(hours).toHaveLength(24);
      expect(dtfCalls).toBe(3);
    } finally {
      spy.mockRestore();
    }
    expect('fetchGeocode' in openMeteoModule).toBe(false);
  });
});

it('keeps an elevation mismatch distinct with kilometre preferences', () => {
  const body = fixture('forecast-blackrock-1190m.json') as { elevation: number };
  body.elevation = 0.6;
  expect(() => parseForecast(body, [1.2], { ...INITIAL_UNITS, altitude: 'km' }))
    .toThrow('Open-Meteo answered for 0.0006 km (2 ft), not the 0.0012 km (3.9 ft) asked for.');
});
