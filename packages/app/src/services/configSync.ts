import { noteField } from './noteField.js';
import { boundedNozzleDiameter } from '../tree/nozzles.js';
import { lookupTable } from './xmlUtil.js';
import { captureStageMass, completeStageMass } from './stageMassOverrides.js';
import { configUuid, MAX_CONFIG_NAME_LENGTH, MAX_ORK_CONFIGURATIONS, snapshotConfigFamilies, snapshotLoadedConfig } from './configSnapshot.js';
import { savedConfigLabel } from '../model/design.js';
import { activeFlightOverrides, overrideFor, snapshotFlightOverrides, stageActivenessWith } from './flightState.js';
import { motorDimensionText, previewMounts, scaleRocket } from '../tree/scaleRocket.js';
import { INITIAL_UNITS, type UnitSelection } from '../prefs/units.js';
import type { RocketTree } from '@online-openrocket/engine';
import type { FlightOverrides, MountMotor, SavedConfig } from '../model/design.js';
import type { OrkMotorRef } from './orkFile.js';
import { sameMotorManufacturer } from './motorDb.js';
import { exToMotorSpec, sameMountedExDefinition, validExMotor } from './exMotors.js';
import { MOTOR_LENGTH_TOLERANCE_MM } from './motorMatch.js';
import { stableJson } from './dirtyState.js';
import {
  LEGACY_PAD_MASS_KEY, motorIdentity, motorSetIdentity, parseSetIdentity, rekeyUnmatched,
} from './hardwareMass.js';
import { cachedMountMotorCount, findNode, kernelStageIdByNode, motorMounts, mountMotorCount, nozzleStages, primaryMountOf } from '../tree/treeModel.js';

/** Whether the motors loaded in a stage are the ones this configuration stores for it. A delay does not count. */
function sameStageMotors(config: SavedConfig, tree: RocketTree, motors: Record<string, MountMotor>, stageId: string): boolean {
  const stageOf = kernelStageIdByNode(tree);
  const identity = (motor: MountMotor | undefined) => motor && (motor.meta.motorId
    ?? motorIdentity(motor.meta, motor.spec.designation));
  return motorMounts(tree).every(m => !m.id || stageOf.get(m.id) !== stageId
    || identity(overrideFor(config.motors, m.id)) === identity(overrideFor(motors, m.id)));
}

/**
 * A design from a file or an older autosave can state an exit on the stage without saying whose it is.
 * It belongs to the configuration that is open, with that configuration's motors; without an owner,
 * choosing another motor set or None would lose it. 0 stays shared: it applies to every motor.
 * With a replacement motor loaded the exit is that motor's: the configuration keeps automatic for its own,
 * and a switch stores the motor and its exit together, as after typing (editedConfigNozzles).
 */
export function ownStatedNozzles(configs: SavedConfig[], activeId: string | null, tree: RocketTree,
  motors: Record<string, MountMotor>): SavedConfig[] {
  const active = configs.find(c => c.id === activeId);
  if (!active) return configs;
  const stageOf = kernelStageIdByNode(tree);
  const added = nozzleStages(tree).flatMap(stage => {
    const exit = boundedNozzleDiameter(stage['nozzleExitDiameter']);
    return stage.id && exit && overrideFor(active.nozzles, stage.id) === undefined
      && motorMounts(tree).some(m => m.id && stageOf.get(m.id) === stage.id && overrideFor(active.motors, m.id))
      ? [[stage.id, sameStageMotors(active, tree, motors, stage.id) ? exit : null] as const] : [];
  });
  return added.length ? configs.map(c => c === active ? { ...c, nozzles: { ...c.nozzles, ...Object.fromEntries(added) } } : c) : configs;
}

/**
 * Keep a saved stage's exit with its stored motors until the working set is synced or copied.
 * `madeByTyping`: the entry did not exist before the user typed in the box, so clearing the box removes it.
 * An entry that was there before stays as an explicit automatic.
 */
