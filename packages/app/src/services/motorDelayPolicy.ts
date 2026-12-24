import { AEROTECH_ADJUSTABLE_DELAY_SETTINGS, AEROTECH_DELAY_POLICY, AEROTECH_DMS_ALIASES, AEROTECH_DMS_WITH_SIX_SECOND_MINIMUM, AEROTECH_G80T_DELAY, AEROTECH_RMS_SHIPPED_DELAYS, AEROTECH_RMS_SHIPPED_DELAY_SOURCE, LEGACY_AEROTECH_DELAY_POLICY, QUEST_FIXED_DELAY_POLICY } from '../../scripts/aerotech-delay-policy.mjs';
import type { TcMotor } from './thrustcurve.js';
import { noticeNumber } from '../prefs/units.js';
import { parseDecimal } from './xmlUtil.js';

const PLUGGED_DELAY_CODE = 90;
const AEROTECH_RMS_MINIMUM = 4;

/**
 * Delay options parsed from the motor's delays string ("0,3,5" → [0,3,5]).
 * "P" (plugged — no ejection charge) becomes Infinity, always listed last;
 * 623 motors in the bundled DB carry it and it used to be silently dropped
 * (a "P"-only motor even showed a bogus 0 s delay).
 *
 * A number of 90 or more is ALSO plugged (audit 2026-09-22). RASP and RockSim
 * files write "no ejection charge" as 100 or 1000 — 125 of the 891 motors in a
 * tester's rasp.eng say 1000 and 26 say 100 — and read as seconds those were
 * the "longest" option: the browser picked them and the report printed
 * "Flown delay 1000s vs optimal 7.3s". 90 is desktop's own line for RockSim
 * files (RockSimMotorLoader.DELAY_LIMIT, "any delay longer than this will be
 * interpreted as a plugged motor"); no real motor is drilled that long.
 *
 * And a field with nothing usable in it — absent, or KBA's "S,M,L" — gives
 * `[]`, never `[0]`: 0 s is a real delay (a booster's charge at burnout), so
 * inventing it put a chute out at burnout on a motor whose delay is simply
 * unknown. Callers read "no options" as "no prescribed delay"; see defaultDelay.
 *
 * The prescribed delays come back SORTED, shortest first, once each —
 * desktop's RASPMotorLoader sorts them too (Collections.sort). Every caller that
 * wants "the longest" takes the last finite entry (defaultDelay, the un-plug
 * restore in App, the batch run's provisional flight), and a RASP file lists
 * them in whatever order its author typed: 70 of the 889 motors in a tester's
 * rasp.eng do not end on their longest, and five end on 0 — E6T "2-4-8-0",
 * I115W "6-10-14-0" — so those defaulted to a charge AT BURNOUT (review of the
 * audit 2026-09-22 fixes). The shipped catalogue is always ascending, which is
 * why nothing caught it.
 */
export function delayOptions(motor: Pick<TcMotor, 'delays'>): number[] {
  if (!motor.delays) return [];
  const opts: number[] = [];
  let plugged = false;
  for (const raw of motor.delays.split(',')) {
    const s = raw.trim().toUpperCase();
    if (s === 'P' || s === 'PLUGGED') { plugged = true; continue; }
    if (s === '') continue; // Number('') is 0 — an empty item is not a 0 s delay
    const n = parseDecimal(s);
    if (!Number.isFinite(n) || n < 0) continue;
    if (n >= PLUGGED_DELAY_CODE) { plugged = true; continue; }
    opts.push(n);
  }
  const sorted = [...new Set(opts)].sort((a, b) => a - b);
  if (plugged) sorted.push(Infinity);
  return sorted;
}

/** Require plug evidence in every raw entry: delayOptions drops letter-coded delays. */
export function listsOnlyPluggedDelays(motor: Pick<TcMotor, 'delays'>): boolean {
  return motor.delays?.split(',').every(raw => {
    const token = raw.trim().toUpperCase();
    if (token === 'P' || token === 'PLUGGED') return true;
    const n = parseDecimal(token);
    return Number.isFinite(n) && n >= PLUGGED_DELAY_CODE;
  }) ?? false;
}

export type DelayPolicyMotor = Pick<TcMotor, 'designation'> &
  Partial<Pick<TcMotor, 'manufacturerAbbrev' | 'delayAdjustable' | 'delays' | 'diameter' | 'motorId' | 'caseInfo'>> & { type?: string };

export interface DelayPolicy {
  kind: 'fixed' | 'adjustable' | 'unknown';
  soldDelays: number[];
  plugged: boolean;
  pluggedName?: string;
  adjustmentSettings?: readonly number[];
  shippedDelay?: number;
  source?: string;
}

export function fixedPluggedOnly(policy: DelayPolicy): boolean {
  return policy.kind === 'fixed' && policy.plugged && policy.soldDelays.length === 0;
}

