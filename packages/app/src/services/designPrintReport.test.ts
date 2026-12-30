// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WeatherCredit, weatherCreditHtml } from '../components/WeatherCredit.js';
import printReportSource from './designPrintReport.ts?raw';
import * as exMotors from './exMotors.js';
import type { ComponentNode, RocketTree, StaticInfo } from '@online-openrocket/engine';
import { designPrintHtml } from './designPrintReport.js';
import { FIN_DRAWING_OMISSION_NOTE } from '../tree/finOutline.js';
import { INITIAL_UNITS, IMPERIAL_UNITS } from '../prefs/units.js';
import { formatFlightChartLabel, type SimRun } from './simReport.js';
import { runsToTable } from './simStore.js';
import { candidateDelayText, recordedScalarIgnition } from './batchLoadout.js';
import { testMotor, testResolution } from './autoDelay.testSupport.js';
import { LATE_BURNOUT_CAUTION, validDelayResolution } from './autoDelaySolver.js';
import { buildDesign, KERNEL_HANDLES } from './buildDesign.js';
import { defaultTree, motorMounts, updateNode } from '../tree/treeModel.js';
import { addDeploymentCharge, editDeploymentCharge } from '../tree/deploymentCharges.js';
import type { MountMotor } from '../model/design.js';
import { importedSummaryRuns } from './orkFlightData.js';
import { importOrk } from './orkFile.js';
import { couplerRingFitNote } from '../components/ringFit.js';
import delayData from '../data/aerotechDelays.json';
import { formatDelayAverage, PRINTED_AVERAGE_NOTE, PUBLISHED_DELAYS_URL } from './publishedDelays.js';
import { resolveFlightState } from './flightState.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { runExportContext } from './runExportContext.js';
import { carryWeatherProvenance, type WeatherSnapshot } from './weatherSnapshot.js';
import * as transitionRadii from '../tree/transitionRadii.js';

it.each([false, true])('Dec21:S7d-g1 prints the same weather credit as the component (GeoNames: %s)', geoNames => {
  expect(weatherCreditHtml(geoNames)).toBe(renderToStaticMarkup(createElement(WeatherCredit, { geoNames })));
  expect(printReportSource).not.toContain('react-dom/server');
});

const tree: RocketTree = { name: 'Current <script>rocket</script>', components: [
  { type: 'stage', id: 'stage', children: [{ type: 'bodytube', id: 'tube', name: 'Tube', length: 0.254, outerRadius: 0.0254, materialName: 'Paper' }] },
] };
const info = { length: 0.254, refDiameter: 0.0508, mass: 0.0283495231, massEmpty: 0.02, cg: 0.1,
  cp: 0.18, cpWorst: 0.17, cna: 5, stabilityCalibers: 1.5748, stabilityCalibersWorst: 1.378, } as StaticInfo;
const run = { id: 'selected', rocket: 'Earlier design', motor: 'F40', manufacturer: 'Maker', flightConfig: 'Config B',
  when: 0, aeroModel: 'classic', maxAltitude: 304.8, maxVelocity: 30.48, maxAcceleration: 9.80665,
  timeToApogee: 7, maxMach: 0.2, delayS: 5, landingRate: 3.048, groundHitVelocity: 5,
  burnoutMass: 0.02, burnoutMassSettled: true, windAvg: 0, comments: 'Hard opening', commentLevels: ['warning'],
  deployments: [{ device: 'Main', time: 7, altitude: 304.8, velocityAtDeployment: 12.192,
    descentRate: 3.048, groundSpeed: 5, cd: 0.8, diameter: 0.5 }],
} as SimRun;
const input = { tree, info, units: IMPERIAL_UNITS, radiusMode: 'diameter' as const,
  stabilityUnit: 'both' as const, withMotors: true, appVersion: 'test', run, changedSince: ['the design'], };
function doc(html: string) { return new DOMParser().parseFromString(html, 'text/html').body; }

it('S4a-8 shows the drawn fin tab length beside the entered length', () => {
  const withFin: RocketTree = { components: [{ type: 'stage', children: [{
    type: 'bodytube', id: 'body', length: 0.2, outerRadius: 0.025, children: [
      { type: 'freeformfinset', id: 'fin-short', name: 'Clipped fin', points: [[0, 0], [0.02, 0.03], [0.05, 0]],
        tabLength: 0.07, tabHeight: 0.01 },
      { type: 'trapezoidfinset', id: 'fin-fit', name: 'Fitting fin', rootChord: 0.05, tabLength: 0.03, tabHeight: 0.01 },
    ],
  }] }] };
  const body = doc(designPrintHtml({ ...input, units: { ...INITIAL_UNITS, length: 'mm' }, tree: withFin, run: null }));
  const parts = [...body.querySelectorAll('tbody tr')];
  const dimensions = (name: string) => parts.find(row => row.textContent?.startsWith(name))?.children[2]?.textContent;
  expect(dimensions('Clipped fin')).toContain('Fin tab: 50 mm long as drawn, 70 mm entered. It stops at the ends of the root.');
  expect(dimensions('Fitting fin')).not.toContain('long as drawn');
});

it('RECOVERY-CHARGES-1 prints charge text safely beside the current deployment setting', () => {
  expect(designPrintHtml(input)).not.toContain('Deployment charges (current design)');
  const withDevice: RocketTree = { components: [{ type: 'stage', id: 'stage', children: [
    { type: 'bodytube', id: 'tube', length: 0.254, outerRadius: 0.0254, children: [
      { type: 'streamer', id: 'device', name: 'Drogue <A>', deployEvent: 'apogee' },
    ] },
  ] }] };
  const withCharge = editDeploymentCharge(addDeploymentCharge(withDevice, 'device', 'backup', 'charge'), 'charge',
    { altimeter: 'A & B', note: '<img src=example>' });
  const effective = updateNode(withCharge, 'device', { deployEvent: 'launch', deployDelay: 2 });
  const html = designPrintHtml({ ...input, tree: withCharge, componentFlightSettings: { tree: effective, name: 'Current' } });
  const headings = [...doc(html).querySelectorAll('h2')];
  const table = headings.find(h => h.textContent === 'Deployment charges (current design)')!.nextElementSibling!;
  expect(Array.from(table.querySelectorAll('td'), td => td.textContent)).toEqual(
    ['Drogue <A>', 'Launch, delay 2 s', 'Backup', 'Weight not entered', 'A & B', '<img src=example>']);
  expect(table.querySelector('img')).toBeNull();
});

it('reuses transition radii for ring dimensions and print fit advice', () => {
  const rings: ComponentNode[] = Array.from({ length: 32 }, (_, i) => ({
    type: 'centeringring', id: `ring-${i}`, length: 0.003, innerRadius: 0.005,
  }));
  const tree: RocketTree = { components: [{ type: 'stage', children: [
    { type: 'bodytube', length: 0.3, outerRadius: 0.025 },
    { type: 'transition', id: 'transition', length: 0.1, aftRadius: 0.03, children: rings },
  ] }] };
  const resolve = vi.spyOn(transitionRadii, 'resolveTransitionRadii');
  try {
    const html = designPrintHtml({ ...input, tree, run: null });
    expect(html.match(/Opening diameter:/g)).toHaveLength(32);
    // Three other report calculations also resolve radii once each.
    expect(resolve).toHaveBeenCalledTimes(4);
  } finally {
    resolve.mockRestore();
  }
});

it.each([undefined, 0.00025, 0.0005, 0.005])('Dec21:S7c-b9 prints max diameter only for a qualifying airframe (%s m radius)', outerRadius => {
  const tree: RocketTree = { components: outerRadius === undefined ? [] : [{ type: 'bodytube', outerRadius }] };
  const refDiameter = outerRadius === 0.0005 ? 0.001 : 0.01;
  const report = doc(designPrintHtml({ ...input, tree, info: { ...info, refDiameter }, run: null }));
  expect(report.textContent?.includes('max diameter')).toBe(outerRadius !== undefined && outerRadius >= 0.0005);
  if (outerRadius === 0.0005) expect(report.textContent).toContain('max diameter 0.039 in');
});

it('Dec21:S4b-b12 puts the omitted bump notice in the printed heading', () => {
  const tree: RocketTree = { components: [{ type: 'bodytube', children: [{ type: 'protuberance' as ComponentNode['type'],
    name: 'Air scoop', length: 0, width: 0.02, height: 0.01 }] }] };
  const report = doc(designPrintHtml({ ...input, tree, run: null }));
  expect([...report.querySelectorAll('main > p')].some(el => /Air scoop.*zero length.*omitted/.test(el.textContent ?? ''))).toBe(true);
});

it('Dec21:S7c-b2 identifies the additive override on the printed stage row', () => {
  const stage = { ...tree.components[0]!, name: 'Sustainer', overrideMass: 0.2 };
  const body = doc(designPrintHtml({ ...input, tree: { ...tree, components: [stage] }, run: null }));
  const rows = [...body.querySelectorAll('tbody tr')];
  expect(rows.filter(row => row.textContent?.includes('Stage override adds to its contents'))).toEqual([rows[0]]);
  expect(rows[0]?.textContent).toContain('Sustainer');
});

it('Dec21:S7d-g1 prints the same recorded weather credit as Fly', () => {
  const launch = { ...DEFAULT_CONDITIONS, windLevels: [{ altitude: 10, speed: 4, direction: 0 }],
    windProfileSource: { kind: 'open-meteo' as const, place: 'Gerlach, Nevada, US', method: 'search' as const,
      validUnix: Date.UTC(2026, 8, 26, 21) / 1000, surfaceFromDeg: 294 } };
  const body = doc(designPrintHtml({ ...input, run: { ...run, exportContext: runExportContext(launch) } }));
  expect(body.textContent).toContain('Winds aloft: Gerlach, Nevada, US');
  expect(body.querySelector('a[href="https://www.geonames.org/"]')?.textContent).toBe('GeoNames');
  const legacy = doc(designPrintHtml({ ...input, run: { ...run, windLevels: launch.windLevels, windProfileSource: launch.windProfileSource } }));
  expect(legacy.textContent).toContain('Winds aloft: Gerlach, Nevada, US');
  expect(legacy.querySelector('a[href="https://www.geonames.org/"]')?.textContent).toBe('GeoNames');
  expect(doc(designPrintHtml(input)).textContent).not.toContain('Weather data by Open-Meteo.com');
});

