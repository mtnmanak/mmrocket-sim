import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { findNode, kernelStageIdByNode, nameOr } from '../tree/treeModel.js';
import { snapshotLoadedConfig } from './configSnapshot.js';
import { ownEntry } from './ownEntry.js';
import type { DeploymentTuple, FlightOverrides, FlightTree, IgnitionTuple, SavedConfig,
  MountMotor, SeparationTuple } from '../model/design.js';

export type FlightTuple = DeploymentTuple | SeparationTuple | IgnitionTuple;
type OverrideMap<T> = Readonly<Record<string, T>> | undefined;

/** Exact storage equality: do not fold events, tolerate differences, or drop dormant altitude. */
export function sparsify<T extends FlightTuple>(defaultTuple: T, tuple: T): T | undefined {
  const keys = Object.keys(defaultTuple) as (keyof T)[];
  return keys.length === Object.keys(tuple).length && keys.every(key => defaultTuple[key] === tuple[key])
    ? undefined : tuple;
}

export function overrideFor<T>(overrides: OverrideMap<T>, id: string): T | undefined {
  return ownEntry(overrides, id);
}

/**
 * A configuration's stage marks with its working motors. Loading a motor into a stage that was switched off and held none
 * switches it on: the app flies that motor, and a file that still left the stage out would fly another rocket. A stage
 * that came switched off WITH a motor keeps its mark, because there the file says both. A motor the file names and the
 * app could not load counts as held until the user picks another by hand, which replaces it (withoutStoredRef).
 */
export function stageActivenessWith(tree: RocketTree, config: Pick<SavedConfig, 'stageActiveness' | 'motors' | 'unmatchedRefs'>,
  motors: Readonly<Record<string, unknown>>): Record<string, boolean> | undefined {
  const marks = config.stageActiveness;
  if (!marks || !Object.values(marks).includes(false)) return marks;
  const stageOf = kernelStageIdByNode(tree);
  const stagesOf = (mountIds: readonly string[]) => new Set(mountIds.map(id => stageOf.get(id)));
  const held = stagesOf([...Object.keys(config.motors), ...Object.keys(config.unmatchedRefs ?? {})]);
  const loaded = stagesOf(Object.keys(motors));
  const on = Object.keys(marks).filter(id => !marks[id] && loaded.has(id) && !held.has(id));
  return on.length ? { ...marks, ...Object.fromEntries(on.map(id => [id, true])) } : marks;
}

/** Current stages which the file marks inactive but the simulator includes. */
export function inactiveStageNames(tree: RocketTree, config: Pick<SavedConfig, 'stageActiveness'> | undefined): string[] {
  return Object.entries(config?.stageActiveness ?? {}).flatMap(([id, active]) => {
    if (active !== false) return [];
    const stage = findNode(tree, id);
    if (stage?.type === 'stage') return [nameOr(stage, 'Stage')];
    return stage?.type === 'parallelstage' ? [nameOr(stage, 'Booster')] : [];
  });
}

/** Reset drops ownership rather than copying today's default into the configuration. */
export function resetOverride<T>(overrides: OverrideMap<T>, id: string): Record<string, T> {
  const next = { ...overrides };
  delete next[id];
  return next;
}

export function setOverride<T extends FlightTuple>(
  overrides: OverrideMap<T>, id: string, defaultTuple: T, tuple: T,
): Record<string, T> {
  return sparsify(defaultTuple, tuple) === undefined
    ? resetOverride(overrides, id) : { ...overrides, [id]: { ...tuple } };
}

/**
 * Whether Launch flies the WORKING SETTINGS: no configuration is active and
 * something is loaded — a motor, a motor the file named that the database did
 * not match, or a detached override. THE one test for it (CFG-3 review,
 * finding 5): the chooser's "Working settings (not saved)" option and the
 * vitals strip's "Working settings" both read it, so the two cannot disagree.
 */
export function isWorkingSettings({ active, hasMotors, hasUnmatched, hasOverrides }: {
  active: boolean; hasMotors: boolean; hasUnmatched: boolean; hasOverrides: boolean;
}): boolean {
  return !active && (hasMotors || hasUnmatched || hasOverrides);
}

/**
 * The line under a chooser when no configuration is saved, or null when the
 * chooser says nothing more than None. Shared by Motors & Configuration and
 * Fly, so the two choosers word every state alike: with no motor loaded the
 * working settings are an unresolved motor reference or an override, and
 * saying "the loaded motors fly" there contradicted the line under it
 * (review of b9-int, finding 7).
 */
export function noSavedConfigurationsText({ configs, working, hasMotors }: {
  configs: number; working: boolean; hasMotors: boolean;
}): string | null {
  if (configs > 0) return null;
  if (!working) return 'No saved configurations.';
  return hasMotors ? 'No saved configurations — the loaded motors fly as a working set'
    : 'No saved configurations — working settings, with no motor loaded';
}

/** The detached working settings hold at least one override of any family. */
export function holdsOverrides(overrides: FlightOverrides): boolean {
  return Object.values(overrides).some(map => Object.keys(map ?? {}).length > 0);
}

/**
 * THE owner rule for the configuration-tab editors (CFG-SPEC A2/A3; review of
 * CFG-2): with no active configuration, the detached working settings own an
 * override layer whenever saved configurations exist (an own-setting edit
 * would change what those configurations fly) as well as whenever they hold
 * an override. Ownership must not hang on the override being edited: one
 * edited back to the own setting disappears, and the chosen override scope
 * would otherwise silently become an own-setting edit. The row and card scope
 * choices, beginFlightEdit and editIgnition all read this one predicate.
 */
