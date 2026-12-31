import { MAX_MACH_ALT_ROWS } from './machAltLimits.js';
import { captureStageMass } from './stageMassOverrides.js';
import { importedEjectionDelay } from './ejectionDelay.js';
import { tooWideExitNote } from './exitWidth.js';
import { noteField } from './noteField.js';
import { carryFlags, cautionNote, isStringNoteArray, noteFlags } from './importNotes.js';
import { validStatedGuides } from './statedGuides.js';
import { restoredWarnings } from './storedWarnings.js';
import { boundedOrkRunId } from './orkSummaryRunId.js';
import { validConfigId } from './configSnapshot.js';
import { isAeroModel, validHybridBand, type AeroProvenance } from './aeroProvenance.js';
import { sanitizeDesignProvenance } from './designProvenance.js';
import { sanitizeDocumentExpressions } from './documentExpressions.js';
import { sanitizeDocumentMaterials } from './documentMaterials.js';
import type { ComponentNode, MotorSpec } from '@online-openrocket/engine';
import { DEFAULT_CONDITIONS, flownMaxFlightTimeS, GEODETIC_METHODS, PANEL_TIME_STEP_CEILING_S, PANEL_TIME_STEP_FLOOR_S, validStoredLaunchNumber, type LaunchConditions } from './launchConditions.js';
import type { FlightTree, FlightOverrides, MountMotor, SavedConfig } from '../model/design.js';
import { savedConfigLabel } from '../model/design.js';
import { shortHash, type MotorMeta } from './simReport.js';
import { APP_VERSION } from '../version.js';
import { boundedWindProfileSource, fmtStepS, MIN_IMPORTED_TIME_STEP_S, oversizedTimeStepText, validCdx1SourceEngine, validDesktopPrediction, type MeasuredFigures, type OrkMotorRef } from './orkFile.js';
import { noticeEqual } from '../prefs/units.js';
import { validWeatherSnapshot, type WeatherSnapshot } from './weatherSnapshot.js';
import { validWindLevels } from './windProfile.js';
import { lookupTable } from './xmlUtil.js';
import type { ImportedSummaryDocument } from './orkFlightData.js';
import { validDesignFileRef, type DesignFileRef } from './designFileName.js';
import { validLossySaveMark, type LossySaveMark } from './lossySave.js';
import { designFingerprint, previousDesignFingerprint } from './dirtyState.js';
import { sanitizeSessionFlightLayers } from './sessionFlightLayers.js';
import { boundedNozzleDiameter } from '../tree/nozzles.js';
import { knownExMotorFields, repairFlightSnapshot, massesDoNotRise, validExMotor, validStoredExDefinition, motorWithinRepresentabilityLimits } from './exMotors.js';
import { MAX_DIMENSION_M, MAX_STATED_MASS_KG } from '../tree/schema.js';
import { repairTreeShape } from '../tree/treeModel.js';
import { applyCatalogueCurveChoice, MAX_MOTOR_THRUST_N, storedCurveScaleMatches, validMotorThrusts, type RepairedMotorSpec } from './thrustcurve.js';
import { labelCatalogue } from './motorLabels.js';
import { CURVE_IMPULSE_POLICY } from './curveImpulsePolicy.mjs';
import { autoDelayHardwareKey, verifiedAutosaveDelays } from './autosaveBackup.js';
import type { CatalogueChange } from './motorDb.js';
import { STATED_STAGE_FIGURES, statedFiguresOf } from './statedLaunchWeight.js';

/**
 * Session autosave: the whole working state (design tree, selected motor,
 * mount, launch conditions) persists to localStorage so closing the tab or a
 * browser crash never loses work. Restored on startup; "New" overwrites it
 * (that's the user's explicit intent, and it warns first).
 */

const KEY = 'online-openrocket.session.v1';
const DEBOUNCE_MS = 400;

export interface SessionState {
  /** The opened file's original summaries; never reconstructed from history. */
  importedDocument?: ImportedSummaryDocument;
  tree: FlightTree;
  /** Browser-local identity for saved warning acknowledgements. */
  warningAckDesignId?: string;
  warningAckReservedNodeId?: string;
  configLayers?: 1;
  detachedOverrides?: FlightOverrides;
  /** Transient load notes when the stored root could not be restored. */
  treeRestoreNotes?: string[];
  /** Per-mount motors (v0.009+). */
  mountMotors?: Record<string, MountMotor>;
  /** The starter motor was still loading when this snapshot was taken. */
  pendingStarterMountId?: string;
  /** Pending catalogue notices for the loadouts in this autosave. */
  catalogueNotices?: { configId: string | null; mountId: string; changes: CatalogueChange[] }[];
  /** Legacy single-motor fields (pre-v0.009 sessions) — migrated on load. */
  motorLabel?: string;
  motor?: MotorSpec;
  motorMeta?: MotorMeta;
  mountId?: string | null;
  /** The file's flight configurations as ready-to-apply presets (Stage B, v0.050+). */
  savedConfigs?: SavedConfig[];
  /** Configuration nozzle maps distinguish persistent zero from automatic null. */
  nozzleModeVersion?: 1;
  /**
   * Written by every autosave from v0.160 on: the session's configurations are
   * as the importer kept them, so restore must not drop a dry placeholder again.
   * Not appVersion — that records the build that PARSED the design and survives
   * restores, so a design first opened before v0.160 would keep its old stamp.
   */
  emptyConfigVersion?: 1;
  /** Current autosaves preserve file-motor provenance; missing mount ids are not legacy file choices. */
  fileMotorProvenanceVersion?: 1;
  /** Autosaves created after catalogue impulse scaling already hold the flown samples. */
  curveImpulsePolicyVersion?: number;
  /** Written by every autosave from v0.272 on: staging delays of a .CDX1 are read as RASAero counts them, or the design was named once. */
  cdx1StagingVersion?: 1;
  /** Saved design marks include writable unresolved references in the working set. */
  workingRefsMarkVersion?: 1;
  /** One-shot time-step migration, independent of the parsing build stamp. */
  timeStepMigrationVersion?: 1;
  /** Which preset the working motor set came from; null/absent = custom/none. */
  activeConfigId?: string | null;
  /**
   * The working set's unmatched motor references — the motors the file named
   * that nothing could load — keyed by mount id (audit 2026-09-22). A
   * configuration-less import (.rkt, or a .CDX1 with no simulation) had no
   * other copy, so a reload lost them and Save wrote those mounts empty.
   * Absent on a session written before; App then seeds them from the active
   * configuration (configSync.restoreUnmatchedRefs).
   */
  unmatchedRefs?: Record<string, OrkMotorRef>;
  /**
   * What a Save would write for each Auto mount's delay: the rounded optimum
   * of the newest complete flight that still describes the design, by
   * configuration id ('' for none) and mount id (orkFlightData.flownAutoDelays).
   * Kept for the crash-recovery .ork alone (services/autosaveBackup.ts), which
   * wrote the provisional delay instead (audit 2026-09-30, item 23): the runs
   * are judged against the build and the model, and a crash leaves neither,
   * so App stores the answer rather than the crash path asking again. App can
   * also use the table while a catalogue lookup prevents fresh qualification.
   * Written only while there is one, and dropped on load unless it is a table of delays.
   */
  flownAutoDelays?: Record<string, Record<string, number>>;
  flownAutoDelayHardwareKey?: string;
  /** Effective model for a table written with one model. Absent on older autosaves. */
  flownAutoDelayModel?: AeroProvenance;
  /** Pending lookup table's effective models by configuration id. Missing rows have unknown provenance. */
  flownAutoDelayModels?: Record<string, AeroProvenance>;
  /** Prevents old filter preferences from returning after a mount is cleared. */
  motorLengthLimitsMigrated?: boolean;
  /** Legacy per-STAGE max motor length keyed by stage node id (SI m); null/absent = no limit. */
  maxMotorLengthByStage?: Record<string, number | null>;
  /** Legacy universal max motor length (pre-v0.015) — migrated onto every stage on load. */
  maxMotorLengthM?: number | null;
  launch: LaunchConditions;
  /**
   * Set by loadSession when it raised a pre-v0.071 session's inherited time
   * step to the default. Transient — never written back — so the app can say
   * once why the number changed.
   */
  timeStepWasClamped?: boolean;
  /**
   * The step the clamp above replaced. Transient like the flag, and for the
   * same reason: the clamp overwrites `launch.timeStepS` in place, so by the
   * time the notice renders this is the only copy of the number left anywhere
   * — panel, session and autosave all hold the default within ~400 ms. A
   * notice that offers the old step back has to be able to name it.
   */
  timeStepClampedFromS?: number;
  /**
   * What the user weighed and balanced (SI, airframe only — motor out), for
   * the Design tab's "Measured mass & CG" box (v0.061). Kept here rather than
   * in the .ork so the file format is untouched; the ballast it produces IS in
   * the file, as an ordinary mass component.
   *
   * The weighed PAD mass (motor in) is NOT here from v0.118 on. v0.116 and
   * v0.117 stored it beside the two figures as `padMassKg`, but it is a
   * measurement of one rocket with one motor set in, so it now rides on the
   * primary mount's `MountMotor` record — `mountMotors` and every
   * `savedConfigs[].motors` are stringified whole, so it persists with no
   * schema change and switches with its configuration. A session written by
   * those two versions still carries the key here at runtime; App's restore
   * moves it onto the record (keyed `legacy`, checked against the loaded
   * motor before it is applied) and strips it from this object. Only the
   * WEIGHT is ever stored, never the hardware delta the app derives from it
   * (services/hardwareMass.ts).
   */
  measured?: MeasuredFigures;
  /**
   * Where the applied weather came from (weather build, step 3) — the strip,
   * each field's "forecast" line, Undo and (step 4) the gust estimate read it,
   * so it has to survive a reload. PROVENANCE, not design: it is outside the
   * design fingerprint (`dirtyState.ts`), and written only while there is one,
   * so a session from before the feature round-trips unchanged. A malformed
   * record is dropped on load (`validWeatherSnapshot`); what it describes
   * lives in `launch` and flies either way.
   */
  weather?: WeatherSnapshot | null;
  /**
   * An opened .CDX1's Mach-Alt conditions table ([Mach, altitude m] rows), the
   * Drag analysis "File Mach-Alt table" option and what Save .CDX1 writes back
   * (K10–K11, board Tier 2). It lived in React state only, so a reload lost it.
   * Not design: outside the fingerprint, written only while there is one, and
   * dropped on load when malformed (`validMachAltTable`).
   */
  fileMachAlt?: [number, number][];
  /** The opened or last saved design file's name, format and provenance. */
  designFile?: DesignFileRef;
  lossySaved?: LossySaveMark;
  /**
   * The design fingerprint as of the last save or import (v0.091+) — what is
   * on disk. Compared against the live design to decide whether opening
   * another file would discard work. See services/dirtyState.ts.
   *
   * ABSENT MEANS DIRTY, deliberately: a session written by an older build
   * cannot prove it was ever saved, and the safe reading of "I do not know" is
   * to ask rather than to discard. Same convention as the absent `appVersion`
   * above.
   */
  savedMark?: string;
  /** Active motor delays and result ids written by the .ork save that set savedMark. */
  savedOrkFlight?: {
    delays: Record<string, number>;
    runIds: Record<string, string>;
  };
  /** Design fingerprint after a link motor committed; flights do not change it. */
  motorLinkMark?: string;
  /**
   * Has a flight been run since that mark? Flying does not change the design,
   * so no fingerprint can see it — but the owner asked for it to count, and
   * both desktop OR and RockSim treat a flown sim as work worth keeping.
   */
  flownSinceSave?: boolean;
  /**
   * APP_VERSION of the build that wrote this session (v0.063+). What is stored
   * here is the PARSED design, not the .ork bytes, so a fix to the importer
   * never reaches a design that is already open: it is re-read from
   * localStorage, not re-imported. A tester hit exactly that — his build read
   * the stage override his file states, and he still saw the pre-fix numbers,
   * 8.9 % heavy with the CG 31 mm aft, because his autosave predated the fix.
   * Absent on sessions written before stamping existed, which is itself the
   * signal that they are old.
   */
  appVersion?: string;
  /**
   * Which write this is — a hash of everything else in the payload (but
   * `over` and `savedAt`), written FIRST so a tab can read it without parsing
   * the design (see `stampOf`). Absent on sessions written before audit
   * 2026-09-22. Never written by a caller: writeNow computes it.
   */
  stamp?: string;
  /**
   * On a "Keep this tab's design" write only: the stamp of the other tab's
   * write it replaced, so that tab can tell its own design was just
   * overwritten (see `watchOtherTabs`). Right after `stamp`, outside it.
   */
  over?: string;
  /** Last-save timestamp (ms epoch) — shown on restore. */
  savedAt: number;
}

