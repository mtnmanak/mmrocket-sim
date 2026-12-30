import type { FlightResult } from '@online-openrocket/engine';
import type { LaunchConditions } from './launchConditions.js';
import { noticeQuantity, noticeEqual, fmtSi } from '../prefs/units.js';
import { formatCustomSafetySpeed } from './safetyLimits.js';
import { abortBeforeLanding, branchLandings } from './flightAdvisories.js';

/** On-guide speed segments, retained for editable batch criteria. */
export interface RailProfile {
  /** [initial speed m/s, final speed m/s, initial travel m, final travel m]. */
  segments: [number, number, number, number][];
  /** Segments clipped to newly reached travel by the first-passage producer. */
  firstPassage?: true;
  railM: number;
  /** Exact flown end in travel coordinates. Older profiles stored only the offset. */
  guideM?: number;
  /** Null when the effective guide was clamped to zero: the offset is unknown. */
  offsetM: number | null;
  allowance: boolean;
  /** The kernel's flown guide decision; absent on older saved profiles. */
  guideKind?: FlightResult['launchGuideReason'];
  thrustEnded: boolean;
  /** The run ended early before it covered the available guided travel. */
  stoppedEarly?: true;
}

export type RailNeeded =
  | { status: 'reached'; travelM: number; railM: number }
  | { status: 'not-reached'; railM: number }
  | { status: 'undetermined'; railM: number; stoppedEarly?: true }
  | { status: 'thrust-ended'; railM: number };

/**
 * exp3/model.ts and exp3/REPORT.md (2026-10-02): estimate the shortest
 * guide by inverting speed versus distance at first passage of each travel;
 * distance = hypot(Pl, altitude). No extrapolation and no extra simulation.
 * OrkEngine.java's launchGuide call reports effectiveLaunchRodLength;
 * physical rail = travel + (entered rail - effective length). A zero
 * effective length has a clamped/unknown offset, so cannot supply a number.
 */
