import { DEFAULT_SAFETY_LIMITS, invalidRecordedSafetyLimits, normalizeSafetyLimits, recordedSafetyLimits, type SafetyLimitKey } from './safetyLimits.js';
import { recordedConfiguration, runConfigurationLabel, runOverrideText, runStatus, runStatusFromChanges } from './runConfiguration.js';
import { validDelayResolution } from './autoDelaySolver.js';
import { validRunExportContext } from './runExportContext.js';
import type { DesignMatchKey, RunGroupDelay } from './simReport.js';
import { restoredWarnings, storedWarnings } from './storedWarnings.js';
import { csvCell } from './csvUtil.js';
import { BAROMETRIC_ALTITUDE_LABEL } from './barometricAltitude.js';
import { validFlownCurveReport } from './flownCurves.js';
import { commentAcksAlign, deploymentSpeedBasisLabel, deploymentVerdict, openingVerdict, descentVerdict, formatRunStability, hasPositionKeys, incompleteFlightWarning, missedDeploymentWithUnavailableSpeed, normalizeRunCommentTypes, reachedApogeeAt, reconcileRunStability, runSafetyLimitsText, runStabilityState, runStoppedEarly, withoutUnavailableSafetyComments, type SimRun } from './simReport.js';
import { flownMaxFlightTimeS, MAX_FLIGHT_TIME_S_RANGE } from './launchConditions.js';
import { isAeroModel, validHybridBand } from './aeroProvenance.js';
import { batchRodExitSpeedLabel, railNeeded, railNeededResultCell, railNeededHeader } from './railNeeded.js';
import { createWarningMergeBudget, mergeImportedWarnings, mergeStoredWarnings, sameStoredFlight, summaryFingerprint, summaryOf, upgradedLastBurnoutDelay, upgradedOpeningSpeed, verifiesStoredRow, type WarningMergeBudget } from './storedRunIdentity.js';
import { warningKeysCell } from './simWarnings.js';
import { INITIAL_UNITS, noticeQuantity, siToUi, type Quantity, type UnitSelection } from '../prefs/units.js';
import { normalizeFlightAdvisories } from '../prefs/flightAdvisories.js';
import { DISPLAY_NAME } from '../tree/schema.js';
import { PAD_GUST_SETTING_LABEL, relativeWindDirection, validWindLevels, validWindProfileSource } from './windProfile.js';
import { batchLoadoutText, batchOtherMountsText, candidateDelayText, completeFlightMotorCount, flownLoadoutText, keptBatchMotorLabels,
  launchMountCountsMatch, motorCountScope, motorIdScope, mountLoadoutText, namedBatchMounts, oversizedBatchMounts, reportedLaunchMotor,
  runMotorName, batchMotorConfigLabel, recordedExManufacturer, validBatchMounts, validBatchTargetMountIds } from './batchLoadout.js';
import { noteField, noteText } from './noteField.js';
import { guideExitValueSources } from './guideExitValues.js';
import { validWindAngleReserve } from './windAngleReserve.js';
import { boundedOrkRunId } from './orkSummaryRunId.js';
import { validConfigId } from './configSnapshot.js';
import { unreadableStoreBackupResult, hasUnreadableBackup, unreadableBackupCount, unreadableBackupKey } from './storeBackup.js';

/**
 * Persisted simulation-run history (localStorage). the owner's flight-day flow:
 * simulate many motors, compare, download the table as CSV. Runs survive
 * reloads; capped to MAX_RUNS. Fresh flights prepend; imports fill free slots.
 */

const KEY = 'online-openrocket.sim-runs.v1';
const BACKUP_ACK_KEY = `${unreadableBackupKey(KEY)}.acknowledged`;
const RECOVERY_STEP_S = 0.5; // AbstractEulerStepper.RECOVERY_TIME_STEP

function parseRunArray(raw: string | null): unknown[] | null {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
}

let historyRecovery: 'unreadable' | { copies: number; originalUnreadable: boolean } | undefined;
let sessionBackupAcknowledgement: number | undefined;
export function runHistoryRecovery() {
  if (!historyRecovery || historyRecovery === 'unreadable') return historyRecovery;
  return historyRecovery.originalUnreadable ? 'unreadable-backed-up' : 'backed-up';
}

export function dismissRunHistoryRecovery(): void {
  if (historyRecovery && historyRecovery !== 'unreadable') {
    try { localStorage.setItem(BACKUP_ACK_KEY, String(historyRecovery.copies)); }
    catch { sessionBackupAcknowledgement = historyRecovery.copies; }
  }
  historyRecovery = undefined;
}

function checkHistoryBackup(unreadableRaw?: string): void {
  const copies = unreadableBackupCount(KEY);
  if (sessionBackupAcknowledgement !== copies) sessionBackupAcknowledgement = undefined;
  if (unreadableRaw !== undefined && !hasUnreadableBackup(KEY, unreadableRaw)) {
    historyRecovery = 'unreadable';
    return;
  }
  historyRecovery = copies > 0 && sessionBackupAcknowledgement !== copies && localStorage.getItem(BACKUP_ACK_KEY) !== String(copies)
    ? { copies, originalUnreadable: unreadableRaw !== undefined } : undefined;
}

/** Retain the original bytes before changing the live key. Keep any earlier backup. */
function backUpUnreadableHistory(): PersistFailure {
  const raw = localStorage.getItem(KEY);
  if (raw !== null && parseRunArray(raw) === null) {
    const backup = unreadableStoreBackupResult(KEY, raw);
    if (backup !== 'backed-up') return backup;
  }
  checkHistoryBackup();
  return null;
}
export const MAX_RUNS = 500;

/**
 * SimRun fields that are arrays, and that every reader in the app takes
 * through `?? []` and then `.map` / `.find` / `.join`. `??` does not catch a
 * value of the wrong SHAPE, so a non-array here throws on the method instead
 * — inside a click handler, which is how a corrupt store turns an export
 * button into a silent no-op. Normalised to absent on load: absent is a state
 * every one of those readers already handles.
 */
const ARRAY_FIELDS = ['deployments', 'branches', 'boosterMotors', 'simWarnings'] as const;

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

export function validRunAppVersion(value: unknown): value is string {
  return typeof value === 'string' && /^\d+\.\d+(?:\.\d+)?$/.test(value);
}

function recordsIncompleteFlight(version: string | undefined): boolean {
  if (!validRunAppVersion(version)) return false;
  const [major, release] = version.split('.').map(Number);
  return major! > 0 || release! >= 193;
}

const MOUNT_PATH = /^mp1:stage\[(?:0|[1-9]\d*)\](?:\/[a-z]+\[(?:0|[1-9]\d*)\])*\/(?:bodytube|innertube)\[(?:0|[1-9]\d*)\]$/;

function validMotorMountPath(path: unknown): path is string {
  return typeof path === 'string' && MOUNT_PATH.test(path) && path.slice('mp1:'.length).split('/').every(segment =>
    Object.hasOwn(DISPLAY_NAME, segment.slice(0, segment.indexOf('['))));
}

function validRunDesignFingerprint(value: unknown): value is string {
  return typeof value === 'string' && /^fp1:[0-9a-fA-F]{64}$/.test(value);
}

export function recordedGroupDelays(run: SimRun): RunGroupDelay[] | undefined {
  if (run.batch !== true || typeof run.motorConfig !== 'string' || !/^mixed \d+\+\d+(?:\+\d+)?$/.test(run.motorConfig)) return;
  const value: unknown = run.groupDelays;
  // The supported Batch splits have two or three groups.
  if (!Array.isArray(value) || value.length < 2 || value.length > 3) return;
  const result: RunGroupDelay[] = [];
  for (const [index, entry] of value.entries()) {
    if (!entry || typeof entry !== 'object') return;
    const { group, mounts } = entry as RunGroupDelay;
    if (group !== index + 1 || !Array.isArray(mounts) || !mounts.length || oversizedBatchMounts(mounts)) return;
    const paths = new Set<string>();
    const projected: RunGroupDelay['mounts'] = [];
    for (const mount of mounts) {
      if (!mount || typeof mount !== 'object') return;
      const { mountPath, delayS, ignited } = mount;
      if (!validMotorMountPath(mountPath) || paths.has(mountPath)) return;
      if (ignited !== undefined && typeof ignited !== 'boolean') return;
      if (ignited === false ? delayS !== null : delayS !== 'plugged' && !(typeof delayS === 'number' && Number.isFinite(delayS) && delayS >= 0)) return;
      paths.add(mountPath);
      projected.push({ mountPath, delayS, ...(ignited === undefined ? {} : { ignited }) });
    }
    result.push({ group, mounts: projected });
  }
  return result;
}

