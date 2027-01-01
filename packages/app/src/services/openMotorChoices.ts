import { INITIAL_UNITS, type UnitSelection } from '../prefs/units.js';
import { tooWideExitNote } from './exitWidth.js';
import type { MountMotor, SavedConfig } from '../model/design.js';
import { overrideFor } from './flightState.js';
import { ownEntry } from './ownEntry.js';
import { savedConfigLabel } from '../model/design.js';
import { appliedFileDelayNotes, applyRktIgnitions, motorOpenCautions, type ImportedDesign, type ResolvedImportMotors } from './importApply.js';
import { getCatalogue, getCatalogueOverlay, type MotorDbEntry } from './motorDb.js';
import type { OrkMotorRef } from './orkFile.js';
import { catalogueCurveNote, fetchSpecByDigest, fileCustomDelay, fileMotorIdentity, fileUnsoldDelay, matchingExMotors, MOTOR_LENGTH_TOLERANCE_MM, mountMotorFromDb, namesOtherMaker, type MotorMatchDeps } from './motorMatch.js';
import { exToDbEntry, exToMotorSpec, type ExMotor } from './exMotors.js';
import { looseDesignation } from './designationText.js';
import { defaultDelay } from './thrustcurve.js';
import { canDrillToDelay, delayPolicy, fixedPluggedOnly, listedDmsDelayOutsideRange, policyDelayOptions } from './motorDelayPolicy.js';
import { cachedMountMotorCount, findNode, kernelStageIdByNode, motorMounts, mountName } from '../tree/treeModel.js';
import { knownIgnitionEvent } from './ignitionEvent.js';
import { lookupTable } from './xmlUtil.js';
import type { DesignSnapshot } from './dirtyState.js';
import { motorFitWarnings, refreshFileMotorIds } from './motorFitWarnings.js';
import { noteFlags, tierLines, type ImportNote } from './importNotes.js';
import { resolveRktStaging } from './rocksimFile.js';
import { cdx1StagingGapNote } from './rasaeroFile.js';

function stillFitsQuestion(ref: OrkMotorRef, offered: MotorDbEntry, dimensions: Pick<MotorDbEntry, 'diameter' | 'length'>): boolean {
  // An original offer may already differ from the file's stated dimensions.
  // Keep it if the live row still fits that evidence or is at least as close.
  const diameter = ref.diameter * 1000;
  const length = ref.length * 1000;
  return (!(diameter > 0) || Math.abs(dimensions.diameter - diameter) <= Math.max(1.5, Math.abs(offered.diameter - diameter)))
    && (!(length > 0) || Math.abs(dimensions.length - length) <= Math.max(MOTOR_LENGTH_TOLERANCE_MM, Math.abs(offered.length - length)));
}

const loadedDimensions = (motor: MountMotor) => ({ diameter: motor.spec.diameter * 1000, length: motor.spec.length * 1000 });

export class OpenMotorOffersChanged extends Error {
  readonly questionKey: string;
  readonly candidates: MotorDbEntry[];

  constructor(questionKey: string, candidates: MotorDbEntry[]) {
    super('The motor catalogue changed. Choose from the updated options for this mount.');
    this.questionKey = questionKey;
    this.candidates = candidates;
  }
}

export interface OpenMotorIdentity {
  key: string;
  ref: OrkMotorRef;
  candidates: MotorDbEntry[];
  locations: { configId: string | null; mountId: string; ref: OrkMotorRef; candidates?: readonly MotorDbEntry[]; makerNote?: string }[];
  carriedBy: string[];
}

export type OpenMotorChoice = { kind: 'catalogue'; motor: MotorDbEntry }
  | { kind: 'ex'; motor: ExMotor } | { kind: 'empty' };
export type OpenMotorState = Pick<DesignSnapshot, 'mountMotors' | 'savedConfigs'> & {
  unmatchedRefs: Record<string, OrkMotorRef>;
};

