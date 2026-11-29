import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { nozzleStages } from '../tree/treeModel.js';
import { numOrNull } from '../tree/nodeNum.js';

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
