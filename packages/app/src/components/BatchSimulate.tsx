import { DEFAULT_SAFETY_LIMITS, effectiveSafetyLimits, formatSafetyLimit, safetyLimitsText, type SafetyLimits } from '../services/safetyLimits.js';
import { Note } from './Note.js';
import { MOTOR_PICKER_LABEL } from '../services/motorPickerLabel.js';
import { MotorFitMark, ThrustBalanceMark } from './ThrustBalanceNotes.js';
import { LaunchOverrideWarning, type LaunchOverrideProps } from './LaunchOverrideWarning.js';
import type { FlightOverrideSummary } from '../services/flightOverrideSummary.js';
import {
  batchMinimumOverrides, gradeBatchRun, batchTableRows, batchCapNote, batchSummary, BATCH_CONFIRM_ABOVE_FLIGHTS, BATCH_TABLE_ROWS,
  BATCH_RUN_ANYWAY_ABOVE_FLIGHTS, batchConfirmationArmed, batchCandidates, batchFlightCount,
  batchEstimate, batchRefusal, batchButtonLabel, batchConfirmWarning, batchProgressAnnouncement, batchDelayProbeText,
  type BatchPace, type Criteria,
} from '../services/batchCriteria.js';
// App retains this re-export until its owning lane updates the import (audit 2026-10-11, S3a-7).
export { batchUnavailableReason } from '../services/batchCriteria.js';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSettledStatus } from './useSettledStatus.js';
import type { MountMotor } from '../model/design.js';
import { flightDesignFingerprint, type FingerprintDesign } from '../services/designFingerprint.js';
import { inactiveStagesDisclosure } from '../services/runConfiguration.js';
import type { WeatherSnapshot } from '../services/weatherSnapshot.js';
import { useBackdropClose, useDialog } from './useDialog.js';
import type { IgnitionEvent, MotorSpec, RocketTree, StaticInfo } from '@online-openrocket/engine';
import { hasIgnitionSourceStage, motorMounts,
  splitClusterPairsTree, splitClusterTree, stagesWithNozzle,
 } from '../tree/treeModel.js';
import { sheetsToXlsx, type Sheet } from '../services/xlsx.js';
import {
  classLabel, classesFittingMount, fitsMount, manufacturersForMount, impulseClassesForMount, impulseLetter, filterMotors, matchesMotorModelText, matchesMotorText,
} from '../services/motorDb.js';
import { acknowledgeExMotorIdRepair, exToDbEntry, exToMotorSpec, loadExMotors } from '../services/exMotors.js';
import { delayPolicy, fixedPluggedOnly } from '../services/motorDelayPolicy.js';
import { loadoutMotorNames, mountedDelayEntry } from '../services/motorLabels.js';
import { commentChecksOf, commentsOf, commentTypesOf, mainFlightStoppedClimbing, runHasDanger, runStabilityState, withoutUnavailableSafetyComments, type DesignMatchKey, type SimRun } from '../services/simReport.js';
import { STABILITY_CLASS, STABILITY_GLYPH, STABILITY_WORD } from './stabilityWording.js';
import { batchRodExitSpeedLabel, railNeededCell, railNeededHeader } from '../services/railNeeded.js';
import {
  addRuns, runHistoryWriteFailure, runCapNote, runsEvictedByLastWrite, runsToCsv, runsToTable, runsUnsavedByLastWrite,
} from '../services/simStore.js';
import { XLSX_MIME } from '../services/xlsx.js';
import { TimeStepCaution, type LaunchConditions } from './LaunchPanel.js';
import {
  batchCandidateKey, batchCandidateLabel, batchIncludedMotorCaution, batchMirrorReason, batchMotorMatchesLoaded, batchMotorNames, expandBatchCandidates, batchSolverFlights, batchSplitCombination, deploysOnEjectionCharge, isWeighedCandidate, mixedComboCount, mixedGroupUsesWeighing, runBatchSweep, typedExitApplies,
  type BatchModel, type BatchMountOption, type BatchRow, type BatchSplit, type BatchWeighed,
} from '../services/batchSweep.js';
import { useCatalogue } from './useCatalogue.js';
import { aeroOptionLabel, usePrefs } from '../prefs/PrefsContext.js';
import { Icon } from './Icon.js';
import { Modal } from './Modal.js';
import { fmtSi, noticeQuantity, siToUi, uiToSi, type UnitSelection } from '../prefs/units.js';
import { NumField } from './NumField.js';
import { MAX_EVENT_ALTITUDE_M } from '../tree/schema.js';
import { UnitChip } from './UnitChip.js';
import { timedName } from '../services/fileName.js';
import { captureExportDownloadFallback, downloadBlob } from '../services/saveFile.js';
import { batchMatchingMounts, batchMountDisclosure, batchTargetIgnition, batchTargetsDefault, type BatchUnmatchedRefs } from '../services/batchMountDisclosure.js';
import { flightWarningCode, formatWarning, LATE_IGNITION_CODE } from '../services/simWarnings.js';
import { batchRingChoice, batchRingSplits } from '../services/batchRing.js';
import { FLIGHT_SUMMARY_CAUTIONS, NOTE_TYPES } from '../services/noteTypes.js';
import { flightNotes } from '../services/flightNotes.js';
import { batchLoadoutText, batchMotorConfigLabel, candidateDelayText, LOADOUT_UNAVAILABLE, nonFlightDelayLabels, SAME_MOTOR_CONFIG_LABEL, validBatchMounts } from '../services/batchLoadout.js';
import { knownUnlitIgnition } from '../services/ignitionEvent.js';
import { noteFlags, type ImportNote } from '../services/importNotes.js';
import { noteText } from '../services/noteField.js';
import { batchMyCandidates, loadBatchMyMotors, ownedBatchMotorId, ownsBatchMotor, saveBatchMyMotors, toggleBatchMotor, type OwnedBatchMotor } from '../services/batchMyMotors.js';
import { ImpulseBadge } from './MotorBrowser.js';
import { motorBoreLimitMm } from '../services/assumedBore.js';
import { handoffFocus } from './useFocusHandoff.js';

/**
 * Batch simulation: fly EVERY motor that fits the mount (after filters)
 * through the current design, using the auto-optimal delay per motor, and
 * grade each flight against acceptance criteria (min rod-exit velocity,
 * min thrust:weight, apogee window). Results append to the stored-runs
 * table and download as CSV — the owner's motor-selection flow for a flight day.
 * The flying itself is services/batchSweep.ts; this is the dialog around it.
 */

const CRITERIA_KEY = 'online-openrocket.batch-criteria.v1';
// km/h is the largest speed conversion (3.6); leave display headroom.
const MAX_CRITERIA_VELOCITY_MS = Number.MAX_VALUE / 4;

const DEFAULT_CRITERIA: Criteria = {
  minRodExit: null, minThrustToWeight: null, minApogee: null, maxApogee: null,
  autoDelay: true, includeOOP: false, manufacturers: [], classes: [], impulse: [],
};