it('Dec21:S7d-g1 prints mixed sources only while their readings flew', () => {
  const first: WeatherSnapshot = {
    v: 1, provider: 'open-meteo', model: 'best_match', endpoint: 'forecast',
    place: { label: 'Gerlach', latitudeDeg: 40.65, longitudeDeg: -119.35, method: 'search' },
    grid: { latitudeDeg: null, longitudeDeg: null }, demElevationM: null, forAltitudeM: 0, timezone: 'UTC',
    validUnix: Date.UTC(2026, 8, 26, 21) / 1000, retrievedAt: '2026-09-22T18:00:00.000Z',
    fetched: { temperatureC: null, pressureHPa: null, windSpeedMs: 5, windGustMs: null, windFromDeg: null },
    applied: { windAverage: 5 }, before: { windAverage: DEFAULT_CONDITIONS.windAverage },
  };
  const next: WeatherSnapshot = { ...first, place: { ...first.place, label: 'Another field', latitudeDeg: 42 },
    applied: { temperatureC: 20 }, before: { temperatureC: null } };
  const launch = { ...DEFAULT_CONDITIONS, windAverage: 5, temperatureC: 20 };
  const weather = carryWeatherProvenance(first, next, launch);
  const print = (settings: typeof launch) => doc(designPrintHtml({ ...input,
    run: { ...run, exportContext: runExportContext(settings, weather) } })).textContent;
  expect(print(launch)).toMatch(/Mixed weather sources\. Temperature from Another field.*Wind avg from Gerlach/);
  expect(print({ ...launch, windAverage: 9, temperatureC: 25 })).not.toMatch(/Open-Meteo|Gerlach|Another field/);
  const profile = { ...launch, windAverage: 9, temperatureC: 25, windLevels: [{ altitude: 0, speed: 9, direction: 0 }],
    windProfileSource: { kind: 'open-meteo' as const, place: 'Gerlach', validUnix: first.validUnix,
      method: 'search' as const, surfaceFromDeg: 294 } };
  expect(print(profile)).toContain('Winds aloft: Gerlach');
  expect(print(profile)).not.toContain('Another field');
});

it.each(['', '   '])('Dec21:BX-14 names a blank design Rocket in print (%j)', name => {
  const html = designPrintHtml({ ...input, tree: { ...tree, name } });
  expect(doc(html).querySelector('h1')?.textContent).toBe('Rocket');
  expect(html).toContain('<title>Rocket — design and flight report');
});

it('Dec21:S7a-b10 prints a malformed restored automatic Cd as unknown', () => {
  const deployment = { ...run.deployments![0]!, device: 'Streamer', cd: '0.09' as unknown as number,
    cdAutomatic: true, diameter: null };
  const body = doc(designPrintHtml({ ...input, run: { ...run, deployments: [deployment] } }));
  expect(body.textContent).toContain('Cd Unknown');
});

it('Dec21:S7f-6 prints the recovery mass retained on a completed legacy run', () => {
  const body = doc(designPrintHtml({ ...input, units: INITIAL_UNITS,
    run: { ...run, burnoutMass: 0.04, burnoutMassSettled: undefined } }));
  expect(body.textContent).toContain('recovery mass: 40.0 g');
});

it('Dec21:S7c-b1 and Dec21:S7c-3 identify the flight setting and the covered mass in print', () => {
  const design: RocketTree = { components: [{ type: 'stage', id: 'assembly', name: 'Weighed stage',
    overrideMass: 0.1, overrideSubcomponentsMass: true, children: [
      { type: 'parachute', id: 'p', name: 'Main', deployEvent: 'altitude', deployAltitude: 91.44 },
    ] }, { type: 'stage', id: 'booster', name: 'Serial booster', overrideMass: 0.2, overrideSubcomponentsMass: true,
      separationEvent: 'ejection', separationDelay: 3, separationAltitude: 150 }] };
  const flight = resolveFlightState(design, [], null, {
    deployments: { p: { deployEvent: 'ejection', deployDelay: 0.5, deployAltitude: 91.44 } },
    separations: { booster: { separationEvent: 'burnout', separationDelay: 1, separationAltitude: 150 } },
  }, {});
  const body = doc(designPrintHtml({ ...input, run: null, tree: design, units: INITIAL_UNITS,
    componentFlightSettings: { tree: flight.tree, name: 'Flight B <current>' } }));
  expect(body.textContent).toContain('Deployment and separation settings for flight configuration: Flight B <current>.');
  const rows = [...body.querySelectorAll('tbody tr')].map(row => row.textContent);
  expect(rows[0]).toContain('Override includes everything inside');
  expect(rows[0]).not.toContain('Separate at');
  expect(rows[1]).toMatch(/Main.*Setting for flight: Deploy at: .*ejection.*0\.5/s);
  expect(rows[1]).toMatch(/Part’s own flight setting: Altitude \(descending\) 91\.44 m/);
  expect(rows[1]).toContain('Already counted in Weighed stage');
  const booster = rows.find(row => row?.includes('Serial booster'));
  expect(booster).toMatch(/Setting for flight: Separate at \(lower stages\): .*motor burnout; Separation delay.*: 1Part’s own flight setting:/);
  expect(booster).toContain('ejection charge (stored altitude 150 m), delay 3 s');
});

it('Dec21:S7c-b1 prints the separation of a lower stage without a weighed mass, and no missing material for a stage', () => {
  const design: RocketTree = { components: [{ type: 'stage', id: 'top', name: 'Top stage', children: [] },
    { type: 'stage', id: 'low', name: 'Lower stage', separationEvent: 'burnout', separationDelay: 1, children: [] }] };
  const body = doc(designPrintHtml({ ...input, run: null, tree: design, units: INITIAL_UNITS,
    componentFlightSettings: { tree: design, name: 'Flight B' } }));
  const rows = [...body.querySelectorAll('tbody tr')];
  expect(rows).toHaveLength(1);
  expect(rows[0]!.textContent).toMatch(/Lower stage.*Setting for flight: Separate at \(lower stages\): .*motor burnout; Separation delay.*: 1/s);
  expect(rows[0]!.querySelectorAll('td')[1]!.textContent).toBe('—');
});

it.each([[undefined, 'never', 'Did not ignite'], ['a', undefined, 'Did not ignite'], [undefined, undefined, '5 s']] as const)(
  'Dec21:S7f-7 prints no flown delay where no possible source lit (source %s, second mount %s)', (delayMountId, ignition, expected) => {
    const legacy = { ...run, batch: true, motorConfig: 'single', delayMountId, batchMounts: [
      { mountId: 'a', mountName: 'Left', motor: 'A', role: 'candidate' as const, count: 1, ignition: 'never' as const },
      { mountId: 'b', mountName: 'Right', motor: 'A', role: 'candidate' as const, count: 1, ...(ignition ? { ignition } : {}) },
    ] };
    const text = doc(designPrintHtml({ ...input, run: legacy })).textContent;
    expect(text).toContain(expected === '5 s' ? 'Primary motor ejection delay flown: 5 s' : 'Primary motor ejection delay: Did not ignite');
    const { headers, rows } = runsToTable([legacy]);
    // Which of two mounts the 5 s belongs to is not recorded, so the workbook does not say.
    expect(rows[0]![headers.indexOf('Delay (s)')]).toBe(expected === '5 s' ? 'Per-mount delays unavailable' : expected);
    // The CSV and the tables answer for both mounts: only when neither lit is that one answer.
    expect(candidateDelayText(legacy, 'flownDelay', String)).toBe(ignition ? 'Did not ignite' : 'Per-mount delays unavailable');
  });

// One answer for the run's one delay figure, on every surface that shows it (lanes M2C, M2D and M2E meet here).
it.each([
  ['a Launch that lost its delay record', false, 'a', ['after-landing', undefined], 'Ignited after landing', 'Left: ignited after landing; Right: unavailable'],
  ['a stopped Launch', false, 'a', ['flight-stopped', undefined], 'Did not ignite', 'Left: did not ignite; Right: unavailable'],
  ['a Batch row whose candidates both lit on the ground', true, undefined, ['after-landing', 'after-landing'], 'Ignited after landing', 'Ignited after landing'],
  ['a Batch row with two different reasons', true, undefined, ['after-landing', 'never'], 'No ignition in flight', 'No ignition in flight'],
  ['a Batch row that names its delay motor beside another reason', true, 'a', ['never', 'after-landing'], 'Did not ignite', 'No ignition in flight'],
  ['a Batch row whose other candidate burned', true, 'a', ['never', undefined], 'Did not ignite', 'Per-mount delays unavailable'],
] as const)('Dec21:S7a-b1 / Dec21:S7a-b2 / Dec21:S7f-7 gives no delay figure for %s', (_, batch, delayMountId, states, scalar, table) => {
  const legacy: SimRun = { ...run, batch, ...(batch ? { motorConfig: 'single' } : {}), delayMountId, delayS: 5, optimumDelayS: 6, delayResolution: undefined,
    batchMounts: (['Left', 'Right'] as const).map((mountName, i) => ({ mountId: i ? 'b' : 'a', mountName, motor: 'A', count: 1,
      role: batch || !i ? 'candidate' as const : 'kept' as const, ...(states[i] ? { ignition: states[i] } : {}) })) };
  expect(recordedScalarIgnition(legacy)).toBe(scalar);
  // A motor that did not burn in flight has no optimum either: no archived figure, and no word about a mount that burned.
  for (const field of ['rawOptimum', 'recommendedDelay'] as const) {
    expect(candidateDelayText({ ...legacy, recommendedDelayS: 7 }, field, String)).toBe(table);
    expect(candidateDelayText({ ...legacy, recommendedDelayS: 7 }, field, String, 'workbook')).toBe(scalar);
  }
  const text = doc(designPrintHtml({ ...input, run: legacy })).textContent;
  expect(text).toContain(`Primary motor ejection delay: ${scalar}`);
  expect(text).not.toContain('ejection delay flown:');
  const { headers, rows } = runsToTable([legacy]);
  expect(rows[0]![headers.indexOf('Delay (s)')]).toBe(scalar);
  expect(candidateDelayText(legacy, 'flownDelay', String)).toBe(table);
  expect(formatFlightChartLabel({ ...legacy, motorDisplayName: 'A' })).not.toContain('5 s delay');
});

it('Dec21:S7f-7 checks the scalar source when the delay vector is invalid', () => {
  const resolution = testResolution([['a', testMotor()]], [7]);
  resolution.mounts[0]!.recommendedDelay = 3;
  expect(validDelayResolution(resolution)).toBe(false);
  const batchMounts = [
    { mountId: 'a', mountName: 'Lead', motor: 'A', role: 'candidate', count: 1, ignition: 'never' },
    { mountId: 'b', mountName: 'Peer', motor: 'B', role: 'kept', count: 1 },
  ] satisfies NonNullable<SimRun['batchMounts']>;
  const recorded = { ...run, batchMounts, delayResolution: resolution };
  const unlit = doc(designPrintHtml({ ...input, run: { ...recorded, delayMountId: 'a' } }));
  expect(unlit.textContent).toContain('Primary motor ejection delay: Did not ignite');
  expect(unlit.textContent).not.toContain('Primary motor ejection delay flown:');
  const lit = doc(designPrintHtml({ ...input, run: { ...recorded, delayMountId: 'b' } }));
  expect(lit.textContent).toContain('Primary motor ejection delay flown: 5 s');
  const { headers, rows } = runsToTable([{ ...recorded, delayMountId: 'a' }, { ...recorded, delayMountId: 'b' }]);
  expect(rows.map(row => row[headers.indexOf('Delay (s)')])).toEqual(['Did not ignite', 5]);
  const chartLabel = formatFlightChartLabel({ ...recorded, batchMounts: batchMounts.slice(0, 1),
    delayMountId: 'a', motorDisplayName: 'F40' });
  expect(chartLabel).toContain('never ignites');
  expect(chartLabel).not.toContain('5 s delay');
});

