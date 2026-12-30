// @vitest-environment happy-dom
import { act } from 'react';
import type { StaticInfo } from '@online-openrocket/engine';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DesignStats, FlightStats, RESULT_TILE_METRICS } from './StatTiles.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import type { DeploymentReport, SimRun } from '../services/simReport.js';
import { loadRuns } from '../services/simStore.js';
import { testMotor, testResolution } from '../services/autoDelay.testSupport.js';

it('r3 shows both mixed optimum delays in the optional optimal-delay tile', () => {
  const metric = RESULT_TILE_METRICS.find(m => m.id === 'optimalDelay')!;
  const run = { motorConfig: 'mixed 2+2', optimumDelayS: 4, batchMounts: [
    { mountId: 'a', mountName: 'Pair A', motor: 'A', role: 'candidate', count: 2 },
    { mountId: 'b', mountName: 'Pair B', motor: 'B', role: 'candidate', count: 2 },
  ], delayResolution: testResolution([['a', testMotor()], ['b', testMotor()]], [4, 7]) } as SimRun;
  expect(metric.render(run, U).value).toBe('Pair A: 4.0 s; Pair B: 7.0 s');
  expect(metric.render(run, U).unit).toBeUndefined();
});

it('calls the height of a flight that stopped on its way up the highest recorded one', () => {
  const metric = RESULT_TILE_METRICS.find(m => m.id === 'apogee')!;
  expect(metric.render({ ...GOOD, mainFlightEvents: { apogee: false, landing: false } }, U).qualification).toBe('highest recorded');
  expect(metric.render({ ...GOOD, mainFlightEvents: { apogee: true, landing: false } }, U).qualification).toBeUndefined();
});

it('S3c-6 names archived mount optima in the optional optimal-delay tile', () => {
  const metric = RESULT_TILE_METRICS.find(m => m.id === 'optimalDelay')!;
  const run = { ...GOOD, delayResolution: testResolution([['Core', testMotor()], ['Outboard', testMotor()]], [4, 7]) };
  expect(metric.render(run, U).value).toBe('Core: 4.0 s; Outboard: 7.0 s');
  expect(metric.render(run, U).unit).toBeUndefined();
});

/**
 * The results tiles against a flight the kernel could not compute.
 *
 * Every "Results (SI)" field on SimRun is typed `number`, but the Java→JS
 * bridge writes `null` for any NaN or Infinity, and FlightData initialises
 * maxAcceleration, maxMachNumber and groundHitVelocity to NaN. A mount with no
 * motor aborts exactly that way, and 17 of the 72 flyable beta .ork imports
 * abort — so the null path is a routine flight here, not a corner.
 *
 * Two failures this file exists to stop coming back:
 *  - `r.maxMach.toFixed(2)` threw during FlightStats's render. Nothing above it
 *    is an error boundary, so React unmounted the whole app and the user lost
 *    the unsaved design; re-selecting the same run re-triggered it.
 *  - fmtSi divides by the unit factor and JS coerces null to 0, so the Landing
 *    rate tile — the most safety-relevant number on the page — read
 *    "0.000 ft/s" for a rocket that never left the pad.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const U = { alt: 'ft', dist: 'km', vel: 'ft/s', acc: 'G', mass: 'oz', stability: 'cal' as const };

const deployment = (over: Partial<DeploymentReport>): DeploymentReport => ({
  device: 'Drogue', time: 6.8, altitude: 331, velocityAtDeployment: 4.2,
  descentRate: 21.3, groundSpeed: 24.0, isLanding: false,
  openingOk: true, descentOk: true,
  cd: 0.8, cdNominal: 0.8, diameter: 0.6, spillHoleDiameter: null,
  ...over,
});

/** A complete, self-consistent flight — every tile has a real number. */
const GOOD = {
  id: 'r1', when: 1_756_000_000_000, rocket: 'Big Dog 4in', motor: 'C6',
  manufacturer: 'Estes', motorDiameterMm: 18, delayS: 5,
  maxAltitude: 331.7, maxVelocity: 116.2, maxMach: 0.35, maxAcceleration: 227.5,
  timeToApogee: 6.8, timeToBurnout: 2, timeToRodDeparture: 0.15,
  rodExitVelocity: 18.4, thrustToWeightAtRod: 12.3,
  launchMass: 0.051, burnoutMass: 0.04,
  rodExitAoa: 0, launchCG: 0.26, launchCP: 0.29,
  launchStaticMarginCal: 1.3, launchStaticMarginPct: 3.5,
  altitudeAtDeployment: 331, velocityAtDeployment: 4.2,
  deployments: [
    deployment({ device: 'Streamer', time: 6.8, descentRate: 30 }),
    deployment({ time: 20 }),
    deployment({ device: 'Main', time: 90, isLanding: true, descentRate: 3.4, groundSpeed: 5.1 }),
  ],
  landingRate: 3.4, safeLandingRate: true,
  groundHitVelocity: 5.1, totalFlightTime: 104,
  optimumDelayS: 4.9, recommendedDelayS: 5,
  safeLiftoffSpeed: true, safeThrustToWeight: true, safeDeployment: true,
  staticMarginOk: true, weathercockRisk: 'low',
} as unknown as SimRun;

