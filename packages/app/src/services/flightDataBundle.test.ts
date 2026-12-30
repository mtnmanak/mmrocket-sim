// @vitest-environment happy-dom
import { encodeShareFragment } from './shareLink.js';
import { describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { strFromU8, unzipSync } from 'fflate';
import type { FlightResult } from '@online-openrocket/engine';
import { defaultTree } from '../tree/treeModel.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import type { DeploymentReport, SimRun } from './simReport.js';
import { buildFlightDataBundle, flightDataBundleContents, flightDataBundleWeatherCredit, type FlightDataBundleInput } from './flightDataBundle.js';
import { runExportContext } from './runExportContext.js';
import { carryWeatherProvenance, undoApply, validWeatherSnapshot, type WeatherSnapshot } from './weatherSnapshot.js';
import { exportOrk, importOrk } from './orkFile.js';
import type { WindProfileSource } from './windProfile.js';
import { exportConfigs } from './exportAssembly.js';
import { loadRuns, runsToCsv, runsToTable } from './simStore.js';
import { FlightDataBundleDialog } from '../components/FlightDataBundleDialog.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { isaPressurePa } from './atmosphere.js';
import { tableToXlsx } from './xlsx.js';
import { testMotor, testResolution } from './autoDelay.testSupport.js';
import { sharedFlightFixture } from './flightDataBundle.testSupport.js';
import { recordedFlight } from './realFlights.testSupport.js';
import { readRealFlightArchive } from './realFlights.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const run = { id: 'selected', when: 1000, rocket: 'Test', motor: 'C6', manufacturer: 'Estes',
  maxAltitude: 123, maxVelocity: 45, maxAcceleration: 20, maxMach: 0.2, timeToApogee: 4,
  comments: '', conditionsKey: 'latitudeDeg=61.234567|windAverage=3',
  aeroModel: 'classic', windAvg: 3,
} as SimRun;
const input = () => ({ design: { name: 'Test', tree: defaultTree(),
  launch: { ...DEFAULT_CONDITIONS, latitudeDeg: 61.234567, longitudeDeg: -149.765432 } },
  run, changedSince: ['the design'], includeCoordinates: true,
  measurements: { altimeterType: '', apogeeM: null, maxVelocityMs: null, liftoffMassKg: null, notes: '' },
});
const withoutSite = (x: FlightDataBundleInput) => ({
  ...x, includeCoordinates: false, sharedFlight: sharedFlightFixture(x.run, x.result),
});
const filesOf = (x: FlightDataBundleInput = input()) => unzipSync(buildFlightDataBundle(x).bytes);