it.each([[6.34567, '6.3 : 1'], [NaN, 'Unknown']] as const)('Dec21:S7f-g4 formats the departure ratio (%s)', (ratio, expected) => {
  const body = doc(designPrintHtml({ ...input, run: { ...run, thrustToWeightAtRod: ratio } }));
  expect(body.textContent).toContain(`thrust : weight: ${expected}`);
});

it.each([[0.3456789012345678, '0.346'], [NaN, 'Unknown']] as const)('Dec21:S7f-g4 formats printed Mach (%s)', (maxMach, expected) => {
  const body = doc(designPrintHtml({ ...input, run: { ...run, maxMach } }));
  const speed = [...body.querySelectorAll('p')].find(p => p.textContent?.startsWith('Peak ground speed:'));
  expect(speed?.textContent?.split('; Mach: ')[1]).toBe(expected);
});

it('Dec21:S7f-7 finds an unlit legacy scalar source without a recorded delay mount ID', () => {
  const legacy = { ...run, batchMounts: [
    { mountId: 'a', mountName: 'Lead', motor: 'A', role: 'candidate' as const, count: 1, ignition: 'never' as const },
    { mountId: 'b', mountName: 'Peer', motor: 'B', role: 'kept' as const, count: 1 },
  ] };
  const body = doc(designPrintHtml({ ...input, run: legacy }));
  expect(body.textContent).toContain('Primary motor ejection delay: Did not ignite');
  expect(body.textContent).not.toContain('Primary motor ejection delay flown:');
  const { headers, rows } = runsToTable([legacy]);
  expect(rows[0]![headers.indexOf('Delay (s)')]).toBe('Did not ignite');
});

it('Dec21:S13b-3 prints the selected run’s recorded curve evidence', () => {
  const flownCurves = [{ motor: 'Recorded motor', mount: 'A <script> B', impulseNs: 70,
    catalogueImpulseNs: 80, catalogueRatio: 0.875, source: 'Recorded source', missingPublishedExit: true }] satisfies NonNullable<SimRun['flownCurves']>;
  const body = doc(designPrintHtml({ ...input, run: { ...run, flownCurves } }));
  expect(body.textContent).toContain('Flown curve for Recorded motor (A <script> B) 70.00 N·s · 87.5% of catalogue total (80.00 N·s) · Recorded source · No published nozzle exit');
  expect(body.querySelector('script')).toBeNull();
  expect(doc(designPrintHtml(input)).textContent).not.toContain('Flown curve for');
});

it('discloses the current design margin separately from the selected flight', () => {
  const limits = { minStaticMargin: 0.5, maxLandingRate: 8 };
  const html = designPrintHtml({ ...input, info: { ...info, safetyLimits: limits } });
  const separator = html.indexOf('<h2>Selected flight / range card</h2>');
  const current = html.slice(0, separator);
  expect(current).toContain('Current design judged against your safety limits: minimum static margin 0.5 cal (default 1 cal).');
  expect(current).not.toContain('landing 8');
  expect(html.slice(separator)).not.toContain('Judged against your safety limits:');
});

it.each([[0.79, true], [0.81, true], [1.2, false]] as const)('prints the Hybrid reserve and finish comparison at exit Mach %s',
  (exitMach, allowance) => {
    const body = doc(designPrintHtml({ ...input, run: { ...run, aeroModel: 'hybrid', hybridBand: [0.8, 1.2],
      windAngleReserve: { exitAngleRad: 0, exitMach, marginCal: 1.2, zeroAngleRad: Math.PI / 12,
        zeroCrosswindMs: 10, zeroStatus: 'crossing' } },
    finishComparison: { smoother: { apogeeM: 304.8 }, rougher: null } }));
    expect(body.textContent).toContain('0.0° angle of attack · 1.20 cal remaining · zero margin at 15.0°');
    expect(body.textContent).toContain('equivalent crosswind 22.4 mph');
    expect(body.textContent).toContain('Dahlquist');
    expect(body.textContent?.includes('Allow 0.3 caliber under Rogers Kbf')).toBe(allowance);
    expect(body.textContent).toMatch(/apogee with smoother finish 1,?000 ft · no rougher finish/);
  });

it('Dec21:S7a-g4 prints the reserve help in radians', () => {
  const body = doc(designPrintHtml({ ...input, units: { ...INITIAL_UNITS, angle: 'rad' },
    run: { ...run, aeroModel: 'classic', windAngleReserve: {
      exitAngleRad: 0, marginCal: 1.2, zeroAngleRad: Math.PI / 12, zeroCrosswindMs: 10, zeroStatus: 'crossing',
    } } }));
  const help = [...body.querySelectorAll('p')].find(paragraph => paragraph.textContent?.includes('Dahlquist'))?.textContent;
  expect(help).toContain('above 0.349 rad');
  expect(help).not.toContain('20°');
});

it('prints the frozen purchase name for the selected run', () => {
  const body = doc(designPrintHtml({ ...input, run: { ...run, motor: 'F25W', motorDisplayName: 'F25-6W', manufacturer: 'AeroTech', delayS: 6 } }));
  expect(body.textContent).toContain('Earlier design');
  expect(body.textContent).toContain('AeroTech F25-6W');
});

it('prints extent figures for a retained oversized freeform outline', () => {
  const points = [[0, 0], ...Array.from({ length: 139_999 }, (_, i) => [0.01 + i / 140_001 * 0.05, 0.04]), [0.08, 0]];
  const fin: ComponentNode = { type: 'freeformfinset', id: 'fin', name: 'Retained fin', points };
  const design: RocketTree = { components: [{ type: 'stage', children: [
    { type: 'bodytube', id: 'body', outerRadius: 0.027, length: 0.2, children: [fin] },
  ] }] };
  const body = doc(designPrintHtml({ ...input, tree: design, units: INITIAL_UNITS }));
  expect(body.textContent).toMatch(/Retained fin.*Span from root: 40 mm.*Axial extent: 80 mm/s);
});

it('S4b-2 identifies an oversized retained fin omitted from the printed schematic', () => {
  const oversized = structuredClone(tree);
  oversized.components[0]!.children![0]!.children = [{ type: 'freeformfinset', id: 'large', name: 'Retained fin',
    thickness: 0.003, points: Array.from({ length: 130_000 }, (_, i) => [i / 130_000, 0.05]) }];
  const printed = doc(designPrintHtml({ ...input, tree: oversized }));
  expect(printed.textContent).toContain('Fin outlines over the point limit are left out of this drawing.');
  expect(printed.textContent).toContain('Retained fin');
});

describe('S4b-2 print headers with an oversized fin', () => {
  const oversized = structuredClone(tree);
  oversized.components[0]!.children![0]!.children = [{ type: 'freeformfinset', id: 'large', name: 'Retained fin',
    points: Array.from({ length: 5001 }, (_, i) => [i / 5001, 0.05]) }];

  it('honours a calibers-only preference', () => {
    const printed = doc(designPrintHtml({ ...input, tree: oversized, run: null, stabilityUnit: 'cal' }));
    const header = [...printed.querySelectorAll('p')].map(p => p.textContent);
    expect(header.find(line => line?.startsWith('CG '))).toMatch(/margin 1\.38 cal$/);
    expect(header.some(line => line?.startsWith('Launch mass '))).toBe(true);
    // The note itself, or a header that lost it would still pass (agy W3I r3).
    expect(header).toContain(FIN_DRAWING_OMISSION_NOTE);
  });

  it('keeps dimensions and redacts the partial loadout', () => {
    const printed = doc(designPrintHtml({ ...input, tree: oversized, run: null,
      motorFailures: [{ mountId: 'refused', text: 'Refused motor' }] }));
    const header = [...printed.querySelectorAll('p')].map(p => p.textContent);
    expect(header.some(line => line?.startsWith('Length ') && line.includes('max diameter'))).toBe(true);
    expect(header.some(line => line?.startsWith('Dry mass ') && line.includes('complete assigned loadout: Unknown'))).toBe(true);
    expect(header).toContain('CG, CP and stability for the complete assigned loadout: Unknown');
    expect(header.some(line => line?.startsWith('CG ') || line?.startsWith('Launch mass '))).toBe(false);
    expect(header).toContain(FIN_DRAWING_OMISSION_NOTE);
  });
});

it('S4a-b6 labels the automatic streamer coefficient in a printed deployment', () => {
  const body = doc(designPrintHtml({ ...input, run: { ...run, deployments: [
    { ...run.deployments![0]!, device: 'Streamer', cd: 0.089371, cdAutomatic: true, diameter: null },
  ] } }));
  expect(body.textContent).toContain('Cd 0.09 (auto)');
});

it('explains why the printed deployment cannot give a Cd for a shared name', () => {
  const body = doc(designPrintHtml({ ...input, run: { ...run, deployments: [
    { ...run.deployments![0]!, cd: null, cdUnavailableReason: 'shared-name' },
  ] } }));
  expect(body.textContent).toContain('Cd Unavailable (shared device name)');
});

it.each([
  [{ batch: true, batchLoadoutUnavailable: true }, 'Per-mount delays unavailable'],
  [{ completeMotorCount: true }, 'Delay unavailable'],
  [{ completeMotorCount: true, launchAllUnlit: true }, 'Did not ignite'],
] as const)('S7a-11 a missing loadout cannot establish a printed flown delay (%j)', (evidence, disclosure) => {
  const delayResolution = testResolution([['a', testMotor(false, 7)]], [7]);
  const body = doc(designPrintHtml({ ...input, run: { ...run, ...evidence, delayS: 7, delayResolution } }));
  expect(body.textContent).toContain(disclosure);
  expect(body.querySelector('[aria-label="Per-mount ejection delays"]')).toBeNull();
});

it.each([['airspeed', ''], ['vertical', ' (vertical speed fallback)'], ['ground', ' (ground speed fallback)']] as const)(
  'Dec21:S7a-b3 names a fallback opening speed in print, and only that: %s', (openingSpeedBasis, suffix) => {
    const text = doc(designPrintHtml({ ...input, run: { ...run, deployments: [{ ...run.deployments![0]!, openingSpeedBasis }] } })).textContent!;
    const at = text.slice(text.indexOf('opening speed '));
    const figure = at.slice(0, at.indexOf(';'));
    if (suffix) expect(figure.endsWith(suffix)).toBe(true);
    else expect(figure).not.toMatch(/fallback|airspeed/);
  });

