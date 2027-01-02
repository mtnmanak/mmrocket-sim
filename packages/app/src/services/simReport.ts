import { knownNoteType, type NoteType } from './noteTypes.js';
import { noteField, noteText } from './noteField.js';
import { nameIncludesMotorDelay } from './designationText.js';
import { displayedMountMotor, flownLoadoutText, mountNamesOf, runMotorName, hasLegacyLaunchPeers, launchMountCountsMatch, recordedExManufacturer, recordedScalarIgnition, validBatchMounts } from './batchLoadout.js';
import { NO_LIFTOFF_ABORT_DETAIL } from './guideExitValues.js';
import { scanWindAngleReserve, scanWindAngleReserveAsync, type WindAngleReserve, type WindReserveRocket, type WindReserveScan } from './windAngleReserve.js';
import { noticeEqual, INITIAL_UNITS, noticeNumber, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import { DEFAULT_SAFETY_LIMITS, effectiveSafetyLimits, formatCustomSafetySpeed, formatSafetyLimit, formatSafetySpeedBand, invalidRecordedSafetyLimits, meetsRodExitMinimum, normalizeSafetyLimits, recordedSafetyLimits, SAFETY_LIMIT_FIELDS, SAFETY_LIMIT_KEYS, safetyLimitsText, type SafetyLimitKey, type SafetyLimits } from './safetyLimits.js';
import type { RecordedFlightOverride } from './flightOverrideSummary.js';
import { shroudWarningFilter } from './shroudWarnings.js';
import { stageMotorInfo as motorInfoOf } from './flightPipeline.js';
import { surfaceRoughnessOf } from '../tree/schema.js';
import { flownInstanceCount, flownRecoveryDevices, hasIgnitionSourceStage, kernelStageIdByNode, motorMountPaths, motorMounts, mountMotorCount, stageRecoveryById, stages, type FlownRecoveryDevice } from '../tree/treeModel.js';
import { lineInstanceCount } from '../tree/counts.js';
import { numOrNull, num } from '../tree/nodeNum.js';
// Reports and live alerts share the Mach policy (audit 2026-10-11, S7a-7).
import { MACH_AUTO_THRESHOLD, MACH_BARROWMAN_MARGIN_THRESHOLD } from './machProbe.js';
import { readableWarning, storedWarnings } from './storedWarnings.js';
import { warningAckOf } from './simWarnings.js';
import { ackSubject, validAckKey, type AckKey } from './warningAck.js';
import { APP_HYBRID_BAND, validHybridBand, type AeroProvenance } from './aeroProvenance.js';
import { recommendedMotorDelay } from './motorDelayPolicy.js';
import { mountedDelayEntry } from './motorLabels.js';
import { canReplayDelays, delayMountsOf, delayRecommendation, mountedDelaySelection, resolutionMatchesPolicy, validDelayResolution, type DelayMount, type DelayResolution, type StoredDelay } from './autoDelaySolver.js';
import { installedMounts } from './flightRunner.js';
import { railProfileFromFlight, type RailProfile } from './railNeeded.js';
import { profileSurface, type WindProfileConditions } from './windProfile.js';
import type { ComponentNode, EngineWarning, FlightEvent, FlightResult, FlightSeries, MotorSpec, NozzleImpulses, NozzleTermOptions, RocketTree, StaticInfo } from '@online-openrocket/engine';
import { boosterBranches, DEFAULT_TIME_STEP_S } from '@online-openrocket/engine';
import { DEFAULT_MAX_FLIGHT_TIME_S, flownMaxFlightTimeS, flownGeodeticMethod, flownRodAimDeg, type LaunchConditions } from './launchConditions.js';
import type { MountMotor } from '../model/design.js';
import { runExportContext, type RunExportContext } from './runExportContext.js';
import type { WeatherSnapshot } from './weatherSnapshot.js';
import { motorIdentity } from './hardwareMass.js';
import { displayDesignation, type MotorDbEntry } from './motorDb.js';
import { flightWarningCode, formatWarningText, staticWarningKey, staticWarningTier, warningTier, withNoRecoveryDescent } from './simWarnings.js';
import { motorFitWarnings } from './motorFitWarnings.js';
import { asymmetricThrustWarnings } from './asymmetricThrust.js';
import { AERO_NAME, aeroOptionLabel } from '../prefs/aeroChoice.js';
import { densityAltitudeM, padFieldsAsFlown, usesGeopotentialIsa, type AtmosphereModel } from './atmosphere.js';
import { hasNoMotorsFiredAbort, knownIgnitionEvent, knownUnlitIgnition } from './ignitionEvent.js';
import { flightLoads, type FlightLoads } from './flightLoads.js';
import { affectsRollInertia, hasFlatFinCant, hasFlatFins, hasRecoveryRadialOffset, hasRollForcing, isCordOfDefaultPack, rollDampingRunReached } from './revisionInertia.js';
import { affectsBurningNozzles, affectsNozzleFade, affectsPodsOnlyBase, affectsStrapOnNozzle } from './revisionNozzle.js';
import { affectsSupersonicBoatTail, boatTailRunReached, usesSupersonicBoatTail } from './revisionBoatTail.js';
import { tumbleGateReachedStaging, tumbleGateRunReached, type TumbleRunEvidence } from './revisionTumble.js';
import { completedRecoveryEvents, type RecoveryEvent } from './recoveryMass.js';
import { BURNOUT_CUTOFF, abortBeforeLanding, branchLandings, flightLimitAdvice, groundWindAdvice, ignitionCutOffBySeparation, peakAirspeed, pluggedChargeFlightAdvice, zeroDelayRecoveryAdvice } from './flightAdvisories.js';
import { normalizeFlightAdvisories, type FlightAdvisories } from '../prefs/flightAdvisories.js';
import { cachedCurveFallbackNote, type RepairedMotorSpec } from './thrustcurve.js';
import { BASE_DRAG_MARGIN_NOTE } from './baseDragImportNotes.js';
import { barometricApogee } from './barometricAltitude.js';
import { recordedPeak } from './flightPeak.js';
import { branchStages } from './branchStages.js';
import { ignitionEvidence, type FlownCurveReport } from './flownCurves.js';
import { ownEntry } from './ownEntry.js';

/** The catalogue ID comes from loaded metadata, never a delay identity or an EX library ID. */
function catalogueMotorId(id: string | undefined): string | undefined {
  return id && !id.startsWith('ex:') ? id : undefined;
}

export interface RunMountPath {
  mountPath: string;
  /** One-based combination group within the run. */
  group?: number;
}

export interface RunGroupDelay {
  group: number;
  mounts: { mountPath: string; delayS: StoredDelay | null; ignited?: boolean }[];
}

export interface BatchMountRecord {
  mountId: string;
  mountPath?: string;
  group?: number;
  mountName: string;
  role: 'candidate' | 'kept' | 'empty';
  motor: string | null;
  /** Imported maker as shown on reports. The recorded motor label stays exportable. */
  motorDisplayManufacturer?: string;
  /** Physical motors: cluster times enclosing pod multiplicity. */
  count: number;
  ignition?: 'never' | 'flight-stopped' | 'after-landing';
}

/**
 * Post-simulation report: every attribute the owner's flight-day workflow needs,
 * derived from the engine's summary/events/series (all SI). One SimRun is
 * one row in the stored-simulations table and one line in the CSV export.
 */

/** App-side metadata about the loaded motor (engine's MotorSpec has no mfr). */
export interface MotorMeta {
  /** Exit diameter stated for this motor in an OpenRocket design file (m). */
  statedNozzleExitM?: number;
  /** Catalogue evidence captured when this curve was loaded. */
  delayPolicyMotor?: import('./motorDelayPolicy.js').DelayPolicyMotor;
  label: string;
  manufacturer?: string;
  /** Delays the motor is actually sold/drilled with (s). */
  availableDelays?: number[];
  /** User asked for the auto-computed optimal delay. */
  autoDelay?: boolean;
  /** 'SU' | 'reload' | 'hybrid' (thrustcurve.org catalog). */
  type?: string;
  /** Propellant name (e.g. "Classic", "White Lightning"). */
  propellant?: string;
  /** Reload case (e.g. "Pro29-6GXL"); empty for single-use. */
  motorCase?: string;
  /** Installed motor copies in the population this report describes. */
  motorCount?: number;
  /**
   * Over 80 N average thrust or 160 Ns total impulse (isHighPower). Drives the
   * chuteless-booster warning only — it no longer decides ignition, which keys
   * off propellant. KEEP THIS FIELD whatever else changes: SimRuns stored in
   * localStorage carry it, and dropping it breaks older runs read back.
   */
  highPower?: boolean;
  /**
   * thrustcurve.org catalogue id, recorded so the published NOZZLE for this
   * motor can be looked up (services/nozzleDb.ts). Keyed on the id and not the
   * designation on purpose: designations repeat across manufacturers and across
   * a motor's own history, and the nozzle database is built against a dated
   * catalogue snapshot. Absent on an EX motor, which is the user's own file and
   * has no catalogue row — `exMotorId` carries that case.
   */
  motorId?: string;
  /**
   * EX-library motorId ("ex:" + slug), recorded when an EX motor is picked so
   * export resolves the EXACT imported entry. Two vendors' same-designation
   * curves coexist in the library, and a designation-only lookup wrote
   * whichever vendor happened to import first into the saved file.
   */
  exMotorId?: string;
  /**
   * Desktop-.ork motor identity, captured at import and written back verbatim
   * on export only while it still belongs to the loaded motor.
   * Never displayed — `manufacturer` above stays the thrustcurve
   * abbreviation the UI shows.
   */
  orkManufacturer?: string;
  cdx1SourceManufacturer?: string;
  cdx1SourceEngine?: string;
  /** Catalogue or matched EX row owning the file identity, before a substitution or explicit replacement. */
  orkMotorId?: string;
  /** Desktop <type> (single|reload|hybrid), verbatim from the file. */
  orkType?: string;
  /** Desktop motor <digest>, verbatim from the file. */
  orkDigest?: string;
}

/** Human label for the catalog motor type. */
export function motorTypeLabel(type: string | undefined): string {
  return type === 'SU' ? 'single-use'
    : type === 'reload' ? 'reload'
    : type === 'hybrid' ? 'hybrid'
    : type ?? '';
}

export const SAFETY = { ...DEFAULT_SAFETY_LIMITS, shortRocketLengthFraction: 0.1 } as const;

export type StabilityState = 'ok' | 'under' | 'short-ok' | 'over';

/** App-side screening inputs carried with the kernel's unmodified figures. */
export type DesignStaticInfo = StaticInfo & {
  warningTypes?: (NoteType | null)[];
  stabilityFloorCal?: number;
  hasPossibleBaseDragModel?: boolean;
  safetyLimits?: Partial<SafetyLimits>;
};

export function stabilityFloorCal(physicalLengthM: number | null, refDiameter: number, hasFins: boolean, hasLift: boolean, minimum: number = DEFAULT_SAFETY_LIMITS.minStaticMargin): number {
  if (!hasFins || !hasLift || physicalLengthM === null
    || !Number.isFinite(physicalLengthM) || physicalLengthM <= 0
    || !Number.isFinite(refDiameter) || refDiameter <= 0) return minimum;
  return Math.min(minimum, SAFETY.shortRocketLengthFraction * (physicalLengthM / refDiameter));
}
/**
 * Does this design generate any aerodynamic normal force at all?
 *
 * When it does not, the CP and the stability margin are ARTEFACTS rather than
 * answers. The kernel reports cp = 0 (the nose tip) and cna = 0, and the margin
 * is then (0 - cg)/d — a large negative number that looks like a violently
 * unstable rocket and is really "there was nothing to measure".
 *
 * Measured against the real kernel: a body tube with ONE fin and no nose cone
 * reports cp 0, cna 0, -5.449 cal; with two fins, -5.813. Add a third fin, or a
 * nose cone, and the numbers become real. It is not "no nose cone" as such —
 * fewer than three fins cancel in the measured plane, and a constant-diameter
 * tube contributes no normal force of its own — so the condition to test is the
 * force itself, not the shape of the parts list.
 *
 * This is a state a user passes THROUGH: a tube and a fin set exist before the
 * nose cone does. Printing a green ✓ and a plausible margin there would be the
 * dangerous kind of wrong; printing a huge negative one is merely the confusing
 * kind.
 */
export function hasAerodynamicForce(info: Pick<StaticInfo, 'cna' | 'cnaWorst'>): boolean {
  const cna = shownCna(info);
  return Number.isFinite(cna) && Math.abs(cna) > 1e-8;
}

/** A zero-mass loadout has no center of gravity, even if the kernel supplies a coordinate. */
export function hasLoadedCg(info: Pick<StaticInfo, 'mass' | 'cg'>): boolean {
  return info.mass > 0 && Number.isFinite(info.cg);
}

/**
 * WHICH CP THE APP SHOWS — the forward one, swept over all roll angles.
 *
 * `cp` / `cna` / `stabilityCalibers` are ONE plane, at theta = 0, and for
 * fewer than three fins or a single asymmetric appendage the answer depends on
 * how that part is CLOCKED: measured on this kernel, a one-finned rocket reads
 * -5.346 cal with the fin at 0 degrees and +1.696 cal at 90. Same rocket. The
 * swept figure is clocking-independent, is what desktop OpenRocket shows, and
 * is the one Chuck Rogers argues for — the forward CP is the one to watch.
 * Symmetric designs are unaffected: three and four fins measure identically
 * either way.
 *
 * The `??` is for StaticInfo objects built by hand in tests and for any payload
 * predating the field, NOT for persisted data — StaticInfo is never stored.
 */
export const shownCp = (info: Pick<StaticInfo, 'cp' | 'cpWorst'>): number =>
  info.cpWorst ?? info.cp;
const shownCna = (info: Pick<StaticInfo, 'cna' | 'cnaWorst'>): number =>
  info.cnaWorst ?? info.cna;
export const shownStability = (
  info: Pick<StaticInfo, 'stabilityCalibers' | 'stabilityCalibersWorst'>,
): number => info.stabilityCalibersWorst ?? info.stabilityCalibers;

export function normalizeStabilityFloor(floorCal: unknown, limits: SafetyLimits = DEFAULT_SAFETY_LIMITS): number {
  return typeof floorCal === 'number' && Number.isFinite(floorCal) && floorCal <= limits.minStaticMargin
    && (floorCal > 0 || floorCal === limits.minStaticMargin)
    ? floorCal : limits.minStaticMargin;
}

export function stabilityState(cal: number | null | undefined, floorCal?: number, limits: SafetyLimits = DEFAULT_SAFETY_LIMITS): StabilityState | null {
  if (cal == null || !Number.isFinite(cal)) return null;
  const floor = normalizeStabilityFloor(floorCal, limits);
  if (cal < floor) return 'under';
  if (cal < limits.minStaticMargin) return 'short-ok';
  if (cal > limits.maxStaticMargin) return 'over';
  return 'ok';
}

export function runStabilityState(run: Pick<SimRun, 'launchStaticMarginCal' | 'stabilityFloorCal' | 'importedSummary' | 'safetyLimits'>): StabilityState | null {
  const limits = recordedSafetyLimits(run.safetyLimits);
  if (run.importedSummary || limits.minStaticMargin === undefined || limits.maxStaticMargin === undefined) return null;
  return stabilityState(run.launchStaticMarginCal, run.stabilityFloorCal, effectiveSafetyLimits(limits));
}

export function isStabilityCaution(state: StabilityState | null): boolean {
  return state === 'short-ok' || state === 'over';
}

function fixedMargin(value: number, digits: number): string {
  return value.toFixed(digits).replace(/^-0(?=\.0+$)/, '0');
}

export function stabilityDisplay(cal: number, floorCal: number, state: StabilityState | null, limits: SafetyLimits = DEFAULT_SAFETY_LIMITS) {
  const boundary = state === 'under' ? floorCal
    : state === 'short-ok' ? limits.minStaticMargin
      : state === 'over' ? limits.maxStaticMargin : null;
  const digits = boundary !== null && fixedMargin(cal, 2) === fixedMargin(boundary, 2) ? 3 : 2;
  const value = fixedMargin(cal, digits);
  const relative = boundary === null || value !== fixedMargin(boundary, digits) ? null
    : state === 'under' ? (floorCal < limits.minStaticMargin ? 'just under its length floor' : 'just under its floor')
      : state === 'short-ok'
        ? (limits.minStaticMargin === DEFAULT_SAFETY_LIMITS.minStaticMargin ? 'just under 1 caliber' : 'just under your minimum static margin')
        : (limits.maxStaticMargin === DEFAULT_SAFETY_LIMITS.maxStaticMargin ? 'just above 3 calibers' : 'just above your maximum static margin');
  return { value, digits, relative };
}

function tinyLimitHidesComparison(measured: number, bound: string, direction: number): boolean {
  if (bound === '<0.001') return direction > 0 ? measured < 0.001 : direction < 0 && measured > 0;
  if (bound === '>-0.001') return direction < 0 ? measured > -0.001 : direction > 0 && measured < 0;
  return false;
}

function stabilityAdvisory(cal: number, floorCal: number, state: StabilityState | null, baseDrag: boolean, limits: SafetyLimits) {
  if (state === 'ok' || state === null) return null;
  const { value, digits, relative } = stabilityDisplay(cal, floorCal, state, limits);
  const margin = `Static margin ${relative ?? `${value} cal`}`;
  const baseDragNote = baseDrag ? ` Possible base-drag model. ${BASE_DRAG_MARGIN_NOTE}` : '';
  const key = state === 'over' ? 'maxStaticMargin' : 'minStaticMargin';
  if (limits[key] !== DEFAULT_SAFETY_LIMITS[key]) {
    const limit = formatSafetyLimit(key, limits[key], INITIAL_UNITS);
    const bound = `your ${limit} ${state === 'over' ? 'maximum' : 'minimum'} (the app's default is ${DEFAULT_SAFETY_LIMITS[key]} cal)`;
    const measured = `Static margin ${value} cal`;
    const shownBound = limit.split(' ', 1)[0]!;
    const atShownBound = Number(value) === Number(shownBound)
      || tinyLimitHidesComparison(Number(value), shownBound, Math.sign(cal - limits[key]));
    if (state === 'under') {
      const shortFloor = floorCal < limits.minStaticMargin;
      const floor = `the ${floorCal.toFixed(digits)} cal length floor`;
      const comparison = relative || atShownBound
        ? `Static margin just below ${shortFloor ? `${floor} and below ` : ''}${bound}`
        : `${measured} is below ${bound}${shortFloor ? `, below ${floor}` : ''}`;
      return { type: 'static-margin-under' as const, text: `${comparison}.${baseDragNote}`, level: 'warning' as const };
    }
    if (state === 'short-ok') {
      return { type: 'static-margin-short' as const, text: `${relative || atShownBound ? 'Static margin just below' : `${measured} is below`} ${bound} and meets the ${floorCal.toFixed(digits)} cal length floor. Check its speed off the launch guide and the wind.${baseDragNote}`, level: 'caution' as const };
    }
    return { type: 'static-margin-over' as const, text: `${relative || atShownBound ? 'Static margin just above' : `${measured} is above`} ${bound} (weathercocks readily).${baseDragNote}`, level: 'caution' as const };
  }
  if (state === 'under') {
    const floor = floorCal < limits.minStaticMargin && !relative ? ` (below the ${floorCal.toFixed(digits)} cal floor)` : '';
    return { type: 'static-margin-under' as const, text: `${margin} — under-stable${floor}.${baseDragNote}`, level: 'warning' as const };
  }
  if (state === 'short-ok') {
    const shownFloor = floorCal.toFixed(digits);
    const floor = shownFloor === limits.minStaticMargin.toFixed(digits) ? 'floor' : `${shownFloor} cal floor`;
    const verdict = relative ? margin : `${margin} — under 1 caliber`;
    return { type: 'static-margin-short' as const, text: `${verdict} and meets the ${floor} for a rocket this short (10 % of its length). Check its speed off the launch guide and the wind.${baseDragNote}`,
      level: 'caution' as const };
  }
  return { type: 'static-margin-over' as const, text: `${margin} — over-stable (weathercocks readily).${baseDragNote}`, level: 'caution' as const };
}

/** Keep the persisted verdict, legacy flag and existing stability advisory in agreement. */
export function reconcileRunStability(run: SimRun): void {
  normalizeRunCommentTypes(run);
  if (invalidRecordedSafetyLimits(run.safetyLimits).has('minStaticMargin')) return;
  const limits = effectiveSafetyLimits(run.safetyLimits);
  const floor = normalizeStabilityFloor(run.stabilityFloorCal, limits);
  if (run.stabilityFloorCal !== floor) delete run.stabilityFloorCal;
  const state = runStabilityState(run);
  if (run.staticMarginState !== undefined) run.staticMarginState = state;
  if (state !== null) run.staticMarginOk = state === 'ok' || state === 'short-ok';
  else if (run.importedSummary) run.staticMarginOk = null;

  if (typeof run.comments !== 'string') return;
  const comments = run.comments.split(COMMENT_SEP);
  const types = run.commentTypes;
  // Only the app's own advisory: a part named "Static margin" starts other warnings ("Static margin opens at…").
  const isStabilityComment = (text: string, index: number) => {
    const type = types?.[index];
    if (type) return type === 'static-margin-under' || type === 'static-margin-short' || type === 'static-margin-over';
    return /^Static margin (?:[+-]?\d[\d.]* cal\b|just (?:under|below|above)\b)/.test(text);
  };
  const first = comments.findIndex(isStabilityComment);
  if (first === -1) return;
  const advisory = run.launchStaticMarginCal == null ? null : stabilityAdvisory(run.launchStaticMarginCal,
    floor, state, comments.some((text, index) => isStabilityComment(text, index) && text.includes(BASE_DRAG_MARGIN_NOTE)), limits);
  const levels = Array.isArray(run.commentLevels) && commentLevelsAlign(run) ? run.commentLevels : undefined;
  const acks = commentAcksAlign(run) ? run.commentAcks : undefined;
  const checks = commentChecksOf(run);
  const kept = comments.flatMap((text, index) => {
    if (!isStabilityComment(text, index)) return [{ text, type: types?.[index] ?? null, level: levels?.[index] ?? null, ack: acks?.[index] ?? null, check: checks?.[index] ?? null }];
    return index === first && advisory ? [{ ...advisory, ack: null, check: 'minStaticMargin' as const }] : [];
  });
  run.comments = kept.map(comment => comment.text).join(COMMENT_SEP);
  if (types) run.commentTypes = kept.map(comment => comment.type);
  if (checks) run.commentChecks = kept.map(comment => comment.check);
  else delete run.commentChecks;
  if (acks) run.commentAcks = kept.map(comment => comment.ack);
  else delete run.commentAcks;
  if (levels || advisory) run.commentLevels = kept.map(comment => comment.level);
  // A misaligned legacy array must not line up by accident with the shortened list.
  else delete run.commentLevels;
}

export function stabilityLength(info: Pick<StaticInfo, 'length'> & { lengthAerodynamic?: number }): number {
  return info.lengthAerodynamic && info.lengthAerodynamic > 0 ? info.lengthAerodynamic : info.length;
}

/** Kernel-modeled span, including a measured zero. Older payloads omit it. */
export function aerodynamicLength(info: Pick<StaticInfo, 'length'> & { lengthAerodynamic?: number }): number | null {
  const length = Number.isFinite(info.lengthAerodynamic) ? info.lengthAerodynamic! : info.length;
  return Number.isFinite(length) && length >= 0 ? length : null;
}

/**
 * Static margin as a PERCENTAGE, desktop OpenRocket's PercentageOfLengthUnit:
 * (CP − CG) divided by the AERODYNAMIC length — the bounding span of the
 * aerodynamic components — not the all-components length. Older StaticInfo
 * payloads (a session autosaved before the field existed) fall back to
 * `length`, which is what the All-stats tile always used.
 */
export function stabilityPercent(info: Pick<StaticInfo, 'cp' | 'cg' | 'length'>
  & { lengthAerodynamic?: number; cpWorst?: number }): number | null {
  const ref = stabilityLength(info);
  if (!ref || !Number.isFinite(ref) || ref <= 0) return null;
  return ((shownCp(info) - info.cg) / ref) * 100;
}

/** How the margin reads app-wide (Preferences → Display). */
export type StabilityUnit = 'cal' | 'pct' | 'both';

/** The design margin's boundary-aware text and unit, for separate display elements. */
export function designStabilityReadout(
  info: Pick<StaticInfo, 'cp' | 'cg' | 'length' | 'refDiameter' | 'stabilityCalibers'>
    & { lengthAerodynamic?: number; cpWorst?: number; stabilityCalibersWorst?: number; stabilityFloorCal?: number; safetyLimits?: Partial<SafetyLimits> },
  unit: StabilityUnit = 'cal',
): { value: string; unit: string } {
  const cal = shownStability(info);
  const limits = effectiveSafetyLimits(info.safetyLimits);
  const floor = normalizeStabilityFloor(info.stabilityFloorCal, limits);
  const pct = unit === 'cal' ? null : stabilityPercent(info);
  const percentPerCaliber = pct === null ? null : info.refDiameter / stabilityLength(info) * 100;
  return formatStabilityValues(cal, pct, unit, floor, stabilityState(cal, floor, limits), limits, percentPerCaliber);
}

/** Join the shared design readout for the vitals, callouts and schematic export. */
export function formatStability(info: Parameters<typeof designStabilityReadout>[0], unit: StabilityUnit = 'cal'): string {
  const margin = designStabilityReadout(info, unit);
  return margin.value + (margin.unit === 'cal' ? ' cal' : margin.unit);
}

/**
 * The stability string for a STORED run. Falls back to calibers when the run
 * predates `launchStaticMarginPct` — a saved flight cannot be re-measured.
 */
export function formatRunStability(
  run: Pick<SimRun, 'launchStaticMarginCal' | 'launchStaticMarginPct' | 'stabilityFloorCal' | 'importedSummary' | 'safetyLimits'>,
  unit: StabilityUnit = 'cal',
  state = runStabilityState(run),
): { value: string; unit: string } {
  if (run.importedSummary || run.launchStaticMarginCal == null || !Number.isFinite(run.launchStaticMarginCal)) {
    return { value: '—', unit: '' };
  }
  const limits = effectiveSafetyLimits(run.safetyLimits);
  const { launchStaticMarginCal: cal, launchStaticMarginPct: pct } = run;
  // Stored runs have the measured margins but may lack the original geometry.
  const percentPerCaliber = pct != null && cal !== 0 ? pct / cal : null;
  return formatStabilityValues(cal, pct, unit, normalizeStabilityFloor(run.stabilityFloorCal, limits), state, limits, percentPerCaliber);
}

function formatStabilityValues(
  cal: number, pct: number | null | undefined, unit: StabilityUnit, floor: number, state: StabilityState | null, limits: SafetyLimits,
  percentPerCaliber: number | null,
): { value: string; unit: string } {
  const { value, relative } = stabilityDisplay(cal, floor, state, limits);
  if (relative) return { value: relative, unit: '' };
  if (unit === 'cal' || pct == null || !Number.isFinite(pct)) {
    return { value, unit: 'cal' };
  }
  const boundary = state === 'under' ? floor
    : state === 'short-ok' ? limits.minStaticMargin : state === 'over' ? limits.maxStaticMargin : null;
  const pctBoundary = boundary !== null && percentPerCaliber !== null ? boundary * percentPerCaliber : null;
  const digits = pctBoundary !== null && fixedMargin(pct, 1) === fixedMargin(pctBoundary, 1) ? 2 : 1;
  const pctText = fixedMargin(pct, digits);
  if (pctBoundary !== null && pctText === fixedMargin(pctBoundary, digits)) {
    return { value, unit: 'cal' };
  }
  if (unit === 'pct') return { value: pctText, unit: '%' };
  return { value: `${value} cal · ${pctText}`, unit: '%' };
}


/** K16 (open-items.md): every opening-speed readout uses the comment's tiers. */
export type DeploymentVerdict = boolean | 'caution' | null;

/** The descent rate under the last group before landing. Co-deployed devices share that rate. */
export function drogueDescentRate(deployments: readonly DeploymentReport[] = []): number | null | undefined {
  for (let index = deployments.length - 1; index >= 0; index--) {
    const device = deployments[index];
    if (device && !device.isLanding) return device.descentRate;
  }
  return undefined;
}

export type RecoveryRole = 'drogue' | 'main' | 'unknown';
export function deploymentRole(d: Pick<DeploymentReport, 'role' | 'isLanding'>): RecoveryRole {
  if (d.role === 'drogue' || d.role === 'main' || d.role === 'unknown') return d.role;
  return d.isLanding === true ? 'main' : d.isLanding === false ? 'drogue' : 'unknown';
}

/** N027: Eric's 2026-09-07 opening-speed ruling (SAFETY), not manufacturer
 * strength. Role labels describe opening order; neither checks apogee timing.
 * Opening limits are independent of the drogue descent-rate band. */
export function openingPolicy(role: RecoveryRole, limits: SafetyLimits = DEFAULT_SAFETY_LIMITS) {
  return { preferred: limits.maxDeploymentVelocity, upper: limits.warnDeploymentVelocity,
    expectation: limits.maxDeploymentVelocity !== DEFAULT_SAFETY_LIMITS.maxDeploymentVelocity
      || limits.warnDeploymentVelocity !== DEFAULT_SAFETY_LIMITS.warnDeploymentVelocity
      ? 'The app applies your opening-speed limits to both drogue and main.'
      : role === 'unknown' ? 'Recovery role unknown: using the generic opening-speed limits.'
      : `${role === 'drogue' ? 'Drogue' : 'Main'} role, inferred from opening order: using the app's default opening-speed limits, the same for drogue and main. `
        + 'The app does not check near-apogee timing or apply separate drogue opening limits.' };
}

export function openingVerdict(velocity: number | null | undefined, role: RecoveryRole = 'unknown', limits: Partial<SafetyLimits> = DEFAULT_SAFETY_LIMITS): DeploymentVerdict {
  if (velocity == null || !Number.isFinite(velocity)) return null;
  const speed = Math.abs(velocity);
  if (limits.maxDeploymentVelocity === undefined || limits.warnDeploymentVelocity === undefined) return null;
  const policy = openingPolicy(role, effectiveSafetyLimits(limits));
  return speed <= policy.preferred || noticeEqual(speed, policy.preferred) ? true
    : speed <= policy.upper || noticeEqual(speed, policy.upper) ? 'caution' : false;
}

/** Re-grade measured descent independently of the stored preferred-limit flag. */
export function descentVerdict(d: Pick<DeploymentReport, 'descentRate' | 'isLanding'>, limits: Partial<SafetyLimits> = DEFAULT_SAFETY_LIMITS): DeploymentVerdict {
  if (!Number.isFinite(d.descentRate)) return null;
  const speed = Math.abs(d.descentRate!);
  if (d.isLanding) return limits.maxLandingRate === undefined ? null
    : speed <= limits.maxLandingRate || noticeEqual(speed, limits.maxLandingRate);
  if (limits.maxDrogueDescentRate === undefined || limits.warnDrogueDescentRate === undefined) return null;
  return (speed <= limits.maxDrogueDescentRate || noticeEqual(speed, limits.maxDrogueDescentRate)) ? true
    : (speed <= limits.warnDrogueDescentRate || noticeEqual(speed, limits.warnDrogueDescentRate)) ? 'caution' : false;
}

export function runSafetyLimitsText(run: SimRun, units: UnitSelection): string {
  const limits = safetyLimitsText(recordedSafetyLimits(run.safetyLimits), units);
  const invalid = invalidRecordedSafetyLimits(run.safetyLimits);
  const unavailable = invalid.size ? `Checks unavailable: ${SAFETY_LIMIT_KEYS.filter(key => invalid.has(key)).map(key => SAFETY_LIMIT_FIELDS[key].name).join(', ')} (invalid recorded limits)` : '';
  return [unavailable, limits].filter(Boolean).join('; ');
}

export function runSafetyLimitsDisclosure(run: SimRun, units: UnitSelection): string {
  const text = runSafetyLimitsText(run, units);
  if (!text) return '';
  return invalidRecordedSafetyLimits(run.safetyLimits).size
    ? `${text}. Flight notes are from the original run.`
    : `Judged against your safety limits: ${text}.`;
}

/** Re-grade recorded speeds so saved runs also follow K16, including boosters. */
export function deploymentVerdict(run: Pick<SimRun, 'deployments' | 'branches' | 'velocityAtDeployment' | 'importedSummary' | 'missedRecoveryDeployment' | 'safetyLimits'>): DeploymentVerdict {
  // .ork summaries record one scalar speed, not every device/branch opening.
  // It cannot establish an aggregate verdict, even when that speed is safe.
  if (run.importedSummary) return null;
  const limits = recordedSafetyLimits(run.safetyLimits);
  if (limits.maxDeploymentVelocity === undefined || limits.warnDeploymentVelocity === undefined) return null;
  const states = (run.deployments?.length
    ? run.deployments.map((d) => openingVerdict(d.velocityAtDeployment, deploymentRole(d), limits))
    : [openingVerdict(run.velocityAtDeployment, undefined, limits)])
    .concat((run.branches ?? []).flatMap((b) => (b.deployments ?? [])
      .map((d) => openingVerdict(d.velocityAtDeployment, deploymentRole(d), limits))));
  if (states.includes(false)) return false;
  if (states.includes('caution') || run.missedRecoveryDeployment === true) return 'caution';
  return states.includes(null) ? null : true;
}

export function missedDeploymentWithUnavailableSpeed(run: Pick<SimRun, 'missedRecoveryDeployment' | 'safetyLimits' | 'importedSummary'>): string | undefined {
  return !run.importedSummary && run.missedRecoveryDeployment === true && invalidRecordedSafetyLimits(run.safetyLimits).has('maxDeploymentVelocity')
    ? 'Missed deployment (caution) · opening-speed checks unavailable' : undefined;
}

export function storedDeploymentSpeedLabel(run: SimRun): string {
  if (run.storedDeploymentBasis === 'last-ground-speed') return 'Stored ground speed at last deployment';
  return run.storedDeploymentBasis === 'unknown' || run.lastDeploymentGroundSpeed === undefined
    ? 'Stored deployment speed (basis and device unknown)' : 'Stored first-opening airspeed';
}

/**
 * Did the kernel stop this flight before it finished — on the main flight or
 * any booster's branch? buildSimRun folds each SIM_ABORT, and a branch without
 * ground contact, into `simWarnings`
 * (abortWarnings, below), because the kernel returns a normal, truncated result
 * rather than raising one. The numbers are wherever the rocket had got to when
 * the kernel gave up, so no grade built on them may read safe or accepted.
 *
 * ONE test for every grader of a stored run (audit 2026-09-30): the batch's
 * acceptance grade (BatchSimulate's gradeBatchRun) refused an aborted flight
 * while the Saved simulations Safe column, which never looked, graded the same
 * run ✓ — for a rocket that never left the pad, every verdict it reads is blank.
 * A run stored before warnings were recorded cannot say, and reads false.
 */
export function runStoppedEarly(run: Pick<SimRun, 'simWarnings'>): boolean {
  return run.simWarnings?.some((w) => w.key === 'SIM_ABORT' || w.key === 'INCOMPLETE_FLIGHT') ?? false;
}

/** Older runs lack events; their reported landing rate can rule out a main-branch stop. */
export function mainFlightIncomplete(run: SimRun): boolean {
  return run.mainFlightEvents ? !run.mainFlightEvents.landing
    : run.landingRate === null && runStoppedEarly(run);
}

/** From v0.281 on, the recorded apogee mark also knows a second climb. Before, any APOGEE event set it. */
const APOGEE_MARK_MINOR = 281;
const reliableApogeeMark = (run: SimRun): boolean => {
  const version = /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(run.appVersion ?? '');
  return version !== null && (Number(version[1]) > 0 || Number(version[2]) >= APOGEE_MARK_MINOR);
};

/**
 * Older runs lack events, and an older mark can be wrong: a pad stop is highest at launch, and a cut-off climb is highest at its end.
 */
export function mainFlightStoppedClimbing(run: SimRun): boolean {
  if (run.mainFlightEvents && (!run.mainFlightEvents.apogee || reliableApogeeMark(run))) return !run.mainFlightEvents.apogee;
  const padStop = Number.isFinite(run.maxAltitude) && run.maxAltitude <= 0 && run.timeToApogee === 0;
  return mainFlightIncomplete(run)
    && (padStop || (Number.isFinite(run.totalFlightTime) && run.timeToApogee >= run.totalFlightTime));
}

/** Null when the main flight stopped before its top: the stored time is then that of the last sample. */
export const reachedApogeeAt = (run: SimRun): number | null => mainFlightStoppedClimbing(run) ? null : run.timeToApogee;

/** Report checks also emit Danger without a corresponding engine warning key. */
export function runHasDanger(run: SimRun): boolean {
  return (run.simWarnings?.some(w => warningTier(flightWarningCode(w)) === 'danger') ?? false)
    || commentsOf(withoutUnavailableSafetyComments(run)).some(comment => comment.level === 'warning');
}

/** Stored cautions must keep the history check from claiming a pass too. */
export function runHasCaution(run: SimRun): boolean {
  return (run.simWarnings?.some(w => warningTier(flightWarningCode(w)) === 'caution') ?? false)
    || commentsOf(withoutUnavailableSafetyComments(run)).some(comment => comment.level === 'caution');
}

export const SHARED_RECOVERY_NAME = 'shared device name';

/** One recovery-device deployment (dual deploy: drogue + main = two rows). */
export interface DeploymentReport {
  /** N027: inferred from flown opening groups, not a hardware strength rating. */
  role?: 'drogue' | 'main' | 'unknown';
  /** Device name from the design tree (e.g. "Drogue", "Main Parachute"). */
  device: string;
  /** Stable component ID, when the kernel supplied one. Names can be shared. */
  sourceId?: string;
  time: number;
  altitude: number | null;
  /** Airspeed at opening, or the fallback identified by openingSpeedBasis. */
  velocityAtDeployment: number | null;
  openingSpeedBasis?: 'airspeed' | 'vertical' | 'ground';
  /**
   * Speed over the ground at opening. Wind changes the velocity vector, so
   * this speed can be higher or lower than the speed through the air.
   * Kept beside `velocityAtDeployment` for the same reason `groundSpeed` sits
   * beside `descentRate`: it is a real number a reader can see elsewhere, and
   * it must not look like a contradiction. Absent on runs stored before this
   * field existed.
   */
  groundSpeedAtDeployment?: number | null;
  /**
   * Settled descent rate under this device: velocity just before the next
   * deployment, or the ground-hit velocity for the last (landing) device.
   */
  descentRate: number | null;
  /**
   * Speed over the GROUND at the same instant — descent plus wind drift. What
   * the rocket actually hits the ground at, and what the report used to call
   * the descent rate. Kept beside it, never in place of it: the safety limits
   * are about descent, and in a 5 m/s wind the two differ by half again.
   */
  groundSpeed: number | null;
  isLanding: boolean;
  /** Opening speed verdict (caution = fast, false = hard opening). */
  openingOk: DeploymentVerdict;
  /** Descent-rate verdict: preferred drogue rate ≤70 ft/s, landing ≤20 ft/s. */
  descentOk: boolean | null;
  /**
   * THE DRAG COEFFICIENT THIS FLIGHT ACTUALLY FLEW, and the canopy it flew it
   * on — read from the tree that was handed to the kernel, not from the design
   * on screen.
   *
   * Why it is here: the descent verdict rests entirely on this number, and
   * until v0.099 the report named the device but never the figure. That cost
   * two round trips with the owner (2026-09-03): both times a landing-rate
   * report came down to "which Cd did that run actually use?", and neither the
   * results page nor the report could answer it. A reader can now check the
   * verdict against the input in one glance.
   *
   * `cd` is what reached the kernel — already scaled by any spill hole, since
   * the kernel has no vent concept and takes the reduction in the coefficient.
   * `cdNominal` is the canopy's catalogue/entered figure before that scaling,
   * so the two together show the vent doing its work rather than hiding it.
   */
  cd: number | null;
  /** A legacy event without a component ID matched more than one device. */
  cdUnavailableReason?: 'shared-name';
  cdNominal: number | null;
  /**
   * True when no coefficient was typed and the flight ran the kernel's
   * automatic coefficient. `cd` is still the flown number; this only says where it
   * came from — so the column can label it rather than printing a default as
   * though someone had entered it. OPTIONAL because a run stored before
   * v0.136 carries no such key: those keep the dash rather than gaining a
   * guess about what they flew.
   */
  cdAutomatic?: boolean;
  diameter: number | null;
  spillHoleDiameter: number | null;
}

/** One separated stage's own flight (staged rockets; branch 0 excluded). */
export interface BranchReport {
  stageId?: string;
  highPower?: boolean;
  /** Stage name ("Booster"…). */
  name: string;
  /** That stage's motor, when known. */
  motorLabel?: string;
  /** Peak altitude after separation (m). */
  apogee: number | null;
  /** The highest altitude the stage reached, attached or not (m). Only when it is not `apogee`: see {@link branchReach}. */
  highestAltitude?: number;
  /** Exceptional branch endings. Absent on ordinary landings and older runs. */
  flightEnd?: 'airborne' | 'ground-separation';
  /** True when the branch shows tumble recovery (no device, TUMBLE event). */
  tumbles: boolean;
  deployments: DeploymentReport[];
  landingRate: number | null;
  safeLandingRate: boolean | null;
  /** Own branch's settled recovery mass (kg); absent on older saved runs. */
  recoveryMass?: number | null;
  /** The stage carries a parachute or streamer; absent when not known (older runs). */
  recoveryFitted?: boolean;
  /** A device still aboard opened on an earlier carrier. */
  openedBeforeSeparation?: true;
}

/** How high the stage has been, attached or not: what an altitude-triggered device aboard has seen. Older runs hold it in `apogee`. */
export function branchReach(branch: Pick<BranchReport, 'apogee' | 'highestAltitude'>): number | null {
  return branch.highestAltitude ?? branch.apogee;
}

export function branchEndingText(branch: BranchReport): string | null {
  if (branch.flightEnd === 'ground-separation') return 'separated on the ground';
  if (branch.flightEnd === 'airborne') return branch.recoveryFitted && !branch.deployments.length && !branch.openedBeforeSeparation
    ? 'deployment and landing unconfirmed' : 'landing unconfirmed';
  return null;
}

export interface SimRun extends WindProfileConditions, AeroProvenance {
  /** Optional on older runs. Metadata for local flight-data bundles, never a replay input. */
  exportContext?: RunExportContext;
  /** Version stamped on the row when the app builds the flight report. */
  appVersion?: string;
  /** One-based Batch combination groups, with each original mount's flown setting. */
  groupDelays?: RunGroupDelay[];
  designFingerprint?: string;
  motorId?: string;
  mountPath?: string;
  /** N007/N010: frozen limits; later preference edits cannot rewrite this flight. */
  advisoryLimits?: FlightAdvisories;
  safetyLimits?: Partial<SafetyLimits>;
  /** Air-relative peak from Mach × local sound speed; absent on older runs without Vs. */
  maxAirspeedMs?: number | null;
  /** Imported summary only: no series, safety assessment or replay stamps. */
  importedSummary?: boolean;
  storedDeploymentBasis?: 'last-ground-speed' | 'unknown';
  /** File-supplied identity, retained when a collision requires a new local ID. */
  importedRunId?: string;
  /** Complete flown mount vector and independent delay-policy provenance. */
  delayResolution?: DelayResolution;
  /**
   * The mounts the build refused and Launch left off the rocket — absent when
   * it refused none, and on runs stored before the field. App builds only the
   * ACTIVE configuration, so this is how another configuration's run says
   * which of its motors did not fly (orkFlightData's describedMotors).
   */
  refusedMountIds?: string[];
  /** Where those mounts sit in the design, in the same order: a reopened file has new ids. */
  refusedMountPaths?: string[];
  id: string;
  /** epoch ms */
  when: number;
  rocket: string;
  /** Display designation (Cesaroni impulse prefix / "HP-" already stripped). */
  motor: string;
  /** Raw flown designation for clash-aware labels; absent on older stored runs. */
  motorDesignation?: string;
  /** Frozen motor label for a flight with known delay policy, including a sold variant when established. */
  motorDisplayName?: string;
  /** Display maker captured for an imported motor. Manufacturer retains its identity value. */
  motorDisplayManufacturer?: string;
  manufacturer: string;
  motorDiameterMm: number;
  /** 'single-use' | 'reload' | 'hybrid' (optional: older stored runs lack it). */
  motorType?: string;
  propellant?: string;
  /** Reload case; empty for single-use motors. */
  motorCase?: string;
  /**
   * Installed motors in candidate mounts for batches; all installed copies for
   * new Launch runs. Older Launch runs without frozen evidence can hold either
   * the whole-flight total or a primary mount/group count.
   */
  motorCount?: number;
  /** The Launch count covers the whole flight independently of mount details. */
  completeMotorCount?: true;
  /** Launch recorded every installed motor as unlit, independent of mount detail. */
  launchAllUnlit?: true;
  /** Ejection delay the sim flew with (s). */
  delayS: number;

  // Results (SI)
  maxAltitude: number;
  /** Pad-zeroed pressure altitude at geometric apogee (m). */
  barometricApogeeM?: number;
  /** One curve per firing mount, with impulse for one motor. */
  flownCurves?: FlownCurveReport[];
  unweighed?: 'airframe' | 'pad';
  maxVelocity: number;
  maxMach: number;
  maxAcceleration: number;
  timeToApogee: number;
  timeToBurnout: number | null;
  timeToRodDeparture: number | null;
  rodExitVelocity: number | null;
  railProfile?: RailProfile;
  guidedLengthM?: number;
  enteredRodLengthM?: number;
  launchGuideReason?: FlightResult['launchGuideReason'];
  launchGuideIgnoredButtons?: boolean;
  thrustToWeightAtRod: number | null;
  launchMass: number | null;
  /**
   * The owner's "recovery weight" (kg): the sustainer branch's mass once
   * nothing is left to change it — at the latest of its last burnout, its last
   * stage separation and its first recovery deployment. Named for the burnout
   * it used to be read at — the FIRST one, which on a staged flight is the
   * booster's (audit 2026-09-22); the name is kept so stored runs still read.
   * A run saved before carries that old reading, which is why
   * `burnoutMassSettled` exists.
   */
  burnoutMass?: number | null;
  /**
   * True when `burnoutMass` was read at the settled instant above.
   * Absent on a run saved before audit 2026-09-22, whose
   * `burnoutMass` is the mass at the FIRST burnout: on a flight with more than
   * one motor mount that can be the whole stack, measured 1.9x what comes down.
   * `loadRuns` blanks such a run's figure rather than show it under a label that
   * now means something else.
   */
  burnoutMassSettled?: boolean;
  /** Completed flight's separation/burnout evidence, retained after series are discarded. */
  recoveryEvents?: RecoveryEvent[];
  /** A fitted, enabled device did not open before its branch landed. */
  missedRecoveryDeployment?: true;
  /**
   * Angle of attack (RADIANS) at launch guide exit. The crosswind, not the
   * design, is what separates the CP below from the Design tab's: at zero wind
   * the two agree to 0.03 in on a real file, and the gap grows monotonically
   * with AoA. Showing the cause beside the effect is what stops the two panels
   * reading as a contradiction.
   */
  rodExitAoa: number | null;
  windAngleReserve?: WindAngleReserve;
  launchCG: number | null;
  launchCP: number | null;
  launchStaticMarginCal: number | null;
  /** Persist the floor as flown. Older runs use the original one-caliber floor. */
  stabilityFloorCal?: number;
  /** Explicit fallback provenance. Absent on older saved runs; [] means no design substitutes. */
  launchGuideDesignValues?: ('cg' | 'cp' | 'stability')[];
  /** The first CP sample was taken after a stage left between guide exit and that sample. */
  guideExitSampleAfterSeparation?: true;
  /**
   * The same margin as a percentage of aerodynamic length. Recorded at build
   * time because a stored run has no rocket to re-measure. Absent on runs
   * saved before the stability-unit preference existed — those display in
   * calibers whatever the preference says, which is the honest fallback.
   */
  launchStaticMarginPct?: number | null;
  /** First deployment (kept for CSV/back-compat; see `deployments`). */
  altitudeAtDeployment: number | null;
  velocityAtDeployment: number | null;
  /** W3 desktop comparison: kernel summary's LAST deployment ground speed (m/s).
   * Separate from opening-speed advice; absent on older saved runs. */
  lastDeploymentGroundSpeed?: number | null;
  /**
   * Every recovery deployment, in order — drogue first, main later.
   *
   * OPTIONAL because a SimRun is a PERSISTED shape: the field arrived in
   * v0.003 (commit f47481c) and the run store predates it (ee5ac71), so a
   * history written before then revives without it. Eight call sites already
   * read it as `?? []`; the type used to promise more than localStorage can
   * deliver. A run this build just produced always carries it — see
   * {@link FreshSimRun}, which is what `buildSimRun` returns.
   */
  deployments?: DeploymentReport[];
  /** Staged rockets: each separated stage's own flight (booster branches). */
  branches?: BranchReport[];
  /** Labels of booster/other-mount motors flown alongside the primary. */
  boosterMotors?: string[];
  /** Final descent rate = ground-hit velocity (target ≤ 20 ft/s). */
  landingRate: number | null;
  safeLandingRate: boolean | null;
  groundHitVelocity: number;
  totalFlightTime: number;
  optimumDelayS: number | null;
  /** W3 desktop comparison: kernel optimum-apogee time minus LAST burnout (s).
   * Independent of primary-mount Auto advice; absent on older saved runs. */
  lastBurnoutOptimalDelayS?: number | null;
  /** Optimum rounded to the nearest whole second (drill-to-fit rule). */
  recommendedDelayS: number | null;

  // Safety verdicts
  safeLiftoffSpeed: boolean | null;
  safeThrustToWeight: boolean | null;
  safeDeployment: DeploymentVerdict;
  /** True when there is no under- or over-stable warning, including short-rocket cautions. */
  staticMarginOk: boolean | null;
  /** Explicit verdict in runs recorded after the short-rocket allowance was added. */
  staticMarginState?: StabilityState | null;
  weathercockRisk: 'low' | 'moderate' | 'high' | null;

  /**
   * Kernel simulation warnings (source names only; IDs are session-local —
   * simWarnings.ts renders them in the app's voice). Absent on runs stored
   * before this field OR flown on an engine artifact predating the warning
   * export; an empty array means the flight genuinely raised none.
   */
  simWarnings?: EngineWarning[];
  /** Missed deployment or ignition messages for inline Batch rows. */
  pluggedChargeConsequences?: string[];
  /**
   * Landing drift: lateral distance from the pad at touchdown (m, last Pl
   * sample) and its compass bearing (° clockwise from north, from θl).
   * Absent on runs stored before this build; null when the engine artifact
   * carried no symbol-keyed series.
   */
  landingDistanceM?: number | null;
  landingBearingDeg?: number | null;
  /** Peak |roll rate| over the flight (rad/s, from dΦ). Same absence rules. */
  maxRollRateRadS?: number | null;
  /** Fin cant recorded from the flown tree. Absence preserves older reports. */
  cantedFins?: boolean;
  /** Sampled ascent peaks (Pa and Pa·rad); absent on older stored runs. */
  loads?: FlightLoads;
  /** Whether the main branch established its apogee and recorded touchdown. */
  mainFlightEvents?: { apogee: boolean; landing: boolean };

  windAvg: number;
  /** Gust setting at the pad (m/s), blended by height for a profile and frozen at launch. */
  windSigma?: number;
  /**
   * Recorded Time step setting (s). An absent value means the engine default.
   * The launch panel uses it with the recorded `execMs` to estimate the run
   * time at a different setting. {@link storedSimCost} is that reader.
   */
  timeStepS?: number;
  /** Full-flight stop limit in seconds; absent on legacy/imported summaries. */
  maxFlightTimeS?: number;
  execMs: number;
  /**
   * Which aerodynamics model produced this run: 'classic' Extended Barrowman
   * (desktop parity), the opt-in 'supersonic' RASAero-class model, or
   * 'auto-supersonic' (Auto mode crossed the Mach-0.9 threshold and re-flew
   * on the supersonic model). Absent on runs stored before v0.025.
   */
  aeroModel?: 'classic' | 'supersonic' | 'auto-supersonic' | 'hybrid';
  /**
   * Rogers Modified Barrowman (Kbf) was on for this run. Only meaningful for
   * classic-model runs — the supersonic model contains the full NACA-1307
   * interference and supersedes the option. Absent before v0.033.
   */
  rogersKbf?: boolean;
  /**
   * Combination-batch grouping: 'single' (one motor type in every tube of the selected cluster) or
   * 'mixed 2+2' / 'mixed 3+3'. Absent outside combination batches.
   */
  motorConfig?: string;
  /**
   * Display name of the flight configuration the working motor set came from
   * at launch (Stage B, v0.050+). New runs explicitly record "working settings"
   * or "none" without a saved owner; absent means identity was not recorded.
   * NOT motorConfig, which means cluster combination.
   */
  flightConfig?: string;
  /** Stage names captured at run time when the selected configuration marks them inactive. */
  inactiveStagesFlown?: string[];
  /** Imported label matched a configuration ID in the source file. Older imports lack this evidence. */
  importedConfigVerified?: true;
  /** Frozen SI tuples; absent on old/imported runs. No component ids. */
  flightOverrides?: RecordedFlightOverride[];
  /** Candidate sweep based on the recorded configuration. */
  batch?: boolean;
  /** Frozen installed loadout: batch rows (v0.200+) and new Launch runs. */
  batchMounts?: BatchMountRecord[];
  /** A Batch producer could not retain the complete installed mount record. */
  batchLoadoutUnavailable?: true;
  /** Mount whose charge delay supplied the scalar on the run. */
  delayMountId?: string;
  /** Physical target set of a multi-mount batch; absent on legacy split-cluster rows. */
  batchTargetMountIds?: string[];
  /**
   * PROVENANCE KEYS — what a stored run has to prove before its numbers may
   * be written into an exported `.ork` as that configuration's simulation
   * results (option (c): write our own computed results, guarded).
   *
   * Desktop OpenRocket shows a saved `<flightdata>` block in its simulation
   * table with nothing on screen saying how old it is, so a stale result is
   * indistinguishable from a fresh one. The standing verdict on writing
   * results we cannot vouch for is "the worst outcome: wrong numbers that
   * look authoritative" — these three keys are what let the exporter refuse.
   *
   * All optional: every run stored before v0.074 carries none of them, and a
   * run that cannot prove itself is simply not written.
   */
  /** The `.ork` `<configid>` of the flight configuration that flew. */
  flightConfigId?: string;
  /** Hash of the physics-relevant design tree at launch (names/colours stripped). */
  designKey?: string;
  /** The flown motor set: every mount, designation, delay and ignition setting. */
  motorSetKey?: string;
  /** Curve, mass and geometry actually flown; older runs use the original match keys. */
  motorDataKey?: string;
  /** Catalogue fingerprints per mount, for previous Auto-delay evidence. */
  motorDataKeys?: Record<string, string>;
  /** Reopen-stable evidence. Earlier runs carry only session-based keys. */
  positionKeys?: RunPositionKeys;
  /** The launch conditions in force, serialized. */
  conditionsKey?: string;
  /**
   * Dry-air DENSITY ALTITUDE of the pad air this run flew (m) — the Launch
   * panel's readout, frozen at launch (services/atmosphere.ts
   * `densityAltitudeM`). STORED rather than derived when shown, because the
   * launch conditions move on after the run and the run's own air is what the
   * report and the saved-runs table describe. Display only: it is derived from
   * the conditions already hashed into `conditionsKey`, so it adds nothing to
   * any provenance check. Absent on runs flown before the field existed (the
   * report then shows no row and the table an empty cell); stored runs are
   * untrusted JSON, so readers test `typeof === 'number'` as well.
   */
  densityAltitudeM?: number;
  /**
   * The stages that flew a nozzle exit diameter AND a motor — and, because
   * only v0.119 and later write it, THE PHYSICS-REVISION STAMP for the
   * pressure-thrust term.
   *
   * None of the three provenance keys above can see a KERNEL change: the tree,
   * the motors and the conditions are all identical across a rebuild, so a run
   * flown on v0.118 certified as "matches the design as it stands" while the
   * new kernel re-flies it up to +27.6 % higher — the exact
   * authoritative-looking wrong number `runMatchesDesign` exists to prevent,
   * and v0.074's changelog promises "Show charts" gives the same flight, not a
   * new one. So a nozzle-bearing design flown under a model that admits the
   * term must carry this to be re-flown or exported; see
   * {@link runCarriesNozzleStamp}. Written only when non-empty, so ABSENT keeps
   * meaning "older build" (2026-09-08).
   */
  nozzleStages?: string[];
  /** Nozzle impulses from this flight's RK4 steps. Older runs may omit them. */
  nozzleImpulses?: NozzleImpulses;
  /** Kernel revision at launch; absent on runs predating K9/K15. Never backfilled on load. */
  physicsRevision?: string;
  comments: string;
  /**
   * How loud each comment is, index-aligned to `comments.split(COMMENT_SEP)`
   * — read them together through `commentsOf()`.
   *
   * `comments` stays a joined STRING because it is persisted in every saved run
   * and exported to CSV/XLSX; this rides alongside it and is optional, so a run
   * revived from a build before 2026-09-07 simply has no levels and renders the
   * way it always did. No comment may contain the separator: `buildSimRun`'s
   * `say()` scrubs every `|` out of what it says (since the 2026-09-22 audit —
   * a device name carrying " | " used to shift every later level), and
   * `commentLevelsAlign()` pins it, because the alignment is what makes a
   * parallel array safe.
   *
   * 'warning' is the red treatment the verdict rows use; 'caution' is the
   * amber one; 'info' is plain; null marks a note saved before levels existed. The owner's 2026-09-07 ruling created the
   * middle tier — before it, every sentence here was the same weight, so a
   * drogue 1 ft/s over the preferred rate shouted as loudly as one 40 over.
   */
  commentLevels?: (CommentLevel | null)[];
  commentTypes?: (string | null)[];
  /** Recorded check identity aligned with comments, independent of acknowledgement eligibility. */
  commentChecks?: (SafetyLimitKey | null)[];
  /** Browser display eligibility aligned with comments and simWarnings respectively. */
  commentAcks?: (AckKey | null)[];
  simWarningAcks?: (AckKey | null)[];
  /** Browser-local design ownership for warning acknowledgements. */
  warningAckDesignId?: string;
}

/** @see SimRun.commentLevels */
export type CommentLevel = 'info' | 'caution' | 'warning';

/** What `SimRun.comments` is joined on — see commentsOf(). */
const COMMENT_SEP = ' | ';

/** What the end of the burn did, from the kernel's own counts of this flight. */
function nozzleFadeText(counts: FlightResult['summary']['pressureThrustTailoff']): string {
  if (!counts) return '';
  const text = [];
  if (counts.faded > 0 || counts.reliefFaded > 0) text.push('When the thrust gets too low to fill the nozzle, the correction fades out with it.');
  if (counts.missingThroatStages > 0) {
    text.push('A motor without a published nozzle throat, such as an imported one, keeps both effects in full until burnout, '
      + 'which can overstate thrust and apogee.');
  }
  if (counts.epsAtMostOne > 0) text.push('A motor whose nozzle exit is no wider than its throat keeps both effects in full until burnout.');
  return text.join(' ');
}

const PRESSURE_THRUST_COMMENT_PREFIX = 'Thrust was corrected for ambient pressure: ';
const PRESSURE_THRUST_EXPLANATION = 'published curve is adjusted while the motor burns, as in RASAero. The correction can raise '
  + 'thrust below standard sea-level pressure or lower it above standard sea-level pressure. '
  + 'This also affects the thrust:weight at rod departure.';
// Match the old generated explanation without replacing stage names or the remaining advice.
const LEGACY_PRESSURE_THRUST_EXPLANATION = 'published sea-level curve gains the exit area times the pressure the rocket has climbed out '
  + 'of, for as long as it burns — the same correction RASAero makes while the motor burns. The '
  + 'flown thrust and the thrust:weight at rod departure therefore read above the catalogue '
  + 'curve: nothing at a sea-level pad, more with height.';

/**
 * A run THIS build just produced, as opposed to one revived from localStorage.
 *
 * `SimRun` is the persisted shape, and every field added after the store
 * existed has to be optional there — a five-hundred-flight history written
 * across two months of releases genuinely does not carry them all. A run
 * `buildSimRun` returns is different: it was written by the code below, so the
 * fields that code always writes are always there. Saying so here is what
 * keeps the optional-on-disk fields from forcing a `!` on every fresh run.
 */
export type FreshSimRun = SimRun & {
  deployments: DeploymentReport[];
  physicsRevision: string;
  maxFlightTimeS: number;
  staticMarginState: StabilityState | null;
};

/**
 * The launch panel's time-step-caution cost reference when this session has
 * not flown yet: the newest stored run of THIS design under THESE motors.
 * Stored runs carry `execMs` and the step it was measured at (`timeStepS`
 * above) precisely so the seconds estimate survives a reload — without a
 * reader the caution degraded to the bare multiplier the moment the tab
 * closed. Another rocket's twelve-second flight must never price this one's.
 *
 * Matched on the provenance keys carried by design-page and current batch
 * runs: the design (`designKey`) AND its motors (`motorSetKey`) — the identity the
 * in-session cost dies with, because the thing being costed is this design
 * under this motor's burn. It used to match the rocket NAME, on the grounds
 * that a stored run had no design identity beyond it, which stopped being
 * true when the keys were stamped; and ✕ New names every design "New Rocket",
 * so a big one's flight priced the small one built after it (audit
 * 2026-09-30). The name is still the match for a run stored before the keys
 * existed, which carries none of the three. Legacy batch rows with only a
 * conditions key never match; fully keyed batch rows can supply the cost.
 * An absent timeStepS stays absent — it means the run flew the engine
 * default, and the caution scales from that.
 */
export function storedSimCost(
  runs: readonly SimRun[], design: Pick<DesignMatchKey, 'designKey' | 'motorSetKey' | 'motorDataKey' | 'positionKeys' | 'fileKey'>, rocketName: string,
): { ms: number; timeStepS?: number } | null {
  const r = runs.find(run => {
    if (!Number.isFinite(run.execMs) || run.execMs <= 0) return false;
    const { saved, current } = runComparisonKeys(run, design);
    if (saved.designKey === undefined) return run.conditionsKey === undefined && run.rocket === rocketName;
    return saved.motorSetKey === current.motorSetKey
      && (saved.motorDataKey === undefined || saved.motorDataKey === current.motorDataKey) && sameFlownDesign(run, design);
  });
  if (!r) return null;
  return { ms: r.execMs, ...(r.timeStepS != null ? { timeStepS: r.timeStepS } : {}) };
}

/**
 * What a stored run has to prove before we will offer to re-fly it for its
 * charts — and before its numbers may be written into an exported `.ork`.
 *
 * A SimRun stores ~50 scalars and a rocket NAME, so identity cannot come from
 * the run itself. It comes from three provenance keys stamped at launch:
 * `designKey` (the physics-relevant tree, names and colours stripped),
 * `motorSetKey` (every mount's motor, delay and ignition setting) and
 * `conditionsKey` (every launch condition). All three must be present AND
 * equal: a run stored before those keys existed cannot be verified, and an
 * unverifiable match is not a match.
 *
 * This replaced a looser check on launch mass and wind alone, which passed on
 * runs flown at a different rod angle, rod length, altitude, temperature,
 * pressure or latitude — so "Show charts" would re-fly at TODAY's conditions
 * and draw a genuinely different flight under the stored run's numbers.
 *
 * The aerodynamics model is checked separately by `runMatchesModel`, because
 * `null` there means "this run predates the field" and must not be read as a
 * mismatch.
 */
interface RunPositionKeys {
  designKey: string;
  motorSetKey: string;
  motorDataKey: string;
  /** The flown design in the words of a saved file (flownFileKey.ts): the same after Save .ork and opening it again. From v0.274 on. */
  fileKey?: string;
}

export interface DesignMatchKey {
  /** The expected flight's mount policies; not a persisted key. */
  delayMounts: readonly DelayMount[];
  designKey: string;
  motorSetKey: string;
  motorDataKey: string;
  motorDataKeys?: Record<string, string>;
  /** Mounted motor samples that need curve identity before comparing a legacy run. */
  scaledCurveMounts?: readonly string[];
  positionKeys?: RunPositionKeys;
  /** The nozzle data failed to load, so a design key made now can differ although the design is the same. */
  nozzleDataMissing?: boolean;
  /** Comparison-only hashes for the other nozzle-share policy. */
  nozzleShareDesignKeys?: { stampedWithShares: boolean; other: string; positionedOther: string };
  mountPaths?: ReadonlyMap<string, string>;
  /** Made on demand, once: only a run whose design key differs asks for it. With or without the nozzle shares; as the selected model flies by default. */
  fileKey?: (withShares?: boolean) => string | undefined;
  conditionsKey: string;
  aeroMode: 'classic' | 'supersonic' | 'auto' | 'hybrid';
  effectiveKbf: boolean;
  autoSupersonic: boolean;
  /**
   * Does the design as it stands carry a nozzle exit diameter above zero on a
   * stage with a motor? Only used to decide whether a stored run needs the
   * v0.119 pressure-thrust stamp — see {@link runCarriesNozzleStamp}. Optional
   * so a caller that cannot answer (a test, a future surface) is treated as
   * "no nozzle", which is the pre-v0.119 behaviour rather than a refusal.
   */
  hasNozzle?: boolean;
  /** Whether this tree needs the K9/K15 kernel stamp to reproduce an older run. */
  requiresPhysicsRevision?: boolean;
  physicsRevisions?: readonly string[];
  /** Two thrust-capable motor copies and at most two enabled recovery devices. */
  motorRecoveryOrderOnly?: boolean;
}

/**
 * The weighed-hardware term of a motor-set key: `|hw:<0.1 g>`. Produced by
 * {@link motorSetKeyOf} and split off again by {@link changedSinceRun}, which
 * is why the two sit side by side (audit 2026-09-22 — the producer used to
 * live in App.tsx and the parser here, one file apart from each other).
 */
const HW_TERM = '|hw:';

/**
 * The flown motor set as one comparable string: every mount that carried a
 * motor, WHICH motor, its ejection delay and its ignition setting.
 *
 * THE FORMAT IS PERSISTED — every stored run carries one, and a run can only
 * be re-flown, marked current or exported while its stamp still equals the
 * key the design produces now. Change the format and every run in every
 * user's history reads "the motor changed". `simReport.provenance.test.ts`
 * pins it byte for byte.
 *
 * The stored run's `motor`/`delayS` describe only the PRIMARY mount and
 * `boosterMotors` is labels-only, so neither can tell a two-stage design
 * re-motored on the booster from the same design untouched.
 *
 * The manufacturer is part of the identity, not decoration: designations
 * are not unique across vendors (an AeroTech J350 and a Cesaroni J350 are
 * different motors with different curves), and the EX library keys on the
 * exact imported entry because two vendors' same-designation curves coexist
 * there. Without them, swapping vendors would leave the old flight's
 * numbers looking current.
 *
 * The delay is the SPEC's — the one the motor is set to and a saved file
 * carries — never the one an auto-delay flight chose: that optimum is only
 * known after flying, so a key built before a flight could never contain it.
 * What a run FLEW is `SimRun.delayS`, and the `.ork` export refuses a run
 * whose flown delay is not the one the file will carry (orkFlightData.ts,
 * audit 2026-09-22).
 *
 * The weighed hardware (services/hardwareMass.ts) is part of the motor's
 * FLOWN mass, so it is a term here too: a pad-mass edit after a flight marks
 * the shown run stale the way a motor swap does, and the .ork flightData
 * guard refuses the stale numbers. Appended ONLY when non-zero, to 0.1 g,
 * so every stored run and every design without a pad mass keeps the exact
 * key it always had.
 *
 * Moved here from App.tsx on 2026-09-22 (audit): the key was produced there
 * and parsed here, and assembled around it in four places.
 *
 * An ignition event the kernel does not know is spelled `refused:<event>`
 * (seam review of audit 2026-09-22). Since the audit `writeMountMotor` refuses
 * such a motor before it goes on the handle, so it no longer flies — where a
 * run stored before that flew it on AUTOMATIC. Hashed raw, that run kept
 * matching (240.34 m stored, 122.06 m re-flown by Show charts under its name,
 * on the review's two-mount design). Every event the kernel knows, in any
 * spelling it accepts, keeps the exact key it always had.
 */
export function motorSetKeyOf(
  set: readonly (readonly [string, MountMotor])[], hardwareKg: number,
): string {
  const key = [...set]
    .map(([id, mm]) => [
      id,
      motorIdentity(mm.meta, mm.spec.designation),
      mm.spec.ejectionDelay,
      knownIgnitionEvent(mm.ignition.event) === null ? `refused:${mm.ignition.event}` : mm.ignition.event,
      mm.ignition.delay,
    ].join(':'))
    .sort()
    .join('|');
  return hardwareKg > 0 ? `${key}${HW_TERM}${Math.round(hardwareKg * 1e4)}` : key;
}

/** Kept separate so the persisted motor identity key stays byte-identical. */
export function motorDataKeyOf(assigned: readonly (readonly [string, MountMotor])[]): string {
  return shortHash(JSON.stringify(assigned.map(([id, { spec }]) => JSON.stringify([id,
    spec.times, spec.thrusts, spec.masses, spec.length, spec.diameter, spec.cgX,
  ])).sort()));
}

/** What {@link designMatchKeyOf} reads: the design, its motors and the conditions, as they stand. */
export interface DesignMatchInput {
  refusedMountIds?: readonly string[];
  /** App's `physicsKey`: the physics-relevant tree, names and colours stripped. */
  physicsKey: string;
  positionPhysicsKey?: string;
  tree?: RocketTree;
  /** App's `assigned`: every in-tree mount with a motor. */
  assigned: readonly (readonly [string, MountMotor])[];
  /** The weighed hardware the primary carries (kg); 0 when there is none. */
  hardwareDeltaKg: number;
  launch: LaunchConditions;
  aeroMode: DesignMatchKey['aeroMode'];
  /** The EFFECTIVE Kbf — with the vitals strip's session override, not the stored preference. */
  effectiveKbf: boolean;
  autoSupersonic: boolean;
  /** Whether a stage with a motor carries a nozzle (App's `motorisedStagesWithNozzle`). */
  hasNozzle: boolean;
  requiresPhysicsRevision?: boolean;
  physicsRevisions?: readonly string[];
}

/** Expected policy vector shared by design matching and export eligibility. */
export function expectedDelayMountsOf(
  assigned: DesignMatchInput['assigned'], refusedMountIds?: readonly string[], tree?: RocketTree,
): DelayMount[] {
  const installed = new Set(installedMounts(assigned, refusedMountIds).map(([id]) => id));
  // Refused fixed mounts did not fly. A refused Auto mount cannot settle:
  // keep it expected so an older fixed flight cannot clear the whole vector.
  return delayMountsOf(assigned.filter(([id, mm]) => installed.has(id) || mm.meta.autoDelay), undefined, tree);
}

/**
 * The ONE assembly of a run-provenance key: what Launch stamps onto a run, and
 * what a stored run is compared against to be re-flown, marked current or
 * written into a `.ork`. It used to be assembled term by term in four places
 * in App.tsx (audit 2026-09-22), and a term added to one of them and not the
 * others is exactly how a stamp and a comparison drift apart.
 */
export function designMatchKeyOf(input: DesignMatchInput): DesignMatchKey {
  const tree = input.tree;
  const mountPaths = tree && input.positionPhysicsKey !== undefined ? motorMountPaths(tree) : undefined;
  const positioned = mountPaths && input.assigned.every(([id]) => mountPaths.has(id))
    ? input.assigned.map(([id, motor]) => [mountPaths.get(id)!, motor] as const) : undefined;
  const scaledCurveMounts = input.assigned.filter(([, motor]) => (motor.spec as RepairedMotorSpec).curveScale).map(([id]) => id);
  return {
    delayMounts: expectedDelayMountsOf(input.assigned, input.refusedMountIds, input.tree),
    designKey: shortHash(input.physicsKey),
    motorSetKey: motorSetKeyOf(input.assigned, input.hardwareDeltaKg),
    motorDataKey: motorDataKeyOf(input.assigned),
    motorDataKeys: Object.fromEntries(input.assigned.map((mount) => [mount[0], motorDataKeyOf([mount])])),
    ...(scaledCurveMounts.length ? { scaledCurveMounts } : {}),
    ...(positioned ? { mountPaths, positionKeys: {
      designKey: shortHash(input.positionPhysicsKey!),
      motorSetKey: motorSetKeyOf(positioned, input.hardwareDeltaKg),
      motorDataKey: motorDataKeyOf(positioned),
    } } : {}),
    conditionsKey: conditionsKeyOf(input.launch),
    aeroMode: input.aeroMode,
    effectiveKbf: input.effectiveKbf,
    autoSupersonic: input.autoSupersonic,
    hasNozzle: input.hasNozzle,
    requiresPhysicsRevision: input.requiresPhysicsRevision,
    physicsRevisions: input.physicsRevisions,
    motorRecoveryOrderOnly: input.physicsRevisions?.includes(MOTOR_RECOVERY_ORDER_REVISION) && tree !== undefined
      && installedMounts(input.assigned, input.refusedMountIds).reduce((count, [id, motor]) =>
        knownUnlitIgnition(motor.ignition.event, !hasIgnitionSourceStage(tree, id)) ? count : count + mountMotorCount(tree, id), 0) === 2
      && flownRecoveryDevices(tree).filter(device => device.deployEvent !== 'never').length <= 2,
  };
}

/** The launch report's compact identity, taken from the flight as flown. */
export function formatRunLabel(run: Pick<SimRun, 'rocket' | 'motor' | 'motorDisplayName' | 'motorDisplayManufacturer' | 'manufacturer' | 'importedSummary' | 'motorConfig' | 'motorCount' | 'completeMotorCount' | 'boosterMotors' | 'batch' | 'batchMounts' | 'batchLoadoutUnavailable' | 'delayResolution'>): string {
  // A stored run can lack any of the three (loadRuns blanks a non-string one);
  // the print card's rule (designPrintReport.flightCardHeader): a missing rocket
  // is left out and a missing motor reads "Unknown motor", for every run.
  const rocket = runLabelText(run.rocket), motor = runLabelText(runMotorName(run)), maker = runDisplayManufacturer(run);
  const frozen = flownLoadoutText(displayRunLoadout(run));
  const missingBreakdown = !frozen && hasLegacyLaunchPeers(run);
  const count = Number.isFinite(run.motorCount) ? run.motorCount! : 1;
  const lead = `${!missingBreakdown && !run.motorConfig?.startsWith('mixed') && count > 1 ? `${count}× ` : ''}${motor || 'Unknown motor'}${maker ? ` (${maker})` : ''}`;
  const loadout = frozen ?? [lead, ...(run.boosterMotors ?? [])].join(' + ');
  const heading = `${rocket ? `${rocket} · ` : ''}${loadout}`;
  return missingBreakdown ? `${noteText(heading)} · mount breakdown unavailable` : heading;
}

/** A scalar delay can describe a single mount, including a cluster on that mount. */
export function formatFlightChartLabel(run: SimRun): string {
  const title = formatRunLabel(run);
  if (recordedScalarIgnition(run)) return title;
  const multipleMounts = (run.delayResolution?.mounts?.length ?? 0) > 1
    || (validBatchMounts(run.batchMounts) && run.batchMounts.filter(m => m.motor !== null).length > 1);
  if (run.motorDisplayName === undefined || run.motorConfig?.startsWith('mixed') || multipleMounts
    || hasLegacyLaunchPeers(run) || run.batchLoadoutUnavailable) return title;
  if (nameIncludesMotorDelay(runMotorName(run), run.delayS)) return title;
  const delay = run.delayS === Infinity ? 'Plugged' : Number.isFinite(run.delayS) ? `${run.delayS} s delay` : '';
  return delay ? `${title} · ${delay}` : title;
}

/** A stored run's rocket, motor or manufacturer as a label reads it: a non-blank string, else ''. */
export function runLabelText(v: unknown): string {
  return typeof v === 'string' && v.trim() ? v : '';
}

export function runDisplayManufacturer(run: Pick<SimRun, 'manufacturer' | 'motorDisplayManufacturer'>): string {
  return (run.manufacturer === 'EX' && runLabelText(run.motorDisplayManufacturer)) || runLabelText(run.manufacturer);
}

/** Present the frozen imported makers without changing the recorded mount labels. */
export function displayRunLoadout<T extends Pick<SimRun, 'motorDisplayManufacturer' | 'batchMounts' | 'delayResolution'>
  & Partial<Pick<SimRun, 'manufacturer' | 'flownCurves'>>>(run: T): T {
  const maker = run.manufacturer === 'EX' ? runLabelText(run.motorDisplayManufacturer) : '';
  const mounts = run.batchMounts;
  if (!validBatchMounts(mounts)) return maker ? { ...run, manufacturer: maker } : run;
  if (!maker && !mounts.some(mount => mount.motorDisplayManufacturer)) return run;
  // Before makers were recorded per mount, only the reported motor's maker was known.
  const identities = maker && validDelayResolution(run.delayResolution)
    ? new Map(run.delayResolution.mounts.map(mount => [mount.mountId, mount.motorIdentity])) : undefined;
  const reportedId = mounts.find(mount => mount.role === 'candidate')?.mountId;
  const reportedIdentity = reportedId === undefined ? undefined : identities?.get(reportedId);
  const displayedNames = new Map<string, string>();
  const batchMounts = mounts.map(mount => {
    const identity = identities?.get(mount.mountId);
    const isReportedMotor = identity && reportedIdentity ? identity === reportedIdentity : mount.role === 'candidate';
    const mountMaker = mount.motorDisplayManufacturer ?? (isReportedMotor ? maker : '');
    if (!mount.motor || !mountMaker) return mount;
    const motor = displayedMountMotor(mount.motor, mountMaker);
    if (motor === mount.motor) return mount;
    displayedNames.set(mount.mountName, motor);
    return { ...mount, motor };
  });
  const withMaker = maker ? { ...run, manufacturer: maker } : run;
  if (!displayedNames.size) return withMaker;
  const flownCurves = Array.isArray(run.flownCurves) ? run.flownCurves.map(curve => {
    const motor = displayedNames.get(curve.mount);
    return motor === undefined ? curve : { ...curve, motor };
  }) : undefined;
  return { ...withMaker, batchMounts, ...(flownCurves ? { flownCurves } : {}) };
}

/**
 * When a run was flown, written so a stale one cannot pass for a fresh one.
 *
 * Same calendar day → the time alone; any other day → the date with it. The
 * history table used to print `toLocaleTimeString()` unconditionally, which made
 * a run from three days ago typographically identical to one flown a minute ago
 * — and the launch report showed no timestamp at all, so the panel a user
 * screenshots and forwards carried no date whatsoever. That is the single
 * strongest cue that a report predates the design, and it was invisible; it cost
 * two investigations on 2026-09-03.
 */
let historyClock: Intl.DateTimeFormat | undefined;
let historyDate: Intl.DateTimeFormat | undefined;
let historyDateYear: Intl.DateTimeFormat | undefined;
export const runDate = (date: Date, year: boolean) => {
  if (year) {
    historyDateYear ??= new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    return historyDateYear.format(date);
  }
  historyDate ??= new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return historyDate.format(date);
};

export function formatRunWhen(when: number, now: number = Date.now()): string {
  if (!Number.isFinite(when)) return 'an unknown time';
  const d = new Date(when);
  // isFinite alone lets 1e16 through, which is a finite number and an Invalid
  // Date; run history is JSON-parsed from localStorage with no validation of
  // `when`, so a corrupted entry would print "Invalid Date" into the report.
  if (!Number.isFinite(when) || Number.isNaN(d.getTime())) return 'an unknown time';
  const ref = new Date(now);
  // Format current local wall time through UTC formatters so a device timezone
  // change does not leave cached formatters using the old zone.
  const local = new Date(when - d.getTimezoneOffset() * 60000);
  if (Number.isNaN(local.getTime())) return d.toLocaleString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
  });
  const clock = (historyClock ??= new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: 'UTC' })).format(local);
  if (ref.toDateString() === d.toDateString()) return clock;
  // The YEAR matters: the store keeps 500 runs and never expires them, so
  // without it a run from last December reads exactly like one from a fortnight
  // ago — the very failure this function exists to prevent, one year out.
  return `${runDate(local, d.getFullYear() !== ref.getFullYear())}, ${clock}`;
}