describe('flight-data bundle', () => {
  it('never falls back to selected numbers for an unchecked export', () => {
    const x = { ...input(), includeCoordinates: false };
    expect(() => buildFlightDataBundle(x)).toThrow(/45 degrees/);
    expect(() => buildFlightDataBundle({ ...x, sharedFlight: sharedFlightFixture({ ...run, id: 'other' }) })).toThrow(/45 degrees/);
  });

  it('omits imported simulation extensions and document expressions only from unchecked designs', () => {
    const x = input();
    const extension = '<extension extensionid="org.example.Site"><entry key="location" type="string">63.456789, -146.987654</entry></extension>';
    const expressions = '<datatypes><type source="customexpression"><name>Site</name><symbol>site</symbol>'
      + '<unit unittype="auto">deg</unit><expression>64.987123</expression></type></datatypes>';
    const imported = importOrk(exportOrk(x.design)
      .replace(/<motorconfiguration\b[\s\S]*?<\/motorconfiguration>/, '')
      .replace('</conditions>', '</conditions>' + extension)
      .replace('<simulations>', expressions + '<simulations>'));
    const bundle = { ...x, design: { ...x.design, tree: imported.tree } };
    const checked = flightDataBundleContents(bundle);
    const unchecked = flightDataBundleContents(withoutSite(bundle));
    const checkedXml = strFromU8(checked.files['design.ork']!);
    const uncheckedXml = strFromU8(unchecked.files['design.ork']!);
    expect(checkedXml).toContain(extension);
    expect(checkedXml).toContain('<expression>64.987123</expression>');
    expect(uncheckedXml).not.toMatch(/<extension|<datatypes|63\.456789|-146\.987654|64\.987123/);
    expect(unchecked.notices).toContain('The bundle leaves out extra data that another program stored in the simulations of the opened file.');
    expect(unchecked.notices).toContain('The bundle leaves out custom expressions from the opened file.');
    expect(checked.notices).not.toContain('The bundle leaves out extra data that another program stored in the simulations of the opened file.');
  });
  it('exports a recorded run when the current design is empty', () => {
    const x = input();
    const files = filesOf({ ...x, design: { ...x.design, tree: { components: [] } } });
    expect(strFromU8(files['design.ork']!)).toContain('<name>Test</name>');
    expect(JSON.parse(strFromU8(files['run.json']!))).toMatchObject({ id: run.id, maxAltitude: run.maxAltitude });
    expect(files['run.csv']).toBeDefined();
  });
  it('keeps gravity, thrust-to-weight and Coriolis on every branch and rounds only measured log gravity', () => {
    const series = { time: [0, 1], altitude: [0, 10], velocity: [0, 20], mass: [1, 1], thrust: [80, 80],
      g: [9.8191234, 9.8190926], Twr: [8.1473662, 8.1473917], Ac: [0, 0.0021], Az: [1, 2] };
    const result = { summary: {}, events: [], series, branches: [{ name: 'Sustainer', events: [], series },
      { name: 'Booster', events: [], series: { ...series, g: [9.8187654, 9.8187654] } }] } as unknown as FlightResult;
    const flight = recordedFlight();
    const realFlights = [{ ...flight, runId: run.id, log: { ...flight.log!, gravityMs2: 9.8191234 } }];
    const x = { ...input(), run: { ...run, thrustToWeightAtRod: 8.1473662 }, result, realFlights };
    const closed = filesOf(withoutSite(x)), open = filesOf({ ...x, includeCoordinates: true });
    const header = (files: Record<string, Uint8Array>) => strFromU8(files['flight-data.csv']!).split('\n').slice(0, 3).join('\n');
    for (const name of ['Gravitational acceleration', 'Thrust-to-weight ratio', 'Coriolis acceleration']) {
      expect(header(open)).toContain(name);
      expect(header(open)).toMatch(new RegExp('Booster — .*' + name));
      expect(header(closed)).toContain(name);
      expect(header(closed)).toMatch(new RegExp('Booster — .*' + name));
    }
    expect(header(closed)).toContain('Vertical acceleration');
    const text = Object.values(closed).map(file => strFromU8(file)).join('');
    for (const figure of ['9.8191', '9.8187', '8.1473']) expect(text).toContain(figure);
    expect(JSON.parse(strFromU8(closed['run.json']!)).thrustToWeightAtRod).toBe(8.1473662);
    expect(JSON.parse(strFromU8(open['run.json']!)).thrustToWeightAtRod).toBe(8.1473662);
    expect(JSON.parse(strFromU8(closed['real-flights.json']!)).records[0].log.gravityMs2).toBe(9.8);
    expect(result.series).toHaveProperty('g');
  });
  const deployment = { openingOk: true, descentOk: true, velocityAtDeployment: 10, descentRate: 5,
    device: 'Main', isLanding: true, time: 2 } as DeploymentReport;
  const checked = { ...run, safeLiftoffSpeed: true, safeThrustToWeight: true, staticMarginOk: true,
    launchStaticMarginCal: 2.1, safeDeployment: true, safeLandingRate: true,
    deployments: [deployment, { ...deployment, device: 'Drogue', isLanding: false }],
    branches: [{ name: 'Booster', deployments: [deployment], landingRate: 5, safeLandingRate: true }] as SimRun['branches'],
  };

  it('makes verdicts unavailable in JSON and CSV for corrupt recorded limits', () => {
    const files = filesOf({ ...input(), run: { ...checked, safetyLimits: {
      minRodExitVelocity: 0, minThrustToWeight: 0, maxLandingRate: 0, warnDeploymentVelocity: 0, maxStaticMargin: 0,
    } } });
    const exported = JSON.parse(strFromU8(files['run.json']!));
    expect(exported).toMatchObject({
      safeLiftoffSpeed: null, safeThrustToWeight: null, staticMarginOk: null, staticMarginState: null,
      safeDeployment: null, safeLandingRate: null, launchStaticMarginCal: 2.1,
      deployments: [
        { openingOk: null, descentOk: null, descentRate: 5 },
        { openingOk: null, descentOk: true, descentRate: 5 },
      ],
      branches: [{ safeLandingRate: null, deployments: [{ openingOk: null, descentOk: null }] }],
    });
    expect(exported.unavailableSafetyChecks).toHaveLength(7);
    expect(exported.unavailableSafetyChecks).toEqual(expect.arrayContaining([
      'minRodExitVelocity', 'minThrustToWeight', 'maxLandingRate', 'maxDeploymentVelocity',
      'warnDeploymentVelocity', 'minStaticMargin', 'maxStaticMargin',
    ]));
    expect(strFromU8(files['manifest.json']!)).toContain('unavailableSafetyChecks');
    expect(strFromU8(files['run.csv']!)).toContain('Checks unavailable');
    expect(deployment.openingOk).toBe(true);
  });

  it('clears only drogue descent verdicts for an invalid drogue ceiling', () => {
    const files = filesOf({ ...input(), run: { ...checked, safetyLimits: { warnDrogueDescentRate: 0 } } });
    expect(JSON.parse(strFromU8(files['run.json']!))).toMatchObject({
      safeLandingRate: true, safeDeployment: true,
      deployments: [{ openingOk: true, descentOk: true }, { openingOk: true, descentOk: null }],
      unavailableSafetyChecks: ['warnDrogueDescentRate', 'maxDrogueDescentRate'],
    });
  });

  it.each(['typed check', 'stored acknowledgement'] as const)('keeps an abort and independent notes while clearing the unavailable landing check (%s)', evidence => {
    const metadata: Pick<SimRun, 'commentChecks' | 'commentAcks'> = evidence === 'typed check'
      ? { commentChecks: ['maxLandingRate', null] }
      : { commentAcks: [{ type: 'landing-rate', subject: [['name', 'Main']], value: 10 }, null] };
    const files = filesOf({ ...input(), run: { ...checked, safetyLimits: { maxLandingRate: 0 }, safeLandingRate: false,
      comments: 'Stale landing warning. | Independent warning.', commentLevels: ['warning', 'warning'],
      ...metadata, simWarnings: [{ key: 'SIM_ABORT', priority: 'HIGH', message: 'Flight aborted.' }] } });
    expect(JSON.parse(strFromU8(files['run.json']!))).toMatchObject({ safeLandingRate: null, unavailableSafetyChecks: ['maxLandingRate'],
      comments: 'Independent warning.', commentLevels: ['warning'], simWarnings: [{ key: 'SIM_ABORT' }] });
    const csv = strFromU8(files['run.csv']!);
    expect(csv).toContain('SIM_ABORT');
    expect(csv).toContain('Flight incomplete');
    expect(csv).toContain('Independent warning.');
    expect(csv).not.toContain('Stale landing warning.');
  });

  it.each([undefined, { maxLandingRate: 7 }])('keeps recorded verdicts for an absent or valid snapshot %j', safetyLimits => {
    const files = filesOf({ ...input(), run: { ...checked, safetyLimits } });
    const exported = JSON.parse(strFromU8(files['run.json']!));
    expect(exported).toMatchObject({ safeLandingRate: true, safeDeployment: true, staticMarginOk: true, deployments: checked.deployments });
    expect(exported).not.toHaveProperty('unavailableSafetyChecks');
  });

  it('keeps the barometric columns and appends the recorded run metadata to the run table and JSON', () => {
    const result = { summary: {}, events: [], series: { time: [0, 1], altitude: [0, 100],
      P: [isaPressurePa(1100), isaPressurePa(1190)] } } as unknown as FlightResult;
    const legacy = unzipSync(buildFlightDataBundle({ ...input(), result }).bytes);
    const series = strFromU8(legacy['flight-data.csv']!).split('\n');
    expect(series[0]?.split(',').at(-1)).toBe('A barometric altimeter would read (m)');
    expect(Number(series[2]?.split(',').at(-1))).toBeCloseTo(90, 7);
    const groupDelays: SimRun['groupDelays'] = [
      { group: 1, mounts: [{ mountPath: 'mp1:stage[0]/bodytube[0]', delayS: 0 }] },
      { group: 2, mounts: [
        { mountPath: 'mp1:stage[0]/bodytube[1]', delayS: 'plugged' },
        { mountPath: 'mp1:stage[0]/bodytube[2]', delayS: null, ignited: false },
      ] },
    ];
    const exportContext = runExportContext({ ...DEFAULT_CONDITIONS, launchAltitudeM: 1100,
      launchRodLengthM: 2.5, windAverage: 3, windStdDev: 0.5 });
    const rawGroups = groupDelays.map(group => ({ ...group, extraGroup: true,
      mounts: group.mounts.map(mount => ({ ...mount, extraMount: true })) }));
    const files = unzipSync(buildFlightDataBundle({ ...input(), run: {
      ...run, barometricApogeeM: 90, exportContext, appVersion: '0.123', batch: true, motorConfig: 'mixed 2+2', groupDelays: rawGroups,
    } }).bytes);
    const [header, row] = strFromU8(files['run.csv']!).split('\n');
    expect(header?.split(',').slice(-10, -5)).toEqual([
      'A barometric altimeter would read (m)', 'Launch guide length (m)', 'Wind profile', 'App version', 'Group delays (s)',
    ]);
    expect(row?.endsWith(`,90,2.5,"wind 3.00 m/s, gust σ 0.50 m/s",0.123,"${JSON.stringify(groupDelays).replaceAll('"', '""')}",,,,,"Diameter, Motor ID and Mount path: first of 2 motor groups"`)).toBe(true);
    const exportedRun = JSON.parse(strFromU8(files['run.json']!));
    expect(exportedRun).toMatchObject({ barometricApogeeM: 90, appVersion: '0.123',
      exportContext: { launch: { launchRodLengthM: 2.5, windAverage: 3, windStdDev: 0.5 } },
    });
    expect(exportedRun.groupDelays).toEqual(groupDelays);
    const manifest = JSON.parse(strFromU8(files['manifest.json']!));
    expect(manifest.appVersionAtRun).toBe('0.123');
    expect(manifest.jsonUnits.fields).toMatchObject({
      'exportContext.launch.launchRodLengthM': 'm', 'exportContext.launch.windAverage': 'm/s',
      'exportContext.launch.windStdDev': 'm/s', appVersion: 'version string',
      'groupDelays[].group': 'one-based group index',
      'groupDelays[].mounts[].delayS': 's from burnout, "plugged" for no charge, or null if the motor did not ignite in flight',
    });
  });

  it.each(['launchRodLengthM', 'windAverage', 'windStdDev'] as const)('omits a context with negative %s from every bundle export', key => {
    const exportContext = runExportContext({ ...DEFAULT_CONDITIONS, [key]: -1 });
    const files = filesOf({ ...input(), run: { ...run, exportContext, appVersion: '0.123' } });
    expect(JSON.parse(strFromU8(files['run.json']!))).not.toHaveProperty('exportContext');
    expect(JSON.parse(strFromU8(files['launch-and-weather.json']!))).toBeNull();
    expect(strFromU8(files['run.csv']!).split('\n')[1]).toMatch(/,,,0\.123,{5}$/);
    expect(JSON.parse(strFromU8(files['manifest.json']!))).toMatchObject({ appVersionAtRun: '0.123', launchAndWeather: 'not recorded' });
  });

  it.each([
    ['launchRodAngleDeg', 31], ['launchAltitudeM', -10000], ['latitudeDeg', 120],
    ['temperatureC', -300], ['pressureHPa', -1], ['longitudeDeg', 181], ['launchRodAimDeg', 181],
    ['timeStepS', 0], ['maxFlightTimeS', -1],
  ] as const)('Dec21:S7f-8 omits a context with an out-of-range %s', (key, value) => {
    const exportContext = runExportContext({ ...DEFAULT_CONDITIONS, [key]: value });
    const files = filesOf({ ...input(), includeCoordinates: true, run: { ...run, exportContext } });
    expect(JSON.parse(strFromU8(files['run.json']!))).not.toHaveProperty('exportContext');
    expect(JSON.parse(strFromU8(files['launch-and-weather.json']!))).toBeNull();
  });

  it.each([undefined, 'invalid'])('uses the context version when the run version is %s', appVersion => {
    const exportContext = { ...runExportContext(DEFAULT_CONDITIONS), appVersion: '0.123' };
    const files = filesOf({ ...input(), run: { ...run, appVersion, exportContext } });
    expect(JSON.parse(strFromU8(files['manifest.json']!)).appVersionAtRun).toBe('0.123');
    expect(JSON.parse(strFromU8(files['run.json']!))).not.toHaveProperty('appVersion');
    expect(strFromU8(files['run.csv']!).split('\n')[1]).toMatch(/,{6}$/);
  });

  it('Dec21:S7f-8 retains historical recorded timing above current editor limits', () => {
    const exportContext = { ...runExportContext({ ...DEFAULT_CONDITIONS, timeStepS: 2, maxFlightTimeS: 20_000 }),
      appVersion: '0.227' };
    const files = filesOf({ ...input(), includeCoordinates: true, run: { ...run, exportContext } });
    expect(JSON.parse(strFromU8(files['run.json']!)).exportContext).toEqual(exportContext);
    expect(JSON.parse(strFromU8(files['launch-and-weather.json']!))).toMatchObject({
      launch: { timeStepS: 2, maxFlightTimeS: 20_000 },
    });
  });

  it.each(['timeStepS', 'maxFlightTimeS'])('Dec21:S7f-8 keeps the launch record when %s was blank, and refuses a damaged one', key => {
    const exportContext = runExportContext(DEFAULT_CONDITIONS);
    const written = (value: unknown) => JSON.parse(strFromU8(filesOf({ ...input(), run: { ...run, exportContext: {
      ...exportContext, launch: { ...exportContext.launch, [key]: value },
    } } })['launch-and-weather.json']!)) as unknown;
    expect(written(null)).toMatchObject({ launch: { [key]: null, launchRodLengthM: DEFAULT_CONDITIONS.launchRodLengthM } });
    for (const damaged of [0, -1, 'x']) expect(written(damaged)).toBeNull();
  });

  it('leaves the manifest version unknown for a malformed context version and keeps its weather receipt', () => {
    const weather: WeatherSnapshot = {
      v: 1, provider: 'open-meteo', endpoint: 'forecast', model: 'best_match',
      place: { label: 'Pad', latitudeDeg: 40, longitudeDeg: -119, method: 'coordinates' },
      grid: { latitudeDeg: 40, longitudeDeg: -119 }, demElevationM: null, forAltitudeM: 0,
      timezone: 'UTC', validUnix: 1700000000, retrievedAt: '2023-11-14T22:13:20Z',
      fetched: { temperatureC: 20, pressureHPa: null, windSpeedMs: null, windGustMs: null, windFromDeg: null },
      applied: { temperatureC: 20 }, before: {},
    };
    const exportContext = { ...runExportContext({ ...DEFAULT_CONDITIONS, temperatureC: 20 }, weather), appVersion: 'not-a-version' };
    const files = filesOf({ ...input(), includeCoordinates: true, run: { ...run, appVersion: 'invalid', exportContext } });
    expect(JSON.parse(strFromU8(files['manifest.json']!))).toMatchObject({ appVersionAtRun: null, launchAndWeather: 'recorded with selected run' });
    expect(JSON.parse(strFromU8(files['launch-and-weather.json']!))).toMatchObject({ launch: exportContext.launch, weather });
  });

  it.each([
    { scale: 1, truncated: false },
    { scale: 1e100, truncated: true },
  ])('fits a 500-level wind profile in both CSV and XLSX (truncated: $truncated)', ({ scale, truncated }) => {
    const windLevels = Array.from({ length: 500 }, (_, index) => ({
      altitude: (index * 100 + 0.12345678912345) * scale,
      speed: 12.3456789123456 * scale, direction: -1.23456789123456,
      standardDeviation: 1.23456789123456 * scale,
    }));
    const exportContext = runExportContext({ ...DEFAULT_CONDITIONS, windLevels });
    const selected = { ...run, exportContext };
    const files = filesOf({ ...input(), run: selected });
    const table = runsToTable([selected]);
    const xlsx = unzipSync(tableToXlsx(table.headers, table.rows));
    const sheet = new DOMParser().parseFromString(strFromU8(xlsx['xl/worksheets/sheet1.xml']!), 'application/xml');
    const header = [...sheet.querySelectorAll('row[r="1"] c')].find(cell => cell.textContent === 'Wind profile');
    const windRef = header!.getAttribute('r')!.replace(/1$/, '2');
    const xlsxWind = sheet.querySelector(`c[r="${windRef}"]`)!.textContent!;
    const csvWind = strFromU8(files['run.csv']!).split('\n')[1]?.match(/,"([^"]*)",{6}$/)?.[1];
    expect(xlsxWind.length).toBeLessThanOrEqual(32_767);
    expect(csvWind).toBe(xlsxWind);
    const displayedLevels = xlsxWind.split('; ').length;
    if (truncated) {
      expect(displayedLevels).toBeLessThan(500);
      expect(xlsxWind.endsWith(` m/s… (${500 - displayedLevels} more levels: see launch-and-weather.json)`)).toBe(true);
    } else {
      expect(displayedLevels).toBe(500);
      expect(xlsxWind.startsWith('layers: 0.1 m: 12.35 m/s @ -70.7 deg, gust σ 1.23 m/s; ')).toBe(true);
      expect(xlsxWind.endsWith('49900.1 m: 12.35 m/s @ -70.7 deg, gust σ 1.23 m/s')).toBe(true);
    }
    expect(JSON.parse(strFromU8(files['launch-and-weather.json']!)).launch.windLevels).toEqual(windLevels);
  });

  it('includes the reserve only in the appended run CSV columns', () => {
    const files = unzipSync(buildFlightDataBundle({ ...input(), run: { ...run, windAngleReserve: {
      exitAngleRad: 0, marginCal: 1.2, zeroAngleRad: Math.PI / 12, zeroCrosswindMs: 8, zeroStatus: 'crossing',
    } } }).bytes);
    const [header, row] = strFromU8(files['run.csv']!).split('\n');
    expect(header?.split(',').slice(-5)).toEqual([
      'Group delays (s)', 'Wind reserve exit angle (deg)', 'Wind reserve exit margin (cal)',
      'Wind reserve zero-margin angle (deg)', 'Wind reserve zero-margin crosswind (m/s)',
    ]);
    expect(row?.split(',').slice(-4)).toEqual(['0', '1.2', '15', '8']);
    expect(JSON.parse(strFromU8(files['run.json']!))).not.toHaveProperty('windAngleReserve');
  });

  it('keeps browser-local acknowledgement fields out of bundle exports', () => {
    const files = unzipSync(buildFlightDataBundle({ ...input(), run: { ...run, warningAckDesignId: 'local-design-id',
      commentAcks: [{ type: 'landing-rate', subject: [['id', 'c7']], value: 7.3 }],
      simWarningAcks: [{ type: 'PARALLEL_FINS', subject: [['id', 'c6']], sourceNames: ['Fins'] }],
    } }).bytes);
    const exported = JSON.parse(strFromU8(files['run.json']!));
    for (const key of ['warningAckDesignId', 'commentAcks', 'simWarningAcks']) {
      expect(exported).not.toHaveProperty(key);
    }
    expect(strFromU8(files['design.ork']!)).not.toContain('local-design-id');
  });

  it('uses the recorded run atmosphere for the series after the design conditions change', () => {
    const p0 = isaPressurePa(1000, { effectiveKbf: true });
    const p1 = isaPressurePa(1500, { effectiveKbf: true });
    const result = { summary: {}, events: [], series: { time: [0, 1], altitude: [0, 79],
      P: [p0, p0 + (p1 - p0) * 79 / 500] } } as unknown as FlightResult;
    const recorded = { ...run, rogersKbf: true, barometricApogeeM: 79,
      exportContext: runExportContext({ ...DEFAULT_CONDITIONS, launchAltitudeM: 1000 }) };
    const x = input();
    const files = unzipSync(buildFlightDataBundle({ ...x, design: { ...x.design,
      launch: { ...x.design.launch, launchAltitudeM: 2000, temperatureC: 40 } }, run: recorded, result }).bytes);
    const [header, , peak] = strFromU8(files['flight-data.csv']!).split('\n').map(line => line.split(','));
    const index = header!.indexOf('A barometric altimeter would read (m)');
    expect(Number(peak?.[index])).toBeCloseTo(79, 6);
  });

  it('exports the recorded fingerprint and shares the recorded weather place only with bundle consent', () => {
    const x = input();
    const weather: WeatherSnapshot = {
      v: 1, provider: 'open-meteo', endpoint: 'forecast', model: 'best_match',
      place: { label: 'Recorded town', latitudeDeg: 40, longitudeDeg: -119, method: 'search' },
      grid: { latitudeDeg: 40, longitudeDeg: -119 }, demElevationM: null, forAltitudeM: 0,
      timezone: 'UTC', validUnix: 1700000000, retrievedAt: '2023-11-14T22:13:20Z',
      fetched: { temperatureC: 20, pressureHPa: null, windSpeedMs: null, windGustMs: null, windFromDeg: null },
      applied: { temperatureC: 20 }, before: {},
    };
    const designFingerprint = 'fp1:' + 'a'.repeat(64);
    const selected = { ...run, designFingerprint, exportContext: runExportContext(x.design.launch, weather) };
    const editedDesign = { ...x.design, name: 'New design at export' };
    const opts = { ...x, design: editedDesign, run: selected };
    const withLocation = filesOf({ ...opts, includeCoordinates: true });
    const withoutLocation = filesOf(withoutSite(opts));
    for (const files of [withLocation, withoutLocation]) {
      expect(JSON.parse(strFromU8(files['run.json']!)).designFingerprint).toBe(designFingerprint);
      expect(strFromU8(files['design.ork']!)).toContain(editedDesign.name);
    }
    expect(strFromU8(withLocation['run.csv']!)).toContain(`${designFingerprint},Recorded town,,`);
    expect(strFromU8(withoutLocation['run.csv']!)).toContain(designFingerprint + ',,,');
    expect(Object.values(withoutLocation).map(file => strFromU8(file)).join('')).not.toContain('Recorded town');
    expect(runsToCsv([selected])).toContain(designFingerprint + ',,,');
    const table = runsToTable([selected]);
    const weatherColumn = table.headers.indexOf('Weather place');
    expect(weatherColumn).toBeGreaterThanOrEqual(0);
    expect(table.rows[0]![weatherColumn]).toBe('');
    expect(strFromU8(filesOf({ ...x, includeCoordinates: true })['run.csv']!)).toMatch(/,{9}$/);
  });

  it.each(['retainedAir', 'beforeAir', 'sigmaEstimate'] as const)('W4-r18(d) credits a searched place carried in %s', field => {
    const x = input();
    const current: WeatherSnapshot = {
      v: 1, provider: 'open-meteo', endpoint: 'forecast', model: 'best_match',
      place: { label: 'Pad', latitudeDeg: 40, longitudeDeg: -119, method: 'coordinates' },
      grid: { latitudeDeg: 40, longitudeDeg: -119 }, demElevationM: null, forAltitudeM: 0,
      timezone: 'UTC', validUnix: 1700000000, retrievedAt: '2023-11-14T22:13:20Z',
      fetched: { temperatureC: 20, pressureHPa: 1000, windSpeedMs: null, windGustMs: null, windFromDeg: null },
      applied: field === 'retainedAir' ? { launchAltitudeM: 100 } : { temperatureC: 21 }, before: { launchAltitudeM: 0 },
    };
    const coordinatesOnly = { ...x, includeCoordinates: true,
      run: { ...run, exportContext: runExportContext(x.design.launch, current) } };
    expect(flightDataBundleWeatherCredit(coordinatesOnly)).toEqual({ openMeteo: true, geoNames: false });
    const previous: WeatherSnapshot = {
      ...current, place: { ...current.place, method: 'search', label: 'Earlier town' }, applied: { temperatureC: 20 },
    };
    const launch = { ...x.design.launch, temperatureC: 20, windStdDev: 2 };
    if (field === 'sigmaEstimate') {
      previous.applied = {};
      previous.fetched = { ...previous.fetched, windSpeedMs: 5, windGustMs: 11 };
      previous.sigmaEstimate = { applied: 2, before: 0.7, origin: { endpoint: 'forecast', windSpeedMs: 5, windGustMs: 11 } };
    }
    const weather = carryWeatherProvenance(previous, current, launch);
    const bundle = { ...x, includeCoordinates: true, run: { ...run, exportContext: runExportContext(x.design.launch, weather) } };
    const files = filesOf(bundle);
    const stored = JSON.parse(strFromU8(files['launch-and-weather.json']!)).weather[field];
    expect((field === 'sigmaEstimate' ? stored : stored.temperatureC).source?.place.label).toBe('Earlier town');
    expect(flightDataBundleWeatherCredit(bundle)).toEqual({ openMeteo: true, geoNames: true });
    expect(JSON.parse(strFromU8(files['manifest.json']!)).weatherCredit.places.text).toBe('GeoNames');
    expect(JSON.parse(strFromU8(filesOf(coordinatesOnly)['manifest.json']!)).weatherCredit).not.toHaveProperty('places');
    const privateFiles = filesOf(withoutSite(bundle));
    expect(JSON.parse(strFromU8(privateFiles['manifest.json']!)).weatherCredit).not.toHaveProperty('places');
    expect(strFromU8(privateFiles['launch-and-weather.json']!)).not.toContain('Earlier town');
    // The saved run retains its raw export context after validation. A method
    // alone cannot establish that it contains any GeoNames place label.
    const unlabelled = JSON.parse(JSON.stringify(bundle));
    const saved = unlabelled.run.exportContext.weather[field];
    const savedSource = (field === 'sigmaEstimate' ? saved : saved.temperatureC).source;
    savedSource.place = { method: 'search' };
    expect(JSON.parse(strFromU8(filesOf(unlabelled)['manifest.json']!)).weatherCredit).not.toHaveProperty('places');
    savedSource.place.label = ' \t ';
    expect(JSON.parse(strFromU8(filesOf(unlabelled)['manifest.json']!)).weatherCredit).not.toHaveProperty('places');

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      act(() => root.render(createElement(PrefsProvider, null,
        createElement(FlightDataBundleDialog, { source: bundle, onClose: () => {} }))));
      const consent = host.querySelector<HTMLInputElement>('.bundle-coordinate-choice input')!;
      expect(consent.labels?.[0]?.textContent).toContain('Include launch site coordinates');
      const geoNamesCredit = () => host.querySelector('a[href="https://www.geonames.org/"]');
      expect(geoNamesCredit()).toBeNull();
      act(() => consent.click());
      expect(geoNamesCredit()).not.toBeNull();
      act(() => consent.click());
      expect(geoNamesCredit()).toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it.each(['retainedAir', 'beforeAir'] as const)('W4-r18(d) opens the bundle for a saved run with no place in %s', field => {
    const x = input();
    const weather = {
      v: 1, provider: 'open-meteo', endpoint: 'forecast', model: 'best_match',
      place: { label: 'Pad', latitudeDeg: 40, longitudeDeg: -119, method: 'coordinates' },
      grid: { latitudeDeg: 40, longitudeDeg: -119 }, demElevationM: null, forAltitudeM: 0,
      timezone: 'UTC', validUnix: 1700000000, retrievedAt: '2023-11-14T22:13:20Z',
      fetched: { temperatureC: 20, pressureHPa: null, windSpeedMs: null, windGustMs: null, windFromDeg: null },
      applied: { temperatureC: 20 }, before: {},
      [field]: { temperatureC: { value: 19, forAltitudeM: 0, endpoint: 'forecast', source: {} } },
    };
    const key = 'online-openrocket.sim-runs.v1';
    localStorage.setItem(key, JSON.stringify([{ ...run, exportContext: { ...runExportContext(x.design.launch), weather } }]));
    try {
      const [loaded] = loadRuns();
      expect(loaded?.exportContext?.weather).toEqual(weather);
      const dialog = renderToStaticMarkup(createElement(PrefsProvider, null,
        createElement(FlightDataBundleDialog, { source: { ...x, run: loaded! }, onClose: () => {} })));
      expect(dialog).toContain('Export flight-data bundle');
      expect(dialog).toContain('Weather data by Open-Meteo.com');
      expect(dialog).not.toContain('GeoNames');
    } finally {
      localStorage.removeItem(key);
    }
  });

  it.each([false, true])('S7d-b6 retains launch provenance after legacy weather Undo (old capture: %s)', oldCapture => {
    const x = input();
    const receipt = validWeatherSnapshot({
      v: 1, provider: 'open-meteo', endpoint: 'forecast', model: 'best_match',
      place: { label: 'Pad', latitudeDeg: 40, longitudeDeg: -119, method: 'coordinates' },
      grid: { latitudeDeg: 40, longitudeDeg: -119 }, demElevationM: null, forAltitudeM: 0,
      timezone: 'UTC', validUnix: 1700000000, retrievedAt: '2023-11-14T22:13:20Z',
      fetched: { temperatureC: 20, pressureHPa: 1000, windSpeedMs: null, windGustMs: null, windFromDeg: null },
      applied: { temperatureC: 20, pressureHPa: 1000 }, before: {},
    });
    expect(receipt).not.toBeNull();
    const launch = undoApply({ ...x.design.launch, temperatureC: 20, pressureHPa: 1000 }, receipt!);
    const captured = runExportContext(launch);
    const exportContext = oldCapture ? { ...captured, launch } : captured;
    const files = filesOf({ ...x, run: { ...x.run, exportContext } });
    const context = JSON.parse(strFromU8(files['launch-and-weather.json']!));
    expect(context).toMatchObject({ launch: { launchAltitudeM: launch.launchAltitudeM }, weather: null });
    if (!oldCapture) expect(context.launch).toMatchObject({ temperatureC: null, pressureHPa: null });
    expect(JSON.parse(strFromU8(files['manifest.json']!)).launchAndWeather).toBe('recorded with selected run');
  });

  it('Dec21:BX-7 preserves nozzle differences passed through the shared Save assembler', () => {
    const x = input();
    const stage = x.design.tree.components[0]!;
    stage.nozzleExitDiameter = 0.01;
    const configs = exportConfigs([
      { id: 'A', name: 'Active', isDefault: true, motors: {}, nozzles: { [stage.id!]: 0.01 } },
      { id: 'B', name: 'Other', isDefault: false, motors: {}, nozzles: { [stage.id!]: 0.02 } },
    ], x.design.tree, () => []);
    const bundle = { ...x, design: { ...x.design, configs, activeConfigId: 'A' } };
    expect(flightDataBundleContents(bundle).notices.join(' ')).not.toContain('Nozzle exit diameters differ');
    expect(strFromU8(filesOf(bundle)['design.ork']!)).toContain('<nozzleconfiguration configid="B">0.02</nozzleconfiguration>');
  });
  it.each([
    { recorded: -149.765432, current: 10, expected: 'different' },
    { recorded: -149.765432, current: -149.765432, expected: 'same' },
    { recorded: null, current: 10, expected: 'different' },
    { recorded: null, current: -80.6, expected: 'same' },
    { recorded: undefined, current: -80.6, expected: 'same' },
  ])('separates site longitude from the physics comparison ($recorded / $current)', ({ recorded, current, expected }) => {
    const x = input();
    const bundle = { ...x, changedSince: [],
      design: { ...x.design, launch: { ...x.design.launch, longitudeDeg: current } },
      run: { ...run, exportContext: runExportContext({ ...x.design.launch, longitudeDeg: recorded }) },
    };
    const files = filesOf(withoutSite(bundle));
    const manifest = JSON.parse(strFromU8(files['manifest.json']!));
    expect(manifest).toMatchObject({ changedSince: [],
      changedSinceScope: 'simulation-relevant inputs; excludes site longitude and design presentation',
      coordinatesIncluded: false });
    expect(manifest).not.toHaveProperty('siteLongitudeComparison');
    expect(JSON.parse(strFromU8(filesOf(bundle)['manifest.json']!))).toMatchObject({ siteLongitudeComparison: expected });
    const all = Object.values(files).map(f => strFromU8(f)).join('\n');
    expect(all).not.toContain('-149.765432');
    expect(all).not.toContain('61.234567');
  });

  it('marks the site longitude comparison unknown without recorded launch context', () => {
    expect(JSON.parse(strFromU8(filesOf()['manifest.json']!)).siteLongitudeComparison).toBe('unknown');
  });

  it('exports and documents the recorded purchase name beside the raw designation and delay', () => {
    const x = input();
    const files = filesOf({ ...x, run: { ...x.run, motor: 'F25W', motorDisplayName: 'F25-6W', motorDesignation: 'F25W', delayS: 6 } });
    expect(JSON.parse(strFromU8(files['run.json']!))).toMatchObject({ motor: 'F25W', motorDisplayName: 'F25-6W', motorDesignation: 'F25W', delayS: 6 });
    expect(strFromU8(files['run.csv']!)).toContain('F25-6W');
    expect(strFromU8(files['manifest.json']!)).toContain('motorDisplayName');
  });

  it('Dec21:S7f-1 Dec21:S7f-b2 scopes staged Launch identity in the run table and bundle', () => {
    const launchPath = 'mp1:stage[1]/bodytube[0]';
    const reportedPath = 'mp1:stage[0]/bodytube[0]';
    const delayResolution = testResolution([['sustainer', testMotor()], ['booster', testMotor()]], [5, 5]);
    const mounts = [
      { ...delayResolution.mounts[0]!, mountPath: reportedPath, motorId: 'upper', count: 1 },
      { ...delayResolution.mounts[1]!, mountPath: launchPath, motorId: 'lower', count: 1 },
    ];
    const selected = { ...run, mountPath: launchPath, motorId: 'upper', delayMountId: 'sustainer', cantedFins: true,
      delayResolution: { ...delayResolution, mounts } };
    const files = filesOf({ ...input(), run: selected });
    const table = runsToTable([selected]);
    expect.soft(table.headers.slice(87, 90)).toEqual(['Motor ID', 'Mount path', 'Mount composition']);
    expect.soft(table.rows[0]?.slice(87, 89)).toEqual(['upper', launchPath]);
    expect.soft(JSON.parse(String(table.rows[0]?.[89]))).toEqual([
      { mountPath: reportedPath, motorId: 'upper', count: 1 },
      { mountPath: launchPath, motorId: 'lower', count: 1 },
    ]);
    const exported = JSON.parse(strFromU8(files['run.json']!));
    expect.soft(exported).toMatchObject({ motorId: 'upper', mountPath: launchPath });
    expect.soft(exported.delayResolution.mounts.map(({ mountPath, motorId }: typeof mounts[number]) => ({ mountPath, motorId })))
      .toEqual([{ mountPath: reportedPath, motorId: 'upper' }, { mountPath: launchPath, motorId: 'lower' }]);
    const [header, row] = strFromU8(files['run.csv']!).split('\n');
    expect.soft(header?.split(',').slice(-2)).toEqual(['Roll rate note', 'Motor ID scope']);
    expect.soft(header?.split(',')).toContain('Max roll rate (r/s)');
    expect.soft(row).toMatch(/,rough estimate for canted fins,Diameter and Motor ID: reported motor; Mount path: launch mount$/);
    const manifest = JSON.parse(strFromU8(files['manifest.json']!));
    const description = manifest.files.find((f: { path: string }) => f.path === 'run.json').description;
    expect.soft(description).toContain('motorId identifies the reported motor');
    expect.soft(description).toContain('mountPath identifies the installed launch mount');
    expect(description).toContain('delayResolution.mounts');
  });

  it.each([
    { changedSince: [], status: 'Current' },
    { changedSince: ['the design'], status: 'Changed' },
    { changedSince: null, status: 'Unknown' },
  ])('Dec21:S7f-b6 writes $status in the bundle CSV from the manifest comparison', ({ changedSince, status }) => {
    const files = filesOf({ ...input(), changedSince });
    expect(JSON.parse(strFromU8(files['manifest.json']!)).changedSince).toEqual(changedSince);
    const [header, row] = strFromU8(files['run.csv']!).split('\n').map(line => line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/));
    expect(row?.[header!.indexOf('Status')]).toBe(status);
  });

  it('Dec21:S1d-g4 omits corrupt consequence and nozzle fields from a saved run bundle', () => {
    const key = 'online-openrocket.sim-runs.v1';
    const nozzleImpulses = { pressureThrustNs: -0.25, baseReliefNs: 0, curveImpulseNs: 5, pressureThrustPercent: -5 };
    const pluggedChargeConsequences = ['Main did not deploy.'];
    const previous = localStorage.getItem(key);
    localStorage.setItem(key, JSON.stringify([
      { ...run, id: 'corrupt', pluggedChargeConsequences: [false], nozzleImpulses: { ...nozzleImpulses, pressureThrustNs: '-0.25' } },
      { ...run, pluggedChargeConsequences, nozzleImpulses },
      { ...run, id: 'partial', nozzleImpulses: { pressureThrustNs: 1 } },
      { ...run, id: 'extra', nozzleImpulses: { ...nozzleImpulses, extra: 'damaged' } },
      { ...run, id: 'string', pluggedChargeConsequences: 'Main did not deploy.' },
      { ...run, id: 'object', pluggedChargeConsequences: { 0: 'Main did not deploy.' } },
    ]));
    try {
      const [bad, good, partial, extra, string, object] = loadRuns();
      const exported = (selected: SimRun) => JSON.parse(strFromU8(filesOf({ ...input(), run: selected })['run.json']!));
      const corrupt = exported(bad!);
      expect(corrupt).toMatchObject({ id: 'corrupt', maxAltitude: run.maxAltitude });
      expect.soft(corrupt).not.toHaveProperty('pluggedChargeConsequences');
      expect(corrupt).not.toHaveProperty('nozzleImpulses');
      expect(exported(good!)).toMatchObject({ pluggedChargeConsequences, nozzleImpulses });
      expect(partial).not.toHaveProperty('nozzleImpulses');
      expect(extra).not.toHaveProperty('nozzleImpulses');
      for (const [id, malformed] of [['string', string], ['object', object]] as const) {
        const saved = exported(malformed!);
        expect.soft(saved.id).toBe(id);
        expect.soft(saved).not.toHaveProperty('pluggedChargeConsequences');
      }
    } finally {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    }
  });

  it('documents mixed JSON units and CSV column units without converting saved values', () => {
    const x = input();
    const selected = { ...run, motorDiameterMm: 18, execMs: 411.25, when: 1700000000123,
      launchStaticMarginCal: 0.85, launchStaticMarginPct: 12, stabilityFloorCal: 0.67, staticMarginOk: true, maxMach: 0.2,
      delayResolution: { policy: 'carrier-ballistic-v1' as const, mounts: [{ mountId: 'mount', mountName: 'Motor mount',
        motorIdentity: 'Estes C6', mode: 'manual' as const, flownDelay: 5, rawOptimum: null, recommendedDelay: null,
        burnoutTime: null, apogeeTime: null, branchId: null, branchName: null, status: 'fixed' as const }], probes: 0, elapsedMs: 25.5 },
      exportContext: runExportContext({ ...x.design.launch, temperatureC: 12, pressureHPa: 1000 }) };
    const result = { summary: {}, events: [], series: { time: [0], altitude: [123], velocity: [45],
      'φ': [61.234567], 'λ': [-149.765432] } } as unknown as FlightResult;
    const files = unzipSync(buildFlightDataBundle({ ...x, run: selected, result, includeCoordinates: true }).bytes);
    const manifest = JSON.parse(strFromU8(files['manifest.json']!));
    expect(manifest).toHaveProperty('jsonUnits');
    expect(manifest.jsonUnits.fields).toMatchObject({ motorDiameterMm: 'mm', execMs: 'ms', elapsedMs: 'ms',
      when: 'Unix epoch ms', runTimeUnixMs: 'Unix epoch ms', validUnix: 'Unix epoch s',
      temperatureC: 'degrees Celsius', pressureHPa: 'hPa',
      launchStaticMarginCal: 'calibers (body diameters)', launchStaticMarginPct: '%',
      stabilityFloorCal: 'calibers (body diameters)', maxMach: 'dimensionless' });
    expect(manifest.jsonUnits.suffixes).toMatchObject({ Mm: 'mm', Deg: 'degrees', Pct: '%', Cal: 'calibers (body diameters)' });
    expect(manifest.units).toContain('CSV headers govern each column');
    expect(manifest.units).toContain('coordinate degrees');
    expect(manifest.runStability.staticMarginState).toContain('short-ok (short-rocket caution)');
    expect(manifest.runStability.staticMarginOk).toContain('True for ok or short-ok');
    expect(JSON.parse(strFromU8(files['run.json']!))).toMatchObject({ motorDiameterMm: 18, execMs: 411.25,
      when: 1700000000123, launchStaticMarginCal: 0.85, launchStaticMarginPct: 12, stabilityFloorCal: 0.67,
      staticMarginState: 'short-ok', staticMarginOk: true, maxMach: 0.2,
      delayResolution: { elapsedMs: 25.5 } });
    expect(manifest.runTimeUnixMs).toBe(1700000000123);
    expect(JSON.parse(strFromU8(files['launch-and-weather.json']!)).launch).toMatchObject({ temperatureC: 12, pressureHPa: 1000 });
    expect(strFromU8(files['flight-data.csv']!)).toContain('Longitude (°)');
  });

  it('Dec21:S7f-b9 documents nozzle impulse units and the pressure-thrust percentage denominator', () => {
    const nozzleImpulses = { pressureThrustNs: -0.25, baseReliefNs: 0, curveImpulseNs: 5, pressureThrustPercent: -5 };
    const files = filesOf({ ...input(), run: { ...run, nozzleImpulses } });
    expect(JSON.parse(strFromU8(files['run.json']!)).nozzleImpulses).toEqual(nozzleImpulses);
    expect(JSON.parse(strFromU8(files['manifest.json']!)).jsonUnits.fields).toMatchObject({
      'nozzleImpulses.pressureThrustNs': 'N·s',
      'nozzleImpulses.baseReliefNs': 'N·s',
      'nozzleImpulses.curveImpulseNs': 'N·s',
      'nozzleImpulses.pressureThrustPercent': '% of ignited nozzle-equipped motors’ curve impulse',
    });
  });

  it.each([
    [0, 0.85, false, 'under', false, 'Static margin 0.85 cal — under-stable.'],
    [0.67, 0.85, false, 'short-ok', true, 'meets the 0.67 cal floor'],
    [0.67, 1.50, false, 'ok', true, ''],
    [0.67, 3.10, false, 'over', false, 'Static margin 3.10 cal — over-stable'],
    [0.67, 0.85, true, null, null, ''],
  ] as const)('reconciles a stale bundle verdict at floor %s and margin %s (imported %s)',
    (stabilityFloorCal, launchStaticMarginCal, importedSummary, staticMarginState, staticMarginOk, text) => {
      const x = input();
      const selected: SimRun = { ...run, stabilityFloorCal, launchStaticMarginCal, importedSummary,
        staticMarginState: 'short-ok', staticMarginOk: staticMarginOk !== true,
        comments: 'Static margin 0.05 cal — under 1 caliber. | Flight note.', commentLevels: ['caution', 'info'] };
      const files = unzipSync(buildFlightDataBundle({ ...x, run: selected }).bytes);
      const saved = JSON.parse(strFromU8(files['run.json']!));
      expect(saved).toMatchObject({ staticMarginState, staticMarginOk });
      if (stabilityFloorCal === 0) expect(saved).not.toHaveProperty('stabilityFloorCal');
      else expect(saved.stabilityFloorCal).toBe(stabilityFloorCal);
      if (text) expect(saved.comments).toContain(text);
      else expect(saved.comments).toBe('Flight note.');
      expect(saved.comments).not.toContain('Static margin 0.05 cal');
      expect(strFromU8(files['run.csv']!)).not.toContain('Static margin 0.05 cal');
      expect(selected.staticMarginState).toBe('short-ok');
    });

  it.each([
    { includeCoordinates: false, imported: false }, { includeCoordinates: true, imported: false },
    { includeCoordinates: false, imported: true }, { includeCoordinates: true, imported: true },
  ])('retains profile-only forecast provenance with coordinate consent $includeCoordinates (imported $imported)', ({ includeCoordinates, imported }) => {
    const windProfileSource: WindProfileSource = { kind: 'open-meteo', place: '61.234567, -149.765432',
      method: 'search', validUnix: 1700000000, surfaceFromDeg: 20, latitudeDeg: 61.234567, longitudeDeg: -149.765432 };
    const appliedLaunch = { ...input().design.launch, windAverage: 4,
      windLevels: [{ altitude: 0, speed: 4, direction: 0, standardDeviation: 0 }], windProfileSource };
    const launch = imported
      ? { ...DEFAULT_CONDITIONS, ...importOrk(exportOrk({ ...input().design, launch: appliedLaunch })).launch }
      : appliedLaunch;
    const context = runExportContext(launch);
    const x = { ...input(), includeCoordinates, design: { ...input().design, launch }, run: { ...run, exportContext: context } };
    const before = structuredClone(x);
    const files = filesOf(includeCoordinates ? x : withoutSite(x));
    const { latitudeDeg, longitudeDeg, ...credit } = windProfileSource;
    const expectedSource = includeCoordinates ? { ...credit, latitudeDeg, longitudeDeg } : { ...credit, place: '' };
    expect(JSON.parse(strFromU8(files['launch-and-weather.json']!)).launch.windProfileSource).toEqual(expectedSource);
    expect(JSON.parse(strFromU8(files['run.json']!)).exportContext.launch.windProfileSource).toEqual(expectedSource);
    // Round-trip the ordinary writer's metadata, as an imported profile will be.
    expect(importOrk(strFromU8(files['design.ork']!)).launch?.windProfileSource).toEqual(expectedSource);
    expect(JSON.parse(strFromU8(files['manifest.json']!)).weatherCredit.source.href).toBe('https://open-meteo.com/');
    if (!includeCoordinates) {
      const all = Object.values(files).map(f => strFromU8(f)).join('\n');
      expect(all).not.toContain('61.234567');
      expect(all).not.toContain('-149.765432');
    }
    expect(x).toEqual(before);
  });

  it('credits an Open-Meteo profile retained only in the current design', () => {
    const x = input();
    const files = unzipSync(buildFlightDataBundle({ ...x, design: { ...x.design,
      launch: { ...x.design.launch, windLevels: [{ altitude: 0, speed: 3, direction: 0 }],
        windProfileSource: { kind: 'open-meteo', place: 'Test site', validUnix: 1700000000, surfaceFromDeg: 20 } } } }).bytes);
    expect(JSON.parse(strFromU8(files['manifest.json']!)).weatherCredit.source.href).toBe('https://open-meteo.com/');
  });

  it.each([
    ['Gerlach, Nevada, United States', true],
    ['40.869000, -119.330000', false],
  ])('W4-r18(d) post-cap: a v0.144 profile with no method and place %s credits GeoNames: %s', (place, geoNames) => {
    const x = input();
    const design = { ...x.design, launch: { ...x.design.launch, windLevels: [{ altitude: 0, speed: 3, direction: 0 }],
      windProfileSource: { kind: 'open-meteo' as const, place, validUnix: 1700000000, surfaceFromDeg: 20 } } };
    expect(flightDataBundleWeatherCredit({ run, design }).geoNames).toBe(geoNames);
    const files = unzipSync(buildFlightDataBundle({ ...x, design, includeCoordinates: true }).bytes);
    expect(!!JSON.parse(strFromU8(files['manifest.json']!)).weatherCredit.places).toBe(geoNames);
  });

  it.each([false, true])('credits a saved run profile without recorded launch context (coordinates %s)', includeCoordinates => {
    const windProfileSource: WindProfileSource = { kind: 'open-meteo', place: 'Test site', method: 'search',
      validUnix: 1700000000, surfaceFromDeg: 20 };
    const x = { ...input(), includeCoordinates,
      run: { ...run, windLevels: [{ altitude: 0, speed: 3, direction: 0 }], windProfileSource } };
    const files = filesOf(includeCoordinates ? x : withoutSite(x));
    expect(JSON.parse(strFromU8(files['run.json']!)).windProfileSource)
      .toEqual({ ...windProfileSource, place: includeCoordinates ? 'Test site' : '' });
    expect(JSON.parse(strFromU8(files['manifest.json']!)).weatherCredit.source.href).toBe('https://open-meteo.com/');
    expect(JSON.parse(strFromU8(files['launch-and-weather.json']!))).toBeNull();
  });

  it('exports only the selected summary and marks a current design with stale/unknown inputs honestly', () => {
    const files = filesOf();
    expect(Object.keys(files).sort()).toEqual(['design.ork', 'launch-and-weather.json', 'manifest.json', 'measurements.json', 'run.csv', 'run.json']);
    const manifest = JSON.parse(strFromU8(files['manifest.json']!));
    expect(manifest).toMatchObject({ selectedRunId: 'selected', design: 'current design at export',
      changedSince: ['the design'], series: 'not available', launchAndWeather: 'not recorded', coordinatesIncluded: true });
    expect(manifest.files.map((f: { path: string }) => f.path).sort()).toEqual(Object.keys(files).sort());
    expect(JSON.parse(strFromU8(files['run.json']!)).maxAltitude).toBe(123);
    expect(strFromU8(files['run.csv']!)).toContain('123');
    expect(strFromU8(files['run.csv']!)).toContain('Guide (mph)');
    expect(strFromU8(files['run.csv']!)).toContain('Max altitude (m)');
    expect(JSON.parse(strFromU8(files['measurements.json']!))).toMatchObject({ apogeeM: null, liftoffMassKg: null });
    expect(JSON.parse(strFromU8(files['launch-and-weather.json']!))).toBeNull();
  });

  it('omits structured coordinates from the design, provenance keys, series and booster branches', () => {
    const series = { time: [0], altitude: [123], velocity: [45], 'φ': [61.234567], 'λ': [-149.765432] };
    const result = { summary: {}, events: [], series, branches: [{ name: 'Sustainer', series, events: [] }, { name: 'Booster', series, events: [] }] } as unknown as FlightResult;
    const x = { ...input(), result };
    const before = structuredClone(x);
    const files = filesOf(withoutSite(x));
    const all = Object.values(files).map(f => strFromU8(f)).join('\n');
    expect(all).not.toContain('61.234567');
    expect(all).not.toContain('-149.765432');
    expect(strFromU8(files['design.ork']!)).not.toMatch(/<launch(?:latitude|longitude)/);
    expect(strFromU8(files['flight-data.csv']!)).not.toMatch(/Latitude|Longitude/);
    expect(strFromU8(files['flight-data.csv']!)).toContain('Booster');
    expect(x).toEqual(before);
    const included = unzipSync(buildFlightDataBundle({ ...x, includeCoordinates: true }).bytes);
    expect(strFromU8(included['design.ork']!)).toContain('<launchlatitude>61.234567</launchlatitude>');
    expect(strFromU8(included['flight-data.csv']!)).toContain('Longitude');
  });

  it('keeps the selected run weather receipt and model separate from current conditions, with weather attribution and coordinate consent', () => {
    const weather: WeatherSnapshot = {
      v: 1, provider: 'open-meteo', endpoint: 'forecast', model: 'best_match',
      place: { label: '61.234567, -149.765432', latitudeDeg: 61.234567, longitudeDeg: -149.765432, method: 'coordinates' },
      grid: { latitudeDeg: 61.234567, longitudeDeg: -149.765432 }, demElevationM: 100, forAltitudeM: 100,
      timezone: 'America/Anchorage', validUnix: 1700000000, retrievedAt: '2026-10-13T00:00:00Z',
      fetched: { temperatureC: 12, pressureHPa: 1000, windSpeedMs: 4, windGustMs: 7, windFromDeg: 20 },
      applied: { latitudeDeg: 61.234567, longitudeDeg: -149.765432, temperatureC: 12 },
      before: { latitudeDeg: 61.234567, longitudeDeg: -149.765432, temperatureC: null, launchAltitudeM: 209 },
    };
    const nestedSource = { ...weather, demElevationM: 307 };
    weather.retainedAir = { pressureHPa: { value: 1000, endpoint: 'forecast', forAltitudeM: 100, source: nestedSource } };
    weather.beforeAir = { temperatureC: { value: 11, endpoint: 'forecast', forAltitudeM: 100,
      source: { ...nestedSource, demElevationM: 411 } } };
    weather.sigmaEstimate = { applied: 1, before: 0,
      origin: { endpoint: 'forecast', windSpeedMs: 4, windGustMs: 7 }, source: { ...nestedSource, demElevationM: 619 } };
    const context = runExportContext({ ...input().design.launch, temperatureC: 12, launchAltitudeM: 137 }, weather);
    weather.fetched.windSpeedMs = 99; // later weather edits cannot rewrite the run's receipt
    const x = { ...input(), run: { ...run, exportContext: context }, measurements: {
      altimeterType: 'Baro model', apogeeM: 121.5, maxVelocityMs: 44, liftoffMassKg: 0.125, notes: 'Calm at pad',
    } };
    const files = filesOf(withoutSite(x));
    const receipt = JSON.parse(strFromU8(files['launch-and-weather.json']!));
    expect(receipt.launch.temperatureC).toBe(12);
    expect(receipt.weather.fetched.windSpeedMs).toBe(4);
    expect(receipt.weather.place).toBeUndefined();
    expect(receipt.weather.grid).toBeUndefined();
    expect(receipt.launch.launchAltitudeM).toBe(137);
    expect(receipt.weather.before).not.toHaveProperty('launchAltitudeM');
    // The altitude a reading describes can be the terrain height of the place: out, at every depth.
    expect(JSON.stringify(receipt)).not.toContain('forAltitudeM');
    expect(JSON.stringify(receipt)).not.toContain('demElevationM');
    expect(Object.values(files).map(f => strFromU8(f)).join('\n')).not.toContain('61.234567');
    expect(strFromU8(files['manifest.json']!)).toContain('https://open-meteo.com/');
    expect(JSON.parse(strFromU8(files['measurements.json']!)).liftoffMassKg).toBe(0.125);
    expect(JSON.parse(strFromU8(files['run.json']!))).toMatchObject({ aeroModel: 'classic', exportContext: receipt });
    expect(strFromU8(files['run.json']!)).not.toContain('demElevationM');
    const included = unzipSync(buildFlightDataBundle({ ...x, includeCoordinates: true }).bytes);
    expect(JSON.parse(strFromU8(included['launch-and-weather.json']!))).toEqual(context);
    const sameAltitude = withoutSite({ ...x, run: { ...x.run, exportContext: {
      ...context, weather: { ...context.weather!, forAltitudeM: 137, before: { ...context.weather!.before, launchAltitudeM: 137 } },
    } } });
    const same = JSON.parse(strFromU8(filesOf(sameAltitude)['launch-and-weather.json']!)).weather;
    expect([same.before.launchAltitudeM, same.forAltitudeM]).toEqual([137, 137]);
  });

  it('marks imported summaries and unknown matches without inventing launch metadata or raw series', () => {
    const files = unzipSync(buildFlightDataBundle({ ...input(), run: { ...run, importedSummary: true }, changedSince: null }).bytes);
    expect(JSON.parse(strFromU8(files['manifest.json']!))).toMatchObject({ runSource: 'imported summary', changedSince: null, appVersionAtRun: null });
    expect(files['flight-data.csv']).toBeUndefined();
  });

  it('rejects invalid measurements instead of turning them into unknown or zero', () => {
    const x = input();
    expect(() => buildFlightDataBundle({ ...x, measurements: { ...x.measurements, apogeeM: -1 } })).toThrow(/zero or greater/);
    expect(() => buildFlightDataBundle({ ...x, measurements: { ...x.measurements, apogeeM: NaN } })).toThrow(/zero or greater/);
  });

  it('previews ordinary .ork export notices without mutating or accumulating the caller notices', () => {
    const x = { ...input(), includeCoordinates: true, design: { ...input().design, notes: ['Caller notice'],
      configs: [{ id: 'config', name: 'Config', isDefault: true, motors: {}, stageMassOverrides: {} }] } };
    const first = unzipSync(buildFlightDataBundle(x).bytes);
    const second = unzipSync(buildFlightDataBundle(x).bytes);
    const notices = JSON.parse(strFromU8(first['manifest.json']!)).designExportNotes;
    expect(notices).toContain('Caller notice');
    expect(notices.some((n: string) => n.includes('stage mass'))).toBe(true);
    expect(JSON.parse(strFromU8(second['manifest.json']!)).designExportNotes).toEqual(notices);
    expect(x.design.notes).toEqual(['Caller notice']);
  });

  it('uses the selected configuration notes when saved flight summaries are omitted', () => {
    const summaryNote = 'This copy leaves out 2 additional app flight summaries.';
    const selectedDelay = 'The Launch configuration saved Auto delay at 5 s.';
    const otherDelay = 'The other configuration saved Auto delay at 7 s.';
    const x = input();
    const bundle = {
      ...x, design: { ...x.design, notes: [summaryNote, selectedDelay, otherDelay], flightDataDefault: { maxAltitude: 100 } },
      sharedDesignNotes: [selectedDelay],
    };
    const unchecked = flightDataBundleContents(withoutSite(bundle));
    const checked = flightDataBundleContents(bundle);
    expect(strFromU8(unchecked.files['design.ork']!)).not.toContain('<flightdata');
    expect(unchecked.notices).toEqual([selectedDelay]);
    expect(JSON.parse(strFromU8(unchecked.files['manifest.json']!)).designExportNotes).toEqual([selectedDelay]);
    expect(strFromU8(checked.files['design.ork']!)).toContain('<flightdata');
    expect(checked.notices).toEqual([summaryNote, selectedDelay, otherDelay]);
  });

  it('keeps a user attachment byte-for-byte under a safe, separate archive path', () => {
    const attachment = { name: '../../manifest.json', bytes: new Uint8Array([0, 255, 42, 13, 10]) };
    const files = unzipSync(buildFlightDataBundle({ ...input(), attachment }).bytes);
    expect(files['attachment/manifest.json']).toEqual(attachment.bytes);
    expect(JSON.parse(strFromU8(files['manifest.json']!)).attachment).toEqual({ path: 'attachment/manifest.json', originalName: '../../manifest.json', bytes: 5 });
    expect(Object.keys(files).some(p => p.includes('..'))).toBe(false);
  });
});

