import type { FlightEvent, FlightResult, RocketTree } from '@online-openrocket/engine';
import { boosterBranches } from '@online-openrocket/engine';
import { kernelStageIdByNode } from '../tree/treeModel.js';

/**
 * The kernel numbers stages depth-first. A split cuts the current interval of
 * stage numbers in two, and the same event appears on both resulting branches.
 * Parents are recorded before their children, including splits at the same time.
 */
export function branchStages(tree: RocketTree, result: FlightResult) {
  const stageOf = kernelStageIdByNode(tree);
  const ids = [...new Set(stageOf.values())];
  const ranks = new Map(ids.map((id, rank) => [id, rank]));
  const branches = [result, ...boosterBranches(result)];
  const starts = new Map<string, { end: number; time: number }>();
  const carrier = new Map<string, typeof branches[number]>();
  const membership = new Map<typeof branches[number], {
    initial: string[];
    departures: ReadonlyMap<string, FlightEvent>;
  }>();

  for (const [index, branch] of branches.entries()) {
    const cuts = (branch.events ?? []).filter(event => event.type === 'STAGE_SEPARATION');
    const birth = index === 0 ? undefined : cuts.shift();
    const start = index === 0 ? 0 : ranks.get(birth?.sourceId ?? '');
    const entry = index === 0 ? { end: ids.length, time: -Infinity } : starts.get(birth?.sourceId ?? '');
    if (start === undefined || !entry || (index > 0 && entry.time !== birth?.time)) continue;
    let end = entry.end;
    const initial = ids.slice(start, end);
    const departures = new Map<string, FlightEvent>();
    const birthEntries = new Map<string, { end: number; time: number }>();
    const leave = (split: FlightEvent) => {
      const rank = ranks.get(split.sourceId ?? '');
      if (rank === undefined || rank <= start || rank >= end || !Number.isFinite(split.time)) return false;
      birthEntries.set(split.sourceId!, { end, time: split.time });
      for (const id of ids.slice(rank, end)) departures.set(id, split);
      end = rank;
      return true;
    };
    if (!cuts.every(leave)) continue;
    membership.set(branch, { initial, departures });
    for (const [id, entry] of birthEntries) starts.set(id, entry);
    for (const id of ids.slice(start, end)) carrier.set(id, branch);
  }

  const carriersKnown = branches.every(branch => membership.has(branch));
  if (!carriersKnown) {
    for (const [id, branch] of carrier) if (branch === result) carrier.delete(id);
    const firstStage = ids.slice(0, 1);
    for (const id of firstStage) carrier.set(id, result);
    membership.set(result, { initial: firstStage, departures: new Map() });
  }

  const stagesAt = (branch: typeof branches[number], through?: FlightEvent) => {
    const carried = membership.get(branch);
    if (!carried) return undefined;
    const eventIndex = through ? branch.events.indexOf(through) : Infinity;
    return carried.initial.filter(id => {
      const departure = carried.departures.get(id);
      if (!departure) return true;
      if (!through) return false;
      // If the clock is the same, use the kernel's recorded event order.
      return departure.time === through.time ? branch.events.indexOf(departure) > eventIndex : departure.time > through.time;
    });
  };
  return { stageOf, membership, carrier, stagesAt, carriersKnown };
}
