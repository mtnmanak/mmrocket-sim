import { noteText } from './noteField.js';
import type { UnitSelection } from '../prefs/units.js';
import { carryFlags, cautionNote, flagNote, noteFlags, type ImportNote } from './importNotes.js';
import { migrateConfigLayers } from './configLayersMigration.js';
import { designFingerprint, legacyDesignFingerprint, previousDesignFingerprint } from './dirtyState.js';
import type { RocketTree } from '@online-openrocket/engine';
import type { MountMotor, SavedConfig } from '../model/design.js';
import { legacyStageLimits, migrateMotorLengths } from '../tree/motorLength.js';
import { defaultTree, motorMounts, normalizeTree, padMassOntoRankedPrimary, reserveNodeIds, updateNode } from '../tree/treeModel.js';
import { nameDeploymentCharges } from '../tree/deploymentCharges.js';
import { pruneStageMass } from './stageMassOverrides.js';
import { parseSetIdentity } from './hardwareMass.js';
import { migrateLegacyPadMass, ownStatedNozzles, restoreUnmatchedRefs } from './configSync.js';
import type { DesignState } from './designDerivation.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import type { MeasuredFigures, OrkMotorRef } from './orkFile.js';
import { preCurveRestoreOf, sessionUnreadable, type SessionState } from './session.js';
import { labelCatalogue, restoreMotorLabels, restoreConfigLabels } from './motorLabels.js';
import { cdx1StagingNotes, fromCdx1 } from './cdx1StagingCheck.js';
import { checkLegacyPositions } from './legacyPositionCheck.js';
import { highestWarningAckNodeId, pruneTreeWarningAcks, warningAcksOf } from './warningAck.js';
import { isLoneEmptyConfig } from './emptyConfig.js';
import { TOO_MANY_INSTANCES_ERROR_NAME } from '../tree/sanitize.js';
import { fitsMount } from './motorDb.js';
import { mountBore } from '../tree/scaleRocket.js';
import { recoverAssumedBores } from './assumedBore.js';
import { curveQuarantineVersion } from './curveCuration.mjs';
import type { RepairedMotorSpec } from './thrustcurve.js';

function restoreCuratedMotors(motors: Record<string, MountMotor>, refs: Record<string, OrkMotorRef>, notes: string[]) {
  let kept = motors;
  let unmatchedRefs = refs;
  const motorLoadNotes: Record<string, string> = Object.create(null);
  for (const [mountId, { spec, meta, ignition, padMassKg }] of Object.entries(motors)) {
    const version = meta.motorId && curveQuarantineVersion(meta.motorId);
    if (!version || (spec as RepairedMotorSpec).curveQuarantineVersion === version) continue;
    if (kept === motors) kept = { ...motors };
    delete kept[mountId];
    const designation = spec.designation;
    unmatchedRefs = { ...unmatchedRefs, [mountId]: {
      mountId, designation, manufacturer: meta.orkManufacturer ?? meta.manufacturer ?? '',
      diameter: spec.diameter, length: spec.length, delay: spec.ejectionDelay,
      digest: meta.orkDigest, motorType: meta.orkType,
      ignitionEvent: ignition.event, ignitionDelay: ignition.delay, padMassKg,
      ...(meta.autoDelay ? { autoDelay: true } : {}),
      ...(meta.statedNozzleExitM === undefined ? {} : { statedNozzleExitM: meta.statedNozzleExitM }),
    } };
    const message = `${noteText(meta.manufacturer ?? '')} ${noteText(designation)}: the app withheld the stored thrust curve because it contains another motor's data. `
      + 'To fly this motor, import a correct curve file (.eng, .rse) as an experimental motor.';
    motorLoadNotes[mountId] = message;
    if (!notes.includes(message)) cautionNote(notes, 'G04.motors-removed', message);
  }
  return { motors: kept, unmatchedRefs, motorLoadNotes };
}