it('keeps the bundle and its share payload byte-identical when report types are present', async () => {
  const source = { ...input(), run: { ...run, comments: 'Recovery note', commentLevels: ['caution' as const] } };
  vi.useFakeTimers();
  const uuid = vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000001');
  try {
    vi.setSystemTime(new Date(2026, 11, 21, 12));
    const baseline = buildFlightDataBundle(source);
    const typed = buildFlightDataBundle({ ...source, run: { ...source.run, commentTypes: ['opening-speed'] } });
    const fragment = (archive: Uint8Array) => encodeShareFragment(strFromU8(unzipSync(archive)['design.ork']!));
    expect(await fragment(typed.bytes) === await fragment(baseline.bytes)).toBe(true);
    expect(Buffer.compare(typed.bytes, baseline.bytes)).toBe(0);
  } finally {
    uuid.mockRestore();
    vi.useRealTimers();
  }
});

it('exports only the selected simulation’s records as an importable archive', async () => {
  const selected = [recordedFlight('first', run.id), recordedFlight('second', run.id)];
  const other = recordedFlight('other', 'another-simulation');
  const files = filesOf({ ...input(), realFlights: [...selected, other] });
  const bytes = files['real-flights.json']!;
  expect(await readRealFlightArchive(new File([strFromU8(bytes)], 'real-flights.json'))).toEqual(selected);
  const manifest = JSON.parse(strFromU8(files['manifest.json']!));
  expect(manifest.files.map((entry: { path: string }) => entry.path)).toContain('real-flights.json');
  expect(JSON.parse(strFromU8(files['run.json']!))).not.toHaveProperty('realFlights');
  expect(strFromU8(files['design.ork']!)).not.toContain('real-flights');
});

