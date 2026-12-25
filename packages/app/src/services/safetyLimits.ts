import { PREFERRED_OPENING_SPEED_MS, MAX_CAUTION_OPENING_SPEED_MS } from './recoveryLimits.js';
import { fmtFieldValue, noticeEqual, noticeQuantity, siToUi, uiToSi, type UnitSelection } from '../prefs/units.js';

/** Dec21:S7f-5: both flight reports and Batch accept arithmetic residue. */
export function meetsRodExitMinimum(speed: number, minimum: number): boolean {
  return speed >= minimum || noticeEqual(speed, minimum);
}

export interface SafetyLimits {
  minRodExitVelocity: number;
  minThrustToWeight: number;
  maxDeploymentVelocity: number;
  warnDeploymentVelocity: number;
  maxDrogueDescentRate: number;
  warnDrogueDescentRate: number;
  maxLandingRate: number;
  minStaticMargin: number;
  maxStaticMargin: number;
}

/** Safety thresholds (SI). Sources: common HPR/NAR guidance + the owner's rules. */
export const DEFAULT_SAFETY_LIMITS = {
  /** Minimum speed leaving the launch guide (m/s) — ~50 ft/s guidance. */
  minRodExitVelocity: 15,
  /** Minimum thrust:weight at rod departure. */
  minThrustToWeight: 5,
  /**
   * Opening shock, the top of the PREFERRED tier: at or under 70 ft/s the
   * report says nothing; above it a device opening risks a zippered tube or a
   * torn chute — a CAUTION up to `warnDeploymentVelocity` (90 ft/s), a WARNING
   * past it. 70 ft/s is also the top of the preferred drogue descent rate, so
   * a main opening under a healthy drogue never trips this.
   *
   * THREE TIERS, ONE VOCABULARY (audit 2026-09-22): preferred to 70, caution
   * 70-90, warning above 90 — in this report and on the Recovery sizing panel
   * alike. The panel used to call 70 ft/s "the accepted" drogue band while this
   * report called 70-90 "still inside the accepted band to 90", so the app
   * contradicted itself on the very threshold v0.114 existed to make one rule.
   */
  maxDeploymentVelocity: PREFERRED_OPENING_SPEED_MS,
  /**
   * Descent under a drogue: the PREFERRED rate tops out at 70 ft/s (the
   * owner); 70-90 is a caution and above 90 a warning (`warnDrogueDescentRate`).
   */
  maxDrogueDescentRate: 21.34,
  /**
   * ABOVE THIS IT STOPS BEING A CAUTION AND BECOMES A WARNING — 90 ft/s, the
   * owner's ruling 2026-09-07: *"i think we should keep the preferred drogue
   * descent rate and opening shock rate at 70 ft/s. 70-90 ft/s should get a
   * yellow 'caution' type notification, and, above 90 ft/s would be in the red
   * warning area."*
   *
   * So the two thresholds above are unchanged and still mean what they meant —
   * the top of what is PREFERRED — and these two say where the report stops
   * advising and starts objecting. It applies to BOTH surfaces on purpose: a
   * drogue in the 70-90 caution band drags the main's opening speed into the
   * same band, and reporting one as fine and the other as a failure would be
   * the app contradicting itself about a single event.
   *
   * 27.432 m/s is 90 ft/s exactly (90 x 0.3048).
   */
  warnDrogueDescentRate: 27.432,
  /** The same 90 ft/s step for opening shock. See `warnDrogueDescentRate`. */
  warnDeploymentVelocity: MAX_CAUTION_OPENING_SPEED_MS,
  /** Landing descent rate: 20 ft/s or lower (the owner). */
  maxLandingRate: 6.1,
  /** Interim stability screen approved 2026-12-10 (rows 178/179a).
   * Below the length-aware floor is a warning. Below 1 cal but within the
   * short-rocket allowance is a caution, as is a margin above 3 cal. */
  minStaticMargin: 1.0,
  maxStaticMargin: 3.0,
} as const satisfies SafetyLimits;