/**
 * Was this session written by some build other than the running one? If so the
 * design in it was parsed by a different importer, and any import fix since
 * then has not been applied to it. The cure is to re-open the original file;
 * the caller says so rather than silently trusting the stored tree.
 */
export function sessionPredatesThisBuild(s: SessionState): boolean {
  return s.appVersion !== APP_VERSION;
}

/** The release that made the time step a visible Launch-panel field. */
const TIME_STEP_FIELD_VERSION = '0.071';

/**
 * Is version `a` strictly earlier than `b`? Versions here follow the beta
 * scheme in version.ts — '0.NNN', until a production '1.0.0' resets it — so
 * compare numeric dot-segments, not strings: '0.100' vs '0.071' happens to
 * sort right lexically only because NNN is zero-padded today — an unpadded
 * '0.71' vs '0.100' would sort backwards, as would '9.0' vs a future
 * '10.0'. Absent or unparsable counts as earlier than everything: a
 * session that cannot say which build wrote it predates whatever field is
 * being asked about, and migrating is the safe direction for one that old.
 */
export function versionEarlierThan(a: string | undefined, b: string): boolean {
  if (typeof a !== 'string' || a === '') return true;
  const as = a.split('.').map(Number);
  if (as.some((n) => !Number.isFinite(n))) return true;
  const bs = b.split('.').map(Number);
  for (let i = 0; i < Math.max(as.length, bs.length); i++) {
    const av = as[i] ?? 0;
    const bv = bs[i] ?? 0;
    if (av !== bv) return av < bv;
  }
  return false;
}

/**
 * Was this session written before the Time step field existed (v0.071)? Only
 * such a session can be carrying a fine step it inherited invisibly from a
 * design file; from v0.071 on the step is on screen and any sub-default value
 * is the user's own entry. Deliberately NOT sessionPredatesThisBuild(): that
 * is true after EVERY release, and this app releases near daily — gating the
 * clamp on it would re-clamp a deliberately chosen step on each upgrade,
 * forever, with a notice blaming a design file that had nothing to do with it.
 */
function sessionPredatesTimeStepField(s: SessionState): boolean {
  return versionEarlierThan(s.appVersion, TIME_STEP_FIELD_VERSION);
}

/*
 * ONE SLOT, SEVERAL TABS (audit 2026-09-22).
 *
 * The autosave is a single localStorage key and every open tab writes it, so
 * the last tab to write won: tab B holds an hour of unsaved work, one Launch
 * in tab A (which re-writes its session) replaced the slot, both tabs closed,
 * and B's work was gone — the session is the ONLY copy of unsaved work.
 *
 * So a tab reads the slot before it writes. Each payload opens with a stamp, a
 * hash of everything in it but the timestamp, and a tab remembers the stamp it
 * last loaded or wrote. The slot is this tab's to overwrite when it is empty,
 * when it still holds what this tab last saw, or when it already holds what
 * this tab is about to write. Anything else was written by another tab since,
 * and is not overwritten: the write is held, and `sessionConflicted()` goes
 * true until the user chooses (`takeOverSession`, or a reload to adopt the
 * other tab's design).
 *
 * A CONTENT stamp rather than a per-tab id, deliberately: a second tab that
 * opens the same design re-writes it on mount byte for byte, and an id would
 * make that alone a "conflict" for the first tab. A single tab can never trip
 * this — the slot always holds its own last write.
 *
 * THE OTHER TAB MAY BE IDLE. The check above protects a tab only when it next
 * writes. "Keep this tab's design" overwrites another tab's write on purpose,
 * and that tab — idle, its work already in the slot — never wrote again, so
 * nothing told it: its close gave no prompt and its design was gone (audit
 * 2026-09-22, from review). So a takeover names the stamp it replaced (`over`),
 * and a tab that hears through the `storage` event that its OWN last write was
 * the one replaced raises the same conflict, holding that write
 * (`watchOtherTabs`). Only a takeover does this: an ordinary write lands only
 * on what its writer had seen, so the design it replaces is one that writer
 * started from — the other tab is stale, not losing work, and stopping its
 * close to say so would be a nag.
 */
const STAMP_PREFIX = '{"stamp":"';
const OVER_FIELD = '"over":"';

/**
 * The stamp heading a stored payload, read without parsing the design: null =
 * no session stored, '' = a session written before stamps (or by something
 * else), which matches nothing a tab of this build writes.
 */
function stampOf(raw: string | null): string | null {
  if (raw === null) return null;
  if (!raw.startsWith(STAMP_PREFIX)) return '';
  const end = raw.indexOf('"', STAMP_PREFIX.length);
  return end === -1 ? '' : raw.slice(STAMP_PREFIX.length, end);
}

/** The stamp a takeover write names as the one it replaced, or null for any other payload. */
function overOf(raw: string | null): string | null {
  if (raw === null) return null;
  const stamp = stampOf(raw);
  if (!stamp) return null;
  const at = STAMP_PREFIX.length + stamp.length + 2; // past the stamp's closing `",`
  if (!raw.startsWith(OVER_FIELD, at)) return null;
  const end = raw.indexOf('"', at + OVER_FIELD.length);
  return end === -1 ? null : raw.slice(at + OVER_FIELD.length, end);
}

/**
 * The stamp of the payload this tab last read (loadSession) or wrote.
 * undefined until the first of those: a tab that never loaded has no baseline,
 * and takes the slot as it finds it.
 */
let seenStamp: string | null | undefined;

let conflicted = false;
const conflictListeners = new Set<(conflicted: boolean) => void>();

/** True while another tab's autosave holds the slot and this tab's writes are held back. */
export function sessionConflicted(): boolean {
  return conflicted;
}

/** Notified on each edge into and out of a conflict. Returns an unsubscribe. */
export function onSessionConflictChange(fn: (conflicted: boolean) => void): () => void {
  conflictListeners.add(fn);
  return () => { conflictListeners.delete(fn); };
}

function setConflicted(next: boolean): void {
  if (next === conflicted) return;
  conflicted = next;
  for (const fn of conflictListeners) fn(next);
}

const isTable = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * A stored `flownAutoDelays`, or undefined when there is no table of delays in
 * it. A configuration whose entries are not all delays (finite, ≥ 0) is left
 * out whole — one run flew all of them — so the crash file writes that
 * configuration's provisional delays, as a Save with no flight does.
 * Prototype-free tables: the configuration ids are file-sourced.
 */