/** Answers establish file origin only at the locations named by the file question. */
export function refreshOpenMotorFileIds(tree: DesignSnapshot['tree'], state: OpenMotorState,
  activeConfigId: string | null, groups: OpenMotorIdentity[]): DesignSnapshot['tree'] {
  const changedMounts = new Set<string>();
  const answered = new Map<string | null, Set<string>>();
  for (const group of groups) for (const { configId, mountId } of group.locations) {
    changedMounts.add(mountId);
    let mounts = answered.get(configId);
    if (!mounts) answered.set(configId, mounts = new Set());
    mounts.add(mountId);
  }
  const previousIds = new Map([...changedMounts].map(id => {
    const ids = findNode(tree, id)?.['fileMotorIds'];
    return [id, new Set(Array.isArray(ids) ? ids : [])];
  }));
  const sets = [{ configId: activeConfigId, motors: state.mountMotors },
    ...state.savedConfigs.map(c => ({ configId: c.id, motors: c.motors }))];
  const fileSets = sets.map(({ configId, motors }) => Object.fromEntries(Object.entries(motors).filter(([mountId, motor]) => {
    if (!changedMounts.has(mountId)) return false;
    // Keep other known file choices on this mount, but do not promote an
    // unrelated working/link motor just because it shares the answered mount.
    return previousIds.get(mountId)!.has(motor.meta.motorId ?? motor.meta.exMotorId)
      || answered.get(configId)?.has(mountId);
  })));
  return refreshFileMotorIds(tree, fileSets, false, changedMounts);
}

const identityKey = (ref: OrkMotorRef, candidates: readonly MotorDbEntry[]) => JSON.stringify([
  ref.manufacturer.trim().toLowerCase(), ref.designation.trim().toLowerCase(),
  ref.diameter, ref.length, ref.digest ?? '', candidates.map(m => m.motorId),
]);

// @atestani TRF #162, Eric 2026-10-06: a question belongs to the file identity,
// including configurations not on screen, rather than to the substituted motor.
export function collectOpenMotorIdentities(
  imported: ImportedDesign, resolved: ResolvedImportMotors, snapshot: DesignSnapshot,
): OpenMotorIdentity[] {
  const groups = new Map<string, { identity: OpenMotorIdentity; labels: Set<string> }>();
  const sets: { configId: string | null; motors: Record<string, OrkMotorRef> }[] = (imported.configs ?? []).map(c => ({ configId: c.id, motors: c.motors }));
  if (!imported.chosenConfigId) sets.push({ configId: null, motors: imported.motors });
  const mounts = motorMounts(snapshot.tree);
  const mountNumbers = new Map<string | undefined, number>();
  mounts.forEach((mount, index) => {
    if (!mountNumbers.has(mount.id)) mountNumbers.set(mount.id, index + 1);
  });
  const mountLabels = new Map<string, string>();
  const configLabels = new Map<string | null, string>();
  const count = cachedMountMotorCount(snapshot.tree);
  for (const set of sets) {
    for (const [mountId, ref] of Object.entries(set.motors)) {
      const result = set.configId === (imported.chosenConfigId ?? null)
        ? ownEntry(resolved.working, mountId) : ownEntry(ownEntry(resolved.configResults, set.configId!), mountId);
      // @atestani TRF #162, Eric 2026-10-06: a shared name alone does not
      // authorize replacing an embedded EX or a differently resolved motor.
      if (!result?.motor || !result.otherMaker) continue;
      // Each location must offer the same choices in the same order, including
      // its already loaded default. Separate different file dimensions as well.
      const { candidates } = result.otherMaker;
      const key = identityKey(ref, candidates);
      let group = groups.get(key);
      if (!group) {
        group = { identity: { key, ref, candidates: [...candidates], locations: [], carriedBy: [] }, labels: new Set() };
        groups.set(key, group);
      }
      group.identity.locations.push({ configId: set.configId, mountId, ref, candidates, makerNote: result.otherMakerNote });
      let configuration = configLabels.get(set.configId);
      if (configuration === undefined) {
        const config = snapshot.savedConfigs.find(c => c.id === set.configId);
        configuration = config ? noteText(savedConfigLabel(config, snapshot.tree, undefined, count)) : 'Loaded motors';
        configLabels.set(set.configId, configuration);
      }
      let mount = mountLabels.get(mountId);
      if (mount === undefined) {
        const number = mountNumbers.get(mountId);
        mount = `${noteText(mountName(findNode(snapshot.tree, mountId)))}${number ? ` (mount ${number})` : ''}`;
        mountLabels.set(mountId, mount);
      }
      const label = `${mount} — ${configuration}`;
      if (!group.labels.has(label)) {
        group.labels.add(label);
        group.identity.carriedBy.push(label);
      }
    }
  }
  return [...groups.values()].map(({ identity }) => identity);
}