export const SAFETY_LIMIT_FIELDS = {
  minRodExitVelocity: { label: 'Minimum rod-exit speed', name: 'rod exit', unit: 'velocity', defined: { value: DEFAULT_SAFETY_LIMITS.minRodExitVelocity, symbol: 'm/s' } },
  minThrustToWeight: { label: 'Minimum thrust to weight at rod exit', name: 'thrust to weight', unit: 'ratio' },
  maxDeploymentVelocity: { label: 'Preferred opening speed', name: 'preferred opening', unit: 'velocity', defined: { value: 70, symbol: 'ft/s' } },
  warnDeploymentVelocity: { label: 'Opening speed caution ceiling', name: 'opening caution ceiling', unit: 'velocity', defined: { value: 90, symbol: 'ft/s' } },
  maxDrogueDescentRate: { label: 'Preferred drogue descent rate', name: 'preferred drogue descent', unit: 'velocity', defined: { value: 70, symbol: 'ft/s' } },
  warnDrogueDescentRate: { label: 'Drogue descent caution ceiling', name: 'drogue caution ceiling', unit: 'velocity', defined: { value: 90, symbol: 'ft/s' } },
  maxLandingRate: { label: 'Maximum landing rate', name: 'landing', unit: 'velocity', defined: { value: 20, symbol: 'ft/s' } },
  minStaticMargin: { label: 'Minimum static margin', name: 'minimum static margin', unit: 'cal' },
  maxStaticMargin: { label: 'Maximum static margin', name: 'maximum static margin', unit: 'cal' },
} as const;

export type SafetyLimitKey = keyof SafetyLimits;
export const SAFETY_LIMIT_KEYS = Object.keys(SAFETY_LIMIT_FIELDS) as SafetyLimitKey[];

const RELATIVE_TOLERANCE = 1e-9;
const MAX_SAFETY_SPEED_MS = 100_000;

const PAIRS = [
  { low: 'maxDeploymentVelocity', high: 'warnDeploymentVelocity', strict: false,
    message: 'Preferred opening speed must be at or below the opening speed caution ceiling.' },
  { low: 'maxDrogueDescentRate', high: 'warnDrogueDescentRate', strict: false,
    message: 'Preferred drogue descent rate must be at or below the drogue descent caution ceiling.' },
  { low: 'minStaticMargin', high: 'maxStaticMargin', strict: true,
    message: 'Minimum static margin must be below maximum static margin.' },
] as const;

export function validSafetyLimit(key: SafetyLimitKey, value: unknown): value is number {
  const { unit } = SAFETY_LIMIT_FIELDS[key];
  return typeof value === 'number' && Number.isFinite(value)
    && (unit === 'cal' || value > 0) && (unit !== 'velocity' || value <= MAX_SAFETY_SPEED_MS);
}

export function effectiveSafetyLimits(partial?: Partial<SafetyLimits>): SafetyLimits {
  const limits: SafetyLimits = { ...DEFAULT_SAFETY_LIMITS };
  for (const key of SAFETY_LIMIT_KEYS) {
    const value = partial?.[key];
    if (validSafetyLimit(key, value)) limits[key] = value;
  }
  for (const pair of PAIRS) {
    if (!pair.strict && limits[pair.low] > limits[pair.high] && !inverted(limits, pair)) {
      limits[pair.low] = limits[pair.high];
    }
  }
  return limits;
}

export function nonDefaultSafetyLimits(limits?: Partial<SafetyLimits>): Partial<SafetyLimits> | undefined {
  const result: Partial<SafetyLimits> = {};
  for (const key of SAFETY_LIMIT_KEYS) {
    const value = limits?.[key];
    if (validSafetyLimit(key, value) && value !== DEFAULT_SAFETY_LIMITS[key]) result[key] = value;
  }
  return Object.keys(result).length ? result : undefined;
}

function inverted(limits: SafetyLimits, { low, high, strict }: typeof PAIRS[number]): boolean {
  const lower = limits[low];
  const upper = limits[high];
  return strict ? lower >= upper : lower - upper > RELATIVE_TOLERANCE * Math.max(lower, upper);
}

export function safetyLimitPairError(limits: SafetyLimits): string | undefined {
  return PAIRS.find(pair => inverted(limits, pair))?.message;
}

/** A missing snapshot predates custom limits. An invalid entry makes its check unavailable. */
export function invalidRecordedSafetyLimits(snapshot: unknown): Set<SafetyLimitKey> {
  if (snapshot === undefined) return new Set();
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return new Set(SAFETY_LIMIT_KEYS);
  const input = snapshot as Record<string, unknown>;
  const invalid = new Set(SAFETY_LIMIT_KEYS.filter(key => Object.hasOwn(input, key) && !validSafetyLimit(key, input[key])));
  const limits = effectiveSafetyLimits(input);
  for (const pair of PAIRS) {
    if (invalid.has(pair.low) || invalid.has(pair.high) || inverted(limits, pair)) {
      invalid.add(pair.low);
      invalid.add(pair.high);
    }
  }
  return invalid;
}

export function recordedSafetyLimits(snapshot?: Partial<SafetyLimits>): Partial<SafetyLimits> {
  const limits: Partial<SafetyLimits> = effectiveSafetyLimits(snapshot);
  for (const key of invalidRecordedSafetyLimits(snapshot)) delete limits[key];
  return limits;
}