export function loadRuns(): SimRun[] {
  historyRecovery = undefined;
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = parseRunArray(raw);
    if (!parsed) {
      historyRecovery = 'unreadable';
      checkHistoryBackup(raw!);
      return [];
    }
    checkHistoryBackup();
    /*
     * ONE BAD ELEMENT COSTS ONE ROW, NOT THE STORE.
     *
     * The revive loop below used to dereference every element unguarded, so a
     * single `null` in the array threw a TypeError, the catch returned [], and
     * `addRun`'s `[run, ...loadRuns()]` then wrote that one run over the whole
     * history — up to MAX_RUNS = 500 saved flights, the flight-day comparison
     * table this feature exists for — silently, with `persistFailed()` still
     * false and nothing anywhere reporting it. `loadSession` clears a corrupt
     * payload rather than amplifying it; this is the same rule at row
     * granularity.
     *
     * The bar is IDENTITY, not completeness: a row with no string `id` cannot
     * be shown, selected, deleted or exported, so it is not a row. Bad VALUES
     * inside an otherwise real row are left to the readers, which degrade on
     * their own (finite checks before scaling, `round`, `cv`, `flag`, and simReport's
     * `formatRunWhen`) — dropping a whole saved flight over one unusable field
     * would be the same over-reaction this guard replaces, one level down.
     */
    const list = parsed.filter((r): r is SimRun =>
      typeof r === 'object' && r !== null && !Array.isArray(r)
      && typeof (r as { id?: unknown }).id === 'string');
    const runIds = new Set(list.map(r => r.id));
    for (const r of list) {
      if (!invalidRecordedSafetyLimits(r.safetyLimits).size) {
        const safetyLimits = normalizeSafetyLimits(r.safetyLimits);
        if (safetyLimits) r.safetyLimits = safetyLimits;
        else delete r.safetyLimits;
      }
      reconcileRunStability(r);
      if (!Number.isFinite(r.barometricApogeeM)) delete r.barometricApogeeM;
      if (!Array.isArray(r.pluggedChargeConsequences) || !r.pluggedChargeConsequences.every(value => typeof value === 'string')) {
        delete r.pluggedChargeConsequences;
      }
      const impulses = r.nozzleImpulses;
      if (!impulses || typeof impulses !== 'object' || Array.isArray(impulses)
        || !(['pressureThrustNs', 'baseReliefNs', 'curveImpulseNs', 'pressureThrustPercent'] as const).every(key => Object.hasOwn(impulses, key))
        || !Object.values(impulses).every(Number.isFinite)) {
        delete r.nozzleImpulses;
      }
      if (r.importedSummary || !validWindAngleReserve(r.windAngleReserve)) delete r.windAngleReserve;
      if (typeof r.mainFlightEvents?.apogee !== 'boolean' || typeof r.mainFlightEvents.landing !== 'boolean') delete r.mainFlightEvents;
      if (Array.isArray(r.flownCurves)) r.flownCurves = r.flownCurves.filter(validFlownCurveReport);
      else delete r.flownCurves;
      if (r.unweighed !== 'airframe' && r.unweighed !== 'pad') delete r.unweighed;
      if (!Array.isArray(r.launchGuideDesignValues)
        || !r.launchGuideDesignValues.every(key => key === 'cg' || key === 'cp' || key === 'stability')) {
        delete r.launchGuideDesignValues;
      }
      if (r.guideExitSampleAfterSeparation !== true) delete r.guideExitSampleAfterSeparation;
      for (const key of ['motorSetKey', 'designKey', 'conditionsKey', 'motorConfig', 'flightConfig', 'flightConfigId', 'motorType', 'propellant', 'motorCase', 'motorDesignation', 'motorDisplayName', 'importedRunId', 'delayMountId', 'motorId'] as const) {
        if (typeof r[key] !== 'string') delete r[key];
      }
      if (!validConfigId(r.flightConfigId)) delete r.flightConfigId;
      if (!validMotorMountPath(r.mountPath)) delete r.mountPath;
      if (!validRunDesignFingerprint(r.designFingerprint)) delete r.designFingerprint;
      if (r.motorDisplayName !== undefined && !r.motorDisplayName.trim()) delete r.motorDisplayName;
      const maker = recordedExManufacturer(r.manufacturer, r.motorDisplayManufacturer);
      if (maker === undefined) delete r.motorDisplayManufacturer;
      else r.motorDisplayManufacturer = maker;
      if (r.importedSummary === true) {
        if (r.importedRunId) r.importedRunId = boundedOrkRunId(r.importedRunId);
        const base = boundedOrkRunId(r.id);
        if (base !== r.id) {
          let id = base;
          for (let suffix = 1; runIds.has(id); suffix++) id = `${base}:${suffix}`;
          r.id = id;
          runIds.add(id);
        }
      }
      for (const key of ['rocket', 'motor', 'manufacturer'] as const) {
        if (r[key] !== undefined && typeof r[key] !== 'string') r[key] = '';
      }
      for (const key of ['maxMach', 'maxRollRateRadS', 'rodExitAoa', 'windAvg', 'motorCount'] as const) {
        if (r[key] != null && !Number.isFinite(r[key])) Object.assign(r, { [key]: null });
      }
      if (typeof r.cantedFins !== 'boolean') delete r.cantedFins;
      if (typeof r.launchGuideIgnoredButtons !== 'boolean') delete r.launchGuideIgnoredButtons;
      // Absent is "model not recorded", as on a run stored before v0.025. A
      // value that is not a model printed "[object Object]" in the export, and
      // a non-boolean Kbf printed "+kbf" beside a model it never flew.
      if (r.aeroModel !== undefined && !isAeroModel(r.aeroModel)) delete r.aeroModel;
      if (r.rogersKbf !== undefined && typeof r.rogersKbf !== 'boolean') delete r.rogersKbf;
      if (r.recommendedDelayS != null && !Number.isFinite(r.recommendedDelayS)) r.recommendedDelayS = null;
      if (r.weathercockRisk != null && !['low', 'moderate', 'high'].includes(r.weathercockRisk)) r.weathercockRisk = null;
      if (!validHybridBand(r.hybridBand)) delete r.hybridBand;
      if (typeof r.comments !== 'string') {
        r.comments = '';
        delete r.commentLevels;
        delete r.commentChecks;
      }
      normalizeRunCommentTypes(r);
      if (!commentAcksAlign(r)) delete r.commentAcks;
      if (r.timeStepS !== undefined && (!Number.isFinite(r.timeStepS) || !(r.timeStepS > 0))) delete r.timeStepS;
      if (r.maxFlightTimeS !== undefined && (!Number.isFinite(r.maxFlightTimeS)
        || r.maxFlightTimeS < MAX_FLIGHT_TIME_S_RANGE[0] || r.maxFlightTimeS > MAX_FLIGHT_TIME_S_RANGE[1])) delete r.maxFlightTimeS;
      if (r.exportContext !== undefined && !validRunExportContext(r.exportContext)) delete r.exportContext;
      if (!validRunAppVersion(r.appVersion)) delete r.appVersion;
      const groupDelays = recordedGroupDelays(r);
      if (groupDelays) r.groupDelays = groupDelays;
      else delete r.groupDelays;
      if (r.completeMotorCount !== true) delete r.completeMotorCount;
      if (r.batchLoadoutUnavailable !== true) delete r.batchLoadoutUnavailable;
      if (r.batch === true && oversizedBatchMounts(r.batchMounts)) r.batchLoadoutUnavailable = true;
      const delayMounts: unknown = r.delayResolution?.mounts;
      if (Array.isArray(delayMounts)) {
        for (const item of delayMounts as unknown[]) {
          if (item === null || typeof item !== 'object') continue;
          const mount = item as { mountPath?: unknown; motorId?: unknown; group?: unknown; count?: unknown };
          if (!validMotorMountPath(mount.mountPath)) delete mount.mountPath;
          if (typeof mount.motorId !== 'string') delete mount.motorId;
          if (!positiveInteger(mount.group)) delete mount.group;
          if (!positiveInteger(mount.count)) delete mount.count;
        }
      }
      if (validBatchMounts(r.batchMounts)) {
        const importedMounts = r.batchMounts.some(mount => mount.motorDisplayManufacturer !== undefined)
          && validDelayResolution(r.delayResolution)
          ? new Set(r.delayResolution.mounts.filter(mount => /^(ex:|EX\/)/.test(mount.motorIdentity)).map(mount => mount.mountId))
          : undefined;
        for (const mount of r.batchMounts) {
          if (!validMotorMountPath(mount.mountPath)) delete mount.mountPath;
          if (!positiveInteger(mount.group)) delete mount.group;
          if (mount.motorDisplayManufacturer !== undefined) {
            const maker = recordedExManufacturer(mount.motor !== null && importedMounts?.has(mount.mountId) ? 'EX' : undefined,
              mount.motorDisplayManufacturer);
            if (maker === undefined) delete mount.motorDisplayManufacturer;
            else mount.motorDisplayManufacturer = maker;
          }
        }
      } else if (r.batchMounts !== undefined) {
        if (completeFlightMotorCount(r) || launchMountCountsMatch(r)) r.completeMotorCount = true;
        delete r.batchMounts;
      }
      if (r.launchAllUnlit !== true || !completeFlightMotorCount(r)) delete r.launchAllUnlit;
      if (r.inactiveStagesFlown !== undefined && (!Array.isArray(r.inactiveStagesFlown)
        || !r.inactiveStagesFlown.every(name => typeof name === 'string' && name.trim()))) delete r.inactiveStagesFlown;
      if (r.batchTargetMountIds !== undefined && !validBatchTargetMountIds(r.batchTargetMountIds)) delete r.batchTargetMountIds;
      if (r.missedRecoveryDeployment !== true) delete r.missedRecoveryDeployment;
      if (r.windSigma !== undefined && (!Number.isFinite(r.windSigma) || r.windSigma < 0)) delete r.windSigma;
      if (r.lastBurnoutOptimalDelayS !== undefined && r.lastBurnoutOptimalDelayS !== null
        && !Number.isFinite(r.lastBurnoutOptimalDelayS)) delete r.lastBurnoutOptimalDelayS;
      if (r.lastDeploymentGroundSpeed !== undefined && r.lastDeploymentGroundSpeed !== null
        && (!Number.isFinite(r.lastDeploymentGroundSpeed) || r.lastDeploymentGroundSpeed < 0)) delete r.lastDeploymentGroundSpeed;
      if (r.storedDeploymentBasis !== undefined && r.storedDeploymentBasis !== 'last-ground-speed'
        && r.storedDeploymentBasis !== 'unknown') r.storedDeploymentBasis = 'unknown';
      // A stored run keeps the limits it was judged against, even above today's editing caps (v0.229 notes claim check).
      const advice = normalizeFlightAdvisories(r.advisoryLimits, { recorded: true });
      if (advice) r.advisoryLimits = advice;
      else delete r.advisoryLimits;
      if (r.maxAirspeedMs !== undefined && r.maxAirspeedMs !== null
        && (!Number.isFinite(r.maxAirspeedMs) || r.maxAirspeedMs < 0)) delete r.maxAirspeedMs;
      // A malformed historical record means unknown, never "no overrides".
      if (r.flightOverrides !== undefined && (!Array.isArray(r.flightOverrides) || !r.flightOverrides.every(record => {
        if (!record || typeof record !== 'object' || typeof record.partName !== 'string') return false;
        const fields = record.family === 'recovery' && ['parachute', 'streamer'].includes(record.kind)
          ? ['deployEvent', 'deployAltitude', 'deployDelay']
          : record.family === 'separation' && record.kind === 'stage' ? ['separationEvent', 'separationAltitude', 'separationDelay']
          : record.family === 'ignition' && record.kind === 'motor mount' ? ['event', 'delay'] : null;
        return fields !== null && [record.flies, record.own].every(tuple => {
          if (!tuple || typeof tuple !== 'object' || Array.isArray(tuple)) return false;
          const values = tuple as unknown as Record<string, unknown>;
          return typeof values[fields[0]!] === 'string' && fields.slice(1).every(field => Number.isFinite(values[field]));
        });
      }))) delete r.flightOverrides;
      // Invalid per-mount fingerprints fall back to the whole-set fingerprint.
      if (r.motorDataKeys !== undefined && (typeof r.motorDataKeys !== 'object'
        || r.motorDataKeys === null || Array.isArray(r.motorDataKeys)
        || !Object.values(r.motorDataKeys).every((v) => typeof v === 'string'))) delete r.motorDataKeys;
      if (!hasPositionKeys(r)) delete r.positionKeys;
      // A refusal list that is not one is no list: the run then reads as it
      // did before the field, its configuration's refusals unknown.
      if (r.refusedMountIds !== undefined && (!Array.isArray(r.refusedMountIds)
        || !r.refusedMountIds.every((v) => typeof v === 'string'))) delete r.refusedMountIds;
      if (r.refusedMountPaths !== undefined && (!Array.isArray(r.refusedMountPaths) || r.refusedMountPaths.length !== r.refusedMountIds?.length
        || !r.refusedMountPaths.every((v) => typeof v === 'string' && validMotorMountPath(v)))) delete r.refusedMountPaths;
      // Keep only complete recovery evidence, using matchingRecoveryEvents' rules.
      const events = r.recoveryEvents;
      if (events !== undefined && (!Array.isArray(events) || !events.every((e) =>
        e !== null && typeof e === 'object' && !Array.isArray(e) && Number.isFinite(e.time)
        && (e.type === 'STAGE_SEPARATION' ? typeof e.sourceId === 'string'
          : e.type === 'BURNOUT' && typeof (e.motorMountId ?? e.sourceId) === 'string')))) delete r.recoveryEvents;
      for (const k of ARRAY_FIELDS) {
        if (!(k in r)) continue;
        if (k === 'simWarnings') {
          const warnings = restoredWarnings(r.simWarnings);
          if (warnings !== r.simWarnings) delete r.simWarningAcks;
          r.simWarnings = warnings;
          continue;
        }
        const entries = r[k];
        if (!Array.isArray(entries)) delete r[k];
        // An unreadable deployment device or branch name is blanked below, not
        // dropped here: the entry carries the opening speed, and dropping it
        // could turn the history's Safe deployment verdict to ✓ for a flight
        // whose only flagged opening was the entry removed.
        else Object.assign(r, { [k]: entries.filter((v) => k === 'boosterMotors'
          ? typeof v === 'string' : v !== null && typeof v === 'object' && !Array.isArray(v)) });
      }
      if (r.windLevels !== undefined && !validWindLevels(r.windLevels)) delete r.windLevels;
      if (r.windProfileSource !== undefined
        && (!r.windLevels?.length || !validWindProfileSource(r.windProfileSource))) delete r.windProfileSource;
      for (const b of r.branches ?? []) {
        if (typeof b.name !== 'string') b.name = '';
        if (typeof b.stageId !== 'string') delete b.stageId;
        if (typeof b.motorLabel !== 'string') delete b.motorLabel;
        if (b.flightEnd !== 'airborne' && b.flightEnd !== 'ground-separation') delete b.flightEnd;
        if (b.highestAltitude !== undefined && !Number.isFinite(b.highestAltitude)) delete b.highestAltitude;
        if (b.openedBeforeSeparation !== true) delete b.openedBeforeSeparation;
        if (!Array.isArray(b.deployments)) b.deployments = [];
        else b.deployments = b.deployments.filter((d) => d !== null && typeof d === 'object' && !Array.isArray(d));
      }
      for (const d of [...(r.deployments ?? []), ...(r.branches ?? []).flatMap(b => b.deployments)]) {
        if (typeof d.device !== 'string') d.device = '';
        if (d.role !== undefined && !['main', 'drogue', 'unknown'].includes(d.role)) d.role = 'unknown';
      }
      // Audit S6-1: a flight whose time reached the limit, with no landing recorded, was cut off.
      // Dec21:A1028:13. Pre-v0.193 runs can report the last airborne sample,
      // up to one recovery step before the flight limit; later runs carry the warning,
      // and a recorded landing event speaks against it there.
      // Stored booster branches have no end time for this inference.
      const flightLimit = flownMaxFlightTimeS(r);
      const lastSampleGapS = r.mainFlightEvents?.landing || recordsIncompleteFlight(r.appVersion)
        || recordsIncompleteFlight(r.exportContext?.appVersion) ? 1e-6 : RECOVERY_STEP_S;
      if (!r.importedSummary && !Number.isFinite(r.groundHitVelocity)
        && Number.isFinite(r.totalFlightTime) && r.totalFlightTime >= flightLimit - lastSampleGapS && !runStoppedEarly(r)) {
        r.simWarnings = restoredWarnings([incompleteFlightWarning(undefined, r.totalFlightTime, false, flightLimit), ...(r.simWarnings ?? [])]);
        delete r.simWarningAcks;
        Object.assign(r, { landingRate: null, safeLandingRate: null, landingDistanceM: null, landingBearingDeg: null });
        for (const d of r.deployments ?? []) {
          if (d.isLanding) Object.assign(d, { descentRate: null, groundSpeed: null });
        }
      }
      // Revive plugged delays (persisted as the string "Infinity" — see persist).
      // Runs saved before that fix came back as null; treat those as plugged too
      // when the label says so.
      const d = r.delayS as unknown;
      if (d === 'Infinity' || (d === null && /-P\b/.test(r.motor ?? ''))) r.delayS = Infinity;
      // A RECOVERY WEIGHT READ AT THE WRONG INSTANT IS NOT SHOWN (audit
      // 2026-09-22). A run saved before `burnoutMassSettled` holds the mass at
      // the FIRST burnout. With one motor mount that is what comes down, but
      // with more — a booster stage, an air-start, an outboard mount — it can
      // be the whole stack: measured, a two-stage C6/C6 stored 154.3 g for a
      // sustainer that lands at 81.3 g, shown under the Results tile, the
      // report row and the CSV's recovery-weight columns. The series it could
      // be re-read from is not stored, so the figure goes blank; the next
      // flight of that design fills it honestly.
      const stoppedEarly = runStoppedEarly(r);
      const mainAborted = r.simWarnings?.some(w => (w.key === 'SIM_ABORT' && w.message?.startsWith('The flight stopped '))
        || (w.key === 'INCOMPLETE_FLIGHT' && w.message?.startsWith('The flight ended ')));
      if (mainAborted || (stoppedEarly && !Number.isFinite(r.groundHitVelocity) && r.landingRate == null)) {
        r.burnoutMass = null;
        r.burnoutMassSettled = false;
      } else if (r.burnoutMassSettled !== true
        && ((r.boosterMotors?.length ?? 0) > 0 || (r.branches?.length ?? 0) > 0)) {
        r.burnoutMass = null;
      }
      if (stoppedEarly && r.branches?.length) {
        for (const branch of r.branches) {
          if (branch.landingRate == null && branch.recoveryMass != null) branch.recoveryMass = null;
        }
        // Older runs could derive a landing rate from the last airborne
        // sample. The branch-specific stop warning is the surviving evidence.
        for (const warning of r.simWarnings ?? []) {
          const stop = warning.key === 'SIM_ABORT' ? 'stopped' : warning.key === 'INCOMPLETE_FLIGHT' ? 'ended' : null;
          if (!stop) continue;
          const matches = r.branches.filter(({ name }) => name && [name, noteField(name)].some(label =>
            warning.message?.startsWith(`The ${label} stage's flight ${stop} `)));
          // A named stop may belong to any match when boosters share a name.
          for (const branch of matches) if (branch.recoveryMass != null) branch.recoveryMass = null;
        }
      }
    }
    return list;
  } catch {
    return [];
  }
}