/**
 * The same instant written to sit inside a sentence — "Flown **at 10:42 AM**",
 * "flown **on Sep 3 at 10:42 AM**".
 *
 * Separate from `formatRunWhen` because a table cell under a "When" header
 * supplies its own preposition and wants the seconds, while prose needs the
 * preposition and does not: nobody tells two flights apart by the eleventh
 * second, and "Flown 10:42:11 AM" reads as machine output rather than English.
 */
export function formatRunWhenProse(when: number, now: number = Date.now()): string {
  if (!Number.isFinite(when)) return 'at an unknown time';
  const d = new Date(when);
  if (!Number.isFinite(when) || Number.isNaN(d.getTime())) return 'at an unknown time';
  const ref = new Date(now);
  const clock = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (ref.toDateString() === d.toDateString()) return `today at ${clock}`;
  const date = d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() !== ref.getFullYear() ? { year: 'numeric' } : {}),
  });
  return `on ${date} at ${clock}`;
}

/**
 * What has changed in the design, motors or launch conditions since a run was
 * flown — the provenance a stored run is rendered with.
 *
 * Returns `null` when it cannot be told (no current design to compare against,
 * or a run stored before these keys existed). **Unknown is not a mismatch**: an
 * old run must not be accused of a difference we cannot see, the same rule
 * `runMatchesModel` already follows.
 */
