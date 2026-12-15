import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { numOrNull } from '../tree/nodeNum.js';
import { applyStageNozzles, findNode, FLIGHT_NOZZLE_COPY_EXIT, FLIGHT_NOZZLE_THROAT, FLIGHT_NOZZLE_WEIGHT,
  type FlightNozzleNode } from '../tree/treeModel.js';
import { equivalentExitDiameterM, type StageMotors } from './nozzleFollow.js';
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
  && new Set(motors.map(m => m.motorId || m.identity)).size > 1;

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
      && relevant.some(m => m.motorId && !m.motorId.startsWith('ex:'))
      && relevant.every(m => m.motorId && (!m.motorId.startsWith('ex:') || lookup(m.motorId) != null));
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

/**
 * C25 (round 2 row 25): each motor copy's published throat and exit, on a flight copy only, for
 * the SP-8039 tail-off research switch. Symbols, like the weights: never serialized.
 */
export function withFlownNozzleThroats<T extends RocketTree>(
  tree: T, throats: ReadonlyMap<string, { throatM: number; exitM: number }>,
): T {
  if (!throats.size) return tree;
  const walk = (nodes: ComponentNode[]): ComponentNode[] => nodes.map(n => {
    const t = n.id ? throats.get(n.id) : undefined;
    return { ...n,
      ...(t ? { [FLIGHT_NOZZLE_THROAT]: t.throatM, [FLIGHT_NOZZLE_COPY_EXIT]: t.exitM } : {}),
      ...(n.children ? { children: walk(n.children) } : {}),
    } as FlightNozzleNode;
  });
  return { ...tree, components: walk(tree.components) };
}

const usableDiameter = (d: number | null | undefined): d is number =>
  typeof d === 'number' && Number.isFinite(d) && d > 0;

/**
 * Resolve automatic exits on a flight copy only. Never persist this tree.
 *
 * C25: with `publishedThroatM`, every motor copy of an AUTOMATIC stage whose catalogue row
 * publishes both a throat and an exit also carries them (the tail-off research switch reads
 * them; off, the kernel ignores them). Typed stages never get one: a typed or imported exit
 * has no throat, so the fade is inert there by construction.
 */
export function withFlownNozzles<T extends RocketTree>(
  tree: T, loadout: readonly StageMotors[], publishedExitM: PublishedExitLookup,
  publishedThroatM?: PublishedExitLookup,
): { tree: T; unresolved: boolean } {
  const updates: Record<string, number> = Object.create(null) as Record<string, number>;
  const weights = new Map<string, number>();
  const throats = new Map<string, { throatM: number; exitM: number }>();
  let unresolved = false;
  for (const stage of loadout) {
    const node = findNode(tree, stage.stageId);
    if (!node) continue;
    const typed = numOrNull(node, 'nozzleExitDiameter') !== null;
    // Automatic sums exclude known unlit motors; a typed total can include them.
    const motors = typed ? [...stage.motors, ...(stage.unlitMotors ?? [])] : stage.motors;
    if (motors.reduce((sum, m) => sum + (findNode(tree, m.mountId) ? m.count : 0), 0) > 1) {
      const exits = motors.map(m => publishedExitM(m.motorId));
      if (typedShareLookup(node, motors) && exits.some(d => d === undefined)) unresolved = true;
      const known = exits.every(d => d != null && Number.isFinite(d) && d > 0);
      motors.forEach((m, i) => weights.set(m.mountId, known ? exits[i]! ** 2 : 1));
      // These motors remain installed in the kernel, but their exits were excluded from the automatic magnitude.
      if (!typed) stage.unlitMotors?.forEach(m => weights.set(m.mountId, 0));
    }
    if (typed || stage.motors.length === 0) continue;
    const exit = equivalentExitDiameterM(stage.motors.map(motor => {
      const diameter = publishedExitM(motor.motorId);
      if (diameter === undefined) unresolved = true;
      return { count: motor.count, exitDiameterM: diameter ?? null };
    }));
    if (exit !== null) updates[stage.stageId] = exit;
    if (exit !== null && publishedThroatM) {
      for (const motor of stage.motors) {
        if (!findNode(tree, motor.mountId)) continue;
        const copyExit = publishedExitM(motor.motorId);
        const throat = publishedThroatM(motor.motorId);
        if (usableDiameter(copyExit) && usableDiameter(throat)) throats.set(motor.mountId, { throatM: throat, exitM: copyExit });
      }
    }
  }
  const flown = Object.keys(updates).length ? applyStageNozzles(tree, updates) as T : tree;
  return { tree: withFlownNozzleThroats(withFlownNozzleWeights(flown, weights), throats), unresolved };
}