// Set when a write is refused (quota), cleared by the next write that sticks.
// Every mutation goes through addRun/addRuns/appendImportedRuns/deleteRun/restoreRun/clearRuns
// synchronously, so a getter the caller checks after each mutation is enough —
// no subscription machinery in a plain module.
type PersistFailure = 'slots-full' | 'storage' | null;
let lastPersistFailure: PersistFailure = null;
// What the MAX_RUNS cap cut from the latest mutation — same getter pattern,
// same funnel. Separate ordinary oldest-row eviction, unsaved batch additions,
// and Undo's oldest-other-row eviction when protecting a conflicting pair.
let lastEvicted = 0;
let lastUnsaved = 0;
let lastUndoEvicted = 0;

/** Oldest other rows removed while Undo protected the restored run and any conflict. */
export function runsEvictedForUndoByLastWrite(): number {
  return lastUndoEvicted;
}

/**
 * True when the latest mutation could not be written: the returned table is
 * what localStorage still holds, not what the caller asked to save.
 */
export function persistFailed(): boolean {
  return lastPersistFailure !== null;
}

export function runHistoryWriteFailure(): PersistFailure {
  return lastPersistFailure;
}

/**
 * How many of the OLDEST already-saved runs the latest mutation removed to stay
 * within MAX_RUNS — 0 when it removed none, or when the write was refused
 * (nothing was removed then: the store still holds them). The cap evicted
 * silently (audit 2026-09-22): 300 hand-flown runs plus a 226-motor sweep left
 * 500 runs, only 274 of them hand-flown, and nothing said 26 were gone.
 */
