import { noticeEqual, INITIAL_UNITS } from '../prefs/units.js';
import { InflatedFileTooLargeError } from './zipMember.js';
import { designFileOpenFailure, designFileTooLarge, openDesignFile } from './designFile.js';
import { planImport, resolveImportMotors, type ImportedDesign, type ImportMotorLookups, type ImportPlan } from './importApply.js';
import { DEFAULT_CONDITIONS, DEFAULT_TIME_STEP_S, flownMaxFlightTimeS, type LaunchConditions } from './launchConditions.js';
import { noticeNumber } from '../prefs/units.js';
import { infoLine } from './importNotes.js';
import { XmlBudgetExceededError } from './xmlParse.js';
import { MOTOR_DB } from './motorDb.js';
import { matchImportedMotor, type MotorMatchResult, type resolveDbRow } from './motorMatch.js';
import type { OrkMotorRef } from './orkFile.js';
import { loadBundledPresets, type Preset } from './presets.js';
import {
  APP_DEFAULT_AERO, refuseIfAborted, simulateDesign, SimulateDesignError, type SimulateDesignOptions, type SimulateDesignResult,
} from './simulateDesign.js';
import { bundledOnlyFetchSpec, fetchMotorSpec } from './thrustcurve.js';
import { statedWeightTextFor } from './unitText.js';
import { exNozzleEntry, publishedExitSync } from './nozzleDb.js';
import { flightDesignFingerprint } from './designFingerprint.js';
import { loadExMotors } from './exMotors.js';

/**
 * ONE DESIGN FILE, START TO FINISH, WITH NO REACT MOUNTED (2026-10-01;
 * response-2026-10-01b § 3.2). Bytes → the app's Open… (designFile.ts's door:
 * size refusal, importer, name fallback) → App's `applyImported` without its
 * setters (every motor resolved, importApply's planImport) → simulateDesign,
 * which settles a legacy pad mass and flies the Launch button's own path.
 *
 * What the app's open writes and this does not: the open sequence, the undo
 * history, the saved mark, the session-only notes and the shroud-conversion
 * offer — none of them changes what flies. App.simulate.test.tsx opens the same
 * files in the mounted app and holds the two to the same plan fingerprint and
 * the same bytes.
 *
 * SHIPPED DATA ONLY, BY DEFAULT. The app's open links parts against this
 * browser's custom presets as well as the shipped catalogue, and reads a
 * motor's curve from this browser's cache before the shipped bundle,
 * downloading what the bundle lacks. A headless run reads the bundled presets
 * and the bundled external curves (`network: 'forbid'`), plus this file's
 * validated embedded EX snapshots without writing any browser library. Its answer does not
 * depend on which browser ran it; a motor the bundle cannot fly is reported
 * unloaded in the import note, as the app reports one it cannot download.
 * Catalogue rows are shipped too (2026-10-01): live dimensions change the
 * motor's length and CG even with a bundled curve. The importers and matcher
 * share MOTOR_DB on this path; App's Open keeps its live-catalogue default.
 *
 * A CANCEL (`signal`) is checked before the parse and before every motor
 * reference is matched, is refused by the kernel lock after the last, and is
 * handed to any download `network: 'allow'` makes; it rejects with the
 * caller's abort, never with a SimulateDesignError
 * (simulateDesign.refuseIfAborted).
 */