export const AERO_MODEL_CHANGED = 'the aerodynamics model';

/**
 * Missing or partial delay evidence is unknown, never inferred from today's motor.
 * Pre-vector buildSimRun accepted meta.autoDelay but did not store it on SimRun.
 * Both Auto and fixed flights stored optimumDelayS/recommendedDelayS, so even
 * a single-mount scalar run cannot establish its policy from those numbers.
 */
function runMatchesDelayPolicy(run: SimRun, cur: DesignMatchKey): boolean | null {
  const r = delaysAtCurrentMounts(run, cur.mountPaths);
  if (!validDelayResolution(r) || !cur.delayMounts
    || r.mounts.length !== cur.delayMounts.length) return null;
  const recordedIds = new Set(r.mounts.map(m => m.mountId));
  if (!cur.delayMounts.every(m => recordedIds.has(m.mountId))) return null;
  const version = /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(run.appVersion ?? '');
  if (version) {
    const ignoreMissingCharge = Number(version[1]) === 0 && Number(version[2]) <= 290;
    return resolutionMatchesPolicy(r, cur.delayMounts, { ignoreMissingCharge });
  }
  return resolutionMatchesPolicy(r, cur.delayMounts)
    || resolutionMatchesPolicy(r, cur.delayMounts, { ignoreMissingCharge: true });
}

/** Join saved delay evidence to a reopened tree only by its recorded mount paths. */
export function delaysAtCurrentMounts(run: SimRun, currentPaths: DesignMatchKey['mountPaths']): DelayResolution | undefined {
  const resolution = run.delayResolution;
  if (!currentPaths || !run.positionKeys || !validDelayResolution(resolution)) return resolution;
  const ids = new Map([...currentPaths].map(([id, path]) => [path, id]));
  const mounts = resolution.mounts.map(mount => ({
    ...mount, mountId: mount.mountPath === undefined ? '' : ids.get(mount.mountPath) ?? '',
  }));
  if (mounts.some(mount => !mount.mountId)) return resolution;
  return { ...resolution, mounts };
}

export function replayMountsForRun(run: SimRun, tree: RocketTree, recordedPrimaryId: string) {
  if (!validDelayResolution(run.delayResolution)) return { primaryMountId: recordedPrimaryId, delayResolution: undefined };
  const delayResolution = delaysAtCurrentMounts(run, run.positionKeys ? motorMountPaths(tree) : undefined);
  const index = run.delayResolution.mounts.findIndex(mount => mount.mountId === recordedPrimaryId);
  return { delayResolution, primaryMountId: delayResolution?.mounts[index]?.mountId ?? recordedPrimaryId };
}

type ComparisonKeys = Pick<SimRun, 'designKey' | 'motorSetKey' | 'motorDataKey' | 'positionKeys'>;
type ComparisonRun = ComparisonKeys & Pick<SimRun, 'aeroModel' | 'rogersKbf'>;
type ShareComparisonKeys = ComparisonKeys & Pick<DesignMatchKey, 'nozzleShareDesignKeys'>;

export function hasPositionKeys(keys: ComparisonKeys): keys is ComparisonKeys & { positionKeys: RunPositionKeys } {
  return typeof keys.positionKeys?.designKey === 'string' && keys.positionKeys.designKey !== ''
    && typeof keys.positionKeys.motorSetKey === 'string' && keys.positionKeys.motorSetKey !== ''
    && typeof keys.positionKeys.motorDataKey === 'string' && keys.positionKeys.motorDataKey !== '';
}

function comparableDesignKey(run: ComparisonRun, cur: ShareComparisonKeys, positioned: boolean): string | undefined {
  const current = positioned ? cur.positionKeys!.designKey : cur.designKey;
  const saved = positioned ? run.positionKeys!.designKey : run.designKey;
  const shares = cur.nozzleShareDesignKeys;
  if (!shares || !run.aeroModel) return current;
  const other = positioned ? shares.positionedOther : shares.other;
  if (run.aeroModel !== 'classic' || run.rogersKbf) return shares.stampedWithShares ? current : other;
  // v0.258 stamped the selected mode's key even when Auto flew Classic.
  return saved === other ? other : current;
}

/** Evidence that addresses mount or stage IDs must still belong to those IDs. */
export function runMatchesSessionDesignKey(run: ComparisonRun, cur: ShareComparisonKeys): boolean {
  return !!run.designKey && run.designKey === comparableDesignKey(run, cur, false);
}

/** What a run stores of its position keys: the file key with them. */
export function recordedPositionKeys(key: Pick<DesignMatchKey, 'positionKeys' | 'fileKey'>): RunPositionKeys | undefined {
  const fileKey = key.positionKeys && key.fileKey?.();
  return key.positionKeys && fileKey ? { ...key.positionKeys, fileKey } : key.positionKeys;
}

/** Compare in the same key space, including when one record predates position keys. */
export function runComparisonKeys<T extends ShareComparisonKeys>(run: ComparisonRun, cur: T) {
  const positioned = hasPositionKeys(run) && hasPositionKeys(cur);
  const saved = positioned ? run.positionKeys! : run;
  const current = positioned ? cur.positionKeys! : cur;
  const designKey = comparableDesignKey(run, cur, positioned);
  return { saved, positioned, current: designKey === current.designKey ? current : { ...current, designKey } };
}

/**
 * Did this run fly this design? By the key of the tree in memory or, once the design was saved and opened again, by the text of its
 * file (Dec26:BX26-1). Both follow the nozzle-share policy of the model that flew; a Classic run may carry either (comparableDesignKey).
 */
export function sameFlownDesign(run: ComparisonRun, cur: ShareComparisonKeys & Pick<DesignMatchKey, 'fileKey'>): boolean {
  const { saved, current, positioned } = runComparisonKeys(run, cur);
  if (saved.designKey === current.designKey) return true;
  const file = positioned ? run.positionKeys?.fileKey : undefined;
  if (file === undefined || !cur.fileKey) return false;
  return file === cur.fileKey(true) || ((run.aeroModel ?? 'classic') === 'classic' && !run.rogersKbf && file === cur.fileKey(false));
}

/** A previous Auto hint belongs to this design and this mount's motor. */
export function previousAutoDelayRun(runs: readonly SimRun[], cur: DesignMatchKey, mountId: string,
  motor: MountMotor | undefined, motorIdentity: string | undefined,
): SimRun | undefined {
  return previousAutoDelayRuns(runs, cur, new Map([[mountId, { motor, motorIdentity }]])).get(mountId);
}

/** Find the first applicable Auto run for each requested mount in history order. */
export function previousAutoDelayRuns(runs: readonly SimRun[], cur: DesignMatchKey,
  mounts: ReadonlyMap<string, { motor: MountMotor | undefined; motorIdentity: string | undefined }>,
): Map<string, SimRun> {
  const previous = new Map<string, SimRun>();
  for (const run of runs) {
    if (previous.size === mounts.size) break;
    const { saved, current, positioned } = runComparisonKeys(run, cur);
    if (!sameFlownDesign(run, cur)) continue;
    const reopened = positioned && !runMatchesSessionDesignKey(run, cur);
    const delayResolution = delaysAtCurrentMounts(run, positioned ? cur.mountPaths : undefined);
    if (!validDelayResolution(delayResolution)) continue;
    const idsByPath = new Map<string, string>();
    if (reopened) for (const { mountId, mountPath } of run.delayResolution?.mounts ?? []) {
      if (mountPath && !idsByPath.has(mountPath)) idsByPath.set(mountPath, mountId);
    }
    let matchedRun: SimRun | undefined;
    for (const mount of delayResolution.mounts) {
      const { mountId } = mount;
      if (mount.mode !== 'auto' || previous.has(mountId)) continue;
      const requested = mounts.get(mountId);
      if (!requested) continue;
      const { motor, motorIdentity } = requested;
      if (reopened && saved.motorSetKey !== current.motorSetKey && mount.motorIdentity !== motorIdentity) continue;
      const path = reopened ? cur.mountPaths?.get(mountId) : undefined;
      const recordedId = reopened ? (path && idsByPath.get(path)) : mountId;
      if (!recordedId) continue;
      if (run.motorDataKeys && typeof run.motorDataKeys === 'object' && !Array.isArray(run.motorDataKeys)) {
        const key = ownEntry(run.motorDataKeys, recordedId);
        // The fingerprint itself includes the mount ID. Use the recorded ID for
        // the current curve at the same path so the hashes are comparable.
        const currentKey = reopened && motor ? motorDataKeyOf([[recordedId, motor]]) : ownEntry(cur.motorDataKeys, mountId);
        if (key === undefined || key !== currentKey) continue;
      } else if (saved.motorDataKey !== undefined
        ? saved.motorDataKey !== current.motorDataKey
        : cur.scaledCurveMounts?.includes(mountId)
          || (saved.motorSetKey !== current.motorSetKey && mount.motorIdentity !== motorIdentity)) continue;
      matchedRun ??= { ...run, delayResolution };
      previous.set(mountId, matchedRun);
    }
  }
  return previous;
}

/** Available per-mount fingerprints remain motor evidence, independent of delay policy. */
export function motorDataKeysMatch(saved: SimRun['motorDataKeys'], current: DesignMatchKey['motorDataKeys']): boolean {
  return saved === undefined || (saved !== null && typeof saved === 'object' && !Array.isArray(saved)
    && Object.entries(saved).every(([id, key]) => typeof key === 'string' && key === current?.[id]));
}

export function hasScaledCurveEvidence(dataKey: string | undefined, mountKeys: SimRun['motorDataKeys'],
  scaledMounts: readonly string[] = []): boolean {
  return !!dataKey || scaledMounts.every(id => {
    const key = ownEntry(mountKeys, id);
    return typeof key === 'string' && key.length > 0;
  });
}