function validFlownAutoDelays(v: unknown): Record<string, Record<string, number>> | undefined {
  if (!isTable(v)) return undefined;
  const out = lookupTable<Record<string, number>>({});
  for (const [configId, delays] of Object.entries(v)) {
    if (!validConfigId(configId) || !isTable(delays)) continue;
    const entries = Object.entries(delays);
    if (entries.length > 0 && entries.every(([, d]) => typeof d === 'number' && Number.isFinite(d) && d >= 0)) {
      out[configId] = lookupTable(Object.fromEntries(entries) as Record<string, number>);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The launch keys this build reads; any other is a newer build's, kept when it can be keyed. */
const LAUNCH_KEYS: ReadonlySet<string> = new Set(['launchRodLengthM', 'launchGuideAllowance', 'launchRodAngleDeg',
  'launchRodAimDeg', 'windAverage', 'windStdDev', 'launchAltitudeM', 'temperatureC', 'pressureHPa', 'latitudeDeg',
  'longitudeDeg', 'geodeticMethod', 'timeStepS', 'maxFlightTimeS', 'windLevels', 'windProfileSource', 'cdx1PressureConversion']);
const REQUIRED_LAUNCH_NUMBERS = ['launchRodLengthM', 'launchRodAngleDeg', 'windAverage', 'windStdDev',
  'launchAltitudeM', 'latitudeDeg'] as const;
const finiteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Repair a stored launch table IN PLACE, so a valid one stays the same object;
 * true when anything changed. Save writes these fields raw into the file and
 * the run history keys on them (simReport.conditionsKeyOf), so a value of the
 * wrong type wrote `undefined` or unescaped markup, or threw. No absent key is
 * added but the six required numbers: conditionsKeyOf writes `temperatureC=`
 * for a null and nothing for an absent key, so an added null would re-key
 * every stored run. The time step and winds aloft are screened after this.
 */
function repairStoredLaunch(l: Record<string, unknown>): boolean {
  let repaired = false;
  for (const key of REQUIRED_LAUNCH_NUMBERS) {
    if (!validStoredLaunchNumber(key, l[key])) { l[key] = DEFAULT_CONDITIONS[key]; repaired = true; }
  }
  for (const key of ['temperatureC', 'pressureHPa', 'longitudeDeg']) {
    if (key in l && l[key] !== null && !validStoredLaunchNumber(key, l[key])) { l[key] = null; repaired = true; }
  }
  const drop = (key: string, ok: (v: unknown) => boolean) => {
    if (key in l && !ok(l[key])) { delete l[key]; repaired = true; }
  };
  drop('launchRodAimDeg', v => validStoredLaunchNumber('launchRodAimDeg', v));
  drop('maxFlightTimeS', finiteNumber);
  if (finiteNumber(l['maxFlightTimeS'])) {
    const bounded = flownMaxFlightTimeS({ maxFlightTimeS: l['maxFlightTimeS'] });
    if (bounded !== l['maxFlightTimeS']) { l['maxFlightTimeS'] = bounded; repaired = true; }
  }
  drop('launchGuideAllowance', v => typeof v === 'boolean');
  drop('geodeticMethod', v => GEODETIC_METHODS.some(m => m.value === v));
  drop('cdx1PressureConversion', v => isTable(v)
    && validStoredLaunchNumber('pressureHPa', v['pressureHPa'])
    && validStoredLaunchNumber('launchAltitudeM', v['launchAltitudeM']) && v['launchAltitudeM'] > 0);
  // A newer build's key is hashed as stored; one String() cannot print is not.
  for (const key of Object.keys(l)) {
    if (!LAUNCH_KEYS.has(key)) drop(key, v => v === null || ['string', 'number', 'boolean'].includes(typeof v));
  }
  return repaired;
}

/**
 * The fields of a stored stage-mass snapshot (stageMassOverrides.StageMassOverride)
 * and the type each must have. Save writes an inactive configuration's snapshot
 * as stored (orkFile, `<stagemassconfiguration>`) and escapes the motor name.
 */
const STAGE_MASS_FIELDS: Record<string, (v: unknown) => boolean> = {
  overrideMass: finiteNumber,
  overrideCGX: finiteNumber,
  overrideSubcomponentsMass: v => typeof v === 'boolean',
  overrideSubcomponentsCG: v => typeof v === 'boolean',
  overrideIncludesMotor: v => typeof v === 'string',
  [STATED_STAGE_FIGURES]: v => statedFiguresOf({ type: 'stage', [STATED_STAGE_FIGURES]: v } as ComponentNode) !== null,
};

/**
 * Repair one configuration's stored stage-mass snapshots; true when anything
 * changed. A snapshot that is not a table becomes `{}`, which still owns the
 * stage and clears its overrides when the configuration is applied, as a
 * snapshot whose every field was unreadable does. A bad field is deleted in
 * place, so a valid map stays the same object.
 */
/** Which repairs a saved configuration's stage snapshots needed: unreadable values cleared, oversized ones reduced. */
function repairStageMassOverrides(cfg: SavedConfig): { cleared: boolean; reduced: boolean; raised: boolean } {
  const map = cfg.stageMassOverrides;
  if (!map) return { cleared: false, reduced: false, raised: false };
  let repaired = false;
  let reduced = false;
  let raised = false;
  let replaced = false;
  const entries = Object.entries(map).map(([id, value]) => {
    if (!isTable(value)) { replaced = true; return [id, {}] as const; }
    for (const [key, ok] of Object.entries(STAGE_MASS_FIELDS)) {
      if (key in value && !ok((value as Record<string, unknown>)[key])) {
        delete (value as Record<string, unknown>)[key];
        repaired = true;
      }
    }
    const bounded = captureStageMass(value);
    for (const key of ['overrideMass', 'overrideCGX'] as const) {
      if (value[key] !== bounded[key]) {
        if (Number(value[key]) > Number(bounded[key])) reduced = true; else raised = true;
        value[key] = bounded[key];
      }
    }
    return [id, value] as const;
  });
  // Rebuilt, not assigned, when a snapshot is replaced: stage ids are file-sourced.
  if (replaced) cfg.stageMassOverrides = Object.fromEntries(entries);
  return { cleared: repaired || replaced, reduced, raised };
}

/** A stored Mach-Alt table, or null: 1–1,000 rows of finite [Mach ≥ 0, altitude m]. */
export function validMachAltTable(v: unknown): [number, number][] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_MACH_ALT_ROWS) return null;
  const rows: [number, number][] = [];
  for (const r of v) {
    if (!Array.isArray(r) || r.length !== 2) return null;
    const [m, a] = r as unknown[];
    if (typeof m !== 'number' || typeof a !== 'number' || !Number.isFinite(m) || !Number.isFinite(a) || m < 0) return null;
    rows.push([m, a]);
  }
  return rows;
}

export function loadSession(): SessionState | null {
  return readSession(true);
}

type StoredCurveLoadouts = Pick<SessionState, 'mountMotors' | 'savedConfigs' | 'motor'>;
const preCurveRestore = new WeakMap<SessionState, StoredCurveLoadouts>();
export const preCurveRestoreOf = (session: SessionState): StoredCurveLoadouts | undefined => preCurveRestore.get(session);

function migrateCatalogueCurves(s: SessionState): void {
  const old: StoredCurveLoadouts = { mountMotors: s.mountMotors, savedConfigs: s.savedConfigs, motor: s.motor };
  let catalogue: Map<string, ReturnType<typeof labelCatalogue>[number]> | undefined;
  const changedDelays = new Set<string>();
  const decided = s.curveImpulsePolicyVersion === CURVE_IMPULSE_POLICY;
  const migrate = (spec: RepairedMotorSpec, meta: MotorMeta, owner: string | undefined): RepairedMotorSpec => {
    const hasScaleData = spec.curveScale !== undefined || spec.fileThrusts !== undefined;
    if (hasScaleData && decided && storedCurveScaleMatches(spec)) return spec;
    if (!hasScaleData && (decided || spec.curveAsFiled)) return spec;
    const { curveScale: _scale, fileThrusts, curveAsFiled, ...rest } = spec;
    const source = hasScaleData ? { ...rest,
      thrusts: validMotorThrusts(fileThrusts, spec.times.length) ? fileThrusts : spec.thrusts,
    } : spec;
    const id = meta.motorId;
    let next = source;
    if (id && !meta.exMotorId && meta.manufacturer !== 'EX') {
      catalogue ??= new Map(labelCatalogue().map(row => [row.motorId, row]));
      const row = catalogue.get(id);
      next = applyCatalogueCurveChoice(source, id, row?.totImpulseNs ?? spec.catalogueImpulseNs,
        curveAsFiled === true, row?.propWeightG ?? spec.cataloguePropellantG);
    }
    if (owner !== undefined && (next.thrusts.length !== spec.thrusts?.length
      || next.thrusts.some((thrust, i) => thrust !== spec.thrusts[i]))) changedDelays.add(owner);
    return next;
  };
  const migrateSet = (motors: Record<string, MountMotor>, owner: string | undefined) => {
    let result = motors;
    for (const [id, motor] of Object.entries(motors)) {
      const spec = migrate(motor.spec, motor.meta, owner);
      if (spec !== motor.spec) {
        if (result === motors) result = { ...motors };
        Object.defineProperty(result, id, { value: { ...motor, spec }, writable: true, configurable: true, enumerable: true });
      }
    }
    return result;
  };
  const owner = s.activeConfigId ?? '';
  const mountMotors = s.mountMotors && migrateSet(s.mountMotors, owner);
  const legacy = s.motor && migrate(s.motor, s.motorMeta ?? { label: s.motorLabel ?? '' }, s.mountMotors ? undefined : owner);
  let configsChanged = false;
  const configs = s.savedConfigs?.map(config => {
    const motors = migrateSet(config.motors, config.id === owner && s.mountMotors ? undefined : config.id);
    if (motors === config.motors) return config;
    configsChanged = true;
    return { ...config, motors };
  });
  if (mountMotors === s.mountMotors && legacy === s.motor && !configsChanged) return;

  // Verify the stamp against the stored loadouts before rewriting any of them.
  const delays = verifiedAutosaveDelays(s);
  preCurveRestore.set(s, old);
  s.mountMotors = mountMotors;
  s.motor = legacy;
  if (configsChanged) s.savedConfigs = configs;
  s.flownAutoDelays = delays && validFlownAutoDelays(Object.fromEntries(
    Object.entries(delays).filter(([id]) => !changedDelays.has(id))));
  if (s.flownAutoDelays && s.flownAutoDelayHardwareKey !== undefined) {
    s.flownAutoDelayHardwareKey = autoDelayHardwareKey(s);
  }
}

let unreadableSession = false;
export const sessionUnreadable = () => unreadableSession;
/** A deliberate New/Open releases the unreadable slot for the new design. */
export function allowSessionReplacement(): void { unreadableSession = false; }

/** Bound malformed optional data before the restored tree reaches JSON.stringify. */
function trimStoredDepth(tree: unknown): boolean {
  // The tree supports 128 component levels. Each uses an object and a children
  // array, with room left here for the deepest supported part's own fields.
  const maxDepth = 300;
  const pending: { value: unknown; depth: number }[] = [{ value: tree, depth: 0 }];
  let trimmed = false;
  while (pending.length) {
    const { value, depth } = pending.pop()!;
    if (!isTable(value) && !Array.isArray(value)) continue;
    for (const [key, child] of Object.entries(value)) {
      if (!child || typeof child !== 'object') continue;
      if (depth < maxDepth) {
        pending.push({ value: child, depth: depth + 1 });
      } else {
        if (Array.isArray(value)) value[Number(key)] = null;
        else delete value[key];
        trimmed = true;
      }
    }
  }
  return trimmed;
}

function readSession(restoreRoot: boolean): SessionState | null {
  let hadRecoveryBytes = false;
  if (restoreRoot) unreadableSession = false;
  try {
    const raw = localStorage.getItem(KEY);
    hadRecoveryBytes = !!raw;
    // What this tab has now seen in the slot — the baseline writeNow checks
    // the slot against before it overwrites anything (see `seenStamp`).
    seenStamp = stampOf(raw);
    if (!raw) return null;
    // Older autosaves may carry warning source IDs from a different open.
    let s = JSON.parse(raw) as SessionState;
    // JSON.parse's reviver recurses before the tree-depth repair can run.
    // Walk warning owners iteratively, within the same supported tree depth.
    const queue: { value: unknown; depth: number }[] = [{ value: s, depth: 0 }];
    while (queue.length) {
      const { value, depth } = queue.pop()!;
      if (!value || typeof value !== 'object' || depth > 128) continue;
      for (const [key, child] of Object.entries(value)) {
        if (key === 'simWarnings') Object.assign(value, { simWarnings: restoredWarnings(child) });
        else if (child && typeof child === 'object') queue.push({ value: child, depth: depth + 1 });
      }
    }
    if (!s || typeof s !== 'object' || Array.isArray(s)) {
      // Keep unreadable recovery bytes until the user deliberately replaces them.
      if (restoreRoot) unreadableSession = true;
      return null;
    }
    delete s.treeRestoreNotes;
    if (s.motorLinkMark !== undefined && (typeof s.motorLinkMark !== 'string' || !/^[0-9a-z]{1,7}$/.test(s.motorLinkMark))) delete s.motorLinkMark;
    if (s.importedDocument !== undefined) {
      if (!isTable(s.importedDocument) || typeof s.importedDocument.name !== 'string') {
        delete s.importedDocument;
        cautionNote(s.treeRestoreNotes ??= [], 'G04.simulations-removed', 'Unreadable imported simulation records were removed.');
      } else {
        const raw = s.importedDocument.storedSimulations;
        const readable = Array.isArray(raw) ? raw.filter(sim => isTable(sim)
          && typeof sim.name === 'string' && (sim.configId === null || validConfigId(sim.configId))
          && (sim.status === undefined || typeof sim.status === 'string') && isTable(sim.data)) : [];
        const predictions = s.importedDocument.desktopPredictions;
        const readablePredictions = Array.isArray(predictions) ? predictions.filter(validDesktopPrediction) : [];
        const removedPredictions = predictions !== undefined
          && (!Array.isArray(predictions) || readablePredictions.length !== predictions.length);
        if (removedPredictions) {
          if (readablePredictions.length) s.importedDocument.desktopPredictions = readablePredictions;
          else delete s.importedDocument.desktopPredictions;
        }
        if (!Array.isArray(raw) || readable.length !== raw.length || removedPredictions) {
          cautionNote(s.treeRestoreNotes ??= [], 'G04.simulations-removed', 'Unreadable imported simulation records were removed.');
        }
        let repairedRunId = false;
        for (const sim of readable) {
          const data = sim.data;
          if (typeof data.runId !== 'string') delete data.runId;
          else {
            const id = boundedOrkRunId(data.runId);
            repairedRunId ||= id !== data.runId;
            data.runId = id;
          }
          if (data.desktopDeploymentSpeed !== true) delete data.desktopDeploymentSpeed;
          if (!isAeroModel(data.aeroModel)) delete data.aeroModel;
          if (!validHybridBand(data.hybridBand)) delete data.hybridBand;
          if (typeof data.rogersKbf !== 'boolean') delete data.rogersKbf;
          for (const key of ['maxAltitude', 'maxVelocity', 'maxAcceleration', 'maxMach', 'timeToApogee',
            'flightTime', 'groundHitVelocity', 'launchRodVelocity', 'deploymentVelocity', 'optimumDelay', 'firstOpeningAirspeed', 'storedDeploymentSpeed'] as const) {
            if (data[key] != null && !Number.isFinite(data[key])) delete data[key];
          }
          // Presence records the basis of the separate desktop attribute, even if the primary delay is unknown.
          if (data.primaryMountOptimumDelay != null && !Number.isFinite(data.primaryMountOptimumDelay)) {
            data.primaryMountOptimumDelay = null;
          }
        }
        if (repairedRunId) cautionNote(s.treeRestoreNotes ??= [], 'I28.stored-runs', 'Oversized saved simulation run IDs were replaced with shorter local IDs. The flight summaries were kept.');
        s.importedDocument.storedSimulations = readable;
      }
    }
    if (!isTable(s.tree) || !Array.isArray(s.tree.components)
        || (s.tree.components.length > 0 && !s.tree.components.some(c => isTable(c) && typeof c.type === 'string'))) {
      // A recovery download must keep the original bytes, not export a substitute.
      if (restoreRoot) unreadableSession = true;
      return null;
    }
    s.tree = sanitizeDesignProvenance(s.tree, s.treeRestoreNotes ??= []);
    s.tree = sanitizeDocumentMaterials(s.tree, s.treeRestoreNotes);
    s.tree = sanitizeDocumentExpressions(s.tree, s.treeRestoreNotes);
    // Optional metadata outside the tree reaches the same recursive writer.
    let trimmedDepth = trimStoredDepth(s.tree);
    for (const [key, value] of Object.entries(s)) {
      if (key !== 'tree' && value && typeof value === 'object') trimmedDepth = trimStoredDepth(value) || trimmedDepth;
    }
    if (trimmedDepth) {
      cautionNote(s.treeRestoreNotes, 'I05.tree-repair', 'Excessively nested autosave data was trimmed. The original autosave is available for recovery until the next save.');
    }
    // Keep the readable design when only its configurations are corrupt.
    // Restore needs an identity and object maps, not just an object entry
    // (audit 2026-10-11, S1d-2).
    if (s.savedConfigs !== undefined) {
      const configs = Array.isArray(s.savedConfigs) ? s.savedConfigs.filter(c =>
        isTable(c) && validConfigId(c.id) && isTable(c.motors)
        && (c.name == null || typeof c.name === 'string')
        && (c.motorLoadoutRefusal === undefined || typeof c.motorLoadoutRefusal === 'string')
        && (c.motorLoadNotes === undefined || (isTable(c.motorLoadNotes)
          && Object.values(c.motorLoadNotes).every(note => typeof note === 'string')))
        && ['unmatchedRefs', 'deployments', 'separations', 'ignitions', 'nozzles', 'stageActiveness', 'stageMassOverrides']
          .every(key => c[key] === undefined || isTable(c[key])),
      ) : [];
      if (!Array.isArray(s.savedConfigs) || configs.length !== s.savedConfigs.length) {
        const notes = carryFlags([...(s.treeRestoreNotes ?? [])], noteFlags(s.treeRestoreNotes ?? []));
        cautionNote(notes, 'G04.configs-removed', 'Unreadable saved configurations were removed.');
        s.treeRestoreNotes = notes;
      }
      for (const c of configs) {
        if (!isStringNoteArray(c.stageMassNotes)) delete c.stageMassNotes;
        if (!isStringNoteArray(c.stageMassNoteKinds)) delete c.stageMassNoteKinds;
        if (!validStatedGuides(c.statedGuides)) delete c.statedGuides;
      }
      s.savedConfigs = configs;
    }
    const validMotor = (mm: unknown): mm is MountMotor => {
      if (!isTable(mm)) return false;
      const spec = mm['spec'], meta = mm['meta'];
      if (isTable(meta) && meta['autoDelay'] !== undefined && typeof meta['autoDelay'] !== 'boolean') {
        delete meta['autoDelay'];
        const note = 'An unreadable motor Auto delay policy was cleared; check its delay before flying.';
        if (!(s.treeRestoreNotes ??= []).includes(note)) cautionNote(s.treeRestoreNotes, 'G04.motors-removed', note);
      }
      if (isTable(meta) && !validCdx1SourceEngine(meta['cdx1SourceEngine'])) delete meta['cdx1SourceEngine'];
      return isTable(spec) && isTable(meta) && typeof spec['designation'] === 'string'
        && ['times', 'masses'].every(key => Array.isArray(spec[key])
          && spec[key].length >= 2 && spec[key].length === (spec['times'] as unknown[]).length
          && spec[key].every(v => Number.isFinite(v)))
        && (spec['curveAsFiled'] === undefined || spec['curveAsFiled'] === true)
        && ((Array.isArray(spec['thrusts']) && spec['thrusts'].length === (spec['times'] as unknown[]).length
          && spec['thrusts'].every(v => finiteNumber(v) && v <= MAX_MOTOR_THRUST_N))
          || (spec['curveScale'] !== undefined && validMotorThrusts(spec['fileThrusts'], (spec['times'] as unknown[]).length)))
        && ['diameter', 'length'].every(key => Number.isFinite(spec[key]) && (spec[key] as number) > 0)
        && Number.isFinite(spec['cgX'])
        && (spec['ejectionDelay'] === Infinity || spec['ejectionDelay'] === 'Infinity' || spec['ejectionDelay'] === null
          || Number.isFinite(spec['ejectionDelay']))
        && ['motorId', 'exMotorId', 'manufacturer', 'orkType', 'orkManufacturer', 'cdx1SourceManufacturer', 'orkMotorId', 'orkDigest', 'label'].every(key => meta[key] === undefined || typeof meta[key] === 'string')
        && ['type', 'propellant', 'motorCase'].every(key => meta[key] == null || typeof meta[key] === 'string')
        && ['autoDelay', 'highPower'].every(key => meta[key] === undefined || typeof meta[key] === 'boolean')
        && (meta['motorCount'] === undefined || (Number.isSafeInteger(meta['motorCount']) && (meta['motorCount'] as number) > 0))
        && (meta['availableDelays'] === undefined || (Array.isArray(meta['availableDelays'])
          && meta['availableDelays'].every(d => Number.isFinite(d) || d === Infinity || d === 'Infinity')))
        && typeof mm['label'] === 'string'
        && ['padMassWeighedWith', 'openNote'].every(key => mm[key] === undefined || typeof mm[key] === 'string')
        && (mm['padMassKg'] === undefined || (finiteNumber(mm['padMassKg']) && mm['padMassKg'] > 0));
    };
    let motorsRemoved = false;
    if (s.motor !== undefined && !validMotor({ spec: s.motor, meta: s.motorMeta ?? {}, label: s.motorLabel ?? 'C6-5' })) {
      delete s.motor;
      delete s.motorMeta;
      delete s.motorLabel;
      motorsRemoved = true;
    }
    if (s.mountMotors !== undefined) {
      if (isTable(s.mountMotors)) {
        const entries = Object.entries(s.mountMotors).filter(([, mm]) => validMotor(mm));
        if (entries.length !== Object.keys(s.mountMotors).length) {
          s.mountMotors = Object.fromEntries(entries);
          motorsRemoved = true;
        }
      } else {
        delete s.mountMotors;
        motorsRemoved = true;
      }
    }
    for (const cfg of s.savedConfigs ?? []) {
      const entries = Object.entries(cfg.motors).filter(([, mm]) => validMotor(mm));
      if (entries.length !== Object.keys(cfg.motors).length) {
        cfg.motors = Object.fromEntries(entries);
        motorsRemoved = true;
      }
    }
    if (motorsRemoved) {
      cautionNote(s.treeRestoreNotes ??= [], 'G04.motors-removed', 'Unreadable motor records were removed.');
    }
    const PAD_MASS_REDUCED = 'Stored pad mass was above the simulator limit and was reduced; check the measurement before flying.';
    const boundPadMass = (reading: { padMassKg?: number }) => {
      if (Number.isFinite(reading.padMassKg) && reading.padMassKg! > MAX_STATED_MASS_KG) {
        reading.padMassKg = MAX_STATED_MASS_KG;
        // One reading is often mirrored in several slots (mount, active and saved configurations): say it once.
        if (!(s.treeRestoreNotes ??= []).some(n => n.includes(PAD_MASS_REDUCED))) {
          cautionNote(s.treeRestoreNotes, 'G04.measurements-reset', PAD_MASS_REDUCED);
        }
      }
    };
    const validateStatedExit = (motor: { statedNozzleExitM?: number }, designation: string, diameter: number) => {
      const exit = motor.statedNozzleExitM;
      if (exit === undefined) return;
      const valid = finiteNumber(exit) && exit > 0 && exit <= MAX_DIMENSION_M;
      const wide = valid ? tooWideExitNote(designation, exit, diameter) : undefined;
      if (valid && !wide) return;
      delete motor.statedNozzleExitM;
      const note = wide ?? 'An invalid motor nozzle exit diameter was left out. The app uses the published exit when available.';
      if (!(s.treeRestoreNotes ??= []).includes(note)) {
        cautionNote(s.treeRestoreNotes, wide ? 'I11.motor-nozzle-exit-too-wide' : 'G04.nozzle-repaired', note);
      }
    };
    for (const set of [s.mountMotors ?? {}, ...(s.savedConfigs ?? []).map(c => c.motors)]) {
      for (const mm of Object.values(set)) {
        boundPadMass(mm);
        validateStatedExit(mm.meta, mm.spec.designation, mm.spec.diameter);
      }
    }
    // An EX motor's captured library definition (exMotors.exToMotorSpec), which
    // Save writes and compares (orkExportMotors.exIdentity, exMotorArchive): the
    // library's identity checks, and the samples exMotorIdentity reads. Not
    // today's whole validExMotor: a definition an older build captured can fail a
    // later refusal while every reader copes. A failing one is removed and the
    // motor kept, as an EX session stored before definitions were captured.
    let definitionsRemoved = false;
    const exSpecs = new Set([...(s.motorMeta?.exMotorId ? [s.motor] : []),
      ...[s.mountMotors ?? {}, ...(s.savedConfigs ?? []).map(c => c.motors)]
        .flatMap(set => Object.values(set).filter(mm => mm.meta.exMotorId !== undefined).map(mm => mm.spec))]);
    const specs = [s.motor, ...[s.mountMotors ?? {}, ...(s.savedConfigs ?? []).map(c => c.motors)]
      .flatMap(set => Object.values(set).map(mm => mm.spec))] as (RepairedMotorSpec | undefined)[];
    const refusedExSpecs = new Set<RepairedMotorSpec>();
    for (const spec of specs) {
      if (spec && !motorWithinRepresentabilityLimits(spec)) {
        refusedExSpecs.add(spec);
        const note = `Motor ${noteField(spec.designation, 160)}: its stored mass or size is beyond the numbers the simulator can handle; the motor was removed and its mount is empty.`;
        if (!(s.treeRestoreNotes ??= []).includes(note)) s.treeRestoreNotes.push(note);
        continue;
      }
      if (spec && (spec.exDefinition !== undefined || exSpecs.has(spec))) {
        const header = validExMotor(spec.exDefinition) ? spec.exDefinition : undefined;
        if (header) spec.exDefinition = knownExMotorFields(header);
        const finiteMasses = Array.isArray(spec.masses)
          && spec.masses.every((m: unknown) => typeof m === 'number' && Number.isFinite(m));
        if (finiteMasses && (spec.masses.every(m => m >= 0)
            || spec.masses.some((m, i) => i > 0 && m > spec.masses[i - 1]!))) {
          Object.assign(spec, repairFlightSnapshot(spec, s.treeRestoreNotes ??= [], header));
        }
        const name = noteField(spec.designation, 160);
        if (finiteMasses && spec.masses.some((m, i) => i > 0 && m > spec.masses[i - 1]!)
            && !massesDoNotRise(spec.masses)) {
          refusedExSpecs.add(spec);
          const note = `EX motor ${name}: its stored mass curve could not be repaired; the motor was removed and its mount is empty.`;
          if (!s.treeRestoreNotes!.includes(note)) s.treeRestoreNotes!.push(note);
          continue;
        }
      }
      if (spec) spec.ejectionDelay = importedEjectionDelay(spec.ejectionDelay, s.treeRestoreNotes ??= [], spec.designation);
      if (spec?.exDefinition !== undefined && !validStoredExDefinition(spec.exDefinition)) {
        delete spec.exDefinition;
        definitionsRemoved = true;
      }
    }
    if (s.motor && refusedExSpecs.has(s.motor)) {
      delete s.motor;
      delete s.motorMeta;
      delete s.motorLabel;
    }
    for (const motors of [s.mountMotors ?? {}, ...(s.savedConfigs ?? []).map(c => c.motors)]) {
      for (const [id, motor] of Object.entries(motors)) {
        if (refusedExSpecs.has(motor.spec)) delete motors[id];
      }
    }
    if (definitionsRemoved) {
      cautionNote(s.treeRestoreNotes ??= [], 'G04.ex-definition-removed', 'Unreadable EX motor definitions were removed; the loaded thrust curves were kept.');
    }
    // A configuration's `unmatched` is display text derived from its references
    // (configSync); one that is not a list of names is rebuilt from them once
    // they are screened below. Nothing reads it before then.
    const unmatchedRebuilt = new Set<number>();
    (s.savedConfigs ?? []).forEach((cfg, i) => {
      if (cfg.unmatched !== undefined && !(Array.isArray(cfg.unmatched) && cfg.unmatched.every(d => typeof d === 'string'))) {
        delete cfg.unmatched;
        unmatchedRebuilt.add(i);
      }
    });
    let stageMassCleared = false;
    let stageMassReduced = false;
    let stageMassRaised = false;
    // Label and fingerprint only components the restore path can traverse.
    // Leave the raw tree for normalization to report any repairs.
    let repairedTree: typeof s.tree | undefined;
    const readableTree = () => {
      repairedTree ??= repairTreeShape(s.tree);
      return repairedTree;
    };
    for (const cfg of s.savedConfigs ?? []) {
      for (const [id, value] of Object.entries(cfg.nozzles ?? {})) {
        const bounded = boundedNozzleDiameter(value);
        if (bounded !== value) {
          cfg.nozzles![id] = bounded;
          cautionNote(s.treeRestoreNotes ??= [], 'G04.nozzle-repaired',
            `Saved configuration ${noteField(savedConfigLabel(cfg, readableTree()))}: an invalid or oversized nozzle exit diameter was repaired. Check the nozzle before flying.`);
        }
      }
      const stageRepair = repairStageMassOverrides(cfg);
      if (stageRepair.cleared) stageMassCleared = true;
      if (stageRepair.reduced) stageMassReduced = true;
      if (stageRepair.raised) stageMassRaised = true;
      if (isTable(cfg.stageActiveness)) {
        cfg.stageActiveness = lookupTable(Object.fromEntries(
          Object.entries(cfg.stageActiveness).filter(([, value]) => typeof value === 'boolean'),
        ));
      } else {
        delete cfg.stageActiveness;
      }
    }
    if (stageMassCleared || stageMassReduced || stageMassRaised) {
      cautionNote(s.treeRestoreNotes ??= [], 'G04.stage-mass-repaired',
        [stageMassCleared && 'Unreadable stage mass and CG overrides in saved configurations were cleared.',
          stageMassReduced && 'Stage mass and CG overrides in saved configurations above the simulator limits were reduced.',
          stageMassRaised && 'Stage mass and CG overrides in saved configurations below the allowed minimum were raised to it.',
          'Check the stage masses before flying.'].filter(Boolean).join(' '));
    }
    // Older configuration maps used 0 as a removal command, not persistent OFF.
    // Preserve their automatic behavior; tree values themselves are untouched.
    if (s.nozzleModeVersion !== 1) {
      for (const cfg of s.savedConfigs ?? []) {
        for (const [id, value] of Object.entries(cfg.nozzles ?? {})) {
          if (value === 0) cfg.nozzles![id] = null;
        }
      }
      s.nozzleModeVersion = 1;
    }
    s = sanitizeSessionFlightLayers(s);
    for (const refs of [s.unmatchedRefs, ...(s.savedConfigs ?? []).map(c => c.unmatchedRefs)]) {
      for (const ref of Object.values(refs ?? {})) {
        boundPadMass(ref);
        validateStatedExit(ref, ref.designation, ref.diameter);
        if (!validCdx1SourceEngine(ref.cdx1SourceEngine)) delete ref.cdx1SourceEngine;
      }
    }
    if (unmatchedRebuilt.size) {
      for (const i of unmatchedRebuilt) {
        const cfg = s.savedConfigs![i]!;
        const refs = Object.values(cfg.unmatchedRefs ?? {});
        if (refs.length) cfg.unmatched = refs.map(r => r.designation);
      }
      cautionNote(s.treeRestoreNotes ??= [], 'G04.unmatched-rebuilt', 'Unreadable lists of unmatched motors were rebuilt from the motor references or removed.');
    }
    // Ids are compared with ===, and a legacy mount id is reserved through a
    // regex (treeModel.reserveNodeIds): one that is not a string matched no
    // configuration and no mount, and lost the legacy motor or threw. A cleared
    // choice is the working settings; a removed mount id puts the legacy motor
    // on the first mount, as a session that stored none.
    if (s.activeConfigId != null && !validConfigId(s.activeConfigId)) {
      s.activeConfigId = null;
      cautionNote(s.treeRestoreNotes ??= [], 'G04.active-config-reset', 'An unreadable flight configuration choice was cleared.');
    }
    if (s.mountId != null && typeof s.mountId !== 'string') {
      delete s.mountId;
      cautionNote(s.treeRestoreNotes ??= [], 'G04.mount-reset', 'An unreadable motor mount reference was removed.');
    }
    // Revive plugged ejection delays (persisted as "Infinity" — JSON has no
    // Infinity literal; a plain stringify would have stored null). The
    // Stage B config presets carry the same MountMotor shape.
    const legacyMotor = s.motor ? { spec: s.motor, meta: s.motorMeta ?? { label: s.motorLabel ?? '' } } : undefined;
    const motorSets: Record<string, Pick<MountMotor, 'spec' | 'meta'>>[] = [
      ...(legacyMotor ? [{ legacy: legacyMotor }] : []),
      s.mountMotors ?? {},
      ...(s.savedConfigs ?? []).map((c) => c.motors ?? {}),
    ];
    const reviveDelay = (mm: Pick<MountMotor, 'spec' | 'meta'>) => {
      const d = mm.spec.ejectionDelay as unknown;
      if (d === 'Infinity' || d === null) mm.spec.ejectionDelay = Infinity;
      if (mm.meta.availableDelays) mm.meta.availableDelays = mm.meta.availableDelays.map(d => (d as unknown) === 'Infinity' ? Infinity : d);
      // v0.211 used 0 s as the provisional Auto delay even for sold-plugged
      // motors. Keep Save-before-Launch from inventing a burnout charge.
      if (mm.meta.autoDelay && mm.meta.availableDelays?.length
          && mm.meta.availableDelays.every(d => !Number.isFinite(d))) mm.spec.ejectionDelay = Infinity;
    };
    for (const set of motorSets) {
      for (const mm of Object.values(set)) reviveDelay(mm);
    }
    // A plugged reference's delay the same way: it rides out to the file as
    // "none" only while it is Infinity (writers test Number.isFinite).
    for (const refs of [s.unmatchedRefs, ...(s.savedConfigs ?? []).map(c => c.unmatchedRefs)]) {
      for (const ref of Object.values(refs ?? {})) {
        const d = ref.delay as unknown;
        if (d === 'Infinity' || d === null) ref.delay = Infinity;
        ref.delay = importedEjectionDelay(ref.delay, s.treeRestoreNotes ??= [], ref.designation);
      }
    }
    // A launch that is not a table is replaced by a FRESH copy of the defaults
    // (the time-step code below writes into it); absent or null is left to the
    // restore's own fallback (sessionRestore, `?? DEFAULT_CONDITIONS`).
    const launchReplaced = s.launch != null && !isTable(s.launch);
    if (launchReplaced) s.launch = { ...DEFAULT_CONDITIONS };
    if (launchReplaced || (isTable(s.launch) && repairStoredLaunch(s.launch as unknown as Record<string, unknown>))) {
      cautionNote(s.treeRestoreNotes ??= [], 'G04.launch-reset',
        'Unreadable launch conditions were reset to their defaults. Check the launch conditions before flying.');
    }
    if (isTable(s.launch)) {
      if (s.launch.timeStepS != null
          && (!Number.isFinite(s.launch.timeStepS) || s.launch.timeStepS <= 0)) {
        delete s.launch.timeStepS;
        cautionNote(s.treeRestoreNotes ??= [], 'G04.time-step-reset', 'An unreadable time step was reset to the default.');
      } else if (s.launch.timeStepS != null && noticeEqual(s.launch.timeStepS, PANEL_TIME_STEP_CEILING_S)) {
        s.launch.timeStepS = PANEL_TIME_STEP_CEILING_S;
      } else if (s.launch.timeStepS != null && s.launch.timeStepS > PANEL_TIME_STEP_CEILING_S) {
        const previous = oversizedTimeStepText(s.launch.timeStepS);
        s.launch.timeStepS = PANEL_TIME_STEP_CEILING_S;
        cautionNote(s.treeRestoreNotes ??= [], 'G04.time-step-reset',
          `Your saved session asked for ${previous}. Time step is now set to ${fmtStepS(PANEL_TIME_STEP_CEILING_S)} s, the field maximum.`);
      }
      if (s.launch.windLevels !== undefined && !validWindLevels(s.launch.windLevels)) {
        delete s.launch.windLevels;
        delete s.launch.windProfileSource;
        cautionNote(s.treeRestoreNotes ??= [], 'G04.wind-profile-removed', 'Unreadable winds aloft were removed.');
      } else if (s.launch.windProfileSource !== undefined) {
        const source = s.launch.windLevels?.length ? boundedWindProfileSource(s.launch.windProfileSource) : undefined;
        if (source) s.launch.windProfileSource = source;
        else {
          delete s.launch.windProfileSource;
          cautionNote(s.treeRestoreNotes ??= [], 'G04.wind-source-removed', 'Unreadable winds aloft source was removed.');
        }
      }
    }
    // Time-step migration (v0.071). Before this release the app took a design
    // file's own integration time step and MERGED it into the launch conditions
    // — so it stuck, was invisible, and rode along in the autosave. Without this
    // the tester who reported 40-second flights is STILL flying 0.01 s after
    // upgrading: several times slower for no accuracy he can read, with nothing
    // on screen to explain it, because his session predates the field that
    // would have shown it. Sessions written by v0.071 or later are left alone —
    // a sub-default step there is a choice the user made in the panel after
    // being told what it costs, and it must survive every upgrade after that.
    // appVersion is the parsing build and survives saves; the migration must
    // not undo a later deliberate fine step (audit 2026-10-11, S1d-4).
    if (s.timeStepMigrationVersion !== 1 && sessionPredatesTimeStepField(s) && s.launch
        && s.launch.timeStepS != null && s.launch.timeStepS < MIN_IMPORTED_TIME_STEP_S) {
      s.timeStepClampedFromS = s.launch.timeStepS;
      s.launch = { ...s.launch, timeStepS: MIN_IMPORTED_TIME_STEP_S };
      s.timeStepWasClamped = true;
    } else if (s.launch?.timeStepS != null && noticeEqual(s.launch.timeStepS, PANEL_TIME_STEP_FLOOR_S)) {
      s.launch.timeStepS = PANEL_TIME_STEP_FLOOR_S;
    } else if (s.launch?.timeStepS != null && s.launch.timeStepS < PANEL_TIME_STEP_FLOOR_S) {
      const prior = fmtStepS(s.launch.timeStepS, PANEL_TIME_STEP_FLOOR_S);
      const minimum = `${fmtStepS(PANEL_TIME_STEP_FLOOR_S)} s`;
      const asked = prior.startsWith('just ') ? `a time step just below the ${minimum} minimum` : `a time step of ${prior} s`;
      s.launch.timeStepS = PANEL_TIME_STEP_FLOOR_S;
      cautionNote(s.treeRestoreNotes ??= [], 'G04.time-step-reset',
        `Your saved session asked for ${asked}. Time step is now set to ${minimum}, the field minimum.`);
    }
    // localStorage is anything's to write: a provenance record that does not
    // check out is dropped rather than put a wrong "forecast said" beside a field.
    // The restore's legacy pad-mass check needs an object (audit 2026-10-11, S1d-5).
    if (s.measured !== undefined && !isTable(s.measured)) delete s.measured;
    if (s.measured) {
      boundPadMass(s.measured as { padMassKg?: number });
      let repaired = false;
      for (const key of ['massKg', 'cgM'] as const) {
        const value = s.measured[key];
        if (value !== null && Number.isFinite(value) && value <= 0) {
          s.measured[key] = null;
          repaired = true;
          continue;
        }
        if (key === 'cgM' && Number.isFinite(value) && value !== null && value > MAX_DIMENSION_M) {
          s.measured[key] = MAX_DIMENSION_M;
          cautionNote(s.treeRestoreNotes ??= [], 'G04.measurements-reset', 'Stored measured CG was above the length limit and was reduced; check the measurement before flying.');
          continue;
        }
        if (key === 'massKg' && Number.isFinite(value) && value !== null && value > MAX_STATED_MASS_KG) {
          s.measured[key] = MAX_STATED_MASS_KG;
          cautionNote(s.treeRestoreNotes ??= [], 'G04.measurements-reset', 'Stored measured mass was above the simulator limit and was reduced; check the measurement before flying.');
          continue;
        }
        if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) {
          s.measured[key] = null;
          repaired = true;
        }
      }
      if (repaired) cautionNote(s.treeRestoreNotes ??= [], 'G04.measurements-reset', 'Unreadable, zero or negative measurements were cleared. Enter the measured mass and CG again before flying.');
    }
    if (s.weather !== undefined) {
      const w = validWeatherSnapshot(s.weather);
      if (w) s.weather = w;
      else delete s.weather;
    }
    if (s.fileMachAlt !== undefined) {
      const t = validMachAltTable(s.fileMachAlt);
      if (t) s.fileMachAlt = t;
      else delete s.fileMachAlt;
    }
    if (s.designFile !== undefined) {
      const file = validDesignFileRef(s.designFile);
      if (file) s.designFile = file;
      else delete s.designFile;
    }
    if (s.lossySaved !== undefined && readableTree().components !== s.tree.components) delete s.lossySaved;
    if (s.lossySaved !== undefined) {
      const snapshot = { tree: s.tree, launch: s.launch, mountMotors: s.mountMotors ?? {}, unmatchedRefs: s.unmatchedRefs,
        detachedOverrides: s.detachedOverrides,
        savedConfigs: s.savedConfigs ?? [], activeConfigId: s.activeConfigId ?? null,
        measured: s.measured ?? { massKg: null, cgM: null } };
      const mark = designFingerprint(snapshot);
      const saved = validLossySaveMark(s.lossySaved, s.designFile, mark)
        ?? (s.workingRefsMarkVersion !== 1 ? validLossySaveMark(s.lossySaved, s.designFile, previousDesignFingerprint(snapshot)) : null);
      if (saved) s.lossySaved = { ...saved, mark };
      else delete s.lossySaved;
    }
    // The same for the delays a crash file writes an Auto mount at.
    if (s.flownAutoDelays !== undefined) {
      const f = validFlownAutoDelays(s.flownAutoDelays);
      if (f) s.flownAutoDelays = f;
      else delete s.flownAutoDelays;
    }
    if (s.savedOrkFlight !== undefined) {
      const baseline: unknown = s.savedOrkFlight;
      if (!s.savedMark || !isTable(baseline) || !isTable(baseline['delays']) || !isTable(baseline['runIds'])) {
        delete s.savedOrkFlight;
      } else {
        const delays = validFlownAutoDelays({ baseline: baseline['delays'] })?.['baseline'] ?? lookupTable<number>({});
        const runIds = lookupTable(Object.fromEntries(Object.entries(baseline['runIds'])
          .filter((entry): entry is [string, string] => typeof entry[1] === 'string')));
        s.savedOrkFlight = { delays, runIds };
      }
    }
    migrateCatalogueCurves(s);
    return s;
  } catch {
    if (restoreRoot) {
      unreadableSession = hadRecoveryBytes;
      if (!hadRecoveryBytes) setSaveFailing(true);
    }
    return null;
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;

// Autosave health. Saves happen inside a debounced timeout — no caller sees a
// return value — so unlike simStore's after-each-mutation getter, the UI needs
// a push. The debounce fires ~2.5x/s while editing; listeners hear only the
// TRANSITION between working and failing, not every refused write.
let saveFailing = false;
const saveListeners = new Set<(failing: boolean) => void>();

/** True while autosave is failing — edits will NOT survive a reload. */
export function sessionSaveFailing(): boolean {
  return saveFailing;
}

/** Notified on each working<->failing transition. Returns an unsubscribe. */
export function onSessionSaveStateChange(fn: (failing: boolean) => void): () => void {
  saveListeners.add(fn);
  return () => { saveListeners.delete(fn); };
}

function setSaveFailing(failing: boolean): void {
  if (failing === saveFailing) return; // dedupe: signal the edge, not the level
  saveFailing = failing;
  for (const fn of saveListeners) fn(failing);
}

/**
 * The state the pending debounced write will persist.
 *
 * Held at module level, NOT captured in the timer's closure, so `flushSession`
 * has something to write. With the state visible only inside the closure, a
 * flush could cancel the timer but had nothing left to save — which is worse
 * than not flushing at all, because it silently drops the write it was added
 * to guarantee.
 */
let pending: Omit<SessionState, 'savedAt'> | null = null;

/**
 * The state this tab last wrote. An idle tab has nothing pending, so when a
 * takeover overwrites its write this is what it holds back instead (see
 * `watchOtherTabs`) — its design, which the slot no longer has.
 */
let lastWritten: Omit<SessionState, 'savedAt'> | null = null;

/** Set by `takeOverSession` for its one write: the stamp that write replaces. */
let overwriting: string | null = null;

/**
 * Key prefixes holding data the app can rebuild for free, in the order they may
 * be sacrificed to keep the user's design.
 *
 * The curve family is `tc:samples:v<N>:<motorId>`, one entry per
 * downloaded thrust curve, its generation v<N> whichever one thrustcurve.ts's
 * CACHE_PREFIX names. Matched on the FAMILY prefix `tc:` rather than the
 * versioned one so the next bump is still swept without this file knowing the
 * cache's version — and so this file never has to import from thrustcurve.ts,
 * which owns the cache and its own eviction policy.
 *
 * NOTE the asymmetry, because v0.111 turned on it: the session is NOT
 * disposable and is never swept, and `mountMotors[].spec` carries the resolved
 * thrust curve INSIDE it. Retiring a cache generation therefore does not reach
 * a design the user already has open — that motor is restored exactly as it
 * was saved. Re-picking the motor is what re-resolves it.
 *
 * The remembered empty-curve answers (`online-openrocket.no-curve.v*`) can
 * also be learned again. Other keys (prefs, session,
 * sim-runs, custom presets, external motors, motor filters, workspace, batch
 * criteria, tour flag, nav cache) are all `online-openrocket.*` or
 * `mmr-chrome:v1`, and every one of them is the only copy of something.
 */
const DISPOSABLE_KEY_PREFIXES = ['tc:', 'online-openrocket.no-curve.v'] as const;

/**
 * Free re-downloadable cache. Returns how many keys went, so the caller can
 * tell "there was room to make" from "there was nothing left to give".
 */
let exhaustedCacheSize: number | undefined;
let exhaustedStorage: Storage | undefined;
function evictDisposableCache(): number {
  if (exhaustedStorage === localStorage && exhaustedCacheSize === localStorage.length) return 0;
  let removed = 0;
  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k !== null && DISPOSABLE_KEY_PREFIXES.some((p) => k.startsWith(p))) doomed.push(k);
    }
    // Collect first, remove after: removeItem re-indexes the store, so removing
    // inside the walk skips every second match.
    for (const k of doomed) { localStorage.removeItem(k); removed++; }
  } catch {
    // Storage refusing reads or removes outright (blocked site data) is not a
    // quota case. Whatever went before it refused still counts: a partial sweep
    // can have made room, and one retry is cheap.
  }
  exhaustedStorage = localStorage;
  exhaustedCacheSize = localStorage.length;
  return removed;
}

