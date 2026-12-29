import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { aftLayout } from '../tree/aftLayout.js';
import { mountBore } from '../tree/scaleRocket.js';
import { findNode, findParent, stageIdByNode } from '../tree/treeModel.js';
import type { BatchMountOption, BatchSplit } from './batchSweep.js';

/** Inclusive 0.5 mm with a metre allowance for computed tube dimensions and offsets. */
export function withinHalfMillimetre(differenceM: number): boolean {
  return Math.abs(differenceM) <= 0.0005 + 1e-9;
}

const TURN = 2 * Math.PI;
const DEGREE = Math.PI / 180;
/** How far an angle lies from its slot, across 0 as well. */
const slotError = (angle: number, slot: number) => Math.abs((angle - slot + 1.5 * TURN) % TURN - TURN / 2);

function ringPositions(tree: RocketTree) {
  return new Map(aftLayout(tree, 0).inner.filter(s => s.kind === 'circle').map(s => [s.key, {
    radius: Math.hypot(s.y, s.z), angle: (Math.atan2(s.z, s.y) + TURN) % TURN,
  }]));
}

/** What Batch can say about a ring of single tubes. */
export interface BatchRingChoice {
  /** The one ring that holds the selected tube, when other mounts match too. */
  ring: BatchMountOption[] | null;
  /** The selected tube sits on the axis and there is exactly one ring to choose: that ring. */
  suggested: BatchMountOption[] | null;
  /** Several rings: through the selected tube, or to choose from when it sits on the axis. */
  several: 'tube' | 'axis' | null;
}

/**
 * Find the ring of the selected tube among the tubes beside it; the all-mounts choice stays
 * stage-wide. Two tubes in one place of a ring count as several rings, so no combination is ever
 * tried and the work grows with the number of tubes only.
 */
export function batchRingChoice(tree: RocketTree, matching: readonly BatchMountOption[], selectedId: string): BatchRingChoice {
  const absent: BatchRingChoice = { ring: null, suggested: null, several: null };
  if (matching.length < 5) return absent;
  const positions = ringPositions(tree);
  const tubes = matching.flatMap(mount => {
    const node = findNode(tree, mount.id), parent = findParent(tree, mount.id), at = positions.get(mount.id);
    return mount.motorCount === 1 && at && node?.type === 'innertube' && (node['cluster'] === undefined || node['cluster'] === 'single')
      && parent && parent !== 'stage' && ['bodytube', 'innertube', 'tubecoupler'].includes(parent.type)
      ? [{ mount, parent, bore: mountBore(node), ...at }] : [];
  });
  const selected = tubes.find(t => t.mount.id === selectedId);
  if (!selected) return absent;

  const ringsThrough = (tube: typeof selected): { rings: BatchMountOption[][]; crowded: boolean } => {
    const rings: BatchMountOption[][] = [];
    let crowded = false;
    const near = tubes.filter(t => t !== tube && t.parent === tube.parent && t.radius > 0
      && withinHalfMillimetre(t.radius - tube.radius) && withinHalfMillimetre(t.bore - tube.bore));
    for (const count of [4, 6]) {
      if (near.length < count - 1) continue;
      // Any tube of a ring may be its anchor, 1 degree each way, so two of them can be 2 degrees off.
      const slots = Array.from({ length: count - 1 }, (_, i) =>
        near.filter(t => slotError(t.angle, tube.angle + (i + 1) * TURN / count) <= 2 * DEGREE + 1e-12));
      if (slots.some(slot => slot.length === 0)) continue;
      if (slots.some(slot => slot.length > 1)) { crowded = true; continue; }
      const ids = new Set([tube.mount.id, ...slots.map(slot => slot[0]!.mount.id)]);
      const ring = matching.filter(m => ids.has(m.id));
      if (batchRingSplits(tree, ring, positions).halves) rings.push(ring);
    }
    return { rings, crowded };
  };

  if (!withinHalfMillimetre(selected.radius)) {
    const { rings, crowded } = ringsThrough(selected);
    if (crowded || rings.length > 1) return { ...absent, several: 'tube' };
    return rings[0] && rings[0].length < matching.length ? { ...absent, ring: rings[0] } : absent;
  }
  let only: BatchMountOption[] | null = null;
  for (const tube of tubes) {
    if (withinHalfMillimetre(tube.radius)) continue;
    const { rings, crowded } = ringsThrough(tube);
    if (crowded || rings.length > 1 || (rings[0] && only && rings[0][0] !== only[0])) return { ...absent, several: 'axis' };
    only ??= rings[0] ?? null;
  }
  return { ...absent, suggested: only };
}