/** Compare a recorded result without requiring the original time series to be reproducible. */
export function changedSinceRun(run: SimRun, cur: DesignMatchKey | null): string[] | null {
  if (!cur) return null;
  // The saved keys must identify the current design and loadout. Two physical
  // motors rule out order-dependent thrust sums even on clustered mounts.
  let orderOnly = false;
  const { saved, current } = runComparisonKeys(run, cur);
  if (cur.motorRecoveryOrderOnly === true && saved.designKey === current.designKey && saved.motorSetKey === current.motorSetKey) {
    if (!run.batch && !run.motorConfig && !run.importedSummary && validBatchMounts(run.batchMounts)) {
      // Older Launch totals counted installed motors, including Never mounts.
      const firingCount = run.batchMounts.reduce((sum, mount) =>
        mount.role === 'empty' || mount.ignition !== undefined ? sum : sum + mount.count, 0);
      orderOnly = firingCount === 2 && launchMountCountsMatch(run);
    } else {
      orderOnly = run.motorCount === 2 && (run.completeMotorCount === true || launchMountCountsMatch(run));
    }
  }
  const changed = compareRun(run, cur, { includeSeriesRevisions: !orderOnly });
  if (!changed?.length || hasPositionKeys(run) || !hasPositionKeys(cur) || runMatchesSessionDesignKey(run, cur)
    || (saved.motorSetKey && saved.motorSetKey === current.motorSetKey)) return changed;
  // The old keys include session IDs. A reopened copy can have different keys
  // even when the design and motors are identical.
  const uncertain = (change: string) => change === 'the design' || change === DESIGN_OR_UNLOADED_NOZZLES || change === 'the motor';
  return changed.some(uncertain) ? [LEGACY_RUN_MATCH_UNCHECKED, ...changed.filter(change => !uncertain(change))] : changed;
}

const DESIGN_OR_UNLOADED_NOZZLES = 'the design (or only its nozzle data, which the app could not load)';

function compareRun(
  run: SimRun, cur: DesignMatchKey | null,
  options?: PhysicsRevisionOptions,
  recordedDelaysMatch = false,
): string[] | null {
  if (!cur) return null;
  const { saved, current, positioned } = runComparisonKeys(run, cur);
  const changed: string[] = [];
  // A key the run does not carry cannot be compared — but one that IS carried
  // and differs is a real mismatch worth naming, so a partial run still reports.
  if (saved.designKey && !sameFlownDesign(run, cur)) changed.push(cur.nozzleDataMissing
    ? DESIGN_OR_UNLOADED_NOZZLES : 'the design');
  if (saved.motorSetKey && saved.motorSetKey !== current.motorSetKey) {
    // The motor-set key ends in a `|hw:<0.1 g>` term when a weighed pad mass
    // carries hardware (motorSetKeyOf, above). Split it off before comparing:
    // a run flown before the weighing differs ONLY in that term, and saying
    // "the motor changed" over it would send the user to check a motor that
    // is exactly the one loaded (v0.118). The last `|hw:` is the split point
    // — the motor half is joined by `|` itself.
    const motorsOf = (key: string) => {
      const at = key.lastIndexOf(HW_TERM);
      return at === -1 ? key : key.slice(0, at);
    };
    changed.push(motorsOf(saved.motorSetKey) !== motorsOf(current.motorSetKey) ? 'the motor' : 'the weighed pad mass');
  }
  if (((saved.motorDataKey !== undefined && saved.motorDataKey !== current.motorDataKey)
    || (!positioned && !motorDataKeysMatch(run.motorDataKeys, cur.motorDataKeys))) && !changed.includes('the motor')) {
    changed.push('the motor');
  }
  const delayMatch = recordedDelaysMatch || runMatchesDelayPolicy(run, cur);
  if (delayMatch === false && !changed.includes('the motor')) changed.push('the motor delay policy');
  if (run.conditionsKey && !sameConditions(run.conditionsKey, cur.conditionsKey)) {
    changed.push('the launch conditions');
  }
  // The model is part of "does this still describe my rocket". Leaving it out
  // let the header print "matches the design as it stands" directly beneath a
  // banner saying the numbers were flown on a different model and are not
  // comparable — two lines a finger-width apart contradicting each other.
  const modelMatch = runMatchesModel(run, cur);
  if (modelMatch === false) changed.push(AERO_MODEL_CHANGED);
  // The kernel's own physics is part of "does this still describe my rocket"
  // too, and nothing above can see it — see SimRun.nozzleStages (2026-09-08).
  // Legacy runs without a designKey cannot be attributed to this tree.
  // Current batch rows carry it and receive the same physics checks as Launch.
  if (run.designKey && !runCarriesNozzleStamp(run, cur)) changed.push(PRESSURE_THRUST_CHANGED);
  if (run.designKey && !runCarriesPhysicsRevision(run, cur, options)) {
    // Name only the revisions this run predates that reach this design; a caller
    // with the bare boolean cannot say which, and keeps the generic line.
    changed.push(...(cur.physicsRevisions
      ? physicsChangeLabels(physicsRevisionsMissed(run, cur, options)) : [KERNEL_PHYSICS_CHANGED]));
  }
  if (changed.length > 0) return changed;

  // NOTHING DIFFERS — but silence and a clean bill of health are not the same
  // claim, and only the second one can be wrong. Clearing a run requires every
  // design, motor-set and conditions key, delay policy and model to be known.
  // Older batch rows carried conditions alone; current batch rows carry all
  // the match keys.
  const complete = !!run.designKey && !!run.motorSetKey && !!run.conditionsKey
    && delayMatch === true && modelMatch === true
    && hasScaledCurveEvidence(saved.motorDataKey, run.motorDataKeys, cur.scaledCurveMounts);
  return complete ? [] : null;
}