export function editedConfigNozzles(config: SavedConfig, configs: readonly SavedConfig[], tree: RocketTree,
  motors: Record<string, MountMotor>, stageId: string, exit: number | null, madeByTyping: boolean): SavedConfig['nozzles'] {
  const sameMotors = sameStageMotors(config, tree, motors, stageId);
  const stored = overrideFor(config.nozzles, stageId);
  // The first write freezes the value from before the edit. Later keystrokes
  // find that entry and leave it with the original motors.
  if (!sameMotors && stored !== undefined) return config.nozzles;
  const before = findNode(tree, stageId);
  const value = sameMotors ? exit : boundedNozzleDiameter(before?.['nozzleExitDiameter']);
  if (value === null && (sameMotors || exit === null)
      && !configs.some(c => c.id !== config.id && overrideFor(c.nozzles, stageId) !== undefined)) {
    if (stored === undefined) return config.nozzles;
    if (madeByTyping) {
      const { [stageId]: _dropped, ...remaining } = config.nozzles!;
      return Object.keys(remaining).length ? remaining : undefined;
    }
  }
  return stored === value ? config.nozzles : { ...config.nozzles, [stageId]: value };
}

/** Create is a copy of the working set, never a write-back into its old owner. */
export function createLoadedConfig(state: {
  savedConfigs: SavedConfig[]; activeConfigId: string | null; detachedOverrides?: FlightOverrides;
  tree: RocketTree; mountMotors: Record<string, MountMotor>; unmatchedRefs: Record<string, OrkMotorRef>;
}): { savedConfigs: SavedConfig[]; activeConfigId: string; detachedOverrides: FlightOverrides } | null {
  if (state.savedConfigs.length >= MAX_ORK_CONFIGURATIONS
      || !motorMounts(state.tree).some(m => m.id && overrideFor(state.mountMotors, m.id))) return null;
  // Acquire added stages before edits on the new configuration can reach old owners.
  const existing = completeStageMass(state.savedConfigs, state.tree);
  const active = state.savedConfigs.find(c => c.id === state.activeConfigId);
  const config = snapshotLoadedConfig(state.tree, state.mountMotors,
    { ...snapshotConfigFamilies(state.savedConfigs, state.tree), deployments: false, separations: false,
      stageActiveness: active && stageActivenessWith(state.tree, active, state.mountMotors) });
  Object.assign(config, snapshotFlightOverrides(state.tree, state.savedConfigs, state.activeConfigId, state.detachedOverrides ?? {}, state.mountMotors));
  if (active?.statedGuides) config.statedGuides = active.statedGuides;
  if (Object.keys(state.unmatchedRefs).length) {
    config.unmatchedRefs = state.unmatchedRefs;
    config.unmatched = Object.values(state.unmatchedRefs).map(r => r.designation);
  }
  return { savedConfigs: [...existing, structuredClone(config)], activeConfigId: config.id, detachedOverrides: {} };
}

export function renameConfig(configs: SavedConfig[], id: string, value: string): SavedConfig[] {
  const current = configs.find(c => c.id === id);
  // Merely opening an imported name must not trim or truncate it.
  if (!current || value === (current.name ?? '')) return configs;
  const name = value.trim().slice(0, MAX_CONFIG_NAME_LENGTH) || null;
  if (name === current.name) return configs;
  return configs.map(c => c.id === id ? { ...c, name } : c);
}

/** Duplicate exactly, including dormant/removed-part tuples; New sparsifies instead. */
export function duplicateActiveConfig(state: {
  savedConfigs: SavedConfig[]; activeConfigId: string | null; tree: RocketTree;
  mountMotors: Record<string, MountMotor>; unmatchedRefs: Record<string, OrkMotorRef>;
}): { savedConfigs: SavedConfig[]; activeConfigId: string } | null {
  if (state.savedConfigs.length >= MAX_ORK_CONFIGURATIONS
    || !state.savedConfigs.some(c => c.id === state.activeConfigId)) return null;
  const configs = syncActiveConfig(state.savedConfigs, state.activeConfigId,
    { tree: state.tree, motors: state.mountMotors, unmatchedRefs: state.unmatchedRefs });
  const active = configs.find(c => c.id === state.activeConfigId)!;
  const copy = structuredClone({ ...active, id: configUuid(), name: `${savedConfigLabel(active, state.tree)} copy`, isDefault: false });
  return { savedConfigs: [...configs, copy], activeConfigId: copy.id };
}