it('keeps saved run, bundle, CSV, XLSX, .ork and share link bytes identical with an empty real-flight collection', async () => {
  const source = input();
  vi.useFakeTimers();
  const uuid = vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000001');
  try {
    vi.setSystemTime(new Date(2026, 11, 21, 12));
    const original = JSON.stringify(source.run);
    const csv = runsToCsv([run]);
    const table = runsToTable([run]);
    const xlsx = tableToXlsx(table.headers, table.rows);
    const baseline = buildFlightDataBundle(source);
    const empty = buildFlightDataBundle({ ...source, realFlights: [] });
    expect(empty.bytes).toEqual(baseline.bytes);
    expect(buildFlightDataBundle({ ...source, realFlights: [recordedFlight('other', 'another-simulation')] }).bytes).toEqual(baseline.bytes);
    expect(JSON.stringify(source.run)).toBe(original);
    expect(runsToCsv([run])).toBe(csv);
    const after = runsToTable([run]);
    expect(tableToXlsx(after.headers, after.rows)).toEqual(xlsx);
    const design = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)['design.ork']!);
    expect(design(empty.bytes)).toBe(design(baseline.bytes));
    expect(await encodeShareFragment(design(empty.bytes))).toBe(await encodeShareFragment(design(baseline.bytes)));
  } finally {
    uuid.mockRestore();
    vi.useRealTimers();
  }
});