export function runsEvictedByLastWrite(): number {
  return lastEvicted;
}

/**
 * How many of the runs the latest mutation was asked to ADD did not fit under
 * MAX_RUNS and were never saved — only a batch that accepts more than
 * MAX_RUNS at once can do this (a combination sweep flies up to ~1.9M
 * flights). Counted apart from `runsEvictedByLastWrite` because they are not
 * "the oldest" of anything: a 600-run batch over 100 saved runs keeps 500 of
 * its own, removes all 100 saved runs and leaves 100 of its own unsaved, and
 * one lumped count of 200 "oldest removed" misstated both (audit 2026-09-22,
 * from review).
 */
export function runsUnsavedByLastWrite(): number {
  return lastUnsaved;
}

/**
 * What the cap did on a write, in words — the batch's finished line and App's
 * notice both say it, so they say it the same way. '' when it did nothing.
 */
export function runCapNote(evicted: number, unsaved: number, undoEvicted = 0): string {
  const were = (n: number) => (n === 1 ? 'was' : 'were');
  const parts = [
    ...(evicted > 0 ? [`the oldest ${evicted} ${were(evicted)} removed to make room`] : []),
    ...(unsaved > 0
      ? [`${unsaved} new ${unsaved === 1 ? 'run' : 'runs'} did not fit and ${were(unsaved)} not saved`]
      : []),
    ...(undoEvicted > 0 ? [`Undo kept the restored run and any conflicting report and removed the oldest ${undoEvicted} other ${undoEvicted === 1 ? 'run' : 'runs'} in history`] : []),
  ];
  return parts.length === 0 ? '' : `Saved simulations keeps up to ${MAX_RUNS} runs, so ${parts.join(', and ')}.`;
}

/**
 * `fresh` = how many runs at the head of `runs` are the ones this mutation
 * adds (addRun/addRuns put them first) — so the cut at MAX_RUNS can say which
 * of what it removed had been saved and which never were.
 */
function persist(runs: SimRun[], fresh = 0, undoPair?: ReadonlySet<string>): SimRun[] {
  let slots = MAX_RUNS - (undoPair?.size ?? 0);
  const kept = (undoPair
    ? runs.filter((run) => undoPair.has(run.id) || slots-- > 0)
    : runs.slice(0, MAX_RUNS)).map(run => {
    const simWarnings = restoredWarnings(run.simWarnings);
    if (simWarnings === run.simWarnings && run.commentTypes === undefined) return run;
    const stored = simWarnings === run.simWarnings ? { ...run } : { ...run, simWarnings, simWarningAcks: undefined };
    normalizeRunCommentTypes(stored);
    return stored;
  });
  lastEvicted = 0;
  lastUnsaved = 0;
  lastUndoEvicted = 0;
  try {
    lastPersistFailure = backUpUnreadableHistory();
    if (lastPersistFailure) return loadRuns();
    // JSON has no Infinity — JSON.stringify(Infinity) is null, which silently
    // corrupted stored plugged runs. Round-trip it as a string instead.
    localStorage.setItem(KEY, JSON.stringify(kept, (_k, v) =>
      typeof v === 'number' && v === Infinity ? 'Infinity' : v));
  } catch {
    // Quota: setItem wrote NOTHING. Returning `kept` here showed runs in the
    // Saved-simulations table that vanished on reload — return the stored
    // truth instead, and flag it so the UI can say so.
    lastPersistFailure = 'storage';
    return loadRuns();
  }
  lastPersistFailure = null;
  lastUnsaved = Math.max(0, fresh - MAX_RUNS);
  lastEvicted = runs.length - kept.length - lastUnsaved;
  if (undoPair) {
    lastUndoEvicted = lastEvicted;
    lastEvicted = 0;
  }
  // Return what was stored, so the in-memory table matches the next reload.
  return kept;
}

/** Newest first. */
export function addRun(run: SimRun): SimRun[] {
  return persist([run, ...loadRuns()], 1);
}

export type RunReportPatch = Partial<Pick<SimRun, 'designFingerprint' | 'windAngleReserve'>>;
const unstoredFingerprints = new Map<string, string>();

/** The optional report data already shown in this session survives a failed write. */
export function withUnstoredFingerprint(run: SimRun): SimRun {
  const designFingerprint = unstoredFingerprints.get(run.id);
  return designFingerprint && !run.designFingerprint && !run.importedSummary ? { ...run, designFingerprint } : run;
}

/** Patch a late reserve in place. A missing row can be restored by Undo. */
export function patchStoredRunReport(id: string, patch: Pick<Required<SimRun>, 'windAngleReserve'>) {
  const outcome = writeStoredRunReport(id, patch);
  if (outcome === 'storage refused') lastPersistFailure = 'storage';
  return outcome;
}

function writeStoredRunReport(id: string, patch: RunReportPatch): 'written' | 'row absent' | 'storage refused' {
  try {
    const runs: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(runs)) return 'storage refused';
    const row = (runs as unknown[]).find((run): run is Record<string, unknown> =>
      typeof run === 'object' && run !== null && 'id' in run && run.id === id && !('importedSummary' in run && run.importedSummary));
    if (!row) return 'row absent';
    Object.assign(row, patch);
    localStorage.setItem(KEY, JSON.stringify(runs));
    return 'written';
  } catch {
    return 'storage refused';
  }
}

export function stampRunDesignFingerprint(id: string, designFingerprint: string): boolean {
  const written = writeStoredRunReport(id, { designFingerprint }) === 'written';
  if (written) unstoredFingerprints.delete(id);
  else unstoredFingerprints.set(id, designFingerprint);
  return written;
}

export function addRuns(newRuns: SimRun[]): SimRun[] {
  return persist([...newRuns, ...loadRuns()], newRuns.length);
}

