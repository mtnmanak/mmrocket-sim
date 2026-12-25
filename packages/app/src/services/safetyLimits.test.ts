import { expect, it } from 'vitest';
import { DEFAULT_SAFETY_LIMITS, effectiveSafetyLimits, formatSafetyLimit, nonDefaultSafetyLimits, normalizeSafetyLimits, recordedSafetyLimits, SAFETY_LIMIT_FIELDS, SAFETY_LIMIT_KEYS, safetyLimitFromField, safetyLimitPairError, validSafetyLimit } from './safetyLimits.js';
import { IMPERIAL_UNITS, METRIC_UNITS, uiToSi } from '../prefs/units.js';
import { PREFERRED_OPENING_SPEED_MS, MAX_CAUTION_OPENING_SPEED_MS } from './recoveryLimits.js';
import { SAFETY } from './simReport.js';

it('uses the existing report and recovery opening limits as defaults', () => {
  expect({ ...DEFAULT_SAFETY_LIMITS, shortRocketLengthFraction: SAFETY.shortRocketLengthFraction }).toEqual(SAFETY);
  expect(DEFAULT_SAFETY_LIMITS.maxDeploymentVelocity).toBe(PREFERRED_OPENING_SPEED_MS);
  expect(DEFAULT_SAFETY_LIMITS.warnDeploymentVelocity).toBe(MAX_CAUTION_OPENING_SPEED_MS);
  expect(normalizeSafetyLimits(DEFAULT_SAFETY_LIMITS)).toBeUndefined();
});

it('drops invalid fields and both members of inverted pairs, keeping unrelated overrides', () => {
  expect(normalizeSafetyLimits({
    maxLandingRate: Infinity, minThrustToWeight: 0, minRodExitVelocity: -1,
    maxDeploymentVelocity: 40, warnDeploymentVelocity: 30,
    maxDrogueDescentRate: 30, warnDrogueDescentRate: 29, minStaticMargin: 2, maxStaticMargin: 2,
  })).toBeUndefined();
  expect(normalizeSafetyLimits({ maxDeploymentVelocity: 30, maxLandingRate: 7, minStaticMargin: -2,
    warnDrogueDescentRate: DEFAULT_SAFETY_LIMITS.maxDrogueDescentRate })).toEqual({
    maxLandingRate: 7, minStaticMargin: -2, warnDrogueDescentRate: DEFAULT_SAFETY_LIMITS.maxDrogueDescentRate,
  });
});

it('keeps shared data validation for snapshots read from storage', () => {
  expect(normalizeSafetyLimits({ minRodExitVelocity: 0, minThrustToWeight: -1, maxLandingRate: NaN,
    maxDeploymentVelocity: 200, warnDeploymentVelocity: 10, warnDrogueDescentRate: 40 }))
    .toEqual({ warnDrogueDescentRate: 40 });
});

it.each(SAFETY_LIMIT_KEYS.filter(key => SAFETY_LIMIT_FIELDS[key].unit === 'velocity'))(
  'Dec21:S3d-3 caps %s at 100,000 m/s', key => {
    expect(validSafetyLimit(key, 100_000)).toBe(true);
    expect(validSafetyLimit(key, 100_001)).toBe(false);
  },
);

it('projects only fields changed from the defaults', () => {
  expect(nonDefaultSafetyLimits(effectiveSafetyLimits({ maxLandingRate: 7, minStaticMargin: 0 })))
    .toEqual({ maxLandingRate: 7, minStaticMargin: 0 });
  expect(nonDefaultSafetyLimits(effectiveSafetyLimits())).toBeUndefined();
  expect(nonDefaultSafetyLimits({ minRodExitVelocity: 15, maxLandingRate: NaN, minThrustToWeight: Infinity })).toBeUndefined();
});

it('copies only finite values of the required sign into effective limits', () => {
  expect(effectiveSafetyLimits({
    minRodExitVelocity: -1, minThrustToWeight: 0, maxDeploymentVelocity: Infinity,
    warnDeploymentVelocity: -Infinity, maxLandingRate: NaN, maxStaticMargin: undefined, minStaticMargin: -0.5,
  })).toEqual({ ...DEFAULT_SAFETY_LIMITS, minStaticMargin: -0.5 });
});

