import type { OrkRocket } from '@online-openrocket/engine';
import { APP_HYBRID_BAND, type AeroProvenance } from './aeroProvenance.js';
import { fmtSi, type UnitSelection } from '../prefs/units.js';

const DEG = Math.PI / 180;
const TRUSTED_ANGLE_RAD = 20 * DEG;
const MAX_ANGLE_RAD = 28 * DEG;
// Midpoints catch a dip that recovers before the next 5° anchor.
const SEARCH_ANGLES_RAD = [0, 2.5, 5, 7.5, 10, 12.5, 15, 17.5, 20, 22.5, 25, 26.5, 28].map(d => d * DEG);
const ANGLE_TOLERANCE_RAD = 0.1 * DEG;

function limitAngle(radians: number, units?: UnitSelection): string {
  return units?.angle === 'rad' ? `${fmtSi('angle', 'rad', radians, 3)} rad` : `${fmtSi('angle', '°', radians, 0)}°`;
}

export function windReserveLimits(units?: UnitSelection): string {
  const trusted = limitAngle(TRUSTED_ANGLE_RAD, units);
  const limit = limitAngle(MAX_ANGLE_RAD, units);
  return `Trusted to ${trusted}, indicative to about ${limit}. Beyond ${limit} is beyond the model’s range.`;
}

export type WindReserveRocket = Pick<OrkRocket, 'aeroDiagnostics'>;
export interface WindReserveControl {
  signal: AbortSignal;
  isCurrent: () => boolean;
  yieldToUi: () => Promise<void>;
}

export type WindReserveScan = (control: WindReserveControl) => Promise<WindAngleReserve | undefined>;

interface ExitSample {
  angleRad: number; mach: number; cgM: number; diameterM: number; speedMs: number;
}

export interface WindAngleReserve {
  exitAngleRad: number;
  exitMach?: number;
  lastSampleAngleRad?: number;
  missingSamples?: true;
  zeroBracketRad?: [number, number];
  marginCal: number | null;
  zeroAngleRad: number | null;
  zeroCrosswindMs: number | null;
  zeroStatus: 'crossing' | 'beyond' | 'already-nonpositive' | 'bracketed' | 'cp-gap' | 'unavailable' | 'does-not-apply';
}

export function validWindAngleReserve(reserve: WindAngleReserve | undefined): boolean {
  const inRange = (angle: number) => Number.isFinite(angle) && angle >= 0 && angle <= MAX_ANGLE_RAD;
  const bracket = reserve?.zeroBracketRad;
  return !!reserve && Number.isFinite(reserve.exitAngleRad) && reserve.exitAngleRad >= 0
    && (reserve.exitMach === undefined || Number.isFinite(reserve.exitMach) && reserve.exitMach >= 0)
    && (reserve.lastSampleAngleRad === undefined || inRange(reserve.lastSampleAngleRad))
    && (reserve.missingSamples === undefined || reserve.missingSamples === true)
    && (reserve.zeroStatus === 'bracketed' || reserve.zeroStatus === 'cp-gap'
      ? Array.isArray(bracket) && bracket.length === 2 && bracket.every(inRange) && bracket[0] < bracket[1]
      : bracket === undefined)
    && (reserve.marginCal === null || (inRange(reserve.exitAngleRad) && Number.isFinite(reserve.marginCal)))
    && (reserve.zeroAngleRad === null || inRange(reserve.zeroAngleRad))
    && (reserve.zeroCrosswindMs === null || Number.isFinite(reserve.zeroCrosswindMs) && reserve.zeroCrosswindMs >= 0)
    && (reserve.zeroStatus === 'crossing' ? reserve.zeroAngleRad !== null && reserve.zeroCrosswindMs !== null
      : ['beyond', 'already-nonpositive', 'bracketed', 'cp-gap', 'unavailable', 'does-not-apply'].includes(reserve.zeroStatus)
        && reserve.zeroAngleRad === null && reserve.zeroCrosswindMs === null);
}