export function railProfileFromFlight(result: FlightResult, launch: LaunchConditions,
  expectedMounts?: readonly string[] | null): RailProfile | undefined {
  const railM = launch.launchRodLengthM;
  const guideM = result.effectiveLaunchRodLength;
  if (!Number.isFinite(railM) || guideM == null || !Number.isFinite(guideM)
    || guideM < 0 || guideM > railM) return undefined;
  const branches = [result, ...(result.branches ?? [])];
  const landings = branchLandings(branches);
  if (branches.some(b => abortBeforeLanding(b.events, landings.get(b)?.time))) return undefined;
  if (guideM === 0) return { segments: [], firstPassage: true, railM, offsetM: null,
    allowance: launch.launchGuideAllowance !== false, guideKind: result.launchGuideReason, thrustEnded: false };
  const s = result.series;
  const rod = result.events.find((e) => e.type === 'LAUNCHROD')?.time ?? Infinity;
  const apogee = result.events.find((e) => e.type === 'APOGEE')?.time ?? Infinity;
  const segments: RailProfile['segments'] = [];
  let highWaterM = 0;
  let lastOnGuide = 0;
  for (let i = 1; i < s.time.length; i++) {
    const t0 = s.time[i - 1]!, t1 = s.time[i]!;
    if (t1 > rod) break; // never use a free-flight sample
    const h0 = s.altitude[i - 1]!, h1 = s.altitude[i]!;
    const v0 = s.velocity[i - 1]!, v1 = s.velocity[i]!;
    const p0 = s['Pl']?.[i - 1] ?? 0, p1 = s['Pl']?.[i] ?? 0;
    // Missing samples/gaps cannot establish a FIRST crossing or non-reachability.
    if (![t0, t1, h0, h1, v0, v1, p0, p1].every(Number.isFinite)
      || t1 <= t0 || t1 - t0 > Math.max(launch.timeStepS ?? 0.05, 0.001) + 1e-12) return undefined;
    const d0 = Math.hypot(p0, h0), d1 = Math.hypot(p1, h1);
    if (d0 >= guideM) break;
    lastOnGuide = d1 > guideM && d1 > d0 ? t0 + (guideM - d0) / (d1 - d0) * (t1 - t0) : t1;
    // Even a skipped step can reach travel where a shorter guide would release.
    const startM = Math.max(d0, highWaterM);
    const endM = Math.min(d1, guideM);
    highWaterM = Math.max(startM, endM);
    // Confinement can continue past apogee until burnout. Only ascending
    // steps through apogee contribute to the crossing search.
    if (t1 > apogee || h1 <= h0 || endM <= startM) continue;
    // A level or slowing step outside a clipped rebound can be skipped if
    // the previous segment already reached its fastest speed at earlier travel.
    const previous = segments.at(-1);
    if (v1 <= v0 && startM === d0 && previous && v0 <= previous[1]) continue;
    // Interpolate speed at both ends of the newly covered part of the guide.
    const startSpeed = v0 + (startM - d0) / (d1 - d0) * (v1 - v0);
    const endSpeed = v0 + (endM - d0) / (d1 - d0) * (v1 - v0);
    segments.push([startSpeed, endSpeed, startM, endM]);
  }
  if (lastOnGuide === 0) return undefined;
  const burnouts = result.events.filter((e) => e.type === 'BURNOUT');
  const lastBurnout = burnouts.length ? Math.max(...burnouts.map((e) => e.time)) : Infinity;
  // A time limit can cut off the run before the end of the guide or a later ignition.
  const stoppedEarly = rod === Infinity && highWaterM < guideM
    && result.events.some(e => e.type === 'SIMULATION_END')
    && !result.events.some(e => e.type === 'GROUND_HIT');
  // Undefined means no second possible mount is known. Null means there could
  // be one, but the loadout does not identify it.
  const allBurned = expectedMounts === undefined || (expectedMounts !== null && expectedMounts.length > 0
    && expectedMounts.every(id => burnouts.some(e => e.motorMountId === id
      || (expectedMounts.length === 1 && !e.motorMountId))));
  // A first burnout alone is insufficient for a cluster or staged flight.
  // Only a completed final burn observed while guided establishes this limit.
  const thrustEnded = lastBurnout <= lastOnGuide && s.time.some((t) => t > lastBurnout)
    && s.thrust.every((v, i) => s.time[i]! <= lastBurnout || (Number.isFinite(v) && v <= 0))
    && !result.events.some((e) => e.type === 'IGNITION' && e.time > lastBurnout)
    && (!stoppedEarly || allBurned);
  return { segments, firstPassage: true, railM, guideM, offsetM: launch.launchGuideAllowance === false ? 0 : railM - guideM,
    ...(stoppedEarly ? { stoppedEarly: true } : {}),
    allowance: launch.launchGuideAllowance !== false, guideKind: result.launchGuideReason, thrustEnded };
}