export interface SimulateFileOptions extends SimulateDesignOptions {
  /** Hosts that discard the run fingerprint can skip the digest. */
  computeDesignFingerprint?: boolean;
  /** Host policy (API): override the uploaded limit, with an import disclosure. */
  maxFlightTimeS?: number;
  /** Optional inflated XML cap; absent retains the browser default. */
  maxInflatedBytes?: number;
  /** The Launch panel's conditions the file's own are merged onto (planImport's). Default DEFAULT_CONDITIONS. */
  launch?: LaunchConditions;
  /** The parts catalogue a file's parts link against. Default: the shipped presets only (`loadBundledPresets`). */
  presets?: readonly Preset[];
  /**
   * 'forbid' (default): external curves come from the shipped bundle only;
   * embedded EX snapshots come directly from the file. No request or cache read.
   * 'allow': the app's own path (cache, bundle, then thrustcurve.org).
   */
  network?: 'forbid' | 'allow';
  /** Advanced/tests: replaces the per-reference matcher (resolveImportMotors' own injection point). */
  match?: (ref: OrkMotorRef) => Promise<MotorMatchResult>;
  /**
   * A host's display rule for the design's name, applied once after the open
   * names it (the filename fallback reads the full name) and before the plan,
   * so the import note, the flight and every result read the same name.
   * Absent (the app), the name stands as opened.
   */
  designName?: (name: string) => string;
}

export interface SimulateFileResult extends SimulateDesignResult {
  /** The open as App would have applied it: the snapshot its saved mark is taken over, the note, the references. */
  plan: ImportPlan;
  /** The import note App shows after the open. */
  importNote: ImportPlan['note'];
  /**
   * Present when the host raised the browser's Time step setting after import.
   * Both values are requested integration ceilings.
   */
  timeStepFloor?: { appStepS: number; flownStepS: number };
}

export interface TimedSimulateFileResult extends SimulateFileResult {
  /** Wall time, not CPU: includes event-loop waiting and any host-side lock contention. */
  timing: { parseMs: number; flyMs: number; totalMs: number };
}

/**
 * The file door every headless operation shares: the size refusal, the cancel
 * check, the bundled presets and the importer with the shipped catalogue rows
 * and curves (the `.CDX1` stated-weight back-out included). Both simulateFile
 * and describeFile open through here, so one upload reads the same either way.
 */
export async function openHeadlessDesign(
  data: ArrayBuffer | Uint8Array, fileName: string,
  opts: Pick<SimulateFileOptions, 'signal' | 'presets' | 'aero' | 'units' | 'maxInflatedBytes' | 'network' | 'designName'>
    & { legacyRktDefaults?: boolean } = {},
): Promise<ImportedDesign> {
  const tooBig = designFileTooLarge(data.byteLength, fileName);
  if (tooBig) throw new SimulateDesignError('file', tooBig);
  refuseIfAborted(opts.signal);
  const buffer = data instanceof Uint8Array
    ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
    : data;
  const presets = opts.presets ?? await loadBundledPresets();
  let imported: ImportedDesign;
  try {
    const aero = opts.aero ?? APP_DEFAULT_AERO;
    // The curve load planHeadlessImport's default match flies, so a .CDX1's stated launch
    // weight is backed out with the mass that flight carries.
    imported = await openDesignFile(buffer, fileName, { units: opts.units ?? INITIAL_UNITS, maxInflatedBytes: opts.maxInflatedBytes, presets, distanceUnit: (opts.units ?? INITIAL_UNITS).altitude,
      horizontalDistanceUnit: (opts.units ?? INITIAL_UNITS).distance,
      aeroChoice: aero.aeroMode === 'classic' ? (aero.effectiveKbf ? 'kbf' : 'eb') : aero.aeroMode,
      catalogue: opts.network === 'allow' ? undefined : MOTOR_DB, legacyRktDefaults: opts.legacyRktDefaults,
      flownSpec: opts.network === 'allow' ? (m, d) => fetchMotorSpec(m, d, opts.signal, { units: opts.units })
        : (m, d) => bundledOnlyFetchSpec(m, d, undefined, opts.units) });
  } catch (e) {
    if (e instanceof XmlBudgetExceededError) throw e;
    if (opts.maxInflatedBytes !== undefined && e instanceof InflatedFileTooLargeError) throw e;
    throw new SimulateDesignError('parse', designFileOpenFailure(fileName, e), { cause: e });
  }
  const { designName } = opts;
  if (designName) {
    if (imported.tree.name !== undefined) imported.tree.name = designName(imported.tree.name);
    imported.name = designName(imported.name);
  }
  return imported;
}

