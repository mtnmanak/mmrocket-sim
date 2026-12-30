import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { findNode, FLIGHT_NOZZLE_COPY_EXIT, FLIGHT_NOZZLE_THROAT, FLIGHT_NOZZLE_WEIGHT, type FlightNozzleNode, nozzleStages } from '../tree/treeModel.js';
import { numOrNull } from '../tree/nodeNum.js';
import type { MountMotor } from '../model/design.js';
import { stageMotors } from './nozzleFollow.js';
import { nozzleDbFailed, nozzleDbReady, publishedThroatSync } from './nozzleDb.js';

/** Part of the design key while a catalogue motor's throat cannot be looked up. */
export const NO_NOZZLE_DATA = 'no-nozzle-data';

/** An old outage key can match when no firing motor on a positive-exit stage gained a throat. */
export function acceptsNozzleOutageKey(
  tree: RocketTree, assigned: readonly (readonly [string, MountMotor])[], refusedMountIds?: readonly string[],
): boolean {
  if (!nozzleDbReady() || affectsNozzleFade(tree)) return false;
  const ids = stageMotors(tree, assigned, refusedMountIds).flatMap(stage => {
    const node = findNode(tree, stage.stageId);
    return node && (numOrNull(node, 'nozzleExitDiameter') ?? 0) > 0
      ? stage.motors.map(m => m.motorId).filter(id => id && !id.startsWith('ex:')) : [];
  });
  return ids.length > 0 && ids.every(id => publishedThroatSync(id) === null);
}

/** Capture nonuniform splits and version the older ambiguous key for mixed lit/unlit stages. */
export function nozzleShareKeyOf(
  tree: RocketTree, assigned: readonly (readonly [string, MountMotor])[], refusedMountIds?: readonly string[],
  positions?: ReadonlyMap<string, string>,
  outage = nozzleDbFailed(),
): string {
  const shares = stageMotors(tree, assigned, refusedMountIds).flatMap(stage => {
    const node = findNode(tree, stage.stageId);
    const diameter = node && numOrNull(node, 'nozzleExitDiameter');
    if (diameter == null || diameter <= 0) return [];
    // Without the nozzle data this flight could not fade at the end of the burn; with it, the same design would.
    const noThroats = outage && stage.motors.some(m => m.motorId && !m.motorId.startsWith('ex:'))
      ? [[positions?.get(stage.stageId) ?? stage.stageId, NO_NOZZLE_DATA]] : [];
    // Sorted by mount id: the key, and the first part it normalises by, must not
    // depend on assignment order (unlitMotors keep insertion order).
    const unlit = stage.unlitMotors ?? [];
    const mixedIgnition = stage.motors.length > 0 && unlit.length > 0;
    const parts = [...stage.motors, ...unlit].map(m => ({
      id: positions?.get(m.mountId) ?? m.mountId, weight: (findNode(tree, m.mountId) as FlightNozzleNode | null)?.[FLIGHT_NOZZLE_WEIGHT],
    })).sort((a, b) => a.id.localeCompare(b.id));
    // One firing copy can use the legacy gate, which still differs from the
    // old equal-weight typed share when another motor never ignites.
    if (parts.some(p => p.weight === undefined)) {
      return mixedIgnition ? [...noThroats, [positions?.get(stage.stageId) ?? stage.stageId, 'legacy-unlit-share-v2']] : noThroats;
    }
    const first = parts.find(p => p.weight! > 0)?.weight;
    if (!first) return noThroats;
    if (!mixedIgnition && parts.every(p => p.weight === first)) return noThroats;
    return [...noThroats, [positions?.get(stage.stageId) ?? stage.stageId, parts.map(p => [p.id, p.weight! / first]), ...(mixedIgnition ? ['unlit-share-v2'] : [])]];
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

/**
 * Tier 0 row 203: a firing motor whose nozzle flares from its published throat (withFlownNozzles marks it on
 * the flight copy). Every other motor still keeps the full correction until burnout, so its flights did not change.
 */
export function affectsNozzleFade(tree: RocketTree): boolean {
  const fades = (nodes: readonly ComponentNode[]): boolean => nodes.some(n => {
    const { [FLIGHT_NOZZLE_THROAT]: throat, [FLIGHT_NOZZLE_COPY_EXIT]: exit } = n as FlightNozzleNode;
    return (throat !== undefined && exit !== undefined && exit > throat) || fades(n.children ?? []);
  });
  return fades(tree.components);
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