it('S13b-g7 prints the count scope for a multiple-mount candidate', () => {
  const body = doc(designPrintHtml({ ...input, run: {
    ...run, batch: true, batchTargetMountIds: ['a', 'b', 'c', 'd'], motorCount: 4,
  } }));
  expect(body.textContent).toContain('Motor count (installed in candidate mounts): 4');
});

it('S8-b1 prints CP while the zero-mass design has no CG or margin', () => {
  const body = doc(designPrintHtml({ ...input, run: null, withMotors: false, info: { ...info, mass: 0, massEmpty: 0 } }));
  expect(body.textContent).toContain('CP 6.693 in from nose tip');
  expect(body.textContent).toContain('CG and margin unavailable');
});

it.each(['centeringring', 'bulkhead', 'launchlug', 'railbutton'])('prints the imported %s line count and spacing', type => {
  const design = importOrk(`<openrocket version="1.10"><rocket><subcomponents><stage><subcomponents>
    <bodytube><radius>0.03</radius><length>0.5</length><subcomponents><${type}><name>Repeated</name>
    <length>0.005</length><instancecount>3</instancecount><instanceseparation>0.1</instanceseparation>
    </${type}></subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`);
  const body = doc(designPrintHtml({ ...input, tree: design.tree }));
  const part = [...body.querySelectorAll<HTMLTableRowElement>('tbody tr')].find(r => r.cells[0]?.textContent?.startsWith('Repeated'));
  expect(part?.cells[3]?.textContent).toBe('3');
  expect(part?.cells[2]?.textContent).toContain(
    (type === 'railbutton' ? 'Distance between buttons' : 'Instance spacing') + ' (in): 3.93701',
  );
});

it('ADV r2 prints unavailable fixed advice with the same reason as the screen', () => {
  const resolution = testResolution([['fixed', testMotor(false, 5)]], [5]);
  const body = doc(designPrintHtml({ ...input, run: { ...run, delayResolution: resolution } }));
  const row = body.querySelector('table[aria-label="Per-mount ejection delays"] tbody tr')!;
  expect(row.textContent?.match(/Unavailable/g)).toHaveLength(2);
  expect(body.textContent).toContain('Fixed-delay advice needs an established ballistic optimum and one known burnout on the main carrier.');
  expect(body.textContent).toContain('A single-mount flight can keep this advice without landing.');
  expect(body.textContent).toContain('Multi-mount advice also needs a completed flight with burnout before apogee.');
  expect(body.textContent).toContain('completed flight');
  expect(body.textContent).toContain('before apogee');
});

it('S13a-3-1 prints the factory-plugged exception when no other mount needs the evidence explanation', () => {
  const base = testResolution([['fixed', testMotor(false, Infinity)]], [Infinity]);
  const delayResolution = { ...base, policy: 'carrier-ballistic-v3' as const,
    mounts: [{ ...base.mounts[0]!, mode: 'plugged' as const, pluggedOnly: true as const }] };
  const body = doc(designPrintHtml({ ...input, run: { ...run, delayResolution } }));
  expect(body.textContent).toContain('A motor sold only plugged has no charge to time, so it gets no delay advice.');
  expect(body.textContent).not.toContain('Fixed-delay advice needs an established ballistic optimum');
});

it('J10 prints static fallback provenance beside the flight values', () => {
  const body = doc(designPrintHtml({ ...input, run: { ...run, launchCG: 0.26, launchCP: 0.29,
    launchStaticMarginCal: 1.3, launchGuideDesignValues: ['cg', 'cp', 'stability'] } }));
  expect(body.textContent).toContain('CG: design estimate; no guide-exit sample');
  expect(body.textContent).toContain('CP: design estimate; no guide-exit sample');
  expect(body.textContent).toContain('Static margin: design estimate; no guide-exit sample');
});

it('prints the short-rocket caution in amber for the current design and selected flight', () => {
  const body = doc(designPrintHtml({ ...input, stabilityUnit: 'cal',
    info: { ...info, stabilityCalibersWorst: 0.85, stabilityFloorCal: 0.67 },
    run: { ...run, launchStaticMarginCal: 0.79, stabilityFloorCal: 0.67 } }));
  const cautions = [...body.querySelectorAll('p.caution')].map(line => line.textContent);
  expect(cautions).toEqual(expect.arrayContaining([
    expect.stringContaining('margin △ 0.85 cal — short-rocket caution'),
    'Launch stability: △ 0.79 cal — short-rocket caution',
  ]));
});

it('prints the under-stable warning in red in the current-design section', () => {
  const body = doc(designPrintHtml({ ...input, stabilityUnit: 'cal', run: null,
    info: { ...info, stabilityCalibersWorst: 0.45, stabilityFloorCal: 0.60 } }));
  expect(body.querySelector('p.danger')?.textContent).toContain('margin ⚠ 0.45 cal — under-stable');
});

it.each([
  [0.45, false, 'danger', '⚠ 0.45 cal — under-stable'],
  [0.9999, false, 'caution', '△ just under 1 caliber — short-rocket caution'],
  [3.1, false, 'caution', '△ 3.10 cal — over-stable'],
  [0.85, true, '', '—'],
] as const)('prints the selected-flight verdict for %s cal (imported %s)', (margin, importedSummary, tier, text) => {
  const body = doc(designPrintHtml({ ...input, stabilityUnit: 'cal',
    run: { ...run, launchStaticMarginCal: margin, stabilityFloorCal: 0.67, importedSummary } }));
  const row = [...body.querySelectorAll('p')].find(line => line.textContent?.startsWith('Launch stability:'));
  expect(row?.textContent).toBe(`Launch stability: ${text}`);
  expect(row?.className).toBe(tier);
});

it.each(['G80T in Inner Tube', 'E30T in Tube 1, Tube 3; E20 in Tube 2, Tube 4', 'Batch loadout not recorded'])(
  'r4-1 prints the batch loadout once without a quoted configuration: %s', flightConfig => {
    const body = doc(designPrintHtml({ ...input, run: { ...run, batch: true, flightConfig } }));
    const heading = flightConfig === 'Batch loadout not recorded' ? 'Batch · loadout not recorded' : `Batch · Flew: ${flightConfig}`;
    expect([...body.querySelectorAll('p')].some(p => p.textContent?.startsWith(`${heading} · overrides: `))).toBe(true);
    expect(body.textContent).not.toContain(`Batch from “${flightConfig}”`);
    // Closure review r4: once, not also as a raw Configuration line, and never the fallback's raw label.
    const text = body.textContent ?? '';
    if (flightConfig !== 'Batch loadout not recorded') expect(text.split(flightConfig).length - 1).toBe(1);
    expect(text).not.toContain('Batch loadout not recorded');
    expect(text).not.toContain('Configuration: ');
  });

it('prints the measured band column that was previously missing from the range card', () => {
  const resolution = testResolution([['band', testMotor(false, 5)]], [5]);
  resolution.mounts[0]!.motorIdentity = '5f5e57811e865c0004c955d8';
  const d = doc(designPrintHtml({ ...input, run: { ...run, delayResolution: resolution } }));
  const table = d.querySelector('table[aria-label="Per-mount ejection delays"]')!;
  expect(table.querySelector('thead th:last-child')!.textContent).toBe('Published test delays');
  expect(table.querySelector('tbody tr td:last-child')!.textContent).toBe('4.5–5.2 s (3 motors)');
  expect(d.textContent).toContain('not a guarantee');
  expect(d.textContent).not.toContain('Printed average only:');
});

it('prints published bands and printed averages with their separate explanations', () => {
  const [id, motor] = Object.entries(delayData.averages)[0]!;
  const delay = motor.delays[0]!;
  const resolution = testResolution([['average', testMotor(false, delay.nominalS)], ['band', testMotor(false, 5)]], [delay.nominalS, 5]);
  resolution.mounts[0]!.motorIdentity = id;
  resolution.mounts[1]!.motorIdentity = '5f5e57811e865c0004c955d8';
  const d = doc(designPrintHtml({ ...input, run: { ...run, delayResolution: resolution } }));
  const table = d.querySelector('table[aria-label="Per-mount ejection delays"]')!;
  expect(table.querySelector('thead th:last-child')!.textContent).toBe('Published test delays');
  expect(table.textContent).toContain(formatDelayAverage(delay));
  expect(table.textContent).toContain('4.5–5.2 s (3 motors)');
  const rows = table.querySelectorAll('tbody tr');
  expect(rows).toHaveLength(2);
  expect(rows[0]!.querySelector('th')!.textContent).toContain('average');
  expect(rows[0]!.querySelector('td:last-child')!.textContent).toBe(formatDelayAverage(delay));
  expect(rows[1]!.querySelector('th')!.textContent).toContain('band');
  expect(rows[1]!.querySelector('td:last-child')!.textContent).toBe('4.5–5.2 s (3 motors)');
  expect(d.textContent).toContain(PRINTED_AVERAGE_NOTE);
  expect(d.textContent).toContain('shortest and longest');
  resolution.mounts.pop();
  const averageOnly = doc(designPrintHtml({ ...input, run: { ...run, delayResolution: resolution } }));
  expect(averageOnly.textContent).toContain(PRINTED_AVERAGE_NOTE);
  expect(averageOnly.textContent).not.toContain('shortest and longest');
  expect(averageOnly.textContent).toContain('The flight fires the charge at exactly the flown delay.');
  expect(averageOnly.querySelector(`a[href="${PUBLISHED_DELAYS_URL}"]`)?.textContent).toBe('AeroTech’s certification documents');
});
it('Round 2 counts every recorded installed motor, including never ignition but excluding empty tubes', () => {
  const batchMounts: NonNullable<SimRun['batchMounts']> = [
    { mountId: 'a', mountName: 'A', role: 'candidate', motor: 'Candidate', count: 2 },
    { mountId: 'b', mountName: 'B', role: 'kept', motor: 'Kept', count: 3, ignition: 'never' },
    { mountId: 'c', mountName: 'C', role: 'empty', motor: null, count: 4 },
  ];
  const selected = { ...run, batch: true, batchMounts };
  expect(doc(designPrintHtml({ ...input, run: selected })).textContent)
    .toContain('Complete flight motor count: 5 (installed, including 3 that did not ignite).');
  for (const batch of [false, 'true' as never]) {
    expect(doc(designPrintHtml({ ...input, run: { ...selected, batch } })).textContent)
      .toContain('Complete flight motor count: 5 (installed, including 3 that did not ignite).');
  }
  expect(doc(designPrintHtml({ ...input, run: { ...selected, batchMounts: [{ ...batchMounts[0]!, count: 0 }] } })).textContent)
    .toContain('Complete flight motor count: Unknown (not recorded).');
});
it('Dec21:BX-10 prints a stopped motor with neutral count wording and a late motor with a qualified delay', () => {
  const delayResolution = testResolution([['a', testMotor(false, 5)], ['b', testMotor(false, 5)], ['c', testMotor(false, 5)]], [5, 5, 5]);
  const batchMounts: NonNullable<SimRun['batchMounts']> = [
    { mountId: 'a', mountName: 'A', role: 'candidate', motor: 'A', count: 1 },
    { mountId: 'b', mountName: 'B', role: 'kept', motor: 'B', count: 1, ignition: 'flight-stopped' },
    { mountId: 'c', mountName: 'C', role: 'kept', motor: 'C', count: 1, ignition: 'after-landing' },
  ];
  const d = doc(designPrintHtml({ ...input, run: { ...run, delayResolution, batchMounts } }));
  expect(d.textContent).toContain('Complete flight motor count: 3 (installed, including 1 that did not ignite).');
  const rows = d.querySelectorAll('table[aria-label="Per-mount ejection delays"] tbody tr');
  expect(rows[2]!.querySelector('td:last-child')!.textContent).toBe('Ignited after landing');
});