function loadCriteria(): Criteria {
  try {
    const raw = localStorage.getItem(CRITERIA_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return DEFAULT_CRITERIA;
    const stored = parsed as Record<string, unknown>;
    const number = (v: unknown, fallback: number | null) =>
      v === null || (typeof v === 'number' && Number.isFinite(v)) ? v : fallback;
    const strings = (v: unknown, fallback: string[]) =>
      Array.isArray(v) && v.every((s) => typeof s === 'string') ? v as string[] : fallback;
    const numbers = (v: unknown, fallback: number[]) =>
      Array.isArray(v) && v.every((n) => typeof n === 'number' && Number.isFinite(n)) ? v as number[] : fallback;
    const bounded = (v: unknown, ceiling: number) => {
      const value = number(v, null);
      return value === null ? null : Math.max(-ceiling, Math.min(ceiling, value));
    };
    // Every persisted field needs a reader, including future optional fields.
    return {
      minRodExit: bounded(stored['minRodExit'], MAX_CRITERIA_VELOCITY_MS),
      minThrustToWeight: number(stored['minThrustToWeight'], DEFAULT_CRITERIA.minThrustToWeight),
      minApogee: bounded(stored['minApogee'], MAX_EVENT_ALTITUDE_M),
      maxApogee: bounded(stored['maxApogee'], MAX_EVENT_ALTITUDE_M),
      autoDelay: typeof stored['autoDelay'] === 'boolean' ? stored['autoDelay'] : DEFAULT_CRITERIA.autoDelay,
      includeOOP: typeof stored['includeOOP'] === 'boolean' ? stored['includeOOP'] : DEFAULT_CRITERIA.includeOOP,
      manufacturers: strings(stored['manufacturers'], DEFAULT_CRITERIA.manufacturers),
      classes: numbers(stored['classes'], DEFAULT_CRITERIA.classes),
      impulse: strings(stored['impulse'], []).map(s => s.toUpperCase()).filter(s => /^[A-Z]$/.test(s)),
    } satisfies Required<Criteria>;
  } catch {
    return DEFAULT_CRITERIA;
  }
}

/** The pair-split box's words — on the box, and in the refusal that says to untick it. */
const PAIRS_NAME = 'mixed 4+2 / 2+2+2';

/**
 * The Delay cell's own words for a plugged-only motor flown at its optimum
 * (D7 §5, L20): the charge that delay fires is hypothetical — the motor as
 * sold has none — so the cell says so beside the number, not only a paragraph
 * above the table.
 */
export const PLUGGED_DELAY_MARK = ' · opt., hypothetical charge';

export function batchDelayCell(run: (Pick<SimRun, 'delayS'> & Parameters<typeof candidateDelayText>[0]) | undefined, optimumForPlugged?: boolean): ReactNode {
  const excluded = nonFlightDelayLabels(run);
  const hypothetical = run?.delayResolution?.mounts.filter(m => m.exception === 'plugged-on-charge' && !excluded.has(m.mountId));
  return <>
    {run ? candidateDelayText(run, 'flownDelay', v => `${v}s`) ?? (Number.isFinite(run.delayS) ? `${run.delayS}s` : 'P') : '—'}
    {hypothetical?.length ? <div className="motor-db-meta">Hypothetical charge: {hypothetical.map(m => `${noteText(m.mountName)}: ${m.flownDelay}s`).join('; ')}</div>
      : optimumForPlugged && excluded.size === 0 && <span className="motor-db-meta">{PLUGGED_DELAY_MARK}</span>}
  </>;
}

function nozzleCorrectionsActive(run: SimRun): boolean {
  return run.aeroModel !== 'classic' || !!run.rogersKbf;
}

function batchNozzleMark(run: SimRun, exitM: BatchRow['exitM']): ReactNode {
  if (!nozzleCorrectionsActive(run)) return <div className="motor-db-meta">Nozzle corrections inactive in Classic EB</div>;
  if (exitM === 0) return <div className="motor-db-meta">Nozzle OFF (typed)</div>;
  if (run.nozzleStages?.length) return <span className="motor-db-meta"> · nozzle</span>;
  return exitM === null ? <div className="motor-db-meta">Stage nozzle exit unavailable</div> : null;
}

function batchDangerDetails(run: SimRun, units: UnitSelection, failed: string[], stability: ReturnType<typeof runStabilityState>) {
  const available = withoutUnavailableSafetyComments(run);
  const checks = commentChecksOf(available);
  const { warnings, comments } = flightNotes(available, units);
  const details = new Map<string, { label: string | null; text: string }>();
  const add = (label: string | null, value: string) => {
    const text = noteText(value);
    if (text && !details.has(text)) details.set(text, { label, text });
  };
  for (const warning of warnings) {
    if (warning.tier !== 'danger' || warning.code === 'ASYMMETRIC_THRUST_DANGER' || warning.code === LATE_IGNITION_CODE) continue;
    if (['SIM_ABORT', 'INCOMPLETE_FLIGHT'].includes(warning.code)) {
      if (warning.detail) add(null, warning.detail);
    } else {
      add(warning.type ? NOTE_TYPES[warning.type].label : 'Flight warning', warning.text);
    }
  }
  for (const [index, comment] of comments.entries()) {
    if (comment.tier !== 'danger') continue;
    const check = checks?.[index];
    const type = comment.type ?? (check === 'minRodExitVelocity' ? 'rod-exit-low'
      : check === 'minThrustToWeight' ? 'thrust-to-weight-low' : undefined);
    if ((type === 'rod-exit-low' && failed.includes('rod-exit velocity'))
      || (type === 'thrust-to-weight-low' && failed.includes('thrust:weight'))
      || (type === 'static-margin-under' && stability === 'under')
      || run.pluggedChargeConsequences?.some(text => text.replaceAll('|', '/') === comment.text)) continue;
    add(type ? NOTE_TYPES[type].label : 'Flight check', comment.text);
  }
  return [...details.values()];
}

export function BatchSimulate({ configurationForMount, overrideSummaryForMount, onShowOverride, provenance = null, guideNotes, info, tree, mounts, initialMountId, assignedMountMotors, assignedMotors, assignedMotorIds, assignedIgnitions, assignedAutoDelays, refusedMountIds, unmatchedRefs, weighed, retainedHardware, launch, weatherSnapshot, fingerprintDesign, rocketName, warningAckDesignId, startPendingReason, onRunsChange, onOpenRun, onClose }: {
  warningAckDesignId?: string;
  startPendingReason?: string;
  guideNotes?: readonly ImportNote[];
  /** The editing tree — the batch builds its OWN engine handles from it, so
   *  the design's shared handle is never touched (no restore, no stale
   *  motors left on unassigned mounts). */
  tree: RocketTree;
  configurationForMount?: (candidateMountId: string | undefined, targetMountIds?: readonly string[]) => Pick<SimRun, 'flightConfig' | 'flightConfigId' | 'flightOverrides' | 'inactiveStagesFlown'>;
  overrideSummaryForMount?: (candidateMountId: string | undefined, targetMountIds?: readonly string[]) => FlightOverrideSummary | null;
  onShowOverride?: LaunchOverrideProps['onShowOverride'];
  /** App's current comparison key (`provenanceKey`), so this window's CSV /
   *  XLSX Status column says Current / Changed exactly as the Saved
   *  simulations export does for the same rows. Absent = Unknown. */
  provenance?: DesignMatchKey | null;
  info: StaticInfo;
  /** Every motor mount in the (single-stage) design — the user picks which
   *  one the batch targets (2026-08-05: a ring around a central mount needs
   *  the ring selectable). */
  mounts: BatchMountOption[];
  initialMountId: string;
  /** Currently assigned motors by mount id — mounts OTHER than the batch
   *  target fly with these during every batch flight. App hands them over
   *  already `flownSpec`'d, so a weighed motor on a non-target mount keeps
   *  its hardware here too. */
  assignedMotors: Record<string, MotorSpec>;
  /** Catalogue specs and metadata for provenance, before hardware is applied. */
  assignedMountMotors: Record<string, MountMotor>;
  /**
   * Nozzle-database ids for those same motors, by mount id. A MotorSpec
   * carries no id, and the nozzle database is keyed on one — so without this
   * the sweep can resolve the CANDIDATE's published exit but not the exits of
   * the other mounts firing alongside it, and a cluster's equivalent nozzle
   * cannot be summed. An imported EX motor is carried by its `ex:` library id
   * (App passes `motorId ?? exMotorId`, as nozzleFollow reads it), which
   * resolves to the exit its own file states. Absent for a motor recorded with
   * neither id — an EX record from before exMotorId existed, say.
   */
  assignedMotorIds: Record<string, string | undefined>;
  /**
   * The ignition setting for those same motors, by mount id. A MotorSpec does
   * not carry one, and the bridge installs a FRESH MotorConfiguration on every
   * `setMotorById` (OrkEngine.java:379), so writing a motor here silently
   * resets its mount to AUTOMATIC. Without this an imported single-stage
   * design with a `never` or delayed mount fired that motor through the whole
   * sweep while the Launch button honoured it — the same motor reading two
   * ways in two places (2026-09-21, from the 19 Sep review).
   */
  assignedIgnitions: Record<string, { event: IgnitionEvent; delay: number }>;
  assignedAutoDelays?: Record<string, boolean>;
  refusedMountIds?: readonly string[];
  unmatchedRefs?: BatchUnmatchedRefs;
  /** The weighed pad mass, when the design page is carrying one (see
   *  {@link BatchWeighed}); the candidate matching it on its mount flies
   *  shifted, every other row at catalogue weight. */
  weighed?: BatchWeighed;
  /** Accepted hardware already in the retained mounts' specs; separate from candidate eligibility. */
  retainedHardware?: Pick<BatchWeighed, 'mountId' | 'deltaKg'>;
  launch: LaunchConditions;
  weatherSnapshot?: WeatherSnapshot | null;
  fingerprintDesign?: FingerprintDesign;
  rocketName: string;
  onRunsChange: (runs: SimRun[]) => void;
  onClose: () => void;
  onOpenRun?: (run: SimRun) => void;
}) {
  const { prefs } = usePrefs();
  const alt = prefs.units.altitude;
  const vel = prefs.units.velocity;
  const len = prefs.units.length;

  const [criteria, setCriteriaRaw] = useState<Criteria>(loadCriteria);
  const [invalidDrafts, setInvalidDrafts] = useState<ReadonlySet<string>>(new Set());
  const markInvalidDraft = useCallback((id: string, invalid: boolean) => setInvalidDrafts(previous => {
    if (previous.has(id) === invalid) return previous;
    const next = new Set(previous);
    if (invalid) next.add(id); else next.delete(id);
    return next;
  }), []);
  const criteriaDraftError = invalidDrafts.size ? 'Correct the highlighted acceptance criteria before starting Batch.' : null;
  const personalMinimumOverrides = (limits?: Partial<SafetyLimits>) => {
    const safety = effectiveSafetyLimits(limits);
    const waives = batchMinimumOverrides(criteria, safety);
    return {
      rod: waives.rod && safety.minRodExitVelocity !== DEFAULT_SAFETY_LIMITS.minRodExitVelocity,
      thrust: waives.thrust && safety.minThrustToWeight !== DEFAULT_SAFETY_LIMITS.minThrustToWeight,
    };
  };
  const discloseMinimums = (limits?: Partial<SafetyLimits>) => {
    const { rod, thrust } = personalMinimumOverrides(limits);
    return [
      rod && `Batch uses a minimum rod-exit speed of ${batchRodExitSpeedLabel(criteria.minRodExit!, vel, true)} for acceptance.`,
      thrust && `Batch uses a minimum thrust to weight of ${formatSafetyLimit('minThrustToWeight', criteria.minThrustToWeight!, prefs.units)} for acceptance.`,
    ].filter(Boolean).join(' ');
  };
  const nextSafetyDisclosure = safetyLimitsText(prefs.safetyLimits, prefs.units);
  const nextMinimums = discloseMinimums(prefs.safetyLimits);
  const [savedRuns, setSavedRuns] = useState<Map<string, SimRun>>(new Map());
  const railThreshold = criteria.minRodExit ?? undefined;
  const apogeeErrorId = useId();
  const apogeeError = criteria.minApogee !== null && criteria.maxApogee !== null && criteria.minApogee > criteria.maxApogee
    ? 'Minimum apogee must be at or below maximum apogee.' : null;
  // Min above max is an edit caught halfway: no flight could pass it. Until it is finished the last usable window stays in
  // force beside every other criterion as it reads now, for the table and for what a sweep that ends meanwhile saves.
  const usableWindow = useRef<Pick<Criteria, 'minApogee' | 'maxApogee'>>(criteria);
  if (!apogeeError) usableWindow.current = criteria;
  const inForce = useMemo<Criteria>(() => (apogeeError
    ? { ...criteria, minApogee: usableWindow.current.minApogee, maxApogee: usableWindow.current.maxApogee } : criteria), [criteria, apogeeError]);
  const windowInForce = () => {
    const [least, most] = [inForce.minApogee, inForce.maxApogee].map(v => (v === null ? null : `${fmtSi('altitude', prefs.units.altitude, v)} ${prefs.units.altitude}`));
    return least && most ? `${least} to ${most}` : least ? `from ${least}` : most ? `up to ${most}` : 'without a limit';
  };
  // Batch-local aero model. Auto is the sensible default: a candidate list
  // routinely spans subsonic to supersonic flights, and one fixed model
  // would be wrong at one end or the other.
  //
  // DELIBERATELY independent of both the stored preference and the vitals
  // strip's session override — the batch builds and flies its own engine
  // handle, and a fixed model chosen for one design is the wrong default for
  // a catalog sweep. Do not "fix" this by seeding it from either of them.
  const [batchModel, setBatchModel] = useState<BatchModel>('auto');
  // Which mount the batch targets (candidates, cluster count, max length and
  // the combination split all follow it).
  const [mountId, setMountId] = useState(initialMountId);
  const sel = mounts.find((m) => m.id === mountId) ?? mounts[0]!;
  const matchingMounts = useMemo(() => batchMatchingMounts(tree, mounts, sel), [tree, mounts, sel]);
  const motorSettings = useMemo(() => JSON.stringify([assignedMotors, assignedMotorIds, assignedIgnitions, assignedAutoDelays]),
    [assignedMotors, assignedMotorIds, assignedIgnitions, assignedAutoDelays]);
  const [targetChoice, setTargetChoice] = useState<{ tree: RocketTree; id: string; settings: string; on: boolean; ring?: boolean } | null>(null);
  const ringChoice = useMemo(() => batchRingChoice(tree, matchingMounts, sel.id), [tree, matchingMounts, sel.id]);
  const ringSubset = ringChoice.ring;
  const ringOnly = !!ringSubset && targetChoice?.tree === tree && targetChoice.id === sel.id
    && targetChoice.settings === motorSettings && targetChoice.ring === true;
  const allMatching = matchingMounts.length > 1 && (targetChoice?.tree === tree && targetChoice.id === sel.id && targetChoice.settings === motorSettings
    ? targetChoice.on : batchTargetsDefault(matchingMounts, assignedMotors, assignedMountMotors, assignedMotorIds));
  const targets = useMemo(() => ringOnly ? ringSubset! : allMatching ? matchingMounts : [sel], [ringOnly, ringSubset, allMatching, matchingMounts, sel]);
  const targetIds = useMemo(() => targets.map(m => m.id), [targets]);
  // Every sweep keeps each mount's own ignition, including one-mount sweeps (ruling 157).
  const overrideSummary = overrideSummaryForMount?.(allMatching ? undefined : sel.id, allMatching ? targetIds : undefined);
  const mountDiameterMm = motorBoreLimitMm(sel.diameterMm, sel.boreAssumed);
  // The smallest measured bore limits the candidate across all targets.
  const diameterMount = targets.reduce((a, b) =>
    motorBoreLimitMm(b.diameterMm, b.boreAssumed) < motorBoreLimitMm(a.diameterMm, a.boreAssumed) ? b : a, sel);
  const targetDiameterMm = motorBoreLimitMm(diameterMount.diameterMm, diameterMount.boreAssumed);
  const hasEstimatedBore = targets.some(m => m.boreAssumed);
  const limitingMount = targets.reduce((a, b) => b.maxMotorLengthM !== null
    && (a.maxMotorLengthM === null || b.maxMotorLengthM < a.maxMotorLengthM) ? b : a, sel);
  const maxMotorLengthM = limitingMount.maxMotorLengthM;
  const motorCount = targets.reduce((sum, m) => sum + m.motorCount, 0);
  const canIgnite = (id: string, flownTree = tree, sourceId = id) => !knownUnlitIgnition(
    batchTargetIgnition(tree, assignedIgnitions, sourceId).event, !hasIgnitionSourceStage(flownTree, id));
  const firingCount = targets.reduce((sum, m) => sum + (canIgnite(m.id) ? m.motorCount : 0), 0);
  // Combination modes (opt-in, 4- and 6-motor clusters only):
  //  - group mode: the cluster split in HALVES (2+2 / 3+3), every unordered
  //    pair of candidates;
  //  - pair mode (6-ring only): split into THREE opposite-tube pairs, every
  //    candidate multiset — covers 4+2 and 2+2+2 (the owner flies these).
  // Separate ring tubes default to every ordered arrangement; mirror skipping is opt-in.
  const [comboMode, setComboMode] = useState(false);
  const [pairMode, setPairMode] = useState(false);
  const [includeSingles, setIncludeSingles] = useState(true);
  const [skipMirrors, setSkipMirrors] = useState(false);
  if (targetChoice && (targetChoice.tree !== tree || targetChoice.id !== sel.id || targetChoice.settings !== motorSettings)) {
    setTargetChoice(null);
    setComboMode(false);
    setPairMode(false);
    setIncludeSingles(true);
    setSkipMirrors(false);
  }
  const [myMotors, setMyMotors] = useState(loadBatchMyMotors);
  const [onlyMyMotors, setOnlyMyMotors] = useState(false);
  const [editMyMotors, setEditMyMotors] = useState(false);
  const [mySearch, setMySearch] = useState('');
  const [myMotorsUnsaved, setMyMotorsUnsaved] = useState(false);
  const setOwned = (ids: OwnedBatchMotor[]) => {
    setMyMotors(ids);
    setMyMotorsUnsaved(!saveBatchMyMotors(ids));
  };
  // Which stages carry a nozzle exit diameter — what the sweep strips, and
  // what the note under the candidates row names. Empty under Classic EB on
  // purpose: neither half of the nozzle (thrust or base drag) is live in the
  // parity model, so stripping it changes nothing there and a sentence about
  // it would describe a difference that does not exist.
  const nozzleStages = useMemo(
    () => (batchModel === 'eb' ? [] : stagesWithNozzle(tree, true)), [tree, batchModel]);
  // Whether the recovery waits for the motor's charge — what decides if a
  // plugged-only candidate searches for its delay, so what the estimate counts.
  const deploysOnCharge = useMemo(() => deploysOnEjectionCharge(tree), [tree]);
  const includedMotor = useMemo(() => batchIncludedMotorCaution(tree, `“${MOTOR_PICKER_LABEL}”`), [tree]);
  const disclosure = useMemo(() => batchMountDisclosure(tree, mounts, sel, assignedMotors, assignedMountMotors, assignedMotorIds,
    assignedIgnitions, targetIds, refusedMountIds, includeSingles, unmatchedRefs, ringChoice),
  [tree, mounts, sel, assignedMotors, assignedMountMotors, assignedMotorIds, assignedIgnitions, targetIds, refusedMountIds, includeSingles, unmatchedRefs, ringChoice]);
  const selectableRingSplits = useMemo(() => batchRingSplits(tree, ringSubset ?? matchingMounts), [tree, ringSubset, matchingMounts]);
  const ringSplits = useMemo(() => allMatching ? batchRingSplits(tree, targets) : null, [tree, allMatching, targets]);
  const clusterSplit = useMemo<BatchSplit | null>(() => allMatching ? ringSplits?.halves ?? null
    : disclosure.splitOmitsMotors ? null : splitClusterTree(tree, sel.id), [tree, sel.id, allMatching, ringSplits, disclosure.splitOmitsMotors]);
  const pairSplit = useMemo<BatchSplit | null>(() => allMatching ? ringSplits?.pairs ?? null
    : disclosure.splitOmitsMotors ? null : splitClusterPairsTree(tree, sel.id), [tree, sel.id, allMatching, ringSplits, disclosure.splitOmitsMotors]);
  const effectiveIncludeSingles = includeSingles || (!clusterSplit && !pairSplit);
  const splits: BatchSplit[] = [
    ...(comboMode && clusterSplit ? [clusterSplit] : []),
    ...(pairMode && pairSplit ? [pairSplit] : []),
  ];
  const mirrorReason = useMemo(() => batchMirrorReason(tree, targetIds, assignedIgnitions,
    { assignedMountMotors, assignedAutoDelays, unmatchedRefs, weighed, launch, model: batchModel }),
  [tree, targetIds, assignedIgnitions, assignedMountMotors, assignedAutoDelays, unmatchedRefs, weighed, launch, batchModel]);
  const effectiveSkipMirrors = skipMirrors && mirrorReason === null;
  /** The halves box's words — on the box, and in the refusal that tells you to untick it. */
  const halvesName = clusterSplit ? `mixed ${clusterSplit.groupSize}+${clusterSplit.groupSize}` : '';
  const [rows, setRows] = useState<BatchRow[]>([]);
  const [sweepSetup, setSweepSetup] = useState<{
    targetNames: string[]; targetIds: string[]; planned: number; safetyLimits?: Partial<SafetyLimits>;
  } | null>(null);
  const sweepSafetyDisclosure = safetyLimitsText(sweepSetup?.safetyLimits, prefs.units);
  const sweepMinimums = discloseMinimums(sweepSetup?.safetyLimits);
  const sweepRodLimit = effectiveSafetyLimits(sweepSetup?.safetyLimits).minRodExitVelocity;
  const sweepRailThreshold = railThreshold ?? sweepRodLimit;
  const railLabel = (rodLimit: number) => {
    if (railThreshold !== undefined) {
      const label = batchRodExitSpeedLabel(railThreshold, vel);
      if (rodLimit !== DEFAULT_SAFETY_LIMITS.minRodExitVelocity || label !== `${fmtSi('velocity', vel, railThreshold)} ${vel}`) return label;
    }
    if (rodLimit === DEFAULT_SAFETY_LIMITS.minRodExitVelocity) return undefined;
    return formatSafetyLimit('minRodExitVelocity', rodLimit, prefs.units).split(' (', 1)[0];
  };
  const [running, setRunning] = useState(false);
  const stopButton = useRef<HTMLButtonElement>(null);
  const includeOopFilter = useRef<HTMLInputElement>(null);
  const simulateButton = useRef<HTMLButtonElement>(null);
  const resultsRegion = useRef<HTMLDivElement>(null);
  const moveFocusToStop = useRef(false);
  const restoreStopFocus = useRef(false);
  useLayoutEffect(() => {
    if (running) {
      if (moveFocusToStop.current) handoffFocus(document.body, stopButton.current);
      moveFocusToStop.current = false;
      return;
    }
    if (!restoreStopFocus.current) return;
    restoreStopFocus.current = false;
    if (document.activeElement === document.body) (resultsRegion.current ?? simulateButton.current)?.focus();
  }, [running]);
  const [progress, setProgress] = useState<{ done: number; total: number; current: string } | null>(null);
  /**
   * Set when a run ends, cleared when the next one starts — the "it's done"
   * signal. `candidates` and `planned` are the sweep as it STARTED, so the line
   * keeps describing that run while the filters above it change.
   */
  const [finished, setFinished] = useState<{
    total: number; candidates: number; planned: number; stopped: boolean; evicted: number; unsaved: number;
    storageRefused: number; historyFailure: ReturnType<typeof runHistoryWriteFailure>; includeSingles: boolean;
  } | null>(null);
  /** Why a sweep ended without finishing — something threw outside any one flight. */
  const [failure, setFailure] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportReceipt, setExportReceipt] = useState<string | null>(null);
  const exportSequence = useRef({ value: 0 });
  useLayoutEffect(() => {
    const sequence = exportSequence.current;
    setExportError(null);
    setExportReceipt(null);
    return () => { sequence.value++; };
  }, [rocketName]);
  // Stop, and unmount: the ONE cancel signal. It reaches every download, so
  // Stop no longer waits out a fetch, and the sweep checks it between flights.
  // The controller is per-run and is replaced at every start, because an
  // aborted signal stays aborted.
  const abort = useRef<AbortController | null>(null);
  const batchFingerprint = useRef<string | undefined>(undefined);

  const setCriteria = (next: Criteria) => {
    setCriteriaRaw(next);
    try { localStorage.setItem(CRITERIA_KEY, JSON.stringify(next)); } catch { /* best-effort */ }
  };
  // The criteria as they stand when a sweep ENDS — what decides which runs go
  // into the history, read through a ref because the sweep's closure was made
  // at its start and the fields stay editable while it runs.
  const criteriaRef = useRef(criteria);
  criteriaRef.current = inForce;

  // The EFFECTIVE catalogue — shipped rows plus any catalogue-check overlay
  // — and the imported EX motors, which simulate like any other; the
  // same pair the motor browser lists. This was the static MOTOR_DB import, so
  // after a check the same motor could fly a changed catalogue row on the
  // design page and the stale one here: two apogees for one motor, which is
  // the trust problem v0.135 was written to remove (audit 2026-09-22).
  const catalogue = useCatalogue();
  const { allMotors, listedExMotors, caution } = useMemo(() => {
    const notes: string[] = [];
    const motors = loadExMotors(notes, prefs.units, false);
    const caution = noteFlags(notes).find(note => note.kind === 'I15.ex-library-unreadable' || note.kind === 'I15.ex-library-ids');
    return { allMotors: [...catalogue, ...motors.map(exToDbEntry)],
      listedExMotors: new Map(motors.map(m => [m.motorId, m])), caution };
  }, [catalogue, prefs.units]);
  // The repair is announced once, so its line has to outlive the read that brought it. The other caution is about the
  // library as it reads now.
  const [idRepair] = useState(caution?.kind === 'I15.ex-library-ids' ? caution : undefined);
  const exLibraryCaution = caution ?? idRepair;
  useEffect(() => {
    if (exLibraryCaution?.kind === 'I15.ex-library-ids') acknowledgeExMotorIdRepair();
  }, [exLibraryCaution]);
  const motorNames = useMemo(() => batchMotorNames(allMotors), [allMotors]);
  const groupMatchesLoaded = (group: string[], motorId: string): boolean => {
    const ex = listedExMotors.get(motorId);
    const picked = ex ? exToMotorSpec(ex, Infinity) : undefined;
    return group.every(id => batchMotorMatchesLoaded(motorId, picked, assignedMotorIds[id],
      assignedMountMotors[id]?.spec ?? assignedMotors[id]));
  };
  const nozzleMotorId = assignedMotorIds[sel.id];
  const nozzleMotorName = nozzleStages.length && nozzleMotorId && groupMatchesLoaded(targetIds, nozzleMotorId) ? (() => {
    // The name its rows carry, so two motors that look alike are told apart here as there.
    const listed = motorNames.get(nozzleMotorId);
    if (listed) return noteText(listed);
    const mounted = assignedMountMotors[sel.id];
    const entry = mounted ? mountedDelayEntry(mounted, allMotors)
      : allMotors.find(motor => motor.motorId === nozzleMotorId) ?? { designation: assignedMotors[sel.id]?.designation ?? 'unknown motor' };
    return loadoutMotorNames([{ ...entry, motorId: nozzleMotorId }], allMotors)[0];
  })() : undefined;
  const matchingMixedNozzle = nozzleStages.length && splits.some(split => split.mountGroups?.every(group => {
    const motorId = assignedMotorIds[group[0]!];
    return motorId && groupMatchesLoaded(group, motorId);
  }));

  const fittingClasses = useMemo(
    () => classesFittingMount(targetDiameterMm, allMotors), [targetDiameterMm, allMotors]);
  const manufacturers = useMemo(
    () => manufacturersForMount(targetDiameterMm, criteria.includeOOP, allMotors),
    [targetDiameterMm, criteria.includeOOP, allMotors],
  );
  const impulseClasses = useMemo(() => impulseClassesForMount(targetDiameterMm, criteria.includeOOP, allMotors),
    [targetDiameterMm, criteria.includeOOP, allMotors]);
  const owned = useMemo(() => batchMyCandidates(myMotors, allMotors, targets, prefs.units), [myMotors, allMotors, targets, prefs.units]);
  const inventoryById = useMemo(() => new Map(allMotors.map(m => [m.motorId, m])), [allMotors]);
  const ownedLabels = useMemo(() => myMotors.map(entry => {
    const id = ownedBatchMotorId(entry);
    const motor = inventoryById.get(id);
    if (!motor) return `${noteText(id)} (unavailable)`;
    const variants = expandBatchCandidates([motor]);
    if (typeof entry === 'string') return variants.length > 1 ? `${noteText(motorNames.get(id)!)} (all sold delays)`
      : noteText(batchCandidateLabel(variants[0]!, motorNames, true, allMotors));
    const variant = variants.find(m => m.batchDelay === (entry.delay === 'plugged' ? Infinity : entry.delay));
    return variant ? noteText(batchCandidateLabel(variant, motorNames, true, allMotors))
      : `${noteText(motorNames.get(id)!)} (saved delay unavailable)`;
  }), [myMotors, inventoryById, motorNames, allMotors]);
  const editableMotors = useMemo(() => {
    if (!editMyMotors) return [];
    const search = mySearch.trim().toLowerCase();
    const fitting = filterMotors({ boreMm: targetDiameterMm, manufacturers: new Set(), classes: new Set(),
      includeOOP: true, text: '' }, allMotors);
    return fitting.flatMap(motor => {
      const variants = expandBatchCandidates([motor]);
      // A row that is not split into its delays answers to every name the app shows for it.
      const matchesMotor = !search || (variants.length > 1 ? matchesMotorModelText : matchesMotorText)(motor, search, allMotors);
      return variants.flatMap(variant => {
        const label = batchCandidateLabel(variant, motorNames, true, allMotors);
        return matchesMotor || label.toLowerCase().includes(search)
          ? [{ motor: variant, label, multiple: variants.length > 1 }] : [];
      });
    });
  }, [editMyMotors, targetDiameterMm, mySearch, allMotors, motorNames]);
  const myMotorMatches = editableMotors.length;
  const myMotorStatus = useSettledStatus(!editMyMotors ? '' : myMotorMatches === 0
    ? 'No motors match this search.'
    : `${myMotorMatches} ${myMotorMatches === 1 ? 'entry matches' : 'entries match'}.`, mySearch);
  // The candidates, through the maker chips that apply here (batchCandidates).
  const { candidates: normalCandidates, tooLongCount, tooWideCount, appliedMakers } = useMemo(() => {
    const selected = batchCandidates(criteria, { diameterMm: targetDiameterMm, maxMotorLengthM }, allMotors);
    const candidates = expandBatchCandidates(selected.candidates.filter(m => fitsMount(targetDiameterMm, m)));
    const broad = batchCandidates(criteria, { diameterMm: mountDiameterMm, maxMotorLengthM }, allMotors);
    return { ...selected, candidates, tooWideCount: broad.candidates.filter(m => !fitsMount(targetDiameterMm, m)).length };
  }, [criteria, mountDiameterMm, targetDiameterMm, maxMotorLengthM, allMotors]);
  const candidates = onlyMyMotors ? owned.candidates : normalCandidates;
  const candidateStatus = useSettledStatus(
    `${candidates.length} candidate ${candidates.length === 1 ? 'motor' : 'motors'}.`);
  // What unticking "include OOP" would leave — the same filters, run again —
  // so the refusal offers it only when it is enough.
  const withoutOOP = useMemo(() => (criteria.includeOOP && !onlyMyMotors
    ? expandBatchCandidates(batchCandidates({ ...criteria, includeOOP: false }, { diameterMm: targetDiameterMm, maxMotorLengthM }, allMotors)
      .candidates.filter(m => fitsMount(targetDiameterMm, m))).length
    : null), [criteria, onlyMyMotors, targetDiameterMm, maxMotorLengthM, allMotors]);

  /**
   * Separate from the abort signal, which the Stop BUTTON also fires. Both stop
   * the sweep; only this one means the dialog is gone, and the sweep's tail
   * writes accepted runs into the design's persisted history — so on unmount it
   * must not (2026-09-08 audit). The setStates in that tail are already
   * harmless no-ops; `onRunsChange` is not.
   *
   * RE-ARMED in the effect body, not only set in its cleanup. Dev StrictMode
   * mounts, unmounts and re-mounts every component once, so a flag that the
   * cleanup set and nothing ever cleared read "unmounted" for the life of the
   * dialog: every sweep under `npm run dev` ended without its completion line
   * and without writing a single run to the history (audit 2026-09-22).
   */
  const unmounted = useRef(false);
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      abort.current?.abort();
    };
  }, []);

  const toggle = <T,>(list: T[], v: T): T[] =>
    list.includes(v) ? list.filter((x) => x !== v) : [...list, v];

  const start = async (from: HTMLButtonElement) => {
    if (runningRef.current || refusal !== null || candidates.length === 0) return;
    moveFocusToStop.current = document.activeElement === from;
    runningRef.current = true;
    setRunning(true);
    setFinished(null);
    setFailure(null);
    exportSequence.current.value++;
    setExportError(null);
    setExportReceipt(null);
    batchFingerprint.current = undefined;
    setRows([]);
    setSavedRuns(new Map());
    setSweepSetup({ targetNames: disclosure.targetNames, targetIds, planned: totalFlights, safetyLimits: prefs.safetyLimits });
    const ctrl = new AbortController();
    abort.current = ctrl;
    // try/finally, so `running` can never stick. Anything that throws outside
    // one flight — the lazy nozzle table failing to load, say — used to reject
    // this promise with `running` still true, and a running dialog cannot be
    // closed: ✕ is disabled, the backdrop is inert and Escape is guarded
    // (audit 2026-09-22). Now it ends the sweep and says why.
    try {
      const exLibrary = loadExMotors();
      const design = fingerprintDesign ?? {
        tree, mountMotors: assignedMountMotors ?? {}, savedConfigs: [], activeConfigId: null,
        measured: { massKg: null, cgM: null },
      };
      const designFingerprint = Promise.resolve().then(() => flightDesignFingerprint(design, exLibrary, refusedMountIds)).then(fingerprint => {
        if (abort.current === ctrl && !ctrl.signal.aborted) batchFingerprint.current = fingerprint;
        return fingerprint;
      });
      const { rows: out, stopped } = await runBatchSweep({
        units: prefs.units,
        advisoryLimits: prefs.flightAdvisories,
        safetyLimits: prefs.safetyLimits,
        tree, info, mounts, target: sel, candidates, splits, includeSingles: effectiveIncludeSingles,
        exLibrary: { listed: listedExMotors, current: new Map(exLibrary.map(m => [m.motorId, m])) },
        ...(effectiveSkipMirrors ? { skipMirrors: true } : {}),
        ...(allMatching ? { targetMountIds: targetIds } : {}),
        configuration: configurationForMount?.(allMatching ? undefined : sel.id, allMatching ? targetIds : undefined),
        measuredDryMassKg: design.measured.massKg,
        assignedMountMotors, assignedMotors, assignedMotorIds, assignedIgnitions, assignedAutoDelays, refusedMountIds, unmatchedRefs, weighed, retainedHardware,
        model: batchModel, autoDelay: criteria.autoDelay, launch, weatherSnapshot, rocketName,
      }, { signal: ctrl.signal, onProgress: setProgress, onRows: setRows, designFingerprint });
      // The run ENDING used to be invisible: the progress bar and its
      // "simulating 173/226" line simply disappeared, the Stop button turned
      // back into Simulate, and nothing ever said the batch was done. On a
      // 226-motor run that is minutes of watching followed by no announcement
      // at all (owner report, 2026-09-01b). This line stays until the next run
      // starts.
      if (unmounted.current) return;
      // The resolved rows ARE the table: onRows has normally delivered the
      // same list flight by flight, and this makes the end state not depend
      // on it having done so.
      setRows(out);
      const accepted = out.flatMap((r) =>
        (r.run && gradeBatchRun(r.run, criteriaRef.current).length === 0
          ? [warningAckDesignId ? { ...r.run, warningAckDesignId } : r.run] : []));
      // Saving them can push the oldest saved runs past the 500-run cap, which
      // used to happen in silence (audit 2026-09-22) — and a sweep that accepts
      // more than 500 does not fit at all. The line below says both, apart.
      const stored = accepted.length > 0 ? addRuns(accepted) : null;
      const historyFailure = stored ? runHistoryWriteFailure() : null;
      const storageRefused = historyFailure ? accepted.length : 0;
      const acceptedIds = new Set(accepted.map(run => run.id));
      setSavedRuns(new Map((stored ?? []).filter(run => acceptedIds.has(run.id)).map(run => [run.id, run])));
      setFinished({ total: out.length, candidates: candidates.length, planned: totalFlights, stopped, includeSingles: effectiveIncludeSingles,
        evicted: stored ? runsEvictedByLastWrite() : 0, unsaved: stored ? runsUnsavedByLastWrite() : 0, storageRefused, historyFailure });
      if (stored) onRunsChange(stored);
    } catch (e) {
      if (!unmounted.current) setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      restoreStopFocus.current = stopButton.current !== null && document.activeElement === stopButton.current;
      runningRef.current = false;
      setProgress(null);
      setRunning(false);
    }
  };

  const hasNozzleResults = useMemo(
    () => rows.some(({ run, exitM }) => run && nozzleCorrectionsActive(run)
      && (exitM !== undefined || (run.nozzleStages?.length ?? 0) > 0)), [rows]);

  // Graded here, against the criteria on screen (see gradeBatchRun), then
  // sorted: accepted first, then by apogee; rows that never flew go last.
  const sorted = useMemo(() => rows
    .map((r) => ({ ...r, failed: r.run ? gradeBatchRun(r.run, inForce) : ['error'] }))
    .sort((a, b) => {
      if (!a.run || !b.run) return (a.run ? 0 : 1) - (b.run ? 0 : 1);
      if ((a.failed.length === 0) !== (b.failed.length === 0)) return a.failed.length === 0 ? -1 : 1;
      return b.run.maxAltitude - a.run.maxAltitude;
    }), [rows, inForce]);
  /** The rows the table draws — every FLOWN row still reaches the CSV and XLSX. */
  const table = useMemo(() => batchTableRows(sorted), [sorted]);
  const openRun = (run: SimRun) => { onOpenRun?.(run); onClose(); };
  const close = () => {
    const top = finished && !finished.stopped ? sorted.find(row => row.run && savedRuns.has(row.run.id))?.run : undefined;
    if (top) openRun(savedRuns.get(top.id)!);
    else onClose();
  };
  const capNote = batchCapNote(table);
  // D7 G12: Caution only where the cap changes what is KEPT. Rows the table
  // leaves out but both exports carry lose nothing (Information); failed rows
  // past the cap are in neither export, so that branch is Caution.
  const capLosesRows = table.failed > BATCH_TABLE_ROWS;

  // Dec21:S3a-8: count the rows this export can see, including failed attempts.
  const partialSweep = sweepSetup && (running || finished?.stopped || failure !== null)
    ? `Partial sweep (${running ? 'in progress' : 'stopped'}) — ${rows.length} of ${sweepSetup.planned} attempted` : undefined;
  const exportTable = async (ext: 'csv' | 'xlsx', makeBlob: () => Blob) => {
    const sequence = ++exportSequence.current.value;
    const receiveOutside = captureExportDownloadFallback();
    setExportError(null);
    setExportReceipt(null);
    try {
      await downloadBlob(makeBlob(), timedName(rocketName, 'batch', ext, new Date(), partialSweep ? '-partial' : ''),
        ext === 'csv' ? 'Comma-separated values' : 'Excel workbook', message => {
          if (dialogRef.current && sequence === exportSequence.current.value) setExportReceipt(message);
          else receiveOutside(message);
        });
    }
    catch (e) {
      if (sequence === exportSequence.current.value) setExportError(`Batch-table export failed: ${noteText(e instanceof Error ? e.message : String(e))}`);
    }
  };
  // Export ordering (the owner's spec): group by motor config — single-motor rows
  // first, then each mixed config — every group keeping the
  // accepted-then-apogee sort.
  const CONFIG_ORDER = ['single', 'mixed 2+2', 'mixed 3+3', 'mixed 4+2', 'mixed 2+2+2'];
  const configRank = (r: SimRun) => {
    const i = CONFIG_ORDER.indexOf(r.motorConfig ?? 'single');
    return i < 0 ? CONFIG_ORDER.length : i;
  };
  const exportRuns = (): SimRun[] => {
    const fingerprint = batchFingerprint.current;
    const runsOnly = sorted.flatMap(({ run }) => run
      ? [fingerprint ? { ...run, designFingerprint: fingerprint } : run] : []);
    if (!runsOnly.some((r) => r.motorConfig?.startsWith('mixed'))) return runsOnly;
    return [...runsOnly].sort((a, b) => configRank(a) - configRank(b));
  };
  const recordedChecks = personalMinimumOverrides(sweepSetup?.safetyLimits);
  const exportOptions = { recordedChecks, partialSweep };
  const csvBlob = () => {
    // BOM: unit headers can carry non-ASCII; Excel needs it to decode UTF-8.
    return new Blob(['﻿', runsToCsv(exportRuns(), prefs.units, railThreshold, provenance, exportOptions)], { type: 'text/csv' });
  };
  const xlsxBlob = () => {
    const all = exportRuns();
    const configs = [...new Set(all.filter(r => r.motorConfig?.startsWith('mixed')).map(batchMotorConfigLabel))];
    // Combination batches get one tab per config PLUS an everything tab.
    const sheets: Sheet[] = configs.length === 0
      ? [{ name: 'Batch', ...runsToTable(all, prefs.units, railThreshold, provenance, exportOptions) }]
      : [
        { name: 'All results', ...runsToTable(all, prefs.units, railThreshold, provenance, exportOptions) },
        ...(all.some(r => !r.motorConfig?.startsWith('mixed'))
          ? [{ name: SAME_MOTOR_CONFIG_LABEL, ...runsToTable(all.filter((r) => !r.motorConfig?.startsWith('mixed')), prefs.units, railThreshold, provenance, exportOptions) }] : []),
        ...configs.map((c) => ({
          name: `Mixed ${c.replace('mixed ', '')}`,
          ...runsToTable(all.filter((r) => batchMotorConfigLabel(r) === c), prefs.units, railThreshold, provenance, exportOptions),
        })),
      ];
    return new Blob([sheetsToXlsx(sheets) as BlobPart], { type: XLSX_MIME });
  };

  const velUi = (si: number | null) => (si === null ? undefined : siToUi('velocity', vel, si));
  const altUi = (si: number | null) => (si === null ? undefined : siToUi('altitude', alt, si));

  // Escape must NOT close a sweep that is running. The ✕ is disabled={running}
  // and the backdrop's close is guarded on the same ref below, but
  // useDialog's Escape handler is unconditional — so the one key a modal binds
  // by reflex unmounted this component mid-run, taking `rows` with it. Nothing
  // survives that: the ⬇ CSV and ⬇ XLSX buttons live inside this dialog, and
  // the rejected and errored rows — the point of the comparison — exist
  // nowhere else, since only ACCEPTED runs reach the history and only after
  // the loop finishes. A several-minute 226-motor sweep was one keystroke from
  // gone, and reopening starts from an empty table. Stop is the way out; it
  // keeps every row.
  //
  // Read through a ref, not the closure: useDialog installs its listener once
  // and calls through an onCloseRef it happens to refresh each render, which is
  // an implementation detail of that hook rather than a contract.
  const runningRef = useRef(running);
  runningRef.current = running;
  const dialogRef = useDialog(() => { if (!runningRef.current) close(); });
  // A press AND a release on the backdrop itself (useBackdropClose): a name
  // drag-selected in a finished results table and released past the card's
  // edge closed the dialog and threw the batch away (audit 2026-09-22).
  const backdrop = useBackdropClose(() => { if (!runningRef.current) close(); });

  // What the batch will actually fly — the same counts the meta line quotes.
  // The time-step caution multiplies by this: a fine step's cost is per
  // flight, and the launch panel's per-flight caution says nothing about a
  // candidate list turning 15 s of freeze into 20 minutes of it.
  const halvesCombination = clusterSplit ? batchSplitCombination(clusterSplit, {
    canIgnite: id => canIgnite(id, clusterSplit.tree, clusterSplit.mountGroups ? id : sel.id),
    skipMirrors: effectiveSkipMirrors,
  }) : null;
  const pairsCombination = pairSplit ? batchSplitCombination(pairSplit, {
    canIgnite: id => canIgnite(id, pairSplit.tree, pairSplit.mountGroups ? id : sel.id),
    skipMirrors: effectiveSkipMirrors,
  }) : null;
  const mixedTitle = (combination: NonNullable<typeof halvesCombination>, groups: string) =>
    `Fly ${groups}. ${combination.skipMirrors ? 'Fly one representative per symmetric class across the identical tubes.' : combination.ordered ? 'Fly every arrangement across the separate tubes.' : 'Fly each mix once because the groups share one cluster mount.'} With ${candidates.length} candidates, adds ${mixedComboCount(candidates.length, combination)} mixed flights. All-same loadouts use the separate single-pass box. Each group balances around its own centre; an off-centre cluster or ring can still push the rocket unevenly, so check the thrust balance warnings.`;
  const ticked = [
    ...(comboMode && halvesCombination ? [{ name: halvesName, ...halvesCombination }] : []),
    ...(pairMode && pairsCombination ? [{ name: PAIRS_NAME, ...pairsCombination }] : []),
  ];
  const mixedOnly = !effectiveIncludeSingles && ticked.length > 0;
  const totalFlights = batchFlightCount(candidates.length, ticked, effectiveIncludeSingles);
  const othersAuto = useMemo(() => motorMounts(tree).some(({ id }) => {
    if (id === undefined || targetIds.includes(id) || refusedMountIds?.includes(id)
      || !Object.hasOwn(assignedMotors, id) || assignedAutoDelays?.[id] !== true
      || knownUnlitIgnition(batchTargetIgnition(tree, assignedIgnitions, id).event, !hasIgnitionSourceStage(tree, id))) return false;
    const retained = Object.hasOwn(assignedMountMotors, id) ? assignedMountMotors[id] : undefined;
    return !retained || !fixedPluggedOnly(delayPolicy(mountedDelayEntry(retained)));
  }), [tree, targetIds, refusedMountIds, assignedMotors, assignedMountMotors, assignedAutoDelays, assignedIgnitions]);
  // How many of them search for their delay, by the sweep's own rule — with
  // the box unticked, still those of plugged-only motors on a design whose
  // recovery waits for the charge, and every flight while another mount's
  // motor is on Auto. The estimate prices them apart from the rest.
  const solverFlights = batchSolverFlights({
    candidates, groups: ticked, autoDelay: criteria.autoDelay, deploysOnCharge, includeSingles: effectiveIncludeSingles,
    targetsCanIgnite: firingCount > 0,
    othersAuto,
  });
  // How long that takes, and whether it is more than one sweep will fly. Past
  // BATCH_MAX_FLIGHTS the button is disabled and says why — refused, never
  // trimmed to fit.
  const pace: BatchPace = { flights: totalFlights, solverFlights, timeStepS: launch.timeStepS };
  const estimate = batchEstimate(pace);
  const sweepRefusal = batchRefusal({
    candidates: candidates.length, withoutOOP, modes: ticked, solverFlights, timeStepS: launch.timeStepS, includeSingles: effectiveIncludeSingles, myMotors: onlyMyMotors,
  });
  const refusal = startPendingReason ?? criteriaDraftError ?? apogeeError ?? sweepRefusal;

  // Disarm when the proposed sweep changes, even at the same flight count.
  // Include every runBatchSweep input, the criteria and count. Identity changes
  // invalidate confirmation during render, before any layout or passive effect.
  // A memo eviction can only disarm; returning to old settings cannot re-arm.
  const sweepIdentity = useMemo(() => ({
    totalFlights, candidates, criteria, mountId, allMatching, comboMode, pairMode, clusterSplit, pairSplit, includeSingles: effectiveIncludeSingles, skipMirrors: effectiveSkipMirrors, onlyMyMotors,
    tree, info, mounts, sel, assignedMountMotors, assignedMotors, assignedMotorIds,
    assignedIgnitions, assignedAutoDelays, weighed, retainedHardware, batchModel, launch, fingerprintDesign, rocketName,
  }), [
    totalFlights, candidates, criteria, mountId, allMatching, comboMode, pairMode, clusterSplit, pairSplit, effectiveIncludeSingles, effectiveSkipMirrors, onlyMyMotors,
    tree, info, mounts, sel, assignedMountMotors, assignedMotors, assignedMotorIds,
    assignedIgnitions, assignedAutoDelays, weighed, retainedHardware, batchModel, launch, fingerprintDesign, rocketName,
  ]);
  const [confirmedSweep, setConfirmedSweep] = useState<object | null>(null);
  const armed = batchConfirmationArmed(confirmedSweep, sweepIdentity, totalFlights, refusal);
  const runAnyway = totalFlights > BATCH_RUN_ANYWAY_ABOVE_FLIGHTS;
  /** The "Run a large batch?" dialog's warning, which describes it. */
  const confirmWarningId = useId();

  return (
    <>
    <div className="prefs-overlay" role="presentation" {...backdrop}>
      <div className="prefs-dialog panel motor-browser" role="dialog" aria-modal="true" aria-label="Batch simulate motors"
        ref={dialogRef} tabIndex={-1}
        onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
          <h2 style={{ flex: 1 }}>
            {hasEstimatedBore ? 'Batch simulate motors' : 'Batch simulate — every motor that fits'}
            {mixedOnly ? <span className="motor-db-meta"> · Next sweep: mixed flights only</span>
              : effectiveIncludeSingles && motorCount > 1 && <span className="motor-db-meta"> · Next sweep: each candidate installs ×{motorCount} {targets.length > 1 ? `in these ${targets.length} mounts` : 'on this mount'}; {firingCount} can fire</span>}
          </h2>
          <button className="file-btn" onClick={close} disabled={running}>✕ Close</button>
        </div>
        {nextSafetyDisclosure && <p className="motor-db-meta">{nextMinimums ? 'Your recorded flight limits' : 'Batch will be judged against your safety limits'}: {nextSafetyDisclosure}.</p>}
        {nextMinimums && <p className="motor-db-meta">{nextMinimums}</p>}
        {hasEstimatedBore && <p className="motor-db-meta">A target has an estimated bore. Only measured bores limit motor diameter. Check the physical fit before flying.</p>}

        <div className="motor-filter-block">
          <div className="motor-filter-row">
            <label className="motor-inline-label">
              <input type="checkbox" checked={onlyMyMotors} disabled={running} style={{ width: 'auto' }}
                onChange={e => setOnlyMyMotors(e.target.checked)} /> Fly only my motors
            </label>
            <button className="file-btn" aria-expanded={editMyMotors} onClick={() => setEditMyMotors(!editMyMotors)}>Edit my motors</button>
            {!editMyMotors && <span className="motor-db-meta">{ownedLabels.length ? `${ownedLabels.length} ${ownedLabels.length === 1 ? 'motor' : 'motors'}: ${ownedLabels.slice(0, 5).join(', ')}` : 'No motors selected'}{myMotors.length > 5 && `, … +${myMotors.length - 5} more`}</span>}
          </div>
          <div role="alert">
            {myMotorsUnsaved && <Note as="p" tier="caution">My motors changes could not be saved. They apply only while this Batch dialog stays open.</Note>}
          </div>
          <div className="sr-only" role="status"><span ref={myMotorStatus} /></div>
          {editMyMotors && <div aria-label="My motors" role="group">
            <label>Search my motors <input type="search" value={mySearch} onChange={e => setMySearch(e.target.value)} /></label>
            <button className="file-btn" disabled={running} onClick={() => setOwned([])}>Clear list</button>
            <div style={{ maxHeight: 240, overflowY: 'auto' }}>
              {editableMotors.map(({ motor: m, label, multiple }) => <label key={batchCandidateKey(m)} style={{ display: 'block' }}>
                <input type="checkbox" checked={ownsBatchMotor(myMotors, m)} disabled={running} style={{ width: 'auto' }}
                  onChange={() => setOwned(toggleBatchMotor(myMotors, m))} />
                {noteText(label)}
                {multiple && myMotors.includes(m.motorId) && ' (all sold delays selected)'} · Class {impulseLetter(m)} · {noticeQuantity('motorDimensions', m.diameter / 1000, prefs.units)} × {noticeQuantity('motorDimensions', m.length / 1000, prefs.units)}
              </label>)}
            </div>
          </div>}
          {onlyMyMotors && <Note as="p" tier="information">My motors supplies the candidates, including owned OOP motors. Maker, diameter, class and include OOP filters are disabled; your choices are kept.</Note>}
          {onlyMyMotors && owned.excluded.length > 0 && <Note as="p" tier="information">{owned.excluded.join('; ')}.</Note>}
          <fieldset disabled={running || onlyMyMotors} style={{ minWidth: 0, border: 0, padding: 0, margin: 0 }}>
          {/* The chips are TOGGLES, so they say so: aria-pressed for a screen
              reader, and a ✓ for anyone who cannot tell the on-state's border
              and text shade from the off one's — outside Daylight that shade is
              the only difference, and these filters persist, so a chip left on
              last week hides motors with nothing else to say why (audit
              2026-09-22). The ✓ is aria-hidden: aria-pressed already says it. */}
          <div className="motor-chip-row" role="group" aria-label="Manufacturers">
            <span className="motor-chip-caption">Makers</span>
            {manufacturers.map(({ abbrev, count }) => {
              const on = criteria.manufacturers.includes(abbrev);
              return (
                <button key={abbrev}
                  className={`series-chip ${on ? 'series-chip-on' : ''}`}
                  aria-pressed={on}
                  onClick={() => setCriteria({ ...criteria, manufacturers: toggle(criteria.manufacturers, abbrev) })}>
                  {on && <span aria-hidden="true">✓</span>}
                  {abbrev} <span className="motor-chip-count">{count}</span>
                </button>
              );
            })}
            {appliedMakers.length > 0 && (
              <button className="file-btn" onClick={event => {
                const chip = event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
                handoffFocus(event.currentTarget, chip);
                setCriteria({ ...criteria, manufacturers: [] });
              }}>all</button>
            )}
          </div>
          <div className="motor-chip-row" role="group" aria-label="Diameter classes">
            <span className="motor-chip-caption">Diameter</span>
            {fittingClasses.map((c) => {
              const on = criteria.classes.includes(c);
              return (
                <button key={c}
                  className={`series-chip ${on ? 'series-chip-on' : ''}`}
                  aria-pressed={on}
                  onClick={() => setCriteria({ ...criteria, classes: toggle(criteria.classes, c) })}>
                  {on && <span aria-hidden="true">✓</span>}
                  {classLabel(c)} mm
                </button>
              );
            })}
          </div>
          <div className="motor-chip-row" role="group" aria-label="Impulse classes">
            <span className="motor-chip-caption">Class</span>
            {impulseClasses.map(({ letter, count }) => {
              const on = criteria.impulse.includes(letter);
              return <button key={letter} className={`series-chip ${on ? 'series-chip-on' : ''}`} aria-pressed={on}
                onClick={() => setCriteria({ ...criteria, impulse: toggle(criteria.impulse, letter) })}>
                {on && <span aria-hidden="true">✓</span>}<ImpulseBadge letter={letter} /> <span className="motor-chip-count">{count}</span>
              </button>;
            })}
          </div>
          <div className="motor-filter-row">
            <button type="button" className="file-btn"
              disabled={criteria.manufacturers.length === 0 && criteria.classes.length === 0
                && criteria.impulse.length === 0 && criteria.includeOOP === DEFAULT_CRITERIA.includeOOP}
              onClick={event => {
                handoffFocus(event.currentTarget, includeOopFilter.current);
                setCriteria({ ...criteria, manufacturers: [], classes: [], impulse: [], includeOOP: DEFAULT_CRITERIA.includeOOP });
              }}>
              Clear filters
            </button>
          </div>
          </fieldset>
          {/* Explicit label targets keep clicks on the number, not its unit picker
              (audit 2026-10-11, S3a-g3). Each criteria box names ITSELF. A <label> with no `for` labels its
              first labelable descendant, and in the three with a unit that is
              the UnitChip <select>, not the number box — so min rod-exit, min
              apogee and max apogee were all announced as "—", their
              placeholder, and a value typed in the wrong one changes which
              motors pass (audit 2026-09-22). */}
          <div className="motor-filter-row" style={{ flexWrap: 'wrap' }}>
            <label className="motor-inline-label" htmlFor="batch-rod">
              Min rod-exit <UnitChip quantity="velocity" />
              <NumField id="batch-rod" value={velUi(criteria.minRodExit)} step={1} nullable placeholder="—"
                keepInvalidDraft onDraftInvalid={markInvalidDraft}
                max={siToUi('velocity', vel, MAX_CRITERIA_VELOCITY_MS)}
                ariaLabel={`Minimum rod-exit velocity (${vel})`}
                restore={{ value: criteria.minRodExit, apply: minRodExit => setCriteria({ ...criteria, minRodExit }) }}
                onCommit={(v) => setCriteria({ ...criteria, minRodExit: v === null ? null : uiToSi('velocity', vel, v) })} />
            </label>
            <label className="motor-inline-label" htmlFor="batch-thrust">
              Min thrust:weight
              <NumField id="batch-thrust" value={criteria.minThrustToWeight ?? undefined} step={0.5} nullable placeholder={'\u2014'}
                keepInvalidDraft onDraftInvalid={markInvalidDraft}
                onCommit={(v) => setCriteria({ ...criteria, minThrustToWeight: v })} />
            </label>
            <label className="motor-inline-label" htmlFor="batch-min">
              Apogee min <UnitChip quantity="altitude" />
              <NumField id="batch-min" value={altUi(criteria.minApogee)} step={10} nullable placeholder="—"
                keepInvalidDraft onDraftInvalid={markInvalidDraft}
                min={siToUi('altitude', alt, -MAX_EVENT_ALTITUDE_M)} max={siToUi('altitude', alt, MAX_EVENT_ALTITUDE_M)}
                ariaLabel={`Minimum apogee (${alt})`}
                invalid={apogeeError !== null} describedBy={apogeeError ? apogeeErrorId : undefined}
                validate={(v) => Number.isFinite(uiToSi('altitude', alt, v))}
                restore={{ value: { minApogee: criteria.minApogee, window: usableWindow.current }, apply: before => {
                  usableWindow.current = before.window;
                  setCriteria({ ...criteria, minApogee: before.minApogee });
                } }}
                onCommit={(v) => setCriteria({ ...criteria, minApogee: v === null ? null : uiToSi('altitude', alt, v) })} />
            </label>
            <label className="motor-inline-label" htmlFor="batch-max">
              max <UnitChip quantity="altitude" />
              <NumField id="batch-max" value={altUi(criteria.maxApogee)} step={10} nullable placeholder="—"
                keepInvalidDraft onDraftInvalid={markInvalidDraft}
                min={siToUi('altitude', alt, -MAX_EVENT_ALTITUDE_M)} max={siToUi('altitude', alt, MAX_EVENT_ALTITUDE_M)}
                ariaLabel={`Maximum apogee (${alt})`}
                invalid={apogeeError !== null} describedBy={apogeeError ? apogeeErrorId : undefined}
                validate={(v) => Number.isFinite(uiToSi('altitude', alt, v))}
                restore={{ value: { maxApogee: criteria.maxApogee, window: usableWindow.current }, apply: before => {
                  usableWindow.current = before.window;
                  setCriteria({ ...criteria, maxApogee: before.maxApogee });
                } }}
                onCommit={(v) => setCriteria({ ...criteria, maxApogee: v === null ? null : uiToSi('altitude', alt, v) })} />
            </label>
            <div id={apogeeErrorId} role="alert">
              {apogeeError && <Note as="p" tier="caution">{apogeeError}{(running || rows.length > 0) && ` Until then the results use the last window, ${windowInForce()}.`}</Note>}
              {criteriaDraftError && <Note as="p" tier="caution">{criteriaDraftError}</Note>}
            </div>
            <label className="motor-inline-label" title="Which physics model the batch flies. Auto is recommended: candidates often straddle Mach 1, and each motor gets the model its own flight calls for.">
              aero model
              <select value={batchModel} disabled={running}
                onChange={(e) => setBatchModel(e.target.value as typeof batchModel)}>
                <option value="auto">{aeroOptionLabel('auto', 'recommended')}</option>
                <option value="kbf">{aeroOptionLabel('kbf')}</option>
                <option value="eb">{aeroOptionLabel('eb')}</option>
                <option value="supersonic">{aeroOptionLabel('supersonic', 'all speeds')}</option>
                <option value="hybrid">{aeroOptionLabel('hybrid')}</option>
              </select>
            </label>
            {mounts.length > 1 && (
              <label className="motor-inline-label"
                title="Choose the candidate mount. Tick the matching-mounts box to sweep the other matching mounts too. Mounts refused at build time are left empty unless selected as targets.">
                mount
                <select value={mountId} disabled={running}
                  onChange={(e) => { setMountId(e.target.value); setTargetChoice(null); setComboMode(false); setPairMode(false); setIncludeSingles(true); }}>
                  {mounts.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </label>
            )}
            {matchingMounts.length > 1 && (
              <label className="motor-inline-label wrapping">
                <input type="checkbox" checked={allMatching && !ringOnly} disabled={running} style={{ width: 'auto' }}
                  onChange={e => { setTargetChoice({ tree, id: sel.id, settings: motorSettings, on: e.target.checked }); setComboMode(false); setPairMode(false); setIncludeSingles(true); }} />
                {disclosure.matchingLabel}
              </label>
            )}
            {ringSubset && <label className="motor-inline-label">
              <input type="checkbox" checked={ringOnly} disabled={running} style={{ width: 'auto' }}
                onChange={e => { setTargetChoice({ tree, id: sel.id, settings: motorSettings, on: e.target.checked, ring: e.target.checked }); setComboMode(false); setPairMode(false); setIncludeSingles(true); }} />
              Use only {ringSubset.length} ring mounts
            </label>}
            {clusterSplit && (
              <label className="motor-inline-label"
                title={mixedTitle(halvesCombination!, `two symmetric groups (${clusterSplit.groupSize}+${clusterSplit.groupSize})`)}>
                <input type="checkbox" checked={comboMode} disabled={running} style={{ width: 'auto' }}
                  onChange={(e) => setComboMode(e.target.checked)} />
                {halvesName}
              </label>
            )}
            {pairSplit && (
              <label className="motor-inline-label"
                title={mixedTitle(pairsCombination!, 'three opposite-tube pairs with up to three motor types (4+2 and 2+2+2)')}>
                <input type="checkbox" checked={pairMode} disabled={running} style={{ width: 'auto' }}
                  onChange={(e) => setPairMode(e.target.checked)} />
                {PAIRS_NAME}
              </label>
            )}
            {(selectableRingSplits.halves || selectableRingSplits.pairs) && <div>
              <label className="motor-inline-label">
                <input type="checkbox" checked={effectiveSkipMirrors} disabled={running || mirrorReason !== null}
                  aria-describedby="batch-mirror-condition" style={{ width: 'auto' }}
                  onChange={e => setSkipMirrors(e.target.checked)} />
                Skip mirror arrangements
              </label>
              <p id="batch-mirror-condition" className="motor-db-meta">
                {mirrorReason !== null ? `Unavailable: ${mirrorReason} ` : ''}
                Only four or six identical, equally spaced tubes with simultaneous launch ignition,
                symmetric uncanted fins, no asymmetric attachments and recovery independent of motor charges qualify.
                Mirrored layouts of identical tubes fly the same physics. The app flies one and lists the others as “same flight as”;
                their computed numbers can differ slightly from rounding (by millimetres in the app’s tests). Reflections and rotations are combined.
                The model has no per-motor thrust-offset torque. Skipped loadouts name their flown representative;
                their delay and optimum delay are not shown. Exports and saved-run comments keep that list.
                {effectiveSkipMirrors && comboMode && halvesCombination && ` ${halvesName} adds ${mixedComboCount(candidates.length, halvesCombination)} mixed flights.`}
                {effectiveSkipMirrors && pairMode && pairsCombination && ` ${PAIRS_NAME} adds ${mixedComboCount(candidates.length, pairsCombination)} mixed flights.`}
              </p>
            </div>}
            {(clusterSplit || pairSplit) && <label className="motor-inline-label"
              title="Fly each candidate as the same motor in every target position. Off excludes all-same loadouts: the same motor in every tube is not flown. Select a mixed configuration to fly with this off.">
              <input type="checkbox" checked={includeSingles} disabled={running} style={{ width: 'auto' }}
                onChange={e => setIncludeSingles(e.target.checked)} />
              Also fly each motor in every position
            </label>}
            <label className="motor-inline-label">
              <input type="checkbox" checked={criteria.autoDelay} disabled={running} style={{ width: 'auto' }}
                onChange={(e) => setCriteria({ ...criteria, autoDelay: e.target.checked })} />
              optimal delay per motor
            </label>
            <label className="motor-inline-label">
              <input ref={includeOopFilter} type="checkbox" checked={criteria.includeOOP} disabled={running || onlyMyMotors} style={{ width: 'auto' }}
                onChange={(e) => setCriteria({ ...criteria, includeOOP: e.target.checked })} />
              include OOP
            </label>
          </div>
        </div>

        {disclosure.text !== null && <Note as="p" tier={disclosure.matching || disclosure.targetUnlit || disclosure.hasOmissions ? 'caution' : 'information'}>Next sweep: {disclosure.text}</Note>}
        {!clusterSplit && !pairSplit && disclosure.mixedUnavailable
          && <Note as="p" tier="information">{disclosure.mixedUnavailable}</Note>}

        {guideNotes?.map(note => <Note as="p" key={note.text} tier={note.tier}>{note.text}</Note>)}
        <TimeStepCaution dt={totalFlights > 0 ? launch.timeStepS : undefined} flights={totalFlights} />

        {/* The two alerts below are ALWAYS MOUNTED (audit 2026-09-22): an
            alert inserted with its text already in place is announced
            unreliably. The dialog is a flex column with no gap, so an empty
            region takes no space. */}
        <div className="batch-confirm-alert" role="alert">
          {armed && !runAnyway && !running && (
            <p className="field-caution" style={{ margin: '6px 0 0' }}>
              <Icon name="zap" size={13} /> {batchConfirmWarning(totalFlights, estimate)}
            </p>
          )}
        </div>
        {/* On screen, not in a tooltip on the disabled button: a disabled
            button shows nothing when it is clicked (the 2026-09-01b report). */}
        <div className="batch-refused-alert" role="alert">
          {sweepRefusal && !running && (
            <Note as="p" tier="danger" className="field-caution batch-refused" style={{ margin: '6px 0 0' }}>
              <Icon name="zap" size={13} /> {sweepRefusal}
            </Note>
          )}
        </div>

        <div role="status">{!running && startPendingReason && <Note as="p" tier="information">{startPendingReason}</Note>}</div>
        <div className="sr-only" role="status"><span ref={candidateStatus} /></div>
        <div className="motor-load-row">
          <span style={{ flex: 1 }} className="motor-db-meta">
            {candidates.length} candidate motors
            {comboMode && clusterSplit
              && ` · +${mixedComboCount(candidates.length, halvesCombination!)} ${halvesName} combinations`}
            {pairMode && pairSplit
              && ` · +${mixedComboCount(candidates.length, pairsCombination!)} ${PAIRS_NAME} combinations`}
            {!onlyMyMotors && tooLongCount > 0 && ` · ${tooLongCount} excluded — over ${allMatching ? noteText(limitingMount.label) : 'this mount'}’s max motor length`}
            {!onlyMyMotors && tooWideCount > 0 && ` · ${tooWideCount} excluded — too wide for ${noteText(diameterMount.label)}`}
            {batchDelayProbeText(pace)}
            {progress && ` — simulating ${progress.done + 1}/${progress.total}: ${progress.current}`}
          </span>
          {rows.some((r) => r.run) && (
            <>
              <button className="file-btn" onClick={() => { void exportTable('csv', csvBlob); }}>⬇ CSV</button>
              <button className="file-btn" onClick={() => { void exportTable('xlsx', xlsxBlob); }}
                title="Excel workbook: typed cells (no date mangling), bold frozen header, filter">⬇ XLSX</button>
            </>
          )}
          {running ? (
            <button ref={stopButton} className="file-btn modal-danger"
              onClick={() => { abort.current?.abort(); }}>
              Stop
            </button>
          ) : (
            <div className="batch-launch-group">
            <button ref={simulateButton} aria-describedby={overrideSummary ? 'launch-override-batch' : undefined} className="launch-btn" style={{ width: 'auto', marginTop: 0, padding: '6px 16px' }}
              onClick={event => {
                // Past the cap there is nothing to start or to confirm.
                if (refusal) return;
                // Only the separate Run anyway action may authorize a large sweep.
                if ((runAnyway || !armed) && totalFlights > BATCH_CONFIRM_ABOVE_FLIGHTS) {
                  setConfirmedSweep(sweepIdentity);
                  return;
                }
                setConfirmedSweep(null);
                void start(event.currentTarget);
              }}
              disabled={candidates.length === 0 || refusal !== null}>
              <Icon name="rocket" /> {batchButtonLabel({
                candidates: candidates.length, totalFlights, confirming: armed && !runAnyway, estimate, includeSingles: effectiveIncludeSingles,
              })}
            </button>
            <LaunchOverrideWarning id="launch-override-batch" summary={overrideSummary} onShow={onShowOverride} />
            </div>
          )}
        </div>
        {exLibraryCaution && <Note as="p" tier={exLibraryCaution.tier}>{exLibraryCaution.text}</Note>}
        {/* Which row carries the weighed hardware, in words. v0.116's batch
            flew every candidate at catalogue weight and said nothing, so the
            weighed motor read higher here than on the design page. Three
            cases: the weighed motor is among these candidates (that row flies
            shifted), it is not (nothing here was weighed), or the weighed
            mount is not the one being swept (its hardware rides along on
            every flight through assignedMotors). */}
        {weighed && (() => {
          const delta = noticeQuantity('mass', weighed.deltaKg, prefs.units);
          const name = noteText(weighed.name ?? '') || 'the weighed motor';
          const mountLabel = noteText(mounts.find(m => m.id === weighed.mountId)?.label ?? 'another mount');
          const weighingSpec = (id: string) => {
            const ex = listedExMotors.get(id);
            return ex ? exToMotorSpec(ex, Infinity) : undefined;
          };
          const matched = candidates.find(e => isWeighedCandidate(e, weighed, weighingSpec(e.motorId)));
          const fliesMixed = splits.length > 0 && candidates.length > 1;
          const weighedMixed = matched && fliesMixed && splits.some(split =>
            split.mountGroups?.some(ids => mixedGroupUsesWeighing(matched, ids, weighed, weighingSpec(matched.motorId))));
          const text = targetIds.includes(weighed.mountId)
            ? (!matched
              ? `Weighed pad mass: ${name}, the motor it was weighed with, is not among these candidates, so every row flies at its catalogue weight.`
              : weighedMixed
                ? `Weighed pad mass: ${name} carries ${delta} of hardware when loaded in ${mountLabel}. Mixed flights use the weighing only when that motor is in the weighed tube.`
                : effectiveIncludeSingles
                  ? `Weighed pad mass: ${name} flies with ${delta} of hardware (adapter, retainer, closure), as on the design page — expect its apogee to read a little lower than another candidate of the same impulse. Every other candidate flies at its catalogue weight; only that motor was weighed.`
                    + (fliesMixed ? ' Only the all-same pass uses the weighing. Mixed flights use catalogue weights.' : '')
                  : `Weighed pad mass: No selected pass uses the weighing for ${name}. Any mixed flights use catalogue weights.`)
            : refusedMountIds?.includes(weighed.mountId)
              ? `Weighed pad mass: the build refused the motor on ${mountLabel}, so its ${delta} of weighed hardware is omitted.`
              : `Weighed pad mass: ${name} on ${mountLabel} keeps its ${delta} of hardware in every flight; the candidates on this mount fly at their catalogue weight.`;
          return <p className="comp-stats batch-weighed" style={{ margin: '4px 0 0' }}>Next sweep: {text}</p>;
        })()}
        <p className="comp-stats batch-flight-inputs" style={{ margin: '4px 0 0' }}>
          Comparing with Launch requires the same complete loadout, ignition, delay policies,
          aerodynamic model and launch inputs.
        </p>
        {/* What the sweep does with the design's nozzle exit diameter, said
            only when the design has one — every other design would read it as
            noise about a field it has never touched. Its own line, beside the
            weighed-mass note rather than folded into it: the two are separate
            facts and either can be present without the other. */}
        {hasNozzleResults && (
          <p className="comp-stats batch-nozzle" style={{ margin: '4px 0 0' }}>
            Rows marked · nozzle have a configured stage exit. Corrections apply only while motors on that stage produce thrust.
            An automatic stage exit is unavailable when a motor expected to ignite lacks usable exit data. It is also unavailable when no motors are expected to ignite on the stage.
          </p>
        )}
        {nozzleStages.map(stage => (
          <p key={stage.id} className="comp-stats batch-nozzle" style={{ margin: '4px 0 0' }}>
            {typedExitApplies(stage.exitDiameterM, false)
              ? <>Next sweep: Nozzle OFF (typed) under {noteText(stage.name)}. Nozzle effects are off for this stage in every row.</>
              : <>Next sweep: Typed nozzle exit under {noteText(stage.name)}.{nozzleMotorName
              ? ` This setting applies to rows that fly ${nozzleMotorName} on every target mount.`
              : matchingMixedNozzle
                ? ' No same-motor row can use this setting. A mixed row uses it if it matches the motor on every target mount.'
                : targetIds.some(id => assignedMotors[id])
                  ? ' This setting applies to no row because the target mounts do not all hold the same listed motor.'
                  : ' This setting applies only to rows that fly the motor loaded on every target mount, and none is loaded.'}</>}
          </p>
        ))}
        {includedMotor && (
          <p className="comp-stats batch-included-motor" style={{ margin: '4px 0 0' }}>
            Next sweep: {includedMotor}
          </p>
        )}
        {progress && (
          // role="progressbar" so the width-only bar is readable by assistive
          // tech at all: NVDA and JAWS report a progress bar's value as it
          // moves, which is the "is anything happening" signal a multi-minute
          // sweep otherwise gives only in pixels.
          <div className="batch-progress"
            role="progressbar"
            aria-label="Batch simulation progress"
            aria-valuemin={0}
            aria-valuemax={progress.total}
            aria-valuenow={progress.done}
            aria-valuetext={`${progress.done + 1} of ${progress.total}: ${progress.current}`}>
            <div className="batch-progress-fill" style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} />
          </div>
        )}
        {/* Always mounted, never conditional: a polite live region inserted
            into the DOM with its text already in place is unreliably announced,
            so the region has to exist before the first flight starts. */}
        <span className="sr-only" aria-live="polite">
          {(progress && batchProgressAnnouncement(progress.done, progress.total)) || ''}
        </span>

        {/* The run is over and the results are ready to download. Says it in
            words, with the counts, because the progress bar vanishing is not an
            announcement. `role="status"` so a screen reader hears it too — on
            a region ALWAYS MOUNTED, the line rendered into it (audit
            2026-09-30). It was a paragraph inserted with its text already in
            place, the pattern the progress region above says is announced
            unreliably, and this is the line a screen-reader user waits out a
            multi-minute sweep for. */}
        <div className="batch-status" role="status">
          {finished && !running && (
            <p className="comp-stats batch-finished" style={{ margin: '6px 0 0' }}>
              {batchSummary({
                total: finished.total,
                candidates: finished.candidates,
                planned: finished.planned,
                includeSingles: finished.includeSingles,
                stopped: finished.stopped,
                accepted: sorted.filter((r) => r.run && r.failed.length === 0).length,
                errors: sorted.filter((r) => !r.run).length,
                downloadable: sorted.some((r) => r.run),
              })}
            </p>
          )}
          {/* D7 G12: saved runs evicted or never saved is the batch's
              retention loss, so it is the Caution here — its own block, in
              this status region so it is still announced, leading with the
              loss rather than trailing the summary. */}
          {finished && !running && (finished.evicted > 0 || finished.unsaved > 0 || finished.storageRefused > 0) && (
            <Note as="p" tier="caution" className="comp-stats batch-retention" style={{ margin: '6px 0 0' }}>
              {finished.storageRefused > 0
                ? (finished.historyFailure === 'slots-full'
                  ? `All three run history recovery slots are occupied. The app could not save ${finished.storageRefused} accepted ${finished.storageRefused === 1 ? 'run' : 'runs'}.`
                  : `Browser storage refused the save for ${finished.storageRefused} accepted ${finished.storageRefused === 1 ? 'run' : 'runs'}.`)
                : runCapNote(finished.evicted, finished.unsaved)}
              {(finished.unsaved > 0 || finished.storageRefused > 0) && ' The CSV and XLSX above still carry every accepted run: download one before closing.'}
            </Note>
          )}
        </div>
        <div className="batch-export-alert" role="alert">
          {exportError && <Note tier="danger" as="p">{exportError}</Note>}
        </div>
        <div className="batch-export-receipt" role="status">
          {exportReceipt && <Note tier="caution" as="p">{exportReceipt}</Note>}
        </div>
        {/* ALWAYS MOUNTED, holding an always-mounted alert region (audit
            2026-09-22, MotorBrowser's motor-import-notes): an alert inserted
            with its text already in place is announced unreliably. Empty, its
            tier works out as information (capLosesRows implies capNote), so no
            tier label paints. */}
        <Note
          tier={failure && !running ? 'danger' : sorted.some(r => r.optimumForPlugged) || capLosesRows ? 'caution' : 'information'}
          className="batch-outcome-notes">
        <div className="batch-failed-alert" role="alert">
          {failure && !running && (
            <p className="comp-stats batch-failed stability-bad" style={{ margin: '6px 0 0' }}>
              {`The batch stopped before it finished: ${failure}`}
              {rows.some((r) => r.run) ? ' The rows it flew are below and still download.' : ''}
            </p>
          )}
        </div>

        {/* Unknown-policy plugged-only candidates can use a hypothetical charge
            under the legacy Batch rule (services/batchSweep.ts). */}
        {sorted.some((r) => r.optimumForPlugged) && (
          <p className="comp-stats batch-plugged" style={{ margin: '4px 0 0' }}>
            {'Hypothetical charge names the affected mount and delay: its motor is sold plugged and cannot supply that charge. '
              + 'For a kept motor, turn off Auto and select plugged on its motor card before rerunning Batch. '
              + 'For a candidate, untick optimal delay per motor. Set recovery to apogee or altitude so Batch can keep it plugged; '
              + 'recovery relying on that motor’s charge would not deploy.'}
          </p>
        )}
        {capNote && (
          <p className="comp-stats batch-cap" style={{ margin: '4px 0 0' }}>{capNote}</p>
        )}

        </Note>

        {sorted.length > 0 && <>
          {sweepSafetyDisclosure && <p className="motor-db-meta">{sweepMinimums ? 'Recorded flight limits' : 'Judged against your safety limits'}: {sweepSafetyDisclosure}.</p>}
          {sweepMinimums && <p className="motor-db-meta">{sweepMinimums}</p>}
          {sweepSetup && <h3>{running ? 'Sweep in progress' : finished?.stopped || failure ? 'Stopped sweep' : 'Completed sweep'} — targets: {sweepSetup.targetNames.join(', ')}</h3>}
          {rows.some(row => row.retainedWeighing)
            && <p className="motor-db-meta">The kept motor carries weighed hardware.</p>}
          <div ref={resultsRegion} className="motor-table-wrap" style={{ maxHeight: 320 }} tabIndex={0} role="region" aria-label="Batch simulation results">
            <table className="motor-table">
              <thead>
                <tr>
                  <th scope="col">Motor</th>
                  <th scope="col">Delay</th>
                  <th scope="col">Apogee (<UnitChip quantity="altitude" />)</th>
                  <th scope="col">Rod exit (<UnitChip quantity="velocity" />)</th>
                  <th scope="col">{railNeededHeader(sweepRailThreshold, vel, len, 'travel', railLabel(sweepRodLimit))}</th>
                  <th scope="col">{railNeededHeader(sweepRailThreshold, vel, len, 'rail', railLabel(sweepRodLimit))}</th>
                  <th scope="col">T:W</th>
                  <th scope="col">Opt. delay</th>
                  <th scope="col">Verdict (current criteria)</th>
                </tr>
              </thead>
              <tbody>
                {/* Keyed on the row's own identity (batchRowKey: configuration
                    plus the motor ids flown), never on its label or its sorted
                    position — see batchRowKey for what each of those broke. */}
                {table.shown.map(({ key, label, combo, run, exitM, error, failed, optimumForPlugged, weighed: rowWeighed, replacementEx, replacementWeighing, mirrors, bestSoldDelayMounts }) => {
                  const hasLoadout = validBatchMounts(run?.batchMounts);
                  const loadoutText = run && (hasLoadout || run.batchMounts === undefined) ? batchLoadoutText(run) : null;
                  // A row recorded without its loadout says so once, below, and never names the sentinel as a flight.
                  const loadout = loadoutText === LOADOUT_UNAVAILABLE ? null : loadoutText;
                  const loadoutUnavailable = !loadout && !hasLoadout;
                  const savedRun = run && savedRuns.get(run.id);
                  const stability = run ? runStabilityState(run) : null;
                  const ignitionWarning = run?.simWarnings?.find(w => flightWarningCode(w) === LATE_IGNITION_CODE);
                  const lateIgnition = ignitionWarning ? formatWarning(ignitionWarning) : undefined;
                  const available = run && withoutUnavailableSafetyComments(run);
                  const commentTypes = available && commentTypesOf(available);
                  const rowCautions = available ? commentsOf(available).filter(({ level }, i) => {
                    const type = commentTypes?.[i];
                    return level === 'caution' && (FLIGHT_SUMMARY_CAUTIONS.includes(type ?? '')
                      || type === 'opening-speed' || type === 'drogue-descent');
                  }) : [];
                  const hasDanger = run && runHasDanger(run);
                  const rowDangers = run && (hasDanger || failed.includes('danger')) ? batchDangerDetails(run, prefs.units, failed, stability) : [];
                  const litTargets = hasLoadout ? run!.batchMounts!.filter(m => m.role === 'candidate' && m.ignition === undefined).length
                    : sweepSetup?.targetIds.length ?? 0;
                  const includedStages = inactiveStagesDisclosure(run?.inactiveStagesFlown);
                  const rowRodLimit = effectiveSafetyLimits(run?.safetyLimits).minRodExitVelocity;
                  const rowRailThreshold = railThreshold ?? rowRodLimit;
                  const rowRailLabel = railLabel(rowRodLimit);
                  return (
                  <tr key={key} className={failed.length ? 'motor-row-long' : ''}>
                    <td>
                      {label}
                      {/* The one single-motor row that flew with the weighed hardware on. */}
                      {run && rowWeighed && <span className="motor-db-meta"> · weighed</span>}
                      {run && replacementEx && <span className="motor-db-meta"> · library replacement</span>}
                      {run && replacementWeighing && <Note as="div" tier="caution">
                        This library definition changed after the weighing. This row uses the motor file’s mass.
                      </Note>}
                      {run && batchNozzleMark(run, exitM)}
                      {loadout && loadout !== label && <div className="motor-db-meta">{loadout}</div>}
                      {loadoutUnavailable && <div className="motor-db-meta">Flown loadout unavailable</div>}
                      {mirrors?.map(mirror => <div className="motor-db-meta" key={mirror}>
                        {mirror} — {run ? <>same flight as {loadout ?? 'the representative above'}. Delay and optimum delay not shown.</>
                          : 'not flown; its representative failed.'}
                      </div>)}
                      {!running && savedRun && <button className="file-btn"
                        aria-label={`Open ${noteText(label)}${loadout && loadout !== label ? ` · ${loadout}` : ''} in Results`}
                        onClick={() => openRun(savedRun)}>Open</button>}
                      {!running && run && !savedRun && <div className="motor-db-meta">Unsaved</div>}
                    </td>
                    <td>{batchDelayCell(run, optimumForPlugged)}
                      {!!bestSoldDelayMounts?.length && <div className="motor-db-meta">
                        Best sold delay{(combo || bestSoldDelayMounts.length < litTargets) && `: ${bestSoldDelayMounts.map(noteText).join(', ')}`}
                      </div>}
                    </td>
                    <td>{run ? fmtSi('altitude', alt, run.maxAltitude) : '\u2014'}
                      {run && mainFlightStoppedClimbing(run) && <div className="motor-db-meta">highest recorded</div>}
                    </td>
                    <td>{run?.rodExitVelocity != null ? fmtSi('velocity', vel, run.rodExitVelocity) : '—'}</td>
                    <td>{run && !run.importedSummary ? railNeededCell(run.railProfile, rowRailThreshold, len, 'travel', rowRailLabel) : ''}</td>
                    <td>{run && !run.importedSummary ? railNeededCell(run.railProfile, rowRailThreshold, len, 'rail', rowRailLabel) : ''}</td>
                    <td>{run?.thrustToWeightAtRod != null ? run.thrustToWeightAtRod.toFixed(1) : '—'}</td>
                    <td>{run ? candidateDelayText(run, 'rawOptimum', v => `${v.toFixed(1)}s`)
                      ?? (run.optimumDelayS != null && Number.isFinite(run.optimumDelayS) ? `${run.optimumDelayS.toFixed(1)}s` : '—') : '—'}</td>
                    <td className={failed.length ? 'stability-bad' : stability ? STABILITY_CLASS[stability] : 'stability-good'}>
                      {!run ? `error: ${error?.trim() || 'No failure details were reported.'}`
                        : failed.includes('danger') ? `⚠ ${failed.join(', ')}` : failed.length ? `✗ ${failed.join(', ')}` : '✓ accepted'}
                      {hasDanger && !failed.includes('danger') && <span className="stability-bad"> · ⚠ danger</span>}
                      {stability && stability !== 'ok'
                        && <span className={STABILITY_CLASS[stability]}> · {STABILITY_GLYPH[stability]} {STABILITY_WORD[stability]}</span>}
                      <ThrustBalanceMark warnings={run?.simWarnings ?? []} />
                      <MotorFitMark warnings={run?.simWarnings ?? []} units={prefs.units} />
                      {lateIgnition && <Note as="p" tier="danger">{lateIgnition.label}. {lateIgnition.detail}</Note>}
                      {rowCautions.map(({ text }) => <Note key={text} as="p" tier="caution">{text}</Note>)}
                      {includedStages && <div className="motor-db-meta">{includedStages}</div>}
                      {run?.simWarnings?.filter(w => w.key === 'PLUGGED_CHARGE_MISSING').map(w =>
                        <Note key={w.key} as="p" tier="caution">{w.message}</Note>)}
                      {run?.pluggedChargeConsequences?.map((text, i) => <Note key={i} as="p" tier="danger">{text}</Note>)}
                      {rowDangers.map(({ label, text }) => label ? <details key={text}>
                        <summary>{label}</summary>
                        <p>{text}</p>
                      </details> : <p key={text}>{text}</p>)}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {!running && <p className="comp-stats">Open is available for rows saved when the sweep ended. Changing criteria updates verdicts.</p>}
        </>}
      </div>
    </div>
    {armed && runAnyway && !running && (
      // The warning is the dialog's description, read with its name when it
      // opens and takes focus, rather than an alert of its own inside it
      // (owner ruling, row 113 (c)).
      <Modal label="Run a large batch?" describedBy={confirmWarningId} onClose={() => setConfirmedSweep(null)}>
        <h2>Run a large batch?</h2>
        <p id={confirmWarningId}>{batchConfirmWarning(totalFlights, estimate)}</p>
        <div className="modal-actions">
          <button className="file-btn" onClick={() => setConfirmedSweep(null)}>Cancel</button>
          <div className="batch-launch-group">
          <button aria-describedby={overrideSummary ? 'launch-override-batch-confirm' : undefined} className="file-btn file-btn-primary" onClick={event => {
            setConfirmedSweep(null);
            void start(event.currentTarget);
          }}>Run anyway</button>
          <LaunchOverrideWarning id="launch-override-batch-confirm" summary={overrideSummary} onShow={onShowOverride} />
          </div>
        </div>
      </Modal>
    )}
    </>
  );
}