/** What this build says about a design it writes itself, so that no later open migrates it as an old one. */
export const SESSION_VERSIONS = { nozzleModeVersion: 1, emptyConfigVersion: 1, fileMotorProvenanceVersion: 1,
  cdx1StagingVersion: 1, timeStepMigrationVersion: 1, curveImpulsePolicyVersion: CURVE_IMPULSE_POLICY } as const;

function writeNow(): boolean {
  if (pending === null) return false;
  if (unreadableSession) { setSaveFailing(true); return false; }
  try {
    // Plugged motors carry ejectionDelay = Infinity; JSON.stringify would
    // silently turn that into null, so round-trip it as a string.
    const { stamp: _stale, over: _staleOver, ...state } = pending;
    const content = JSON.stringify(
      { appVersion: APP_VERSION, ...state, ...SESSION_VERSIONS }, (key, v) =>
      key === 'simWarnings' ? restoredWarnings(v)
        : typeof v === 'number' && v === Infinity ? 'Infinity' : v);
    // The stamp covers everything but the timestamp (and a takeover's `over`),
    // so re-writing the same design is the same stamp. Spliced rather than
    // stringified twice: the content is always a non-empty object (appVersion
    // is in it), so `content.slice(1, -1)` is its member list.
    const stamp = shortHash(content);
    const over = overwriting ? `${OVER_FIELD}${overwriting}",` : '';
    const payload = `${STAMP_PREFIX}${stamp}",${over}${content.slice(1, -1)},"savedAt":${Date.now()}}`;
    // Read before writing — see "ONE SLOT, SEVERAL TABS" above.
    const inSlot = stampOf(localStorage.getItem(KEY));
    if (inSlot !== null && seenStamp !== undefined && inSlot !== seenStamp && inSlot !== stamp && inSlot !== overwriting) {
      // Another tab wrote since this one last looked. Keep `pending` — it is
      // what "Keep this tab's design" writes — and leave the slot alone.
      setConflicted(true);
      return false;
    }
    try {
      localStorage.setItem(KEY, payload);
    } catch (quota) {
      /*
       * THE DESIGN OUTRANKS THE CACHE. This autosave is the only copy of the
       * user's unsaved work; the thrust-curve samples above are one fetch away
       * from being restored. Before this, a user who had browsed a few hundred
       * motors across sessions filled the origin, every debounced save from
       * that point on was refused, and the app's entire remedy was a banner
       * saying so — nothing anywhere could free the space, and the next reload
       * restored the last design that fit.
       *
       * Deliberately ONE retry, only after cache eviction freed something.
       * With nothing left to reclaim, re-throw
       * the original error rather than retry on every editing debounce.
       */
      const evicted = evictDisposableCache();
      if (evicted === 0) throw quota;
      localStorage.setItem(KEY, payload);
    }
    seenStamp = stamp;
    overwriting = null;
    exhaustedCacheSize = undefined;
    lastWritten = pending;
    setConflicted(false);
    setSaveFailing(false);
    pending = null;
    return true;
  } catch {
    // Quota/serialization failures must never break editing — but "your
    // work saves itself" failing silently forever was the defect: flag it.
    setSaveFailing(true);
    return false;
  }
}