/** "a", "a and b", "a, b and c" — for naming what changed without a bare list. */
export function listAnd(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]!}`;
}

export function runMatchesDesign(run: SimRun, cur: DesignMatchKey, options?: PhysicsRevisionOptions): boolean {
  // Unknown evidence (null) refuses a match just as a named change does.
  return compareRun(run, cur, options)?.length === 0;
}

/** Replay the recorded settings when the design and flown motor provenance match. */
export function runMatchesReplayDesign(run: SimRun, cur: DesignMatchKey,
  assigned: readonly (readonly [string, MountMotor])[], primaryId: string, tree: RocketTree,
  delayMounts?: readonly DelayMount[]): boolean {
  const replay = replayMountsForRun(run, tree, primaryId);
  return validDelayResolution(replay.delayResolution)
    && canReplayDelays(replay.delayResolution, assigned, replay.primaryMountId, run.delayS, true, tree, delayMounts)
    && compareRun(run, cur, undefined, true)?.length === 0;
}

/**
 * One spelling of "which aerodynamics model produced this", used by the launch
 * report's detail row and by the stale-run banner, so the two cannot drift.
 * Each label leads with the model's name from AERO_NAME, the table every
 * selector reads (K2), and adds any description after " — ".
 */
export function aeroModelLabel(
  aeroModel: SimRun['aeroModel'], rogersKbf?: boolean,
): string {
  switch (aeroModel) {
    case 'hybrid': return AERO_NAME.hybrid;
    case 'supersonic': return aeroOptionLabel('supersonic', "the app's extended model");
    case 'auto-supersonic': return aeroOptionLabel('supersonic', 'chosen by Auto');
    // ONE NAME for the parity model (Eric, 2026-09-21): the same
    // "Classic Extended Barrowman" the selector, the batch dropdown, the
    // vitals strip and the guide all use. The default model takes the name
    // Preferences gives it (audit 2026-09-22): "Classic Extended Barrowman +
    // Rogers Kbf" read as the parity model plus one term, so a reader put the
    // whole difference from desktop 24.12 down to Kbf.
    case 'classic': return typeof rogersKbf !== 'boolean' ? 'Classic (Kbf not recorded)'
      : rogersKbf ? AERO_NAME.kbf : AERO_NAME.eb;
    default: return '—';
  }
}

/** The same label for the model the app is set to fly RIGHT NOW. */
export function currentModelLabel(cur: {
  aeroMode: 'classic' | 'supersonic' | 'auto' | 'hybrid';
  effectiveKbf: boolean;
  autoSupersonic: boolean;
}): string {
  if (cur.aeroMode === 'hybrid') return aeroModelLabel('hybrid');
  if (cur.aeroMode === 'supersonic') return aeroModelLabel('supersonic');
  if (cur.aeroMode === 'auto') {
    return cur.autoSupersonic
      ? aeroModelLabel('auto-supersonic')
      : aeroOptionLabel('auto', `${cur.effectiveKbf ? AERO_NAME.kbf : AERO_NAME.eb} until Mach 0.9`);
  }
  return aeroModelLabel('classic', cur.effectiveKbf);
}

/**
 * Was the RASAero pressure-thrust term live on this flight? (2026-09-08.)
 *
 * The kernel gates it on exactly the base-drag half's condition — Rogers Kbf
 * OR the supersonic model, off under Classic Extended Barrowman — reading both
 * flags straight off the calculator the stepper is handed. There is no export
 * and no per-run switch to ask, so the app answers from the two stamps every
 * run already carries. That is not a guess: `rogersKbfFor` records the
 * EFFECTIVE Kbf flag the kernel was given, and 'supersonic'/'auto-supersonic'
 * are the same physics under two names (see `runMatchesModel`).
 *
 * Deliberately a disjunction: either flag alone admits the term. Deliberately
 * `=== true` on `rogersKbf`: it is absent on runs before v0.033, and an
 * unknown must not be read as "the term was on".
 */
export function pressureThrustActive(run: Pick<SimRun, 'aeroModel' | 'rogersKbf'>): boolean {
  return run.aeroModel === 'hybrid' || run.aeroModel === 'supersonic' || run.aeroModel === 'auto-supersonic'
    || run.rogersKbf === true;
}

/**
 * Can this stored run still be re-flown or exported now that the kernel adds
 * pressure thrust? (2026-09-08.)
 *
 * `false` for exactly one case: the design on screen carries a nozzle on a
 * motorised stage, the model the app is set to admits the term, and the run
 * carries no `nozzleStages` stamp — which means it was flown by a build that
 * did not have the term. Its stored apogee and the flight a re-fly would draw
 * are then different numbers, by up to +27.6 % on the corpus, and none of
 * `designKey`/`motorSetKey`/`conditionsKey` can see the difference because
 * none of them hashes the kernel.
 *
 * `true` everywhere else, and deliberately so:
 * - no nozzle on the current design ⇒ the term was never spent, so an old run
 *   is exactly reproducible;
 * - Classic Extended Barrowman ⇒ the term is off, and a Classic run's numbers
 *   did not move at all (proven bit-identical across the two kernels on six
 *   tester designs);
 * - the run HAS the stamp ⇒ it was flown by this physics.
 *
 * Refusal is the safe direction and is the rule already applied to an unknown
 * aerodynamics model in {@link runMatchesDesign}.
 */
export function runCarriesNozzleStamp(
  run: Pick<SimRun, 'nozzleStages'>,
  cur: { hasNozzle?: boolean; aeroMode: 'classic' | 'supersonic' | 'auto' | 'hybrid';
    effectiveKbf: boolean; autoSupersonic: boolean },
): boolean {
  if (cur.hasNozzle !== true) return true;
  const termLive = cur.aeroMode === 'hybrid' || cur.aeroMode === 'supersonic'
    || (cur.aeroMode === 'auto' && cur.autoSupersonic)
    || cur.effectiveKbf;
  if (!termLive) return true;
  return (run.nozzleStages?.length ?? 0) > 0;
}

/** Named in the staleness banner when {@link runCarriesNozzleStamp} refuses. */
export const PRESSURE_THRUST_CHANGED = 'the motor thrust model';

/**
 * One kernel physics change a saved run may predate. `affects` is tested on every
 * component; `affectsTree` is for a change whose reach depends on ownership
 * (which stage a mount belongs to, whether a motor sits in a pod), which a
 * one-node test cannot see. `description` finishes "the … physics" in the banner.
 */
export interface PhysicsRevision {
  id: string;
  description: string;
  affects?: (n: ComponentNode) => boolean;
  affectsTree?: (tree: RocketTree, installedMounts?: ReadonlyMap<string, MountMotor>) => boolean;
  affectsModel?: (model: AtmosphereModel) => boolean;
  /** Run-level reach, read from what the run recorded (C18: its peak Mach). Absent evidence counts as reached. */
  affectsRun?: (run: RevisionRunEvidence) => boolean;
  atmosphereOnly?: boolean;
  /** Whether the Auto delays and recovery events of a run it reaches are in doubt too. Absent: always. */
  affectsStaging?: (run: RevisionRunEvidence) => boolean;
  seriesOnly?: boolean;
  shippedRelease?: number;
  ambiguous?: boolean;
}

/** What a stored run recorded that a revision's {@link PhysicsRevision.affectsRun} may read. */
export interface RevisionRunEvidence extends TumbleRunEvidence { maxMach?: number; maxRollRateRadS?: number | null }

const MOTOR_RECOVERY_ORDER_REVISION = 'motor-recovery-order-v7a';

function hasDelayedMotorIgnition(tree: RocketTree, installed?: ReadonlyMap<string, MountMotor>): boolean {
  if (!installed?.size) return false;
  const serial = stages(tree);
  const launchStage = serial.at(-1)?.id;
  const ownerOf = kernelStageIdByNode(tree);
  const upperOf = new Map<string, string>();
  const parallel = new Set<string>();
  const visit = (node: ComponentNode, stageId: string): void => {
    if (node.type === 'parallelstage' && node.id) {
      upperOf.set(node.id, stageId);
      parallel.add(node.id);
      stageId = node.id;
    }
    node.children?.forEach(child => visit(child, stageId));
  };
  serial.forEach((stage, i) => {
    if (!stage.id) return;
    const upper = serial[i - 1]?.id;
    if (upper) upperOf.set(stage.id, upper);
    visit(stage, stage.id);
  });

  const burnoutTargets = new Set<string>();
  const ejectionTargets = new Set<string>();
  const staged: { stage: string; event: 'burnout' | 'ejectioncharge' }[] = [];
  for (const [id, motor] of installed) {
    const stage = ownerOf.get(id);
    if (!stage) continue;
    const event = knownIgnitionEvent(motor.ignition.event);
    if (event === 'launch' || (event === 'automatic' && (stage === launchStage || parallel.has(stage)))) {
      if (motor.ignition.delay > 0) return true;
      const upper = upperOf.get(stage);
      if (!upper) continue;
      burnoutTargets.add(upper);
      const charge = mountedDelaySelection(motor, { tree, mountId: id });
      if (charge.auto || Number.isFinite(charge.delay)) {
        const sourceStage = serial.find(node => node.id === stage);
        const separationEvent = sourceStage?.['separationEvent'];
        const separationDelay = sourceStage?.['separationDelay'] ?? 0;
        // An earlier burnout separation sends a fixed charge to the detached branch.
        const separatesBeforeCharge = !charge.auto
          && typeof separationEvent === 'string' && separationEvent.toLowerCase() === 'burnout'
          && typeof separationDelay === 'number' && separationDelay < charge.delay;
        if (!separatesBeforeCharge) ejectionTargets.add(upper);
      }
    } else if (event === 'automatic' || event === 'ejectioncharge' || event === 'burnout') {
      staged.push({ stage, event: event === 'automatic' ? 'ejectioncharge' : event });
    }
  }
  // The first airstart in any ignition cascade needs a launch-lit source.
  return staged.some(({ stage, event }) => (event === 'burnout' ? burnoutTargets : ejectionTargets).has(stage));
}

/** Append revisions in flight order; each entry names only the designs it changes. */
const PHYSICS_REVISIONS: readonly PhysicsRevision[] = [
  { id: 'guide-clearance-transition-mass-v1', description: 'launch-guide and transition-shoulder', affects: (n) => n.type === 'launchlug' || n.type === 'railbutton' || (n.type === 'transition' && (Number(n['foreShoulderThickness']) > 0 || Number(n['aftShoulderThickness']) > 0)) },
  { id: 'two-button-guidance-v2', description: 'rail-button guidance', affects: (n) => n.type === 'railbutton' },
  // v0.144: roll inertia about the true CG axis. Only a design that can roll —
  // a canted fin — flies differently; see hasRollForcing.
  { id: 'true-cg-roll-inertia-v3', description: 'roll-inertia', affectsTree: (t) => affectsRollInertia(t) && hasRollForcing(t) },
  // v0.144: a strap-on's own nozzle exit reaches the kernel (auto-filled).
  { id: 'strap-on-nozzle-v4', description: 'strap-on nozzle', affectsTree: affectsStrapOnNozzle },
  // v0.144: a pods-only stage's base-drag credit spreads over the pods' bases.
  { id: 'pods-only-base-drag-v5', description: 'pods-only base-drag', affectsTree: affectsPodsOnlyBase },
  // v6 spans both sides of the aero release; that stamp alone cannot date it.
  { id: 'transonic-ogive-aero-v6a', description: 'transonic and ogive aerodynamics',
    affects: n => ['nosecone', 'trapezoidfinset', 'ellipticalfinset', 'freeformfinset'].includes(n.type),
    affectsModel: usesGeopotentialIsa },
  // K6: the kernel bridge now forwards recovery-part radial placement.
  // Sideways offsets change pitch/yaw inertia through RigidBody.rebase's Iyy,
  // even without fin cant; conservatively flag every nonzero recovery offset.
  { id: 'recovery-radial-mass-v6', description: 'recovery-part placement', affectsTree: hasRecoveryRadialOffset },
  { id: 'geopotential-isa-v7', description: 'atmosphere', affectsModel: usesGeopotentialIsa, atmosphereOnly: true },
  { id: MOTOR_RECOVERY_ORDER_REVISION, description: 'motor and recovery ordering', shippedRelease: 218, seriesOnly: true,
    // Mixed thrust can change sampling, two mounts can reorder simultaneous
    // events, and three overlapping recovery devices can change descent.
    affectsTree: (tree, installed) => (installed?.size ?? motorMounts(tree).length) >= 2
      || flownRecoveryDevices(tree).filter(device => device.deployEvent !== 'never').length >= 3 },
  { id: 'post-separation-generated-drag-v8', description: 'post-separation protuberance and shroud drag',
    affectsTree: tree => {
      let generatedDrag = false;
      let separable = stages(tree).length > 1;
      const visit = (n: ComponentNode): void => {
        if (['protuberance', 'fairing'].includes(n.type)) generatedDrag = true;
        // A pod set is not a stage and never separates; only a strap-on can.
        if (n.type === 'parallelstage') separable = true;
        n.children?.forEach(visit);
      };
      tree.components.forEach(visit);
      return separable && generatedDrag;
    } },
  { id: 'burning-motor-nozzle-share-v9', description: 'burning-motor nozzle area',
    affectsTree: (tree, installed) => affectsBurningNozzles(tree, installed && new Set(installed.keys())),
    affectsModel: usesGeopotentialIsa },
  { id: 'radius-ring-instances-v10', description: 'repeated ring and bulkhead mass',
    affects: n => (n.type === 'centeringring' || n.type === 'bulkhead') && lineInstanceCount(n) > 1
      && !(num(n, 'instanceSeparation', 0) === 0 && numOrNull(n, 'overrideMass') !== null) },
  { id: 'inline-pod-base-drag-v11', description: 'in-line pod base drag',
    affectsTree: tree => {
      const visit = (n: ComponentNode): boolean =>
        (n.type === 'podset' && flownInstanceCount(n) === 1
          && (n['radiusMethod'] === 'coaxial'
            || (n['radiusMethod'] === 'free' && num(n, 'radiusOffset', 0) === 0)))
        || (n.children ?? []).some(visit);
      return tree.components.some(visit);
    } },
  { id: 'custom-surface-roughness-v12', description: 'custom surface roughness',
    affectsTree: tree => {
      const visit = (node: ComponentNode, parent?: ComponentNode): boolean => surfaceRoughnessOf(node, parent) !== undefined
        || (node.children ?? []).some(child => visit(child, node));
      return tree.components.some(node => visit(node));
    } },
  { id: 'delayed-thrust-knots-v13', description: 'delayed motor thrust-curve timing',
    affectsTree: hasDelayedMotorIgnition },
  // C17 (Eric, 2026-12-14: "go on C17 A"): below Mach 1.05 the exposed body base takes the
  // lower of the old law and 0.136 in every non-Classic model (the kernel's non-Classic
  // boundary, the same one the atmosphere follows). Nearly every design has an aft base and
  // the reach depends on the flown Mach, so every Kbf, Supersonic, Hybrid or Auto run is
  // stale; Classic runs are not.
  { id: 'body-base-law-a-v14', description: 'body-base drag', affectsModel: usesGeopotentialIsa },
  // C12 (Eric, 2026-12-15: "go on C12 (a)"): pitch and yaw damping about the CG, out-of-plane
  // damping switched on and linear rotary damping added, in every non-Classic model (the same
  // kernel boundary). Every flight that pitches or yaws at all moves, so every Kbf, Supersonic,
  // Hybrid or Auto run is stale; Classic runs are not.
  { id: 'pitch-damping-arm-linear-v15', description: 'pitch and yaw damping', affectsModel: usesGeopotentialIsa },
  // C18 (Eric, 2026-12-15: "go on ... C18 (b)"): above Mach 1.05 the base behind a part that
  // narrows at 16 deg or less takes the boat-tail cube law (A16), in Supersonic, Hybrid and Auto
  // once it re-flies Supersonic; Rogers Kbf and Classic do not change. Scoped by model, by
  // geometry (a superset: see affectsSupersonicBoatTail) and by the run's recorded peak Mach.
  { id: 'boat-tail-base-a16-v16', description: 'boat-tail base drag',
    affectsTree: affectsSupersonicBoatTail, affectsModel: usesSupersonicBoatTail, affectsRun: boatTailRunReached },
  // v0.265 (Tier 0 row 203): pressure thrust and base-drag relief fade with the motor's thrust
  // instead of stopping in one step at burnout. Every model except Classic.
  { id: 'nozzle-fade-v17', description: 'nozzle thrust at the end of the burn',
    affectsTree: affectsNozzleFade, affectsModel: usesGeopotentialIsa },
  // Tier 0 row 226 (Eric, 2026-12-28: yes): an airframe whose CP is behind its CG even broadside no
  // longer tumbles once its motors are out. Every model, Classic too: the rule belongs to the flight
  // events, not to the aerodynamics. Only a flight that tumbled can differ.
  { id: 'tumble-gate-v18', description: 'tumbling', affectsModel: () => true, affectsRun: tumbleGateRunReached,
    affectsStaging: tumbleGateReachedStaging },
  // CORD-25-1: a shock cord of exactly 25 mm weighed as 400 mm. Every model, Classic too.
  { id: 'cord-length-25-mm-v19', description: 'shock-cord mass', affects: isCordOfDefaultPack },
  // Tier 0 row 230 (Eric, 2027-01-01: "make the corrected roll the default in every model except
  // Classic"): roll force and roll damping of flat fins corrected together. Two entries, because its reach is
  // read from two places. Every flight of a design with cant moves. Without cant only a flight that
  // turns a little from hard pitching can: see rollDampingRunReached.
  { id: 'roll-damping-v20', description: 'roll damping', affectsTree: tree => hasFlatFins(tree) && !hasFlatFinCant(tree),
    affectsModel: usesGeopotentialIsa, affectsRun: rollDampingRunReached },
  { id: 'canted-fin-roll-v21', description: 'canted-fin roll',
    affectsTree: hasFlatFinCant, affectsModel: usesGeopotentialIsa },
];
export const PHYSICS_REVISION = PHYSICS_REVISIONS[PHYSICS_REVISIONS.length - 1]!.id;

/**
 * One banner entry per revision — "the roll-inertia physics" — so the banner's
 * own list joins them; a description can itself contain "and", which one joined
 * sentence would muddle.
 */
export function physicsChangeLabels(revisions: readonly PhysicsRevision[]): string[] {
  return revisions.map((r) => r.ambiguous ? MAY_PREDATE_TRANSONIC : `the ${r.description} physics`);
}
const MAY_PREDATE_TRANSONIC = 'this run may predate the transonic and ogive aerodynamics physics';
export const LEGACY_RUN_MATCH_UNCHECKED = 'the match with the current design and motors cannot be checked for this older run';

/** Keep uncertain provenance separate from changes the stored evidence proves. */
export function describeRunChanges(changes: readonly string[], since = 'since'): string {
  const uncertain: readonly string[] = changes.filter(change => change === MAY_PREDATE_TRANSONIC || change === LEGACY_RUN_MATCH_UNCHECKED);
  const known = changes.filter(change => !uncertain.includes(change));
  return [known.length ? `${listAnd(known)} changed ${since}` : '', ...uncertain].filter(Boolean).join('; ');
}
/** For a caller with only the boolean, which cannot say which revisions apply. */
export const KERNEL_PHYSICS_CHANGED = 'the simulator’s physics';

export function physicsRevisionsFor(
  tree: RocketTree, assigned?: readonly (readonly [string, MountMotor])[], refusedMountIds?: readonly string[],
): string[] {
  const installed = assigned && new Map(installedMounts(assigned, refusedMountIds));
  return PHYSICS_REVISIONS.filter(({ affects, affectsTree }) => {
    if (affectsTree) return affectsTree(tree, installed);
    const visit = (n: ComponentNode): boolean => (affects?.(n) ?? false) || (n.children ?? []).some(visit);
    return tree.components.some(visit);
  }).map(({ id }) => id);
}

interface PhysicsRevisionOptions {
  /** Auto delays and recovery events retain their evidence across atmosphere-only changes. */
  includeModelRevisions?: boolean;
  /** Recorded evidence can be read without regenerating series. */
  includeSeriesRevisions?: boolean;
}

/** The revisions a run predates that reach the current design, in flight order. */
export function physicsRevisionsMissed(
  run: Pick<SimRun, 'physicsRevision' | 'aeroModel' | 'rogersKbf' | 'exportContext'> & RevisionRunEvidence,
  cur: Pick<DesignMatchKey, 'aeroMode' | 'effectiveKbf' | 'autoSupersonic'> & { requiresPhysicsRevision?: boolean; physicsRevisions?: readonly string[] },
  options?: PhysicsRevisionOptions,
): PhysicsRevision[] {
  // The legacy boolean carries geometry evidence only. Ignition timing
  // requires the explicit revisions derived from the assigned motors.
  const affected = cur.physicsRevisions
    ?? (cur.requiresPhysicsRevision === true ? ['inline-pod-base-drag-v11'] : []);
  const flownIndex = PHYSICS_REVISIONS.findIndex(({ id }) => id === run.physicsRevision);
  const runModel: AtmosphereModel = { aeroMode: run.aeroModel, effectiveKbf: run.rogersKbf };
  const unknownModel = !run.aeroModel || (run.aeroModel === 'classic' && run.rogersKbf === undefined);
  const version = /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(run.exportContext?.appVersion ?? '');
  const major = Number(version?.[1]), release = Number(version?.[2]);
  // The revision's last aero change, 1b01e5ce (the signed Kbf ogive blend),
  // first shipped in v0.180 (release commit 4cc4b1e8), not v0.179.
  const aeroShipped = Number.isSafeInteger(major) && Number.isSafeInteger(release)
    ? major > 0 || release >= 180 : undefined;
  const v6Aero = (id: string) => id === 'transonic-ogive-aero-v6a' && run.physicsRevision === 'recovery-radial-mass-v6';
  return PHYSICS_REVISIONS.filter(({ id, affectsModel, affects, affectsTree, affectsRun, affectsStaging, atmosphereOnly, seriesOnly, shippedRelease }, i) => (i > flownIndex || v6Aero(id))
    && !(v6Aero(id) && aeroShipped === true)
    && !(affectsRun && !affectsRun(run))
    && !(seriesOnly && options?.includeSeriesRevisions === false)
    && !(shippedRelease !== undefined && (major > 0 || release >= shippedRelease))
    && (affectsModel ? (options?.includeModelRevisions !== false || !(atmosphereOnly || (affectsStaging && !affectsStaging(run))))
      && (!(affects || affectsTree) || affected.includes(id))
      && affectsModel(cur) && (unknownModel || affectsModel(runModel)) : affected.includes(id)))
    .map(revision => v6Aero(revision.id) && aeroShipped === undefined ? { ...revision, ambiguous: true } : revision);
}

export function requiresPhysicsRevision(tree: RocketTree): boolean {
  return physicsRevisionsFor(tree).some(id => PHYSICS_REVISIONS.some(r => r.id === id && !r.affectsModel));
}

export function runCarriesPhysicsRevision(
  run: Pick<SimRun, 'physicsRevision' | 'aeroModel' | 'rogersKbf' | 'exportContext'> & RevisionRunEvidence,
  cur: Pick<DesignMatchKey, 'aeroMode' | 'effectiveKbf' | 'autoSupersonic'> & { requiresPhysicsRevision?: boolean; physicsRevisions?: readonly string[] },
  options?: PhysicsRevisionOptions,
): boolean {
  return physicsRevisionsMissed(run, cur, options).length === 0;
}

/**
 * Whether a stored run was flown on the model the app is set to now.
 *
 * Returns `null` — unknown, do NOT flag — when the run predates the field that
 * would answer it: `aeroModel` is absent before v0.025, and `rogersKbf` before
 * v0.033. An absent field must never render as a mismatch; the app would be
 * accusing old runs of a difference it cannot see.
 */
export function runMatchesModel(
  run: Pick<SimRun, 'aeroModel' | 'rogersKbf' | 'hybridBand'>,
  cur: { aeroMode: 'classic' | 'supersonic' | 'auto' | 'hybrid'; effectiveKbf: boolean; autoSupersonic: boolean },
): boolean | null {
  if (!run.aeroModel) return null;
  if (run.aeroModel === 'hybrid' || cur.aeroMode === 'hybrid') {
    return run.aeroModel === 'hybrid' && cur.aeroMode === 'hybrid'
      && (!run.hybridBand || (validHybridBand(run.hybridBand)
        && run.hybridBand.every((v, i) => v === APP_HYBRID_BAND[i])));
  }
  // 'supersonic' and 'auto-supersonic' are the SAME physics — the second only
  // records that Auto chose it rather than the user. Treating them as
  // different would put a "flown on a different model" banner on a flight
  // whose numbers are identical.
  const runSupersonic = run.aeroModel === 'supersonic' || run.aeroModel === 'auto-supersonic';
  const nowSupersonic = cur.aeroMode === 'supersonic'
    || (cur.aeroMode === 'auto' && cur.autoSupersonic);
  if (nowSupersonic || runSupersonic) return runSupersonic === nowSupersonic;
  // Both classic. Kbf is the only remaining difference, and it is real — it
  // moves CP, stability and drag.
  if (run.rogersKbf === undefined) return null;
  return run.rogersKbf === cur.effectiveKbf;
}

/**
 * A short, stable hash. FNV-1a, base-36 — enough to tell "this is the same
 * design/motor set" from "this is a different one" in a stored run, and short
 * enough that 500 of them do not bloat localStorage the way the raw JSON
 * projection would.
 */
export function shortHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/**
 * Every launch condition that changes a flight, in one comparable string.
 * `windAvg` and `timeStepS` were already recorded individually; rod length,
 * rod angle, altitude, temperature, pressure and latitude were not, and all of
 * them move the numbers.
 */
export function conditionsKeyOf(launch: LaunchConditions): string {
  const l = { ...launch } as unknown as Record<string, unknown>;
  delete l['windProfileSource'];
  delete l['cdx1PressureConversion'];
  if (launch.windLevels?.length) {
    l['windLevels'] = JSON.stringify(launch.windLevels.map((v) =>
      [v.altitude, v.speed, v.direction, v.standardDeviation ?? 0]));
    // The kernel ignores single-level scalars when flying a profile. Imported
    // surface-vector roundoff must not invalidate a run with identical levels.
    delete l['windAverage'];
    delete l['windStdDev'];
  } else delete l['windLevels'];
  // THE PAD'S AIR AS FLOWN (seam review of audit 2026-09-22). Since the audit
  // `kernelSimOptions` flies the pad through `padAir`: a temperature or
  // pressure outside the panel's envelope flies blank and the altitude is
  // clamped. Hashed as stored, a run flown before that at such a value (a
  // v0.137 .CDX1 import with hPa in the in-Hg field: 39.75 m) kept matching,
  // and Show charts and the CSV re-flew it at the site's standard day
  // (280.38 m) under its name. Only a stored value the flight does NOT fly is
  // re-spelled — as the blank or the clamped figure it flies — so every
  // in-envelope key, and so every run in the history flown at one, is
  // byte-identical to before, while a run stored at an out-of-envelope value
  // now reads as "the launch conditions" changed.
  const flown: Record<string, unknown> = padFieldsAsFlown(launch);
  for (const k of ['launchAltitudeM', 'temperatureC', 'pressureHPa']) {
    if (l[k] != null && l[k] !== flown[k]) l[k] = flown[k];
  }
  // LONGITUDE IS NEVER HASHED (weather build, step 3; review of 2026-09-23).
  // It moves no flight number — gravity and the Coriolis term read latitude
  // only, and simReport.kernel.test flies −80.6, 10 and −119.355 to one apogee,
  // top speed and flight time — so it is not "a launch condition that changes a
  // flight", and a key that carried it would accuse a run of a difference that
  // is not there. Folding only a blank or −80.6 (the first build) was not
  // enough: the reader before this field ignored <launchlongitude>, so every
  // run flown from a desktop .ork was keyed WITHOUT the file's longitude, and
  // reopening that file now reads it (16 of the 29 local .ork files with
  // launch conditions state a real one, −119.11 to +80.13). Each of those runs
  // then read "flown with different launch conditions", lost Show charts, and
  // dropped out of an exported .ork — on the reopen the app's own post-release
  // notice asks for. Dropped outright, every stored key is byte-identical to
  // before the field whatever the file said. What a re-fly draws differently
  // is the flight data's λ column alone, which then follows the Longitude the
  // design holds now: where the design says the pad is.
  delete l['longitudeDeg'];
  // Explicit on and absent are the same flight, including pre-toggle saved runs.
  if (l['launchGuideAllowance'] !== false) delete l['launchGuideAllowance'];
  // A ROD AIM THAT FLIES AS AIM 0 IS NO AIM (weather build, step 2; decision
  // D9). Absent, 0, a whole turn, NaN, and ANY aim on a vertical rod hand the
  // kernel no rodDirection at all (`flownRodAimDeg`, the predicate
  // `kernelSimOptions` spreads it by), so they are one flight and must be one
  // key — the absent spelling every run stored before the field has. Without
  // this, the .ork reader writing 0 into each design it opens would re-key
  // every run in the history, and so would typing an aim onto a vertical rod.
  // An aim that DOES fly is hashed as flown (normalised, and rounded to 1e-9°
  // by `canonicalRodAimDeg`): 540 and 180 are one flight, and so are a typed
  // 15° and the same aim back from the .ork's compass arithmetic.
  const aim = flownRodAimDeg(launch);
  if (aim === null) delete l['launchRodAimDeg'];
  else l['launchRodAimDeg'] = aim;
  // AN EARTH THAT FLIES AS SPHERICAL IS THE EARTH EVERY RUN FLEW (GS1). Absent,
  // 'spherical' and a stored value that is not a method hand the kernel no
  // geodeticMethod (`flownGeodeticMethod`, the predicate kernelSimOptions
  // spreads it by), so they are one flight and one key — the absent spelling
  // every run stored before the field has. Without this, the .ork reader
  // writing 'spherical' into each design it opens would re-key every run in the
  // history. 'flat' and 'wgs84' ARE hashed, unlike longitude: flat moves the
  // landing point by the Coriolis term, and wgs84 re-flies to other reported
  // coordinates — a stored spherical run re-flown on either for Show charts or
  // the flight data would not be the flight it names (`runMatchesDesign`).
  const geodetic = flownGeodeticMethod(launch);
  if (geodetic === null) delete l['geodeticMethod'];
  else l['geodeticMethod'] = geodetic;
  // The default folds to legacy absence so old runs keep matching.
  const maxTime = flownMaxFlightTimeS(launch);
  if (maxTime === DEFAULT_MAX_FLIGHT_TIME_S) delete l['maxFlightTimeS'];
  else l['maxFlightTimeS'] = maxTime;
  // ABSENT AND CLEARED ARE THE SAME FLIGHT, so they must hash the same.
  //
  // This used to be `Object.keys(launch)` alone, which emitted no segment at
  // all for an absent key and `<key>=` for the same key present with null.
  // Only an OPTIONAL field can be absent, and `timeStepS` is the only one —
  // but it is also the one the panel writes `null` into when its box is
  // cleared (LaunchPanel's LaunchField.onCommit), while DEFAULT_CONDITIONS
  // simply omits it. Both fly the engine default: `kernelSimOptions` spreads
  // `timeStep` only when `l.timeStepS != null`. So typing into Time step and
  // clearing it again changed the key without changing the physics, and the
  // launch report then told the user their just-flown run predated a change to
  // the launch conditions — the one accusation `changedSinceRun` exists to
  // avoid. It also made `runMatchesDesign` false, which disables the
  // "Show charts" re-fly and blocks the run's numbers from an exported .ork
  // <flightdata> block.
  //
  // The two states fold onto the ABSENT spelling, not the `<key>=` one, and
  // that direction is load-bearing: absent is what every conditionsKey already
  // in a user's run history uses for an unset time step, so folding this way
  // leaves those runs comparable. A null in a REQUIRED field keeps its
  // `<key>=` segment for the same reason — DEFAULT_CONDITIONS leaves
  // temperatureC and pressureHPa null, so every stored key carries
  // `temperatureC=|pressureHPa=` and dropping them would re-accuse the whole
  // history of a conditions change on the release that "fixed" this.
  const keys = Object.keys(l)
    .filter((k) => l[k] != null || REQUIRED_CONDITION_KEYS.has(k))
    .sort();
  return keys.map((k) => `${k}=${String(l[k] ?? '')}`).join('|');
}

/**
 * Do two condition keys name the same conditions? A saved file states the default time step, which a design may leave open, and a
 * temperature or a pressure comes back from its other unit with another last digit (Dec26:BX26-1: 89 of 152 designs after a save).
 * The time step and the maximum flight time have no other unit and decide where a flight is sampled and stopped: they must be equal.
 * The keys themselves stay as they are, because every stored run carries one.
 */
export function sameConditions(saved: string, current: string | undefined): boolean {
  if (saved === current) return true;
  if (current === undefined) return false;
  const read = (key: string): Map<string, string> => {
    const fields = new Map(key.split('|').map(part => { const at = part.indexOf('='); return [part.slice(0, at), part.slice(at + 1)] as const; }));
    if (Number(fields.get('timeStepS')) === DEFAULT_TIME_STEP_S) fields.delete('timeStepS');
    return fields;
  };
  const a = read(saved), b = read(current);
  return a.size === b.size && [...a].every(([field, text]) => { const other = b.get(field); return other === text || (other !== undefined && field !== 'timeStepS' && field !== 'maxFlightTimeS' && sameNumbers(text, other)); });
}

/** The same text, or the same list of numbers up to their last digits. A blank is not a zero. */
function sameNumbers(a: string, b: string): boolean {
  if (a === b) return true;
  const x = a.match(/[^[\],]+/g) ?? [], y = b.match(/[^[\],]+/g) ?? [];
  return x.length > 0 && a.replace(/[^[\],]+/g, '') === b.replace(/[^[\],]+/g, '') && x.every((text, i) => {
    const p = Number(text), q = Number(y[i]);
    return text === y[i] || (Number.isFinite(p) && Number.isFinite(q) && Math.abs(p - q) <= 1e-9 * Math.max(1, Math.abs(p)));
  });
}

/**
 * The non-optional fields of `LaunchConditions` (launchConditions.ts) — listed as
 * data because a TypeScript type cannot be enumerated at runtime. A field
 * added to that interface and not added here still hashes; it merely loses the
 * absent/null equivalence above until it is listed, which matters only for a
 * field that is optional there.
 */
const REQUIRED_CONDITION_KEYS: ReadonlySet<string> = new Set([
  'launchRodLengthM', 'launchRodAngleDeg', 'windAverage', 'windStdDev',
  'launchAltitudeM', 'temperatureC', 'pressureHPa', 'latitudeDeg',
]);

/**
 * Linear interpolation of a series value at time t.
 *
 * Takes a NULLABLE series: the symbol-keyed ones the kernel emits are typed
 * `(number | null)[] | undefined`, and `noUncheckedIndexedAccess` is on, so the
 * non-null assertions this used to carry made the null handling decorative.
 */
function at(times: number[], values: readonly (number | null)[], t: number): number | null {
  if (times.length === 0 || values.length !== times.length) return null;
  if (t <= times[0]!) return values[0] ?? null;
  for (let i = 1; i < times.length; i++) {
    if (times[i]! >= t) {
      const t0 = times[i - 1]!;
      const t1 = times[i]!;
      const f = t1 === t0 ? 0 : (t - t0) / (t1 - t0);
      const v0 = values[i - 1];
      const v1 = values[i];
      if (v0 == null || v1 == null) return null;
      return v0 + f * (v1 - v0);
    }
  }
  return values[values.length - 1] ?? null;
}

/**
 * The kernel's gravity (m/s²) at a latitude (degrees) and a height above sea
 * level (m): `WGSGravityModel.calcGravity` — the WGS84 normal gravity
 * (Somigliana) at the latitude, scaled by (R / (R + h))² on a sphere of
 * `WorldCoordinate.REARTH`. The latitude is clamped to ±90° as WorldCoordinate
 * clamps it. This is the g in the flight data's Twr and g columns; 9.780 m/s²
 * at the equator, 9.832 m/s² at a pole, against standard gravity's 9.80665.
 */
export function kernelGravity(latitudeDeg: number, altitudeM: number): number {
  const lat = Math.min(Math.max(latitudeDeg * Math.PI / 180, -Math.PI / 2), Math.PI / 2);
  const sin2lat = Math.sin(lat) ** 2;
  const g0 = 9.7803267714 * ((1 + 0.00193185138639 * sin2lat) / Math.sqrt(1 - 0.00669437999013 * sin2lat));
  const REARTH = 6371000;
  return g0 * (REARTH / (REARTH + altitudeM)) ** 2;
}

function eventTime(result: FlightResult, type: string): number | null {
  const ev = result.events.find((e) => e.type === type);
  return ev ? ev.time : null;
}

/**
 * The first recovery deployment that opened IN FLIGHT: before the ground hit. A
 * charge that fires at or after landing opened nothing (EclipseB's 30 s H148R) —
 * the deployment rows drop it (extractDeployments), and so must every other
 * reading of "the deployment": its time, altitude, speed and the recovery weight.
 */
function inFlightDeployTime(events: FlightEvent[], ground = events.find(e => e.type === 'GROUND_HIT')?.time): number | null {
  return events.find((e) => e.type === 'RECOVERY_DEVICE_DEPLOYMENT'
    && (ground === undefined || e.time < ground))?.time ?? null;
}

export const BARROWMAN_TRANSONIC_MARGIN_NOTE =
  'Near Mach 1 it can show too much stability margin, as it did in tests on two sounding-rocket configurations.';

/**
 * Round-2 report S1, S10 (decision 8, reworded 14 Dec 2026 after the AEDC-TR-76-58 Modified Basic Finner cells
 * had their second read): four configurations put Classic and Kbf forward of the tunnel above Mach 2; the fifth,
 * a long body with small swept fins, puts Kbf (+0.19 to +0.54 cal) and Supersonic (+0.43 to +0.79) aft of it and
 * Classic within -0.42 to +0.06.
 */
export function barrowmanMach2Evidence(model: string): string {
  const fifth = model === AERO_NAME.kbf
    ? 'Kbf showed 0.2–0.5 caliber more margin than measured and the Supersonic model 0.4–0.8 more. '
    : 'Classic was within about 0.4 caliber of the measurement and the Supersonic model showed 0.4–0.8 caliber more margin than measured. ';
  return `Above about Mach 2 the ${model} model placed the centre of pressure too far forward on four of the five configurations measured. `
    + 'Between Mach 2 and 2.4, Kbf showed 0.4–2.4 calibers less margin than measured on those four and Classic 0.8–4.3 calibers less. '
    + `On the fifth, a long body with small swept fins, at Mach 2 to 2.5 ${fifth}`
    + 'Measured rockets also tend to lose stability margin as Mach rises in this range.';
}

/** Main-flight samples before apogee, recovery, tumbling or abort. */
function fastBarrowmanMarginNote(
  result: FlightResult, guideExit: number | null, deploy: number | null, separation: number,
  padFloor: number, separatedFloor: number, model: string,
): { type: NoteType; text: string; level: CommentLevel } {
  const { series, events } = result;
  const abort = events.find(e => e.type === 'SIM_ABORT');
  const tumble = eventTime(result, 'TUMBLE') ?? (abort?.cause === 'TUMBLE_UNDER_THRUST' ? abort.time : null);
  const end = Math.min(eventTime(result, 'APOGEE') ?? Infinity, deploy ?? Infinity,
    tumble ?? Infinity, abort?.time ?? Infinity);
  const evidence = barrowmanMach2Evidence(model);
  const alternative = `the ${AERO_NAME.supersonic} model (Preferences → Aerodynamics)`;

  if (guideExit !== null && tumble !== null && tumble >= guideExit && tumble === end) {
    // The kernel stores the abort point without a stepper step, so its Mach is
    // empty (null) on a TUMBLE_UNDER_THRUST abort: fall back to the last finite
    // sample at or before the tumble, the step the tumble detector itself read.
    let mach = at(series.time, series.mach, tumble);
    if (mach === null || !Number.isFinite(mach)) {
      mach = null;
      for (let i = series.time.length - 1; i >= 0; i--) {
        const t = series.time[i]!;
        const m = series.mach[i];
        if (t > tumble) continue;
        if (t < guideExit) break;
        if (m != null && Number.isFinite(m)) { mach = m; break; }
      }
    }
    if (mach !== null && mach >= MACH_BARROWMAN_MARGIN_THRESHOLD) {
      return { type: 'barrowman-fast-lost-stability', level: 'caution', text: `The simulated rocket lost stability at Mach ${mach.toFixed(2)}. `
        + `${evidence} A simulated flight can tumble even when the real rocket flies straight. `
        + 'Verify the rocket’s stability before flight. '
        + `Fly it on ${alternative} and compare the two before trusting this apogee.` };
    }
  }

  let lowest: { margin: number; mach: number } | undefined;
  let belowFloor: typeof lowest;
  if (guideExit !== null) for (let i = 0; i < series.time.length; i++) {
    const t = series.time[i]!;
    const mach = series.mach[i]!;
    const margin = series.stability[i]!;
    if (t < guideExit || t >= end || !Number.isFinite(mach) || mach < MACH_BARROWMAN_MARGIN_THRESHOLD
      || !Number.isFinite(margin)) continue;
    if (!lowest || margin < lowest.margin) lowest = { margin, mach };
    // Dec21:S7a-3: a lower reading can pass on the stack while a higher
    // reading fails once the short-rocket allowance no longer applies.
    if (margin < (t < separation ? padFloor : separatedFloor) && (!belowFloor || margin < belowFloor.margin)) {
      belowFloor = { margin, mach };
    }
  }

  if (!lowest) {
    return { type: 'barrowman-fast-model-limit', level: 'info', text: `${evidence} `
      + `To compare, fly it on ${alternative}.` };
  }
  if (belowFloor) {
    const reading = `${belowFloor.margin.toFixed(2)} cal at Mach ${belowFloor.mach.toFixed(2)}`;
    return { type: 'barrowman-fast-low-margin', level: 'caution', text: `Stability margin fell to ${reading}. ${evidence} `
      + `Verify the rocket’s stability before flight. Fly it on ${alternative} and compare before changing the design.` };
  }
  const { margin, mach } = lowest;
  return { type: 'barrowman-fast-model-limit', level: 'info', text: `${evidence} The simulated stability margin above about Mach 2 `
    + `(lowest ${margin.toFixed(2)} cal, at Mach ${mach.toFixed(2)}) may be too low. `
    + `To compare, fly it on ${alternative}.` };
}

/** Shared sampling instant for each branch (open-items: Booster recovery weight in the launch report). */
function recoveryMassTime(events: FlightEvent[], ground = events.find(e => e.type === 'GROUND_HIT')?.time): number | null {
  const lastOf = (type: string): number | null => {
    const hits = events.filter((e) => e.type === type);
    return hits.length > 0 ? hits[hits.length - 1]!.time : null;
  };
  const firstDeploy = inFlightDeployTime(events, ground);
  const settled = [lastOf('BURNOUT'), lastOf('STAGE_SEPARATION'), firstDeploy]
    .filter((t): t is number => t !== null && Number.isFinite(t));
  if (settled.length === 0) return null;
  // What comes down is what touches down: a motor that lights or burns out
  // after the ground hit changes the mass only after landing.
  const latest = Math.max(...settled);
  return ground !== undefined && Number.isFinite(ground) && latest > ground ? ground : latest;
}

function boosterRecoveryMass(events: FlightEvent[], series: FlightSeries, touchdown: number): number | null {
  if (inFlightDeployTime(events, touchdown) === null) return null;
  const t = recoveryMassTime(events, touchdown);
  // Do not extrapolate a truncated booster flight into a weight under canopy.
  if (t === null || !(t >= series.time[0]! && t <= series.time[series.time.length - 1]!)) return null;
  const mass = at(series.time, series.mass, t);
  return mass !== null && Number.isFinite(mass) && mass > 0 ? mass : null;
}

/**
 * Recommended delay = the optimum rounded to the nearest WHOLE second.
 * Legacy scalar advice for flights without catalogue delay-policy evidence.
 */
export function recommendDelay(optimum: number | null): number | null {
  if (optimum === null || !Number.isFinite(optimum)) return null;
  return recommendedMotorDelay(optimum);
}

/**
 * VERTICAL descent rate (m/s, positive downward) at time `t`, from the altitude
 * series — NOT from the velocity series.
 *
 * WHY THIS EXISTS, and it is a correction. The kernel's velocity series is
 * `TYPE_VELOCITY_TOTAL`: the speed over the GROUND, which under canopy includes
 * the full horizontal wind drift, because drag makes the rocket's horizontal
 * velocity relax to the wind within a fraction of a second
 * (`AbstractEulerStepper.java:196,214`). Until v0.100 the report drew its
 * "descent rate" from that and judged it against `SAFETY.maxLandingRate`, whose
 * own name and comment say DESCENT — so wind was being charged against a
 * landing-safety limit.
 *
 * MEASURED (2026-09-03c, the owner's `WM_4_Extreme.ork`): the same design and
 * canopy, only the wind changed — 0 m/s → 3.385 m/s reported, 3 → 4.523,
 * 5 → 6.038 — exact quadrature with √(v_z² + w²) to three decimals. His file
 * carries `windaverage 5`, so a rocket descending at a healthy 13 ft/s was
 * reported at 20.9 and failed the 20 ft/s check. **His own screenshot proves the
 * true rate without any modelling:** the main opened at 376 ft and the flight
 * ended 28.1 s later, which is 13.4 ft/s.
 *
 * The severity is the point: with a 5 m/s wind, the 20 ft/s test could only be
 * passed by a rocket descending under 11.4 ft/s — so **every correctly sized
 * main failed it in wind**, and worst on the slowest, safest canopies, which is
 * exactly where a flyer trusts the verdict.
 *
 * SINCE v0.102 the kernel EXPORTS its own Vz (`SimulationStatus.java:640`, symbol
 * "Vz", positive up), so the exact number is read straight out. The altitude
 * differencing below is kept as the fallback — for an engine artifact built
 * before that, and for a hand-built `FlightResult` in a test — and it is why the
 * whole account above still stands. Under canopy the recovery stepper runs a
 * fixed 0.5 s step and the descent is settled, so a difference over a short
 * window is exact to the sampling; a longer window would smear the opening
 * transient into it. Measured gap between the two: 0.012 % on a settled descent,
 * but tens of percent when the last device opens INSIDE the 1.5 s window (18 %
 * measured with 1.45 s under the main), which is what reading Vz fixes.
 */
const verticalRateAt = (
  series: FlightSeries, t: number, windowS = 1.5,
): number | null => {
  const time = series.time;
  if (!time.length) return null;
  const t1 = Math.min(t, time[time.length - 1]!);
  const vz = series['Vz'];
  if (vz && vz.length === time.length) {
    const v = at(time, vz, t1);
    // v === 0 is not a hovering rocket. When a recovery device is still queued at
    // the ground hit, the kernel installs GroundStepper
    // (BasicEventSimulationEngine.java:604-612) and stores one extra terminal
    // sample with Vz = Vt = altitude = 0. Measured: [451] t=30.4337 Vz=-14.1099
    // followed by [452] t=30.4347 Vz=0. Reading that sample would report a 0 m/s
    // landing and PASS a rocket that arrived at 46 ft/s. Callers read at the
    // GROUND_HIT instant, which lands on the impact sample; this is the second
    // line of defence.
    if (v !== null && Number.isFinite(v) && v !== 0) return Math.abs(v);
  }
  // FALLBACK — difference the altitude series, exactly as v0.100 did.
  const t0 = Math.max(time[0]!, t1 - windowS);
  if (!(t1 > t0)) return null;
  const a1 = at(time, series.altitude, t1);
  const a0 = at(time, series.altitude, t0);
  if (a0 === null || a1 === null || !Number.isFinite(a0) || !Number.isFinite(a1)) return null;
  const rate = (a0 - a1) / (t1 - t0); // positive while falling
  return Number.isFinite(rate) ? Math.abs(rate) : null;
};

/**
 * Deployments closer together than this are ONE STAGE of the recovery: the
 * descent between them cannot be measured, because a device's settled rate is
 * read this long before the next one opens (see tSettled below). Two chutes on
 * one event, or a cluster of mains, deploy at the same instant.
 */
const SETTLE_MARGIN_S = 0.2;

export function recoveryDeploymentGroups(events: readonly { time: number }[]) {
  const groupOf: number[] = [];
  const groupStart: number[] = [];
  for (const ev of events) {
    const g = groupStart.length - 1;
    if (g >= 0 && ev.time - groupStart[g]! < SETTLE_MARGIN_S) groupOf.push(g);
    else { groupStart.push(ev.time); groupOf.push(g + 1); }
  }
  return { groupOf, groupStart };
}

/** Per-device deployments for ONE flight branch (drogue/main ordering). */
function openingAirspeedAt(series: FlightSeries, time: number): number | null {
  const mach = at(series.time, series.mach, time);
  const sound = at(series.time, series['Vs'] ?? [], time);
  if (mach === null || sound === null || mach < 0 || sound <= 0) return null;
  const speed = mach * sound;
  return Number.isFinite(speed) ? speed : null;
}

/** Airspeed is the default. Label only the fallbacks. */
export function deploymentSpeedBasisLabel(d: DeploymentReport): string | undefined {
  if (d.openingSpeedBasis === 'vertical') return 'vertical speed fallback';
  if (d.openingSpeedBasis === 'ground') return 'ground speed fallback';
  return undefined;
}

function extractDeployments(
  events: FlightEvent[],
  series: FlightSeries,
  /** Speed over the ground AT IMPACT (m/s) — a velocity, not a time. */
  groundHit: number | null,
  /** Touchdown time, including a parent's touchdown before a split on the ground. */
  tGroundHit: number | null,
  recoveryFor: (event: FlightEvent) => FlownRecoveryDevice | 'shared-name' | undefined,
  limits: SafetyLimits,
): DeploymentReport[] {
  // A charge that fires at or after the ground hit opened nothing in flight: it made
  // a row reading 0 m/s and, as the LAST deployment, took the landing descent
  // rate (EclipseB's 30 s H148R, 0.00). The EventAfterLanding warning says it.
  const deployEvents = events.filter((e) => e.type === 'RECOVERY_DEVICE_DEPLOYMENT'
    && (tGroundHit === null || e.time < tGroundHit));
  /**
   * SIMULTANEOUS DEVICES ARE ONE STAGE (@atestani, 2026-10-09). Until v0.171
   * every deployment was a step of its own: only the LAST was the landing
   * device and each earlier one a drogue, its descent read just before the
   * next opened. Two chutes on one event (his LEM-1, both at 10.457 s) made
   * the first a "drogue" whose descent was read at its own opening instant —
   * 64 m/s (210 ft/s) in free fall, flagged "drogue descent too fast", on a
   * rocket that came down under both canopies. So devices are grouped by
   * time: every device in the last group is a landing device, each group's
   * descent is read once, before the NEXT group opens. Every device is
   * graded on the airspeed at its opening when it is available.
   */
  const { groupOf, groupStart } = recoveryDeploymentGroups(deployEvents);
  const lastGroup = groupStart.length - 1;
  return deployEvents.map((ev, i) => {
    const device = ev.source ?? `Recovery device ${i + 1}`;
    const group = groupOf[i]!;
    const isLanding = group === lastGroup;
    const vGroundRaw = at(series.time, series.velocity, ev.time);
    const groundSpeedAtDeployment = vGroundRaw === null || !Number.isFinite(vGroundRaw) ? null : Math.abs(vGroundRaw);
    // Dec21:S7a-b3. Mach uses the full air-relative velocity under canopy too
    // (AbstractEulerStepper). A settled drogue drifts with the wind and meets
    // the air at its vertical rate. A main opening sooner can still see side
    // flow, which a vertical reading alone can miss. Keep the previous
    // fallbacks for telemetry without usable Mach or sound speed.
    const airspeed = openingAirspeedAt(series, ev.time);
    const vertical = airspeed === null && group > 0 ? verticalRateAt(series, ev.time) : null;
    const vDeploy = airspeed ?? vertical ?? groundSpeedAtDeployment;
    const openingSpeedBasis = airspeed !== null ? 'airspeed' : vertical !== null ? 'vertical'
      : groundSpeedAtDeployment !== null ? 'ground' : undefined;
    // The instant this device's descent is settled: at the ground hit, or just
    // before the next GROUP opens. GROUND_HIT rather than the last SAMPLE: with a
    // device still queued at impact the kernel stores one extra all-zero sample
    // (see verticalRateAt), and reading that one reports a 0 m/s landing.
    const tSettled = isLanding
      ? (tGroundHit ?? series.time[series.time.length - 1] ?? ev.time)
      : Math.max(ev.time, groupStart[group + 1]! - SETTLE_MARGIN_S);
    // VERTICAL — the rate the safety limits are written about. See verticalRateAt.
    const descentRate = isLanding && tGroundHit === null ? null : verticalRateAt(series, tSettled)
      // A branch too short to difference (an immediate ground hit) keeps the old
      // reading rather than reporting nothing.
      ?? (isLanding && groundHit !== null && Number.isFinite(groundHit) ? Math.abs(groundHit) : null);
    // Speed over the ground at the same instant: descent AND drift. Reported
    // beside the descent rate rather than in place of it, because it is what a
    // rocket actually hits the ground at.
    const groundSpeedRaw = isLanding && tGroundHit === null ? null : isLanding
      ? (groundHit !== null && Number.isFinite(groundHit) ? groundHit : null)
      : at(series.time, series.velocity, tSettled);
    const groundSpeed = groundSpeedRaw === null ? null : Math.abs(groundSpeedRaw);
    const match = recoveryFor(ev);
    const f = match === 'shared-name' ? undefined : match;
    return {
      device,
      ...(ev.sourceId ? { sourceId: ev.sourceId } : {}),
      time: ev.time,
      altitude: at(series.time, series.altitude, ev.time),
      velocityAtDeployment: vDeploy,
      ...(openingSpeedBasis ? { openingSpeedBasis } : {}),
      groundSpeedAtDeployment,
      descentRate,
      groundSpeed,
      isLanding,
      role: isLanding ? 'main' : 'drogue',
      cd: f?.cd ?? null,
      ...(match === 'shared-name' ? { cdUnavailableReason: match } : {}),
      cdNominal: f?.cdNominal ?? null,
      cdAutomatic: f?.cdAutomatic ?? false,
      diameter: f?.diameter ?? null,
      spillHoleDiameter: f?.spillHoleDiameter ?? null,
      openingOk: openingVerdict(vDeploy, isLanding ? 'main' : 'drogue', limits),
      // abs like openingOk — descent velocities are magnitudes today, but a
      // signed series would make an unsigned ≤ check pass vacuously.
      descentOk: descentRate === null ? null
        : Math.abs(descentRate) <= (isLanding ? limits.maxLandingRate : limits.maxDrogueDescentRate)
          || noticeEqual(Math.abs(descentRate), isLanding ? limits.maxLandingRate : limits.maxDrogueDescentRate),
    };
  });
}

/** Last finite sample of a symbol-keyed series (wire NaN arrives as null). */
function stoppedFlightBranches(result: FlightResult) {
  const branches = [
    { events: result.events, series: result.series, name: undefined },
    ...boosterBranches(result),
  ];
  const landings = branchLandings(branches);
  return branches.flatMap((branch, index) => {
    const landing = landings.get(branch);
    const abort = abortBeforeLanding(branch.events, landing?.time);
    return abort || !landing ? [{ branch, index, abort }] : [];
  });
}

/** Apply the report's branch-stop rules before the run has been built. */
export function flightStoppedEarly(result: FlightResult): boolean {
  return stoppedFlightBranches(result).length > 0;
}

/**
 * A SIM_ABORT event rendered as an engine warning, so an aborted flight travels
 * through the one channel the report, the notices and the CSV already read.
 *
 * The kernel stops the flight and returns a normal (but truncated) result — no
 * exception, no warning of its own — so without this the user sees a chart that
 * simply ends, or a rocket that "flew" to 0 m, with nothing saying why. Desktop
 * OpenRocket prints the same cause sentence on its plot.
 *
 * The `cause` field arrives only from engines built after it was exported; an
 * older artifact falls back to the generic sentence with no reason attached.
 */
function abortWarnings(result: FlightResult, maxFlightTimeS: number): EngineWarning[] {
  // EVERY branch, not just branch 0. A staged rocket's booster flies its own
  // branch, and the kernel can abort that one alone — leaving the sustainer's
  // numbers perfectly good while the booster's truncated apogee is rendered
  // beside them as if it were a real flight. `result.events` is branch 0.
  const out: EngineWarning[] = [];
  for (const { branch: b, index, abort } of stoppedFlightBranches(result)) {
    if (!abort) {
      out.push(incompleteFlightWarning(b.name, b.series.time.at(-1), index > 0, maxFlightTimeS));
      continue;
    }
    const when = Number.isFinite(abort.time) ? ` at T+${abort.time.toFixed(2)} s` : '';
    const why = ABORT_CAUSES[abort.cause ?? ''] ?? null;
    const whose = b.name ? `The ${noteField(b.name)} stage's flight` : 'The flight';
    out.push({
      key: 'SIM_ABORT',
      priority: 'HIGH',
      message: `${whose} stopped${when} before it finished, so`
        + `${b.name ? ' that branch’s' : ' the'} numbers below are incomplete.${why ? ` ${why}` : ''}`,
    });
  }
  return out;
}