export function railNeeded(profile: RailProfile | undefined, threshold: number): RailNeeded | undefined {
  // Saved runs predate this field; malformed persisted data is not a measurement.
  if (!profile || !Array.isArray(profile.segments) || !Number.isFinite(threshold) || threshold < 0
    || !Number.isFinite(profile.railM) || profile.railM < 0
    // Dec21:S7b-9 and Dec21:S7b-b11: validate saved flags before reading them.
    || ('thrustEnded' in profile && typeof profile.thrustEnded !== 'boolean')
    || typeof profile.allowance !== 'boolean'
    || ('stoppedEarly' in profile && profile.stoppedEarly !== true)) return undefined;
  const { offsetM, railM, segments, guideM: recordedGuideM, firstPassage } = profile;
  if ('firstPassage' in profile && firstPassage !== true) return undefined;
  if (offsetM === null) return segments.length === 0 ? { status: 'undetermined', railM } : undefined;
  // A nonzero offset exists only with the allowance on.
  if (!Number.isFinite(offsetM) || offsetM < 0 || offsetM > railM
    || (profile.allowance !== true && offsetM !== 0)) return undefined;
  // Reconstruct the guide end for older profiles. Subtraction can round, so
  // use the same end as the producer whenever the profile recorded it; for an
  // older profile, its last clipped endpoint is the guide end when it lies
  // past the reconstruction and reproduces the stored offset exactly, which is
  // how the producer derived that offset (offsetM = railM - guideM).
  let guideM = recordedGuideM === undefined ? railM - offsetM : recordedGuideM;
  if (recordedGuideM === undefined && segments.length > 0) {
    const last = segments[segments.length - 1];
    const lastEnd = Array.isArray(last) ? last[3] : undefined;
    if (typeof lastEnd === 'number' && lastEnd > guideM && railM - lastEnd === offsetM) guideM = lastEnd;
  }
  // Zero guided travel is recorded as offsetM: null, never as a guide of 0.
  if (!Number.isFinite(guideM) || guideM <= 0) return undefined;
  if (recordedGuideM !== undefined && railM - guideM !== offsetM) return undefined;
  // Validate the whole profile, including segments after an apparent crossing.
  let previousEnd = 0;
  for (const segment of segments) {
    if (!Array.isArray(segment) || segment.length !== 4) return undefined;
    const [v0, v1, d0, d1] = segment;
    if (![v0, v1, d0, d1].every(Number.isFinite) || v0 < 0 || v1 < 0 || (!firstPassage && v1 < v0)
      || d0 < previousEnd || d1 <= d0 || d0 >= guideM) return undefined;
    if (d1 > guideM && !noticeEqual(d1, guideM)) return undefined;
    previousEnd = d1;
  }
  if (threshold === 0) return { status: 'reached', travelM: 0, railM: offsetM };
  for (const [v0, v1, d0, d1] of segments) {
    const startsAtTarget = noticeEqual(v0, threshold);
    // Only first-passage profiles establish that a rebound begins at new travel.
    if (firstPassage && (v0 >= threshold || startsAtTarget)) {
      return { status: 'reached', travelM: d0, railM: d0 + offsetM };
    }
    if ((v0 < threshold || startsAtTarget) && (v1 >= threshold || noticeEqual(v1, threshold))) {
      const travelM = startsAtTarget ? d0 : d0 + Math.min(1, (threshold - v0) / (v1 - v0)) * (d1 - d0);
      return { status: 'reached', travelM, railM: travelM + offsetM };
    }
  }
  if (profile.thrustEnded) return { status: 'thrust-ended', railM };
  if (profile.stoppedEarly) return { status: 'undetermined', railM, stoppedEarly: true };
  return { status: 'not-reached', railM };
}

const STOPPED_EARLY = 'Cannot be determined: run stopped early on the guide';

export function railNeededCell(profile: RailProfile | undefined, threshold: number, lengthUnit: string,
  measure: 'rail' | 'travel' = 'rail', speedLabel?: string): string {
  return railNeededResultCell(railNeeded(profile, threshold), profile, lengthUnit, measure, speedLabel);
}

export function railNeededResultCell(needed: RailNeeded | undefined, profile: RailProfile | undefined,
  lengthUnit: string, measure: 'rail' | 'travel' = 'rail', speedLabel?: string): string {
  if (!needed) return '';
  if (needed.status === 'undetermined') return needed.stoppedEarly ? STOPPED_EARLY : 'Cannot be determined: no guided travel';
  if (needed.status === 'reached') return fmtSi('length', lengthUnit, measure === 'travel' ? needed.travelM : needed.railM, 1);
  const target = speedLabel ? ` ${speedLabel}` : '';
  const limitM = measure === 'travel' ? availableTravel(profile!) : needed.railM;
  return needed.status === 'thrust-ended' ? `Cannot reach${target}: thrust ended`
    : `${speedLabel ? `${speedLabel} not reached` : 'Not reached'} within ${noticeQuantity('length', limitM, lengthUnit)}`;
}

export function railNeededHeader(threshold: number, velocityUnit: string, lengthUnit: string,
  measure: 'rail' | 'travel' = 'rail', speedLabel = `${fmtSi('velocity', velocityUnit, threshold)} ${velocityUnit}`): string {
  return `${measure === 'travel' ? 'Travel' : 'Rail'} for ${speedLabel} (${lengthUnit})`;
}