/** Use the Aft view's actual tube centres, including radial offsets and inherited rotation. */
export function batchRingSplits(tree: RocketTree, targets: readonly BatchMountOption[], layout?: ReturnType<typeof ringPositions>): {
  halves: BatchSplit | null; pairs: BatchSplit | null;
} {
  const absent = { halves: null, pairs: null };
  const n = targets.length;
  if (n !== 4 && n !== 6) return absent;
  const nodes = new Map<string, { node: ComponentNode; parent: ComponentNode | undefined }>();
  const walk = (children: ComponentNode[], parent?: ComponentNode) => {
    for (const node of children) {
      if (node.id) nodes.set(node.id, { node, parent });
      walk(node.children ?? [], node);
    }
  };
  walk(tree.components);
  const first = nodes.get(targets[0]!.id);
  if (!first?.parent || !['bodytube', 'innertube', 'tubecoupler'].includes(first.parent.type)) return absent;
  const stages = stageIdByNode(tree);
  const stage = stages.get(targets[0]!.id);
  if (stage === undefined || targets.some(m => {
    const found = nodes.get(m.id);
    return !found || found.parent !== first.parent || found.node.type !== 'innertube'
      || m.motorCount !== 1 || found.node['cluster'] !== undefined && found.node['cluster'] !== 'single'
      || stages.get(m.id) !== stage || !withinHalfMillimetre(mountBore(found.node) - mountBore(first.node));
  })) return absent;
  const bores = targets.map(m => mountBore(nodes.get(m.id)!.node));
  if (!withinHalfMillimetre(Math.max(...bores) - Math.min(...bores))) return absent;
  const shapes = layout ?? ringPositions(tree);
  const positions = targets.map(m => {
    const circle = shapes.get(m.id);
    return circle ? { id: m.id, ...circle } : null;
  });
  if (positions.some(p => !p)) return absent;
  const sorted = positions.filter(p => p !== null).sort((a, b) => a.angle - b.angle);
  const start = sorted.findIndex(p => p.id === targets[0]!.id);
  const ordered = [...sorted.slice(start), ...sorted.slice(0, start)];
  // Compare the entire radius range, rather than allowing two ends each half a millimetre from a reference.
  if (ordered.some(p => p.radius <= 0)
    || !withinHalfMillimetre(Math.max(...ordered.map(p => p.radius)) - Math.min(...ordered.map(p => p.radius)))) return absent;
  // Dec21:S3d-2 / Dec21:S3d-b5: any tube can anchor the evenly spaced positions.
  if (!sorted.some((anchor, anchorIndex) => sorted.every((p, i) => {
    const slot = (i - anchorIndex + n) % n;
    return slotError(p.angle, anchor.angle + slot * TURN / n) <= DEGREE + 1e-12;
  }))) return absent;
  const make = (groups: string[][]): BatchSplit => ({ tree, mountIds: groups.map(g => g[0]!),
    mountGroups: groups, groupSize: groups[0]!.length, pattern: n === 4 ? '4-ring' : '6-ring' });
  const halves = make([ordered.filter((_, i) => i % 2 === 0).map(p => p.id), ordered.filter((_, i) => i % 2 === 1).map(p => p.id)]);
  const pairs = n === 6 ? make(ordered.slice(0, 3).map((p, i) => [p.id, ordered[i + 3]!.id])) : null;
  return { halves, pairs };
}