/**
 * Legacy default (s). New runs carry their own maxFlightTimeS. Retained for
 * historical consumers; launchConditions owns the default and bounds.
 */
export const KERNEL_MAX_FLIGHT_TIME_S = DEFAULT_MAX_FLIGHT_TIME_S;

/**
 * The HIGH warning a flight or booster branch gets when it ended without ground
 * contact: ONE wording for a fresh flight (abortWarnings) and for a stored one
 * that predates the warning (simStore.loadRuns).
 */
export function incompleteFlightWarning(stage: string | undefined, end: number | undefined, booster: boolean,
  maxFlightTimeS = DEFAULT_MAX_FLIGHT_TIME_S): EngineWarning {
  return { key: 'INCOMPLETE_FLIGHT', priority: 'HIGH',
    message: `${stage ? `The ${noteField(stage)} stage's flight` : 'The flight'} ended${Number.isFinite(end) ? ` at T+${end!.toFixed(2)} s` : ''} before ground contact was recorded. Maximum flight time (${noticeNumber(maxFlightTimeS, 6)} s, Launch conditions) stops the simulation even if the rocket is still in the air. ${booster ? 'That stage\'s flight is incomplete. Its landing rate is unavailable.' : 'The flight is incomplete. Landing rate and landing drift are unavailable.'} The recovery weight is also unavailable.`,
  };
}

/**
 * The kernel's ten abort causes, in this app's voice.
 *
 * Worded HERE, not echoed from the kernel: the kernel's own Cause.toString()
 * goes through its Translator, and this build ships no resource bundle, so it
 * returns the bracketed l10n KEY — "[SimulationAbort.tumbleUnderThrust]". That
 * is why the bridge exports the enum NAME only. The wording below follows
 * desktop OpenRocket's messages.properties (837-846) so a user who has seen the
 * desktop recognises it, with the cause followed by what to do about it where
 * there is an obvious answer.
 */
const ABORT_CAUSES: Record<string, string> = {
  NO_ACTIVE_STAGES: 'No stage was active.',
  NO_MOTORS_DEFINED: 'No motors were defined in this flight configuration.',
  NO_CONFIGURED_IGNITION: 'No motor was set to ignite at liftoff — check the ignition settings on'
    + ' each stage.',
  NO_MOTORS_FIRED: 'No motor ignited.',
  NO_LIFTOFF: NO_LIFTOFF_ABORT_DETAIL,
  ACTIVE_LENGTH_ZERO: 'The active airframe has zero length.',
  NO_CP: 'The centre of pressure could not be calculated for this airframe.',
  ACTIVE_MASS_ZERO: 'The active stages weigh nothing.',
  TUMBLE_UNDER_THRUST: 'The rocket began to tumble while the motor was still burning — it is'
    + ' unstable as modelled. Check the stability margin, and the mass and CG, before trusting'
    + ' any of these numbers.',
  DEPLOY_UNDER_THRUST: 'The recovery system deployed while the motor was still burning.',
};

function lastFinite(arr: (number | null)[] | undefined): number | null {
  if (!arr) return null;
  for (let i = arr.length - 1; i >= 0; i--) {
    const v = arr[i];
    if (v !== null && v !== undefined && Number.isFinite(v)) return v;
  }
  return null;
}

/**
 * Where the engine's wind pushes the rocket. The kernel's PinkNoiseWindModel
 * holds direction fixed at π/2 — "an East wind", meteorological convention:
 * wind FROM the east. The stepper ADDS the wind vector to the rocket
 * velocity to get airspeed (AbstractSimulationStepper), so the air mass
 * itself moves toward −x = west and the rocket drifts downwind to compass
 * 270°. Verified against a real windy sim in simReport.kernel.test.ts.
 * Rod aim (weather build, step 2) turns the ROD about that wind, never the
 * wind itself, so this stays true at every aim; the same file pins it to the
 * engine's KERNEL_WIND_FROM_RAD + 180°.
 */
export const WIND_BLOWS_TOWARD_DEG = 270;

/**
 * Landing drift from the pad, off the sustainer branch's series: distance is
 * the last finite lateral-distance (Pl, TYPE_POSITION_XY) sample; bearing is
 * the last finite lateral-direction (θl, TYPE_POSITION_DIRECTION) sample.
 * θl is the right direction source — the kernel computes it as
 * atan2(x, y) reduced to [0, 2π) with x = east, y = north ("(x, y) instead
 * of (y, x) because 0 is north" — SimulationStatus.storeData), i.e. it IS
 * the compass bearing; atan2(Py, Px) would be the math-convention angle
 * (0 = east, counterclockwise) and would need remapping. Px/Py are kept
 * only as a fallback for a series set that carries positions but no θl.
 */
export function extractLandingDrift(series: FlightSeries): {
  distanceM: number | null; bearingDeg: number | null;
} {
  const distanceM = lastFinite(series['Pl']);
  let bearingRad = lastFinite(series['θl']);
  if (bearingRad === null) {
    const x = lastFinite(series['Px']);
    const y = lastFinite(series['Py']);
    if (x !== null && y !== null && (x !== 0 || y !== 0)) {
      bearingRad = (Math.atan2(x, y) + 2 * Math.PI) % (2 * Math.PI);
    }
  }
  return {
    distanceM,
    bearingDeg: bearingRad === null ? null : (bearingRad * 180) / Math.PI,
  };
}

/**
 * The kernel's own floor on an integration step (AbstractSimulationStepper.java:25).
 * RK4SimulationStepper.java:144 raises the user's step to this BEFORE halving it five
 * ways on the rod (:153), so a flown series can carry an on-rod step WIDER than a very
 * fine user step. The bracket guard below allows for that.
 */
const KERNEL_MIN_TIME_STEP_S = 0.001;

/**
 * The state at the instant the rocket actually leaves the launch guide.
 *
 * The kernel raises LAUNCHROD at the END of whichever step first carried the rocket
 * past the effective guide length (BasicEventSimulationEngine.java), and FlightData
 * interpolates velocity at that time — which is itself a stored sample, so the
 * interpolation returns the end-of-step value verbatim (FlightData.java:235-239,
 * SimulationStatus.java:621-632). The rocket is still under 15–25 g there, so the
 * number is ALWAYS high: measured +1.6 % to +4.3 % on ordinary designs at the 0.05 s
 * default, and +9.9 % on a 0.30 m guide, with the rocket 0.006–0.19 m past the rod tip
 * by the time the event fires.
 *
 * A FINER TIME STEP CANNOT FIX IT. dt[0] is floored at MIN_TIME_STEP = 0.001 s before
 * the on-rod /5 (RK4SimulationStepper.java:144, :153), so the on-rod step never drops
 * below 0.0002 s and the raw figure still reads +0.01…+0.16 % high at dt 0.0005.
 * Desktop OpenRocket 24.12 has the identical artifact — its RK4SimulationStepper and
 * FlightData are byte-identical to ours — so this is a deliberate improvement ON
 * desktop, not a parity repair.
 *
 * Interpolate across the step that straddled the rod instead. Distance from the pad is
 * hypot(Pl, altitude): that IS the kernel's own |rocketPosition − origin|, because
 * branch 0's origin is (0,0,0) and `altitude` is pad-relative
 * (SimulationStatus.java:624 — site elevation goes to ALTITUDE_ABOVE_SEA at :625).
 * Linear in distance is not merely adequate, it is the better of the two candidates:
 * residual −0.033 %…+0.043 %, against −0.011 %…+0.121 % for the v²-linear form, which
 * also errs OPTIMISTIC on short guides.
 */
export function rodExitFromSeries(
  series: FlightSeries,
  rodLengthM: number,
  flownTimeStepS: number,
): { velocity: number; time: number } | null {
  if (!(rodLengthM > 0) || !Number.isFinite(rodLengthM)) return null;
  const { time, altitude, velocity } = series;
  const lateral = series['Pl'];
  const fin = (v: number | null | undefined): number | null =>
    v != null && Number.isFinite(v) ? v : null;
  const distAt = (i: number): number | null => {
    const h = fin(altitude[i]);
    return h === null ? null : Math.hypot(fin(lateral?.[i]) ?? 0, h);
  };
  // The two samples must be ONE real integration step apart. On the rod the kernel's
  // step is at most a quarter of the user's (RK4SimulationStepper.java:153 halves it
  // five ways; :174-177 can add back at most userDt/20), but never below
  // MIN_TIME_STEP/5 — hence the max(), without which a sub-0.0002 s flown step would
  // silently disable the correction. A wider gap means the series is not a flown one
  // (a hand-built test fixture), and the kernel's own number stands: failing closed
  // keeps today's behaviour rather than inventing one from two far-apart points.
  const maxGap = Math.max(flownTimeStepS, KERNEL_MIN_TIME_STEP_S);
  let prev: { t: number; d: number; v: number } | null = null;
  for (let i = 0; i < time.length; i++) {
    const t = fin(time[i]);
    const d = distAt(i);
    const v = fin(velocity[i]);
    if (t === null || d === null || v === null) { prev = null; continue; }
    if (prev !== null && d >= rodLengthM && prev.d < rodLengthM) {
      if (t - prev.t > maxGap || !(d > prev.d)) return null;
      const f = (rodLengthM - prev.d) / (d - prev.d);
      if (!Number.isFinite(f) || f < 0 || f > 1) return null;
      return { velocity: prev.v + f * (v - prev.v), time: prev.t + f * (t - prev.t) };
    }
    prev = { t, d, v };
  }
  return null; // never cleared the rod
}

/**
 * Below this the "max roll rate" is integrator noise, not rotation: most
 * rockets report ~1e-10…1e-3 rad/s of numerical drift, while the slowest
 * deliberate roll (canted fins) is orders above. 0.01 rad/s ≈ 0.57 °/s
 * ≈ 0.0016 r/s — under a tenth of a turn over a whole minute of flight.
 */
export const ROLL_RATE_MEANINGFUL_RAD_S = 0.01;

/** Peak |roll rate| (rad/s) from the dΦ series; null when absent/empty. */
export function extractMaxRollRate(series: FlightSeries): number | null {
  const arr = series['dΦ'];
  if (!arr) return null;
  let max: number | null = null;
  for (const v of arr) {
    if (v !== null && v !== undefined && Number.isFinite(v)) {
      const a = Math.abs(v);
      if (max === null || a > max) max = a;
    }
  }
  return max;
}

export function buildSimRun(input: {
  flownCurves?: FlownCurveReport[];
  unweighed?: SimRun['unweighed'];
  weatherSnapshot?: WeatherSnapshot | null;
  units?: UnitSelection;
  advisoryLimits?: FlightAdvisories;
  safetyLimits?: Partial<SafetyLimits>;
  advisoryTree?: RocketTree;
  displayMountName?: (name: string) => string;
  advisoryMountNames?: Record<string, string>;
  advisoryMotors?: readonly (readonly [string, MountMotor])[];
  fitMotorNames?: ReadonlyMap<string, string>;
  motorCatalogue?: MotorDbEntry[];
  delayResolution?: DelayResolution;
  /** SimRun.refusedMountIds: stamped only when the build refused a mount. */
  refusedMountIds?: readonly string[];
  primaryMountId?: string;
  launchMountId?: string;
  mountPaths?: ReadonlyMap<string, RunMountPath>;
  batchGroups?: readonly (readonly string[])[];
  designFingerprint?: string;
  result: FlightResult;
  windReserveRocket?: Partial<WindReserveRocket>;
  deferWindReserve?: (scan: WindReserveScan) => void;
  info: DesignStaticInfo;
  motor: MotorSpec;
  motorDisplayName?: string;
  motorDisplayManufacturer?: string;
  meta?: MotorMeta;
  launch: LaunchConditions;
  /** The limit handed to the flight, explicitly recorded by app runners. */
  maxFlightTimeS?: number;
  rocketName: string;
  execMs: number;
  /** Per-stage motor info by STAGE NAME (staged rockets; booster-recovery checks). */
  stageMotorInfo?: Record<string, { label?: string; highPower?: boolean }>;
  boosterMotors?: string[];
  aeroModel?: 'classic' | 'supersonic' | 'auto-supersonic' | 'hybrid';
  rogersKbf?: boolean;
  motorConfig?: string;
  flightConfig?: string;
  inactiveStagesFlown?: string[];
  launchAllUnlit?: boolean;
  completeMotorCount?: true;
  unresolvedMotors?: readonly string[];
  /** Frozen SI tuples; absent on old/imported runs. No component ids. */
  flightOverrides?: RecordedFlightOverride[];
  /** Candidate sweep based on the recorded configuration. */
  batch?: boolean;
  batchMounts?: BatchMountRecord[];
  batchLoadoutUnavailable?: boolean;
  flightConfigId?: string;
  designKey?: string;
  motorSetKey?: string;
  motorDataKey?: string;
  motorDataKeys?: Record<string, string>;
  positionKeys?: RunPositionKeys;
  /** What the kernel was handed for each recovery device — see FlownRecoveryDevice. */
  flownRecovery?: readonly FlownRecoveryDevice[];
  /**
   * Names of the stages that carry a parachute or streamer
   * (`stagesWithRecoveryDevice`), so a separated stage whose device never
   * opened is not reported as having none (K3). Absent: not known.
   */
  recoveryStages?: readonly string[];
  recoveryByStage?: Readonly<Record<string, boolean>>;
  /**
   * Names of the stages that flew BOTH a nozzle exit diameter above zero and a
   * motor that can burn (`motorisedStagesWithNozzle`). Present so the report
   * can say the flown thrust is not the catalogue curve, and stamped onto the
   * run so a later build can tell a v0.119 flight from an older one; absent, or
   * empty, says nothing. Batch rows stamp the stage when their candidate flies
   * a nozzle exit, using that exit in the row's design provenance as well.
   */
  nozzleStages?: string[];
  /** Launch can distinguish which configured stages actually lit in flight. */
  nozzleReport?: { applied: string[]; unlit: string[] };
  nozzleTerms?: NozzleTermOptions;
}): FreshSimRun {
  const { result, info, motor, meta, launch, rocketName, execMs, stageMotorInfo, boosterMotors, aeroModel, rogersKbf, motorConfig, flightConfig, flightConfigId, designKey, motorSetKey, flownRecovery, nozzleStages, recoveryStages } = input;
  const atmosphere = { aeroMode: aeroModel, effectiveKbf: rogersKbf };
  const da = densityAltitudeM(launch, atmosphere);
  const { summary, series } = result;
  const barometricApogeeM = barometricApogee(result, { launch, model: atmosphere });
  const keepWarning = input.advisoryTree ? shroudWarningFilter(input.advisoryTree) : () => true;
  const advisoryLimits = normalizeFlightAdvisories(input.advisoryLimits);
  const safetyLimits = normalizeSafetyLimits(input.safetyLimits);
  const limits = effectiveSafetyLimits(safetyLimits);
  const maxAirspeedMs = peakAirspeed(series).value;

  const tRod = eventTime(result, 'LAUNCHROD');
  const tBurnout = eventTime(result, 'BURNOUT');
  const tDeploy = inFlightDeployTime(result.events);
  // Every deployment fired on the ground: there is no opening speed to grade,
  // and the summary's deploymentVelocity came from that late event.
  const onlyLateDeploys = tDeploy === null && result.events.some((e) => e.type === 'RECOVERY_DEVICE_DEPLOYMENT');
  const tGround = eventTime(result, 'GROUND_HIT');
  const mainAborted = abortBeforeLanding(result.events);

  // K9 (docs/open-items.md): the rocket leaves the guide at the kernel's guide-aware
  // EFFECTIVE length (the chosen lug or rail line/station clearing), which the
  // bridge reports; interpolate the crossing there. An older kernel artifact reports
  // none, so fall back to the full rod length - and, whichever length is used, keep
  // the kernel's own departure when the crossing lands after LAUNCHROD, because
  // interpolating past it samples free flight.
  const guideLength = result.effectiveLaunchRodLength ?? launch.launchRodLengthM;
  const crossing = guideLength <= 0 || tRod === null ? null : rodExitFromSeries(
    series, guideLength, launch.timeStepS ?? DEFAULT_TIME_STEP_S);
  const rodExit = crossing !== null && crossing.time <= tRod! ? crossing : null;
  // ONE instant for all three rod numbers. Without this the report prints a velocity
  // from the crossing and a thrust-to-weight and a departure time from up to 4.6 %
  // later — which is how the panel came to contradict its own arithmetic.
  const tRodExit = rodExit?.time ?? tRod;
  const rodExitVelocity = guideLength === 0
    ? (tRod !== null ? at(series.time, series.velocity, tRod) : null)
    : rodExit?.velocity ?? summary.launchRodVelocity
      ?? (tRod !== null ? at(series.time, series.velocity, tRod) : null);
  const thrustAtRod = tRodExit !== null ? at(series.time, series.thrust, tRodExit) : null;
  const massAtRod = tRodExit !== null ? at(series.time, series.mass, tRodExit) : null;
  // K17: the weight is mass x the KERNEL's gravity at that instant, as the flight
  // data's Twr column has it — not standard gravity, which put this figure a few
  // tenths of a percent off that column, either way with latitude (0.33 % on an
  // equatorial pad at 2 km). The 'full' payload carries the kernel's own g; the
  // default one does not, so the same WGS84 model is evaluated at the pad's
  // latitude and the height flown there. A latitude the kernel was not handed
  // (absent, or not a number, which JSON drops) flies the kernel's 28.61.
  const gAtRod = tRodExit === null ? null
    : (series['g'] ? at(series.time, series['g'], tRodExit) : null)
      ?? kernelGravity(Number.isFinite(launch.latitudeDeg) ? launch.latitudeDeg : 28.61,
        padFieldsAsFlown(launch).launchAltitudeM + (at(series.time, series.altitude, tRodExit) ?? 0));
  const thrustToWeightAtRod = thrustAtRod !== null && massAtRod !== null && massAtRod > 0 && gAtRod !== null && gAtRod > 0
    ? thrustAtRod / (massAtRod * gAtRod)
    : null;

  // CP and stability do not exist until the rod is cleared: the kernel records
  // neither at zero airspeed (AbstractSimulationStepper — `if
  // (status.isLaunchRodCleared() && null != forces)`, which is upstream
  // OpenRocket verbatim). cgLocation has no such gap, so scanning each series
  // for its own first finite sample paired sample 0's CG with the rod-clear
  // sample's CP — and the panel then failed its own arithmetic, because
  // (CP - CG) / caliber did not equal the margin printed beside it. A tester
  // hand-checked exactly that and reported the contradiction. One instant for
  // all three rows: the sample the CP first exists at.
  const sampleAt = (arr: number[], i: number): number | null =>
    i >= 0 && arr[i] !== null && Number.isFinite(arr[i]!) ? arr[i]! : null;
  const iRodClear = series.cpLocation.findIndex((v) => v !== null && Number.isFinite(v));
  const launchMass = series.mass[0] ?? null;
  // RECOVERY WEIGHT: what comes down, read once nothing is left to change it —
  // the LATEST of this (the sustainer's) branch's last burnout, its last stage
  // separation and its first recovery deployment. After the last burnout no
  // propellant is left to burn, after the last separation nothing is left to
  // drop, and from the deployment on it hangs under the canopy.
  //
  // It used to be read at the FIRST burnout, which on a staged flight is the
  // BOOSTER's: the sustainer still full of propellant and, until the booster
  // lets go, the whole stack. Measured on a two-stage C6/C6 design whose
  // booster separates at its ejection charge, the Results tile and the CSV
  // showed 154.3 g where the Design tab's recovery weight — and the flight's
  // own landing mass — is 81.3 g, 1.9x what comes down (audit 2026-09-22).
  // On a single-stage, single-motor flight the mass is constant from burnout
  // to landing, so every one of those instants reads the same number.
  // Stopping after a booster burnout or separation can leave the sustainer
  // burning or still carrying a stage. A partial branch cannot confirm the mass.
  const tRecoveryMass = tGround === null || mainAborted
    ? null : recoveryMassTime(result.events);
  const burnoutMass = tRecoveryMass !== null ? at(series.time, series.mass, tRecoveryMass) : null;
  const rodExitAoa = guideLength === 0
    ? (tRod !== null ? at(series.time, series.aoa, tRod) : null)
    : sampleAt(series.aoa, iRodClear);
  // With no rod-clear sample at all (the rocket never cleared the guide:
  // NO_LIFTOFF), the design's static analysis stands in — as the forward,
  // roll-swept CP and margin every design view shows (shownCp, shownStability),
  // not the single plane at theta = 0: on a one-fin rocket clocked 90 degrees
  // that plane reads +1.696 cal where the design page shows -5.346, and the run
  // called an under-stable rocket stable. With no normal force at any roll
  // angle (hasAerodynamicForce) a CP and a margin are artefacts, so there are
  // none — the design page says "no lift yet" (audit 2026-09-30; the schematic
  // export's header had the same fix, row 396 of 2026-09-22).
  // Batch's editor build can have a different motor loadout from the flight.
  const useDesignEstimate = input.batch !== true;
  const staticLift = useDesignEstimate && hasAerodynamicForce(info);
  const launchCG = sampleAt(series.cgLocation, iRodClear) ?? (useDesignEstimate ? info.cg ?? null : null);
  const launchCP = sampleAt(series.cpLocation, iRodClear) ?? (staticLift ? shownCp(info) : null);
  const launchStaticMarginCal = sampleAt(series.stability, iRodClear)
    ?? (staticLift ? shownStability(info) : null);
  const launchGuideDesignValues = useDesignEstimate ? (['cg', 'cp', 'stability'] as const).filter(key =>
    sampleAt(key === 'cg' ? series.cgLocation : key === 'cp' ? series.cpLocation : series.stability, iRodClear) === null) : [];
  const detachedCarriers = boosterBranches(result);
  const firstSeparation = Math.min(Infinity, ...[result, ...detachedCarriers].flatMap(branch =>
    branch.events.filter(e => e.type === 'STAGE_SEPARATION' && Number.isFinite(e.time)).map(e => e.time)));
  const marginSampleTime = sampleAt(series.time, iRodClear);
  const guideExitSampleAfterSeparation = tRodExit !== null && marginSampleTime !== null
    && result.events.some(e => e.type === 'STAGE_SEPARATION' && tRodExit < e.time && e.time <= marginSampleTime);
  const separatedByMarginSample = marginSampleTime !== null && firstSeparation <= marginSampleTime;
  const sampledMargin = sampleAt(series.stability, iRodClear);
  const sampleCp = sampleAt(series.cpLocation, iRodClear);
  const sampleCg = sampleAt(series.cgLocation, iRodClear);
  const activeLength = series.activeLength?.[iRodClear];
  // Dec21:S7a-b6: match the plot's use of the active airframe at this sample.
  const launchStaticMarginPct = launchStaticMarginCal === null ? null
    : sampledMargin !== null && sampleCp !== null && sampleCg !== null
      && activeLength != null && Number.isFinite(activeLength) && activeLength > 0
      ? (sampleCp - sampleCg) / activeLength * 100
      : sampledMargin !== null && separatedByMarginSample ? null
        : launchStaticMarginCal * info.refDiameter / stabilityLength(info) * 100;

  const altitudeAtDeployment = tDeploy !== null ? at(series.time, series.altitude, tDeploy) : null;

  // Per-device deployment reports (dual deploy: drogue at apogee, main at
  // altitude). Descent rate under a device = velocity just before the NEXT
  // deployment; the last device's descent rate is the landing rate.
  const recoveryByComponent = new Map<string, FlownRecoveryDevice>();
  const recoveryByName = new Map<string, FlownRecoveryDevice | 'shared-name'>();
  for (const device of flownRecovery ?? []) {
    if (device.id) recoveryByComponent.set(device.id, device);
    recoveryByName.set(device.name, recoveryByName.has(device.name) ? 'shared-name' : device);
  }
  const recoveryFor = (event: FlightEvent) => event.sourceId ? recoveryByComponent.get(event.sourceId)
    : event.source ? recoveryByName.get(event.source) : undefined;
  const flightBranches = [result, ...detachedCarriers];
  const ownership = input.advisoryTree ? branchStages(input.advisoryTree, result) : undefined;
  const mountStages = ownership?.stageOf;
  // The kernel copies only the new branch's own stage events. Use the original
  // opening of a carried device even when the child has no copy of its event.
  const openings = flightBranches.flatMap((branch, index) => {
    const born = branch.events.findIndex(event => event.type === 'STAGE_SEPARATION');
    return branch.events.flatMap((event, i) => {
      if (event.type !== 'RECOVERY_DEVICE_DEPLOYMENT' || (index > 0 && (born < 0 || i <= born))) return [];
      const device = recoveryFor(event);
      const id = event.sourceId ?? (device === 'shared-name' ? undefined : device?.id);
      const stage = id ? mountStages?.get(id) : undefined;
      return stage && ownership?.stagesAt(branch, event)?.includes(stage) ? [{ event, stage, branch }] : [];
    });
  });
  const missedRecoveryOn = (branch: typeof flightBranches[number], touchdown: number | null, onCarrier: (id: string) => boolean) => {
    if (touchdown === null || !Number.isFinite(touchdown)) return [];
    const recorded = branch.events.filter(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT' && e.time < touchdown)
      .concat(openings.filter(o => o.branch !== branch && o.event.time < touchdown).map(o => o.event));
    const openedIds = new Set(recorded.map(e => e.sourceId).filter(Boolean));
    const legacyNames = new Set(recorded.filter(e => !e.sourceId).map(e => e.source));
    // An unidentified opening could be any fitted device on this carrier.
    if (legacyNames.has(undefined)) return [];
    return (flownRecovery ?? []).filter(device => device.deployEvent !== 'never' && device.id && onCarrier(device.id)
      && !openedIds.has(device.id) && !legacyNames.has(device.name));
  };
  const deployments = extractDeployments(result.events, series,
    Number.isFinite(summary.groundHitVelocity) ? summary.groundHitVelocity : null,
    tGround, recoveryFor, limits);

  /**
   * The FIRST deployment's own opening speed, to match `altitudeAtDeployment`
   * standing beside it — and `summary.deploymentVelocity` is NOT that.
   * FlightData.java:240-243 assigns that field inside a loop over EVERY flight
   * event, so on a dual-deploy rocket the LAST device wins: the field this app
   * documents as "first deployment" was carrying the main's speed, over the
   * ground, wind included. Reading it out of `deployments[0]` also inherits
   * that report's airspeed correction (see extractDeployments). The summary
   * stays as the fallback for a payload that reports a deployment velocity
   * without a deployment event to hang it on.
   */
  const velocityAtDeployment = deployments[0]?.velocityAtDeployment
    ?? (onlyLateDeploys ? null : summary.deploymentVelocity)
    ?? (tDeploy !== null ? at(series.time, series.velocity, tDeploy) : null);

  // Booster branches (staged flights): each separated stage flies its OWN
  // descent — apogee, recovery (or tumble), and landing verdict per stage.
  const branches: BranchReport[] = [];
  const landings = branchLandings(flightBranches);
  const missedRecovery: { device: FlownRecoveryDevice; branch?: string }[] = [];
  const { ignited, inFlight, afterLanding } = ignitionEvidence(result);
  const firstIgnition = new Map<string, number>();
  for (const { events } of flightBranches) {
    for (const event of events) {
      if (event.type === 'IGNITION' && event.motorMountId && Number.isFinite(event.time)) {
        firstIgnition.set(event.motorMountId, Math.min(firstIgnition.get(event.motorMountId) ?? Infinity, event.time));
      }
    }
  }
  const noIgnition = ignited.size === 0 && hasNoMotorsFiredAbort(result.events);
  const didNotIgnite = (id: string, mm: MountMotor) => ignited.size > 0 ? !ignited.has(id) : noIgnition || knownUnlitIgnition(mm.ignition.event,
    input.advisoryTree ? !hasIgnitionSourceStage(input.advisoryTree, id) : false);
  const recoveryById = input.recoveryByStage ?? (input.advisoryTree ? stageRecoveryById(input.advisoryTree) : undefined);
  const branchMotors = input.advisoryMotors && installedMounts(input.advisoryMotors, input.refusedMountIds)
    .filter(([id, mm]) => !didNotIgnite(id, mm));
  const motorTree = input.advisoryTree;
  const motorStages = motorTree ? stages(motorTree) : [];
  const motorsByStage = (motors: NonNullable<typeof branchMotors>) => motorInfoOf(motorTree!, motors, motorStages, true);
  const motorsByStageId = motorTree && branchMotors ? motorsByStage(branchMotors) : undefined;
  const inFlightMotorsByStageId = motorTree && branchMotors && afterLanding.size
    ? motorsByStage(branchMotors.filter(([id]) => !afterLanding.has(id))) : motorsByStageId;
  for (const b of detachedCarriers) {
    const split = b.events.find(e => e.type === 'STAGE_SEPARATION');
    const stageId = split?.sourceId;
    const membership = ownership?.membership.get(b);
    const carriedStages = membership?.initial ?? (stageId ? [stageId] : []);
    // A motor that first lit after its stage left belongs to the next branch.
    // Ignition before this branch's birth can be recorded on an ancestor only.
    const branchStageFacts = (inFlightOnly: boolean) => {
      const stageFacts = inFlightOnly ? inFlightMotorsByStageId : motorsByStageId;
      if (!stageId || !stageFacts) return stageMotorInfo?.[b.name];
      if (carriedStages.length <= 1) return stageFacts[stageId];
      const selected = membership?.departures.size && branchMotors ? motorsByStage(branchMotors.filter(([id]) => {
        if (inFlightOnly && afterLanding.has(id)) return false;
        const stage = mountStages?.get(id) ?? '';
        const departure = membership.departures.get(stage);
        if (departure === undefined || (firstIgnition.get(id) ?? Infinity) < departure.time) return true;
        const cut = b.events.indexOf(departure);
        return b.events.slice(0, cut).some(e => e.type === 'IGNITION' && e.motorMountId === id);
      })) : stageFacts;
      const facts = carriedStages.flatMap(id => selected[id] ? [selected[id]] : []);
      return facts.length ? { highPower: facts.some(f => f.highPower),
        label: facts.flatMap(f => f.label ? [f.label] : []).join(' + ') || undefined } : undefined;
    };
    const touchdown = landings.get(b);
    const impact = touchdown && !touchdown.inherited ? touchdown.time : null;
    const recoveryCarrier = ownership?.stagesAt(b, b.events.find(e => e.type === 'GROUND_HIT')) ?? carriedStages;
    const facts = branchStageFacts(false);
    const highPower = membership?.departures.size && motorsByStageId && facts
      ? recoveryCarrier.some(id => motorsByStageId[id]?.highPower === true) : facts?.highPower;
    const openedBeforeSeparation = !!split && openings.some(o => o.branch !== b
      && o.event.time <= split.time && (touchdown === undefined || o.event.time < touchdown.time)
      && recoveryCarrier.includes(o.stage));
    const recoveryStageId = b.events.find(e => e.type === 'STAGE_SEPARATION' && e.sourceId
      && recoveryById && Object.hasOwn(recoveryById, e.sourceId))?.sourceId;
    const recoveryFitted = membership && recoveryById ? recoveryCarrier.some(id => recoveryById[id] === true)
      : recoveryStageId !== undefined ? recoveryById![recoveryStageId]
        : recoveryStages ? recoveryStages.includes(b.name) : undefined;
    // Dec21:S7a-b9: the kernel copies the carrier's samples into the new branch.
    const peak = recordedPeak(b, split?.time, impact !== null);
    const apogee = touchdown?.inherited || peak.stillClimbing ? null : peak.altitude;
    const reached = b.series.altitude.filter(v => Number.isFinite(v));
    const highest = reached.length ? Math.max(...reached) : null;
    if (stageId && mountStages?.has(stageId)) {
      for (const device of missedRecoveryOn(b, impact, id => recoveryCarrier.includes(mountStages.get(id) ?? ''))) {
        missedRecovery.push({ device, branch: b.name });
      }
    }
    const vHit = impact === null ? null : at(b.series.time, b.series.velocity, impact);
    const landing = vHit !== null && Number.isFinite(vHit) ? Math.abs(vHit) : null;
    const bDeployments = extractDeployments(
      b.events, b.series, landing, touchdown?.time ?? null, recoveryFor, limits);
    const bLanding = impact === null ? null : bDeployments.length > 0
      ? (bDeployments[bDeployments.length - 1]!.descentRate ?? landing)
      : (verticalRateAt(b.series, impact) ?? landing);
    branches.push({
      name: b.name,
      ...(stageId ? { stageId } : {}),
      ...(highPower !== undefined ? { highPower } : {}),
      motorLabel: branchStageFacts(true)?.label,
      apogee,
      ...(highest !== null && highest !== apogee ? { highestAltitude: highest } : {}),
      ...(!touchdown ? { flightEnd: 'airborne' as const }
        : touchdown.inherited ? { flightEnd: 'ground-separation' as const } : {}),
      tumbles: b.events.some((e) => e.type === 'TUMBLE'),
      deployments: bDeployments,
      recoveryMass: impact !== null && !abortBeforeLanding(b.events, impact)
        ? boosterRecoveryMass(b.events, b.series, impact) : null,
      // Vertical, like the sustainer's — a booster drifts in the same wind, and
      // judging its arrival on ground speed charged the wind against it too.
      landingRate: bLanding,
      safeLandingRate: bLanding === null ? null : (bLanding <= limits.maxLandingRate || noticeEqual(bLanding, limits.maxLandingRate)),
      ...(recoveryFitted !== undefined ? { recoveryFitted } : {}),
      ...(openedBeforeSeparation && !bDeployments.length ? { openedBeforeSeparation: true } : {}),
    });
  }
  const landingRaw = tGround === null ? null : Number.isFinite(summary.groundHitVelocity)
    ? summary.groundHitVelocity : (tGround !== null ? at(series.time, series.velocity, tGround) : null);
  /** Speed over the ground at impact: descent AND wind drift. */
  const landingGroundSpeed = landingRaw === null ? null : Math.abs(landingRaw);
  /**
   * The DESCENT rate — vertical — which is what `limits.maxLandingRate` is
   * about. Drawn from the altitude series, because the kernel's velocity series
   * is speed over the ground and carries the full wind drift; see verticalRateAt.
   * The landing device's own settled figure is preferred (same instant, same
   * method); the trailing-window fallback covers a flight with no recovery
   * device at all, where a tumbling arrival has no settled rate to speak of and
   * the ground speed IS the honest number.
   */
  const landingRate = tGround === null ? null : deployments.length > 0
    ? (deployments[deployments.length - 1]!.descentRate ?? landingGroundSpeed)
    : (verticalRateAt(series,
      tGround ?? series.time[series.time.length - 1] ?? 0) ?? landingGroundSpeed);
  const safeLandingRate = landingRate === null ? null : (landingRate <= limits.maxLandingRate || noticeEqual(landingRate, limits.maxLandingRate));

  const primaryDelay = input.delayResolution?.mounts.find((m) => m.mountId === input.primaryMountId);
  const onMainCarrier = (componentId: string) => detachedCarriers.length === 0
    || (ownership?.carriersKnown === true && ownership.carrier.get(mountStages?.get(componentId) ?? '') === result);
  const mainAtTouchdown = ownership?.stagesAt(result, result.events.find(e => e.type === 'GROUND_HIT'));
  for (const device of missedRecoveryOn(result, tGround, id => {
    const stage = mountStages?.get(id);
    return stage && mainAtTouchdown && ownership?.carriersKnown ? mainAtTouchdown.includes(stage) : onMainCarrier(id);
  })) missedRecovery.push({ device });
  // A fixed primary in a mixed-burnout flight has no carrier-ballistic probe.
  // The kernel's last-burnout scalar is not that mount's optimum.
  const fixedOptimum = (mountId: string): number | null => {
    // The summary describes the main carrier only. A separated motor's
    // inherited burnout does not make that scalar its own ballistic optimum.
    if (!onMainCarrier(mountId)) return null;
    const burnouts = result.events.filter(e => e.type === 'BURNOUT' && Number.isFinite(e.time));
    const own = [...new Set(burnouts.filter(e => e.motorMountId === mountId).map(e => e.time))];
    if (own.length !== 1 || !Number.isFinite(summary.optimumDelay)) return null;
    const lastBurnout = Math.max(...burnouts.map(e => e.time));
    if (own[0]! < 0 || summary.optimumDelay! < 0) return null;
    // A single mount needs no burnout translation. Its established ballistic
    // scalar remains valid even when the reported flight stops before landing.
    if (input.delayResolution?.mounts.length === 1 && own[0] === lastBurnout) return summary.optimumDelay!;
    const apogee = eventTime(result, 'APOGEE');
    if (mainAborted || result.events.some(e => e.type === 'EXCEPTION')
      || tGround === null || !Number.isFinite(tGround) || apogee === null || !Number.isFinite(apogee)
      || apogee > tGround || lastBurnout >= apogee) return null;
    // The summary subtracts the last burnout on this branch. Translate its
    // coast back to this mount's burnout without changing a flown delay.
    const optimum = summary.optimumDelay! + lastBurnout - own[0]!;
    return Number.isFinite(optimum) && optimum >= 0 ? optimum : null;
  };
  const optimumDelayS = primaryDelay?.rawOptimum != null ? primaryDelay.rawOptimum
    : !onMainCarrier(input.primaryMountId ?? '') ? null
    : input.delayResolution ? fixedOptimum(input.primaryMountId ?? '') : summary.optimumDelay ?? null;
  // Attach advice for fixed delays established on the main carrier.
  // A factory-plugged mount has no charge timing to recommend.
  const catalogueIds = new Map(input.advisoryMotors?.map(([id, mm]) => [id, catalogueMotorId(mm.meta.motorId)]));
  const delayResolution = input.delayResolution ? {
    ...input.delayResolution,
    mounts: input.delayResolution.mounts.map(record => {
      const path = input.mountPaths?.get(record.mountId);
      const motorId = catalogueIds.get(record.mountId);
      const m = path ? { ...record, ...path, ...(motorId ? { motorId } : {}),
        ...(input.advisoryTree ? { count: mountMotorCount(input.advisoryTree, record.mountId) } : {}),
      } : record;
      if (m.mode === 'auto' || m.pluggedOnly || m.rawOptimum !== null) return m;
      const rawOptimum = fixedOptimum(m.mountId);
      const assigned = m.constraint ? input.advisoryMotors?.find(([id]) => id === m.mountId)?.[1] : undefined;
      const entry = assigned ? mountedDelayEntry(assigned, input.motorCatalogue) : meta?.delayPolicyMotor;
      return { ...m, rawOptimum, ...delayRecommendation(rawOptimum, m.constraint, entry, input.motorCatalogue) };
    }),
  } : undefined;
  const recommendedDelayS = delayResolution?.mounts.find(m => m.mountId === input.primaryMountId)?.recommendedDelay
    ?? recommendDelay(optimumDelayS);
  const groupDelays: RunGroupDelay[] = [];
  if (input.batch && input.batchGroups && delayResolution) {
    const byId = new Map(delayResolution.mounts.map(mount => [mount.mountId, mount]));
    for (const [index, ids] of input.batchGroups.entries()) {
      const mounts = ids.flatMap(id => {
        const record = byId.get(id);
        if (!record?.mountPath) return [];
        const fired = inFlight.has(id);
        return [{ mountPath: record.mountPath, delayS: fired ? record.flownDelay : null,
          ...(fired ? {} : { ignited: false }) }];
      });
      if (mounts.length !== ids.length || mounts.length === 0) break;
      groupDelays.push({ group: index + 1, mounts });
    }
  }

  // Landing drift + peak roll rate come from the symbol-keyed series (Pl /
  // θl / dΦ) — null on an engine artifact that predates that export.
  const drift = tGround === null ? { distanceM: null, bearingDeg: null } : extractLandingDrift(series);
  const maxRollRateRadS = extractMaxRollRate(series);

  const safeLiftoffSpeed = rodExitVelocity !== null ? meetsRodExitMinimum(rodExitVelocity, limits.minRodExitVelocity) : null;
  const safeThrustToWeight = thrustToWeightAtRod !== null
    ? thrustToWeightAtRod >= limits.minThrustToWeight : null;
  const missedRecoveryDeployment = missedRecovery.length ? true : undefined;
  const safeDeployment = deploymentVerdict({ deployments, branches, velocityAtDeployment, missedRecoveryDeployment, safetyLimits });
  let windAngleReserve: WindAngleReserve | undefined;
  const diagnose = input.windReserveRocket?.aeroDiagnostics?.bind(input.windReserveRocket);
  if (diagnose && tGround !== null && tRodExit !== null && !mainAborted) {
    // Diagnostics read the pad configuration. The bridge cannot select a
    // continuing branch's active stages or its reference diameter.
    const separatedByExit = [result, ...boosterBranches(result)].some(branch =>
      branch.events.some(e => e.type === 'STAGE_SEPARATION' && e.time <= tRodExit));
    const { time } = series;
    if (!separatedByMarginSample && !separatedByExit && time[0]! <= tRodExit && tRodExit <= time[time.length - 1]!) {
      const exactIndex = time.indexOf(tRodExit);
      const atExit = (values: number[]) => exactIndex >= 0 ? sampleAt(values, exactIndex) : at(time, values, tRodExit);
      const angleRad = atExit(series.aoa);
      const mach = atExit(series.mach);
      const cgM = atExit(series.cgLocation);
      const speedMs = atExit(series.velocity);
      const diameterM = info.refDiameter;
      if (angleRad !== null && Number.isFinite(angleRad) && angleRad >= 0
        && mach !== null && Number.isFinite(mach) && mach >= 0
        && speedMs !== null && Number.isFinite(speedMs) && speedMs > 0) {
        if (iRodClear < 0 && !hasAerodynamicForce(info)) {
          windAngleReserve = { exitAngleRad: angleRad, exitMach: mach, marginCal: null,
            zeroAngleRad: null, zeroCrosswindMs: null, zeroStatus: 'does-not-apply' };
        } else if (iRodClear >= 0 && cgM !== null && Number.isFinite(cgM)
          && Number.isFinite(diameterM) && diameterM > 0) {
          const rocket = { aeroDiagnostics: diagnose };
          const sample = { angleRad, mach, cgM, diameterM, speedMs };
          if (input.deferWindReserve) input.deferWindReserve(control => scanWindAngleReserveAsync(rocket, sample, control));
          else windAngleReserve = scanWindAngleReserve(rocket, sample);
        }
      }
    }
  }
  // The pad stack's allowance no longer applies once any part of it separates.
  const sourceMinimum = info.safetyLimits?.minStaticMargin ?? DEFAULT_SAFETY_LIMITS.minStaticMargin;
  const lengthFloor = info.stabilityFloorCal !== undefined && info.stabilityFloorCal < sourceMinimum
    ? info.stabilityFloorCal : undefined;
  const padFloor = normalizeStabilityFloor(lengthFloor, limits);
  const floorCal = separatedByMarginSample ? limits.minStaticMargin : padFloor;
  const marginState = stabilityState(launchStaticMarginCal, floorCal, limits);
  const staticMarginOk = marginState === null ? null : marginState === 'ok' || marginState === 'short-ok';
  const hasMarginAdvisory = marginState === 'under' || isStabilityCaution(marginState);

  // Weathercocking: how much the wind can rotate the velocity vector while
  // the rocket is slow. Ratio of wind speed to rod-exit speed is the standard
  // rule-of-thumb proxy.
  const weathercockRisk = rodExitVelocity === null || rodExitVelocity <= 0
    ? null
    : launch.windAverage / rodExitVelocity < 0.1 ? 'low'
    : launch.windAverage / rodExitVelocity < 0.25 ? 'moderate'
    : 'high';

  const comments: string[] = [];
  /** Index-aligned severity — see `SimRun.commentLevels`. */
  const levels: CommentLevel[] = [];
  const types: (NoteType | null)[] = [];
  const acks: (AckKey | null)[] = [];
  const checks: (SafetyLimitKey | null)[] = [];
  /**
   * Push a comment with its severity. Every `comments.push` in this function
   * goes through here so its text, level and metadata stay aligned —
   * a bare push would leave `levels` short and silently mis-colour every
   * comment after it.
   *
   * And every comment is SCRUBBED of the separator's `|` here (audit
   * 2026-09-22), because the comments are stored joined on COMMENT_SEP and
   * recovered by splitting on it. Comments quote names from the design file —
   * a recovery device's, a booster's — and a chute named "Main | 36in" split
   * into two, shifting every later level by one: the under-stable warning
   * rendered as plain info, a flight-safety failure without its red. With no
   * `|` in any comment, every one in the joined string is a separator and the
   * split gives back exactly what was said. Any `|`, not just " | ": a name
   * ending "Main |" would put a second, unspaced bar beside the separator.
   */
  const say = (type: NoteType | null, text: string, level: CommentLevel = 'info', ack?: AckKey, check = recoveryCommentCheck(ack?.type)): void => {
    comments.push(text.replace(/\|/g, '/'));
    levels.push(level);
    types.push(type);
    acks.push(ack ?? null);
    checks.push(check);
  };
  const installedSpecs = input.advisoryMotors
    ? installedMounts(input.advisoryMotors, input.refusedMountIds).map(([, mm]) => mm.spec)
    : [input.motor];
  for (const note of new Set(installedSpecs.map(cachedCurveFallbackNote))) {
    if (note) say('curve-cache', note, 'caution');
  }
  const units = input.units ?? INITIAL_UNITS;
  const speed = (si: number) => noticeQuantity('velocity', si, units);
  const limitText = (key: SafetyLimitKey) => formatSafetyLimit(key, limits[key], units);
  const custom = (key: SafetyLimitKey) => limits[key] !== DEFAULT_SAFETY_LIMITS[key];
  const defaultText = (key: SafetyLimitKey) => ` (the app's default is ${formatSafetyLimit(key, DEFAULT_SAFETY_LIMITS[key], units)})`;
  const displayedSpeeds = (text: string) => text.split(' (', 2).map(part => part.split(' ', 1)[0]!);
  const hidesSpeedComparison = (si: number, text: string, limit: number, label: string) => {
    const direction = noticeEqual(si, limit) ? 0 : Math.sign(si - limit);
    const bounds = displayedSpeeds(label);
    return displayedSpeeds(text).some((shown, index) => {
      const bound = bounds[index]!;
      // A measurement shown as "<0.001" cannot read as above anything, nor as
      // below a bound that also reads "<0.001".
      if (shown.startsWith('<') && (direction > 0 || bound.startsWith('<'))) return true;
      const measured = Number(shown);
      return tinyLimitHidesComparison(measured, bound, direction)
        || (Number.isFinite(measured) && Number.isFinite(Number(bound)) && Math.sign(measured - Number(bound)) !== direction);
    });
  };
  const comparedSpeed = (si: number, key: SafetyLimitKey) => {
    if (!custom(key)) return noticeQuantity('velocity', si, units, { against: limits[key] });
    const text = speed(si);
    if (!hidesSpeedComparison(si, text, limits[key], limitText(key))) return text;
    return si > limits[key] ? 'just above' : 'just below';
  };
  const openingText = (si: number, hard: boolean): string => {
    const preferred = 'maxDeploymentVelocity';
    const high = 'warnDeploymentVelocity';
    const key = hard ? high : preferred;
    const personalBand = custom(preferred) || custom(high);
    const [preferredLabel, ceilingLabel] = formatSafetySpeedBand(preferred, high, limits[preferred], limits[high], units);
    const bound = hard ? ceilingLabel : preferredLabel;
    const measured = personalBand ? formatCustomSafetySpeed(si, units.velocity) : comparedSpeed(si, key);
    const nearBound = personalBand ? hidesSpeedComparison(si, measured, limits[key], bound) : measured.startsWith('just ');
    if (custom(key)) {
      const target = `your ${bound} ${hard ? 'opening caution ceiling' : 'preferred opening speed'}${defaultText(key)}`;
      const verdict = hard ? 'hard opening.' : 'fast opening; watch for a zippered tube.';
      return `${nearBound ? 'just above' : `at ${measured} — above`} ${target} — ${verdict}`;
    }
    if (nearBound) return `just above the ${bound} ${hard ? 'limit — hard opening.' : 'preferred speed — fast opening; watch for a zippered tube.'}`;
    return `at ${measured} — ${hard ? `hard opening, past the ${bound} limit.` : `fast opening, above the preferred ${bound}; watch for a zippered tube.`}`;
  };
  const landingText = (si: number, cd = ''): string => {
    const key = 'maxLandingRate';
    const measured = comparedSpeed(si, key);
    const bound = limitText(key);
    const target = custom(key) ? `your ${bound} landing target${defaultText(key)}` : `the ${bound} landing target`;
    return measured.startsWith('just ') ? `just above ${target}${cd}.`
      : `at ${measured} of descent${cd} — above ${target}.`;
  };
  const windAdvice = groundWindAdvice(launch.windAverage, units);
  if (windAdvice) say('ground-wind', windAdvice, 'caution', { type: 'ground-wind', subject: [ackSubject(undefined, 'Launch')], value: launch.windAverage });
  const pluggedCharge = input.advisoryTree && !noIgnition
    ? pluggedChargeFlightAdvice(input.advisoryTree, installedMounts(input.advisoryMotors ?? [], input.refusedMountIds),
      result, input.delayResolution, input.advisoryMountNames)
    : null;
  // A device the plugged-charge Danger below already reports as not deployed is not reported again here.
  const reportedMissing = new Set(pluggedCharge?.recoveryIds ?? []);
  for (const { device, branch } of missedRecovery) {
    if (device.id && reportedMissing.has(device.id)) continue;
    const prefix = branch ? `${noteField(branch)}: ` : '';
    say('recovery-missed', `${prefix}“${noteField(device.name)}” did not open in flight. The landing rate reflects the devices that opened in time. Check its deployment settings.`, 'caution');
  }
  if (input.unresolvedMotors?.length) {
    say('unresolved-motors', `Unresolved motors were left out of this flight (${input.unresolvedMotors.map(m => `“${noteField(m)}”`).join(', ')}). Check the motor assignments before relying on this result.`, 'caution');
  }
  for (const note of flightLimitAdvice(result, advisoryLimits, flightConfig ?? 'Working settings', input.advisoryTree, units)) say(note.type, note.text, note.level);
  const chargeWarnings: EngineWarning[] = pluggedCharge?.cause
    ? [{ key: 'PLUGGED_CHARGE_MISSING', priority: 'NORMAL', message: pluggedCharge.cause }] : [];
  if (pluggedCharge) for (const consequence of pluggedCharge.consequences) say(consequence.type, consequence.text, 'warning');
  for (const stage of pluggedCharge?.missingStageTriggers ?? []) {
    chargeWarnings.push({ key: 'STAGE_SEPARATION_TRIGGER_MISSING', priority: 'NORMAL', message: stage.caution });
    say('plugged-separation-consequence', stage.danger, 'warning');
  }
  if (input.advisoryTree && tGround !== null && !mainAborted) {
    const cutOff = ignitionCutOffBySeparation(input.advisoryTree, installedMounts(input.advisoryMotors ?? [], input.refusedMountIds), result.events)
      .filter(id => !ignited.has(id));
    const names = cutOff.length ? input.advisoryMountNames ?? mountNamesOf(motorMounts(input.advisoryTree), noteField) : {};
    for (const id of cutOff) say('burnout-ignition-cut-off', `The motor in “${noteField(ownEntry(names, id) ?? 'Motor mount')}” did not ignite. `
      + `${BURNOUT_CUTOFF} The rocket carried that motor unburned. Check the ignition and separation settings.`, 'warning');
  }
  if (input.advisoryTree) for (const [id, mm] of input.advisoryMotors ?? []) {
    if (didNotIgnite(id, mm) || input.refusedMountIds?.includes(id)) continue;
    const flown = input.delayResolution?.mounts.find(m => m.mountId === id)?.flownDelay;
    const delay = flown === 'plugged' ? Infinity : typeof flown === 'number' ? flown : mm.spec.ejectionDelay;
    const note = zeroDelayRecoveryAdvice(input.advisoryTree, id, delay, mm.meta.autoDelay && flown === undefined);
    if (note) say('zero-delay-recovery', `${noteField(flightConfig ?? 'Working settings')} — ${noteField(mm.label)}: Configuration caution: ${note}`, 'caution');
  }
  // Format the kernel's static warnings into the app's voice here too: this
  // blob becomes the launch report AND the Comments column of the saved-runs
  // CSV/XLSX, where a raw "[Warning.DISCONTINUITY]" token is just noise. They
  // retain their design-note tier in the report and API notes too.
  const staticTypes = info.warningTypes?.length === info.warningTexts.length ? info.warningTypes : undefined;
  for (const [index, t] of info.warningTexts.entries()) {
    if (/^\[Warning\.MOTOR_TOO_(LONG|WIDE)\]/.test(t)) continue;
    const tier = staticWarningTier(t);
    // The margin verdict carries the CP caveat. Keep the part and remedy here.
    const text = hasMarginAdvisory && info.hasPossibleBaseDragModel
      && t.startsWith('Possible base-drag model:') ? t.replace(` ${BASE_DRAG_MARGIN_NOTE}`, '') : t;
    const type = staticTypes ? staticTypes[index] ?? null : knownNoteType(staticWarningKey(t)) ?? null;
    say(type, formatWarningText(text, units), tier === 'danger' ? 'warning' : tier === 'caution' ? 'caution' : 'info');
  }
  // Unstamped runs retain the Mach-0.9 note. The Mach-2 note names the model
  // from the run stamp and follows the transonic note on fast flights.
  if ((aeroModel ?? 'classic') === 'classic' && summary.maxMachNumber > MACH_AUTO_THRESHOLD) {
    const model = aeroModel === undefined ? 'this aero model' : `the ${aeroModelLabel(aeroModel, rogersKbf)} model`;
    say('barrowman-transonic',
      `Flight reaches Mach ${summary.maxMachNumber.toFixed(2)} on ${model}, `
      + `which is approximate past ~Mach ${MACH_AUTO_THRESHOLD}. ${BARROWMAN_TRANSONIC_MARGIN_NOTE} `
      + 'Preferences → Aerodynamics offers the Supersonic model — switching '
      + 'changes the model for the entire flight, so expect stability and apogee to shift.');
  }
  if (aeroModel === 'classic' && summary.maxMachNumber > MACH_BARROWMAN_MARGIN_THRESHOLD) {
    const note = fastBarrowmanMarginNote(result, tRodExit, tDeploy, firstSeparation,
      padFloor, limits.minStaticMargin, aeroModelLabel(aeroModel, rogersKbf));
    say(note.type, note.text, note.level);
  }
  const usesNozzleModel = pressureThrustActive({ aeroModel, ...(rogersKbf !== undefined ? { rogersKbf } : {}) });
  const effects = summary.nozzleImpulses;
  const nozzleImpulses = usesNozzleModel && effects && summary.nozzleTermsEvaluated
      && (input.nozzleTerms?.pressureThrustEnabled !== false || input.nozzleTerms?.nozzleBaseReliefEnabled !== false)
    ? effects : undefined;
  if (usesNozzleModel && input.nozzleTerms?.pressureThrustEnabled !== false) {
    // Batch has one stage, so any in-flight ignition belongs to the stage with the configured exit.
    const batchUnlit = input.batch === true && inFlight.size === 0;
    const applied = input.nozzleReport?.applied ?? (batchUnlit ? [] : nozzleStages);
    const unlit = input.nozzleReport?.unlit ?? (batchUnlit ? nozzleStages : undefined);
    if (applied?.length) say('nozzle-pressure-model',
      `${PRESSURE_THRUST_COMMENT_PREFIX}${listAnd(applied.map(stage => noteField(stage)))} `
      + `${applied.length === 1 ? 'carries' : 'carry'} a nozzle exit diameter, so the motor's ${PRESSURE_THRUST_EXPLANATION}`
      + " Set the stage's Nozzle exit diameter to zero, or "
      + 'fly Classic Extended Barrowman, to fly the published curve. A blank nozzle field stays automatic.'
      + ' Pressure thrust and power-on base-drag relief use only the share of motors producing thrust at that instant. '
      + 'Usable exits weight each motor copy, including non-igniting copies in a typed total; if an exit is unknown, the typed stage area is shared by casing area when casing sizes are known. '
      + nozzleFadeText(summary.pressureThrustTailoff));
    if (unlit?.length) {
      const detail = input.nozzleReport || afterLanding.size
        ? `No motor on ${unlit.length === 1 ? 'that stage' : 'those stages'} ignited in flight.`
        : 'Corrections apply while motors on the stage produce thrust.';
      say('nozzle-configured-unlit', `Nozzle exit configured for ${listAnd(unlit.map(stage => noteField(stage)))}. ${detail}`);
    }
  }
  if (nozzleImpulses) {
    const { pressureThrustNs, pressureThrustPercent, baseReliefNs } = nozzleImpulses;
    say('nozzle-impulse', `Pressure-thrust impulse ${noticeNumber(pressureThrustNs, 6)} N·s (${noticeNumber(pressureThrustPercent, 6)} % of nozzle-equipped motors’ curve impulse). `
      + `Base-drag relief ${noticeNumber(baseReliefNs, 6)} N·s (unanchored, with no component measurements confirming its size).`);
  }
  if (safeLiftoffSpeed === false) {
    const rodGuidance = limitText('minRodExitVelocity');
    const measurement = comparedSpeed(rodExitVelocity!, 'minRodExitVelocity');
    const measured = measurement.startsWith('just below') ? `just below ${rodGuidance}` : measurement;
    if (custom('minRodExitVelocity')) {
      say('rod-exit-low', `Rod-exit speed ${measurement.startsWith('just below') ? 'just below' : `${measurement} is below`} your ${rodGuidance} minimum${defaultText('minRodExitVelocity')}.`, 'warning', undefined, 'minRodExitVelocity');
    } else say('rod-exit-low', `Rod-exit speed ${measured}${measured.startsWith('just below') ? '' : ` < ${rodGuidance}`} guidance.`, 'warning', undefined, 'minRodExitVelocity');
  }
  if (safeThrustToWeight === false) {
    const measured = thrustToWeightAtRod!.toFixed(1);
    const key = 'minThrustToWeight';
    const bound = limitText(key);
    const roundedTie = Number(measured) >= Number(bound.split(':', 1)[0]);
    if (custom(key)) {
      const comparison = roundedTie ? 'at rod exit is just below' : `${measured}:1 at rod exit is below`;
      say('thrust-to-weight-low', `Thrust:weight ${comparison} your ${bound} minimum${defaultText(key)}.`, 'warning', undefined, key);
    } else {
      const comparison = roundedTie ? 'at rod exit is just below' : `${measured}:1 at rod exit <`;
      say('thrust-to-weight-low', `Thrust:weight ${comparison} ${bound}.`, 'warning', undefined, key);
    }
  }
  /**
   * DEVICES THAT OPEN TOGETHER SHARE ONE SENTENCE (v0.171). A cluster of mains,
   * or two chutes on one event, carry the same opening speed and the same
   * descent, so a sentence per device said the same thing twice — and "Landing
   * under Parachute" read as if that canopy alone brought the rocket down.
   * Each sentence is rendered with a placeholder subject; devices whose
   * sentences are otherwise identical are named together in one.
   */
  type DeviceLine = { type: NoteType; names: string[]; level: CommentLevel; render: (who: string, many: boolean) => string; ack: AckKey & { value: number } };
  const deviceLines = new Map<string, DeviceLine>();
  const sayDevice = (type: NoteType, device: DeploymentReport, render: DeviceLine['render'], level: CommentLevel,
    value: number): void => {
    const key = `${type}|${level}|${render('{device}', false)}`;
    const hit = deviceLines.get(key);
    const subject = ackSubject(device.sourceId, device.device);
    if (hit) {
      hit.names.push(device.device);
      hit.ack = { type, subject: [...hit.ack.subject, subject], value: Math.max(hit.ack.value, value) };
    } else {
      deviceLines.set(key, { type, names: [device.device], level, render, ack: { type, subject: [subject], value } });
    }
  };
  // Two canopies with ONE name (desktop OR's default "Parachute" on both) read
  // "Parachute and Parachute"; they are counted instead.
  const nameDevices = (names: readonly string[]): string => {
    const counts = new Map<string, number>();
    for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
    return listAnd([...counts].map(([n, c]) => (c > 1 ? `${noteField(n)} (×${c})` : noteField(n))));
  };
  const flushDevices = (branch?: BranchReport): void => {
    for (const line of deviceLines.values()) {
      const { ack, names } = line;
      const subject = branch ? [ackSubject(branch.stageId, branch.name, 'branch'), ...ack.subject] : ack.subject;
      say(line.type, line.render(nameDevices(names), names.length > 1), line.level, {
        ...ack, subject, ...(ack.type === 'drogue-descent' || ack.type === 'opening-speed'
          ? { tier: line.level === 'warning' ? 'danger' : 'caution' } as const : {}),
      });
    }
    deviceLines.clear();
  };
  // Both the sustainer and separated stages use the same drogue limits and
  // wording, so a failed branch descent check always has an explanation.
  const sayDrogueDescent = (d: DeploymentReport, prefix = '') => {
    if (d.descentOk === false && !d.isLanding) {
      const rate = Math.abs(d.descentRate!);
      const high = 'warnDrogueDescentRate';
      const preferred = 'maxDrogueDescentRate';
      const atCeiling = noticeEqual(rate, limits[high]);
      const fast = rate > limits[high] && !atCeiling;
      const personalBand = custom(preferred) || custom(high);
      const measured = fast && personalBand ? formatCustomSafetySpeed(rate, units.velocity) : speed(rate);
      const [preferredLabel, upper] = formatSafetySpeedBand(preferred, high, limits[preferred], limits[high], units);
      const nearTarget = !fast && (personalBand ? hidesSpeedComparison(rate, measured, limits[preferred], preferredLabel)
        : comparedSpeed(rate, preferred).startsWith('just '));
      const nearCeiling = personalBand ? hidesSpeedComparison(rate, measured, limits[high], upper)
        : fast && comparedSpeed(rate, high).startsWith('just ');
      const ceiling = custom(high) ? (upper.startsWith('<') ? `your caution ceiling (${upper.replaceAll('<', 'under ')})${defaultText(high)}`
        : `your ${upper} caution ceiling${defaultText(high)}`) : upper;
      const target = custom(preferred) ? (preferredLabel.startsWith('<') ? `your preferred rate (${preferredLabel.replaceAll('<', 'under ')})${defaultText(preferred)}`
        : `your preferred ${preferredLabel}${defaultText(preferred)}`) : `the preferred ${preferredLabel}`;
      sayDevice('drogue-descent', d, (who) => `${prefix}Descent under ${who} is ${nearTarget || nearCeiling ? '' : `${measured} — `}`
        + (fast
          ? `${nearCeiling ? 'just above' : 'past'} ${custom(high) ? ceiling : `the ${ceiling} limit`} for a drogue.`
          : `${nearTarget ? 'just above' : 'above'} ${target}, ${nearCeiling ? `${atCeiling ? 'at' : 'just below'} ${ceiling}` : `in the caution band up to ${ceiling}`}.`),
      fast ? 'warning' : 'caution', rate);
    }
  };
  const sayOpening = (d: DeploymentReport, prefix = '') => {
    if (d.openingOk !== false && d.openingOk !== 'caution') return;
    const opening = Math.abs(d.velocityAtDeployment!);
    const personalOpening = custom('maxDeploymentVelocity') || custom('warnDeploymentVelocity');
    const ground = d.groundSpeedAtDeployment;
    const over = ground != null && ground - opening > 0.1
      ? ` It is moving ${personalOpening ? formatCustomSafetySpeed(ground, units.velocity) : speed(ground)} over the ground.` : '';
    const basis = deploymentSpeedBasisLabel(d);
    const hard = d.openingOk === false;
    sayDevice('opening-speed', d, (who, many) => `${prefix}${who} ${many ? 'open' : 'opens'} ${openingText(opening, hard)}`
      + (basis ? ` The opening check uses the ${basis}.` : '')
      + over + ` ${openingPolicy(deploymentRole(d), limits).expectation} These speed limits do not rate your recovery hardware.`, hard ? 'warning' : 'caution', opening);
  };
  for (const d of deployments) {
    sayOpening(d);
    sayDrogueDescent(d);
    if (d.descentOk === false && d.isLanding) {
      // The app's strongest claim about a design has to carry its own
      // reconciliation. It names the coefficient it rests on (the owner's
      // reports twice turned on "which Cd did that run use?"), and — when there
      // is wind — the ground speed too, so the two figures a reader can see
      // elsewhere cannot look like a contradiction. Before v0.100 this sentence
      // quoted the GROUND speed and called it a descent rate.
      // Name where the coefficient came from as well as what it was: a
      // landing-too-fast verdict on an untyped canopy rests on a number
      // nobody entered, and the reader has to be able to see that.
      const automatic = d.diameter === null ? ', calculated from the streamer’s strip length and material'
        : ', the automatic value for a canopy with none typed';
      const cdSaid = d.cd === null ? ''
        : ` on a drag coefficient of ${d.cd.toFixed(2)}${d.cdAutomatic ? automatic : ''}`;
      // When the descent speed is only "just above" a personal target, a rounded
      // ground speed can read below it, so print that at the target's precision.
      const besideHidden = custom('maxLandingRate') && comparedSpeed(d.descentRate!, 'maxLandingRate').startsWith('just ');
      const drift = d.groundSpeed !== null && d.descentRate !== null
        && d.groundSpeed - d.descentRate > 0.1
        ? ` It touches down at ${besideHidden ? formatCustomSafetySpeed(d.groundSpeed, units.velocity) : speed(d.groundSpeed)} over the ground, the rest of that being wind drift.`
        : '';
      sayDevice('landing-rate', d, (who) => `Landing under ${who} ${landingText(d.descentRate!, cdSaid)}${drift}`, 'warning', Math.abs(d.descentRate!));
    }
  }
  flushDevices();
  const fallbackOpening = openingVerdict(velocityAtDeployment, undefined, limits);
  if (deployments.length === 0 && (fallbackOpening === false || fallbackOpening === 'caution')) {
    const hard = fallbackOpening === false;
    say('opening-speed', `Deployment ${openingText(Math.abs(velocityAtDeployment!), hard)}`,
    hard ? 'warning' : 'caution', undefined, 'maxDeploymentVelocity');
  }
  if (deployments.length === 0 && safeLandingRate === false) {
    say('landing-rate', `Landing ${landingText(landingRate!)}`, 'warning', undefined, 'maxLandingRate');
  }
  if (hasMarginAdvisory && launchStaticMarginCal !== null) {
    const advisory = stabilityAdvisory(launchStaticMarginCal, floorCal, marginState, info.hasPossibleBaseDragModel === true, limits);
    if (advisory) say(advisory.type, advisory.text, advisory.level, undefined, 'minStaticMargin');
  }
  const chargeStages = input.advisoryTree ? kernelStageIdByNode(input.advisoryTree) : undefined;
  const chargeStage = input.primaryMountId ? chargeStages?.get(input.primaryMountId) : undefined;
  const chargeMounts = noIgnition ? [] : input.delayResolution?.mounts.filter(m => {
    // A motor that lit on the ground has no charge that could open anything in flight.
    if (afterLanding.has(m.mountId)) return false;
    if (chargeStage !== undefined && chargeStages?.get(m.mountId) !== chargeStage) return false;
    const assigned = input.advisoryMotors?.find(([id]) => id === m.mountId)?.[1];
    return !assigned ? ignited.size === 0 || ignited.has(m.mountId) : !didNotIgnite(m.mountId, assigned);
  });
  if (chargeMounts ? chargeMounts.length > 0 && chargeMounts.every(m => m.flownDelay === 'plugged') : !Number.isFinite(motor.ejectionDelay)) {
    // Plugged motor: no charge to compare against the optimum — instead note
    // the optimum for anyone flying this motor WITH eject another day.
    const mount = primaryDelay && chargeMounts?.some(m => m.mountId !== primaryDelay.mountId)
      ? ` for ${noteField(primaryDelay.mountName)}` : '';
    say('plugged-motor-advice', optimumDelayS !== null && Number.isFinite(optimumDelayS)
      ? `Plugged motor (no ejection charge) — recovery must deploy on apogee/altitude electronics. If flown with motor eject instead, the optimal delay${mount} is ${optimumDelayS.toFixed(1)}s.`
      : 'Plugged motor (no ejection charge) — recovery must deploy on apogee/altitude electronics.');
  } else if (!noIgnition && Number.isFinite(motor.ejectionDelay) && optimumDelayS !== null && Number.isFinite(optimumDelayS)
      && Math.abs(motor.ejectionDelay - optimumDelayS) > 1.5) {
    const label = primaryDelay && input.delayResolution?.mounts.some(m => m.mountId !== primaryDelay.mountId)
      ? `${noteField(primaryDelay.mountName)}: flown` : 'Flown';
    say('delay-offset', `${label} delay ${motor.ejectionDelay}s vs optimal ${optimumDelayS.toFixed(1)}s.`, 'info',
      { type: 'delay-offset', subject: [ackSubject(input.primaryMountId, label)], value: Math.abs(motor.ejectionDelay - optimumDelayS) });
  }
  for (const m of chargeMounts ?? []) {
    if (m.mountId === input.primaryMountId || m.flownDelay === 'plugged') continue;
    const optimum = m.rawOptimum ?? fixedOptimum(m.mountId);
    if (optimum !== null && Math.abs(m.flownDelay - optimum) > 1.5) say('delay-offset', `${noteField(m.mountName)}: flown delay ${m.flownDelay}s vs optimal ${optimum.toFixed(1)}s.`, 'info',
      { type: 'delay-offset', subject: [ackSubject(m.mountId, m.mountName)], value: Math.abs(m.flownDelay - optimum) });
  }
  // BOOSTER RECOVERY. A booster flying a motor over the high-power line has to
  // recover actively; a smaller one may tumble in, and that is not warned about.
  //
  // The landing-rate check used to sit in the `else` of "no recovery device",
  // so a CHUTELESS booster was never graded on how fast it came in — at any
  // speed, high power or not. b.safeLandingRate is computed for every branch,
  // so the data was always there and only the branching hid it.
  for (const b of branches) {
    const landTxt = b.landingRate !== null ? speed(b.landingRate) : 'unknown speed';
    if (b.deployments.length === 0 && !b.openedBeforeSeparation && b.highPower === true) {
      const name = noteField(b.name);
      const descent = b.flightEnd === 'ground-separation' ? 'it separated on the ground'
        : b.flightEnd === 'airborne' ? 'the recording ended before landing'
          : `it ${b.tumbles ? 'tumbles' : 'falls'} in at ${landTxt}`;
      if (!b.recoveryFitted) {
        say('booster-no-recovery', `${name} has NO recovery device — a booster this size must recover actively; ${descent}.`, 'warning');
      } else if (b.flightEnd === 'airborne') {
        say('booster-recovery-unconfirmed', `${name}: deployment and landing are unconfirmed because the recording ended before either event.`, 'info');
      } else {
        const opening = b.flightEnd === 'ground-separation' ? 'never opened before touchdown' : 'never opened';
        say('booster-recovery-never-opened', `${name}'s recovery device ${opening} — a booster this size must recover actively; ${descent}. Check its deployment event.`, 'warning');
      }
    } else if (b.safeLandingRate === false) {
      const group = b.deployments.filter(d => d.isLanding);
      say('landing-rate', `${noteField(b.name)} lands ${landingText(b.landingRate!)}`, 'warning', group.length ? {
        type: 'landing-rate', subject: [ackSubject(b.stageId, b.name, 'branch'), ...group.map(d => ackSubject(d.sourceId, d.device))],
        value: Math.abs(b.landingRate!),
      } : undefined, 'maxLandingRate');
    }
    for (const d of b.deployments) {
      sayDrogueDescent(d, `${noteField(b.name)}: `);
      sayOpening(d, `${noteField(b.name)}: `);
    }
    flushDevices(b);
  }

  const maxFlightTimeS = flownMaxFlightTimeS({ maxFlightTimeS: input.maxFlightTimeS ?? launch.maxFlightTimeS });
  const stopWarnings = abortWarnings(result, maxFlightTimeS);
  const advisoryMotors = (input.advisoryMotors ?? []).filter(([id]) => !input.refusedMountIds?.includes(id));
  const fitMotorNames = input.fitMotorNames;
  const fitMotors = fitMotorNames ? advisoryMotors.map(([id, mm]) => {
    const label = fitMotorNames.get(id);
    return [id, label === undefined ? mm : { ...mm, label }] as const;
  }) : advisoryMotors;
  const fitWarnings = input.advisoryTree ? motorFitWarnings(input.advisoryTree,
    fitMotors, units, input.displayMountName,
    { names: input.advisoryMountNames, includeMountId: true }) : [];
  const thrustWarnings = input.advisoryTree ? asymmetricThrustWarnings(input.advisoryTree,
    advisoryMotors, result, input.advisoryMountNames) : [];
  const rawWarnings = [...stopWarnings, ...chargeWarnings, ...thrustWarnings, ...fitWarnings,
    ...(result.warnings ?? []).filter(w => !readableWarning(w) || w.key !== 'THICK_FIN' || keepWarning(w.message))
      .map(w => readableWarning(w) ? withNoRecoveryDescent(w, result.events) : w)];
  const warnings = storedWarnings(rawWarnings);
  const warningAcks = rawWarnings.every(w => readableWarning(w) && w.key !== 'StoredWarningsUnavailable')
    ? rawWarnings.map(w => warningAckOf(w) ?? null) : undefined;
  const mountPath = input.mountPaths?.get(input.launchMountId ?? input.primaryMountId ?? '')?.mountPath;
  const motorId = catalogueMotorId(meta?.motorId);
  const exportContext = runExportContext(launch, input.weatherSnapshot ?? null);
  const motorDisplayManufacturer = recordedExManufacturer(meta?.manufacturer, input.motorDisplayManufacturer);
  const expectedRailMounts = validBatchMounts(input.batchMounts)
    ? input.batchMounts.filter(m => m.role !== 'empty' && m.ignition !== 'never' && m.ignition !== 'after-landing').map(m => m.mountId)
    : advisoryMotors.length > 0
      ? advisoryMotors.filter(([id, motor]) => !knownUnlitIgnition(motor.ignition.event,
        input.advisoryTree ? !hasIgnitionSourceStage(input.advisoryTree, id) : false)).map(([id]) => id)
      : (meta?.motorCount ?? 1) > 1 || boosterMotors?.length ? null : undefined;
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    when: Date.now(),
    maxFlightTimeS,
    rocket: rocketName,
    motor: displayDesignation(motor.designation, meta?.manufacturer),
    motorDesignation: motor.designation,
    ...(motorId ? { motorId } : {}),
    ...(mountPath ? { mountPath } : {}),
    ...(input.designFingerprint ? { designFingerprint: input.designFingerprint } : {}),
    ...(input.motorDisplayName !== undefined ? { motorDisplayName: input.motorDisplayName } : {}),
    ...(motorDisplayManufacturer === undefined ? {} : { motorDisplayManufacturer }),
    manufacturer: meta?.manufacturer ?? '',
    motorDiameterMm: Math.round(motor.diameter * 1000 * 10) / 10,
    motorType: motorTypeLabel(meta?.type),
    propellant: meta?.propellant ?? '',
    motorCase: meta?.motorCase ?? '',
    motorCount: meta?.motorCount ?? 1,
    ...(input.completeMotorCount ? { completeMotorCount: true as const } : {}),
    delayS: motor.ejectionDelay,
    ...(delayResolution ? { delayResolution } : {}),
    ...(input.refusedMountIds?.length ? { refusedMountIds: [...input.refusedMountIds],
      ...(input.refusedMountIds.every(id => input.mountPaths?.has(id))
        ? { refusedMountPaths: input.refusedMountIds.map(id => input.mountPaths!.get(id)!.mountPath) } : {}) } : {}),
    maxAltitude: summary.maxAltitude,
    ...(barometricApogeeM === null ? {} : { barometricApogeeM }),
    ...(input.flownCurves === undefined ? {} : { flownCurves: input.flownCurves }),
    ...(input.unweighed ? { unweighed: input.unweighed } : {}),
    ...(safetyLimits ? { safetyLimits } : {}),
    ...(advisoryLimits ? { advisoryLimits: { ...advisoryLimits }, maxAirspeedMs } : {}),
    maxVelocity: summary.maxVelocity,
    maxMach: summary.maxMachNumber,
    maxAcceleration: summary.maxAcceleration,
    timeToApogee: summary.timeToApogee,
    timeToBurnout: tBurnout,
    timeToRodDeparture: tRodExit,
    rodExitVelocity,
    railProfile: railProfileFromFlight(result, launch, expectedRailMounts),
    guidedLengthM: guideLength,
    enteredRodLengthM: launch.launchRodLengthM,
    launchGuideReason: result.launchGuideReason,
    launchGuideIgnoredButtons: result.launchGuideIgnoredButtons,
    thrustToWeightAtRod,
    launchMass,
    burnoutMass,
    burnoutMassSettled: burnoutMass !== null,
    recoveryEvents: completedRecoveryEvents(result),
    ...(missedRecoveryDeployment ? { missedRecoveryDeployment } : {}),
    rodExitAoa,
    ...(windAngleReserve ? { windAngleReserve } : {}),
    launchCG,
    launchCP,
    launchStaticMarginCal,
    stabilityFloorCal: floorCal,
    launchGuideDesignValues,
    ...(guideExitSampleAfterSeparation ? { guideExitSampleAfterSeparation: true as const } : {}),
    launchStaticMarginPct,
    altitudeAtDeployment,
    velocityAtDeployment,
    ...(velocityAtDeployment !== null && deployments[0]?.openingSpeedBasis !== 'airspeed'
      ? { storedDeploymentBasis: 'unknown' as const } : {}),
    lastDeploymentGroundSpeed: summary.deploymentVelocity !== null && Number.isFinite(summary.deploymentVelocity)
      && summary.deploymentVelocity >= 0 ? summary.deploymentVelocity : null,
    deployments,
    branches: branches.length > 0 ? branches : undefined,
    boosterMotors: boosterMotors && boosterMotors.length > 0 ? boosterMotors : undefined,
    landingRate,
    safeLandingRate,
    groundHitVelocity: summary.groundHitVelocity,
    totalFlightTime: tGround !== null && Number.isFinite(tGround) ? tGround : summary.flightTime,
    optimumDelayS,
    lastBurnoutOptimalDelayS: Number.isFinite(summary.optimumDelay) ? summary.optimumDelay : null,
    recommendedDelayS,
    safeLiftoffSpeed,
    safeThrustToWeight,
    safeDeployment,
    staticMarginOk,
    staticMarginState: marginState,
    weathercockRisk,
    // Preserve an old artifact's absent warnings unless flight events themselves
    // establish an abort or an incomplete branch.
    //
    // A SIM_ABORT is folded in as a HIGH warning. The kernel does NOT raise one
    // of its own for an abort — it stops the flight and returns normally — so
    // before this a design that never left the pad came back with apogee 0, an
    // empty warning list and nothing anywhere saying why. On the beta test
    // corpus 17 of the 72 flyable designs end this way, almost all .CDX1.
    ...(result.warnings !== undefined || chargeWarnings.length > 0 || stopWarnings.length > 0 || thrustWarnings.length > 0 || fitWarnings.length > 0
      ? { simWarnings: warnings }
      : {}),
    ...(pluggedCharge?.consequences.length ? { pluggedChargeConsequences: pluggedCharge.consequences.map(note => note.text) } : {}),
    landingDistanceM: drift.distanceM,
    landingBearingDeg: drift.bearingDeg,
    maxRollRateRadS,
    ...(input.advisoryTree ? { cantedFins: hasRollForcing(input.advisoryTree) } : {}),
    loads: flightLoads(result),
    mainFlightEvents: { apogee: eventTime(result, 'APOGEE') !== null && !recordedPeak(result).stillClimbing, landing: tGround !== null },
    windAvg: launch.windAverage,
    windSigma: launch.windLevels?.length ? profileSurface(launch.windLevels).windStdDev : launch.windStdDev,
    ...(launch.windLevels?.length ? { windLevels: launch.windLevels.map((l) => ({ ...l })),
      windProfileSource: launch.windProfileSource } : {}),
    ...(launch.timeStepS != null ? { timeStepS: launch.timeStepS } : {}),
    execMs,
    aeroModel,
    ...(aeroModel === 'hybrid' ? { hybridBand: APP_HYBRID_BAND } : {}),
    ...(rogersKbf !== undefined ? { rogersKbf } : {}),
    ...(motorConfig !== undefined ? { motorConfig } : {}),
    ...(flightConfig !== undefined ? { flightConfig } : {}),
    ...(input.inactiveStagesFlown?.length ? { inactiveStagesFlown: [...input.inactiveStagesFlown] } : {}),
    ...(input.launchAllUnlit ? { launchAllUnlit: true } : {}),
    ...(input.flightOverrides !== undefined ? { flightOverrides: structuredClone(input.flightOverrides) } : {}),
    ...(input.batch ? { batch: true } : {}),
    ...(validBatchMounts(input.batchMounts) ? { batchMounts: input.batchMounts.map(m => ({ ...m, ...input.mountPaths?.get(m.mountId) })) } : {}),
    ...(input.batchLoadoutUnavailable ? { batchLoadoutUnavailable: true } : {}),
    ...(input.primaryMountId ? { delayMountId: input.primaryMountId } : {}),
    // Provenance for the .ork <flightdata> guard. Absent inputs stay absent
    // rather than storing empty strings — "unknown" and "known to be empty"
    // must not read the same on the way back out.
    ...(flightConfigId !== undefined ? { flightConfigId } : {}),
    ...(designKey !== undefined ? { designKey } : {}),
    ...(motorSetKey !== undefined ? { motorSetKey } : {}),
    ...(input.motorDataKey !== undefined ? { motorDataKey: input.motorDataKey } : {}),
    ...(input.motorDataKeys !== undefined ? { motorDataKeys: input.motorDataKeys } : {}),
    ...(input.positionKeys !== undefined ? { positionKeys: input.positionKeys } : {}),
    // The pressure-thrust stamp — see SimRun.nozzleStages. Written only when
    // there is one, because ABSENT has to keep meaning "flown before v0.119",
    // and a design carrying a nozzle has a different `designKey` from one that
    // does not, so a matching run of a nozzle design always carries it.
    ...(nozzleStages && nozzleStages.length > 0 ? { nozzleStages } : {}),
    ...(nozzleImpulses ? { nozzleImpulses } : {}),
    conditionsKey: conditionsKeyOf(launch),
    exportContext,
    appVersion: exportContext.appVersion,
    ...(groupDelays.length >= 2 && groupDelays.length === input.batchGroups?.length ? { groupDelays } : {}),
    physicsRevision: PHYSICS_REVISION,
    // Only when finite — a NaN would reach localStorage as null and read back
    // as "no figure" anyway; absent says that honestly from the start.
    ...(Number.isFinite(da) ? { densityAltitudeM: da } : {}),
    comments: comments.join(COMMENT_SEP),
    commentLevels: levels,
    commentTypes: types,
    ...(checks.some(Boolean) ? { commentChecks: checks } : {}),
    ...(acks.some(Boolean) ? { commentAcks: acks } : {}),
    ...(warningAcks?.some(Boolean) ? { simWarningAcks: warningAcks } : {}),
  };
}