export function normalizeSafetyLimits(value: unknown): Partial<SafetyLimits> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  const limits: Partial<SafetyLimits> = {};
  for (const key of SAFETY_LIMIT_KEYS) {
    const v = input[key];
    if (validSafetyLimit(key, v)) limits[key] = v;
  }
  const effective = effectiveSafetyLimits(limits);
  for (const pair of PAIRS) {
    if (inverted(effective, pair)) {
      delete limits[pair.low];
      delete limits[pair.high];
    } else if (effective[pair.low] !== (limits[pair.low] ?? DEFAULT_SAFETY_LIMITS[pair.low])) {
      limits[pair.low] = effective[pair.low];
    }
  }
  return nonDefaultSafetyLimits(limits);
}

export function safetyLimitFromField(
  key: SafetyLimitKey, value: number, units: UnitSelection, precision?: Parameters<typeof fmtFieldValue>[1],
): number {
  const defaultValue = DEFAULT_SAFETY_LIMITS[key];
  const velocity = SAFETY_LIMIT_FIELDS[key].unit === 'velocity';
  const defaultInField = velocity ? siToUi('velocity', units.velocity, defaultValue) : defaultValue;
  const displayed = formatSafetyLimit(key, defaultValue, units);
  if (value === Number(fmtFieldValue(defaultInField, precision))
    || (velocity && value === Number(displayed.split(' ', 1)[0]))) return defaultValue;
  return velocity ? uiToSi('velocity', units.velocity, value) : value;
}

export function formatSafetyLimit(
  key: SafetyLimitKey, value: number, units: UnitSelection, parenthesized = false,
): string {
  const field = SAFETY_LIMIT_FIELDS[key];
  if (field.unit === 'ratio') return `${limitDecimal(value)}:1`;
  if (field.unit === 'cal') return `${limitDecimal(value)} cal`;
  if (value === DEFAULT_SAFETY_LIMITS[key]) {
    return noticeQuantity('velocity', value, units, { parenthesized, defined: field.defined });
  }
  return formatCustomSafetySpeed(value, units.velocity, parenthesized);
}

export function formatSafetySpeedBand(
  low: 'maxDeploymentVelocity' | 'maxDrogueDescentRate',
  high: 'warnDeploymentVelocity' | 'warnDrogueDescentRate',
  preferred: number, ceiling: number, units: UnitSelection,
): [string, string] {
  return preferred !== DEFAULT_SAFETY_LIMITS[low] || ceiling !== DEFAULT_SAFETY_LIMITS[high]
    ? [formatCustomSafetySpeed(preferred, units.velocity), formatCustomSafetySpeed(ceiling, units.velocity)]
    : [formatSafetyLimit(low, preferred, units), formatSafetyLimit(high, ceiling, units)];
}

export function formatCustomSafetySpeed(value: number, symbol: string, parenthesized = false): string {
  const counterpart = ['ft/s', 'mph', 'kt'].includes(symbol) ? 'm/s' : 'ft/s';
  return `${formatCustomSafetySpeedInUnit(value, symbol)}${parenthesized ? ' [' : ' ('}${formatCustomSafetySpeedInUnit(value, counterpart)}${parenthesized ? ']' : ')'}`;
}

function formatCustomSafetySpeedInUnit(value: number, unit: string): string {
  return Number.isFinite(siToUi('velocity', unit, value))
    ? `${limitDecimal(value, unit)} ${unit}` : `outside the display range in ${unit}`;
}

function limitDecimal(si: number, velocityUnit?: string): string {
  const converted = velocityUnit ? siToUi('velocity', velocityUnit, si) : si;
  for (const places of [0, 1, 2]) {
    const shown = Number(converted.toFixed(places));
    const restored = velocityUnit ? uiToSi('velocity', velocityUnit, shown) : shown;
    if (Math.abs(restored - si) <= RELATIVE_TOLERANCE * Math.abs(si)) return shown.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: places });
  }
  const shown = converted.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 3 });
  if (si < 0 && (shown === '-0' || shown === '0')) return '>-0.001';
  return si > 0 && shown === '0' ? '<0.001' : shown;
}

export function safetyLimitsText(
  partial: Partial<SafetyLimits> | undefined, units: UnitSelection,
): string {
  const overrides = nonDefaultSafetyLimits(partial);
  return SAFETY_LIMIT_KEYS.flatMap(key => {
    const value = overrides?.[key];
    return value === undefined ? [] : [
      `${SAFETY_LIMIT_FIELDS[key].name} ${formatSafetyLimit(key, value, units)} (default ${formatSafetyLimit(key, DEFAULT_SAFETY_LIMITS[key], units)})`,
    ];
  }).join('; ');
}