export function saveSessionDebounced(state: Omit<SessionState, 'savedAt'>): void {
  pending = state;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; writeNow(); }, DEBOUNCE_MS);
}

/**
 * Write any pending autosave immediately.
 *
 * The debounce is 400 ms, so closing the tab inside that window lost the last
 * edit — a small hole, but the same class as the Open defect this shipped with
 * (2026-09-01a): work the user made and the app did not keep. Called from
 * `pagehide`, which fires on close, reload and navigation away, and unlike
 * `beforeunload` also fires when a mobile browser discards the page.
 *
 * Deliberately NOT a beforeunload confirmation dialog: the autosave really
 * does restore the design, so interrupting every tab close to say so would be
 * a nag rather than a guard. The one exception is a conflict (above), when
 * this tab's write is held and the autosave does NOT hold its design — App
 * asks before leaving then, and only then.
 */
export function flushSession(): void {
  if (timer) { clearTimeout(timer); timer = null; }
  writeNow();
}

/**
 * "Keep this tab's design": overwrite what another tab put in the slot with
 * this tab's held write. The other tab is not silenced: the write names the
 * stamp it replaces, so that tab, if it is open, hears of it at once and
 * raises the same conflict there, holding its own design (`watchOtherTabs`)
 * — even when it has not written since and never will.
 */