export async function applyOpenMotorChoices(
  state: OpenMotorState & Pick<DesignSnapshot, 'tree'>, activeConfigId: string | null, groups: OpenMotorIdentity[],
  choices: Record<string, OpenMotorChoice>, fetchSpec?: NonNullable<MotorMatchDeps['fetchSpec']>, units: UnitSelection = INITIAL_UNITS,
  imported?: Pick<ImportedDesign, 'rktStaging' | 'configs' | 'sourceFormat'>,
): Promise<OpenMotorState & Pick<DesignSnapshot, 'tree'> & {
  fitNotes: ImportNote[];
  motorNotes: { removed: Set<string>; added: ImportNote[] };
  stagingNotes?: { previousNotes: string[]; lines: ImportNote[] };
}> {
  // Dec21:S7f-2: the same publication supplies all answered mounts and configurations.
  const catalogue = getCatalogue();
  const overlay = getCatalogueOverlay();
  const liveRow = (motor: MotorDbEntry) => catalogue.find(m => m.motorId === motor.motorId) ?? motor;
  const loadSpec = fetchSpec ?? ((motor, delay, digest) => fetchSpecByDigest(motor, delay, digest, units, overlay));
  const mountMotors = Object.assign(Object.create(null) as Record<string, MountMotor>, state.mountMotors);
  const unmatchedRefs = { ...state.unmatchedRefs };
  const savedConfigs = state.savedConfigs.map(c => ({ ...c, motors: Object.assign(Object.create(null) as Record<string, MountMotor>, c.motors) }));
  const stageOfMount = kernelStageIdByNode(state.tree);
  const replace = async (motors: Record<string, MountMotor>, mountId: string,
    ref: OrkMotorRef, choice: OpenMotorChoice, group: OpenMotorIdentity, makerNote?: string) => {
    const old = overrideFor(motors, mountId);
    if (choice.kind === 'empty') { delete motors[mountId]; return; }
    const offersChanged = () => {
      const candidates = group.candidates.flatMap(candidate => {
        const live = liveRow(candidate);
        let replacement = false;
        const fits = group.locations.every(location => {
          const offered = location.candidates?.find(m => m.motorId === candidate.motorId) ?? candidate;
          const fitsSet = (set: Record<string, MountMotor>) => {
            const loaded = overrideFor(set, location.mountId);
            if (loaded?.meta.motorId === candidate.motorId) return stillFitsQuestion(location.ref, offered, loadedDimensions(loaded));
            replacement = true;
            return stillFitsQuestion(location.ref, offered, live);
          };
          const config = state.savedConfigs.find(c => c.id === location.configId);
          return (!config || fitsSet(config.motors)) && (location.configId !== activeConfigId || fitsSet(state.mountMotors));
        });
        return fits ? [replacement ? live : candidate] : [];
      });
      throw new OpenMotorOffersChanged(group.key, candidates);
    };
    // @atestani TRF #162, Eric 2026-10-06: accepting the loaded motor only
    // silences its question; its file delay and offline curve are already valid.
    if (choice.kind === 'catalogue' && choice.motor.motorId === old?.meta.motorId) {
      if (!stillFitsQuestion(ref, choice.motor, loadedDimensions(old))) offersChanged();
      const { openNote, ...kept } = old;
      const remaining = openNote?.split('\n').filter(line => line !== makerNote).join('\n');
      Object.defineProperty(motors, mountId, { value: remaining ? { ...kept, openNote: remaining } : kept,
        enumerable: true, writable: true, configurable: true });
      return;
    }
    const catalogueRow = (offered: MotorDbEntry): MotorDbEntry => {
      const live = liveRow(offered);
      return stillFitsQuestion(ref, offered, live) ? live : offersChanged();
    };
    const db = choice.kind === 'ex' ? exToDbEntry(choice.motor) : catalogueRow(choice.motor);
    const previousDelay = old?.meta.autoDelay ? defaultDelay(db) ?? 0 : old?.spec.ejectionDelay ?? ref.delay;
    // The chosen EX motor owns its every-delay list, just as it does on open
    // (audit 2026-10-11, S7a-2). Explicit Auto survives the choice as well.
    const delayFor = () => {
      const fallback = defaultDelay(db) ?? 0;
      if (ref.rktEveryDelay) return fallback;
      const policy = delayPolicy(db);
      const customFixed = policy.kind === 'fixed' && !fixedPluggedOnly(policy)
        && (previousDelay === Infinity || Number.isFinite(previousDelay) && previousDelay >= 0);
      // Dec21:S1e-g1: the file's own delay stays when the chosen motor can be drilled to it, listed or not.
      // An Auto mount has no delay of its own: its number is the default of the row as first read.
      return choice.kind === 'ex' || customFixed || policyDelayOptions(db).includes(previousDelay)
        || (!old?.meta.autoDelay && (canDrillToDelay(db, previousDelay) || listedDmsDelayOutsideRange(db, previousDelay))) ? previousDelay : fallback;
    };
    const delay = delayFor();
    // The file's <digest> goes along: on the motor the file named, it is the
    // curve desktop flew (thrustcurve.ts pickDigestFile); on another, it names
    // none of its files and changes nothing.
    const spec = choice.kind === 'ex' ? exToMotorSpec(choice.motor, delay) : await loadSpec(db, delay, ref.digest);
    // Catalogue replacements bind retained fields to the old row. A matching
    // EX choice is the file's motor, just as for a single EX match on open.
    const sameEx = choice.kind === 'ex' && matchingExMotors(ref, [choice.motor]).length === 1;
    const exAuto = ref.rktEveryDelay ? defaultDelay(db) === null : ref.autoDelay;
    const identity = { ...fileMotorIdentity(ref),
      orkMotorId: choice.kind === 'ex' ? sameEx ? db.motorId : '' : old?.meta.motorId ?? '' };
    if (choice.kind === 'catalogue' && namesOtherMaker(ref, db)) delete identity.orkManufacturer;
    const ownMotor = choice.kind === 'ex' ? sameEx
      : !namesOtherMaker(ref, db) && (!old?.meta.orkMotorId || old.meta.orkMotorId === db.motorId)
        && (old?.meta.motorId === db.motorId || looseDesignation(ref.designation.toLowerCase()) === looseDesignation(db.designation.toLowerCase()));
    if (!ownMotor) {
      delete identity.statedNozzleExitM;
      delete identity.cdx1SourceEngine;
    }
    const wideNote = tooWideExitNote(ref.designation, identity.statedNozzleExitM, spec.diameter);
    if (wideNote) delete identity.statedNozzleExitM;
    const motor = mountMotorFromDb(db, spec, delay,
      old?.ignition ?? { event: knownIgnitionEvent(ref.ignitionEvent) ?? 'automatic', delay: ref.ignitionDelay ?? 0 },
      { ...identity, ...(choice.kind === 'ex' ? { exMotorId: choice.motor.motorId } : {}),
        ...(exAuto || (choice.kind === 'catalogue' && (defaultDelay(db) === null
          || (!ref.rktEveryDelay && old?.meta.autoDelay && delayPolicy(db).kind === 'fixed'
            && !fixedPluggedOnly(delayPolicy(db))))) ? { autoDelay: true } : {}) }, catalogue);
    // @atestani TRF #162, Eric 2026-10-06: the weighed-set key must still flag a changed loadout.
    const next = { ...old, ...motor };
    delete next.openNote;
    delete next.fileCustomDelay;
    delete next.fileUnsoldDelay;
    if (choice.kind === 'catalogue') {
      const openNote = await catalogueCurveNote(ref, db, spec);
      if (openNote) next.openNote = openNote;
      const customDelay = fileCustomDelay(ref, motor);
      if (customDelay !== undefined) next.fileCustomDelay = customDelay;
      const unsoldDelay = fileUnsoldDelay(ref, db);
      if (unsoldDelay !== undefined) next.fileUnsoldDelay = unsoldDelay;
    }
    if (wideNote) next.openNote = [next.openNote, wideNote].filter(Boolean).join('\n');
    Object.defineProperty(motors, mountId, { value: next, enumerable: true, writable: true, configurable: true });
  };
  const emptiedByConfig = new Map<string, Set<string>>();
  for (const group of groups) {
    const choice = ownEntry(choices, group.key);
    if (!choice) throw new Error(`Choose a motor for ${noteField(group.ref.manufacturer ?? '')} ${noteField(group.ref.designation)}.`);
    for (const { configId, mountId, ref, candidates, makerNote } of group.locations) {
      if ((imported?.rktStaging || imported?.sourceFormat === 'cdx1') && configId !== null) {
        let emptied = emptiedByConfig.get(configId);
        if (!emptied) { emptied = new Set(); emptiedByConfig.set(configId, emptied); }
        if (choice.kind === 'empty') emptied.add(mountId);
      }
      const offered = choice.kind === 'catalogue'
        ? (candidates ?? group.candidates).find(m => m.motorId === choice.motor.motorId) : undefined;
      if (choice.kind === 'catalogue' && !offered
        || choice.kind === 'ex' && candidates && matchingExMotors(ref, [choice.motor]).length !== 1) {
        throw new Error(`Choose one of the motors offered for ${noteField(ref.manufacturer)} ${noteField(ref.designation)}.`);
      }
      const selected = offered ? { kind: 'catalogue' as const, motor: offered } : choice;
      const config = savedConfigs.find(c => c.id === configId);
      if (config) {
        const old = overrideFor(config.motors, mountId);
        await replace(config.motors, mountId, ref, selected, group, makerNote);
        const stageId = stageOfMount.get(mountId);
        // @atestani TRF #162, Eric 2026-10-06: inactive configurations have
        // no nozzle-follow effect. Clear only a nozzle this configuration owns;
        // an absent stage key leaves nozzle-follow in charge on a later switch.
        // Null clears an owned nozzle instead of inheriting the previous one.
        if (old && old.spec !== config.motors[mountId]?.spec && stageId !== undefined
          && config.nozzles && Object.hasOwn(config.nozzles, stageId) && config.nozzles[stageId] !== 0) {
          config.nozzles = lookupTable({ ...config.nozzles, [stageId]: null });
        }
        if (overrideFor(config.unmatchedRefs, mountId)) {
          config.unmatchedRefs = lookupTable(config.unmatchedRefs ?? {});
          delete config.unmatchedRefs[mountId];
          config.unmatched = Object.values(config.unmatchedRefs).map(r => r.designation);
        }
      }
      if (configId === activeConfigId) {
        await replace(mountMotors, mountId, ref, selected, group, makerNote);
        delete unmatchedRefs[mountId];
      }
    }
  }
  let stagingNotes: { previousNotes: string[]; lines: ImportNote[] } | undefined;
  if (imported?.rktStaging) for (const source of imported.configs ?? []) {
    const emptied = emptiedByConfig.get(source.id);
    if (!emptied) continue;
    const before = state.savedConfigs.find(c => c.id === source.id);
    const config = savedConfigs.find(c => c.id === source.id);
    if (before && config) {
      const staged = resolveRktStaging(imported.rktStaging, state.tree, source, config.motors, before.motors, emptied);
      if (staged) {
        if (config.unmatchedRefs) config.unmatchedRefs = lookupTable(config.unmatchedRefs);
        config.ignitions = applyRktIgnitions(state.tree, staged.ignitions, config.motors, config.unmatchedRefs, config.ignitions);
        const isStaging = (kind: string) => kind === 'I11.rocksim-ignition-source' || kind === 'I11.staging-unresolved'
          || kind === 'I11.staging-plugged' || kind === 'I11.staging-delays';
        const updated = noteFlags(staged.notes).filter(note => isStaging(note.kind));
        if (updated.length || config.stageMassNoteKinds?.some(isStaging)) {
          const previous = (config.stageMassNotes ?? []).map((text, index) => ({
            text, kind: config.stageMassNoteKinds?.[index] ?? 'I17.override-not-applied',
          })).filter(note => !isStaging(note.kind));
          const retained = [...previous, ...new Map(updated.map(note => [note.text, note])).values()];
          config.stageMassNotes = retained.map(note => note.text);
          config.stageMassNoteKinds = retained.map(note => note.kind);
        }
      }
    }
    if (source.id === activeConfigId) {
      const staged = resolveRktStaging(imported.rktStaging, state.tree, source, mountMotors, state.mountMotors, emptied);
      if (!staged) continue;
      applyRktIgnitions(state.tree, staged.ignitions, mountMotors, unmatchedRefs);
      stagingNotes = { previousNotes: staged.previousNotes, lines: tierLines(staged.notes, noteFlags(staged.notes)) };
    }
  }
  if (imported?.sourceFormat === 'cdx1') for (const source of imported.configs ?? []) {
    if (!emptiedByConfig.has(source.id)) continue;
    const config = savedConfigs.find(c => c.id === source.id);
    if (!config) continue;
    const kind = 'I11.staging-unresolved';
    const previous = (config.stageMassNotes ?? []).map((text, index) => ({
      text, kind: config.stageMassNoteKinds?.[index] ?? 'I17.override-not-applied',
    }));
    const previousNotes = previous.filter(note => note.kind === kind).map(note => note.text);
    const active = source.id === activeConfigId;
    const loads = active ? mountMotors : config.motors;
    const gap = cdx1StagingGapNote(state.tree.components, source, (_ref, id) => !!ownEntry(loads, id));
    if (previousNotes.length === (gap ? 1 : 0) && previousNotes[0] === gap) continue;
    const lines: ImportNote[] = gap ? [{ kind, tier: 'caution', text: gap }] : [];
    const retained = [...previous.filter(note => note.kind !== kind), ...lines];
    config.stageMassNotes = retained.map(note => note.text);
    config.stageMassNoteKinds = retained.map(note => note.kind);
    if (active) stagingNotes = { previousNotes, lines };
  }
  const tree = refreshOpenMotorFileIds(state.tree, { mountMotors, savedConfigs, unmatchedRefs }, activeConfigId, groups);
  const fitNotes: ImportNote[] = motorFitWarnings(tree, Object.entries(mountMotors), units)
    .map(w => ({ kind: 'I12.motor-fit', tier: 'caution', text: w.message }));
  // The notice describes the working configuration. Count all its mounts so
  // a line still carried by an unchanged mount keeps the appropriate count.
  const linesFor = (set: Record<string, MountMotor>): ImportNote[] => {
    const motors = Object.values(set);
    return [...motorOpenCautions(motors.map(m => m.openNote)), ...appliedFileDelayNotes(motors)];
  };
  const before = new Set(linesFor(state.mountMotors).map(line => line.text));
  const after = linesFor(mountMotors);
  const afterTexts = new Set(after.map(line => line.text));
  const removed = new Set([...before].filter(text => !afterTexts.has(text)));
  const added = after.filter(line => !before.has(line.text));
  return { mountMotors, savedConfigs, unmatchedRefs, tree, fitNotes, motorNotes: { removed, added }, stagingNotes };
}

/** @atestani TRF #162, Eric 2026-10-06: capture before writing, for one atomic undo step. */
export function commitOpenMotorChoices(next: OpenMotorState, sinks: {
  commitStep: () => void;
  setMountMotors: (motors: Record<string, MountMotor>) => void;
  setSavedConfigs: (configs: SavedConfig[]) => void;
  setUnmatchedRefs: (refs: Record<string, OrkMotorRef>) => void;
}) {
  sinks.commitStep();
  sinks.setMountMotors(next.mountMotors);
  sinks.setSavedConfigs(next.savedConfigs);
  sinks.setUnmatchedRefs(next.unmatchedRefs);
}
import { noteField, noteText } from './noteField.js';
