import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { numOrNull } from '../tree/nodeNum.js';
import { applyStageNozzles, findNode, FLIGHT_NOZZLE_WEIGHT, type FlightNozzleNode } from '../tree/treeModel.js';
import { equivalentExitDiameterM, mountedNozzleExit, type StageMotors } from './nozzleFollow.js';
import type { AeroState } from './designDerivation.js';
import { nozzleLoadFailure } from './nozzleDb.js';

export type PublishedExitLookup = (motorId: string) => number | null | undefined;

/** Shared with batch handles; symbols are deliberately absent from serialized designs. */
export function withFlownNozzleWeights<T extends RocketTree>(tree: T, weights: ReadonlyMap<string, number>): T {
  if (!weights.size) return tree;
  const walk = (nodes: ComponentNode[]): ComponentNode[] => nodes.map(n => ({ ...n,
    ...(n.id && weights.has(n.id) ? { [FLIGHT_NOZZLE_WEIGHT]: weights.get(n.id) } : {}),
    ...(n.children ? { children: walk(n.children) } : {}),
  } as FlightNozzleNode));
  return { ...tree, components: walk(tree.components) };
}

const typedShareLookup = (node: ComponentNode, motors: StageMotors['motors']): boolean =>
  (numOrNull(node, 'nozzleExitDiameter') ?? 0) > 0
  && new Set(motors.map(m => JSON.stringify([m.motorId || m.identity, m.statedNozzleExitM]))).size > 1;

/** A failed catalogue chunk matters only if each motor can supply a usable exit. */
export function nozzleLoadAffectsFlight(
  tree: RocketTree, loadout: readonly StageMotors[], lookup: PublishedExitLookup,
  aero: Pick<AeroState, 'aeroMode' | 'effectiveKbf'>,
): boolean {
  if (aero.aeroMode === 'classic' && !aero.effectiveKbf) return false;
  return loadout.some(stage => {
    const node = findNode(tree, stage.stageId);
    if (!node) return false;
    const motors = [...stage.motors, ...(stage.unlitMotors ?? [])];
    const typed = typedShareLookup(node, motors);
    const relevant = typed ? motors : stage.motors;
    return (typed || numOrNull(node, 'nozzleExitDiameter') === null)
      && relevant.some(m => m.statedNozzleExitM === undefined && m.motorId && !m.motorId.startsWith('ex:'))
      && relevant.every(m => m.statedNozzleExitM !== undefined || m.motorId && (!m.motorId.startsWith('ex:') || lookup(m.motorId) != null));
  });
}

/** The same failure disclosure for Launch and the shared headless/API runner. */
export function nozzleLoadCaution(
  tree: RocketTree, loadout: readonly StageMotors[], lookup: PublishedExitLookup,
  aero: Pick<AeroState, 'aeroMode' | 'effectiveKbf'>,
): string | undefined {
  const affected = loadout.filter(stage => nozzleLoadAffectsFlight(tree, [stage], lookup, aero));
  if (!affected.length) return undefined;
  const typed = affected.some(stage => {
    const node = findNode(tree, stage.stageId);
    return node && typedShareLookup(node, [...stage.motors, ...(stage.unlitMotors ?? [])]);
  });
  return typed
    ? 'The automatic nozzle exits could not be loaded, so typed stage areas were divided equally per motor copy; '
      + 'this can change thrust and power-on drag when only some motors burn. '
      + (affected.some(stage => numOrNull(findNode(tree, stage.stageId)!, 'nozzleExitDiameter') === null)
        ? 'Automatic stages used no exit. ' : '')
      + 'Check Motors & Configuration.'
    : nozzleLoadFailure;
}

/** Resolve automatic exits on a flight copy only. Never persist this tree. */
export function withFlownNozzles<T extends RocketTree>(
  tree: T, loadout: readonly StageMotors[], publishedExitM: PublishedExitLookup,
): { tree: T; unresolved: boolean } {
  const updates: Record<string, number> = Object.create(null) as Record<string, number>;
  const weights = new Map<string, number>();
  let unresolved = false;
  for (const stage of loadout) {
    const node = findNode(tree, stage.stageId);
    if (!node) continue;
    const typed = numOrNull(node, 'nozzleExitDiameter') !== null;
    // Automatic sums exclude known unlit motors; a typed total can include them.
    const motors = typed ? [...stage.motors, ...(stage.unlitMotors ?? [])] : stage.motors;
    const hasStatedWithUnlit = !typed && stage.unlitMotors?.length && motors.some(m => m.statedNozzleExitM !== undefined);
    if (hasStatedWithUnlit || motors.reduce((sum, m) => sum + (findNode(tree, m.mountId) ? m.count : 0), 0) > 1) {
      const exits = motors.map(m => mountedNozzleExit(m, () => publishedExitM(m.motorId)));
      if (typedShareLookup(node, motors) && exits.some(d => d === undefined)) unresolved = true;
      const known = exits.every(d => d != null && Number.isFinite(d) && d > 0);
      motors.forEach((m, i) => weights.set(m.mountId, known ? exits[i]! ** 2 : 1));
      // These motors remain installed in the kernel, but their exits were excluded from the automatic magnitude.
      if (!typed) stage.unlitMotors?.forEach(m => weights.set(m.mountId, 0));
    }
    if (typed || stage.motors.length === 0) continue;
    const exit = equivalentExitDiameterM(stage.motors.map(motor => {
      const diameter = mountedNozzleExit(motor, () => publishedExitM(motor.motorId));
      if (diameter === undefined) unresolved = true;
      return { count: motor.count, exitDiameterM: diameter ?? null };
    }));
    if (exit !== null) updates[stage.stageId] = exit;
  }
  const flown = Object.keys(updates).length ? applyStageNozzles(tree, updates) as T : tree;
  return { tree: withFlownNozzleWeights(flown, weights), unresolved };
}