it('Dec21:S3a-7 prints the per-cluster qualifier on a pod-inclusive mixed result', () => {
  const selected = { ...run, batch: true, motorConfig: 'mixed 2+2', motorCount: 8 };
  expect(doc(designPrintHtml({ ...input, run: selected })).textContent).toContain('mixed 2+2 per cluster');
});

it('Dec21:S7a-b2 qualifies the primary delay in print when only the late loadout evidence is usable', () => {
  const selected: SimRun = { ...run, delayS: 7, batchMounts: [
    { mountId: 'a', mountName: 'A', role: 'candidate', motor: 'A', count: 1, ignition: 'after-landing' },
  ] };
  const d = doc(designPrintHtml({ ...input, run: selected }));
  expect(d.textContent).toContain('Primary motor ejection delay: Ignited after landing');
  expect(d.textContent).not.toContain('Primary motor ejection delay flown: 7 s');
});
it.each([0.0099, 0.0101, 0.01025, 0.0103])('HF7 r2 prints the shared advice beside the ring opening for tube radius %s m', radius => {
  const ring: ComponentNode = { type: 'centeringring', id: 'ring', innerRadius: 0.01, length: 0.003 };
  const tree: RocketTree = { components: [{ type: 'bodytube', length: 0.3, outerRadius: 0.03,
    children: [ring, { type: 'tubecoupler', length: 0.3,
      children: [{ type: 'innertube', length: 0.3, outerRadius: radius }] }] }] };
  const d = doc(designPrintHtml({ ...input, tree, units: INITIAL_UNITS }));
  const cell = d.querySelectorAll('tbody tr')[1]!.querySelector('td:nth-child(3)')!;
  const advice = couplerRingFitNote(tree, ring);
  if (radius > 0.01) {
    expect(cell.textContent).toContain('Opening diameter: 20 mm');
    expect(cell.querySelector('.note.caution')?.textContent).toBe(`Caution: ${advice}`);
  } else {
    expect(cell.textContent).not.toContain('Exports keep that hole size');
  }
});
it.each([true, false])('Dec21:W3-r24 reports fit against the stated opening (direct=%s)', direct => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube',
    length: 0.3, outerRadius: 0.03, children: [
      { type: 'centeringring', id: 'ring', length: 0.003, innerRadius: direct ? 0.012 : 0.01 },
      ...(direct ? [{ type: 'innertube', length: 0.3, outerRadius: 0.009 } as ComponentNode] : []),
      { type: 'tubecoupler', length: 0.3, children: [
        { type: 'innertube', length: 0.3, outerRadius: direct ? 0.011 : 0.012 },
      ] },
    ],
  }] }] };
  const text = doc(designPrintHtml({ ...input, tree, units: INITIAL_UNITS })).textContent;
  expect(text).toContain(`Opening diameter: ${direct ? 24 : 20} mm`);
  expect(text?.includes('cannot pass through')).toBe(!direct);
});
it.each(['trapezoidfinset', 'ellipticalfinset', 'freeformfinset'] as const)('prints the fillet material pair for %s', type => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [
    { type, materialName: 'Balsa', filletRadius: 0.003, filletMaterialName: 'Epoxy', filletDensity: 1100 },
  ] }] };
  const d = doc(designPrintHtml({ ...input, tree, units: INITIAL_UNITS }));
  expect(d.querySelector('tbody td:nth-child(2)')!.textContent).toContain('Fillet material: Epoxy');
  expect(d.querySelector('tbody td:nth-child(2)')!.textContent).toContain('Fillet material density (kg/m³): 1100');
});
it('omits unused fillet materials from an imported freeform fin build sheet', () => {
  const { tree } = importOrk(`<openrocket version="1.10"><rocket><subcomponents><stage><subcomponents>
    <bodytube><length>0.3</length><radius>0.02</radius><thickness>0.001</thickness><subcomponents>
    <freeformfinset><name>Freeform</name><fincount>3</fincount><crosssection>rounded</crosssection>
    <filletradius>0</filletradius><filletmaterial type="bulk" density="680">Cardboard</filletmaterial>
    <finpoints><point x="0" y="0"/><point x="0.02" y="0.03"/><point x="0.06" y="0"/></finpoints>
    </freeformfinset></subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`);
  const fin = tree.components[0]!.children![0]!.children![0]!;
  expect(fin.filletMaterialName).toBe('Cardboard');
  expect(fin.filletRadius ?? 0).toBe(0);
  expect(doc(designPrintHtml({ ...input, tree })).textContent).not.toContain('Fillet material');
});
it.each([
  ['', 'Cardboard (default)', '0.68'],
  ['<filletmaterial type="bulk" density="950">custom</filletmaterial>', 'Custom', '0.95'],
  ['<filletmaterial type="bulk" density="0">Epoxy</filletmaterial>', 'Cardboard (default)', '0.68'],
])('S13a-2-4 prints the effective fillet material and density from an imported fin (%s)', (material, name, density) => {
  const { tree } = importOrk(`<openrocket version="1.10"><rocket><subcomponents><stage><subcomponents>
    <bodytube><length>0.3</length><radius>0.02</radius><thickness>0.001</thickness><subcomponents>
    <freeformfinset><name>Freeform</name><fincount>3</fincount><crosssection>rounded</crosssection>
    <filletradius>0.003</filletradius>${material}
    <finpoints><point x="0" y="0"/><point x="0.02" y="0.03"/><point x="0.06" y="0"/></finpoints>
    </freeformfinset></subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`);
  const d = doc(designPrintHtml({ ...input, tree, units: { ...INITIAL_UNITS, density: 'g/cm³' } }));
  const materials = d.querySelector('tbody tr:nth-child(2) td:nth-child(2)')!.textContent;
  expect(materials).toContain(`Fillet material: ${name}`);
  expect(materials).toContain(`Fillet material density (g/cm³): ${density}`);
});

it('S13a-2-4 uses the default for a stored finite zero fillet density', () => {
  const { tree } = importOrk(`<openrocket version="1.10"><rocket><subcomponents><stage><subcomponents>
    <bodytube><length>0.3</length><radius>0.02</radius><thickness>0.001</thickness><subcomponents>
    <trapezoidfinset><rootchord>0.06</rootchord><tipchord>0.02</tipchord><height>0.03</height>
    <filletradius>0.003</filletradius></trapezoidfinset>
    </subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`);
  const fin = tree.components[0]!.children![0]!.children![0]!;
  fin.filletMaterialName = 'Epoxy';
  fin.filletDensity = 0;
  const d = doc(designPrintHtml({ ...input, tree, units: { ...INITIAL_UNITS, density: 'g/cm³' } }));
  const materials = d.querySelector('tbody tr:nth-child(2) td:nth-child(2)')!.textContent;
  expect(materials).toContain('Fillet material: Cardboard (default)');
  expect(materials).toContain('Fillet material density (g/cm³): 0.68');
});

it.each(['km', 'yd', 'mi'] as const)('S7d-g1 prints part event altitudes in %s', altitude => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [
    { type: 'bodytube', length: 1, outerRadius: 0.025, children: [
      { type: 'parachute', deployEvent: 'altitude', deployAltitude: 1609.344 },
      { type: 'parallelstage', separationEvent: 'altitude', separationAltitude: 1609.344 },
    ] },
  ] }] };
  const d = doc(designPrintHtml({ ...input, tree, units: { ...INITIAL_UNITS, altitude } }));
  const values = { km: '1.60934', yd: '1760', mi: '1' };
  const dimensions = [...d.querySelectorAll('tbody td:nth-child(3)')].map(cell => cell.textContent).join('\n');
  expect(dimensions).toContain(`Deploy altitude (AGL) (${altitude}): ${values[altitude]}`);
  expect(dimensions).toContain(`Separation altitude (AGL) (${altitude}): ${values[altitude]}`);
});
it.each([
  [INITIAL_UNITS, 'Material density (kg/m³): 680'],
  [{ ...INITIAL_UNITS, density: 'g/cm³' }, 'Material density (g/cm³): 0.68'],
  [IMPERIAL_UNITS, 'Material density (oz/in³): 0.393065'],
])('S7c-2 prints bulk density in the selected units %s', (units, expected) => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', density: 680 }] }] };
  const d = doc(designPrintHtml({ ...input, tree, units }));
  expect(d.querySelector('tbody tr')!.querySelectorAll('td')[1]!.textContent).toContain(expected);
  expect(d.textContent).not.toContain('Bulk density');
});

it.each([undefined, 0.0038])('S7c-2 keeps same-named canopy and shroud materials (line density %s)', lineDensity => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [
    { type: 'parachute', surfaceMaterialName: 'Nylon', lineMaterialName: 'Nylon', lineDensity },
    { type: 'shockcord', lineMaterialName: 'Nylon', lineDensity },
  ] }] };
  const d = doc(designPrintHtml({ ...input, tree }));
  const cells = [...d.querySelectorAll('tbody tr')].map(row => row.querySelectorAll('td')[1]!.textContent);
  expect(cells[0]).toContain('Line material: Nylon');
  expect(cells[1]).not.toContain('Line material: Nylon');
});

it('prints the corrected Paraline width for canopy lines and shock cord', () => {
  const lineMaterialName = 'Paraline Small IIIA (6.4 mm, 1.4 in)';
  const recoveryTree: RocketTree = { components: [{ type: 'stage', children: [
    { type: 'parachute', name: 'Canopy', lineMaterialName },
    { type: 'shockcord', name: 'Harness', lineMaterialName },
  ] }] };
  const body = doc(designPrintHtml({ ...input, tree: recoveryTree }));
  const rows = [...body.querySelectorAll<HTMLTableRowElement>('tbody tr')];
  for (const part of ['Canopy', 'Harness']) {
    const row = rows.find(row => row.cells[0]?.textContent?.startsWith(part));
    expect(row?.textContent).toContain('Paraline small IIIA (6.4 mm, 1/4 in)');
    expect(row?.textContent).not.toContain('1.4 in');
  }
});