export function isSoldDelay(policy: DelayPolicy, delay: number): boolean {
  return delay === Infinity ? policy.plugged : policy.soldDelays.includes(delay);
}

export function isCombinedG80T(motor: DelayPolicyMotor): boolean {
  return motor.manufacturerAbbrev === 'AeroTech' && motor.type === 'SU' && motor.designation === 'G80T'
    && delayOptions(motor).includes(AEROTECH_G80T_DELAY.settings.at(-1)!);
}

/** Keep /describe's RockSim every-delay default and resulting staging stable. */
export function legacyRktDefaultDelay(motor: DelayPolicyMotor): number | null {
  const listed = delayOptions(motor);
  const longest = listed.filter(Number.isFinite).at(-1);
  const aeroTech = motor.manufacturerAbbrev === 'AeroTech';
  const reload = aeroTech && motor.type === 'reload';
  const ex = motor.manufacturerAbbrev === 'EX' || motor.motorId?.startsWith('ex:');
  if (!ex && motor.delayAdjustable === true && !reload) {
    const shipped = /-(\d+(?:\.\d+)?)A$/i.exec(motor.designation);
    if (shipped && Number(shipped[1]) < PLUGGED_DELAY_CODE) return Number(shipped[1]);
  }
  if (!ex && aeroTech && motor.delayAdjustable !== true && !(reload && longest === undefined && listed.includes(Infinity))
    && Object.hasOwn(LEGACY_AEROTECH_DELAY_POLICY, motor.designation)) {
    const checked = LEGACY_AEROTECH_DELAY_POLICY[motor.designation]!;
    // /describe already kept the old listed default when it was removed from
    // a verified, nonempty fixed list (for example E15W's former 10 s default).
    const sold = checked.soldDelays.at(-1);
    if (sold !== undefined) return longest !== undefined && !checked.soldDelays.includes(longest) ? longest : sold;
    return checked.plugged ? Infinity : null;
  }
  return longest ?? listed.at(-1) ?? null;
}

/** Model spelling established by an adjustable DMS drawing or certification. */
export function documentedDmsModel(motor: DelayPolicyMotor): string | undefined {
  if (motor.manufacturerAbbrev !== 'AeroTech' || motor.type !== 'SU') return undefined;
  const designation = motor.designation.replace(/^HP-|-(?:\d+(?:\.\d+)?A)$/gi, '');
  const model = Object.hasOwn(AEROTECH_DMS_ALIASES, designation) ? AEROTECH_DMS_ALIASES[designation]! : designation;
  return AEROTECH_DMS_WITH_SIX_SECOND_MINIMUM.has(model) ? model : undefined;
}

export type DelayConstraint =
  | { kind: 'fixed'; soldDelays: number[] }
  | { kind: 'adjustable'; shippedDelay: number; minimumDelay?: number; settings?: readonly number[] };

export function isCustomAdjustableDelay(constraint: DelayConstraint | undefined, delay: number): boolean {
  if (constraint?.kind !== 'adjustable' || !Number.isFinite(delay)) return false;
  return constraint.settings ? !constraint.settings.includes(delay)
    : delay < (constraint.minimumDelay ?? 0) || delay > constraint.shippedDelay;
}

/** A known policy can restrict plugs even when its finite range is unavailable. */
export function isCustomMotorDelay(policy: DelayPolicy | undefined, constraint: DelayConstraint | undefined, delay: number): boolean {
  if (!Number.isFinite(delay) && delay !== Infinity) return false;
  if (policy?.kind === 'fixed') return !isSoldDelay(policy, delay);
  if (constraint?.kind === 'fixed') return !constraint.soldDelays.includes(delay);
  if (delay === Infinity) return policy?.kind === 'adjustable' && !policy.plugged;
  return isCustomAdjustableDelay(constraint, delay);
}

/** Only finite settings can take part in the ballistic target calculation. */
export function delayConstraint(motor: DelayPolicyMotor, policy = delayPolicy(motor)): DelayConstraint | undefined {
  if (policy.kind === 'fixed' && policy.soldDelays.length) return { kind: 'fixed', soldDelays: policy.soldDelays };
  if (policy.kind !== 'adjustable') return undefined;
  const suffix = /-(\d+(?:\.\d+)?)A$/i.exec(motor.designation);
  const rms = motor.manufacturerAbbrev === 'AeroTech' && motor.type === 'reload';
  const settings = policy.adjustmentSettings;
  const shippedDelay = settings?.at(-1) ?? policy.shippedDelay
    ?? (!rms && suffix ? Number(suffix[1]) : policy.soldDelays.at(-1));
  if (shippedDelay === undefined || !Number.isFinite(shippedDelay) || shippedDelay >= PLUGGED_DELAY_CODE) return undefined;
  if (settings) return { kind: 'adjustable', shippedDelay, minimumDelay: settings[0], settings };
  // AeroTech's RMS delay guidance sets a 4 s floor for shortened delays.
  if (rms && shippedDelay >= AEROTECH_RMS_MINIMUM) return { kind: 'adjustable', shippedDelay, minimumDelay: AEROTECH_RMS_MINIMUM };
  // The general DMS instructions apply to these documented models. A bare
  // AeroTech SU type or a published list of delays does not establish a minimum.
  const diameter = motor.diameter ?? 0;
  const minimumDelay = diameter >= 29 && diameter <= 54 && shippedDelay >= 6 && documentedDmsModel(motor) ? 6 : undefined;
  return { kind: 'adjustable', shippedDelay, ...(minimumDelay === undefined ? {} : { minimumDelay }) };
}