/** Imported summaries fill free slots, in file order, after existing history. */
export function appendImportedRuns(newRuns: SimRun[], updatedRuns: SimRun[] = [],
warningMergeBudget: WarningMergeBudget = createWarningMergeBudget()): SimRun[] {
  const existing = loadRuns();
  let changed = false;
  const updates = new Map(updatedRuns.map((run) => [run.id, run]));
  const reconciled = existing.map((run) => {
    const update = updates.get(run.id);
    if (!update) return run;
    const next = summaryOf(update);
    const taggedSpeed = (run.importedRunId ?? run.id) === (update.importedRunId ?? update.id)
      && summaryFingerprint(run.flightConfigId, summaryOf(run), true) === summaryFingerprint(update.flightConfigId, next, true)
      ? upgradedOpeningSpeed(run, next) : undefined;
    if (!taggedSpeed && !sameStoredFlight(run, update)) return run;
    const taggedDelay = upgradedLastBurnoutDelay(run, next);
    const prepared = warningMergeBudget.preparedUpdates.get(run.id);
    warningMergeBudget.rowCounts.set(run.id, run.simWarnings?.length ?? 0);
    // Planning used this exact baseline. Reuse its prepaid result rather than
    // merging it again after the import has spent the remaining allowance.
    const simWarnings = prepared && prepared.after === update.simWarnings
      && JSON.stringify(storedWarnings(run.simWarnings)) === JSON.stringify(storedWarnings(prepared.before))
      ? update.simWarnings : mergeImportedWarnings(run.id, run.simWarnings, update.simWarnings, warningMergeBudget);
    warningMergeBudget.rowCounts.set(run.id, simWarnings?.length ?? 0);
    // A configuration identity this open verified (RES-1c), for the same id only.
    const verify = update.importedConfigVerified === true && update.flightConfigId === run.flightConfigId
      ? verifiesStoredRow(run, update.flightConfig) : null;
    if (simWarnings === run.simWarnings && !verify && !taggedSpeed && !taggedDelay) return run;
    changed = true;
    return { ...run, simWarnings, ...(simWarnings !== run.simWarnings ? { simWarningAcks: undefined } : {}), ...verify, ...taggedSpeed, ...taggedDelay };
  });
  const additions = newRuns.slice(0, Math.max(0, MAX_RUNS - existing.length));
  if (!additions.length && !changed) {
    lastPersistFailure = null;
    lastEvicted = 0;
    lastUnsaved = 0;
    lastUndoEvicted = 0;
    return existing;
  }
  return persist([...reconciled, ...additions]);
}

export function deleteRun(id: string): SimRun[] {
  return persist(loadRuns().filter((r) => r.id !== id));
}

/**
 * Put back a run the row's ✕ deleted — its Undo (audit 2026-09-22: one click
 * used to destroy a run with no way back). `beforeId` is the run that sat just
 * below it when it went, or null when it was the bottom row; flights added
 * since stay above it. With that neighbour gone too it goes back by its own
 * time, and a run already present is not doubled.
 */
export function restoreRun(run: SimRun, beforeId: string | null): SimRun[] {
  const list = loadRuns();
  const same = list.findIndex((r) => sameStoredFlight(r, run));
  if (same !== -1) {
    // Reopening a deleted flight restores only its summary. Undo upgrades that
    // row to the original report, keeping its local ID and every unrelated row.
    const existing = list[same]!;
    const simWarnings = mergeStoredWarnings(existing.simWarnings, run.simWarnings);
    if (existing.importedSummary && !run.importedSummary) {
      list[same] = { ...run, id: existing.id, simWarnings,
        ...(simWarnings !== run.simWarnings ? { simWarningAcks: undefined } : {}),
        ...(existing.id !== run.id ? { importedRunId: run.importedRunId ?? run.id } : {}) };
      return persist(list);
    }
    if (simWarnings !== existing.simWarnings) {
      list[same] = { ...existing, simWarnings, simWarningAcks: undefined };
      return persist(list);
    }
    lastPersistFailure = null;
    lastEvicted = 0;
    lastUnsaved = 0;
    lastUndoEvicted = 0;
    return list;
  }
  const undoPair = new Set([run.id]);
  const collision = list.findIndex((r) => r.id === run.id);
  if (collision !== -1) {
    // The identity check above ruled out the same flight. This reused local
    // ID belongs to a different report, which must retain its own row.
    const occupied = list[collision]!;
    const ids = new Set(list.map((r) => r.id));
    const base = `restored-conflict:${run.id}`;
    let id = base;
    for (let suffix = 1; ids.has(id); suffix++) id = `${base}:${suffix}`;
    list[collision] = { ...occupied, id, importedRunId: occupied.importedRunId ?? occupied.id };
    undoPair.add(id);
  }
  let at = beforeId === null ? list.length : list.findIndex((r) => r.id === beforeId);
  if (at === -1 && Number.isFinite(run.when)) {
    at = list.findIndex((r) => Number.isFinite(r.when) && r.when < run.when);
  }
  list.splice(at === -1 ? list.length : at, 0, run);
  return persist(list, 0, undoPair);
}

export function clearRuns(): SimRun[] {
  // removeItem frees space instead of needing it, so clearing works even at
  // quota, where persist([])'s setItem could in principle still be refused.
  // loadRuns() reads a missing key as [] — same result as storing "[]".
  lastEvicted = 0;
  lastUnsaved = 0;
  lastUndoEvicted = 0;
  try {
    lastPersistFailure = backUpUnreadableHistory();
    if (!lastPersistFailure) {
      localStorage.removeItem(KEY);
      unstoredFingerprints.clear();
    }
  } catch {
    // Storage inaccessible outright (blocked site data) — not a quota case;
    // whatever is stored is still there and will be back on reload.
    lastPersistFailure = 'storage';
  }
  return loadRuns();
}

// Flight-day unit conversions for the leading columns (the owner's spec: the
// numbers he compares at the field are ft / mph / Gs / grams).
const FT = 3.28084;
const MPH = 2.23694;
const G_MS2 = 9.80665;

/**
 * Run-table columns: label + SimRun formatter. The first 14 columns are
 * the owner's flight-day comparison set, in his order and units. N032 routes
 * its apogee through Altitude too; the other comparison units stay fixed.
 * The detail columns after them convert to the
 * user's selected units (with the unit in each header) when a UnitSelection
 * is passed; without one they stay SI (tests, back-compat).
 */
