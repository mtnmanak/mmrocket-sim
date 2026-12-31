import { designStateFromSession } from './sessionRestore.js';
import type { MountMotor } from '../model/design.js';
import { loadExMotorExportLibrary } from './exMotors.js';
import { rocketDisplayName, rocketFileStem } from './fileName.js';
import { memoizeExLibrary, orkMotorSet, type ExLibrary, type OrkMotorSetInput } from './orkExportMotors.js';
import { autoDelaySaveNote, exportOrk, ORK_MACH_ALT_LOSS, type OrkExportMotor, type OrkMotorRef } from './orkFile.js';
import { preserveImportedFlightSummaries } from './orkFlightData.js';
import { flushSession, heldSession, peekSession, sessionPayload, SESSION_VERSIONS, type SessionState } from './session.js';
import { noteFlags } from './importNotes.js';
import { stableJson } from './dirtyState.js';
import { conditionsKeyOf, shortHash } from './simReport.js';
import { syncActiveConfig } from './configSync.js';
import { physicsKeyOf } from './designDerivation.js';
import { DEFAULT_CONDITIONS, type LaunchConditions } from './launchConditions.js';
import { withoutWarningAcks } from './warningAck.js';
import { hasStageParts } from '../tree/treeModel.js';

export const recoveryJsonReceipt = 'The design could not be written as an .ork. This is a recovery JSON file. '
  + 'Browser-only warning acknowledgements may be omitted.';

type DelayInputs = Pick<SessionState, 'tree' | 'mountMotors' | 'savedConfigs' | 'measured' | 'activeConfigId' | 'launch' | 'detachedOverrides'>;

function autoDelayKey(s: DelayInputs, tree: unknown, launch: unknown): string {
  return shortHash(stableJson([tree, s.mountMotors, s.savedConfigs, s.measured, s.activeConfigId, launch, s.detachedOverrides]));
}

/** Bind cached delay evidence to the inputs that can change weighed hardware. */
export function autoDelayHardwareKey(s: DelayInputs): string {
  return autoDelayKey(s, autoDelayTree(s.tree), s.launch);
}

function autoDelayTree(tree: DelayInputs['tree']) {
  const { legacyPositionCheck: _check, ...hardware } = withoutWarningAcks(tree);
  return hardware;
}

/** Compare one resolved configuration while retaining the existing on-disk stamp. */
export function autoDelayConfigKey(s: DelayInputs): string {
  const { name: _name, components, ...root } = autoDelayTree(s.tree);
  // A stored session may lack launch (restore falls back to the defaults the same way); never throw in autosave.
  const launch = (s.launch as LaunchConditions | null | undefined) ?? DEFAULT_CONDITIONS;
  return autoDelayKey(s, { ...root, components: physicsKeyOf(components) }, conditionsKeyOf(launch));
}

/** The restore-time negative-delay clamp's note code (ejectionDelay.ts). */
const DELAY_CLAMP = 'I11.negative-delay';
/** The staging times of an old .CDX1 import (cdx1StagingCheck.ts): it names them and replaces nothing, so it travels too. */
const OLD_STAGING = 'I11.rasaero-staging';

/**
 * THE WAY OUT OF A CRASH (audit 2026-09-22).
 *
 * The autosave is the only copy of unsaved work, and when the app throws while
 * rendering there is no Save button left to press: a data-dependent throw with
 * a persisted tab crash-looped every reload, and the only escape anyone had —
 * clearing the site's data — also destroyed the run history and the imported
 * motors. The root error boundary (components/AppBoundary.tsx) offers this
 * download before it offers to start fresh.
 *
 * It builds the .ork from the stored session (or the newer write this tab
 * holds after a conflict or storage failure), with none of App's state — App
 * is what just failed. Its motors go through the mapping App's Save uses
 * (services/orkExportMotors.ts), which imports nothing of App's: it kept a
 * copy of its own until audit 2026-09-30 (item 23), and the copy drifted.
 * File-owned summaries for surviving configurations travel as historical
 * results. Saved browser runs stay in this browser. If the design cannot be written as an .ork at all — the
 * writer may be what threw — the autosave's own bytes are handed over as JSON
 * instead, so nothing the browser holds is ever withheld.
 */

export interface AutosaveFile {
  /** Suggested file name, extension included. */
  name: string;
  data: string;
  mime: string;
  extension: string;
  description: string;
  /** False when the .ork could not be built and this is the raw autosave. */
  ork: boolean;
  /** Whether the app's component limit permits reopening the exported design. */
  reopenable?: boolean;
  notes: string[];
}

