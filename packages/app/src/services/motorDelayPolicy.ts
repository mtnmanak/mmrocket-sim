import { AEROTECH_DELAY_POLICY, AEROTECH_DMS_WITH_SIX_SECOND_MINIMUM } from '../../scripts/aerotech-delay-policy.mjs';
import type { TcMotor } from './thrustcurve.js';
import { parseDecimal } from './xmlUtil.js';

const PLUGGED_DELAY_CODE = 90;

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

export type DelayPolicyMotor = Pick<TcMotor, 'designation'> &
  Partial<Pick<TcMotor, 'manufacturerAbbrev' | 'delayAdjustable' | 'delays' | 'diameter' | 'motorId'>> & { type?: string };

export interface DelayPolicy {
  kind: 'fixed' | 'adjustable' | 'unknown';
  soldDelays: number[];
  plugged: boolean;
  pluggedName?: string;
  source?: string;
}

export type DelayConstraint =
  | { kind: 'fixed'; soldDelays: number[] }
  | { kind: 'adjustable'; shippedDelay: number; minimumDelay?: number };

/** Only finite settings can take part in the ballistic target calculation. */
export function delayConstraint(motor: DelayPolicyMotor): DelayConstraint | undefined {
  const policy = delayPolicy(motor);
  if (policy.kind === 'fixed' && policy.soldDelays.length) return { kind: 'fixed', soldDelays: policy.soldDelays };
  if (policy.kind !== 'adjustable') return undefined;
  const suffix = /-(\d+(?:\.\d+)?)A$/i.exec(motor.designation);
  const shippedDelay = suffix ? Number(suffix[1]) : policy.soldDelays.at(-1);
  if (shippedDelay === undefined || !Number.isFinite(shippedDelay) || shippedDelay >= PLUGGED_DELAY_CODE) return undefined;
  // The general DMS instructions apply to these documented models. A bare
  // AeroTech SU type or a published list of delays does not establish a minimum.
  const model = motor.designation.replace(/-\d+(?:\.\d+)?A$/i, '');
  const documentedDms = AEROTECH_DMS_WITH_SIX_SECOND_MINIMUM.has(model)
    || AEROTECH_DMS_WITH_SIX_SECOND_MINIMUM.has(model.replace(/^HP-/, ''));
  const diameter = motor.diameter ?? 0;
  const minimumDelay = motor.manufacturerAbbrev === 'AeroTech' && motor.type === 'SU' && documentedDms
    && diameter >= 29 && diameter <= 54 && shippedDelay >= 6 ? 6 : undefined;
  return { kind: 'adjustable', shippedDelay, ...(minimumDelay === undefined ? {} : { minimumDelay }) };
}

/** The catalogue fields needed to interpret a mounted delay, including offline. */
export function motorDelayFacts(motor: DelayPolicyMotor): DelayPolicyMotor {
  const { designation, manufacturerAbbrev, delayAdjustable, delays, diameter, motorId, type } = motor;
  return { designation, manufacturerAbbrev, delayAdjustable, delays, diameter, motorId, type };
}

export function policyDelayOptions(motor: DelayPolicyMotor): number[] {
  const policy = delayPolicy(motor);
  return policy.kind === 'fixed' && policy.soldDelays.length
    ? [...policy.soldDelays, ...(policy.plugged ? [Infinity] : [])] : delayOptions(motor);
}

export function adjustableDelayRange(constraint?: DelayConstraint): string | undefined {
  if (constraint?.kind !== 'adjustable') return undefined;
  return constraint.minimumDelay === undefined ? `Shipped delay: ${constraint.shippedDelay} s`
    : `Allowed delay: ${constraint.minimumDelay} to ${constraint.shippedDelay} s`;
}

export function recommendedMotorDelay(optimum: number, constraint?: DelayConstraint): number {
  if (!constraint) return Math.max(0, Math.round(optimum));
  if (constraint.kind === 'adjustable') return Math.min(constraint.shippedDelay, Math.max(constraint.minimumDelay ?? 0, optimum));
  // Equally close settings use the later charge. Compare the raw target.
  return constraint.soldDelays.reduce((best, delay) => {
    const difference = Math.abs(delay - optimum) - Math.abs(best - optimum);
    return difference < 0 || (difference === 0 && delay > best) ? delay : best;
  });
}

export function delayPolicy(motor: DelayPolicyMotor): DelayPolicy {
  if (motor.manufacturerAbbrev === 'EX' || motor.motorId?.startsWith('ex:') || motor.type?.toLowerCase() === 'hybrid') {
    const options = delayOptions(motor);
    return { kind: 'unknown', soldDelays: options.filter(Number.isFinite), plugged: options.includes(Infinity) };
  }
  const checked = motor.manufacturerAbbrev === 'AeroTech' && Object.hasOwn(AEROTECH_DELAY_POLICY, motor.designation)
    ? AEROTECH_DELAY_POLICY[motor.designation] : undefined;
  if (checked) {
    const { kind, soldDelays, plugged, pluggedName, source } = checked;
    return { kind, soldDelays: [...soldDelays], plugged, ...(pluggedName ? { pluggedName } : {}), source };
  }
  const options = delayOptions(motor);
  // A fixed AeroTech single-use row can include historical delays in ThrustCurve.
  const needsReview = motor.manufacturerAbbrev === 'AeroTech' && motor.delayAdjustable === false
    && (motor.type === 'SU' || /\/L$/i.test(motor.designation));
  return {
    kind: motor.delayAdjustable === true ? 'adjustable' : motor.delayAdjustable === false ? 'fixed' : 'unknown',
    soldDelays: needsReview ? [] : options.filter(Number.isFinite),
    plugged: options.includes(Infinity),
    ...(typeof motor.delayAdjustable === 'boolean' ? { source: 'ThrustCurve' } : {}),
  };
}