/**
 * The invariant that makes `commentLevels` safe: the renderer recovers the
 * individual comments by splitting on COMMENT_SEP, so a comment CONTAINING
 * that separator would desync every level after it. `buildSimRun`'s `say()`
 * scrubs it from everything it says, so a run this build makes always aligns;
 * a run saved before the 2026-09-22 audit, whose device or booster name
 * carried " | ", may not. Exported so the test can assert it over real reports
 * rather than over a hand-written list.
 */
export function commentLevelsAlign(r: Pick<SimRun, 'comments' | 'commentLevels'>): boolean {
  if (!r.commentLevels) return true;
  const n = r.comments === '' ? 0 : r.comments.split(COMMENT_SEP).length;
  return n === r.commentLevels.length;
}

/**
 * A run's comments, one per line, each with its level — the ONE place the
 * joined string is split back apart, beside the one place it is joined.
 *
 * Levels are applied only when they align (commentLevelsAlign). A run saved
 * before the 2026-09-22 audit with the separator inside a name splits into
 * more pieces than it has levels, and indexing them anyway shifted every later
 * level — an under-stable warning rendered plain while an innocuous line took
 * its red. Such a run renders every line plain, the way a run with no levels
 * at all always has; re-flying it restores the colours.
 */
export function commentsOf(
  r: Pick<SimRun, 'comments' | 'commentLevels'>,
): { text: string; level: CommentLevel }[] {
  if (!r.comments) return [];
  const levels = commentLevelsAlign(r) ? r.commentLevels : undefined;
  return r.comments.split(COMMENT_SEP).map((text, i) => ({
    text: text.startsWith(PRESSURE_THRUST_COMMENT_PREFIX)
      ? text.replace(LEGACY_PRESSURE_THRUST_EXPLANATION, PRESSURE_THRUST_EXPLANATION) : text,
    level: levels?.[i] ?? 'info',
  }));
}