// Each suspension is immediately before the next kernel call. The App yields
// for a paint here, while full-series headless callers can drain the same scan.
function* windReserveSearch(rocket: WindReserveRocket, sample: ExitSample): Generator<void, WindAngleReserve> {
  const { angleRad, mach, cgM, diameterM, speedMs } = sample;
  const reserve: WindAngleReserve = {
    exitAngleRad: angleRad, exitMach: mach, marginCal: null, zeroAngleRad: null, zeroCrosswindMs: null, zeroStatus: 'unavailable',
  };
  let sampled = false;
  let sampledExit = false;
  function* marginAt(angle: number): Generator<void, number | null> {
    if (sampled) yield;
    sampled = true;
    const [cp, , , weight] = rocket.aeroDiagnostics(mach, angle).worstCP;
    const cal = cp === null || weight === null || !(weight > 1e-8) ? NaN : (cp - cgM) / diameterM;
    const margin = Number.isFinite(cal) ? cal : null;
    if (angle === angleRad) {
      sampledExit = true;
      reserve.marginCal = margin;
    }
    return margin;
  }
  const crossing = (angle: number) => {
    reserve.zeroAngleRad = angle;
    reserve.zeroCrosswindMs = speedMs * Math.tan(angle);
    reserve.zeroStatus = 'crossing';
  };

  try {
    const angles = angleRad <= MAX_ANGLE_RAD
      ? [...new Set([...SEARCH_ANGLES_RAD, angleRad])].sort((a, b) => a - b)
      : SEARCH_ANGLES_RAD;
    let previousPositive: number | undefined;
    let gap = false;
    for (const angle of angles) {
      const margin = yield* marginAt(angle);
      if (margin === null) {
        reserve.missingSamples = true;
        gap = true;
        continue;
      }
      if (margin > 0) {
        previousPositive = angle;
        gap = false;
        continue;
      }
      if (previousPositive === undefined) {
        reserve.lastSampleAngleRad = angle;
        reserve.zeroStatus = 'already-nonpositive';
      } else if (margin === 0) {
        crossing(angle);
      } else if (gap) {
        reserve.zeroBracketRad = [previousPositive, angle];
        reserve.zeroStatus = 'cp-gap';
      } else {
        let lo = previousPositive;
        let hi = angle;
        while (hi - lo > ANGLE_TOLERANCE_RAD) {
          const mid = (lo + hi) / 2;
          const value = yield* marginAt(mid);
          if (value === null) {
            reserve.zeroBracketRad = [lo, hi];
            reserve.zeroStatus = 'bracketed';
            break;
          }
          if (value === 0) {
            crossing(mid);
            break;
          }
          if (value > 0) lo = mid;
          else hi = mid;
        }
        if (reserve.zeroStatus === 'unavailable') crossing((lo + hi) / 2);
      }
      break;
    }
    if (reserve.zeroStatus === 'unavailable' && previousPositive !== undefined) {
      reserve.zeroStatus = 'beyond';
      reserve.lastSampleAngleRad = previousPositive;
    }
    if (!sampledExit && angleRad <= MAX_ANGLE_RAD) yield* marginAt(angleRad);
  } catch {
    // Diagnostics are optional report data. The completed flight still stands.
  }
  return reserve;
}

export function scanWindAngleReserve(rocket: WindReserveRocket, sample: ExitSample): WindAngleReserve {
  const search = windReserveSearch(rocket, sample);
  let step = search.next();
  while (!step.done) step = search.next();
  return step.value;
}

export async function scanWindAngleReserveAsync(rocket: WindReserveRocket, sample: ExitSample,
  { signal, isCurrent, yieldToUi }: WindReserveControl): Promise<WindAngleReserve | undefined> {
  const search = windReserveSearch(rocket, sample);
  while (!signal.aborted && isCurrent()) {
    const step = search.next();
    if (step.done) return step.value;
    await yieldToUi();
  }
  return undefined;
}

type WindReserveRun = AeroProvenance & { windAngleReserve?: WindAngleReserve };