it('S7c-2 prints canopy and line materials with their distinct density units', () => {
  const recoveryTree: RocketTree = { components: [{ type: 'stage', children: [
    { type: 'parachute', name: 'Canopy', surfaceMaterialName: 'Ripstop', surfaceDensity: 0.067,
      lineMaterialName: 'Kevlar', lineDensity: 0.0012 },
    { type: 'shockcord', name: 'Cord', lineMaterialName: 'Elastic', lineDensity: 0.0018 },
  ] }] };
  const d = doc(designPrintHtml({ ...input, tree: recoveryTree }));
  for (const text of ['Ripstop', 'Kevlar', 'Elastic', 'kg/m²', 'kg/m']) expect(d.textContent).toContain(text);
});

it.each([
  [INITIAL_UNITS, '15.0 m/s'], [IMPERIAL_UNITS, '49.2 ft/s'],
])('shows imported deployment speed with unknown basis and device in %s', (units, speed) => {
  const [selected] = importedSummaryRuns({ name: 'Dual deployment', storedSimulations: [
    { name: 'Imported flight', configId: null, data: { maxAltitude: 300, deploymentVelocity: 15 } },
  ] });
  const before = JSON.stringify(selected);
  const d = doc(designPrintHtml({ ...input, units, run: selected! }));
  const recovery = [...d.querySelectorAll('h2')].find(h => h.textContent === 'Recovery')!.nextElementSibling!;
  expect(recovery.textContent).toContain(`Stored deployment speed (basis and device unknown): ${speed}`);
  expect(recovery.textContent).not.toMatch(/First recorded deployment|opening speed \d/);
  expect(recovery.textContent).toContain("cannot establish a device's air-relative opening speed");
  expect(JSON.stringify(selected)).toBe(before);
});

it('retains first-deployment evidence for ordinary scalar-only stored runs', () => {
  const d = doc(designPrintHtml({ ...input, units: INITIAL_UNITS,
    run: { ...run, deployments: undefined, altitudeAtDeployment: 100, velocityAtDeployment: 12 } }));
  expect(d.textContent).toContain('First recorded deployment: 100 m; opening speed 12.0 m/s');
});

it.each([
  [INITIAL_UNITS, 'rounded', '50 mm', '100 mm', '75 mm'],
  [IMPERIAL_UNITS, 'rounded', '1.969 in', '3.937 in', '2.953 in'],
  [INITIAL_UNITS, 'airfoil', '50 mm', '100 mm', '75 mm'],
  [IMPERIAL_UNITS, 'airfoil', '1.969 in', '3.937 in', '2.953 in'],
])('prints distinct freeform outline dimensions in %s with %s fins', (units, crossSection, short, tall, extent) => {
  const dimensions = [0.05, 0.1].map(span => {
    const fin: ComponentNode = { type: 'freeformfinset', id: 'fins', name: 'Freeform', finCount: 3, crossSection,
      thickness: 0.003, points: [[0, 0], [0.025, span], [0.075, span], [0.05, 0]] };
    const tree: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', id: 'tube',
      length: 0.3, outerRadius: 0.025, thickness: 0.001, children: [fin] }] }] };
    const before = JSON.stringify(tree);
    const built = buildDesign({ tree, assigned: [], kbf: false, supersonic: false,
      measuredDryMassKg: null, primaryMountId: '', currentSetKey: '' }, KERNEL_HANDLES);
    if ('error' in built) throw new Error(built.error);
    const d = doc(designPrintHtml({ ...input, tree, units, info: built.info,
      infoFor: id => built.rocket.componentInfo(id), run: null }));
    const cell = d.querySelectorAll('tbody tr')[1]!.querySelectorAll('td')[2]!.textContent!;
    expect(cell).toContain(`Root chord: ${short}`);
    expect(cell).toContain(`Axial extent: ${extent}`);
    expect(JSON.stringify(tree)).toBe(before);
    return cell;
  });
  expect(dimensions[0]).toContain(`Span from root: ${short}`);
  expect(dimensions[1]).toContain(`Span from root: ${tall}`);
  expect(dimensions[0]).not.toBe(dimensions[1]);
});

it('reads default and explicitly closed freeform outlines without treating extent as chord', () => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [
    { type: 'freeformfinset', id: 'default', name: 'Default' },
    { type: 'freeformfinset', id: 'closed', name: 'Closed',
      points: [[0.01, 0.02], [0.035, 0.07], [0.085, 0.07], [0.06, 0.02], [0.01, 0.02]] },
  ] }] };
  const before = JSON.stringify(tree);
  const d = doc(designPrintHtml({ ...input, tree, units: INITIAL_UNITS, run: null }));
  const cells = [...d.querySelectorAll('tbody tr')].map(row => row.querySelectorAll('td')[2]!.textContent);
  expect(cells[0]).toContain('Root chord: 50 mm; Span from root: 50 mm; Axial extent: 75 mm');
  expect(cells[1]).toContain('Root chord: 50 mm; Span from root: 50 mm; Axial extent: 75 mm');
  expect(JSON.stringify(tree)).toBe(before);
});

it.each([
  [{}, 'scope unknown'],
  [{ batch: true }, 'candidate group'],
  [{ batch: true, motorConfig: 'mixed 2+2' }, 'all candidate groups'],
  [{ motorConfig: 'single' }, 'candidate group'],
])('scopes multiple-mount recorded motor counts for %s', (provenance, scope) => {
  const selected = { ...run, ...provenance, motor: 'C6-5', motorCount: 1, boosterMotors: ['C6-0'] };
  const before = JSON.stringify(selected);
  const d = doc(designPrintHtml({ ...input, run: selected, currentLoadout: 'Today: 12 motors' }));
  const flight = [...d.querySelectorAll('p')].map(p => p.textContent).filter(t => t?.includes('motor count') || t?.includes('Motor count'));
  expect(flight).toContain(`Motor count (${scope}): 1`);
  expect(flight).toContain('Complete flight motor count: Unknown (not recorded).');
  expect(flight).not.toContain('Motor count: 1');
  expect(d.textContent).toContain('Other motor: C6-0');
  expect(JSON.stringify(selected)).toBe(before);
});

it.each([false, true])('W1B r3 prints the same-motor pass label for Batch provenance %s', batch => {
  const d = doc(designPrintHtml({ ...input, run: { ...run, batch, motorConfig: 'single' } }));
  expect(d.textContent).toContain('(Same motor in every target)');
  expect(d.textContent).not.toContain('(single)');
});

it.each([false, true])('does not invent a missing motor count (imported=%s)', importedSummary => {
  const d = doc(designPrintHtml({ ...input, run: { ...run, importedSummary, motorCount: undefined } }));
  expect(d.textContent).toContain(`Motor count (${importedSummary ? 'scope not recorded' : 'scope unknown'}): Unknown`);
  expect(d.textContent).toContain('Complete flight motor count: Unknown (not recorded).');
});

it.each(['curve', 'ignition', 'partial'] as const)('withholds current launch figures for a %s motor refusal from a real build', refusal => {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!;
  mount.name = 'Refused <mount>';
  const motor: MountMotor = { label: 'C6-5', meta: { label: 'C6-5', manufacturer: 'Estes' },
    ignition: { event: 'automatic', delay: 0 }, spec: { designation: 'C6', diameter: 0.018,
      length: 0.07, cgX: 0.035, ejectionDelay: 5, times: [0, 0.2, 1.8],
      thrusts: [0, 14, 0], masses: [0.024, 0.02, 0.0122] } };
  const rejected = refusal === 'ignition'
    ? { ...motor, ignition: { event: 'bogus' as MountMotor['ignition']['event'], delay: 0 } }
    : { ...motor, spec: { ...motor.spec, thrusts: [0, 14] } };
  const assigned: [string, MountMotor][] = [[mount.id!, rejected]];
  if (refusal === 'partial') {
    const accepted = { ...mount, id: 'accepted-print-mount', name: 'Accepted mount' };
    const parent = tree.components[0]!.children!.find(n => n.children?.includes(mount))!;
    parent.children!.push(accepted);
    assigned.push([accepted.id, motor]);
  }
  const built = buildDesign({ tree, assigned, kbf: false, supersonic: false,
    measuredDryMassKg: null, primaryMountId: mount.id!, currentSetKey: '' }, KERNEL_HANDLES);
  if ('error' in built) throw new Error(built.error);
  expect(built.motorFailures).toHaveLength(1);
  expect(built.motorFailures[0]!.mountId).toBe(mount.id);
  // A 0.05 g tolerance allows last-bit differences while detecting the missing 24 g motor.
  expect(built.info.mass - built.info.massEmpty).toBeCloseTo(refusal === 'partial' ? 0.024 : 0, 4);
  const d = doc(designPrintHtml({ ...input, tree, info: built.info, units: INITIAL_UNITS,
    withMotors: refusal === 'partial', motorFailures: built.motorFailures,
    currentLoadout: `Refused <mount>: C6-5${refusal === 'partial' ? '; Accepted mount: C6-5' : ''}`, run: null }));
  expect(d.textContent).toContain('Length');
  expect(d.textContent).toContain('Dry mass');
  expect(d.textContent).not.toContain('Launch mass');
  expect(d.textContent).not.toMatch(/CG \d|margin \d/);
  expect(d.querySelector('.caution')?.textContent).toContain('Refused <mount>');
  expect(d.querySelector('.caution')?.textContent).toContain(mount.id!);
  expect(d.textContent).toContain(built.motorFailures[0]!.text);
  expect(d.textContent).toContain('do not describe the complete assigned loadout');
  const loadout = [...d.querySelectorAll('p')].find(p => p.textContent!.startsWith('Current configuration'))!;
  expect(loadout.nextElementSibling?.textContent).toContain('Refused <mount>');
  expect(d.querySelector('script')).toBeNull();
  const selected = doc(designPrintHtml({ ...input, tree, info: built.info, motorFailures: built.motorFailures,
    run: { ...run, launchMass: 0.0566990462, launchCG: 0.1, launchCP: 0.2 } }));
  expect(selected.querySelector('.summary')!.textContent).toContain('Launch mass: 2.00 oz');
  expect(selected.querySelector('.summary')!.textContent).toContain('Launch CG:');
});