/**
 * The motor can be drilled to this delay, listed or not (Dec21:S1e-g1). 0 s is
 * how a file states that it has no delay: a motor without a recorded minimum
 * does not offer it, or a link and a file answer would fire the charge at burnout.
 */
export function canDrillToDelay(motor: DelayPolicyMotor, delay: number): boolean {
  if (!Number.isFinite(delay) || delay <= 0) return false;
  const constraint = delayConstraint(motor);
  return constraint?.kind === 'adjustable' && !isCustomAdjustableDelay(constraint, delay);
}

/** The catalogue fields needed to interpret a mounted delay, including offline. */
export function motorDelayFacts(motor: DelayPolicyMotor): DelayPolicyMotor {
  const { designation, manufacturerAbbrev, delayAdjustable, delays, diameter, motorId, type, caseInfo } = motor;
  return { designation, manufacturerAbbrev, delayAdjustable, delays, diameter, motorId, type, caseInfo };
}

export function policyDelayOptions(motor: DelayPolicyMotor): number[] {
  const policy = delayPolicy(motor);
  const { shippedDelay } = policy;
  const options = shippedDelay === undefined ? policy.adjustmentSettings ?? policy.soldDelays
    : [...policy.soldDelays.filter(d => d >= AEROTECH_RMS_MINIMUM && d < shippedDelay), shippedDelay];
  const dms = documentedDmsModel(motor) ? delayConstraint(motor, policy) : undefined;
  return [...options.filter(delay => !isCustomAdjustableDelay(dms, delay)), ...(policy.plugged ? [Infinity] : [])];
}

/** An explicit catalogue-listed DMS setting stays usable as a custom delay (Dec21:S1e-g3). */
export function listedDmsDelayOutsideRange(motor: DelayPolicyMotor, delay: number): DelayConstraint | undefined {
  if (!documentedDmsModel(motor) || !delayOptions(motor).includes(delay)) return undefined;
  const constraint = delayConstraint(motor);
  return isCustomAdjustableDelay(constraint, delay) ? constraint : undefined;
}

export function listedDmsDelayNote(motor: DelayPolicyMotor, delay: number): string | undefined {
  const range = adjustableDelayRange(listedDmsDelayOutsideRange(motor, delay));
  return range && `${noticeNumber(delay, 3)} s. The app uses it as Custom (simulation). ${range}. Check the motor’s instructions before using this setting on a real flight.`;
}

/** Explain a changed default only when the former catalogue setting is not sold. */
export function revisedFixedDefault(motor: DelayPolicyMotor): { delay: number; previousDelay: number; note: string } | undefined {
  const policy = delayPolicy(motor);
  if (policy.kind !== 'fixed') return undefined;
  const previous = delayOptions(motor).filter(Number.isFinite).at(-1);
  const delay = policy.soldDelays.at(-1);
  if (previous === undefined || delay === undefined || isSoldDelay(policy, previous)) return undefined;
  return { delay, previousDelay: previous, note: `The app uses ${delay} s, the longest verified delay sold for this motor. The former ${previous} s default is not in the manufacturer's sold-delay list.` };
}

export function rmsShippedDelayNote(motor: DelayPolicyMotor): string | undefined {
  const { shippedDelay } = delayPolicy(motor);
  return shippedDelay === undefined ? undefined : `The app uses ${shippedDelay} s, the shipped delay in AeroTech's matrix and the motor browser's default.`;
}

export function adjustableDelayRange(constraint?: DelayConstraint): string | undefined {
  if (constraint?.kind !== 'adjustable') return undefined;
  if (constraint.settings) return `Allowed delays: ${constraint.settings.join(', ')} s`;
  return constraint.minimumDelay === undefined ? `Shipped delay: ${constraint.shippedDelay} s`
    : `Allowed delay: ${constraint.minimumDelay} to ${constraint.shippedDelay} s`;
}