/** A design file's bytes, flown as the app opens and launches it. The size is refused before anything is parsed. */
export async function simulateFile(
  data: ArrayBuffer | Uint8Array, fileName: string, opts: SimulateFileOptions = {},
): Promise<TimedSimulateFileResult> {
  const now = opts.now ?? (() => performance.now());
  const started = now();
  const imported = await openHeadlessDesign(data, fileName, opts);
  const parsed = now();
  const out = await simulateImported(imported, opts, true);
  const finished = now();
  return { ...out, timing: { parseMs: parsed - started, flyMs: finished - parsed, totalMs: finished - started } };
}

/**
 * Every step of the open after the parse, without the Launch: each motor the
 * file names resolved (bundled rows and curves unless `network: 'allow'`), then
 * App's planImport — the configuration to open, its conditions, the import
 * note. Shared by simulateImported and describeFile.
 */
export async function planHeadlessImport(
  imported: ImportedDesign,
  opts: Pick<SimulateFileOptions, 'signal' | 'match' | 'network' | 'units' | 'launch' | 'mountName' | 'boundNumberedMountName' | 'minTimeStepS'>
    & { hostSetsMaxFlightTime?: boolean; legacyRktDefaults?: boolean } = {},
  /** The caller uses this import once: its raw curve members are released before the flight. */
  ownsImport = false,
): Promise<ImportPlan> {
  const { signal, legacyRktDefaults } = opts;
  // 'allow' is the app's own curve path with the caller's signal on the
  // download (fetchMotorSpec's third argument); nothing else about it changes.
  // Browser-local EX entries are not shipped inputs (audit 2026-10-11, S7a-6).
  const match = opts.network === 'allow'
    ? (ref: OrkMotorRef, resolveRow: typeof resolveDbRow, lookups: ImportMotorLookups) => matchImportedMotor(ref, {
      units: opts.units, legacyRktDefaults, resolveRow, ...lookups,
      fetchSpec: (m, d, digest) => fetchMotorSpec(m, d, signal, { digest, units: opts.units }),
    })
    : (ref: OrkMotorRef, resolveRow: typeof resolveDbRow, lookups: ImportMotorLookups) => matchImportedMotor(ref, { catalogue: MOTOR_DB, units: opts.units, legacyRktDefaults, resolveRow, ...lookups,
      fetchSpec: (m, d, digest) => bundledOnlyFetchSpec(m, d, digest, opts.units), exMotors: [] });
  // The awaits of an open: every motor the file names, resolved — none after a
  // cancel. A download the cancel cut short is reported by the matcher as an
  // unloaded motor; the kernel lock (simulateDesign's withKernel) then refuses
  // the aborted caller before anything is built, so it still ends as the
  // cancel it was, not as a design with a motor missing.
  const resolved = await resolveImportMotors(ownsImport ? imported : { ...imported }, (ref, resolveRow, lookups) => {
    refuseIfAborted(signal);
    return opts.match ? opts.match(ref) : match(ref, resolveRow, lookups);
  }, undefined, { legacyRktDefaults, units: opts.units });
  // What goes on screen, decided as App decides it: the file's conditions
  // merged onto the panel's, the configuration to open, the import note.
  return planImport(imported, resolved, {
    launch: opts.launch ?? DEFAULT_CONDITIONS, text: statedWeightTextFor(opts.units ?? INITIAL_UNITS), units: opts.units, headless: true,
    mountName: opts.mountName, boundNumberedMountName: opts.boundNumberedMountName, hostSetsMaxFlightTime: opts.hostSetsMaxFlightTime,
    minTimeStepS: opts.minTimeStepS,
  });
}

/**
 * An already-parsed, already-named design (an importer's result after the name
 * fallback) → the flight: every step of the open after the parse, then the
 * Launch. `simulateFile` is `openDesignFile` + this.
 */