function buildColumns(u: UnitSelection | undefined, railThreshold: number | undefined, status: (run: SimRun) => string,
  spreadsheet = false, includeWeatherPlace = false, recordedRodLimits = false,
  recordedChecks?: RunTableOptions['recordedChecks']): [string, (r: SimRun) => string | number][] {
  const delayText = (r: SimRun, field: Parameters<typeof candidateDelayText>[1], format: (value: number) => string = String) =>
    candidateDelayText(r, field, format, spreadsheet ? 'workbook' : 'display');
  // Convert an SI value to the user's unit for `quantity` (SI when no prefs).
  const cv = (quantity: Quantity, si: number | null | undefined, digits = 2): string | number => {
    if (si == null || !Number.isFinite(si)) return '';
    const v = u ? siToUi(quantity, u[quantity], si) : si;
    return round(v, digits);
  };
  const sym = (quantity: Quantity, siLabel: string) => (u ? u[quantity] : siLabel);
  const apogee = (si: number | null): string | number => {
    if (si == null || !Number.isFinite(si)) return '';
    // N032: large altitude units need significant digits so short flights do not export as zero.
    if (u?.altitude === 'km' || u?.altitude === 'mi') return Number(siToUi('altitude', u.altitude, si).toPrecision(6));
    return u ? cv('altitude', si, 0) : round(scaled(si, FT), 0);
  };
  // Pressure-times-angle can be very small in bar/atm. A fixed decimal count
  // would turn a real nonzero load into zero; retain the converted value.
  const loadPressure = (si: number | null | undefined): string | number =>
    si == null || !Number.isFinite(si) ? '' : u ? siToUi('pressure', u.pressure, si) : si;
  const checkFlag = (run: SimRun, key: SafetyLimitKey, value: boolean | null) =>
    invalidRecordedSafetyLimits(run.safetyLimits).has(key) ? 'Checks unavailable' : flightFlag(run, value);
  const railExportHeader = (measure: 'rail' | 'travel') => {
    const lengthUnit = sym('length', 'm');
    if (railThreshold === undefined && recordedRodLimits) {
      return `${measure === 'rail' ? 'Rail' : 'Travel'} for recorded rod-exit limit (${lengthUnit})`;
    }
    const velocityUnit = sym('velocity', 'm/s');
    const label = railThreshold !== undefined ? batchRodExitSpeedLabel(railThreshold, velocityUnit) : undefined;
    return railNeededHeader(railThreshold ?? DEFAULT_SAFETY_LIMITS.minRodExitVelocity, velocityUnit, lengthUnit, measure, label);
  };
  const railExportCell = (r: SimRun, measure: 'rail' | 'travel'): string | number => {
    if (r.importedSummary) return '';
    const threshold = railThreshold ?? recordedSafetyLimits(r.safetyLimits).minRodExitVelocity;
    if (threshold === undefined) return 'Checks unavailable';
    const needed = railNeeded(r.railProfile, threshold);
    return needed?.status === 'reached' ? cv('length', measure === 'travel' ? needed.travelM : needed.railM, 3)
      : railNeededResultCell(needed, r.railProfile, sym('length', 'm'), measure);
  };
  // Programs that import this table read a column by its exact heading, some check the first fourteen in order: never rename or move one, and add new columns only at the end.
  return [
  ['Designation', exportDesignation],
  [`Apogee (${sym('altitude', 'ft')})`, (r) => apogee(r.maxAltitude)],
  ['Velocity (mph)', (r) => round(scaled(r.maxVelocity, MPH), 1)],
  ['Manufacturer', (r) => r.manufacturer],
  ['Diameter (mm)', (r) => Number.isFinite(r.motorDiameterMm) ? r.motorDiameterMm : ''],
  ['Type', (r) => r.motorType ?? ''],
  ['Propellant', (r) => r.propellant ?? ''],
  ['Case', (r) => r.motorCase ?? ''],
  ['T:W', (r) => round(r.thrustToWeightAtRod, 1)],
  ['Guide (mph)', (r) => round(scaled(r.rodExitVelocity, MPH), 1)],
  ['Accel (Gs)', (r) => round(scaled(r.maxAcceleration, 1 / G_MS2), 1)],
  ['Delay (s)', (r) => delayText(r, 'flownDelay') ?? (Number.isFinite(r.delayS) ? r.delayS
    : r.delayS === Infinity ? 'P' : '')],
  ['Pad Weight (g)', (r) => round(scaled(r.launchMass, 1000), 1)],
  ['Recovery Weight (g)', (r) => round(scaled(r.burnoutMass, 1000), 1)],
  // `toISOString()` throws RangeError on an Invalid Date, and BOTH exports are
  // built in one pass inside a click handler with no try/catch (SimResults'
  // downloadCsv/downloadXlsx, BatchSimulate's pair) — so one corrupt `when`
  // anywhere in the table made both buttons silent no-ops for the WHOLE table,
  // permanently, until the user pressed "Clear all" and destroyed the history.
  // `when` is untrusted for exactly the reason simReport's `formatRunWhen`
  // guards it: run history is JSON-parsed from localStorage, and the identity
  // filter in `loadRuns` deliberately does not police field values. Both tests
  // are needed — `1e16` is finite AND an Invalid Date.
  ['Date', (r) => {
    if (!Number.isFinite(r.when)) return '';
    const d = new Date(r.when);
    return Number.isFinite(r.when) && !Number.isNaN(d.getTime()) ? d.toISOString() : '';
  }],
  ['Rocket', (r) => r.rocket],
  [`Max altitude (${sym('altitude', 'm')})`, (r) => cv('altitude', r.maxAltitude)],
  [`Max velocity (${sym('velocity', 'm/s')})`, (r) => cv('velocity', r.maxVelocity)],
  ['Max Mach', (r) => round(r.maxMach, 3)],
  [`Max acceleration (${sym('acceleration', 'm/s2')})`, (r) => cv('acceleration', r.maxAcceleration)],
  // r/s (revolutions/second) matches the desktop's UNITS_ROLL default unit.
  ['Max roll rate (r/s)',
    (r) => round(scaled(r.maxRollRateRadS, 1 / (2 * Math.PI)), 3)],
  // Empty for a flight that stopped on its way up: the stored time is then that of its last sample.
  ['Time to apogee (s)', (r) => round(reachedApogeeAt(r))],
  ['Time to burnout (s)', (r) => round(r.timeToBurnout)],
  ['Time to launch guide exit (s)', (r) => round(r.timeToRodDeparture, 3)],
  [`Velocity at launch guide exit (${sym('velocity', 'm/s')})`, (r) => cv('velocity', r.rodExitVelocity)],
  [`Launch mass (${sym('mass', 'kg')})`, (r) => cv('mass', r.launchMass, 4)],
  // "Recovery weight", not "Burnout mass": beside "Time to burnout" the old
  // name read as the mass at THAT instant, the first burnout, and the value has
  // not been read there since audit 2026-09-22 (simReport `burnoutMass`). Same
  // position, so a spreadsheet keyed on column order is unaffected.
  [`Recovery weight (${sym('mass', 'kg')})`, (r) => cv('mass', r.burnoutMass ?? null, 4)],
  // The AoA shares the first CP sample on guided flights. When the guided
  // distance is zero it comes from the departure event.
  ['Angle of attack at launch guide exit (deg)',
    (r) => round(scaled(r.rodExitAoa, 180 / Math.PI), 2)],
  [`CG at launch guide exit (${sym('length', 'm')})`, (r) => cv('length', r.launchCG, 4)],
  [`CP at launch guide exit (${sym('length', 'm')})`, (r) => cv('length', r.launchCP, 4)],
  ['Static margin at launch guide exit (cal)', (r) => {
    if (r.importedSummary || r.launchStaticMarginCal == null || !Number.isFinite(r.launchStaticMarginCal)) return '';
    const margin = formatRunStability(r, 'cal');
    return margin.unit ? Number(margin.value) : r.launchStaticMarginCal;
  }],
  [`Altitude at deployment (${sym('altitude', 'm')})`, (r) => cv('altitude', r.altitudeAtDeployment)],
  [`Velocity at deployment (${sym('velocity', 'm/s')})`, (r) => cv('velocity', r.velocityAtDeployment)],
  ['Deployments', (r) => {
    const safety = recordedSafetyLimits(r.safetyLimits);
    return (r.deployments ?? []).map(d => {
      const opening = openingVerdict(d.velocityAtDeployment, undefined, safety);
      const descent = descentVerdict(d, safety);
      const invalid = safety.maxDeploymentVelocity === undefined || safety.warnDeploymentVelocity === undefined
        || (d.isLanding ? safety.maxLandingRate === undefined
          : safety.maxDrogueDescentRate === undefined || safety.warnDrogueDescentRate === undefined);
      const verdict = opening === false || descent === false ? ' (!)'
        : opening === 'caution' || descent === 'caution' ? ' (caution)' : '';
      const basis = deploymentSpeedBasisLabel(d);
      return `${d.device}@${Number.isFinite(d.time) ? `${d.time.toFixed(1)}s` : '?'} opens ${Number.isFinite(d.velocityAtDeployment) ? noticeQuantity('velocity', d.velocityAtDeployment!, u ?? INITIAL_UNITS) : '?'}${basis ? ` (${basis})` : ''} descent ${Number.isFinite(d.descentRate) ? noticeQuantity('velocity', d.descentRate!, u ?? INITIAL_UNITS) : '?'}${verdict}${invalid ? ' (Checks unavailable)' : ''}`;
    })
    .join('; ');
  }],
  [`Drogue descent rate (${sym('velocity', 'm/s')})`, (r) => {
    const drogue = (r.deployments ?? []).find((d) => !d.isLanding);
    return cv('velocity', drogue?.descentRate ?? null);
  }],
  [`Landing rate (${sym('velocity', 'm/s')})`, (r) => cv('velocity', r.landingRate ?? (r.importedSummary ? null : r.groundHitVelocity))],
  ['Landing rate OK', (r) => checkFlag(r, 'maxLandingRate', r.safeLandingRate ?? null)],
  [`Landing distance (${sym('distance', 'm')})`, (r) => cv('distance', r.landingDistanceM ?? null, 1)],
  ['Landing bearing (deg from N)', (r) => round(r.landingBearingDeg ?? null, 0)],
  [`Ground hit velocity (${sym('velocity', 'm/s')})`, (r) => cv('velocity', r.groundHitVelocity)],
  ['Total flight time (s)', (r) => round(r.totalFlightTime)],
  ['Optimal delay (s)', (r) => delayText(r, 'rawOptimum', v => String(round(v))) ?? round(r.optimumDelayS)],
  ['Recommended delay (s)', (r) => delayText(r, 'recommendedDelay') ?? round(r.recommendedDelayS)],
  [recordedChecks?.rod ? 'Lift-off speed OK (recorded flight check)' : 'Lift-off speed OK', r => checkFlag(r, 'minRodExitVelocity', r.safeLiftoffSpeed)],
  [recordedChecks?.thrust ? 'Thrust:weight OK (recorded flight check)' : 'Thrust:weight OK', r => checkFlag(r, 'minThrustToWeight', r.safeThrustToWeight)],
  ['Safe deployment', (r) => {
    const v = deploymentVerdict(r);
    return missedDeploymentWithUnavailableSpeed(r) ?? (v === 'caution' ? 'caution' : checkFlag(r, 'maxDeploymentVelocity', v));
  }],
  ['Static margin OK', (r) => {
    if (r.importedSummary) return '';
    const state = runStabilityState(r);
    if (state === 'short-ok') return 'caution';
    return checkFlag(r, 'minStaticMargin', state === null ? r.staticMarginOk : state === 'ok');
  }],
  ['Weathercock risk', (r) => r.weathercockRisk ?? ''],
  ['Motor count', (r) => completeBatchCount(r) ?? (r.motorCount === undefined ? (r.importedSummary ? '' : 1)
    : Number.isFinite(r.motorCount) ? r.motorCount : '')],
  ['Motor config', batchMotorConfigLabel],
  ['Other motors', (r) => (r.boosterMotors ?? (r.batch === true && validBatchMounts(r.batchMounts)
    ? keptBatchMotorLabels(r.batchMounts) : [])).join('; ')],
  [`First booster apogee (${sym('altitude', 'm')})`, (r) => cv('altitude', r.branches?.[0]?.apogee ?? null)],
  [`First booster landing rate (${sym('velocity', 'm/s')})`, (r) => cv('velocity', r.branches?.[0]?.landingRate ?? null)],
  ['First booster landing OK', (r) => checkFlag(r, 'maxLandingRate', r.branches?.[0]?.safeLandingRate ?? null)],
  [`Wind avg (${sym('windspeed', 'm/s')})`, (r) => cv('windspeed', r.windAvg, 1)],
  // Under Auto, different rows can have flown different models — without this
  // column the comparison table can't tell them apart.
  ['Aero model', (r) => r.aeroModel === undefined ? ''
    : r.aeroModel === 'classic' && typeof r.rogersKbf !== 'boolean' ? 'classic (Kbf not recorded)'
      : `${r.aeroModel}${r.rogersKbf ? '+kbf' : ''}`],
  ['Execution time (ms)', (r) => round(r.execMs, 0)],
  // Machine keys, not prose — greppable/filterable in a spreadsheet; the
  // report renders the plain-language version (simWarnings.ts).
  ['Sim warnings', (r) => warningKeysCell(r.simWarnings)],
  ['Comments', (r) => {
    const exported = { ...r };
    reconcileRunStability(exported);
    const { comments } = withoutUnavailableSafetyComments(exported);
    return runStoppedEarly(r) ? `${comments}${comments ? ' | ' : ''}Flight incomplete: results must not be read as safe; check Maximum flight time and flight warnings.` : comments;
  }],
  // Trailing on purpose (Stage B): existing spreadsheet imports keep their
  // column positions; runs stored before the field export an empty cell.
  // The table's own label, so a Batch row says "Batch · <label>" here too: a
  // bare configuration name read as a flight of it (review of b9-int).
  ['Flight config', (r) => recordedConfiguration(r) === undefined && batchLoadoutText(r) === null ? '' : runConfigurationLabel(r)],
  // Trailing for the same reason, after it (weather build, 2026-09-22): the
  // dry-air density altitude the run flew in, stored at launch. A run flown
  // before the field, or a stored value that is not a finite number, is an
  // empty cell: `cv`'s own Number.isFinite test is the check, and it refuses a
  // string or an object as it refuses NaN (audit row 522 took the typeof test
  // that stood in front of it, the shape eslint.config.mjs now refuses).
  [`Density altitude (${sym('altitude', 'm')})`,
    (r) => cv('altitude', r.densityAltitudeM)],
  ['Winds aloft (levels)', (r) => r.windLevels?.length ?? ''],
  // Append to preserve existing spreadsheet column positions.
  [railExportHeader('rail'), (r) => railExportCell(r, 'rail')],
  [`Max dynamic pressure (${sym('pressure', 'Pa')})`, r => loadPressure(r.loads?.maxQ?.value)],
  ['Time at max Q (s)', r => round(r.loads?.maxQ?.time ?? null, 4)],
  [`Altitude at max Q (${sym('altitude', 'm')})`, r => cv('altitude', r.loads?.maxQ?.altitude)],
  [`Max q·α (${sym('pressure', 'Pa')}·rad)`, r => loadPressure(r.loads?.maxQAlpha?.value)],
  [`Max q·α (${sym('pressure', 'Pa')}·deg)`, r => loadPressure(scaled(r.loads?.maxQAlpha?.value, 180 / Math.PI))],
  ['Time at max q·α (s)', r => round(r.loads?.maxQAlpha?.time ?? null, 4)],
  [`Altitude at max q·α (${sym('altitude', 'm')})`, r => cv('altitude', r.loads?.maxQAlpha?.altitude)],
  ['Mach at max q·α', r => round(r.loads?.maxQAlpha?.mach ?? null, 4)],
  ['Angle of attack at max q·α (rad)', r => round(r.loads?.maxQAlpha?.aoa ?? null, 6)],
  ['Angle of attack at max q·α (deg)', r => round(scaled(r.loads?.maxQAlpha?.aoa, 180 / Math.PI), 4)],
  ['Hybrid band lower (Mach)', (r) => round(r.hybridBand?.[0] ?? null, 3)],
  ['Hybrid band upper (Mach)', (r) => round(r.hybridBand?.[1] ?? null, 3)],
  // Append travel too, keeping all previously exported column positions stable.
  [railExportHeader('travel'), (r) => railExportCell(r, 'travel')],
  ['Overrides', (r) => runOverrideText(r, u?.altitude ?? 'm')],
  ['Status', status],
  [`${PAD_GUST_SETTING_LABEL} (${sym('windspeed', 'm/s')})`, (r) => cv('windspeed', r.windSigma, 1)],
  // Append to preserve existing spreadsheet column positions.
  ['Batch candidate mount', r => r.batch === true && validBatchMounts(r.batchMounts)
    ? namedBatchMounts(r.batchMounts).filter(m => m.role === 'candidate').map(m => noteText(m.mountName)).join('; ') : ''],
  ['Batch other mounts', batchOtherMountsText],
  ['Motor count scope', r => completeBatchCount(r) !== null ? 'installed in complete flight' : motorCountScope(r)],
  ['Guide-exit value sources', guideExitValueSources],
  ['Deployment velocity source', r => {
    if (!Number.isFinite(r.velocityAtDeployment)) return '';
    if (r.importedSummary) {
      if (r.storedDeploymentBasis === 'last-ground-speed') return 'Imported summary (ground speed at last deployment)';
      return r.storedDeploymentBasis !== 'unknown' && r.lastDeploymentGroundSpeed !== undefined
        ? 'Imported summary (first-opening airspeed)' : 'Imported summary (basis and device unknown)';
    }
    if (r.storedDeploymentBasis !== 'unknown') return '';
    const basis = r.deployments?.[0]?.openingSpeedBasis;
    if (basis === 'vertical') return 'Vertical speed (airspeed unavailable)';
    if (basis === 'ground' || (basis === undefined && r.velocityAtDeployment === r.lastDeploymentGroundSpeed)) {
      return 'Ground speed (airspeed unavailable)';
    }
    return 'Deployment speed (basis unavailable)';
  }],
  ['Reported motor', reportedLaunchMotor],
  ['First booster branch', firstBoosterBranch],
  ['All booster landings OK', r => {
    const branches = r.branches ?? [];
    return checkFlag(r, 'maxLandingRate', branches.some(b => b.safeLandingRate === false) ? false
      : branches.length && branches.every(b => b.safeLandingRate === true) ? true : null);
  }],
  ['Motor ID', r => typeof r.motorId === 'string' ? r.motorId : ''],
  ['Mount path', r => validMotorMountPath(r.mountPath) ? r.mountPath : ''],
  ['Mount composition', mountComposition],
  ['Design fingerprint', r => validRunDesignFingerprint(r.designFingerprint) ? r.designFingerprint : ''],
  ['Weather place', r => includeWeatherPlace ? runWeatherPlace(r) : ''],
  ];
}

