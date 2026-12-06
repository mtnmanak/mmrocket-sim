// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { runExportContext, validRunExportContext } from './runExportContext.js';
import { loadRuns } from './simStore.js';
import type { WeatherSnapshot } from './weatherSnapshot.js';

it('r3 preserves saved-run export context with an older absent-before weather receipt', () => {
  const weather: WeatherSnapshot = {
    v: 1, provider: 'open-meteo', endpoint: 'forecast', model: 'best_match',
    place: { label: 'Pad', latitudeDeg: 40, longitudeDeg: -119, method: 'coordinates' },
    grid: { latitudeDeg: 40, longitudeDeg: -119 }, demElevationM: null, forAltitudeM: 0,
    timezone: 'UTC', validUnix: 1700000000, retrievedAt: '2023-11-14T22:13:20Z',
    fetched: { temperatureC: 20, pressureHPa: 1000, windSpeedMs: null, windGustMs: null, windFromDeg: null },
    applied: { temperatureC: 20, pressureHPa: 1000 }, before: {},
  };
  const context = runExportContext({ ...DEFAULT_CONDITIONS, temperatureC: 20, pressureHPa: 1000 }, weather);
  expect(validRunExportContext(context)).toBe(true);
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ id: 'older', exportContext: context }]));
  expect(loadRuns()[0]?.exportContext).toEqual(context);
});

beforeEach(() => localStorage.clear());

it('S7d-b6 restores an earlier run with omitted automatic temperature and pressure', () => {
  const context = runExportContext(DEFAULT_CONDITIONS);
  const launch = { ...context.launch };
  delete launch.temperatureC;
  delete launch.pressureHPa;
  const old = { ...context, launch };
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ id: 'older', exportContext: old }]));
  expect(loadRuns()[0]?.exportContext).toEqual(old);
  for (const key of ['temperatureC', 'pressureHPa']) {
    expect(validRunExportContext({ ...old, launch: { ...launch, [key]: 'auto' } })).toBe(false);
  }
});

it('129 keeps a valid recorded flight limit and rejects unreadable limit metadata', () => {
  const context = runExportContext({ ...DEFAULT_CONDITIONS, maxFlightTimeS: 3600 });
  expect(validRunExportContext(context)).toBe(true);
  for (const maxFlightTimeS of ['3600', {}, NaN, Infinity]) {
    expect(validRunExportContext({ ...context, launch: { ...context.launch, maxFlightTimeS } })).toBe(false);
  }
});

it.each([undefined, []].map(levels => [levels]))('refuses orphan wind provenance when levels are %j', windLevels => {
  const context = runExportContext(DEFAULT_CONDITIONS);
  const damaged = { ...context, launch: { ...context.launch, windLevels, windProfileSource: { kind: 'ork' } } };
  expect(validRunExportContext(damaged)).toBe(false);
});

it('preserves a valid saved context and drops corrupt contexts without dropping their runs', () => {
  const context = runExportContext(DEFAULT_CONDITIONS);
  expect(validRunExportContext(context)).toBe(true);
  const invalid = [null, [], { ...context, launch: {} }, { ...context, weather: {} },
    { ...context, launch: { ...context.launch, windLevels: 'bad' } },
    { ...context, launch: { ...context.launch, geodeticMethod: { toString: null } } }];
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([
    { id: 'valid', exportContext: context }, ...invalid.map((exportContext, i) => ({ id: String(i), exportContext })),
  ]));
  const runs = loadRuns();
  expect(runs).toHaveLength(7);
  expect(runs[0]!.exportContext).toEqual(context);
  expect(runs.slice(1).every(r => r.exportContext === undefined)).toBe(true);
});