/**
 * A STORED SESSION, TURNED INTO THE DESIGN THE APP RESTORES (2026-10-01).
 *
 * App's state initializers did this inline, one `useState` at a time: the tree
 * normalized and its motor-length limits migrated, a v0.116/v0.117 pad mass
 * moved onto the primary's record, a weighing moved onto the core's record
 * when the core-first ranking names another primary, the same ranking for every
 * saved configuration, the unmatched references restored (or, from a session
 * written before they were stored, taken from the active configuration), and a
 * v0.116/v0.117 third `measured` key stripped. Every one of those changes what
 * flies — a migrated pad mass is hardware the kernel carries, a migrated motor
 * length moves `physicsKey` — so a headless run fed a raw autosave would fly
 * different numbers from the Launch button. ONE function now, called by App's
 * initializers and by anything that flies a stored session
 * (services/simulateDesign.ts; App.simulate.test.tsx's session cases).
 *
 * Reseeds the id counter through `normalizeTree`; label migration also reads
 * the stored catalogue overlay and EX library without replacing flown specs.
 */

/** Where a restore moved a weighed pad mass when the core-first ranking named another primary. */
export interface RankedPadMass { from?: string; to?: string; kg?: number }

/** What a session restored to, and the bookkeeping App's notices and saved mark read once. */
export interface RestoredDesign {
  session: SessionState | null;
  /** The stored design exceeded the rendering limit; keep its recovery bytes. */
  refused: boolean;
  /** The design as App's state initializers hold it before the first render. */
  state: Required<DesignState>;
  /** The repairs `normalizeTree` made — the restore's info note. */
  restoreNotes: string[];
  /** The producers' tier records for `restoreNotes` (services/importNotes.ts); an unrecorded line is Information. */
  restoreNoteTiers: ImportNote[];
  /** The tree and limits before the motor-length migration, for the saved mark's one re-take. */
  preLengthRestore: { tree: RocketTree; maxMotorLengthByStage: Record<string, number | null> };
  /** What became of a v0.116/v0.117 `measured.padMassKg`; null when the session carried no motor set. */
  legacyPadMass: ReturnType<typeof migrateLegacyPadMass> | null;
  /** Where the core-first ranking moved the working set's pad mass; null when the session carried no motor set. */
  rankedPadMass: RankedPadMass | null;
  /** The working set and configurations before pad-mass ranking or label migration, for the saved mark. */
  preRankRestore: { motors: Record<string, MountMotor>; configs: SavedConfig[] } | null;
  /** Configuration state before removing a dry-save placeholder, for the saved mark's one re-take. */
  preConfigRestore: { savedConfigs: SavedConfig[]; activeConfigId: string | null } | null;
  /** The mount a pre-per-mount session's one motor applied to, else the first mount. */
  defaultMountId: string | undefined;
}