export function workingSettingsOwnOverrides(
  savedConfigs: readonly SavedConfig[], activeConfigId: string | null, detached: FlightOverrides,
): boolean {
  if (activeConfigId !== null && savedConfigs.some(c => c.id === activeConfigId)) return false;
  return savedConfigs.length > 0 || holdsOverrides(detached);
}

/**
 * Supply this family's maps from ALL configurations plus the detached set.
 * Commit the returned default and maps together as one history step (FC-4/5).
 */
export function useOverrideEverywhere<T extends FlightTuple, Entry extends Partial<T>>(
  id: string, tuple: T, overrideMaps: readonly OverrideMap<Entry>[],
): { defaultTuple: T; overrideMaps: Record<string, Entry>[] } {
  return { defaultTuple: { ...tuple }, overrideMaps: overrideMaps.map(map => resetOverride(map, id)) };
}

/**
 * One pure projection for flight readers (audit 2026-10-11, FC-1). Editors keep
 * the input tree. Motors are the supplied working loadout, so unsaved motor edits
 * survive; only ignition is projected. Nozzle and stage mass remain Apply-time
 * working values, and stage activeness remains metadata (FC-SPEC decision 2).
 */
export function resolveFlightState(
  tree: FlightTree, savedConfigs: readonly SavedConfig[], activeConfigId: string | null,
  detached: FlightOverrides, mountMotors: Record<string, MountMotor>,
): { tree: FlightTree; mountMotors: Record<string, MountMotor> } {
  const overrides = savedConfigs.find(c => c.id === activeConfigId) ?? detached;
  const visit = (nodes: ComponentNode[]): ComponentNode[] => {
    let changed = false;
    const next = nodes.map(node => {
      const tuple = node.id ? node.type === 'parachute' || node.type === 'streamer'
        ? overrideFor(overrides.deployments, node.id)
        : node.type === 'stage' || node.type === 'parallelstage'
          ? overrideFor(overrides.separations, node.id) : undefined : undefined;
      const children = node.children ? visit(node.children) : undefined;
      if (!tuple && children === node.children) return node;
      changed = true;
      return { ...node, ...tuple, ...(children ? { children } : {}) };
    });
    return changed ? next : nodes;
  };
  const components = visit(tree.components);
  let motors = mountMotors;
  for (const [id, motor] of Object.entries(mountMotors)) {
    const ignition = overrideFor(overrides.ignitions, id)
      ?? overrideFor(tree.ignitionDefaults, id) ?? motor.ignition;
    if (sparsify(motor.ignition, ignition) === undefined) continue;
    if (motors === mountMotors) motors = { ...mountMotors };
    motors[id] = { ...motor, ignition: { ...ignition } };
  }
  return { tree: components === tree.components ? tree : { ...tree, components }, mountMotors: motors };
}

/** Only the three layered families travel when an active owner is deleted. */
export function activeFlightOverrides(
  configs: readonly SavedConfig[], activeId: string | null, detached: FlightOverrides,
): FlightOverrides {
  const active = configs.find(c => c.id === activeId);
  if (!active) return detached;
  // Only importer/migration output enters App. SavedConfig retains the legacy
  // partial-map type for the migration boundary; do not reconstruct or reorder
  // complete tuples here (the canonical physics document retains key order).
  return {
    ...(active.deployments ? { deployments: active.deployments as FlightOverrides['deployments'] } : {}),
    ...(active.separations ? { separations: active.separations as FlightOverrides['separations'] } : {}),
    ...(active.ignitions ? { ignitions: active.ignitions } : {}),
  };
}

/** New owns only effective tuples which differ from today's component defaults. */
export function snapshotFlightOverrides(
  tree: FlightTree, configs: readonly SavedConfig[], activeId: string | null,
  detached: FlightOverrides, motors: Record<string, MountMotor>,
): FlightOverrides {
  const effective = resolveFlightState(tree, configs, activeId, detached, motors);
  const defaults = snapshotLoadedConfig(tree, {});
  const flown = snapshotLoadedConfig(effective.tree, {});
  const deployments = Object.fromEntries(Object.entries(flown.deployments).filter(([id, d]) =>
    JSON.stringify(d) !== JSON.stringify(overrideFor(defaults.deployments, id)))) as Record<string, DeploymentTuple>;
  const separations = Object.fromEntries(Object.entries(flown.separations).filter(([id, d]) =>
    JSON.stringify(d) !== JSON.stringify(overrideFor(defaults.separations, id)))) as Record<string, SeparationTuple>;
  // Unloaded mounts still own ignition choices; New must retain them too.
  const ignitionChoices = { ...activeFlightOverrides(configs, activeId, detached).ignitions,
    ...Object.fromEntries(Object.entries(effective.mountMotors).map(([id, m]) => [id, m.ignition])) };
  const ignitions = Object.fromEntries(Object.entries(ignitionChoices).filter(([id, tuple]) =>
    sparsify(overrideFor(tree.ignitionDefaults, id) ?? overrideFor(motors, id)?.ignition ?? { event: 'automatic', delay: 0 }, tuple)));
  return { deployments, separations, ignitions };
}