/** The live working set is deliberately absent: deleting its owner cannot unload it. */
export function deleteConfig(savedConfigs: SavedConfig[], activeConfigId: string | null, id: string, detachedOverrides: FlightOverrides = {}) {
  return { detachedOverrides: activeConfigId === id ? activeFlightOverrides(savedConfigs, activeConfigId, detachedOverrides) : detachedOverrides,
    savedConfigs: savedConfigs.filter(c => c.id !== id),
    activeConfigId: activeConfigId === id ? null : activeConfigId };
}

/**
 * The working motor set ↔ the flight configuration it belongs to (v0.118).
 *
 * `savedConfigs` was written only at init / New / import (three sites, all
 * from v0.050), so every in-app motor edit — a delay yesterday, the weighed
 * pad mass today — lived in the working set alone: A→B→A discarded it, and
 * Save while B was active wrote A from its import snapshot. And the working
 * set's unmatched references were not persisted at all, so after a reload
 * the only copy of a configuration's unresolved motors was the configuration
 * itself. These helpers close both: the working set is written BACK into the
 * active configuration before a switch and before the mark a save takes, and
 * the working references are seeded at restore — from the session's own copy
 * since the 2026-09-22 audit, from the active configuration for a session
 * written before. Pure — no React, no kernel — so each is a unit test.
 */

/**
 * THE key a weighed pad mass is stored under, and compared against: the motor
 * SET it was weighed with — each mount's motor identity and the kernel's motor
 * count for that mount (a pod set or parallel stage around it multiplies its
 * cluster) — plus an `unmatched:<designation>` sentinel for every reference the
 * file named that nothing could load, so a set only half loaded is never
 * applied against a partial catalogue sum (hardwareMass 'stale-set').
 *
 * ONE rule (audit 2026-09-22). It was built three times — at import from the
 * configuration's own set, for the set on screen, and when the file's own motor
 * adopts the file's weighing (assignMotorRecord) — kept in step by hand, and the
 * third had drifted: it counted the mount's cluster where the others count the
 * kernel's motors. When they drift, a weighing reads as another set's and
 * carries nothing. `refs` is empty for the set on screen: the working references
 * are not loaded motors, and the sentinel is what keeps the weighing pending
 * until they are.
 */
export function padMassSetKey(
  tree: RocketTree, motors: Record<string, MountMotor>, refs: Record<string, OrkMotorRef> = {},
  countMount: (id: string) => number = id => mountMotorCount(tree, id),
): string {
  return motorSetIdentity([
    ...Object.entries(motors).map(([id, mm]) =>
      [id, motorIdentity(mm.meta, mm.spec.designation), countMount(id)] as const),
    ...Object.entries(refs).map(([id, ref]) =>
      [id, `unmatched:${ref.designation}`, countMount(id)] as const),
  ]);
}

/**
 * The working set written back into the active configuration. Returns
 * `configs` BY IDENTITY when `activeId` is null, names no configuration, or
 * the active configuration's `motors`, `unmatched` and `unmatchedRefs`
 * already equal the working set under `stableJson` — so an unchanged
 * configuration fingerprints exactly as before (the dirty-state contract).
 * Otherwise the active row is rebuilt with `motors` = `motors` (verbatim,
 * stale ids included — an undo-restored mount keeps its motor; the export
 * gate and the set identity ignore them), and `unmatched` / `unmatchedRefs`
 * REPLACED: both keys deleted when `unmatchedRefs` is empty, else
 * `unmatchedRefs` set and `unmatched` derived from the refs' designations in
 * insertion order (the order applyImported wrote them). A `...c` spread alone
 * would leave a stale `unmatched` beside an empty set. With `tree`, a motor
 * loaded into a switched-off stage that held none switches that stage on.
 */