export function takeOverSession(): void {
  const previousStamp = seenStamp;
  const previousConflict = conflicted;
  let replacing: string | null = null;
  try {
    replacing = stampOf(localStorage.getItem(KEY));
    seenStamp = replacing;
  } catch {
    // Unreadable storage: the write below fails and says so on its own.
  }
  setConflicted(false);
  overwriting = replacing || null;
  if (timer) { clearTimeout(timer); timer = null; }
  const landed = writeNow();
  if (!landed) {
    overwriting = null;
    seenStamp = previousStamp;
    setConflicted(previousConflict);
  }
}

/**
 * Hear the other tabs' writes to the slot — see "THE OTHER TAB MAY BE IDLE".
 * Acts on one thing only: a takeover that replaced THIS tab's last write
 * (`over` equal to the stamp it last saw). This tab then holds back its design
 * — the pending write, or with none pending the one it last wrote — and raises
 * the conflict, so its banner shows and closing it asks first. `storage` never
 * fires in the tab that wrote, so a single tab cannot trip it. Installed for
 * the page's lifetime at the root, outside App (root.tsx), so a tab whose App
 * has crashed still hears it and its recovery download stays its own design.
 * Returns an unsubscribe.
 */
export function watchOtherTabs(): () => void {
  const onStorage = (e: StorageEvent) => {
    exhaustedCacheSize = undefined;
    if (e.key !== KEY) return;
    const over = overOf(e.newValue);
    if (over === null || over !== seenStamp) return;
    pending ??= lastWritten;
    if (pending !== null) setConflicted(true);
  };
  window.addEventListener('storage', onStorage);
  return () => { window.removeEventListener('storage', onStorage); };
}

