// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { INITIAL_UNITS, IMPERIAL_UNITS, UNITS, fmtSi } from '../prefs/units.js';
import type { SimRun } from './simReport.js';
import { loadRuns } from './simStore.js';
import { DEFAULT_RUN_COLUMNS, normalizeRunColumns, RUN_SUMMARY_COLUMNS, summaryCell, summaryUnitSuffix } from './runSummaryColumns.js';
import { testMotor, testResolution } from './autoDelay.testSupport.js';

describe('saved-run summary columns (N058)', () => {
  it('names the recorded angle of attack sample in Saved simulations', () => {
    const column = RUN_SUMMARY_COLUMNS.find(c => c.id === 'rodExitAoa')!;
    expect(column.label).toBe('Angle of attack at first CP sample or unguided departure');
  });
  it('r2 keeps both recorded candidate groups in optimum and recommended cells', () => {
    const delayResolution = testResolution([['a', testMotor()], ['b', testMotor()]], [9, 10]);
    delayResolution.mounts.forEach((m, i) => { m.rawOptimum = 8.6 + i; m.apogeeTime = 2 + m.rawOptimum; });
    const run = { motorConfig: 'mixed 2+2', optimumDelayS: 8.6, recommendedDelayS: 9, batchMounts: [
      { mountId: 'a', mountName: 'Pair A', role: 'candidate', motor: 'A', count: 2 },
      { mountId: 'b', mountName: 'Pair B', role: 'candidate', motor: 'B', count: 2 },
    ], delayResolution } as SimRun;
    expect(summaryCell(RUN_SUMMARY_COLUMNS.find(c => c.id === 'optimumDelayS')!, run, INITIAL_UNITS))
      .toBe('Pair A: 8.6s; Pair B: 9.6s');
    expect(summaryCell(RUN_SUMMARY_COLUMNS.find(c => c.id === 'recommendedDelayS')!, run, INITIAL_UNITS))
      .toBe('Pair A: 9; Pair B: 10');
  });
  it('shows no time to apogee for a flight that stopped on its way up', () => {
    const column = RUN_SUMMARY_COLUMNS.find(c => c.id === 'timeToApogee')!;
    const run = { timeToApogee: 3.99, totalFlightTime: 3.99, mainFlightEvents: { apogee: true, landing: true } } as SimRun;
    expect(summaryCell(column, run, INITIAL_UNITS)).toBe('3.99');
    // A recording that ends at its highest point without a landing (runs that v0.280 marked as an apogee).
    expect(summaryCell(column, { ...run, mainFlightEvents: { apogee: true, landing: false } }, INITIAL_UNITS)).toBe('');
    expect(summaryCell(column, { ...run, appVersion: '0.280', mainFlightEvents: { apogee: true, landing: false } }, INITIAL_UNITS)).toBe('');
    // From v0.281 on the mark is reliable: this recording stopped exactly at its peak.
    for (const appVersion of ['0.281', '0.300', '1.0', '1.2.3']) {
      expect(summaryCell(column, { ...run, appVersion, mainFlightEvents: { apogee: true, landing: false } }, INITIAL_UNITS)).toBe('3.99');
    }
    expect(summaryCell(column, { ...run, mainFlightEvents: { apogee: false, landing: false } }, INITIAL_UNITS)).toBe('');
  });
  it('J10 identifies static substitutes in selected numeric history columns', () => {
    const run = { launchCG: 0.2, launchCP: 0.3, launchStaticMarginCal: 1, launchStaticMarginPct: 10,
      launchGuideDesignValues: ['cg', 'cp', 'stability'] } as SimRun;
    for (const id of ['launchCG', 'launchCP', 'launchStaticMarginCal', 'launchStaticMarginPct']) {
      const column = RUN_SUMMARY_COLUMNS.find(c => c.id === id)!;
      expect(summaryCell(column, run, INITIAL_UNITS)).toContain('(design estimate; no guide-exit sample)');
      expect(summaryCell(column, { ...run, launchGuideDesignValues: [] }, INITIAL_UNITS)).not.toContain('estimate');
      expect(summaryCell(column, { ...run, launchGuideDesignValues: undefined }, INITIAL_UNITS))
        .toBe(`${summaryCell(column, { ...run, launchGuideDesignValues: [] }, INITIAL_UNITS)} (source not recorded)`);
    }
  });
  it('S7b-10 qualifies a stored stability percentage when calibers and provenance are missing', () => {
    const key = 'online-openrocket.sim-runs.v1';
    localStorage.setItem(key, JSON.stringify([{ id: 'legacy', launchStaticMarginCal: null, launchStaticMarginPct: 3.5 }]));
    const [run] = loadRuns();
    localStorage.removeItem(key);

    const percentage = RUN_SUMMARY_COLUMNS.find(c => c.id === 'launchStaticMarginPct')!;
    const calibers = RUN_SUMMARY_COLUMNS.find(c => c.id === 'launchStaticMarginCal')!;
    expect(summaryCell(calibers, run!, INITIAL_UNITS)).toBe('');
    expect(summaryCell(percentage, run!, INITIAL_UNITS)).toBe('3.5 (source not recorded)');
  });
  it('restores the recorded short-rocket caution alongside a guide-exit substitute', () => {
    const key = 'online-openrocket.sim-runs.v1';
    localStorage.setItem(key, JSON.stringify([{ id: 'short', stabilityFloorCal: 0.67,
      launchStaticMarginCal: 0.85, launchGuideDesignValues: ['stability'] }]));
    const [run] = loadRuns();
    localStorage.removeItem(key);
    const column = RUN_SUMMARY_COLUMNS.find(c => c.id === 'launchStaticMarginCal')!;
    expect(summaryCell(column, run!, INITIAL_UNITS))
      .toBe('△ 0.85 — short-rocket caution (design estimate; no guide-exit sample)');
  });
  it('uses the run verdict in both history margin units and leaves imported margins blank', () => {
    const cal = RUN_SUMMARY_COLUMNS.find(c => c.id === 'launchStaticMarginCal')!;
    const pct = RUN_SUMMARY_COLUMNS.find(c => c.id === 'launchStaticMarginPct')!;
    const run = { launchStaticMarginCal: 0.45, launchStaticMarginPct: 6.75, stabilityFloorCal: 0.67,
      launchGuideDesignValues: [] } as unknown as SimRun;
    expect(summaryCell(cal, run, INITIAL_UNITS)).toBe('⚠ 0.45 — under-stable');
    expect(summaryCell(pct, run, INITIAL_UNITS)).toBe('⚠ 6.75 — under-stable');
    expect(summaryCell(cal, { ...run, importedSummary: true }, INITIAL_UNITS)).toBe('');
    expect(summaryCell(pct, { ...run, importedSummary: true }, INITIAL_UNITS)).toBe('');
  });
  it('N032 separates apogee, deployment and load heights from landing drift', () => {
    const units = { ...INITIAL_UNITS, altitude: 'ft', distance: 'km' };
    const peak = { value: 1, time: 1, altitude: 304.8, mach: 0.1, aoa: 0.01 };
    const run = { maxAltitude: 304.8, altitudeAtDeployment: 304.8, landingDistanceM: 2000,
      loads: { maxQ: peak, maxQAlpha: peak } } as SimRun;
    for (const id of ['maxAltitude', 'altitudeAtDeployment', 'maxQAltitude', 'maxQAlphaAltitude']) {
      const column = RUN_SUMMARY_COLUMNS.find(c => c.id === id)!;
      expect(column.quantity).toBe('altitude');
      expect(summaryCell(column, run, units)).toBe('1000');
    }
    expect(summaryCell(RUN_SUMMARY_COLUMNS.find(c => c.id === 'landingDistanceM')!, run, units)).toBe('2.00');
  });
  it('defaults to today’s four metrics and preserves valid viewer order', () => {
    expect(DEFAULT_RUN_COLUMNS).toEqual(['maxAltitude', 'maxVelocity', 'optimumDelayS', 'rodExitVelocity']);
    expect(normalizeRunColumns(undefined)).toBeUndefined();
    expect(normalizeRunColumns(['maxMach', 'maxAltitude', 'unknown', 'maxMach'])).toEqual(['maxMach', 'maxAltitude']);
    expect(normalizeRunColumns([])).toEqual([]);
    expect(normalizeRunColumns(['maxMach', null])).toBeUndefined();
  });
  it('reads recorded summaries, converts preferred units, and leaves missing legacy values blank', () => {
    const drift = RUN_SUMMARY_COLUMNS.find(c => c.id === 'landingDistanceM')!;
    const mach = RUN_SUMMARY_COLUMNS.find(c => c.id === 'maxMach')!;
    expect(summaryCell(drift, { landingDistanceM: 10 } as SimRun, IMPERIAL_UNITS)).toBe('32.8');
    expect(summaryCell(mach, { maxMach: 1.2 } as SimRun, INITIAL_UNITS)).toBe('1.2');
    for (const value of [undefined, null, NaN, Infinity, '10']) {
      expect(summaryCell(drift, { landingDistanceM: value } as SimRun, INITIAL_UNITS)).toBe('');
    }
    for (const column of RUN_SUMMARY_COLUMNS) expect(summaryCell(column, {} as SimRun, INITIAL_UNITS)).toBe('');
    const peak = RUN_SUMMARY_COLUMNS.find(c => c.id === 'maxQAlpha')!;
    expect(Number(summaryCell(peak, { loads: { maxQAlpha: { value: 1000 } } } as SimRun, INITIAL_UNITS))).toBeCloseTo(10 * 180 / Math.PI, 0);
  });
  it('shows q·alpha in preferred pressure and angle units', () => {
    const column = RUN_SUMMARY_COLUMNS.find(c => c.id === 'maxQAlpha')!;
    const run = { loads: { maxQAlpha: { value: 200 } } } as SimRun;
    expect.soft(summaryCell(column, run, INITIAL_UNITS)).toBe('115');
    expect.soft(summaryCell(column, run, { ...INITIAL_UNITS, angle: 'rad' })).toBe('2.00');
    expect.soft(summaryUnitSuffix(column, INITIAL_UNITS)).toBe('·°');
    expect.soft(summaryUnitSuffix(column, { ...INITIAL_UNITS, angle: 'rad' })).toBe('·rad');
  });
  it.each([['bar', 0.00025], ['atm', 25 / 101325]])('keeps a small q·alpha visible in %s', (pressure, expected) => {
    const column = RUN_SUMMARY_COLUMNS.find(c => c.id === 'maxQAlpha')!;
    const run = { loads: { maxQAlpha: { value: 25 } } } as SimRun;
    const displayed = Number(summaryCell(column, run, { ...INITIAL_UNITS, pressure, angle: 'rad' }));
    expect(displayed).toBeCloseTo(expected, 7);
  });

  it.each(UNITS.pressure)('keeps small q·alpha precise and ordinary values on the pressure ladder in $symbol', ({ symbol, toSI }) => {
    const column = RUN_SUMMARY_COLUMNS.find(c => c.id === 'maxQAlpha')!;
    for (const angle of UNITS.angle) {
      const units = { ...INITIAL_UNITS, pressure: symbol, angle: angle.symbol };
      for (const value of [0.000145038, 0.005234, 12.345, 123.456]) {
        const run = { loads: { maxQAlpha: { value: value * toSI * angle.toSI } } } as SimRun;
        const expected = value < 0.01 ? Number(value.toPrecision(4)).toString() : fmtSi('pressure', symbol, value * toSI);
        expect.soft(summaryCell(column, run, units)).toBe(expected);
      }
    }
  });

  it.each([1, 5, 50, 12345.678])('uses the adjacent pressure ladder for q·alpha at %s', pressure => {
    const q = RUN_SUMMARY_COLUMNS.find(c => c.id === 'maxQ')!;
    const qa = RUN_SUMMARY_COLUMNS.find(c => c.id === 'maxQAlpha')!;
    for (const angle of ['°', 'rad']) {
      const units = { ...INITIAL_UNITS, angle };
      const run = { loads: { maxQ: { value: pressure }, maxQAlpha: { value: pressure } } } as SimRun;
      expect(summaryCell(qa, run, units)).toBe(summaryCell(q, {
        loads: { maxQ: { value: pressure * (angle === 'rad' ? 1 : 180 / Math.PI) } },
      } as SimRun, units));
    }
  });
});