export function withActiveConfigSynced(
  configs: SavedConfig[], activeId: string | null,
  motors: Record<string, MountMotor>, unmatchedRefs: Record<string, OrkMotorRef>, tree?: RocketTree,
): SavedConfig[] {
  if (activeId === null) return configs;
  const at = configs.findIndex((c) => c.id === activeId);
  if (at === -1) return configs;
  const c = configs[at]!;
  const unmatched = Object.values(unmatchedRefs).map((r) => r.designation);
  // Compared field by field against the NORMALISED stored shape (absent ≡
  // empty), so a row that was imported with `unmatched: []` and no refs is
  // still "already equal" to an empty working set and comes back untouched.
  if (stableJson(c.motors) === stableJson(motors)
      && stableJson(c.unmatchedRefs ?? {}) === stableJson(unmatchedRefs)
      && stableJson(c.unmatched ?? []) === stableJson(unmatched)) {
    return configs;
  }
  const { unmatched: _u, unmatchedRefs: _r, ...stored } = c;
  const stageActiveness = tree ? stageActivenessWith(tree, c, motors) : c.stageActiveness;
  const rest = stageActiveness ? { ...stored, stageActiveness } : stored;
  const next: SavedConfig = unmatched.length === 0
    ? { ...rest, motors }
    : { ...rest, motors, unmatched, unmatchedRefs };
  return configs.map((row, i) => (i === at ? next : row));
}

/**
 * Capture only Apply-time nozzle and stage mass/CG families. Layered recovery,
 * separation and ignition maps own their edits independently of the defaults
 * tree (audit 2026-10-11, FC-4). Missing-node entries survive for undo; mass/CG
 * maps gain added stages, including while None is active. Unchanged maps keep
 * their identity and dirty-state fingerprint.
 */
export function withActiveConfigTreeSynced(
  configs: SavedConfig[], activeId: string | null, tree: RocketTree,
): SavedConfig[] {
  configs = completeStageMass(configs, tree);
  if (activeId === null) return configs;
  const at = configs.findIndex((c) => c.id === activeId);
  if (at === -1) return configs;
  const c = configs[at]!;
  const sync = <V>(stored: Record<string, V> | undefined, capture: (node: Record<string, unknown>, v: V) => V) => {
    if (!stored) return stored;
    let changed = false;
    const out: Record<string, V> = lookupTable({});
    for (const [id, v] of Object.entries(stored)) {
      const node = findNode(tree, id);
      const next = node ? capture(node, v) : v;
      if (stableJson(next) !== stableJson(v)) changed = true;
      out[id] = next;
    }
    return changed ? out : stored;
  };
  const stageMassOverrides = sync(c.stageMassOverrides, (n) => captureStageMass(n));
  // Preserve explicit OFF separately from blank/automatic.
  const nozzles = sync(c.nozzles, (n) => {
    const d = n['nozzleExitDiameter'];
    return boundedNozzleDiameter(d);
  });
  if (nozzles === c.nozzles
      && stageMassOverrides === c.stageMassOverrides) return configs;
  const next: SavedConfig = {
    ...c,
    ...(nozzles ? { nozzles } : {}),
    ...(stageMassOverrides ? { stageMassOverrides } : {}),
  };
  return configs.map((row, i) => (i === at ? next : row));
}

/**
 * Everything live written back into the active configuration — its motors and
 * unresolved references (`withActiveConfigSynced`) and what the tree holds for
 * it (`withActiveConfigTreeSynced`). What a switch, "None" and a .ork save call
 * before they read or mark the configurations. Identity when nothing changed.
 */
export function syncActiveConfig(
  configs: SavedConfig[], activeId: string | null,
  live: { motors: Record<string, MountMotor>; unmatchedRefs: Record<string, OrkMotorRef>; tree: RocketTree },
): SavedConfig[] {
  return withActiveConfigTreeSynced(
    withActiveConfigSynced(configs, activeId, live.motors, live.unmatchedRefs, live.tree), activeId, live.tree);
}