/**
 * One configuration's motors for the writer (orkExportMotors.orkMotorSet): the
 * matched records, the file's own references on mounts that have nothing
 * matched, and the pad mass kept on the primary mount only. Each Auto mount
 * goes out at the delay it flew — what a Save writes — from the copy App keeps
 * with the autosave (SessionState.flownAutoDelays), since the runs that say
 * are judged against a build this path does not have; with none it keeps its
 * provisional delay. `first` is the order a Save builds the same set in, which
 * decides a same-stage tie for the pad mass: the working set's loaded motors
 * first, a stored configuration's references first.
 */
function motorSet(
  s: SessionState,
  configKey: string,
  motors: Record<string, MountMotor> | undefined,
  refs: Record<string, OrkMotorRef> | undefined,
  first: OrkMotorSetInput['first'],
  configIgnitions: OrkMotorSetInput['ignitions'],
  exLibrary: ExLibrary,
): Record<string, OrkExportMotor> {
  return orkMotorSet({
    records: motors ?? {}, refs, tree: s.tree, flown: s.flownAutoDelays, configKey, exLibrary, first,
    ignitions: { ...s.tree.ignitionDefaults, ...configIgnitions },
  });
}

/** Before stamps existed, unweighed tables already qualified their delays. */
export function verifiedAutosaveDelays(s: SessionState): SessionState['flownAutoDelays'] {
  if (!s.flownAutoDelays) return undefined;
  if (s.flownAutoDelayHardwareKey !== undefined) {
    // Older saves stamped the entire root. Accept that stamp against its original inputs.
    return s.flownAutoDelayHardwareKey === autoDelayHardwareKey(s)
      || s.flownAutoDelayHardwareKey === autoDelayKey(s, s.tree, s.launch) ? s.flownAutoDelays : undefined;
  }
  const weighed = [s.mountMotors, ...s.savedConfigs?.map(c => c.motors) ?? [],
    s.unmatchedRefs, ...s.savedConfigs?.map(c => c.unmatchedRefs) ?? []]
    .some(records => Object.values(records ?? {}).some(m => (m.padMassKg ?? 0) > 0));
  return weighed ? undefined : s.flownAutoDelays;
}

/** The stored session as an .ork document. Throws whatever the writer throws. */
export function autosaveToOrk(s: SessionState): { xml: string; notes: string[]; reopenable: boolean } {
  const flownAutoDelays = verifiedAutosaveDelays(s);
  if (flownAutoDelays !== s.flownAutoDelays) s = { ...s, flownAutoDelays };
  // A negative delay clamped on restore (I11) loses nothing: the .ork carries the
  // clamped 0 s and the caution travels with the file. Any other repair keeps the
  // raw autosave (integration review, 1 Nov 2026: M4's clamp × M2's recovery notes).
  const clamps = noteFlags(s.treeRestoreNotes ?? []).filter(f => f.kind === DELAY_CLAMP).map(f => f.text);
  if ((s.treeRestoreNotes ?? []).some(t => !clamps.includes(t))) throw new Error('The recovery .ork would omit repaired autosave data; keep the raw autosave.');
  // A damaged root must still fall back to the original recovery bytes.
  if (!Array.isArray(s.tree?.components)) throw new Error('Unreadable autosave tree');
  // The crash path never mounts App; it must normalize and migrate independently.
  const restored = designStateFromSession(s, { legacyMaxMotorLengthM: null });
  if (!restored.refused && restored.restoreNoteTiers.some(note => (note.tier === 'caution' || note.tier === 'danger') && note.kind !== DELAY_CLAMP && note.kind !== OLD_STAGING)) {
    throw new Error('The recovery .ork would replace repaired autosave data; keep the raw autosave.');
  }
  // Refusal protects rendering, not recovery: export the stored logical tree
  // without expanding instances or substituting the starter design.
  if (!restored.refused) s = { ...restored.session!, ...restored.state };
  const active = s.savedConfigs?.find((c) => c.id === s.activeConfigId);
  const exLibrary = memoizeExLibrary(loadExMotorExportLibrary);
  const motors = motorSet(s, s.activeConfigId ?? '', s.mountMotors, s.unmatchedRefs ?? active?.unmatchedRefs, 'records',
    (active ?? s.detachedOverrides)?.ignitions, exLibrary);
  const configs = syncActiveConfig(s.savedConfigs ?? [], s.activeConfigId ?? null,
    { tree: s.tree, motors: s.mountMotors ?? {}, unmatchedRefs: s.unmatchedRefs ?? active?.unmatchedRefs ?? {} }).map((c) => ({
    id: c.id, name: c.name, isDefault: c.isDefault,
    ...(c.stageActiveness ? { stageActiveness: c.stageActiveness } : {}),
    ...(c.motorLoadoutRefusal ? { motorLoadoutRefusal: c.motorLoadoutRefusal } : {}),
    ...(c.statedGuides ? { statedGuides: c.statedGuides } : {}),
    motors: motorSet(s, c.id, c.motors, c.unmatchedRefs, 'refs', c.ignitions, exLibrary),
    ...(c.ignitions ? { ignitions: c.ignitions } : {}),
    ...(c.deployments ? { deployments: c.deployments } : {}),
    ...(c.separations ? { separations: c.separations } : {}),
    ...(c.nozzles ? { nozzles: c.nozzles } : {}),
    ...(c.stageMassOverrides ? { stageMassOverrides: c.stageMassOverrides } : {}),
  }));
  // The writer replaces the active row's stored motors with the live set.
  const notes = [...new Set([...clamps, ...restored.restoreNoteTiers.filter(note => note.kind === OLD_STAGING).map(note => note.text), ...[...Object.values(motors), ...(configs ?? [])
    .filter(c => c.id !== s.activeConfigId).flatMap(c => Object.values(c.motors))]
    .map(m => autoDelaySaveNote(m, '.ork', 'recovery')).filter((n): n is string => n !== null)])];
  if (restored.refused) notes.push('This design exceeds the app’s expanded component limit and cannot be opened here. Keep the file for recovery or attach it to a bug report.');
  let omitted = false;
  if (s.fileMachAlt?.length) notes.push(ORK_MACH_ALT_LOSS);
  const xml = exportOrk({
    allowEmptyRecovery: true,
    notes,
    onOmittedMotor: () => { omitted = true; },
    name: rocketDisplayName(s.tree.name),
    tree: s.tree,
    // The working set's references are the SESSION's own, as a reload reads
    // them (configSync.restoreUnmatchedRefs), and the active configuration's
    // only for a session written before it kept them (seam review of audit
    // 2026-09-22): a design with no configurations keeps them nowhere else,
    // and its recovery file lost the motor. A matched record still wins its
    // mount (orkMotorSet).
    motors,
    launch: s.launch,
    configs,
    flightData: preserveImportedFlightSummaries(s.importedDocument, configs, undefined, notes),
    activeConfigId: s.activeConfigId ?? null,
    workingOverrides: s.detachedOverrides,
    ...(s.measured ? { measured: s.measured } : {}),
  });
  if (omitted) throw new Error('The recovery .ork would omit a motor; keep the complete raw autosave.');
  const hasParts = hasStageParts(s.tree);
  if (!hasParts) notes.push('This recovery file holds settings only because the design was empty.');
  return { xml, notes, reopenable: hasParts && !restored.refused && !noteFlags(notes).some(note => note.kind === 'I03.part-limit') };
}