export function recommendedMotorDelay(optimum: number, constraint?: DelayConstraint): number {
  if (!constraint) return Math.max(0, Math.round(optimum));
  if (constraint.kind === 'adjustable' && !constraint.settings) {
    return Math.min(Math.floor(constraint.shippedDelay), Math.max(Math.ceil(constraint.minimumDelay ?? 0), Math.round(optimum)));
  }
  // Equally close settings use the later charge. Compare the raw target.
  const settings = constraint.kind === 'fixed' ? constraint.soldDelays : constraint.settings!;
  return settings.reduce((best, delay) => {
    const difference = Math.abs(delay - optimum) - Math.abs(best - optimum);
    return difference < 0 || (difference === 0 && delay > best) ? delay : best;
  });
}

export function delayPolicy(motor: DelayPolicyMotor, legacyRktDefaults = false): DelayPolicy {
  const options = delayOptions(motor);
  const listed = { soldDelays: options.filter(Number.isFinite), plugged: options.includes(Infinity) };
  if (motor.manufacturerAbbrev === 'EX' || motor.motorId?.startsWith('ex:')) {
    return { kind: 'unknown', ...listed };
  }
  if (motor.manufacturerAbbrev === 'AeroTech') {
    if (!legacyRktDefaults && isCombinedG80T(motor)) {
      return { kind: 'adjustable', soldDelays: [...AEROTECH_G80T_DELAY.fixed.keys()], plugged: false,
        adjustmentSettings: AEROTECH_G80T_DELAY.settings, source: AEROTECH_G80T_DELAY.source };
    }
    const reload = motor.type === 'reload';
    const listedPluggedOnly = listed.plugged && !listed.soldDelays.length;
    if (legacyRktDefaults && reload && listedPluggedOnly) return { kind: 'unknown', ...listed };
    const policies = legacyRktDefaults ? LEGACY_AEROTECH_DELAY_POLICY : AEROTECH_DELAY_POLICY;
    const checked = Object.hasOwn(policies, motor.designation) ? policies[motor.designation] : undefined;
    if (checked && (motor.delayAdjustable !== true || !legacyRktDefaults && (reload || (checked.plugged && !checked.soldDelays.length)))) {
      const { kind, soldDelays, plugged, pluggedName, source } = checked;
      return { kind, soldDelays: [...soldDelays], plugged, ...(pluggedName ? { pluggedName } : {}), source };
    }
    const shippedDelay = !legacyRktDefaults && reload && motor.delayAdjustable !== true
      ? AEROTECH_RMS_SHIPPED_DELAYS.get(motor.designation.replace(/-\d+A$/i, '')) : undefined;
    if (shippedDelay !== undefined) {
      return { kind: 'adjustable', ...listed, shippedDelay, source: AEROTECH_RMS_SHIPPED_DELAY_SOURCE };
    }
    // HobbyLine case names do not imply a drillable delay. High-power-style
    // products, including HP-G138T, can use the same casing.
    const hobbyCase = /^RMS(?:[- ](?:18\/20|24\/40|24\/60|29\/40-120)$|[- ]R\/C(?:[- ]|$))/i.test(motor.caseInfo?.trim() ?? '');
    const highPowerStyle = /^HP-|-\d+(?:\.\d+)?A$/i.test(motor.designation);
    if (!legacyRktDefaults && reload && (listedPluggedOnly || (hobbyCase && !highPowerStyle))) {
      return { kind: 'unknown', ...listed };
    }
    if (motor.delayAdjustable === true || reload) {
      const adjustment = !legacyRktDefaults && Object.hasOwn(AEROTECH_ADJUSTABLE_DELAY_SETTINGS, motor.designation)
        ? AEROTECH_ADJUSTABLE_DELAY_SETTINGS[motor.designation] : undefined;
      return { kind: 'adjustable', ...listed, ...(adjustment ? { adjustmentSettings: adjustment.settings } : {}),
        source: adjustment?.source ?? (motor.delayAdjustable === true ? 'ThrustCurve' : 'AeroTech RMS') };
    }
  } else if (motor.delayAdjustable === true) {
    return { kind: 'adjustable', ...listed, source: 'ThrustCurve' };
  } else {
    const checked = motor.manufacturerAbbrev === 'Quest' && (motor.type === undefined || motor.type === 'SU')
      && Object.hasOwn(QUEST_FIXED_DELAY_POLICY, motor.designation) ? QUEST_FIXED_DELAY_POLICY[motor.designation] : undefined;
    if (checked) {
      const { kind, soldDelays, plugged, pluggedName, source } = checked;
      return { kind, soldDelays: [...soldDelays], plugged, ...(pluggedName ? { pluggedName } : {}), source };
    }
    if (motor.type === 'SU' && options.length) return { kind: 'fixed', ...listed, source: 'ThrustCurve' };
  }
  return { kind: 'unknown', ...listed };
}