/** Apply the tree scaler's exact mass/CG and unresolved-motor policy to every snapshot. */
export function scaleConfigStageMass(
  configs: SavedConfig[], activeId: string | null, tree: RocketTree, factor: number,
  diagnostics?: { notes: string[]; needsAttention: boolean },
  scaledTree?: RocketTree,
  units: UnitSelection = INITIAL_UNITS,
  motors?: Record<string, MountMotor>,
): SavedConfig[] {
  const count = diagnostics ? cachedMountMotorCount(tree) : undefined;
  if (diagnostics) {
    const finalTree = scaledTree ?? scaleRocket(tree, factor, { units }).tree;
    const finalCount = finalTree === tree ? count : cachedMountMotorCount(finalTree);
    for (const c of configs) {
      if (c.id === activeId || !Object.keys(c.motors).length) continue;
      const assignedMotorDiameters = Object.fromEntries(Object.entries(c.motors).map(([id, m]) => [id, m.spec.diameter]));
      let label: string | undefined;
      for (const mount of previewMounts(finalTree, 1, { assignedMotorDiameters })) {
        if (mount.motorMm === null || mount.motorStillFits) continue;
        diagnostics.needsAttention = true;
        const fit = mount.motorFitOutsideMm === null
          ? `the ${motorDimensionText(mount.finalBoreMm, units)} bore`
          : `within the ${motorDimensionText(mount.motorFitOutsideMm, units)} outside diameter`;
        label ??= noteField(savedConfigLabel(c, finalTree, undefined, finalCount));
        diagnostics.notes.push(`Configuration ${label}: ${noteField(mount.name)}: the ${motorDimensionText(mount.motorMm, units)} motor no longer fits ${fit}. Choose another motor on Motors & Configuration before flying.`);
      }
    }
  }
  return withActiveConfigTreeSynced(configs, activeId, tree).map(synced => {
    // The working exit of a replacement motor is not this configuration's: its motors are not written back here.
    const saved = motors && synced.id === activeId ? configs.find(row => row.id === activeId) : undefined;
    const c = saved?.nozzles && saved.nozzles !== synced.nozzles ? { ...synced, nozzles: Object.fromEntries(Object.entries(saved.nozzles)
      .map(([id, exit]) => [id, sameStageMotors(saved, tree, motors!, id) ? overrideFor(synced.nozzles, id) ?? null : exit])) } : synced;
    if (!c.stageMassOverrides) return c;
    const snapshots = scaleRocket({ name: tree.name, components:
      Object.entries(c.stageMassOverrides).map(([id, values]) => ({ type: 'stage', id,
        name: findNode(tree, id)?.name, ...values })) }, factor, { units });
    if (diagnostics && c.id !== activeId) {
      const notes = snapshots.componentNotes ?? [];
      if (notes.length) {
        const label = noteField(savedConfigLabel(c, tree, undefined, count));
        diagnostics.notes.push(...notes.map(note => `Configuration ${label}: ${note}`));
      }
      diagnostics.needsAttention ||= snapshots.needsAttention || notes.some(note => note.includes('re-weigh'));
    }
    return { ...c, stageMassOverrides: Object.fromEntries(snapshots.tree.components.map(s =>
      [s.id!, captureStageMass(s)])) };
  });
}

/**
 * A v0.116/v0.117 session's `measured.padMassKg` moved onto the primary
 * mount's record of the restored set — primary and attachment computed over
 * the IN-TREE subset of `motors` (`motorMounts(tree)` ids), keyed
 * `LEGACY_PAD_MASS_KEY` so App checks it against the loaded motor after the
 * first build and the field hides it until then. `outcome` is 'attached',
 * 'dropped' (a finite positive value but no in-tree mount with a motor — the
 * motor was unloaded, so the value has nothing to belong to) or 'none' (no
 * legacy value). Returns `motors` BY IDENTITY unless it attached, so every
 * session without the key restores byte-identical.
 */