it.each([
  [0.45, false, '⚠ 0.45', 'stability-bad', 'under-stable'],
  [0.85, false, '△ 0.85', 'stability-warn', 'short-rocket caution'],
  [3.10, false, '△ 3.10', 'stability-warn', 'over-stable'],
  [1.30, false, '✓ 1.30', 'stability-good', 'ok'],
  [0.85, true, '—', undefined, undefined],
] as const)('shows the run verdict in the optional margin tile at %s cal (imported %s)',
  (launchStaticMarginCal, importedSummary, value, className, qualification) => {
    const metric = RESULT_TILE_METRICS.find(m => m.id === 'staticMargin')!;
    const tile = metric.render({ ...GOOD, launchStaticMarginCal, importedSummary, stabilityFloorCal: 0.67,
      launchGuideDesignValues: [] }, U);
    expect(tile.value).toBe(value);
    expect(tile.className).toBe(className);
    expect(tile.qualification).toBe(qualification);
  });

/**
 * The result fields the bridge can null out. Listed by name rather than
 * "every numeric key" so that a new SimRun field has to be considered here —
 * that is the whole point of the sweep below.
 */
const RESULT_FIELDS = [
  'maxAltitude', 'maxVelocity', 'maxMach', 'maxAcceleration', 'timeToApogee',
  'rodExitVelocity', 'thrustToWeightAtRod', 'launchMass', 'burnoutMass',
  'landingRate', 'groundHitVelocity', 'totalFlightTime', 'optimumDelayS',
  'launchStaticMarginCal', 'launchStaticMarginPct',
] as const;

/** GOOD with every computable result replaced by `fill` (null, or NaN). */
function absent(fill: null | number): SimRun {
  const r = { ...(GOOD as unknown as Record<string, unknown>) };
  for (const k of RESULT_FIELDS) r[k] = fill;
  r.deployments = (GOOD.deployments ?? []).map((d) => ({
    ...d, altitude: fill, velocityAtDeployment: fill, descentRate: fill, groundSpeed: fill,
  }));
  return r as unknown as SimRun;
}

