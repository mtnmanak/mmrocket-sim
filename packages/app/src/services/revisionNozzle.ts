import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { findNode, FLIGHT_NOZZLE_WEIGHT, type FlightNozzleNode, nozzleStages } from '../tree/treeModel.js';
import { numOrNull } from '../tree/nodeNum.js';
import type { MountMotor } from '../model/design.js';
import { stageMotors } from './nozzleFollow.js';

/** Capture only a nonuniform split: equal per-copy weights preserve existing saved-run keys. */
export function nozzleShareKeyOf(
  tree: RocketTree, assigned: readonly (readonly [string, MountMotor])[], refusedMountIds?: readonly string[],
): string {
  const shares = stageMotors(tree, assigned, refusedMountIds).flatMap(stage => {
    const node = findNode(tree, stage.stageId);
    const diameter = node && numOrNull(node, 'nozzleExitDiameter');
    if (diameter == null || diameter <= 0) return [];
    // Sorted by mount id: the key, and the first part it normalises by, must not
    // depend on assignment order (unlitMotors keep insertion order).
    const parts = [...stage.motors, ...(stage.unlitMotors ?? [])].map(m => ({
      id: m.mountId, weight: (findNode(tree, m.mountId) as FlightNozzleNode | null)?.[FLIGHT_NOZZLE_WEIGHT],
    })).sort((a, b) => a.id.localeCompare(b.id));
    // Missing weights invoke the legacy kernel gate. Zero excludes an automatic unlit exit.
    if (parts.some(p => p.weight === undefined)) return [];
    const included = parts.filter(p => p.weight! > 0);
    const first = included[0]?.weight;
    if (!first || included.every(p => p.weight === first)) return [];
    return [[stage.stageId, included.map(p => [p.id, p.weight! / first])]];
  });
  return shares.length ? JSON.stringify(shares) : '';
}

const isMount = (n: ComponentNode) =>
  (n.type === 'bodytube' || n.type === 'innertube') && n['motorMount'] === true;

/** One motor state per loaded mount: copies on a single mount burn together. */
export function affectsBurningNozzles(tree: RocketTree, installedMountIds?: ReadonlySet<string>): boolean {
  return nozzleStages(tree).some(stage => {
    const diameter = numOrNull(stage, 'nozzleExitDiameter');
    if (diameter === null || diameter <= 0) return false;
    let mounts = 0;
    const visit = (nodes: ComponentNode[]): void => nodes.forEach(n => {
      if (n.type === 'stage' || n.type === 'parallelstage') return;
      if (isMount(n) && n.id && (!installedMountIds || installedMountIds.has(n.id))) mounts++;
      visit(n.children ?? []);
    });
    visit(stage.children ?? []);
    return mounts > 1;
  });
}

/** Conservative tree-only predicate; does not await motors or published exits. */
export function affectsStrapOnNozzle(tree: RocketTree): boolean {
  const ownsMount = (nodes: ComponentNode[]): boolean => nodes.some((n) =>
    n.type !== 'parallelstage' && n.type !== 'stage'
    && (isMount(n) || ownsMount(n.children ?? [])));
  return nozzleStages(tree).some((s) => {
    const d = s['nozzleExitDiameter'];
    return s.type === 'parallelstage' && (
      (typeof d === 'number' && Number.isFinite(d) && d > 0) || ownsMount(s.children ?? []));
  });
}

/** Includes mixed/empty loadouts: ownership resets at every stage boundary. */
export function affectsPodsOnlyBase(tree: RocketTree): boolean {
  const walk = (nodes: ComponentNode[], inPod: boolean): boolean => nodes.some((n) => {
    if (n.type === 'parallelstage' || n.type === 'stage') return false;
    const pod = inPod || n.type === 'podset';
    return (pod && isMount(n)) || walk(n.children ?? [], pod);
  });
  return nozzleStages(tree).some((s) => walk(s.children ?? [], false));
}