export function migrateLegacyPadMass(
  motors: Record<string, MountMotor>, legacyPadMassKg: unknown, tree: RocketTree,
): { motors: Record<string, MountMotor>; outcome: 'attached' | 'dropped' | 'none'; kg?: number; mountId?: string } {
  if (typeof legacyPadMassKg !== 'number' || !Number.isFinite(legacyPadMassKg) || legacyPadMassKg <= 0) {
    return { motors, outcome: 'none' };
  }
  const kg = legacyPadMassKg;
  const mountIds = new Set(motorMounts(tree).map((n) => n.id));
  const primary = primaryMountOf(tree, Object.keys(motors).filter((id) => mountIds.has(id)));
  if (primary === null) return { motors, outcome: 'dropped', kg };
  return {
    motors: { ...motors, [primary]: { ...motors[primary]!, padMassKg: kg, padMassWeighedWith: LEGACY_PAD_MASS_KEY } },
    outcome: 'attached',
    kg,
    mountId: primary,
  };
}

/**
 * Both pad-mass keys deleted from every record (Scale: the rocket that was
 * weighed no longer exists — the same reason the measured figures are
 * cleared there). Returns the input by identity when no record carries one.
 */
export function stripPadMass(motors: Record<string, MountMotor>): Record<string, MountMotor> {
  const carries = (mm: MountMotor) => 'padMassKg' in mm || 'padMassWeighedWith' in mm;
  if (!Object.values(motors).some(carries)) return motors;
  const out: Record<string, MountMotor> = lookupTable({});
  for (const [id, mm] of Object.entries(motors)) {
    if (!carries(mm)) { out[id] = mm; continue; }
    const { padMassKg: _p, padMassWeighedWith: _w, ...rest } = mm;
    out[id] = rest;
  }
  return out;
}

/** `padMassKg` deleted from every unmatched reference; identity when none carries one. */
export function stripRefPadMass(refs: Record<string, OrkMotorRef>): Record<string, OrkMotorRef> {
  if (!Object.values(refs).some((r) => 'padMassKg' in r)) return refs;
  const out: Record<string, OrkMotorRef> = lookupTable({});
  for (const [id, ref] of Object.entries(refs)) {
    if (!('padMassKg' in ref)) { out[id] = ref; continue; }
    const { padMassKg: _p, ...rest } = ref;
    out[id] = rest;
  }
  return out;
}

type MotorCase = { diameter: number; length: number };

/** Both case dimensions are in SI. Compare at the precision of the measured cases. */
export function sameMotorCaseSize(source: MotorCase, picked: MotorCase): boolean {
  return source.diameter > 0 && source.length > 0 && picked.diameter > 0 && picked.length > 0
    && Math.abs(source.diameter * 1000 - picked.diameter * 1000) <= 0.5
    && Math.abs(source.length * 1000 - picked.length * 1000) <= MOTOR_LENGTH_TOLERANCE_MM;
}

/** A library replacement under the same EX ID needs a fresh weighing of the installed set. */
export function replacesExDefinition(old: MountMotor | undefined, fresh: MountMotor): boolean {
  return old !== undefined && fresh.meta.exMotorId !== undefined && old.meta.exMotorId === fresh.meta.exMotorId
    && !sameMountedExDefinition(old.spec, fresh.spec);
}

const sameDesignation = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export function matchesWeighedMotor(ref: OrkMotorRef, { spec, meta }: MountMotor): boolean {
  if (!sameDesignation(ref.designation, spec.designation)) return false;
  if (ref.exMotorId !== undefined || meta.exMotorId !== undefined) {
    if (!ref.exMotorId?.trim() || ref.exMotorId !== meta.exMotorId) return false;
    if (validExMotor(ref.exDefinition) && !sameMountedExDefinition(exToMotorSpec(ref.exDefinition, spec.ejectionDelay), spec)) return false;
  } else if (!meta.manufacturer || !sameMotorManufacturer(ref.manufacturer, meta.manufacturer, spec.designation)) return false;
  // Compare physical sizes at the catalogue's precision (file sizes are in SI).
  return sameMotorCaseSize(ref, spec);
}

/**
 * The pad mass a file left on an unmatched reference, when the motor now
 * being loaded on that mount matches the file's motor identity. Undefined otherwise: a
 * different motor on that mount cannot inherit a weighing nobody made with
 * it. One rule, used by `assignMotorRecord` to attach and by App to word the
 * note (2026-09-08 review: the card had promised "Load that motor to use it"
 * while assignMotor dropped the value and told the user to re-weigh with the
 * motor they had just loaded).
 */