describe('RESULT_TILE_METRICS — a flight the kernel could not compute', () => {
  // The kernel's two shapes of "no number": the bridge's null, and the raw NaN
  // that older stored runs carry. `=== null` catches only the first, which is
  // why every tile tests Number.isFinite instead.
  for (const [name, fill] of [['null', null], ['NaN', NaN]] as const) {
    for (const m of RESULT_TILE_METRICS) {
      it(`${m.id} renders an em-dash, not a number, when every field is ${name}`, () => {
        const v = m.render(absent(fill), U);
        expect(v.value).toBe('—');
      });
    }
  }

  it('never throws — the crash unmounted the whole app', () => {
    for (const fill of [null, NaN] as const) {
      for (const m of RESULT_TILE_METRICS) {
        expect(() => m.render(absent(fill), U)).not.toThrow();
      }
    }
  });

  it('Landing rate says nothing rather than 0 — a zero-rate landing is the safest possible reading', () => {
    const tile = RESULT_TILE_METRICS.find((m) => m.id === 'landingRate')!;
    // The exact SIM_ABORT summary from a mount with no motor: maxAltitude 0,
    // every rate null. fmtSi used to coerce that null to 0 and print
    // "0.000 ft/s" for a rocket still standing on the pad.
    const aborted = { ...GOOD, landingRate: null, groundHitVelocity: null } as unknown as SimRun;
    expect(tile.render(aborted, U).value).toBe('—');
  });

  it('Landing rate falls back to the ground-hit velocity when only the descent rate is missing', () => {
    const tile = RESULT_TILE_METRICS.find((m) => m.id === 'landingRate')!;
    // 5.1 m/s = 16.7 ft/s. A pre-v0.100 stored run has no landingRate at all.
    const old = { ...GOOD, landingRate: null } as unknown as SimRun;
    expect(tile.render(old, U).value).toBe('16.7');
    // ... and a NaN there must fall through too. `??` falls through only on
    // null/undefined, so it would have kept the NaN and printed "NaN ft/s";
    // the tile tests finiteness instead.
    const nan = { ...GOOD, landingRate: NaN } as unknown as SimRun;
    expect(nan.landingRate ?? nan.groundHitVelocity).toBeNaN();
    expect(tile.render(nan, U).value).toBe('16.7');
  });

  it('imported ground-hit speed never supplies the landing descent tile', () => {
    const imported = { ...GOOD, importedSummary: true, deployments: [], landingRate: null, groundHitVelocity: 13 };
    const landing = RESULT_TILE_METRICS.find((m) => m.id === 'landingRate')!;
    const ground = RESULT_TILE_METRICS.find((m) => m.id === 'groundSpeed')!;
    expect(landing.render(imported, U).value).toBe('—');
    expect(ground.label).toBe('Ground speed at landing');
    expect(ground.render(imported, U).value).toBe('42.7');
  });

  it('Max Mach reads the number when there is one', () => {
    const tile = RESULT_TILE_METRICS.find((m) => m.id === 'maxMach')!;
    expect(tile.render(GOOD, U).value).toBe('0.35');
  });

  it('a good flight still prints every tile — the guard must not blank real numbers', () => {
    for (const m of RESULT_TILE_METRICS) {
      expect(m.render(GOOD, U).value, m.id).not.toBe('—');
    }
    const byId = (id: string) => RESULT_TILE_METRICS.find((m) => m.id === id)!.render(GOOD, U).value;
    expect(byId('apogee')).toBe('1088');            // 331.7 m in ft
    expect(byId('flightTime')).toBe('104');
    expect(byId('thrustToWeight')).toBe('12.3 : 1');
    expect(byId('drogueRate')).toBe('69.9');        // 21.3 m/s in ft/s
    expect(byId('groundSpeed')).toBe('16.7');       // the landing device's 5.1 m/s
  });
});

describe('FlightStats — the aborted flight must not unmount the app', () => {
  let host: HTMLDivElement;
  let root: Root;

  const render = (node: React.ReactNode) => act(() => root.render(
    <PrefsProvider>{node}</PrefsProvider>,
  ));

  beforeEach(() => {
    localStorage.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
  });

  it('S7b-10 qualifies the Static margin tile of a stored run with unknown provenance', () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ resultTiles: ['staticMargin'] }));
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([GOOD]));
    const [run] = loadRuns();
    render(<FlightStats run={run!} />);
    expect(host.querySelector('.stat-label')?.textContent).toBe('Static margin (ok; source not recorded)');
    expect(host.querySelector('.stat-value')?.textContent).toMatch(/1\.30\s*cal/);
  });

  it('renders every tile in the catalog against a null-valued run', () => {
    // Every metric ticked in the ⚙ Choose metrics panel — the persisted state
    // that turned a bad flight into a lost design, since the choice survives
    // the reload the crash forces.
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({
      resultTiles: RESULT_TILE_METRICS.map((m) => m.id),
    }));
    render(<FlightStats run={absent(null)} />);
    const tiles = Array.from(host.querySelectorAll('.stat-tile'));
    expect(tiles.length).toBe(RESULT_TILE_METRICS.length);
    for (const t of tiles) {
      expect(t.querySelector('.stat-value')?.textContent, t.textContent ?? '')
        .toContain('—');
    }
  });

  it('renders the default tiles against a NaN-valued run', () => {
    render(<FlightStats run={absent(NaN)} />);
    expect(host.querySelectorAll('.stat-tile').length).toBe(6);
    expect(host.textContent).not.toContain('NaN');
  });
});