function clearSession(): void {
  try {
    localStorage.removeItem(KEY);
  } catch { /* ignore */ }
}

/**
 * The stored autosave exactly as it sits in the slot, or null — for the
 * crash-recovery download (services/autosaveBackup.ts), which falls back to
 * these bytes when they cannot be turned into a design file.
 */
export function sessionPayload(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/**
 * The write a conflict or storage failure is holding back — this tab's
 * newest design, which the slot does not have. Recovery takes it over the slot.
 */
export function heldSession(): Omit<SessionState, 'savedAt'> | null {
  // An unreadable slot is the recovery copy, even if a paused edit tried to save.
  return !unreadableSession && (conflicted || saveFailing) ? pending : null;
}

/**
 * The stored session, parsed as loadSession parses it, WITHOUT taking the slot
 * as this tab's baseline — for the crash-recovery download, which reads the
 * slot on the user's behalf. Through loadSession, a download in a tab the slot
 * had moved on from made the other tab's write "seen", and "Start fresh" then
 * took it for this tab's own and deleted it.
 */
export function peekSession(): SessionState | null {
  const seen = seenStamp;
  try {
    return readSession(false);
  } finally {
    seenStamp = seen;
  }
}

/**
 * Does the slot hold ANOTHER tab's design — a conflict, or a write this tab
 * has not seen? Then it is not this tab's to delete (`discardSession`), and
 * the crash panel says so before it offers to.
 */
export function autosaveIsAnotherTabs(): boolean {
  if (conflicted) return true;
  try {
    const inSlot = stampOf(localStorage.getItem(KEY));
    return inSlot !== null && seenStamp !== undefined && inSlot !== seenStamp;
  } catch {
    return false;
  }
}

/**
 * "Start fresh" after a crash: drop this tab's autosave AND any write still
 * waiting in the debounce. Clearing the key alone is not enough — the crashed
 * App's last edit can still be pending, and it would land 400 ms later and
 * restore the very design the user is escaping on the next load (audit
 * 2026-09-22).
 *
 * Only THIS tab's autosave, though. While the slot holds another tab's design
 * (`autosaveIsAnotherTabs`) it is left alone — deleting it lost that tab's work
 * with nothing pending anywhere to put it back (audit 2026-09-22, from
 * review). This tab's held and pending writes still go, and the reload then
 * opens the other tab's design.
 */
export function discardSession(): void {
  unreadableSession = false;
  if (timer) { clearTimeout(timer); timer = null; }
  const othersInSlot = autosaveIsAnotherTabs();
  pending = null;
  lastWritten = null;
  if (!othersInSlot) clearSession();
  seenStamp = null;
  setConflicted(false);
}