export function adoptsRefPadMass(ref: OrkMotorRef | undefined, motor: MountMotor): number | undefined {
  if (!ref || typeof ref.padMassKg !== 'number' || !Number.isFinite(ref.padMassKg) || ref.padMassKg <= 0) {
    return undefined;
  }
  return matchesWeighedMotor(ref, motor) ? ref.padMassKg : undefined;
}

/**
 * assignMotor's working set once `fresh` is loaded on `mountId` — the three
 * ways a weighed pad mass survives the assignment, kept pure so each is a
 * unit test rather than an App render:
 *
 *  1. the SAME motor re-picked from the browser (a delay change): the old
 *     record's two keys are carried — the set identity excludes delay, so the
 *     stored key is still right. The card's delay controls spread the record
 *     and kept the weighing already; the browser path replaced the record
 *     and silently lost it, against the guide's promise.
 *  2. the file's reference for this mount carried the file's pad mass (the
 *     mount was the file's primary and its motor could not be loaded) and
 *     the loaded motor is that motor (`adoptsRefPadMass`): the value goes on
 *     the new record, keyed to the POST-assignment set — every in-tree record
 *     plus the remaining references as `unmatched:` sentinels — so it applies
 *     when nothing else is missing and the line reads "load it to use the pad
 *     mass" when something is. A different motor there drops it: the caller
 *     deletes the reference, value and all, and says so.
 *  3. the primary's key names this mount `unmatched:<d>` and the loaded motor
 *     matches its unresolved reference: that entry is rewritten to the loaded identity,
 *     count kept, so the file's own motor satisfies its own weighing.
 */
export function assignMotorRecord(
  prev: Record<string, MountMotor>, mountId: string, fresh: MountMotor,
  ctx: {
    tree: RocketTree;
    /** App's primaryMountId as of this render (matched motors only). */
    primaryMountId: string | null;
    /** The working reference for `mountId`, if the file left one — the caller drops it. */
    droppedRef: OrkMotorRef | undefined;
    /** Every other working reference, still unmatched after this assignment. */
    remainingRefs: Record<string, OrkMotorRef>;
  },
): Record<string, MountMotor> {
  const { tree, primaryMountId, droppedRef, remainingRefs } = ctx;
  const identity = motorIdentity(fresh.meta, fresh.spec.designation);
  let record: MountMotor = fresh;
  // 1. Same motor, keys carried. The weighing is carried as it stands:
  // hardwareMass refuses a non-finite one before any arithmetic.
  const old = overrideFor(prev, mountId);
  const changedDefinition = replacesExDefinition(old, fresh);
  // eslint-disable-next-line mmr/compound-number-guard -- carries a pad-mass record unchanged (audit row 522)
  if (old && typeof old.padMassKg === 'number' && typeof old.padMassWeighedWith === 'string'
      && motorIdentity(old.meta, old.spec.designation) === identity
      && !changedDefinition) {
    record = { ...fresh, padMassKg: old.padMassKg, padMassWeighedWith: old.padMassWeighedWith };
  }
  const next: Record<string, MountMotor> = { ...prev, [mountId]: record };
  if (changedDefinition) {
    for (const [id, held] of Object.entries(prev)) {
      if (id === mountId || !held.padMassWeighedWith
        || !parseSetIdentity(held.padMassWeighedWith)?.some(([member]) => member === mountId)) continue;
      const { padMassKg: _mass, padMassWeighedWith: _set, ...unweighed } = held;
      next[id] = unweighed;
    }
  }
  // 2. The file's value adopted by the file's own motor.
  const adoptedKg = adoptsRefPadMass(droppedRef, fresh);
  if (adoptedKg !== undefined) {
    // THE key rule (padMassSetKey), over the in-tree records and references.
    // It counted each mount's CLUSTER here while the set on screen counts the
    // kernel's motors, so on a mount inside a pod set the adopted weighing read
    // as another set's and carried nothing (audit 2026-09-22).
    const inTree = new Set(motorMounts(tree).map((n) => n.id));
    const key = padMassSetKey(
      tree,
      Object.fromEntries(Object.entries(next).filter(([id]) => inTree.has(id))),
      Object.fromEntries(Object.entries(remainingRefs).filter(([id]) => id !== mountId && inTree.has(id))),
    );
    next[mountId] = { ...record, padMassKg: adoptedKg, padMassWeighedWith: key };
  }
  // 3. The primary's sentinel for this mount satisfied.
  const pr = primaryMountId ? overrideFor(next, primaryMountId) : undefined;
  const key = pr?.padMassWeighedWith;
  if (primaryMountId && pr && key && key !== LEGACY_PAD_MASS_KEY && droppedRef && matchesWeighedMotor(droppedRef, fresh)) {
    const e = parseSetIdentity(key)?.find((x) => x[0] === mountId);
    if (e && e[1].startsWith('unmatched:') && sameDesignation(e[1].slice('unmatched:'.length), droppedRef.designation)) {
      const rekeyed = rekeyUnmatched(key, mountId, identity);
      if (rekeyed !== key) next[primaryMountId] = { ...pr, padMassWeighedWith: rekeyed };
    }
  }
  return next;
}