it('C-A6 composes current dimensions and parts separately from the SELECTED flight, in preferences', () => {
  const d = doc(designPrintHtml(input));
  expect(d.querySelector('script')).toBeNull();
  expect(d.textContent).toContain('Current <script>rocket</script>');
  expect(d.textContent).toContain('Length 10 in');
  expect(d.textContent).toContain('Launch mass 1.00 oz');
  expect(d.textContent).toContain('Earlier design');
  expect(d.textContent).toContain('Config B');
  expect(d.textContent).toContain('1000 ft');
  expect(d.textContent).toContain('40.0 ft/s');
  expect(d.textContent).toContain('10.0 ft/s');
  expect(d.textContent).toContain('Paper');
  expect(d.textContent).toMatch(/Caution:.*the design changed/s);
  expect(d.textContent).toContain('Danger: Hard opening');
  expect(d.querySelector('svg[aria-label="Current design schematic"]')).not.toBeNull();
  const noFlight = doc(designPrintHtml({ ...input, run: null, currentLoadout: 'Working settings: F40 in Mount A' }));
  expect(noFlight.textContent).toContain('Current configuration and motor assignments: Working settings: F40 in Mount A');
});
it('C-A6 marks absent, unknown, stale and imported evidence honestly, and uses the roll-swept CP', () => {
  expect(doc(designPrintHtml({ ...input, run: null, info: null })).textContent).toContain('No flight selected');
  expect(doc(designPrintHtml({ ...input, changedSince: null })).textContent).toContain('Design match unknown');
  const imported = doc(designPrintHtml({ ...input, run: { ...run, importedSummary: true }, changedSince: [] }));
  expect(imported.textContent).toContain('Imported summary');
  expect(imported.textContent).not.toContain('matches the current design');
  const d = doc(designPrintHtml({ ...input, units: INITIAL_UNITS, changedSince: [] }));
  expect(d.textContent).toContain('CP 170 mm');
  expect(d.textContent).not.toContain('CP 180 mm');
  expect(d.textContent).toContain('matches the current design');
  const html = designPrintHtml(input);
  expect(html).toContain('thead { display: table-header-group; }');
  expect(html).toContain('break-inside: avoid');
  expect(doc(designPrintHtml({ ...input, run: { ...run, when: NaN } })).textContent).toContain('an unknown time');
  const unverified = doc(designPrintHtml({ ...input, run: { ...run, importedSummary: true,
    flightConfig: 'Old unverified simulation title', flightConfigId: 'c' } }));
  expect(unverified.textContent).not.toContain('Old unverified simulation title');
  expect(unverified.textContent).toContain('Configuration not recorded');
});
it('C-A6 keeps long part names and available dimensions without a wide union table', () => {
  const name = 'A very long part '.repeat(20);
  const d = doc(designPrintHtml({ ...input, tree: { ...tree, components: [{ type: 'stage', children: [
    { type: 'bodytube', name, length: 0.254, outerRadius: 0.0254, materialName: 'Paper' },
  ] }] } }));
  expect(d.textContent).toContain(name);
  expect(d.querySelectorAll('thead th')).toHaveLength(5);
  expect(d.textContent).toContain('Outer diameter');
  expect(d.textContent).toContain('Outer diameter (in): 2');
});
it('C-A6 includes resolved ring sizes and the stored kernel warning tier, without assuming unknown masses', () => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', id: 'b', outerRadius: 0.05,
    thickness: 0.002, length: 0.3, children: [
      { type: 'centeringring', id: 'r', name: 'Ring', innerRadius: 0.02, length: 0.003 },
      { type: 'bulkhead', id: 'h', name: 'Bulkhead', length: 0.003 },
    ] }] }] };
  const d = doc(designPrintHtml({ ...input, tree, units: INITIAL_UNITS, run: { ...run,
    simWarnings: [{ key: 'NO_RECOVERY_DEVICE', message: '[Warning.NO_RECOVERY_DEVICE]' }] } }));
  expect(d.textContent).toContain('Outside diameter: 96 mm');
  expect(d.textContent).toContain('Opening diameter: 40 mm');
  expect(d.textContent).toContain('NO_RECOVERY_DEVICE');
  expect(d.querySelector('tr:nth-child(2) td:last-child')!.textContent).toBe('Unknown');
});
it('prints stated solid discs and marks invalid ring dimensions without substituting context', () => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', id: 'b',
    outerRadius: 0.032, thickness: 0.002, length: 0.3, children: [
      { type: 'innertube', id: 'mount', outerRadius: 0.01, length: 0.3 },
      { type: 'centeringring', id: 'solid', outerRadius: 0.04, innerRadius: 0, length: 0.003 },
      { type: 'centeringring', id: 'invalid', outerRadius: 0.04, innerRadius: 0.05, length: 0.003 },
      { type: 'bulkhead', id: 'zero', outerRadius: 0, length: 0.003 },
      { type: 'bulkhead', id: 'negative', outerRadius: -0.02, length: 0.003 },
      { type: 'bulkhead', id: 'nonfinite', outerRadius: NaN, length: 0.003 },
    ] }] }] };
  const before = JSON.stringify(tree);
  const d = doc(designPrintHtml({ ...input, tree, units: INITIAL_UNITS, run: null }));
  const rows = [...d.querySelectorAll('tbody tr')];
  expect(rows[2]!.textContent).toContain('Outside diameter: 80 mm; Opening diameter: 0 mm');
  expect(rows[3]!.textContent).toContain('Opening diameter: Unknown');
  expect(rows[3]!.textContent).not.toContain('Opening diameter: 20 mm');
  for (const row of rows.slice(3)) expect(row.textContent).toContain('Caution:');
  for (const row of rows.slice(4)) {
    expect(row.textContent).toContain('Outside diameter: Unknown');
    expect(row.textContent).not.toContain('Outside diameter: 60 mm');
  }
  expect(JSON.stringify(tree)).toBe(before);
});
it.each([0, 0.04])('Dec21:S4b-b2 refuses the stated opening of radius %s m around a four-tube cluster', innerRadius => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', id: 'body',
    outerRadius: 0.1016, thickness: 0.003, length: 1, children: [
      { type: 'innertube', id: 'mount', outerRadius: 0.0375, length: 1, motorMount: true, cluster: '4-ring' },
      { type: 'centeringring', id: 'ring', outerRadius: 0.0986, innerRadius, length: 0.003 },
    ] }] }] };
  const d = doc(designPrintHtml({ ...input, tree, units: INITIAL_UNITS, run: null }));
  const row = [...d.querySelectorAll('tbody tr')].find(r => r.textContent?.includes('Opening diameter:'))!;
  expect(row.textContent).toContain('Outside diameter: 197.2 mm');
  expect(row.textContent).not.toContain('Outside diameter: Unknown');
  expect(row.textContent).toContain('Opening diameter: Unknown');
  expect(row.textContent).toContain('Caution:');
  expect(row.textContent).toContain('Lay the holes out by hand.');
});
it('prints the recorded delays for each mount and branch rather than one cluster recommendation', () => {
  const resolution = testResolution([['primary', testMotor()], ['secondary', testMotor()]], [7, 3]);
  resolution.mounts.forEach((m, i) => {
    m.mountName = i ? 'Secondary <mount>' : 'Primary mount';
    m.branchId = i ? 'detached' : 'core';
    m.branchName = i ? 'Separated <branch>' : 'Core branch';
    m.motorIdentity = i ? 'Recorded motor B' : 'Recorded motor A';
  });
  expect(validDelayResolution(resolution)).toBe(true);
  const selected = { ...run, motorCount: 4, delayS: 7, optimumDelayS: 99, recommendedDelayS: 99,
    delayResolution: resolution };
  const before = JSON.stringify(selected);
  const d = doc(designPrintHtml({ ...input, run: selected, currentLoadout: 'Today: 12 s in another mount' }));
  const delayTable = d.querySelector('table[aria-label="Per-mount ejection delays"]');
  expect(delayTable).not.toBeNull();
  const rows = [...delayTable!.querySelectorAll('tbody tr')];
  expect(rows).toHaveLength(2);
  const values = rows.map(row => [...row.querySelectorAll('th, td')].map(cell => cell.textContent));
  expect([...delayTable!.querySelectorAll('thead th')].map(th => th.textContent)).toEqual([
    'Mount', 'Motor', 'Recorded motor identity', 'Branch', 'Mode', 'Ballistic optimum', 'Recommended', 'Flown delay']);
  expect(values[0]).toEqual(['Primary mount (primary)', 'unknown motor (1)', 'Recorded motor A', 'Core branch (core)', 'auto', '7 s', '7 s', '7 s']);
  expect(values[1]).toEqual(['Secondary <mount> (secondary)', 'unknown motor (2)', 'Recorded motor B', 'Separated <branch> (detached)', 'auto', '3 s', '3 s', '3 s']);
  expect(d.textContent).toContain('Motor count (scope unknown): 4');
  expect(d.textContent).not.toContain('99 s');
  expect(delayTable!.textContent).not.toContain('Today');
  expect(JSON.stringify(selected)).toBe(before);
});
it('prints a resolved Motor designation alongside the unchanged recorded identity', () => {
  const resolution = testResolution([['a', testMotor(false, 5)]], [5]);
  resolution.mounts[0]!.motorIdentity = 'AeroTech/K1499N';
  const d = doc(designPrintHtml({ ...input, run: { ...run, delayResolution: resolution } }));
  const cells = d.querySelector('table[aria-label="Per-mount ejection delays"] tbody tr')!.querySelectorAll('td');
  expect(cells[0]?.textContent).toBe('K1499N');
  expect(cells[1]?.textContent).toBe('AeroTech/K1499N');
});
it('Round 7 preserves typographic quotes in printed motor names and loadout headings', () => {
  const resolution = testResolution([['a', testMotor(false, 5)], ['b', testMotor(false, 5)]], [5, 5]);
  resolution.mounts.forEach((m, i) => { m.motorIdentity = i ? 'Home/“Kept”' : 'Home/“Candidate”'; });
  const batchMounts = resolution.mounts.map((m, i) => ({
    mountId: m.mountId, mountName: i ? '54mm “main” tube' : '3” MMT',
    role: i ? 'kept' as const : 'candidate' as const, motor: i ? '“Kept”' : '“Candidate”', count: 1,
  }));
  const d = doc(designPrintHtml({ ...input, run: { ...run, batch: true, batchMounts, delayResolution: resolution } }));
  expect([...d.querySelectorAll('table[aria-label="Per-mount ejection delays"] tbody tr')]
    .map(row => row.querySelector('td')?.textContent)).toEqual(['“Candidate”', '“Kept”']);
  expect(d.textContent).toContain('Flew: “Candidate” in 3” MMT; “Kept” in 54mm “main” tube');
  expect(d.textContent).not.toContain('[U+201');
});

it('neutralises control characters in the current loadout report line', () => {
  const d = doc(designPrintHtml({ ...input, run: null, currentLoadout: 'Field\n\u202eName' }));
  expect(d.textContent).toContain('Current configuration and motor assignments: Field[U+202E]Name');
  expect(d.textContent).not.toContain('\u202e');
});

it('neutralises controls in the printed recorded configuration while preserving its quotes', () => {
  const d = doc(designPrintHtml({ ...input, run: { ...run, flightConfig: 'Field\n\u202e“North”' } }));
  expect(d.textContent).toContain('Configuration: Field[U+202E]“North”');
});

