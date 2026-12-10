import { AEROTECH_DELAY_POLICY } from '../../scripts/aerotech-delay-policy.mjs';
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
  Partial<Pick<TcMotor, 'manufacturerAbbrev' | 'delayAdjustable' | 'delays'>> & { type?: string };

export interface DelayPolicy {
  kind: 'fixed' | 'adjustable' | 'unknown';
  soldDelays: number[];
  plugged: boolean;
  pluggedName?: string;
  source?: string;
}

export function delayPolicy(motor: DelayPolicyMotor): DelayPolicy {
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
