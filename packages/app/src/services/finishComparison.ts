import { OrkRocket, type ComponentNode, type RocketTree } from '@online-openrocket/engine';
import { FINISH, hasSurfaceFinish, presetSurfaceRoughness, surfaceRoughnessOf } from '../tree/schema.js';
import { engineTree } from '../tree/treeModel.js';
import { fmtAltitude } from '../prefs/units.js';
import { reflyRun, type LaunchFlight, type ReflyInput } from './flightRunner.js';
import { throwIfAborted } from './abortSignal.js';
import { recordedPeak } from './flightPeak.js';
import { abortBeforeLanding } from './flightAdvisories.js';

export const FINISH_COMPARISON_HELP = 'Runs up to two extra flights after the Launch result appears. Each part moves one step smoother or rougher on the surface finish list, using the same motors, ejection settings, weather and aerodynamic model.';

const LADDER = FINISH.options.map(([finish]) => ({ finish, roughness: presetSurfaceRoughness(finish) }));
type Direction = 'smoother' | 'rougher';
const ROUGHNESS_TOLERANCE_M = 1e-12;

type FinishApogee = { apogeeM: number | null } | null;
export type FinishComparison = Record<Direction, FinishApogee>;

/** Change each exterior part by one preset step and keep parts at the end of the ladder. */
export function nextFinishTree(tree: RocketTree, direction: Direction): RocketTree | null {
  const ladder = direction === 'smoother' ? LADDER : LADDER.slice().reverse();
  let changed = false;
  const visit = (node: ComponentNode, parent?: ComponentNode): ComponentNode => {
    const children = node.children?.map(child => visit(child, node));
    const copy: ComponentNode = { ...node, ...(children ? { children } : {}) };
    if (!hasSurfaceFinish(node.type) || node.type === 'fairing') return copy;
    const roughness = surfaceRoughnessOf(node, parent) ?? presetSurfaceRoughness(String(node['finish']).toLowerCase());
    const current = LADDER.find(preset => Math.abs(preset.roughness - roughness) <= ROUGHNESS_TOLERANCE_M)
      ?.roughness ?? roughness;
    const next = ladder.find(preset => direction === 'smoother' ? preset.roughness < current : preset.roughness > current);
    if (!next) return copy;
    changed = true;
    copy['finish'] = next.finish;
    delete copy.surfaceRoughness;
    return copy;
  };
  const components = tree.components.map(node => visit(node));
  return changed ? { ...tree, components } : null;
}

export interface FinishComparisonControl {
  signal?: AbortSignal;
  isCurrent?: () => boolean;
  yieldToUi?: () => Promise<void>;
}

export function reachedApogee(result: LaunchFlight['result']): boolean {
  return result.events.some(e => e.type === 'APOGEE') && !abortBeforeLanding(result.events)
    && !recordedPeak(result).stillClimbing;
}

export async function flyFinishComparison(tree: RocketTree, flight: LaunchFlight, replay: Pick<ReflyInput,
  'assigned' | 'hardware' | 'refusedMountIds' | 'primaryMountId' | 'simOptions' | 'fly'>,
  { signal, isCurrent = () => true, yieldToUi = () => new Promise(resolve => setTimeout(resolve, 0)) }: FinishComparisonControl = {},
): Promise<FinishComparison | undefined> {
  throwIfAborted(signal);
  if (!isCurrent() || !reachedApogee(flight.result)) return undefined;
  const apogee = (direction: Direction): FinishApogee => {
    const comparison = nextFinishTree(tree, direction);
    if (!comparison) return null;
    let rocket: OrkRocket | undefined;
    try {
      rocket = OrkRocket.buildTree(engineTree(comparison));
      const result = reflyRun(rocket, { ...replay, tree: comparison, restore: replay.fly,
        delayS: flight.flownDelayS, delayResolution: flight.delayResolution, motorIdentityVerified: true });
      return { apogeeM: reachedApogee(result) && Number.isFinite(result.summary.maxAltitude)
        ? result.summary.maxAltitude : null };
    } catch {
      return { apogeeM: null };
    } finally {
      rocket?.release();
    }
  };
  const smoother = apogee('smoother');
  await yieldToUi();
  throwIfAborted(signal);
  if (!isCurrent()) return undefined;
  return { smoother, rougher: apogee('rougher') };
}

export function finishComparisonText(comparison: FinishComparison, unit: string): string {
  const result = (direction: Direction) => {
    const side = comparison[direction];
    if (side === null) return `no ${direction} finish`;
    return `${direction} finish ${side.apogeeM === null ? 'unavailable' : `${fmtAltitude(unit, side.apogeeM)} ${unit}`}`;
  };
  return `Whole-rocket finish comparison · apogee with ${result('smoother')} · ${result('rougher')}.`;
}