export async function simulateImported(
  imported: ImportedDesign, opts: SimulateFileOptions = {}, ownsImport = false,
): Promise<SimulateFileResult> {
  const limit = opts.maxFlightTimeS === undefined ? undefined : flownMaxFlightTimeS(opts);
  if (limit !== undefined) {
    // The host supplies the flown limit; the panel's intermediate clamp and
    // its edit instructions do not describe this operation.
    const clamps = new Set(imported.noteTiers?.filter(line => line.kind === 'I25.clamped'
      && line.text.includes('Maximum flight time field')).map(line => line.text));
    const { notes, noteTiers } = imported;
    const shown = { notes: notes.filter(text => !clamps.has(text)), noteTiers: noteTiers?.filter(line => !clamps.has(line.text)) };
    // An owned import is changed in place: a copy would leave its raw curves held by the original.
    imported = ownsImport ? Object.assign(imported, shown) : { ...imported, ...shown };
  }
  const plan = await planHeadlessImport(imported, { ...opts, hostSetsMaxFlightTime: limit !== undefined }, ownsImport);
  const { tree, mountMotors, launch, measured, savedConfigs, activeConfigId, detachedOverrides } = plan.snapshot;
  // The plan may choose a different configuration and replace the file's launch settings.
  const appStepS = launch.timeStepS ?? DEFAULT_TIME_STEP_S;
  const fileLimit = flownMaxFlightTimeS(launch);
  if (opts.minTimeStepS !== undefined && appStepS < opts.minTimeStepS) launch.timeStepS = opts.minTimeStepS;
  if (limit !== undefined) launch.maxFlightTimeS = limit;
  const flownStepS = launch.timeStepS ?? DEFAULT_TIME_STEP_S;
  const timeStepFloor = flownStepS > appStepS ? { appStepS, flownStepS } : undefined;
  const effectiveLimit = flownMaxFlightTimeS(launch);
  const limitNote = (flown: boolean) => {
    if (noticeEqual(fileLimit, effectiveLimit)) return;
    const text = flown
      ? `This API overrides the file's Maximum flight time; flown at ${noticeNumber(effectiveLimit, 6)} s.`
      : `This API uses a Maximum flight time of ${noticeNumber(effectiveLimit, 6)} s instead of the file's setting. The flight was refused.`;
    plan.note = { ...plan.note, text: `${plan.note.text}\n${text}`,
      group: { ...plan.note.group, lines: [...plan.note.group.lines, infoLine(text)] } };
  };
  try {
    const out = await simulateDesign(
      { tree, mountMotors, launch, measured, savedConfigs, activeConfigId, detachedOverrides, unmatchedRefs: plan.unmatchedRefs },
      { ...opts, motorCatalogue: opts.network === 'allow' ? undefined : MOTOR_DB, publishedExit: opts.publishedExit ?? (id => {
        if (!id.startsWith('ex:')) return publishedExitSync(id, opts.network === 'allow' ? undefined : MOTOR_DB);
        const embedded = plan.embeddedExMotors?.find(m => m.motorId === id);
        if (embedded) return exNozzleEntry(embedded)?.exitDiameterM ?? null;
        return opts.network === 'allow' ? publishedExitSync(id) : null;
      }) });
    if (opts.computeDesignFingerprint !== false) {
      const library = opts.network === 'allow' ? loadExMotors() : [];
      const exById = new Map([...library, ...plan.embeddedExMotors ?? []].map(ex => [ex.motorId, ex]));
      const fingerprint = await flightDesignFingerprint(out.state, [...exById.values()]);
      refuseIfAborted(opts.signal);
      if (fingerprint) out.run.designFingerprint = fingerprint;
    }
    limitNote(true);
    return { ...out, plan, importNote: plan.note, ...(timeStepFloor ? { timeStepFloor } : {}) };
  } catch (e) {
    // The import note is often the reason ("matched no motor in the motor
    // database"), so a refusal carries it.
    if (e instanceof SimulateDesignError) {
      limitNote(false);
      throw new SimulateDesignError(e.kind, e.message, { cause: e.cause, importNote: plan.note });
    }
    throw e;
  }
}