it('K1 labels an unflown Design recovery estimate', () => {
  const host = document.createElement('div'); const root = createRoot(host);
  try {
    act(() => root.render(<PrefsProvider><DesignStats info={{ length: 1, lengthAerodynamic: 1, refDiameter: 0.1,
      mass: 1, massEmpty: 0.9, cg: 0.5, cgEmpty: 0.5, cp: 0.6, cna: 1, stabilityCalibers: 1,
      rotationalInertia: 1, longitudinalInertia: 1, rotationalInertiaEmpty: 1, longitudinalInertiaEmpty: 1,
      warnings: 0, warningTexts: [] }} recovery={{ state: 'ok', mass: 1, multiStage: true,
      estimate: true, note: 'Separation is assumed; confirm with a flight.' }} /></PrefsProvider>));
    expect(host.textContent).toContain('Recovery weight (estimate)');
    expect(host.innerHTML).toContain('Separation is assumed; confirm with a flight.');
  } finally { act(() => root.unmount()); }
});

it('S8-b1 keeps the loaded CG visible while the zero-mass airframe has no dry CG', () => {
  const host = document.createElement('div'); const root = createRoot(host);
  const info: StaticInfo = { mass: 1, massEmpty: 0, cg: 0.5, cgEmpty: 0.3, length: 1, lengthAerodynamic: 1,
    refDiameter: 0.1, cp: 0.6, cna: 1, stabilityCalibers: 1, warningTexts: [], warnings: 0,
    rotationalInertia: 1, longitudinalInertia: 1, rotationalInertiaEmpty: 0, longitudinalInertiaEmpty: 0 };
  try {
    act(() => root.render(<PrefsProvider><DesignStats info={info} /></PrefsProvider>));
    const tiles = [...host.querySelectorAll('.stat-tile')];
    const value = (label: string) => tiles.find(tile => tile.textContent?.startsWith(label))?.querySelector('.stat-value')?.textContent;
    expect(value('CG (empty)')).toBe('—');
    expect(value('CG (loaded)')).toContain('500');
    act(() => root.render(<PrefsProvider><DesignStats info={{ ...info, mass: 0 }} /></PrefsProvider>));
    expect(value('CG (loaded)')).toBe('—');
    expect(value('Stability')).toBe('—');
    expect(value('Stability (of length)')).toBe('—');
    expect(value('CP')).toContain('600');
  } finally { act(() => root.unmount()); }
});

it.each([
  { row: 'S3b-b8', cp: 0.57994, cna: 1, cal: 0.7994, length: 0.8, floor: 0.8, label: 'Stability (of length)', value: '9.99', unit: '%' },
  { row: 'S3b-b8', cp: 0.59994, cna: 1, cal: 0.9994, length: 1.25, floor: 1, label: 'Stability (of length)', value: '0.999', unit: 'cal' },
  { row: 'S3b-b8', cp: 0.5, cna: 1, cal: 0, length: 1, floor: 0.001, label: 'Stability (of length)', value: '0.00', unit: '%' },
  { row: 'S3b-b8', cp: 0.4999, cna: 1, cal: -0.001, length: 1, floor: 1, label: 'Stability', value: '0.00', unit: 'cal' },
  { row: 'S3b-b8', cp: 0.4999, cna: 1, cal: -0.001, length: 1, floor: 1, label: 'Stability (of length)', value: '0.0', unit: '%' },
  { row: 'S3b-g1', cp: 0.59999, cna: 1, cal: 0.9999, length: 1, floor: 1, label: 'Stability', value: 'just under its floor', unit: undefined },
  { row: 'S3b-g2', cp: 0, cna: 0, cal: 0, length: 1, floor: 1, label: 'Stability (of length)', value: '—', unit: undefined },
])('Dec21:$row formats the Design stats tile at $cal cal with lift slope $cna', ({ cp, cna, cal, length, floor, label, value, unit }) => {
  const host = document.createElement('div'); const root = createRoot(host);
  try {
    act(() => root.render(<PrefsProvider><DesignStats info={{
      length, lengthAerodynamic: length, refDiameter: 0.1, mass: 1, massEmpty: 0.9, cg: 0.5, cgEmpty: 0.5,
      cp, cna, stabilityCalibers: cal, stabilityFloorCal: floor, warnings: 0, warningTexts: [],
      rotationalInertia: 1, longitudinalInertia: 1, rotationalInertiaEmpty: 1, longitudinalInertiaEmpty: 1,
    }} /></PrefsProvider>));
    const tile = [...host.querySelectorAll('.stat-tile')]
      .find(el => el.querySelector('.stat-label')?.textContent === label)!;
    const text = tile.querySelector('.stat-value')?.textContent;
    expect(text).toContain(value);
    expect(text).not.toContain(`-${value}`);
    expect(tile.querySelector('.stat-unit')?.textContent).toBe(unit);
  } finally { act(() => root.unmount()); }
});