/**
 * The autosaved design as a file to hand the user: an .ork when it can be
 * written, the raw autosave (.json) when it cannot, null when there is none.
 * Flushes first — the last edit before the crash may still be in the 400 ms
 * debounce.
 */
export function autosavedDesignFile(): AutosaveFile | null {
  flushSession();
  // While another tab holds the slot, this tab's design is the write the
  // conflict is holding back — that is the one to hand over, not the slot's.
  // It was made by this build, like an autosave: without the same version stamps it reads as a design of an old one.
  const pending = heldSession();
  const held = pending && { ...pending, ...SESSION_VERSIONS };
  let raw = sessionPayload();
  try {
    // Keep plugged delays legible just as the autosave does (audit 2026-10-11, S1d-7).
    if (held) raw = JSON.stringify(held, (_key, v) => v === Infinity ? 'Infinity' : v);
  } catch {
    // A held edit can be unserializable; keep the stored recovery bytes.
  }
  try {
    // peek, not load: reading the slot for the user must not make another
    // tab's write this tab's own, which "Start fresh" would then delete.
    const s: SessionState | null = held ? { ...held, savedAt: Date.now() } : peekSession();
    if (s) {
      const { xml, notes, reopenable } = autosaveToOrk(s);
      return {
        name: `${rocketFileStem(s.tree.name)}-autosave.ork`,
        data: xml,
        notes,
        reopenable,
        mime: 'application/octet-stream',
        extension: '.ork',
        description: 'OpenRocket design',
        ork: true,
      };
    }
  } catch {
    // Fall through to the bytes as stored.
  }
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as SessionState | null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const tree = parsed.tree && typeof parsed.tree === 'object' ? withoutWarningAcks(parsed.tree) : parsed.tree;
      if (tree !== parsed.tree || Object.hasOwn(parsed, 'warningAckDesignId') || Object.hasOwn(parsed, 'warningAckReservedNodeId')) {
        const { warningAckDesignId: _id, warningAckReservedNodeId: _reservedId, ...file } = parsed;
        raw = JSON.stringify({ ...file, tree });
      }
    }
  } catch {
    // Preserve recovery bytes if the autosave itself cannot be read as JSON.
  }
  return {
    name: 'rocket-autosave.json',
    data: raw,
    mime: 'application/json',
    extension: '.json',
    description: 'MMRocket Sim autosave',
    ork: false,
    notes: [],
  };
}