/** Keep eligibility alongside the comment indices, without changing commentsOf's API shape. */
export function commentTypesOf(run: Pick<SimRun, 'comments' | 'commentLevels' | 'commentTypes'>): (NoteType | null)[] | undefined {
  const types = run.commentTypes;
  if (typeof run.comments !== 'string' || !Array.isArray(types) || !Array.isArray(run.commentLevels)
    || !commentLevelsAlign(run) || types.length !== run.commentLevels.length) return undefined;
  return Array.from(types, type => knownNoteType(type) ?? null);
}

export function normalizeRunCommentTypes(run: Pick<SimRun, 'comments' | 'commentLevels' | 'commentTypes'>): void {
  if (run.commentTypes === undefined) return;
  const types = commentTypesOf(run);
  if (!types) delete run.commentTypes;
  else run.commentTypes = types;
}

export function commentAcksAlign(run: Pick<SimRun, 'comments' | 'commentLevels' | 'commentAcks'>): boolean {
  if (run.commentAcks === undefined) return true;
  return Array.isArray(run.commentAcks) && Array.isArray(run.commentLevels) && commentLevelsAlign(run)
    && run.commentAcks.length === run.commentLevels.length
    && run.commentAcks.every(key => key === null || validAckKey(key));
}

function recoveryCommentCheck(type?: string): SafetyLimitKey | null {
  switch (type) {
    case 'opening-speed': return 'maxDeploymentVelocity';
    case 'drogue-descent': return 'maxDrogueDescentRate';
    case 'landing-rate': return 'maxLandingRate';
    default: return null;
  }
}

export function commentChecksOf(run: SimRun): (SafetyLimitKey | null)[] | undefined {
  const checks = run.commentChecks;
  if (Array.isArray(checks) && Array.isArray(run.commentLevels) && commentLevelsAlign(run)
    && checks.length === run.commentLevels.length && checks.every(key => key === null || SAFETY_LIMIT_KEYS.includes(key))) return checks;
  return commentAcksAlign(run) ? run.commentAcks?.map(ack => recoveryCommentCheck(ack?.type)) : undefined;
}

export function withoutUnavailableSafetyComments(run: SimRun): SimRun {
  const types = commentTypesOf(run);
  const invalid = invalidRecordedSafetyLimits(run.safetyLimits);
  const checks = invalid.size ? commentChecksOf(run) : undefined;
  if (!checks?.some(key => key !== null && invalid.has(key))) {
    if (run.commentTypes === undefined || types?.every((type, index) => type === run.commentTypes?.[index])) return run;
    const normalized = { ...run };
    if (types) normalized.commentTypes = types;
    else delete normalized.commentTypes;
    return normalized;
  }
  const keep = (_value: unknown, i: number) => {
    const key = checks[i];
    return key == null || !invalid.has(key);
  };
  return { ...run, comments: run.comments.split(COMMENT_SEP).filter(keep).join(COMMENT_SEP),
    commentLevels: run.commentLevels?.filter(keep), commentChecks: checks.filter(keep),
    commentAcks: commentAcksAlign(run) ? run.commentAcks?.filter(keep) : undefined,
    commentTypes: types?.filter(keep) };
}

export function appendRunComment(type: NoteType, run: SimRun, text: string, level: CommentLevel): void {
  const types = commentTypesOf(run);
  const checks = commentChecksOf(run);
  if (!commentAcksAlign(run)) delete run.commentAcks;
  const comment = text.replace(/\|/g, '/');
  run.comments = run.comments ? `${run.comments}${COMMENT_SEP}${comment}` : comment;
  if (run.commentLevels) run.commentLevels = [...run.commentLevels, level];
  if (types && commentLevelsAlign(run)) run.commentTypes = [...types, type];
  else delete run.commentTypes;
  if (run.commentAcks) run.commentAcks = [...run.commentAcks, null];
  if (checks) run.commentChecks = [...checks, null];
  else delete run.commentChecks;
}

/** Explanation is keyed to the kernel's flown decision, never re-derived from the edited tree. */
export function launchGuideExplanation(reason: FlightResult['launchGuideReason'], ignoredButtons = false): string {
  switch (reason) {
    case 'none': return 'No launch lug or rail button: the whole length guides it, as for a tower.';
    case 'lug': return 'Guidance ends when the last launch lug clears the top.'
      + (ignoredButtons === true ? ' Rail buttons without two stations on one line were not counted.' : '');
    case 'buttons': return 'Guidance ends when the second-to-last rail-button station on the best line clears the top; one station alone cannot hold the angle.';
    case 'mixed-lug': return 'This design has both lugs and a usable rail-button line. The app used the shorter guidance: the last lug clearing the top.';
    case 'mixed-buttons': return 'This design has both lugs and a usable rail-button line. The app used the shorter guidance: the second-to-last rail-button station clearing the top.';
    case 'single-button': return "One rail button, or buttons side by side at one position, cannot hold the angle. There are no two stations on one rail line, so the rail gives it no guided distance: it leaves the rail as it lifts off. Set the rail button's Number of rail buttons to 2, or press 📍 Auto-place rail buttons. Model a rail guide or slide as a launch lug.";
    case 'off': return 'The full length is flown as entered: the allowance for lugs and buttons is switched off.';
    default: return '';
  }
}