function mountComposition(run: SimRun): string {
  const resolution = run.delayResolution;
  if (!validDelayResolution(resolution)) return '';
  const mounts = resolution.mounts.map(({ mountPath, motorId, count, group }) => ({
    mountPath,
    motorId: typeof motorId === 'string' ? motorId : '',
    count,
    ...(Number.isInteger(group) && group! > 0 ? { group } : {}),
  }));
  return mounts.every(m => validMotorMountPath(m.mountPath) && Number.isInteger(m.count) && m.count! > 0)
    ? JSON.stringify(mounts) : '';
}

function runWeatherPlace(run: SimRun): string {
  const context = run.exportContext;
  if (validRunExportContext(context)) {
    if (context.weather?.place.label.trim()) return noteText(context.weather.place.label);
    const source = context.launch.windProfileSource;
    if (source?.kind === 'open-meteo' && source.place.trim()) return noteText(source.place);
  }
  const source = run.windProfileSource;
  return run.windLevels?.length && validWindLevels(run.windLevels) && validWindProfileSource(source) && source.kind === 'open-meteo'
    ? noteText(source.place) : '';
}

function completeBatchCount(run: SimRun): number | null {
  const mounts = run.batchMounts;
  return run.batch === true && !run.importedSummary && validBatchMounts(mounts) && mounts.some(m => m.role === 'kept')
    ? mounts.reduce((total, mount) => total + (mount.role === 'empty' ? 0 : mount.count), 0)
    : null;
}

function exportDesignation(run: SimRun): string {
  if (run.batch !== true && validBatchMounts(run.batchMounts) && run.batchMounts.length > 1
    && run.batchMounts.filter(m => m.role === 'candidate').length === 1) {
    return mountLoadoutText(namedBatchMounts(run.batchMounts).map(m => m.role === 'candidate'
      ? { ...m, mountName: `${m.mountName} (reported motor)` } : m));
  }
  return flownLoadoutText(run) ?? runMotorName(run);
}