export function windReserveUsesKbf(run: WindReserveRun): boolean {
  if (run.aeroModel === 'hybrid') {
    const mach = run.windAngleReserve?.exitMach;
    return mach !== undefined && mach < (run.hybridBand ?? APP_HYBRID_BAND)[1];
  }
  return run.aeroModel === 'classic' && run.rogersKbf === true;
}

export function windReserveHelp(rogersKbf: boolean, run?: WindReserveRun, units?: UnitSelection): string {
  const trusted = limitAngle(TRUSTED_ANGLE_RAD, units);
  const help = `${windReserveLimits(units)} The estimate uses the most-forward center of pressure over all roll angles, the loaded center of gravity and Mach at guide exit. The equivalent crosswind is perpendicular to the guide at the flown exit speed. Gusts and wind along the guide change the angle. The center-of-pressure calculation changes above ${trusted}.`;
  const supersonic = run?.aeroModel === 'supersonic' || run?.aeroModel === 'auto-supersonic'
    || (run?.aeroModel === 'hybrid' && (run.windAngleReserve?.exitMach ?? -Infinity) >= (run.hybridBand ?? APP_HYBRID_BAND)[1]);
  if (supersonic) {
    // Dec21:BX-5: alpha-kernel.mjs fixture (Galejs, Peak of Flight 470) against
    // Dahlquist Fig. 1, Mach 0.05 in the model, at 9.9° and 17.2°.
    return help + ' Supersonic showed about 0.10 to 0.18 caliber more margin than Dahlquist’s low-speed tunnel measurements on the Alpha II fixture (Mach 0.05). Allow for possible overestimation at guide exit.';
  }
  return help + ` Dahlquist’s hobby-scale wind-tunnel data put the Classic estimate within about ±0.15 caliber through ${trusted} on rockets of ordinary proportions.`
    + (rogersKbf ? ' Allow 0.3 caliber under Rogers Kbf. On the one fixture checked, its zero-angle center of pressure sat about 0.14 caliber farther aft and it showed 0.2 to 0.3 caliber more margin than the rocket had.' : '');
}

export function windReserveText(reserve: WindAngleReserve, units: UnitSelection): string {
  const angle = (radians: number) => units.angle === 'rad' ? `${fmtSi('angle', 'rad', radians, 3)} rad`
    : `${(radians / DEG).toFixed(1)}°`;
  if (reserve.zeroStatus === 'does-not-apply') return 'Wind-angle reserve does not apply.';
  const margin = reserve.exitAngleRad > MAX_ANGLE_RAD ? 'margin beyond the model’s range'
    : reserve.marginCal === null ? 'margin unavailable' : `${reserve.marginCal.toFixed(2)} cal remaining`;
  const zero = reserve.zeroAngleRad !== null && reserve.zeroCrosswindMs !== null
    ? `zero margin at ${angle(reserve.zeroAngleRad)} (equivalent crosswind ${fmtSi('windspeed', units.windspeed, reserve.zeroCrosswindMs, 1)} ${units.windspeed})`
    : reserve.zeroBracketRad ? (reserve.zeroStatus === 'cp-gap' ? 'zero margin not determined' : 'zero')
      + ` between ${angle(reserve.zeroBracketRad[0])} and ${angle(reserve.zeroBracketRad[1])}`
      + (reserve.zeroStatus === 'cp-gap' ? ' (no centre of pressure there)' : '')
    : reserve.zeroStatus === 'beyond' ? `no zero margin found through ${angle(reserve.lastSampleAngleRad ?? MAX_ANGLE_RAD)}`
      + (reserve.missingSamples ? ' (some angles had no value)' : '')
    : reserve.zeroStatus === 'already-nonpositive' ? `margin already non-positive at ${angle(reserve.lastSampleAngleRad ?? 0)}`
    : 'zero-margin angle unavailable';
  return `Wind-angle reserve at guide exit · ${angle(reserve.exitAngleRad)} angle of attack · ${margin} · ${zero}.`;
}