/**
 * The active configuration's STORED copy of one unmatched reference dropped,
 * `unmatched` re-derived from what remains (both keys deleted when nothing
 * does). Identity when there is no active row or it holds no such reference.
 *
 * assignMotor and ✕ Remove drop the WORKING reference; the stored row kept
 * it until the next switch or save synced the two — and `restoreUnmatchedRefs`
 * reads the stored row, so a reload between an assign-then-remove and any
 * sync put the file's motor back on a mount the user had emptied, and Save
 * then wrote it (2026-09-08 review). v0.117 lost the reference at reload
 * instead, which was right by accident.
 */
export function withoutStoredRef(configs: SavedConfig[], activeId: string | null, mountId: string): SavedConfig[] {
  if (activeId === null) return configs;
  const at = configs.findIndex((c) => c.id === activeId);
  if (at === -1) return configs;
  const c = configs[at]!;
  if (!c.motorLoadoutRefusal && (!c.unmatchedRefs || !Object.hasOwn(c.unmatchedRefs, mountId))) return configs;
  const { [mountId]: _gone, ...refs } = c.unmatchedRefs ?? {};
  // Called by explicit motor assignment/unload, never by config sync or a
  // geometry edit. The user's chosen loadout replaces the ambiguous import.
  const { unmatched: _u, unmatchedRefs: _r, motorLoadoutRefusal: _refusal, ...rest } = c;
  const unmatched = Object.values(refs).map((r) => r.designation);
  const next: SavedConfig = unmatched.length === 0 ? rest : { ...rest, unmatched, unmatchedRefs: refs };
  return configs.map((row, i) => (i === at ? next : row));
}

/**
 * The working set's unmatched references at restore, minus any mount that has
 * a record in `motors` (a motor assigned to that mount after the import
 * superseded the reference).
 *
 * The session's own copy (`stored`) when it carries one — since the 2026-09-22
 * audit the working references are persisted, because a configuration-less
 * import (a .rkt naming a motor the catalogue lacks) has no configuration to
 * keep them in: they lived in React state alone, a reload lost them (the
 * automatic post-deploy reload used at the time included), and Save then wrote the
 * mount with no motor. A session written before that carries none, and falls
 * back to the ACTIVE configuration's stored refs, as v0.118 did.
 */
export function restoreUnmatchedRefs(
  configs: SavedConfig[] | undefined, activeId: string | null | undefined,
  motors: Record<string, MountMotor>, stored?: Record<string, OrkMotorRef>,
): Record<string, OrkMotorRef> {
  const refs = stored ?? (configs && activeId ? configs.find((c) => c.id === activeId)?.unmatchedRefs : undefined);
  if (!refs) return lookupTable({});
  const out: Record<string, OrkMotorRef> = lookupTable({});
  for (const [id, ref] of Object.entries(refs)) {
    if (!Object.hasOwn(motors, id) || motors[id] === undefined) out[id] = ref;
  }
  return out;
}