function firstBoosterBranch(run: SimRun): string {
  const first = run.branches?.[0];
  if (typeof first?.name !== 'string') return '';
  const name = noteText(first.name);
  const sameName = run.branches!.slice(1).filter(b => typeof b?.name === 'string' && noteText(b.name) === name);
  if (sameName.length === 0) return name;
  const stage = typeof first.stageId === 'string' ? noteField(first.stageId, 256).trim() : '';
  return stage && !sameName.some(b => typeof b.stageId === 'string' && noteField(b.stageId, 256).trim() === stage)
    ? `${name} (stage ${stage})` : `${name} (recorded branch 1)`;
}

function round(v: number | null, digits = 2): string | number {
  return v === null || !Number.isFinite(v) ? '' : Number(v.toFixed(digits));
}

/**
 * `v * k` for a lead column, or null when the run has no `v`. `round` blanks a
 * null, but it never saw one here: `null * k` is 0 in JavaScript, so a flight
 * the kernel refused a motor for (maxAcceleration null) exported "Accel 0" in
 * the lead columns beside the blank the m/s² detail column gives the same
 * missing value (audit 2026-09-22). The typed field says `number`; the stored
 * run is JSON and says otherwise, which is why `cv` above guards it too.
 */
function scaled(v: number | null | undefined, k: number): number | null {
  return !Number.isFinite(v) ? null : v! * k;
}

function flightFlag(run: SimRun, value: boolean | null): string {
  return flag(runStoppedEarly(run) && value === true ? null : value);
}

function flag(v: boolean | null): string {
  return typeof v !== 'boolean' ? '' : v ? 'yes' : 'NO';
}

/**
 * Pass the user's UnitSelection so the detail columns come out in their
 * preferred units (headers carry the unit); omitted = SI detail columns.
 * Lead apogee follows Altitude; the other flight-day comparison units stay fixed.
 */
interface RunTableOptions {
  includeWeatherPlace?: boolean;
  recordedChecks?: { rod: boolean; thrust: boolean };
  partialSweep?: string;
}

function hasRecordedRodLimit(run: SimRun): boolean {
  const limit = recordedSafetyLimits(run.safetyLimits).minRodExitVelocity;
  return limit !== undefined && limit !== DEFAULT_SAFETY_LIMITS.minRodExitVelocity;
}

export function runsToCsv(runs: SimRun[], units?: UnitSelection, railThreshold?: number,
  provenance: DesignMatchKey | null = null,
  { includeWeatherPlace = false, recordedChecks, partialSweep, changedSince }: RunTableOptions & { changedSince?: (run: SimRun) => string[] | null } = {}): string {
  const status = (run: SimRun) => (changedSince ? runStatusFromChanges(changedSince(run)) : runStatus(run, provenance)).label;
  const cols = buildColumns(units, railThreshold, status, false, includeWeatherPlace,
    runs.some(hasRecordedRodLimit), recordedChecks);
  cols.push(...endColumns(runs, units, partialSweep));
  const header = cols.map(([label]) => csvCell(label)).join(',');
  const rows = runs.map((r) => cols.map(([, f]) => csvCell(f(r))).join(','));
  return [header, ...rows].join('\n');
}

function safetyLimitColumns(runs: SimRun[], units = INITIAL_UNITS): [string, (run: SimRun) => string][] {
  return runs.some(run => runSafetyLimitsText(run, units))
    ? [['Safety limits', run => runSafetyLimitsText(run, units)]] : [];
}

function motorIdScopeColumn(runs: SimRun[]): [string, (run: SimRun) => string][] {
  return runs.some(motorIdScope) ? [['Motor ID scope', motorIdScope]] : [];
}

/** What both downloads end with, in one order. The scope of the identity cells is always the last column. */
function endColumns(runs: SimRun[], units?: UnitSelection, partialSweep?: string): [string, (run: SimRun) => number | string][] {
  const columns = trailingRunColumns(units);
  if (runs.some(run => run.branches?.length)) {
    columns.push(['First booster ending', run => {
      const branch = run.branches?.[0];
      if (branch?.flightEnd === 'ground-separation') return 'separated on the ground';
      if (branch?.flightEnd === 'airborne') return 'recording ended before landing';
      return Number.isFinite(branch?.landingRate) ? 'landed' : '';
    }]);
  }
  columns.push(...safetyLimitColumns(runs, units));
  if (partialSweep) columns.push(['Sweep status', () => partialSweep]);
  if (runs.some(run => run.cantedFins === true)) {
    columns.push(['Roll rate note', run => run.cantedFins === true ? 'rough estimate for canted fins' : '']);
  }
  return [...columns, ...motorIdScopeColumn(runs)];
}

function barometricRunColumn(units?: UnitSelection): [string, (run: SimRun) => number | string] {
  const unit = units?.altitude ?? 'm';
  return [`${BAROMETRIC_ALTITUDE_LABEL} (${unit})`, run => {
    const height = run.barometricApogeeM;
    if (height == null || !Number.isFinite(height)) return '';
    const converted = siToUi('altitude', unit, height);
    return Number.isFinite(converted) ? Number(converted.toPrecision(6)) : '';
  }];
}

function trailingRunColumns(units?: UnitSelection): [string, (run: SimRun) => number | string][] {
  const speedUnit = units?.windspeed ?? 'm/s';
  const reserve = (run: SimRun) => run.batch === true ? undefined : run.windAngleReserve;
  return [
    barometricRunColumn(units),
    ['Launch guide length (m)', run => validRunExportContext(run.exportContext) ? run.exportContext.launch.launchRodLengthM : ''],
    ['Wind profile', windProfileCell],
    ['App version', run => validRunAppVersion(run.appVersion) ? run.appVersion : ''],
    ['Group delays (s)', run => {
      const delays = recordedGroupDelays(run);
      return delays ? JSON.stringify(delays) : '';
    }],
    ['Wind reserve exit angle (deg)', r => round(scaled(reserve(r)?.exitAngleRad, 180 / Math.PI), 2)],
    ['Wind reserve exit margin (cal)', r => round(reserve(r)?.marginCal ?? null, 3)],
    ['Wind reserve zero-margin angle (deg)', r => round(scaled(reserve(r)?.zeroAngleRad, 180 / Math.PI), 2)],
    [`Wind reserve zero-margin crosswind (${speedUnit})`, r => {
      const speed = reserve(r)?.zeroCrosswindMs;
      return speed != null && Number.isFinite(speed) ? round(siToUi('windspeed', speedUnit, speed), 2) : '';
    }],
  ];
}

function windProfileCell(run: SimRun): string {
  if (!validRunExportContext(run.exportContext)) return '';
  const { windLevels, windAverage, windStdDev } = run.exportContext.launch;
  if (!windLevels?.length) return `wind ${windAverage.toFixed(2)} m/s, gust σ ${windStdDev.toFixed(2)} m/s`;
  const sorted = [...windLevels].sort((a, b) => a.altitude - b.altitude);
  const levels = sorted.map(({ altitude, speed, direction, standardDeviation }) => {
    const degrees = relativeWindDirection(direction) * (180 / Math.PI);
    return `${altitude.toFixed(1)} m: ${speed.toFixed(2)} m/s @ ${degrees.toFixed(1)} deg, gust σ ${(standardDeviation ?? 0).toFixed(2)} m/s`;
  });
  const separator = '; ';
  const cell = 'layers: ' + levels.join(separator);
  const excelCellLimit = 32_767;
  let end = cell.length;
  let omitted = 0;
  let suffix = '';
  while (end + suffix.length > excelCellLimit) {
    omitted++;
    end -= levels[levels.length - omitted]!.length + separator.length;
    suffix = `… (${omitted} more levels: see launch-and-weather.json)`;
  }
  return cell.slice(0, end) + suffix;
}

/**
 * Keep the existing numeric columns and append mount details where values differ.
 */
export function runsToTable(runs: SimRun[], units?: UnitSelection, railThreshold?: number, provenance: DesignMatchKey | null = null,
  { recordedChecks, partialSweep }: RunTableOptions = {}): {
  headers: string[]; rows: (string | number)[][];
} {
  const cols = buildColumns(units, railThreshold, run => runStatus(run, provenance).label, true, false,
    runs.some(hasRecordedRodLimit), recordedChecks);
  const headers = cols.map(([label]) => label);
  const rows = runs.map(r => cols.map(([, f]) => f(r)));
  for (const [label, field, format] of [
    ['Delay by mount (s)', 'flownDelay', String],
    ['Optimal delay by mount (s)', 'rawOptimum', (v: number) => String(round(v))],
    ['Recommended delay by mount (s)', 'recommendedDelay', String],
  ] as const) {
    const values = runs.map(r => candidateDelayText(r, field, format, 'details') ?? '');
    if (values.some(Boolean)) {
      headers.push(label);
      rows.forEach((row, i) => row.push(values[i]!));
    }
  }
  for (const [label, value] of endColumns(runs, units, partialSweep)) {
    headers.push(label);
    rows.forEach((row, i) => row.push(value(runs[i]!)));
  }
  return { headers, rows };
}