it('allows relative conversion residue in both speed pairs and keeps the margin pair strict', () => {
  const converted = uiToSi('velocity', 'ft/s', 90);
  const equivalent = { maxDeploymentVelocity: converted, maxDrogueDescentRate: 27.432 * (1 + 5e-10) };
  expect(safetyLimitPairError(effectiveSafetyLimits(equivalent))).toBeUndefined();
  expect(normalizeSafetyLimits(equivalent)).toEqual({
    maxDeploymentVelocity: DEFAULT_SAFETY_LIMITS.warnDeploymentVelocity,
    maxDrogueDescentRate: DEFAULT_SAFETY_LIMITS.warnDrogueDescentRate,
  });
  const limits = recordedSafetyLimits(equivalent);
  expect(limits.maxDeploymentVelocity).toBe(limits.warnDeploymentVelocity);
  expect(limits.maxDrogueDescentRate).toBe(limits.warnDrogueDescentRate);
  expect(safetyLimitPairError(effectiveSafetyLimits({ maxDrogueDescentRate: 27.432 * (1 + 2e-9) }))).toMatch(/drogue/);
  expect(safetyLimitPairError(effectiveSafetyLimits({ minStaticMargin: 3 }))).toMatch(/static margin/);
});

it('recognizes both the default hint and the rounded field value in the selected unit', () => {
  expect(safetyLimitFromField('maxLandingRate', 20, IMPERIAL_UNITS)).toBe(6.1);
  expect(safetyLimitFromField('maxLandingRate', 20.0131, IMPERIAL_UNITS, 4)).toBe(6.1);
  expect(safetyLimitFromField('maxDeploymentVelocity', 21.3, METRIC_UNITS)).toBe(21.34);
  expect(safetyLimitFromField('maxLandingRate', 20.01, IMPERIAL_UNITS)).toBeCloseTo(6.099048);
});

it('separates a rounded custom velocity from the displayed default with a fixed three-decimal cap', () => {
  expect(formatSafetyLimit('maxLandingRate', 6.096, IMPERIAL_UNITS)).toBe('20 ft/s (6.096 m/s)');
  expect(formatSafetyLimit('maxLandingRate', 6.096, IMPERIAL_UNITS))
    .not.toBe(formatSafetyLimit('maxLandingRate', 6.1, IMPERIAL_UNITS));
  const cutoff = uiToSi('velocity', 'ft/s', 25.4);
  expect(formatSafetyLimit('maxLandingRate', cutoff, IMPERIAL_UNITS, true)).toBe('25.4 ft/s [7.742 m/s]');
  expect(formatSafetyLimit('maxLandingRate', 7, METRIC_UNITS)).toBe('7 m/s (22.966 ft/s)');
  expect(formatSafetyLimit('maxDeploymentVelocity', uiToSi('velocity', 'ft/s', 90), IMPERIAL_UNITS)).toBe('90 ft/s (27.432 m/s)');
});

it('labels a nonzero limit below display precision in each unit', () => {
  expect(formatSafetyLimit('minThrustToWeight', 0.0004, METRIC_UNITS)).toBe('<0.001:1');
  expect(formatSafetyLimit('minStaticMargin', 0.0004, METRIC_UNITS)).toBe('<0.001 cal');
  expect(formatSafetyLimit('maxLandingRate', 0.0001, METRIC_UNITS)).toBe('<0.001 m/s (<0.001 ft/s)');
  expect(formatSafetyLimit('minThrustToWeight', 0.0005, METRIC_UNITS)).toBe('0.001:1');
});

it('shows a bound for a negative limit that would round to zero', () => {
  expect(formatSafetyLimit('minStaticMargin', -0.0004, METRIC_UNITS)).toBe('>-0.001 cal');
  expect(formatSafetyLimit('minStaticMargin', -0.0005, METRIC_UNITS)).toBe('-0.001 cal');
  expect(formatSafetyLimit('minStaticMargin', 0, METRIC_UNITS)).toBe('0 cal');
});
