import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import type { SavedConfig } from '../model/design.js';
import { num } from '../tree/nodeNum.js';
import { captureTreeStageMass } from './stageMassOverrides.js';
import { lookupTable } from './xmlUtil.js';
import { boundedNozzleDiameter } from '../tree/nozzles.js';
import { nozzleStages } from '../tree/treeModel.js';
import { ownEntry } from './ownEntry.js';

export const MAX_ORK_CONFIGURATIONS = 256;

/** Dec26:S1a-2: identifiers travel through file, session and export keys. */
export const MAX_CONFIG_ID_LENGTH = 1024;
export const validConfigId = (id: unknown): id is string =>
  typeof id === 'string' && id.length <= MAX_CONFIG_ID_LENGTH;
export const MAX_CONFIG_NAME_LENGTH = 100;

type SnapshotNodes = boolean | ReadonlySet<string>;

/** Preserve existing ownership and capture stated nozzle exits on newly saved configurations. */
export function snapshotConfigFamilies(configs: readonly SavedConfig[], tree: RocketTree) {
  const owns = (family: 'deployments' | 'separations' | 'nozzles'): SnapshotNodes => {
    if (configs.length === 0) return true;
    const ids = new Set(configs.flatMap(c => Object.keys(c[family] ?? {})));
    return ids.size > 0 ? ids : false;
  };
  const ownedNozzles = owns('nozzles');
  const statedNozzles = nozzleStages(tree)
    .flatMap(stage => stage.id && boundedNozzleDiameter(stage['nozzleExitDiameter']) !== null ? [stage.id] : []);
  return { deployments: owns('deployments'), separations: owns('separations'),
    // Match completeStageMass: even an empty snapshot map owns every live stage.
    nozzles: ownedNozzles === true ? true : new Set([...(ownedNozzles || []), ...statedNozzles]),
    stageMass: configs.some(c => !!c.stageMassOverrides) };
}

/** A distinct detached nozzle value may need a working configuration in the file. */
export function hasMaskedWorkingNozzle(tree: RocketTree, configs: readonly {
  motors: object; unmatchedRefs?: object; nozzles?: Record<string, number | null>;
}[], includeUnowned = false): boolean {
  const hasSavedMotors = configs.some(c => Object.keys(c.motors).length || Object.keys(c.unmatchedRefs ?? {}).length);
  return nozzleStages(tree).some(stage => {
    if (!stage.id) return false;
    const live = boundedNozzleDiameter(stage['nozzleExitDiameter']);
    const saved = configs.map(c => ownEntry(c.nozzles, stage.id!));
    if (!saved.some(exit => exit !== undefined)) return false;
    // Dec21:A0922:34. Unloading can leave the exit blank or carry explicit OFF.
    if (hasSavedMotors && (live === null || (live === 0 && saved.includes(0)))) return false;
    return saved.some(exit => (includeUnowned || exit !== undefined) && boundedNozzleDiameter(exit) !== live);
  });
}

const includesNode = (nodes: SnapshotNodes | undefined, id: string) =>
  nodes === undefined || nodes === true || (nodes !== false && nodes.has(id));

/** The same UUID format for an explicit configuration and one minted by Save. */
export function configUuid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () =>
    Math.floor(Math.random() * 16).toString(16));
}

/** One snapshot rule for Create and the writer's appended unnamed working set. */
export function snapshotLoadedConfig<M>(
  tree: RocketTree, motors: Record<string, M>,
  options: { deployments?: SnapshotNodes; separations?: SnapshotNodes; nozzles?: SnapshotNodes;
    stageMass?: SnapshotNodes; stageActiveness?: Record<string, boolean> } = {},
): Omit<SavedConfig, 'motors' | 'deployments' | 'separations' | 'nozzles'> & {
  motors: Record<string, M>;
  deployments: NonNullable<SavedConfig['deployments']>;
  separations: NonNullable<SavedConfig['separations']>;
  nozzles: NonNullable<SavedConfig['nozzles']>;
} {
  const deployments: NonNullable<SavedConfig['deployments']> = lookupTable({});
  const separations: NonNullable<SavedConfig['separations']> = lookupTable({});
  const nozzles: NonNullable<SavedConfig['nozzles']> = lookupTable({});
  const put = <T>(map: Record<string, T>, id: string, value: T) => {
    Object.defineProperty(map, id, { value, enumerable: true, writable: true, configurable: true });
  };
  const visit = (nodes: ComponentNode[]) => {
    for (const node of nodes) {
      if (node.id && includesNode(options.deployments, node.id) && (node.type === 'parachute' || node.type === 'streamer')) {
        put(deployments, node.id, {
          deployEvent: String(node['deployEvent'] ?? 'ejection'),
          deployAltitude: num(node, 'deployAltitude', 200), deployDelay: num(node, 'deployDelay', 0),
        });
      }
      if (node.id && (node.type === 'stage' || node.type === 'parallelstage')) {
        if (includesNode(options.separations, node.id)) put(separations, node.id, {
          separationEvent: typeof node['separationEvent'] === 'string' ? node['separationEvent'] : 'ejection',
          separationDelay: num(node, 'separationDelay', 0), separationAltitude: num(node, 'separationAltitude', 200),
        });
        const d = node['nozzleExitDiameter'];
        if (includesNode(options.nozzles, node.id)) nozzles[node.id] = boundedNozzleDiameter(d);
      }
      visit(node.children ?? []);
    }
  };
  visit(tree.components);
  return {
    id: configUuid(), name: null, isDefault: false, motors,
    deployments, separations, nozzles,
    ...(options.stageMass ? { stageMassOverrides: Object.fromEntries(
      Object.entries(captureTreeStageMass(tree)).filter(([id]) => includesNode(options.stageMass, id))) } : {}),
    ...(options.stageActiveness ? { stageActiveness: { ...options.stageActiveness } } : {}),
  };
}