export function designStateFromSession(
  session: SessionState | null,
  /** The pre-v0.005 motor-browser filter's limit (App reads it from localStorage); null when none. */
  opts: { legacyMaxMotorLengthM: number | null; units?: UnitSelection },
): RestoredDesign {
  // Normalize ONCE and derive every dependent value from the SAME tree: each
  // normalizeTree/defaultTree call mints fresh ids for nodes it creates, so a
  // second call yields ids that don't exist in the tree — the default-motor
  // assignment and legacy migrations would key onto ghosts. Autosave repairs
  // are named just like file imports (open-items, 22–23 September: "A
  // restored session is repaired without a note").
  const restoreNotes: string[] = [...(session?.treeRestoreNotes ?? [])];
  if (session === null && sessionUnreadable()) cautionNote(restoreNotes, 'G04.root-replaced', 'The existing autosave could not be read. Autosave is paused to preserve its original bytes; download the autosave before starting a new design.');
  // The loader's own records for those lines (session.ts: a removed design or
  // configurations, D7 G04). Plain strings carry none and read as Information.
  carryFlags(restoreNotes, session?.treeRestoreNotes ? noteFlags(session.treeRestoreNotes) : []);
  // Reserve references BEFORE normalization can mint a repair node. Some maps
  // retain absent mounts for undo; none may ever bind to a newly minted node.
  const maps = [session?.tree.ignitionDefaults, session?.detachedOverrides?.deployments, session?.detachedOverrides?.separations, session?.detachedOverrides?.ignitions, session?.mountMotors, session?.unmatchedRefs, session?.maxMotorLengthByStage,
    ...Object.values(session?.flownAutoDelays ?? {}),
    ...(session?.savedConfigs ?? []).flatMap(c => [c.motors, c.unmatchedRefs, c.deployments,
      c.separations, c.ignitions, c.nozzles, c.stageActiveness, c.stageMassOverrides])];
  const warningAckReservedNodeId = session && highestWarningAckNodeId(warningAcksOf(session.tree), session.warningAckReservedNodeId);
  reserveNodeIds([...(session?.mountId ? [session.mountId] : []),
    ...(warningAckReservedNodeId ? [warningAckReservedNodeId] : []),
    ...maps.flatMap(m => Object.keys(m ?? {})),
    ...[session?.mountMotors, ...(session?.savedConfigs ?? []).map(c => c.motors)]
      .flatMap(m => Object.values(m ?? {}).flatMap(mm =>
        mm.padMassWeighedWith ? (parseSetIdentity(mm.padMassWeighedWith) ?? []).map(([id]) => id) : []))]);
  let storedTree: RocketTree;
  try {
    storedTree = normalizeTree(session?.tree ?? defaultTree(), restoreNotes, { preserveAbsolutePositions: true, units: opts.units });
  } catch (error) {
    if (!(error instanceof Error) || error.name !== TOO_MANY_INSTANCES_ERROR_NAME) throw error;
    const fallback = designStateFromSession({
      tree: defaultTree(), launch: session?.launch ?? DEFAULT_CONDITIONS,
      savedAt: session?.savedAt ?? 0, appVersion: session?.appVersion,
      motorLengthLimitsMigrated: true,
    }, opts);
    fallback.session = null;
    cautionNote(fallback.restoreNotes, 'G04.root-replaced', `The autosaved design was not restored: ${noteText(error.message)} The starter design was opened; the old design's motors, configurations, and measurements were not applied.`);
    fallback.refused = true;
    fallback.restoreNoteTiers = noteFlags(fallback.restoreNotes);
    return fallback;
  }
  const before = normalizeTree(checkLegacyPositions(storedTree, session !== null, restoreNotes), restoreNotes, { units: opts.units });
  const limits = legacyStageLimits(before, session, opts.legacyMaxMotorLengthM);
  let tree = nameDeploymentCharges(pruneTreeWarningAcks(migrateMotorLengths(before, limits)));
  // Released RASAero imports invented a 2 mm wall without its provenance.
  // Recover that assumption on restore; an explicitly measured wall is false.
  tree = recoverAssumedBores(tree, (session?.designFile?.format === 'cdx1' && session.designFile.via === 'opened')
    || fromCdx1(session?.savedConfigs));
  const defaultMountId = session?.mountId ?? motorMounts(tree)[0]?.id;

  // Per-mount motors (Release C). Legacy sessions carried ONE motor + the
  // mount it applied to — migrated onto that mount.
  let legacyPadMass: RestoredDesign['legacyPadMass'] = null;
  let rankedPadMass: RankedPadMass | null = null;
  const preCurve = session && preCurveRestoreOf(session);
  let preRankRestore: RestoredDesign['preRankRestore'] = null;
  let mountMotors: Record<string, MountMotor> = {};
  if (session?.mountMotors) {
    // The pad mass moved from the measured box onto the motor's record in
    // v0.118. A session written before that carries it as a third measured
    // key; migrate it onto the restored set (identity when there is none).
    const m = migrateLegacyPadMass(
      session.mountMotors,
      (session.measured as (MeasuredFigures & { padMassKg?: unknown }) | undefined)?.padMassKg,
      tree,
    );
    legacyPadMass = m;
    // And a session saved with a pod or strap-on motor picked before the
    // core's carries it on the record that has just stopped being primary.
    const ranked = padMassOntoRankedPrimary(tree, m.motors);
    rankedPadMass = ranked;
    if (ranked.motors !== m.motors) preRankRestore = { motors: m.motors, configs: session.savedConfigs ?? [] };
    mountMotors = ranked.motors;
  } else if (defaultMountId && session?.motor) {
    // A legacy (pre-per-mount) session carried its one motor's spec inline.
    const label = session.motorLabel ?? 'C6-5';
    // Those sessions predate the catalogue and only ever held the three
    // Estes-class starters, so a missing meta can be named honestly.
    // The invented `propellant` now feeds an ignition decision as well as a
    // label — harmless here because such a session is single-stage by
    // construction (one inline motor, one mount), so nothing above a launch
    // stage can read it. If that ever stops being true, drop the field
    // rather than guessing it: an unknown propellant defaults to
    // electronics-timed on purpose, and this would quietly override that.
    const meta = session.motorMeta
      ?? { label, manufacturer: 'Estes', type: 'SU', propellant: 'black powder' };
    mountMotors = { [defaultMountId]: { label, spec: session.motor, meta, ignition: { event: 'automatic', delay: 0 } } };
  }
  // (A fresh design starts EMPTY and App's starter-motor effect lands the
  // catalogue's Estes C6 after one await.)

  // Each stored configuration's pad mass follows the core-first ranking the
  // same way the working set's does (audit 2026-09-22, row 356), or applying
  // one saved with a pod motor picked first would orphan it again. A row
  // nothing moves in is kept by identity.
  const stored = session?.savedConfigs ?? [];
  const rankedConfigs = stored.map((c) => {
    const ranked = padMassOntoRankedPrimary(tree, c.motors);
    return ranked.motors === c.motors ? c : { ...c, motors: ranked.motors };
  });
  // Recorded for the saved-mark re-take, with the working set as it was
  // restored (moved or not).
  if (rankedConfigs.some((c, i) => c !== stored[i])) {
    preRankRestore = { motors: preRankRestore?.motors ?? mountMotors, configs: stored };
  }
  // Match file import for dry-save placeholders, retaining the old state only for the saved mark.
  // Only for a session no v0.160+ autosave has written (emptyConfigVersion): from
  // then on the session holds what the importer kept, and the importer can see
  // results (desktop OR's flight data) that a session does not carry.
  const emptyDefault = session?.emptyConfigVersion !== 1
    && isLoneEmptyConfig(stored, id =>
      !!session?.importedDocument?.storedSimulations.some(sim => sim.configId === id));
  const preConfigRestore = emptyDefault
    ? { savedConfigs: stored, activeConfigId: session?.activeConfigId ?? null } : null;
  // Reload has no undo history, so missing-stage snapshots can now be dropped.
  const savedConfigs = emptyDefault ? [] : pruneStageMass(rankedConfigs, tree);
  const activeConfigId = emptyDefault && session?.activeConfigId === stored[0]!.id
    ? null : session?.activeConfigId ?? null;
  const catalogue = labelCatalogue();
  const motorRestore = { repairHighPower: true };
  const workingRefs = restoreUnmatchedRefs(session?.savedConfigs, session?.activeConfigId, session?.mountMotors ?? {},
    session?.unmatchedRefs);
  const curated = restoreCuratedMotors(mountMotors, workingRefs, restoreNotes);
  const labelledMotors = restoreMotorLabels(curated.motors, catalogue, motorRestore);
  const labelledConfigs = savedConfigs.map(c => {
    const restored = restoreCuratedMotors(c.motors, c.unmatchedRefs ?? {}, restoreNotes);
    if (restored.motors === c.motors) return restoreConfigLabels(c, catalogue, motorRestore);
    return restoreConfigLabels({
      ...c,
      motors: restored.motors,
      unmatchedRefs: restored.unmatchedRefs,
      unmatched: Object.values(restored.unmatchedRefs).map(ref => ref.designation),
      motorLoadNotes: { ...c.motorLoadNotes, ...restored.motorLoadNotes },
    }, catalogue, motorRestore);
  });
  // Older autosaves predate the browser's file-motor exceptions. Seed hidden
  // oversized choices once; fitting motors need no exception or identity edit.
  // Later restores retain original choices; current autosaves never infer file
  // provenance from a motor picked in the app or injected by a motor link.
  for (const mount of motorMounts(tree)) {
    if (session?.fileMotorProvenanceVersion === 1 || Array.isArray(mount['fileMotorIds'])) continue;
    const ids = [...new Set([labelledMotors, ...labelledConfigs.map(c => c.motors)].flatMap(motors => {
      const motor = Object.hasOwn(motors, mount.id!) ? motors[mount.id!] : undefined;
      if (!motor?.spec || fitsMount(mountBore(mount) * 1000, { diameter: motor.spec.diameter * 1000 })) return [];
      const meta = motor.meta;
      const id = meta?.motorId ?? meta?.exMotorId;
      return id ? [id] : [];
    }))];
    if (ids.length) tree = updateNode(tree, mount.id!, { fileMotorIds: ids });
  }
  // Dec21:A0922:34. Autosaves up to v0.270 hold a typed nozzle exit on the stage only.
  const ownedConfigs = ownStatedNozzles(labelledConfigs, activeConfigId, tree, labelledMotors);
  // Display-only migration must not turn a saved design into unsaved work.
  if (labelledMotors !== mountMotors || ownedConfigs.some((c, i) => c !== savedConfigs[i])) {
    preRankRestore = { motors: preRankRestore?.motors ?? mountMotors, configs: preRankRestore?.configs ?? stored };
  }
  if (preCurve) {
    const legacy = !preCurve.mountMotors && preCurve.motor && defaultMountId && mountMotors[defaultMountId];
    preRankRestore = {
      motors: preCurve.mountMotors ?? (legacy
        ? { [defaultMountId]: { ...legacy, spec: preCurve.motor! } } : preRankRestore?.motors ?? mountMotors),
      configs: preCurve.savedConfigs ?? [],
    };
  }

  // A session written by v0.116/v0.117 carries the pad mass as a third
  // measured key — migrated above, and stripped here ONLY when present, so
  // every other session's object is returned by identity and fingerprints
  // exactly as it did (dirtyState hashes keys).
  let measured: MeasuredFigures = session?.measured ?? { massKg: null, cgM: null };
  if (session?.measured && 'padMassKg' in session.measured) {
    const { padMassKg: _x, ...rest } = session.measured as MeasuredFigures & { padMassKg?: unknown };
    measured = rest;
  }

  const normalized = {
      tree,
      mountMotors: labelledMotors,
      launch: session?.launch ?? DEFAULT_CONDITIONS,
      measured,
      savedConfigs: ownedConfigs,
      activeConfigId,
      // The session's copy minus any mount that has a record; a session written
      // before they were stored falls back to the ACTIVE configuration's refs.
      unmatchedRefs: curated.unmatchedRefs,
    };
  // All established normalizations precede the layer migration (FC-4).
  const normalizedSession: SessionState = { ...session, ...normalized, maxMotorLengthByStage: {}, savedAt: session?.savedAt ?? 0 };
  if (session?.savedMark || session?.motorLinkMark || (preCurve && session?.lossySaved)) {
    const beforeState = { ...normalized,
      tree: before, maxMotorLengthByStage: limits,
      ...(preRankRestore ? { mountMotors: preRankRestore.motors, savedConfigs: preRankRestore.configs } : {}),
      ...preConfigRestore, detachedOverrides: session.detachedOverrides };
    // A v0.185 mark counted an EMPTY detached map (`{ deployments: {} }`, left
    // by a reset) that the current rule ignores; matching it under that rule
    // too keeps an unchanged restored design clean (review of b9-int, finding 4).
    const oldMarks = [designFingerprint(beforeState)];
    if (session.workingRefsMarkVersion !== 1) oldMarks.push(previousDesignFingerprint(beforeState), legacyDesignFingerprint(beforeState));
    if (session.savedMark && oldMarks.includes(session.savedMark)) {
      normalizedSession.savedMark = designFingerprint(normalizedSession as Required<DesignState>);
    }
    if (session.motorLinkMark && oldMarks.includes(session.motorLinkMark)) {
      normalizedSession.motorLinkMark = designFingerprint(normalizedSession as Required<DesignState>);
    }
    if (preCurve && session.lossySaved && oldMarks.includes(session.lossySaved.mark)) {
      normalizedSession.lossySaved = { ...session.lossySaved, mark: designFingerprint(normalizedSession as Required<DesignState>) };
    }
  }
  const migrated = migrateConfigLayers(session ? normalizedSession : { ...normalizedSession, configLayers: 1, detachedOverrides: {} });
  if (migrated.note) flagNote(restoreNotes, { kind: 'I10.layer-migration', tier: migrated.noteTier ?? 'information', text: migrated.note });
  // After the migration: an autosave from before the settings layers keeps each ignition on its motor.
  if (session) for (const old of cdx1StagingNotes(migrated.state.tree, migrated.state.savedConfigs ?? [], session.cdx1StagingVersion === 1)) cautionNote(restoreNotes, 'I11.rasaero-staging', old);
  return {
    state: { ...normalized, tree: migrated.state.tree, savedConfigs: migrated.state.savedConfigs,
      mountMotors: migrated.state.mountMotors, activeConfigId: migrated.state.activeConfigId,
      configLayers: 1, detachedOverrides: migrated.state.detachedOverrides ?? {} },
    session: session ? migrated.state : null,
    refused: session === null && sessionUnreadable(),
    restoreNotes,
    restoreNoteTiers: noteFlags(restoreNotes),
    preLengthRestore: { tree: before, maxMotorLengthByStage: limits },
    legacyPadMass,
    rankedPadMass,
    preRankRestore,
    preConfigRestore,
    defaultMountId,
  };
}
