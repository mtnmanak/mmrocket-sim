import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { aftLayout } from '../tree/aftLayout.js';
import { mountBore } from '../tree/scaleRocket.js';
import { findParent, stageIdByNode } from '../tree/treeModel.js';
import type { BatchMountOption, BatchSplit } from './batchSweep.js';

/** Inclusive 0.5 mm with a metre allowance for computed tube dimensions and offsets. */
export function withinHalfMillimetre(differenceM: number): boolean {
  return Math.abs(differenceM) <= 0.0005 + 1e-9;
}

const turn = 2 * Math.PI;
const inSlot = (angle: number, anchor: number, slotAngle: number) =>
  Math.abs((angle - anchor + turn) % turn - slotAngle) <= Math.PI / 180 + 1e-12;

function ringPositions(tree: RocketTree) {
  return new Map(aftLayout(tree, 0).inner.filter(s => s.kind === 'circle').map(s => [s.key, {
    radius: Math.hypot(s.y, s.z), angle: (Math.atan2(s.z, s.y) + turn) % turn,
  }]));
}

function* ringCombinations(slots: readonly BatchMountOption[][], chosen: BatchMountOption[]): Generator<BatchMountOption[]> {
  if (!slots.length) { yield chosen; return; }
  for (const mount of slots[0]!) yield* ringCombinations(slots.slice(1), [...chosen, mount]);
}

/** Find a ring among the selected tube's peers while leaving the all-mounts choice stage-wide. */
export function batchRingChoice(tree: RocketTree, matching: readonly BatchMountOption[], selectedId: string): {
  ring: BatchMountOption[] | null; suggested: BatchMountOption[] | null; ambiguous: boolean;
} {
  const absent = { ring: null, suggested: null, ambiguous: false };
  if (matching.length < 5) return absent;
  const parent = findParent(tree, selectedId);
  if (!parent || parent === 'stage' || !['bodytube', 'innertube', 'tubecoupler'].includes(parent.type)) return absent;
  const tubes = new Map((parent.children ?? []).filter(n => n.type === 'innertube'
    && (n['cluster'] === undefined || n['cluster'] === 'single')).map(n => [n.id, mountBore(n)]));
  const peers = matching.filter(m => m.motorCount === 1 && tubes.has(m.id));
  if (peers.length < 4) return absent;
  const positions = ringPositions(tree);
  const offset = (id: string) => positions.get(id)?.radius ?? Infinity;
  const seen = new Set<string>();
  let selectedRing: BatchMountOption[] | undefined;
  let otherRing: BatchMountOption[] | undefined;
  let otherAmbiguous = false;
  for (const anchor of peers) {
    const position = positions.get(anchor.id);
    if (!position || position.radius <= 0) continue;
    const neighbours = peers.filter(m => m !== anchor && offset(m.id) > 0
      && withinHalfMillimetre(offset(m.id) - position.radius)
      && withinHalfMillimetre(tubes.get(m.id)! - tubes.get(anchor.id)!));
    for (const count of [4, 6]) {
      if (neighbours.length < count - 1) continue;
      // Prune by angular slot before testing the full bore and radius ranges.
      const slots = Array.from({ length: count - 1 }, (_, i) => neighbours.filter(m =>
        inSlot(positions.get(m.id)!.angle, position.angle, (i + 1) * turn / count)));
      if (slots.some(slot => !slot.length)) continue;
      if (otherAmbiguous && anchor.id !== selectedId) {
        const selectedSlot = slots.findIndex(slot => slot.some(m => m.id === selectedId));
        if (selectedSlot < 0) continue;
        slots[selectedSlot] = slots[selectedSlot]!.filter(m => m.id === selectedId);
      }
      for (const combination of ringCombinations(slots, [anchor])) {
        const ring = peers.filter(m => combination.includes(m));
        const containsSelected = ring.some(m => m.id === selectedId);
        if (!containsSelected && otherAmbiguous) continue;
        const key = JSON.stringify(ring.map(m => m.id));
        if (seen.has(key)) continue;
        seen.add(key);
        if (!batchRingSplits(tree, ring, positions).halves) continue;
        if (containsSelected) {
          if (selectedRing) return { ...absent, ambiguous: true };
          selectedRing = ring;
        } else if (otherRing) otherAmbiguous = true;
        else otherRing = ring;
      }
    }
  }
  if (selectedRing) {
    if (selectedRing.length === matching.length) return absent;
    if (selectedRing.length === peers.length || otherRing || peers.some(m => !selectedRing.includes(m) && withinHalfMillimetre(offset(m.id)))) {
      return { ...absent, ring: selectedRing };
    }
  } else if (otherAmbiguous) return { ...absent, ambiguous: true };
  else if (otherRing && withinHalfMillimetre(offset(selectedId))) return { ...absent, suggested: otherRing };
  return absent;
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
    return inSlot(p.angle, anchor.angle, slot * turn / n);
  }))) return absent;
  const make = (groups: string[][]): BatchSplit => ({ tree, mountIds: groups.map(g => g[0]!),
    mountGroups: groups, groupSize: groups[0]!.length, pattern: n === 4 ? '4-ring' : '6-ring' });
  const halves = make([ordered.filter((_, i) => i % 2 === 0).map(p => p.id), ordered.filter((_, i) => i % 2 === 1).map(p => p.id)]);
  const pairs = n === 6 ? make(ordered.slice(0, 3).map((p, i) => [p.id, ordered[i + 3]!.id])) : null;
  return { halves, pairs };
}