export function batchRodExitSpeedLabel(threshold: number, unit: string, bothUnits = false): string {
  const speed = formatCustomSafetySpeed(threshold, unit);
  const counterpartStart = speed.indexOf(' (');
  const primary = speed.slice(0, counterpartStart);
  const legacy = fmtSi('velocity', unit, threshold);
  // Keep existing header typography where it quotes the same value.
  const label = Number(legacy) === Number(primary.split(' ', 1)[0]) ? `${legacy} ${unit}` : primary;
  return bothUnits ? label + speed.slice(counterpartStart) : label;
}

function availableTravel(profile: RailProfile): number {
  return profile.offsetM === null ? 0 : profile.guideM ?? (profile.railM - profile.offsetM);
}

export function railNeededLine(profile: RailProfile | undefined, threshold: number, lengthUnit: string, velocityUnit: string,
  legacyGuideKind?: FlightResult['launchGuideReason'], speedLabel?: string): string | null {
  const needed = railNeeded(profile, threshold);
  if (!needed || !profile) return null;
  const speed = speedLabel ?? noticeQuantity('velocity', threshold, velocityUnit);
  if (needed.status === 'undetermined' && needed.stoppedEarly) {
    return `Required travel for ${speed} cannot be determined: the run stopped early on the guide.`;
  }
  const length = (m: number, parenthesized = false) => noticeQuantity('length', m, lengthUnit, { parenthesized });
  const kind = profile.allowance ? profile.guideKind ?? legacyGuideKind : 'off';
  const rocketTravel = kind === 'off' || kind === 'none' || kind === 'single-button';
  const buttons = kind === 'buttons' || kind === 'mixed-buttons';
  const lug = kind === 'lug' || kind === 'mixed-lug';
  const launcher = lug ? 'rod' : 'rail';
  // SimulationStatus.buttonGuidePosition / secondStation selects the aft edge
  // of the second-from-aft station on the chosen rail line, not among all buttons.
  const point = buttons ? 'the bottom edge of the second rail button up from the tail on the line the rail runs through (the upper button on a two-button rocket)'
    : lug ? 'the bottom of the lowest launch lug' : 'the guide point recorded for this flight';
  const reference = rocketTravel ? 'of travel of the rocket itself' : `of travel, measured from ${point}`;
  const pad = kind === 'single-button' ? 'A single button station cannot hold the rocket straight.' : rocketTravel
    ? `${kind === 'off' ? 'Guide-position allowance is off.' : 'No launch guide is fitted.'}`
      + (needed.status === 'undetermined' ? '' : ' The rail figure equals the travel of the rocket itself.')
    : `At the pad, measure the usable ${launcher} from ${buttons ? 'that button edge' : lug ? 'that lug edge' : 'that guide point'} to the end of the ${launcher}.`
      + (kind === 'mixed-lug' || kind === 'mixed-buttons' ? ` With both lugs and buttons fitted, the app used the shorter travel (${lug ? 'lug' : 'buttons'}).` : '')
      + (!kind ? ' This older run did not record the guide kind; re-launch to identify the measuring point.' : '');
  if (needed.status === 'thrust-ended') return `Cannot reach ${speed}: thrust ended before reaching that speed on a first pass while still guided. `
    + `The simulated limit was ${length(availableTravel(profile))} ${reference} (${length(profile.railM, true)} of ${launcher} if the tail sits at the bottom of the ${launcher}). ${pad}`;
  // A zero effective length cannot reveal the guide-to-tail offset. In
  // particular a single station provides no guided crossing to measure.
  if (needed.status === 'undetermined') return `Did not reach ${speed}: the simulation provided no guided travel${rocketTravel ? '' : ` (measured from ${point})`} on the entered ${length(profile.railM)} ${launcher}. `
    + `No required travel or ${launcher} length can be determined. ${pad}`;
  if (needed.status === 'not-reached') {
    return `Did not reach ${speed} on a first pass within ${length(availableTravel(profile))} ${reference} `
      + `(${length(needed.railM, true)} of ${launcher} if the tail sits at the bottom of the ${launcher}); a longer ${launcher} has not been simulated. ${pad}`;
  }
  return `Reaches ${speed} after ${length(needed.travelM)} ${reference} `
    + `(${length(needed.railM, true)} of ${launcher} if the tail sits at the bottom of the ${launcher}). ${pad}`;
}