it('Round 5 print Motor cells distinguish the whole resolution while retaining raw evidence', () => {
  const ex = exMotors.parseEng('K500 54 300 P 0.1 0.2 Home\n0 0\n0.5 500\n1 0')[0]!;
  const spy = vi.spyOn(exMotors, 'getExMotor').mockReturnValue(ex);
  try {
    const ids = ['Estes/C6', 'Klima/C6', 'ex:alpha', 'ex:beta'];
    const resolution = testResolution(ids.map((_, i) => [`m${i}`, testMotor(false, 5)]), ids.map(() => 5));
    resolution.mounts.forEach((m, i) => { m.motorIdentity = ids[i]!; });
    const d = doc(designPrintHtml({ ...input, run: { ...run, delayResolution: resolution } }));
    const cells = [...d.querySelectorAll('table[aria-label="Per-mount ejection delays"] tbody tr')]
      .map(row => [...row.querySelectorAll('td')].slice(0, 2).map(cell => cell.textContent));
    expect(cells).toEqual([['Estes C6', ids[0]], ['Klima C6', ids[1]], ['EX K500 (1)', ids[2]], ['EX K500 (2)', ids[3]]]);
    spy.mockReturnValue({ ...ex, designation: 'K'.repeat(1_000_000) });
    const oversized = doc(designPrintHtml({ ...input, run: { ...run, delayResolution: resolution } }));
    expect([...oversized.querySelectorAll('table[aria-label="Per-mount ejection delays"] tbody tr')]
      .map(row => row.querySelector('td')?.textContent)).toEqual(['—', '—', '—', '—']);
  } finally { spy.mockRestore(); }
});

it('keeps recorded manual and plugged delays distinct from missing recommendations', () => {
  const resolution = testResolution([['plugged', testMotor(false, Infinity)], ['manual', testMotor(false, 3)]], [Infinity, 3]);
  expect(validDelayResolution(resolution)).toBe(true);
  const d = doc(designPrintHtml({ ...input, run: { ...run, delayS: Infinity, delayResolution: resolution } }));
  const rows = [...d.querySelectorAll('table[aria-label="Per-mount ejection delays"] tbody tr')];
  expect(rows).toHaveLength(2);
  expect(rows[0]!.textContent).toContain('plugged — no ejection charge');
  expect(rows[0]!.querySelectorAll('td')[4]!.textContent).toBe('Unavailable');
  expect(rows[1]!.textContent).toContain('manual');
  expect(rows[1]!.querySelector('td:last-child')!.textContent).toBe('3 s');
});
it('keeps hypothetical-charge and burnout cautions beside the mount delay they qualify', () => {
  const resolution = testResolution([['exception', testMotor()]], [0]);
  Object.assign(resolution.mounts[0]!, { rawOptimum: -1, burnoutTime: 3, apogeeTime: 2,
    exception: 'plugged-on-charge', caution: LATE_BURNOUT_CAUTION });
  expect(validDelayResolution(resolution)).toBe(true);
  const d = doc(designPrintHtml({ ...input, run: { ...run, delayResolution: resolution } }));
  const row = d.querySelector('table[aria-label="Per-mount ejection delays"] tbody tr');
  expect(row?.textContent).toContain('Auto (hypothetical charge)');
  expect(row?.textContent).not.toContain('charge recovery');
  expect(row?.textContent).toContain('hypothetical charge (motor sold plugged)');
  expect(row?.textContent).toContain('limited by burnout');
  expect(row?.querySelector('.caution')?.textContent).toContain(LATE_BURNOUT_CAUTION);
});
it('scopes scalar-only legacy delay evidence and distinguishes plugged from missing', () => {
  const d = doc(designPrintHtml({ ...input, run: { ...run, motorCount: 4, delayS: 7,
    optimumDelayS: 6.8, recommendedDelayS: 7 } }));
  expect(d.textContent).toContain('Legacy scalar delay evidence');
  expect(d.textContent).toContain('Other mounts’ delays are not recorded');
  expect(d.textContent).toContain('Primary motor ejection delay flown: 7 s');
  expect(d.textContent).toContain('Legacy summary optimum: 6.8 s; recommended drill-to-fit delay: 7 s');
  expect(d.textContent).not.toContain('Primary motor optimal delay:');
  expect(d.textContent).toContain('The summary optimum is not established as a primary-mount charge delay.');
  const plugged = doc(designPrintHtml({ ...input, run: { ...run, delayS: Infinity } }));
  expect(plugged.textContent).toContain('Primary motor ejection delay flown: plugged — no ejection charge');
  expect(plugged.textContent).toContain('Hypothetical motor-eject recommendation');
  const missing = doc(designPrintHtml({ ...input, run: { ...run, delayS: NaN } }));
  expect(missing.textContent).toContain('Primary motor ejection delay flown: Unknown');
});
it('refuses an invalid stored delay vector without borrowing today’s assignments', () => {
  const resolution = testResolution([['a', testMotor()]], [7]);
  resolution.mounts[0]!.recommendedDelay = 3;
  expect(validDelayResolution(resolution)).toBe(false);
  const d = doc(designPrintHtml({ ...input, run: { ...run, delayResolution: resolution },
    currentLoadout: 'Today: manual 12 s' }));
  expect(d.querySelector('table[aria-label="Per-mount ejection delays"]')).toBeNull();
  expect(d.textContent).toContain('Per-mount delay evidence is invalid or incomplete');
  expect(d.textContent).toContain('Primary motor ejection delay flown: 5 s');
});

it('Dec21:S3c-b12 prints no apogee for a flight that stopped while climbing', () => {
  const text = (flown: SimRun) => doc(designPrintHtml({ ...input, run: flown })).textContent!;
  const climbing = text({ ...run, mainFlightEvents: { apogee: false, landing: false } });
  expect(climbing).toContain('Highest recorded altitude:');
  expect(climbing).toContain('the flight stopped before apogee');
  expect(climbing).not.toContain('time to apogee');
  expect(text(run)).toContain('time to apogee: 7 s');
});

it('prints a flight whose stored weather has a damaged source inside it', () => {
  const weather = {
    v: 1, provider: 'open-meteo', model: 'best_match', endpoint: 'forecast',
    place: { label: 'Gerlach', latitudeDeg: 40.65, longitudeDeg: -119.35, method: 'search' },
    grid: { latitudeDeg: null, longitudeDeg: null }, demElevationM: null, forAltitudeM: 1190, timezone: 'UTC',
    validUnix: Date.UTC(2026, 8, 26, 21) / 1000, retrievedAt: '2026-09-22T18:00:00.000Z',
    fetched: { temperatureC: 20, pressureHPa: null, windSpeedMs: null, windGustMs: null, windFromDeg: null },
    applied: { temperatureC: 20 }, before: { temperatureC: null },
    retainedAir: { pressureHPa: { value: 880, forAltitudeM: 1190, endpoint: 'forecast', source: {} } },
    sigmaEstimate: { applied: 1, before: 0, source: {} },
  };
  const exportContext = { ...runExportContext({ ...DEFAULT_CONDITIONS, temperatureC: 20, pressureHPa: 880 }), weather };
  const text = doc(designPrintHtml({ ...input, run: { ...run, exportContext } as unknown as SimRun })).textContent;
  expect(text).toContain('Recovery');
  expect(text).toContain('Open-Meteo');
});

it('N032: prints heights in the Altitude unit and ground distance in Horizontal distance', () => {
  const units = { ...INITIAL_UNITS, altitude: 'ft', distance: 'km' };
  const flown = { ...run, landingDistanceM: 1500, densityAltitudeM: 152.4,
    branches: [{ name: 'Booster', motorLabel: 'F40', apogee: 304.8, recoveryMass: 0.02, deployments: [] }] } as unknown as SimRun;
  const text = doc(designPrintHtml({ ...input, units, run: flown })).textContent!.replace(/\s+/g, ' ');
  expect(text).toMatch(/Apogee: 1,?000 ft/);
  expect(text).toMatch(/density altitude: 500 ft/);
  expect(text).toMatch(/Main: opens at 7 s, 1,?000 ft/);
  expect(text).toMatch(/Booster: F40; apogee 1,?000 ft/);
  expect(text).toMatch(/landing distance: 1\.50? km/);
  expect(text).not.toMatch(/0\.3048? km|0\.15 km/);
});

it('Dec21:S7a-2 and Dec21:S7a-b9 print exceptional booster endings', () => {
  const branch = { name: 'Booster', motorLabel: 'F40', apogee: null, tumbles: false,
    deployments: [], landingRate: null, safeLandingRate: null, recoveryFitted: true };
  const text = doc(designPrintHtml({ ...input, run: { ...run, branches: [
    { ...branch, flightEnd: 'airborne' }, { ...branch, flightEnd: 'ground-separation' },
  ] } })).textContent;
  expect.soft(text).toContain('deployment and landing unconfirmed');
  expect(text).toContain('separated on the ground');
});

// Closure audit of v0.194, row E: a stored run can lack these (loadRuns blanks
// them only when present), and the card printed "undefined — undefined undefined".
it('prints the flight card header with a complete run as before', () => {
  const header = [...doc(designPrintHtml(input)).querySelectorAll('p')].find(p => p.textContent!.includes(' — flown '))!;
  expect(header.textContent!.startsWith('Earlier design — Maker F40 — flown ')).toBe(true);
});

it('S7d-g5 prints mixed-cluster makers once in the flight card heading', () => {
  const run = { ...input.run!, manufacturer: 'AeroTech+Cesaroni', motor: '2× AeroTech H128W + 2× Cesaroni H255', motorConfig: 'mixed' };
  const header = [...doc(designPrintHtml({ ...input, run })).querySelectorAll('p')].find(p => p.textContent!.includes(' — flown '))!;
  expect(header.textContent).toContain(' — 2× AeroTech H128W + 2× Cesaroni H255 — flown ');
});

it.each([
  [['rocket'], 'Maker F40 — flown '],
  [['manufacturer'], 'Earlier design — F40 — flown '],
  [['motor'], 'Earlier design — Maker — flown '],
  [['manufacturer', 'motor'], 'Earlier design — Unknown motor — flown '],
  [['rocket', 'manufacturer', 'motor'], 'Unknown motor — flown '],
] as const)('prints the flight card header of a stored run without %j', (missing, start) => {
  const partial: Record<string, unknown> = { ...run };
  for (const key of missing) delete partial[key];
  const html = designPrintHtml({ ...input, run: partial as unknown as SimRun });
  const header = [...doc(html).querySelectorAll('p')].find(p => p.textContent!.includes('flown '))!;
  expect(header.textContent!.startsWith(start)).toBe(true);
  expect(header.textContent).not.toMatch(/undefined|\s{2}|^ — | — —/);
  expect(html).not.toContain('undefined');
});

it('prints the selected flight’s recorded personal safety limits', () => {
  const report = doc(designPrintHtml({ ...input, run: { ...run, safetyLimits: { maxLandingRate: 7.62 } } }));
  expect(report.textContent).toContain('Judged against your safety limits: landing 25 ft/s');
  expect(report.textContent).toContain('default 20 ft/s');
  expect(doc(designPrintHtml(input)).textContent).not.toContain('Judged against your safety limits');
});
