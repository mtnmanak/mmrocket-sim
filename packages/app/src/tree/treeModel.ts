import { noteField } from '../services/noteField.js';
import { knownIgnitionEvent, knownUnlitIgnition } from '../services/ignitionEvent.js';
import { ownEntry } from '../services/ownEntry.js';
import type { FlightTree, MountMotor, SavedConfig } from '../model/design.js';
import type { UnitSelection } from '../prefs/units.js';
// The engine is imported as a VALUE here, not only as types: the two
// body-CD-referenced protuberance classes need the kernel to tell them what
// this design's own body CD is (see bodyDragReference). This module is already
// the engine boundary — engineTree is the app→kernel lowering — so the
// dependency lives where the lowering does.
//
// What that costs, MEASURED 2026-08-25 rather than assumed. To the shipped
// bundle: NOTHING. App.tsx already value-imports OrkRocket/resetEngine (so do
// simReport for boosterBranches and, then, BatchSimulate for OrkRocket — services/batchSweep
// since the 2026-09-22 audit), and no code path in the
// app dynamic-imports the engine — so vendor/orkengine.mjs (2,705,823 bytes;
// 41 ms of top-level eval, since orkEngine.ts imports it statically and TeaVM
// has no lazy init) is in the eager entry chunk either way. The build emits one
// 2.17 MB entry chunk that holds the kernel, loaded by a plain module script in
// index.html; there is no separate engine chunk to defer.
//
// What it DOES change is downstream module graphs: orkFile, rasaeroFile,
// rocksimFile, componentTable and finAlign now evaluate the kernel in their
// vitest worker. Cost: three such test files together 779 ms against 285 ms for
// three comparable kernel-free ones — about +165 ms each — while the whole
// 60-file, 941-test app suite still runs in 4.8 s. Not worth splitting
// engineTree back out for, and it would not be a cheap split anyway:
// bodyDragReference and engineTree call each other.
import { cautionNote } from '../services/importNotes.js';
import { OrkRocket } from '@online-openrocket/engine';
import { recordCurrentPlacement } from '../services/legacyPositionCheck.js';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { axialLength, positionOf, resolveAbsolutePositions } from './position.js';
import { defaultParams, DISPLAY_NAME, FIELDS, FINISH, hasSurfaceFinish, supportsCustomSurfaceRoughness, surfaceFinishPresetLabel, surfaceRoughnessLabel, surfaceRoughnessOf, type EditorComponentType } from './schema.js';
import { shroudEnds, surfaceBumpFrontalArea } from './shroud.js';
import { clusterCount } from './cluster.js';
import { isChargeRole, isDeploymentCharge, isRecoveryDevice } from './chargeFields.js';
import { chargePlan, type DeviceCharges } from './deploymentCharges.js';
import { num, numOpt, numOrNull } from './nodeNum.js';
import { sanitizeTree } from './sanitize.js';
import { liftMassComponentParts } from './massComponentParts.js';
import { flownCanopyVent } from './canopyVent.js';
import { KERNEL_DEFAULT_CD, KERNEL_DEFAULT_FIN_POINTS, kernelNum, kernelRecoveryCd } from './kernelDefaults.js';
import { resolveTransitionRadii } from './transitionRadii.js';
import { boundedNozzleDiameter } from './nozzles.js';
import { reducePi } from './mountAngle.js';

/**
 * Immutable tree-editing helpers. Every node carries a unique editor id
 * (also used by the engine's setMotorById). All operations return new trees.
 */

let counter = 1;
// Leave ample exact-integer headroom; restored hostile IDs cannot advance it
// near rollover. Minted IDs are monotonic and need no retained registry.
const MAX_RESTORED_ID = 2 ** 50;

export function freshId(): string {
  if (counter >= MAX_RESTORED_ID) {
    if (crypto.randomUUID) return crypto.randomUUID();
    // Defence for non-app callers; the browser entry requires randomUUID.
    return `r${Array.from(crypto.getRandomValues(new Uint32Array(4)),
      value => value.toString(16).padStart(8, '0')).join('')}`;
  }
  return `c${counter++}`;
}

/**
 * Bumps the id counter past every `c<N>` id already in the tree. Restored
 * sessions and opened files carry ids minted by a PREVIOUS page load; without
 * reseeding, the first freshId() after a reload collides with them (duplicate
 * ids break selection, updateNode and setMotorById).
 */
export function reserveNodeIds(ids: Iterable<string>): void {
  for (const id of ids) {
    const m = /^c(\d+)$/.exec(id);
    const n = m ? Number(m[1]) : NaN;
    if (Number.isSafeInteger(n) && n < MAX_RESTORED_ID) counter = Math.max(counter, n + 1);
  }
}

function reseedIds(tree: RocketTree): void {
  const walk = (nodes: ComponentNode[]) => {
    for (const n of nodes) {
      if (n.id) reserveNodeIds([n.id]);
      const chargeFor = isDeploymentCharge(n) ? n['chargeFor'] : undefined;
      if (typeof chargeFor === 'string') reserveNodeIds([chargeFor]);
      walk(n.children ?? []);
    }
  };
  walk(tree.components);
}

export function makeNode(type: EditorComponentType): ComponentNode {
  return {
    type,
    id: freshId(),
    name: DISPLAY_NAME[type],
    ...defaultParams(type),
    ...(hasSurfaceFinish(type) || type === 'railbutton' ? { finish: 'smooth' } : {}),
  } as ComponentNode;
}

export function findNode(tree: RocketTree, id: string): ComponentNode | null {
  const walk = (nodes: ComponentNode[]): ComponentNode | null => {
    for (const n of nodes) {
      if (n.id === id) return n;
      const hit = walk(n.children ?? []);
      if (hit) return hit;
    }
    return null;
  };
  return walk(tree.components);
}

/**
 * Post-Release-C invariant: tree.components is ALWAYS a list of stage nodes
 * (the desktop model — stage 0 on top, boosters after). Legacy flat trees
 * (pre-v0.009 sessions/files) are wrapped by normalizeTree at every load
 * boundary. The engine accepts both shapes.
 *
 * It is also THE load boundary's sanitize pass (audit 2026-09-22): every file,
 * share link and restored session comes through here, so `sanitizeTree` runs
 * here and nothing downstream sees a count, dimension or enum string outside
 * the limits table in schema.ts. The importers run it first with their own
 * notes; session restore collects its repairs here for the same load notice.
 */
export function normalizeTree(
  tree: RocketTree, notes?: string[], options?: { preserveAbsolutePositions?: boolean; units?: UnitSelection },
): RocketTree {
  tree = repairTreeShape(tree, notes);
  reseedIds(tree);
  // Position conversion also reads ancestor offsets: repair them before arithmetic.
  tree = sanitizeTree(tree, notes, options?.units);
  // A load-time historical placement check needs the stored absolute fields
  // after shape validation, before today's equivalent top-offset conversion.
  tree = sanitizeTree(options?.preserveAbsolutePositions ? tree : resolveAbsolutePositions(tree), notes, options?.units);
  // OpenRocket 26.11 nests parts in a mass component; the kernel refuses that tree.
  // Not in a pass that keeps absolute positions: a part's place inside is known only once they are resolved, in the pass that follows.
  if (!options?.preserveAbsolutePositions) tree = liftMassComponentParts(tree, notes);
  if (tree.components.length === 0) {
    return { ...tree, components: [makeStage('Sustainer')] };
  }
  if (tree.components.every((n) => n.type === 'stage')) {
    // Already staged — just guarantee ids (older data may lack them).
    let changed = false;
    const components = tree.components.map((s) => {
      if (s.id) return s;
      changed = true;
      return { ...s, id: freshId() } as ComponentNode;
    });
    return changed ? { ...tree, components } : tree;
  }
  if (tree.components.some((n) => n.type === 'stage')) {
    // Mixed list (no importer produces this, but defend the invariant):
    // fold each loose node into the nearest preceding stage.
    const components: ComponentNode[] = [];
    for (const n of tree.components) {
      if (n.type === 'stage') {
        components.push(n.id ? n : ({ ...n, id: freshId() } as ComponentNode));
      } else {
        if (components.length === 0) components.push(makeStage('Sustainer'));
        const last = components[components.length - 1]!;
        components[components.length - 1] = {
          ...last,
          children: [...(last.children ?? []), n],
        } as ComponentNode;
      }
    }
    return { ...tree, components };
  }
  return {
    ...tree,
    components: [{ ...makeStage('Sustainer'), children: tree.components } as ComponentNode],
  };
}

/** Repair stored shapes before any recursive id, position or dimension walk. */
export function repairTreeShape(tree: RocketTree, notes?: string[]): RocketTree {
  // D7: a removed part or a substituted outline changes what flies — Caution
  // (G04/I05). A translation that keeps the outline is Information.
  const note = (text: string, kind = 'I05.tree-repair', caution = true) => {
    if (!notes || notes.includes(text)) return;
    if (caution) cautionNote(notes, kind, text); else notes.push(text);
  };
  const repair = (source: unknown[], depth: number): ComponentNode[] => {
    let changed = false;
    const target: ComponentNode[] = [];
    for (const value of source) {
      if (!value || typeof value !== 'object' || Array.isArray(value)
          || Object.getPrototypeOf(value) !== Object.prototype
          || typeof (value as Record<string, unknown>)['type'] !== 'string') {
        note('A component that could not be read was removed.', 'G04.part-removed');
        changed = true;
        continue;
      }
      let node = value as ComponentNode;
      if (node.children !== undefined) {
        const children = node.children;
        if (!Array.isArray(children)) {
          note(`Component “${noteField(nameOr(node, node.type))}”: its unreadable children were removed.`);
          node = { ...node, children: [] };
        } else if (depth >= 128 && children.length) {
          note(`Component “${noteField(nameOr(node, node.type))}”: children nested beyond 128 levels were removed.`);
          node = { ...node, children: [] };
        } else {
          const repaired = repair(children, depth + 1);
          if (repaired !== children) node = { ...node, children: repaired };
        }
      }
      if (node.type === 'freeformfinset' && node['points'] !== undefined) {
        const points = node['points'];
        let readable = Array.isArray(points) && points.every((p: unknown) => Array.isArray(p)
          && p.length === 2 && p.every((v: unknown) => typeof v === 'number' && Number.isFinite(v)));
        if (readable && Array.isArray(points) && points.length) {
          const [x0, y0] = points[0] as [number, number];
          // FreeformFinSet.setPoints moves the first point to the origin before positioning.
          if (x0 * x0 + y0 * y0 > 1e-12) {
            const shifted = (points as [number, number][]).map(([x, y]) => [x - x0, y - y0]);
            readable = shifted.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
            if (readable) {
              node = { ...node, points: shifted };
              note(`Fin set “${noteField(nameOr(node, 'freeform'))}”: its points were moved to the origin to match desktop OR.`, 'I05.origin', false);
            }
          }
        }
        if (!readable) {
          node = { ...node, points: KERNEL_DEFAULT_FIN_POINTS.map(([x, y]) => [x, y]) };
          note(`Fin set “${noteField(nameOr(node, 'freeform'))}”: its outline was not used — the points were unreadable. The set keeps a default outline; redraw it in the fin editor.`);
        }
      }
      if (node !== value) changed = true;
      target.push(node);
    }
    return changed ? target : source as ComponentNode[];
  };
  if (!Array.isArray(tree.components)) {
    note('The unreadable component list was removed.');
    return { ...tree, components: [] };
  }
  const components = repair(tree.components, 0);
  return components === tree.components ? tree : { ...tree, components };
}

function makeStage(name: string): ComponentNode {
  return { type: 'stage', id: freshId(), name, children: [] } as ComponentNode;
}

/** The stage nodes, top (sustainer) first. */
export function stages(tree: RocketTree): ComponentNode[] {
  return tree.components.filter((n) => n.type === 'stage');
}

/**
 * Tree components as a stage-node list for the file exporters — legacy flat
 * trees (pre-v0.009 tests/back-compat callers) wrap into one implicit
 * Sustainer. Normalized app trees pass through unchanged.
 */
export function asStageNodes(tree: RocketTree): ComponentNode[] {
  return tree.components.every((c) => c.type === 'stage')
    ? tree.components
    : [{ type: 'stage', name: 'Sustainer', children: tree.components } as ComponentNode];
}

export const EMPTY_DESIGN_SAVE_MESSAGE = 'Add at least one nose cone, body tube or transition before saving.';

export function hasStageParts(tree: RocketTree): boolean {
  return asStageNodes(tree).some(stage => Boolean(stage.children?.length));
}

/** Appends a booster stage below the existing ones. */
/**
 * The default name for the stage at index `i`: Sustainer, Booster, then
 * Booster 2, 3 …
 *
 * A stage's name is POSITIONAL — it says where the stage sits in the stack,
 * not what anyone called it — so every place that has to invent one names it
 * from here. One copy, because the same three cases were written out in four
 * places and had already drifted apart (the `.ork` importer calls index 1
 * "Booster 1" where this calls it "Booster"); the importers are left alone for
 * now, because changing them changes what an imported file is called.
 */
export function stageDefaultName(i: number): string {
  return i === 0 ? 'Sustainer' : i === 1 ? 'Booster' : `Booster ${i}`;
}

export function addStage(tree: RocketTree): { tree: RocketTree; newId: string } {
  const stage = makeStage(stageDefaultName(stages(tree).length));
  return { tree: { ...tree, components: [...tree.components, stage] }, newId: stage.id! };
}

/** Index of the stage containing the node (0 = sustainer), or -1. */
export function stageIndexOf(tree: RocketTree, id: string): number {
  const contains = (n: ComponentNode): boolean =>
    n.id === id || (n.children ?? []).some(contains);
  return tree.components.findIndex((s) => s.id === id || (s.children ?? []).some(contains));
}

/**
 * The mount the hardware is carried on: the topmost-stage mount among
 * `mountIds` THAT ARE STILL IN THE TREE; within a stage the CORE's mounts
 * before a pod set's, and a pod set's before a strap-on's; remaining ties keep
 * the given (assignment / file) order; null when none remain. An id the tree
 * no longer has is dropped BEFORE sorting — `stageIndexOf` returns −1 for it,
 * which would otherwise sort a deleted mount above the sustainer (a stale
 * `mountMotors` record is never pruned when its mount is removed). App's
 * `primaryMountId`, the pad-mass field's gate, the export gate, the .ork
 * attach-on-open and the session migration all use it (v0.118).
 *
 * WHY THE CORE RANKS FIRST (audit 2026-09-22, row 356). A pod set and a
 * strap-on ring live INSIDE the core's stage, so `stageIndexOf` ties them with
 * the core, and assignment order used to decide — a strap-on motor picked
 * before the core's became THE motor. The auto delay was then written onto the
 * strap-ons while the core's card said "(auto delay)" — measured through the
 * kernel on a C6 core with a ring of two C6 strap-ons, the strap-on picked
 * first and auto ticked on both cards: the core flew its 3 s spec delay and
 * 253.7 m, where the core on auto flies 4 s and 257.9 m — and a weighed pad
 * mass rode the strap-ons and separated with them. A strap-on ranks last because it can leave; a pod
 * set stays with the core but is still not its motor. Assignment order still
 * settles a tie between two core mounts (a central mount and a ring), which is
 * the behaviour the guide states.
 */
export function primaryMountOf(tree: RocketTree, mountIds: readonly string[]): string | null {
  if (mountIds.length < 2) {
    const id = mountIds[0];
    return id !== undefined && stageIndexOf(tree, id) !== -1 ? id : null;
  }
  return primaryMountSelector(tree)(mountIds);
}

/** Reuse the stage and assembly ranks when selecting primaries for many loadouts of one tree. */
export function primaryMountSelector(tree: RocketTree): (mountIds: readonly string[]) => string | null {
  const ranks = new Map<string, number>();
  const visit = (node: ComponentNode, stage: number, rank: number) => {
    const { id } = node;
    if (id !== undefined && !ranks.has(id)) ranks.set(id, stage * 3 + rank);
    const childRank = node.type === 'parallelstage' ? 2 : node.type === 'podset' ? Math.max(1, rank) : rank;
    for (const child of node.children ?? []) visit(child, stage, childRank);
  };
  tree.components.forEach((node, stage) => visit(node, stage, 0));
  return mountIds => {
    let best: string | null = null;
    let bestRank = Infinity;
    for (const id of mountIds) {
      const rank = ranks.get(id);
      if (rank !== undefined && rank < bestRank) { best = id; bestRank = rank; }
    }
    return best;
  };
}

/** The motor-link mount: bottom-most stage with a mount, then core, pod, strap-on; ties keep given order. */
export function launchMountOf(tree: RocketTree, mountIds: Iterable<string>): string | null {
  const inTree = [...mountIds].filter((id) => stageIndexOf(tree, id) !== -1);
  return inTree.sort((a, b) => stageIndexOf(tree, b) - stageIndexOf(tree, a) || mountRank(tree, a) - mountRank(tree, b))[0]
    ?? null;
}

/** Mount rank within a stage: the core 0, a pod set's mount 1, a strap-on's 2. */
function mountRank(tree: RocketTree, id: string): number {
  const up = ancestorsOf(tree, id);
  return up.some((a) => a.type === 'parallelstage') ? 2 : up.some((a) => a.type === 'podset') ? 1 : 0;
}

/**
 * True when primaryMountOf cannot tell `a` and `b` apart — both in the tree, in
 * the same stage and the same rank — so only the order it is handed them
 * decides which is primary.
 */
export function mountsTie(tree: RocketTree, a: string, b: string): boolean {
  const stage = stageIndexOf(tree, a);
  return stage !== -1 && stage === stageIndexOf(tree, b) && mountRank(tree, a) === mountRank(tree, b);
}

/**
 * A weighed pad mass moved onto the primary `primaryMountOf` names now, off the
 * record the ranking BEFORE row 356 named — topmost stage, ties in the given
 * order — when those two differ (audit 2026-09-22, row 356, from review).
 *
 * The pad mass lives on the primary's record, and only the primary's is read:
 * the hardware arithmetic, the field and the .ork export gate all skip every
 * other record. So a session or stored configuration saved with a pod or
 * strap-on motor picked before the core's has its weighing on the record that
 * has just stopped being primary, and without this it would be kept but never
 * flown, never shown and never saved — silently, on a pod design whose old
 * flight was mass-correct (pods do not separate). The value is a weighing of
 * the WHOLE stack and its set key names the whole set, so it means the same on
 * the core's record; only where it rides changes, which is the fix.
 *
 * Identity (`motors` returned as given, nothing else set) unless it moves: the
 * rankings agree, the old primary carries no pad mass, or the new one already
 * carries one of its own (then nothing is overwritten). Key order is kept — it
 * is the tie-break between two core mounts. App runs it on the restored working
 * set and on every stored configuration; a `.ork` needs nothing, because its
 * pad mass is rocket-level and attaches to the primary at open.
 */
export function padMassOntoRankedPrimary<T extends { padMassKg?: number; padMassWeighedWith?: string }>(
  tree: RocketTree, motors: Record<string, T>,
): { motors: Record<string, T>; from?: string; to?: string; kg?: number } {
  const ids = Object.keys(motors);
  const now = primaryMountOf(tree, ids);
  const was = ids.filter((id) => stageIndexOf(tree, id) !== -1)
    .sort((a, b) => stageIndexOf(tree, a) - stageIndexOf(tree, b))[0] ?? null;
  if (now == null || was == null || now === was) return { motors };
  const old = motors[was]!;
  const kg = old.padMassKg;
  if (typeof kg !== 'number' || 'padMassKg' in motors[now]!) return { motors };
  const { padMassKg: _p, padMassWeighedWith: key, ...rest } = old;
  return {
    motors: {
      ...motors,
      [was]: rest as T,
      [now]: { ...motors[now]!, padMassKg: kg, ...(key !== undefined ? { padMassWeighedWith: key } : {}) },
    },
    from: was,
    to: now,
    kg,
  };
}

/**
 * Every loaded mount offers the same per-carrier Auto policy, so the box
 * depends on nothing but the mount being in the tree: not on which mount is
 * primary, nor on whether it is ticked (both inputs until v0.144).
 */
export function autoDelayBox(tree: RocketTree, mountId: string): 'optimal' | null {
  return findNode(tree, mountId) ? 'optimal' : null;
}

export function findParent(tree: RocketTree, id: string): ComponentNode | 'stage' | null {
  // 'stage' now means "the rocket root" — only stage nodes live there.
  if (tree.components.some((n) => n.id === id)) return 'stage';
  const walk = (nodes: ComponentNode[]): ComponentNode | null => {
    for (const n of nodes) {
      if ((n.children ?? []).some((c) => c.id === id)) return n;
      const hit = walk(n.children ?? []);
      if (hit) return hit;
    }
    return null;
  };
  return walk(tree.components);
}

/**
 * The chain from a node's parent up to the stage it lives in, nearest first.
 *
 * Used to tell a user their override is being SUPPRESSED: OpenRocket's
 * "override for all subcomponents" flag makes an ancestor's figure stand for
 * its whole subtree, so anything set below it — geometry AND its own overrides
 * — stops contributing. Without a notice that is invisible: you type a mass,
 * nothing changes, and there is nothing on screen to say why.
 */
export function ancestorsOf(tree: RocketTree, id: string): ComponentNode[] {
  const chain: ComponentNode[] = [];
  const walk = (nodes: ComponentNode[], path: ComponentNode[]): boolean => {
    for (const n of nodes) {
      if (n.id === id) {
        chain.push(...[...path].reverse());
        return true;
      }
      if (walk(n.children ?? [], [...path, n])) return true;
    }
    return false;
  };
  walk(tree.components, []);
  return chain;
}

export function isMotorMount(node: ComponentNode): boolean {
  return (node.type === 'innertube' || node.type === 'bodytube') && node['motorMount'] === true;
}

/** Paths use zero-based stage and same-type sibling indices, independent of file and session IDs. */
export function motorMountPaths(tree: RocketTree): Map<string, string> {
  const paths = new Map<string, string>();
  const visit = (children: readonly ComponentNode[], parent: string) => {
    const counts = new Map<ComponentNode['type'], number>();
    for (const node of children) {
      const index = counts.get(node.type) ?? 0;
      counts.set(node.type, index + 1);
      const path = `${parent}/${node.type}[${index}]`;
      if (node.id && isMotorMount(node)) {
        paths.set(node.id, path);
      }
      visit(node.children ?? [], path);
    }
  };
  asStageNodes(tree).forEach((stage, index) => visit(stage.children ?? [], `mp1:stage[${index}]`));
  return paths;
}

/**
 * How many motors the KERNEL flies for this mount: its own cluster count times
 * the instance count of every enclosing pod set and parallel stage.
 *
 * `clusterCount` alone is NOT that number, and the difference is real mass.
 * `MassCalculation.calculateMotors` (carved, :518-555) recurses once per
 * instance at every assembly level and only then multiplies by the cluster, so
 * the multiplicities MULTIPLY down the path. Measured on the shipped kernel
 * 2026-09-21: one 0.1 kg motor on a mount inside a 2-instance pod set adds
 * 0.2 kg, not 0.1 kg — and a weighed pad mass that counted only the cluster
 * invented the difference as airframe hardware and then flew it on every
 * repeated motor.
 *
 * Each instance count is read exactly as the kernel reads it —
 * `flownInstanceCount` (audit 2026-09-22, row 352). Pinned against the kernel,
 * case by case, in `mountMotorCount.kernel.test.ts`.
 */
export function mountMotorCount(tree: RocketTree, mountId: string): number {
  return mountPlacementAndCount(tree, mountId).count;
}

/** Share counts across the loadouts of one operation on a fixed tree. */
export function cachedMountMotorCount(tree: RocketTree): (id: string) => number {
  const counts = new Map<string, number>();
  return id => {
    let count = counts.get(id);
    if (count === undefined) counts.set(id, count = mountMotorCount(tree, id));
    return count;
  };
}

/** Multiplicities along a mount's path. A single pod or strap-on still sets its flag. */
export function mountPlacementAndCount(tree: RocketTree, mountId: string) {
  const placement = {
    inPod: false, inStrapOn: false,
    motorsPerTube: clusterCount(findNode(tree, mountId)?.['cluster'] as string | undefined),
    podCopies: 1, strapOnCopies: 1, enclosingClusterCopies: 1,
  };
  for (const parent of ancestorsOf(tree, mountId)) {
    const copies = copiesInside(parent);
    if (parent.type === 'podset') {
      placement.inPod = true;
      placement.podCopies *= copies;
    } else if (parent.type === 'parallelstage') {
      placement.inStrapOn = true;
      placement.strapOnCopies *= copies;
    } else {
      placement.enclosingClusterCopies *= copies;
    }
  }
  return { placement, count: placement.motorsPerTube * placement.podCopies * placement.strapOnCopies * placement.enclosingClusterCopies };
}

/** Copies of each child the kernel builds inside this parent. */
export function copiesInside(parent: ComponentNode): number {
  if (parent.type === 'podset' || parent.type === 'parallelstage') return flownInstanceCount(parent);
  if (parent.type === 'innertube') return clusterCount(parent['cluster'] as string | undefined);
  return 1;
}

export function enclosingCopyCount(tree: RocketTree | undefined, id: string | undefined): number {
  return tree && id ? ancestorsOf(tree, id).reduce((count, parent) => count * copiesInside(parent), 1) : 1;
}

/**
 * How many copies of a pod set or strap-on the KERNEL builds (audit
 * 2026-09-22, row 352): `ComponentFactory.applyAssembly` hands it
 * `(int) dbl(node, "instanceCount", 2)` — absent, null or non-finite is TWO,
 * and a fraction truncates — and `PodSet`/`ParallelStage.setInstanceCount`
 * ignore anything below one, which leaves their constructors' two standing.
 * The panel no longer lets the Instances field be cleared (it is not
 * `optional` in schema.ts, so an empty draft is discarded), and the .ork
 * importer always writes a count; an absent one now comes from a session saved
 * while the field could still be cleared, or from a hand-edited file.
 * `mountMotorCount` used to read an absent count as ONE, so such a design
 * subtracted one motor from a weighed pad mass where the kernel flies two, and
 * the missing motor flew again as phantom hardware on every flight; `AftView`,
 * `TreeSchematic` and `mountAngle` already drew two.
 *
 * Not `counts.ts`'s `assemblyInstanceCount`, which is how many the views DRAW —
 * rounded and clamped to 32; this is the flown count, unclamped.
 */
export function flownInstanceCount(a: ComponentNode): number {
  const c = Math.trunc(num(a, 'instanceCount', 2));
  return c >= 1 ? c : 2;
}

/**
 * How a mount card says how many motors it fires, or '' for one: "cluster ×4"
 * when the cluster is the whole story, and the total with where the rest come
 * from when a pod set or strap-on ring repeats the mount — "×3 — one per pod",
 * "×6 — a cluster of 3 per strap-on". The card used to print the cluster alone
 * (audit 2026-09-22, row 351), so a motor in a three-pod set read as one while
 * the pad mass, the recovery weight and the flight all carried three. "Per"
 * names the NEAREST repeating assembly, which keeps it true when pods sit
 * inside a strap-on.
 */
export function mountCountNote(tree: RocketTree, mountId: string): string {
  const total = mountMotorCount(tree, mountId);
  if (total <= 1) return '';
  const cluster = clusterCount(findNode(tree, mountId)?.['cluster'] as string | undefined);
  if (total === cluster) return `cluster ×${total}`;
  const nearest = ancestorsOf(tree, mountId).find((a) => a.type === 'podset' || a.type === 'parallelstage'
    || (a.type === 'innertube' && clusterCount(a['cluster'] as string | undefined) > 1));
  const per = nearest?.type === 'innertube' ? 'enclosing tube' : nearest?.type === 'parallelstage' ? 'strap-on' : 'pod';
  return `×${total} — ${cluster > 1 ? `a cluster of ${cluster}` : 'one'} per ${per}`;
}

/**
 * The nearest ancestor whose "Use instead of everything inside" actually suppresses this
 * node's own value for the given quantity, or null when nothing does.
 *
 * BOTH conditions are required, exactly as the kernel requires them —
 * RocketComponent.isCDOverriddenByAncestor is
 * `parent.isCDOverridden() && parent.isSubcomponentsOverriddenCD()`. The flag
 * alone suppresses nothing, and it CAN stand alone: a .ork may carry
 * `<overridesubcomponentsmass>true</overridesubcomponentsmass>` with no
 * `<overridemass>`, and readOverrides preserves the flag either way. Testing
 * the flag on its own would tell a user their value is being covered when it
 * is doing exactly what they typed. A non-finite value is no override either:
 * JSON.stringify hands the kernel null for it, and ComponentFactory sets an
 * override only on a real number (audit row 522).
 */
export function suppressingAncestor(
  tree: RocketTree,
  id: string,
  flagKey: string,
  valueKey: string,
): ComponentNode | null {
  return ancestorsOf(tree, id)
    .find((a) => a[flagKey] === true && numOpt(a, valueKey) !== undefined) ?? null;
}

export function updateNode(
  tree: RocketTree,
  id: string,
  patch: Partial<ComponentNode>,
): RocketTree {
  const apply = (node: ComponentNode): ComponentNode => {
    const next = { ...node, ...patch };
    if (next.surfaceRoughness === undefined) delete next.surfaceRoughness;
    if (node.type === 'masscomponent' && Object.hasOwn(patch, 'length') && patch['length'] !== node['length']
      && !Object.hasOwn(patch, 'rocksimLen')) {
      delete next['rocksimLen'];
      delete next['rocksimImportedLength'];
    }
    // An explicitly stated wall replaces the importer's assumed bore.
    if (node['boreAssumed'] === true && Object.hasOwn(patch, 'thickness')
      && numOpt(next, 'thickness') !== undefined && !Object.hasOwn(patch, 'boreAssumed')) {
      next['boreAssumed'] = false;
    }
    return next;
  };
  const walk = (nodes: ComponentNode[]): ComponentNode[] =>
    nodes.map((n) =>
      n.id === id
        ? apply(n)
        : n.children
          ? ({ ...n, children: walk(n.children) } as ComponentNode)
          : n,
    );
  return { ...tree, components: walk(tree.components) };
}

/**
 * Writes a flight configuration's per-stage nozzle exit diameters (metres,
 * keyed by stage node id) onto the stage nodes — `OrkFlightConfig.nozzles`.
 *
 * Explicit zero is OFF and survives saves and motor changes. Null or invalid
 * values remove the property for automatic fill. Recurses through parallel stages
 * and preserves identity when nothing changes.
 */
export function applyStageNozzles(tree: RocketTree, nozzles: Record<string, number | null>): RocketTree {
  const walk = (nodes: ComponentNode[]): ComponentNode[] => {
    let changed = false;
    const result = nodes.map((n) => {
      const children = n.children ? walk(n.children) : undefined;
      let next = children !== n.children ? { ...n, children } : n;
      if ((n.type === 'stage' || n.type === 'parallelstage') && n.id && Object.hasOwn(nozzles, n.id)) {
        const v = nozzles[n.id];
        const want = boundedNozzleDiameter(v) ?? undefined;
        if (n['nozzleExitDiameter'] !== want) {
          next = { ...next };
          delete next['nozzleExitDiameter'];
          if (want !== undefined) next['nozzleExitDiameter'] = want;
        }
      }
      changed ||= next !== n;
      return next;
    });
    return changed ? result : nodes;
  };
  const components = walk(tree.components);
  return components === tree.components ? tree : { ...tree, components };
}

/** All nozzle-owning assemblies; independent of serial-stage UI indices. */
export function nozzleStages(tree: RocketTree): ComponentNode[] {
  const out: ComponentNode[] = [];
  const walk = (nodes: ComponentNode[]) => {
    for (const n of nodes) {
      if (n.type === 'stage' || n.type === 'parallelstage') out.push(n);
      walk(n.children ?? []);
    }
  };
  walk(tree.components);
  return out;
}

/**
 * The nozzle-owning assemblies whose Nozzle exit diameter Motors & Configuration
 * shows (CFG-SPEC A4, the field's one editor): every one inside an axial stage
 * that holds a motor mount, plus any that already carries a value, so a value
 * with no motor beside it can still be cleared there. Design's read-only line
 * links only to these.
 */
export function nozzleEditableStageIds(tree: RocketTree): Set<string> {
  const ids = new Set<string>();
  const mountStages = new Set(motorMounts(tree).map((m) => stageIndexOf(tree, m.id!)));
  stages(tree).forEach((st) => {
    const withMount = mountStages.has(tree.components.indexOf(st));
    for (const n of nozzleStages({ ...tree, components: [st] })) {
      if (n.id && (withMount || numOrNull(n, 'nozzleExitDiameter') !== null)) ids.add(n.id);
    }
  });
  return ids;
}

/** Cluster times assemblies BELOW the owning stage, never the strap-on ring. */
export function nozzleMotorCount(tree: RocketTree, mountId: string): number {
  let count = clusterCount(findNode(tree, mountId)?.['cluster'] as string | undefined);
  for (const a of ancestorsOf(tree, mountId)) {
    if (a.type === 'stage' || a.type === 'parallelstage') break;
    if (a.type === 'podset') count *= flownInstanceCount(a);
    if (a.type === 'innertube') count *= clusterCount(a['cluster'] as string | undefined);
  }
  return count;
}

/**
 * The same tree with EVERY `nozzleExitDiameter` removed — the design flown as
 * if no stage had one.
 *
 * Written for the batch motor sweep (2026-09-08). Since that date the nozzle
 * does not only trim base drag: under Rogers Kbf or the supersonic
 * model the kernel adds RASAero's pressure-thrust term
 * `A_exit x (101325 - P(h))` to the burning stage, and the batch builds ONE
 * rocket from the design and swaps candidate motors onto it — so a design
 * carrying a 1.875 in exit would have credited every candidate with that
 * nozzle, worth about +18 % of thrust on a 100 N H at a 10 kPa mean deficit
 * (docs/research/thrust-with-altitude-2026-09-08.md, Risks). Candidates fly
 * their PUBLISHED sea-level curves instead, and the base-drag half goes with
 * them.
 *
 * WHAT THE STRIP COSTS, measured 2026-09-08 (review) across the 20 RASAero
 * corpus designs that carry a nozzle, each flown under Rogers Kbf at its own
 * launch conditions with the nozzle and then with it cleared: 0.084 % of
 * apogee at the low end, under 1 % on 11 of the 20 and under 2 % on 14, but
 * 7.9 / 8.0 / 9.7 / 13.2 / 15.3 / 45.8 % on the six with a large exit on a
 * slim airframe (G record 2023, Project Y, 50k, 2,4-D, 38-54 2-stage, OR vs
 * RAS Test 1). The dialog's note carries that range in words — the earlier
 * "~0.5 %" here was the v0.117 Wildman Mach 2 base-drag figure generalised,
 * and it is an order of magnitude low on exactly the designs it matters for.
 *
 * Deletes every value, including explicit OFF, so a batch candidate can supply
 * its own exit. Recursive to include serial and parallel stages. An untouched tree comes back
 * by identity, so React memos downstream do not see a new object.
 */
export function clearStageNozzles(tree: RocketTree): RocketTree {
  let changed = false;
  const walk = (nodes: ComponentNode[]): ComponentNode[] => nodes.map((n) => {
    const kids = n.children ? walk(n.children) : undefined;
    const hasNozzle = 'nozzleExitDiameter' in n;
    if (!hasNozzle && (kids === undefined || kids === n.children)) return n;
    changed = changed || hasNozzle;
    const next: ComponentNode = { ...n };
    delete next['nozzleExitDiameter'];
    if (kids !== undefined) next.children = kids;
    return next;
  });
  const components = walk(tree.components);
  return changed ? { ...tree, components } : tree;
}

/**
 * Configured positive nozzle exits in tree order. Batch's setup preview also
 * opts into explicit zero to show where the typed setting turns corrections off.
 *
 * One definition because three callers ask the same question for different
 * reasons (2026-09-08): the batch dialog's note, the casing-diameter plausibility
 * check (services/nozzleCheck.ts) and the launch report's line. Names come out
 * as the user sees them in the tree, so a caller never has to invent
 * "Stage 1".
 */
export function stagesWithNozzle(tree: RocketTree, includeOff = false): { id: string; name: string; exitDiameterM: number }[] {
  const out: { id: string; name: string; exitDiameterM: number }[] = [];
  let axial = 0;
  nozzleStages(tree).forEach((s, i) => {
    if (s.type === 'stage') axial++;
    const d = s['nozzleExitDiameter'];
    if (typeof d !== 'number' || !Number.isFinite(d) || d < 0 || (!includeOff && d === 0)) return;
    out.push({ id: s.id ?? `stage-${i}`, name: nameOr(s, s.type === 'parallelstage' ? 'Strap-on' : `Stage ${axial}`), exitDiameterM: d });
  });
  return out;
}

/**
 * Which stage's ID owns each node in the tree — `nodeId -> stageId`, every
 * descendant included.
 *
 * Written 2026-09-08 because two callers needed to join a MOTOR MOUNT to its
 * stage and `stageIndexOf` is the wrong tool for it: that returns an index into
 * `tree.components` UNFILTERED, while `stages()` filters to `type === 'stage'`,
 * so the two index spaces agree only while every top-level node is a stage —
 * which `asStageNodes` exists precisely because the legacy flat shape does not
 * satisfy. An id is unambiguous in both shapes. Stages with no id are skipped:
 * they cannot be named on either side of the join.
 */
export function stageIdByNode(tree: RocketTree): Map<string, string> {
  const out = new Map<string, string>();
  const claim = (stageId: string, n: ComponentNode): void => {
    if (n.id) out.set(n.id, stageId);
    for (const kid of n.children ?? []) claim(stageId, kid);
  };
  for (const s of stages(tree)) { if (s.id) claim(s.id, s); }
  return out;
}

/**
 * The same join as {@link stageIdByNode}, but with the KERNEL's idea of which
 * stage owns a node: the walk stops at a `parallelstage`, because everything
 * inside one belongs to THAT stage, not to the serial stage hosting it.
 *
 * `RocketComponent.getStage()` returns the nearest `AxialStage` ancestor, and
 * `ParallelStage extends AxialStage` — so a strap-on booster's motor is on the
 * parallel stage as far as pressure thrust and power-on base drag are
 * concerned. `stageIdByNode` claims it for the serial stage, which is right
 * for the app's own grouping (the ignition default and the branch report both
 * want the airframe that carries it) and wrong for anything that has to line
 * up with the kernel: the nozzle autofill summed a booster's exit area into
 * the CORE stage's equivalent nozzle, so the core was credited area it does
 * not have — and only while the core's own motor burned — while the boosters
 * were credited nothing at all (2026-09-21, from the 19 Sep review).
 *
 * A node inside a parallel stage is mapped to that parallel stage's id.
 * Nozzle consumers enumerate `nozzleStages`; serial-stage UI grouping keeps
 * using `stages(tree)` independently.
 */
export function kernelStageIdByNode(tree: RocketTree): Map<string, string> {
  const out = new Map<string, string>();
  const claim = (stageId: string, n: ComponentNode): void => {
    if (n.id) out.set(n.id, stageId);
    for (const kid of n.children ?? []) {
      claim(kid.type === 'parallelstage' && kid.id ? kid.id : stageId, kid);
    }
  };
  for (const s of stages(tree)) { if (s.id) claim(s.id, s); }
  return out;
}

/**
 * The stages that carry a nozzle exit diameter AND a motor that can burn — the
 * only stages the pressure-thrust term can actually be spent on.
 *
 * `stagesWithNozzle` alone was wrong for the launch report (2026-09-08,
 * review): it names every stage with a nozzle above zero whether or not the
 * flown configuration put a motor in it, so a two-stage RASAero import with an
 * unresolvable booster motor produced "Sustainer and Booster carry a nozzle
 * exit diameter, so the motor's published sea-level curve gains …" while the
 * kernel's `getThrust(t) > 0` gate had credited the booster exactly nothing.
 * An ignition of 'never' is excluded for the same reason — the motor is loaded
 * and it does not burn.
 *
 * `mountIds` is App's own `assigned`, already filtered to mounts the tree still
 * has, so a stale record cannot name a stage.
 */
export function motorisedStagesWithNozzle(
  tree: RocketTree,
  motors: readonly (readonly [string, { ignition?: { event?: string } }])[],
): { id: string; name: string; exitDiameterM: number }[] {
  // KERNEL ownership: a strap-on's motor burning does not credit the core
  // stage's nozzle, so it must not make the core stage "live" here either.
  const stageOf = kernelStageIdByNode(tree);
  const live = new Set<string>();
  for (const [mountId, mm] of motors) {
    if (knownUnlitIgnition(mm?.ignition?.event, !hasIgnitionSourceStage(tree, mountId))) continue;
    const sid = stageOf.get(mountId);
    if (sid !== undefined) live.add(sid);
  }
  return stagesWithNozzle(tree).filter((s) => live.has(s.id));
}

/**
 * The names of the kernel stages — serial and parallel, as the flight's branches
 * are named — that carry a parachute or streamer. The launch report tells a
 * separated stage with a device that never opened from one with no device at
 * all (K3, board Tier 2): both fly no deployment.
 */
export function stageRecoveryById(tree: RocketTree): Record<string, boolean> {
  const stageOf = kernelStageIdByNode(tree);
  const owners = new Set<string>();
  const stages: string[] = [];
  const visit = (nodes: ComponentNode[]) => {
    for (const node of nodes) {
      if ((node.type === 'stage' || node.type === 'parallelstage') && node.id) stages.push(node.id);
      if ((node.type === 'parachute' || node.type === 'streamer') && node.id) {
        const id = stageOf.get(node.id);
        if (id !== undefined) owners.add(id);
      }
      visit(node.children ?? []);
    }
  };
  visit(tree.components);
  return Object.fromEntries(stages.map(id => [id, owners.has(id)]));
}

export function stagesWithRecoveryDevice(tree: RocketTree): string[] {
  const byId = stageRecoveryById(tree);
  // Branches are matched by NAME, so a name is reported only when EVERY stage
  // carrying it has a device: two strap-ons called "Booster", one with a chute,
  // must not make the other "never opened". An unnamed stage flies under a
  // name the kernel gives it and is left out, keeping the older wording.
  const byName = new Map<string, boolean>();
  const walk = (ns: readonly ComponentNode[]): void => {
    for (const n of ns) {
      if ((n.type === 'stage' || n.type === 'parallelstage') && n.id && n.name) {
        byName.set(n.name, (byName.get(n.name) ?? true) && byId[n.id] === true);
      }
      walk(n.children ?? []);
    }
  };
  walk(tree.components);
  return [...byName].filter(([, all]) => all).map(([name]) => name);
}

export function removeNode(tree: RocketTree, id: string): RocketTree {
  const walk = (nodes: ComponentNode[]): ComponentNode[] =>
    nodes
      .filter((n) => n.id !== id)
      .map((n) => (n.children ? ({ ...n, children: walk(n.children) } as ComponentNode) : n));
  return { ...tree, components: walk(tree.components) };
}

/**
 * Where a new part goes: a component's id, or 'stage' for the FIRST stage (the
 * Add menu's target with nothing selected). To the compiler this is plain
 * string, as the `string | 'stage'` it was written as already was ('stage' is
 * a string, so the union widens: no-redundant-type-constituents); the name
 * keeps what the literal said.
 */
export type ParentId = string;

/** Adds a child to the given parent id ('stage' = the FIRST stage, legacy). */
export function addChild(tree: RocketTree, parentId: ParentId, child: ComponentNode): RocketTree {
  if (parentId === 'stage') {
    const first = stages(tree)[0];
    if (!first) return { ...tree, components: [...tree.components, child] };
    parentId = first.id!;
  }
  const walk = (nodes: ComponentNode[]): ComponentNode[] =>
    nodes.map((n) =>
      n.id === parentId
        ? ({ ...n, children: [...(n.children ?? []), child] } as ComponentNode)
        : n.children
          ? ({ ...n, children: walk(n.children) } as ComponentNode)
          : n,
    );
  return { ...tree, components: walk(tree.components) };
}

/** Moves a node up/down among its siblings. */
export function moveNode(tree: RocketTree, id: string, dir: -1 | 1): RocketTree {
  const shift = (nodes: ComponentNode[]): ComponentNode[] => {
    const idx = nodes.findIndex((n) => n.id === id);
    if (idx >= 0) {
      const to = idx + dir;
      if (to < 0 || to >= nodes.length) return nodes;
      const out = [...nodes];
      const [n] = out.splice(idx, 1);
      out.splice(to, 0, n!);
      return out;
    }
    for (const [index, node] of nodes.entries()) {
      if (!node.children) continue;
      const children = shift(node.children);
      if (children !== node.children) {
        const out = [...nodes];
        out[index] = { ...node, children } as ComponentNode;
        return out;
      }
    }
    return nodes;
  };
  const components = shift(tree.components);
  return components === tree.components ? tree : { ...tree, components };
}

/**
 * Hoerner protuberance drag coefficients referenced to the bump's FRONTAL
 * AREA — the area it presents to the flow, measured from the wall it sits on
 * — with interference against the body boundary layer included (Fluid-Dynamic
 * Drag, ch. 5 & 8: canonical surface-protuberance values, calibratable).
 *
 * Hoerner's data is a FLAT-wall measurement. A rocket's wall is not flat, so
 * for a shroud the area these multiply is `surfaceBumpFrontalArea` (W·H plus
 * the tangent-to-arc crescent), not W·H — see the 'fairing' branch of
 * `engineTree`. Applying a flat-wall coefficient to the curved-wall area is
 * what makes it the area the coefficient was defined on.
 *
 * These are WHOLE-BUMP values: each describes a bump with both ends alike.
 * From v0.088 a shroud can have two different ends, so `fairingCdFrontal`
 * below interpolates.
 */
const FAIRING_CD_FRONTAL: Record<string, number> = {
  streamlined: 0.25,
  halfround: 0.55,
  box: 1.05,
};

/**
 * The frontal-area Cd for a shroud whose two ends may differ: the MEAN of the
 * two ends' whole-bump values.
 *
 * Chosen for one property above all — a shroud with matching ends comes out
 * BIT-IDENTICAL to the old single-shape lookup. Every file written before
 * v0.088 migrates to matching ends (shroud.shroudEnds), so splitting the field
 * moves nobody's numbers. Only a shroud someone deliberately gives two
 * different ends lands between the table's rows.
 *
 * The 50/50 weighting is an INTERPOLATION, not a measurement, and it is stated
 * as one in the user guide beside the three endpoints — which have no wind
 * tunnel anchor either (docs/open-items.md carries the standing item that
 * shroud drag has no calibration of any kind). A physically weighted split
 * would charge the aft end more, because a blunt back is base drag and base
 * drag dominates; the app already models exactly that distinction for
 * PROTUBERANCE classes, where Rogers' method separates "no base" from "blunt
 * back". Doing the same here needs the anchor, not a guess.
 */
function fairingCdFrontal(fore: string, aft: string): number {
  const at = (s: string) => FAIRING_CD_FRONTAL[s] ?? FAIRING_CD_FRONTAL['halfround']!;
  return (at(fore) + at(aft)) / 2;
}

/**
 * The inclined-flat-plate protuberance class, referenced to the plate's
 * PROJECTED (frontal) area — the area RASAero asks for.
 *
 * 1.17·sin²θ — modified-Newtonian ramp pressure (Cp = 2 sin²θ) scaled to the
 * measured 3-D flat-plate normal value 1.17 at θ = 90°.
 *
 * CHECKED against an independent hand calculation: Buckeye's 54 mm article
 * model (TRF 192010 #17, #20) — two appendages of 61 mm² each against a
 * 2552 mm² rocket area. His own no-interference hand calc gives ΔCD 0.058;
 * this class gives 1.17 × 2 × 61/2552 = 0.0559, 4 % below it. (RASAero's own
 * flat-plate column multiplies Hoerner by a hard-wired 1.5 interference
 * factor and lands at 0.144–0.216; Buckeye's CFD of the same model gives
 * 0.01–0.02. We deliberately sit at the un-multiplied Hoerner value, which is
 * the case Rogers himself endorses for a protuberance wrapped symmetrically
 * around the body: "It's hard to see an Interference Drag Factor of 1.5, just
 * using 1.0 seems more appropriate", 192010 #8.)
 *
 * KNOWN LIMITATION (measured, both camps agree): the full projected area
 * over-predicts for a step shorter than the local boundary-layer displacement
 * thickness. Buckeye's CFD of a 2 mm Slimline retainer step (192010 #29)
 * measures a peak face Cp of ~0.4, not the 1.17 area-average this class
 * asserts; Rogers names the same physics as a deliberate RASAero conservatism
 * (192010 #8). Not modeled — use the Cd field to reduce it by hand.
 */
const PROTUBERANCE_PLATE_CD = 1.17;

/**
 * Fallback body CD pair, used ONLY when the kernel cannot evaluate the design
 * at all (see bodyDragReference). These are the ARCAS-Long fixture's own
 * measured body values at PROTUBERANCE_REF_MACH, so the number on screen is at
 * least a real rocket's; when this pair is in use `measured` is false and the
 * property panel says so. If the kernel is failing, the design has no CG, CP
 * or drag curve either.
 */
const PROTUBERANCE_FALLBACK_BODY_CD: BodyDragReference = {
  noBase: 0.311, withBase: 0.354, mach: 0.3, measured: false,
};

/**
 * The Mach the PANEL QUOTES the body-CD-referenced streamlined classes at — not,
 * since v0.103, the Mach they are flown at.
 *
 * RASAero's method is per-Mach (see protuberanceCd) and the kernel now does it
 * per-Mach too: `overrideCDBodyRatio` hands it the pure area ratio and it
 * multiplies by the body CD it measures in place at the current Mach. This
 * constant survives for the SCALAR fallback (`overrideCD`) and for the number on
 * screen. 0.3 is the same Mach the Design tab's "Cd (M0.3)" tile reports, so the
 * body CD quoted in the protuberance panel is checkable against a number already
 * on screen, and it is far enough below M1 that the opt-in supersonic-aero and
 * Rogers-Kbf flags do not move it (measured on ARCAS-Long: body CD 0.311401112
 * flags-off vs 0.310352493 flags-on, −0.34 %).
 *
 * ONE HONEST GAP, worth knowing before quoting the panel's figure as the flown
 * one: this probe always runs FLAGS-OFF (bodyDragReference never calls
 * setSupersonicAero / setRogersModifiedBarrowman), while the kernel's in-place
 * reference uses whatever aero model the user actually flies. Below M1 that is
 * nothing — the two agree to −0.34 % at M0.3 — but measured on
 * arcas-long-finsoff, `setSupersonicAero(true)` alone raises body CD +54.3 % at
 * M1.00, +75.4 % at M1.50 and +59.8 % at M2.00, and a supersonic-flag user's
 * protuberance drag rises with it up there. That is the method working: it is a
 * fraction of the body CD you are flying.
 */
export const PROTUBERANCE_REF_MACH = 0.3;

/** The rocket body's own drag coefficients, as the streamlined classes use them. */
export interface BodyDragReference {
  /** Body CD EXCLUDING base drag (kernel total − kernel base), rocket reference area. */
  noBase: number;
  /** Body CD INCLUDING base drag (the body-only total). */
  withBase: number;
  /** The Mach it was evaluated at. */
  mach: number;
  /** False ⇒ the kernel could not evaluate this design and the fallback pair is in use. */
  measured: boolean;
}

/**
 * External appendages that are NOT part of "the Rocket Body" for the
 * body-CD reference: everything that sticks out of the airframe and adds its
 * own drag. Rogers' instruction to OpenRocket users is literally to delete
 * them — "use the simple expedient of removing the Fins from the rocket and
 * running the rocket with No Fins (Rocket Body Only)" (197641 #1).
 */
const BODY_CD_APPENDAGES = new Set<string>([
  'trapezoidfinset', 'ellipticalfinset', 'freeformfinset', 'tubefinset',
  'launchlug', 'railbutton', 'protuberance', 'fairing',
]);

/** Strips the appendages, leaving nose + tubes + transitions + boat tail. */
function bodyOnlyComponents(nodes: ComponentNode[]): ComponentNode[] {
  return nodes
    .filter((n) => !BODY_CD_APPENDAGES.has(n.type as string))
    .map((n) => (n.children ? ({ ...n, children: bodyOnlyComponents(n.children) } as ComponentNode) : n));
}

/**
 * The cache key for a stripped tree: its PHYSICS only. Names and colors are
 * dropped — neither reaches a drag coefficient, and with them in the key every
 * keystroke of a body-tube rename minted a fresh key and spent a fresh kernel
 * probe on it. This is the same projection App.tsx's `physicsKey` takes, for
 * the same reason. Ids stay in: dropping them would merge trees the rest of
 * the app treats as distinct, and eight slots do not need the extra hits.
 */
function bodyShapeKey(nodes: ComponentNode[]): unknown[] {
  return nodes.map((n) => {
    const { name: _name, color: _color, children, ...rest } = n as ComponentNode & { color?: string };
    return { ...rest, children: bodyShapeKey(children ?? []) };
  });
}

/**
 * Two caches, because the property panel asks for this on every render.
 * `byTree` is keyed on the tree OBJECT — trees are immutable and replaced
 * wholesale on every edit, so identity is an exact and free hit, and a
 * re-render that changed nothing (StrictMode's second pass, a units toggle, a
 * keystroke in another panel) costs one WeakMap lookup and no kernel work.
 * `byShape` is the fallback, reached only when the WeakMap misses — once per
 * EDIT — and keyed on bodyShapeKey of the stripped tree, so the many edits that
 * do not touch the airframe still hit: every appendage is filtered out of the
 * key by bodyOnlyComponents, and names and colors by bodyShapeKey.
 *
 * `byShape` is LRU — bodyDragReference re-inserts on a hit — because one-shot
 * keys really do arrive between two lookups. splitClusterTree /
 * splitClusterPairsTree mint fresh mount ids every time the batch dialog
 * mounts, so each combination batch run on a design carrying a streamlined
 * protuberance leaves one or two keys behind that can never be hit again; a
 * handful of runs fills all eight slots, and under insertion-order eviction the
 * design's own entry — the oldest — was the first to go. Eight is still the
 * depth: one design, its ≤3 cluster-split variants and a few edit-transient
 * airframes, and every key is a whole stripped tree as JSON.
 */
let bodyCdByTree = new WeakMap<RocketTree, BodyDragReference>();
const bodyCdByShape = new Map<string, BodyDragReference>();
const BODY_CD_CACHE_MAX = 8;
/** Re-entrancy guard: the probe builds a rocket, which must never probe again. */
let probing = false;

/**
 * The rocket body's own CD, measured by the kernel — the reference the two
 * streamlined protuberance classes are proportional to.
 *
 * HOW: strip every external appendage (BODY_CD_APPENDAGES), build THAT rocket
 * and take a one-point drag sweep. `total` is the body CD including base drag
 * and `total − base` is the body CD excluding it — which is exactly the
 * decomposition Rogers asks OpenRocket users to do by hand ("Component
 * Analysis -> Drag Characteristics. You can add up the Cds of the body
 * components and subtract the base drag of the aft body", neil_w 197641 #2,
 * answered "That's it. Thanks!" by Rogers in #4). It is also the reading
 * validation/score.mjs already uses for every base-EXCLUDED anchor row
 * (`cd -= interp(sweep.machs, sweep.powerOff.base, mach)`, score.mjs:90).
 *
 * NOT `friction + pressure`, which is what this took until 2026-08-25. The
 * kernel's `total` is AerodynamicForces.getCD() = friction + pressure + base +
 * overrideCD (carved BarrowmanCalculator.java:348, the only assignment to it),
 * and a component carrying a CD override contributes ZERO to friction,
 * pressure AND base — all three loops `continue` on `isCDOverridden() ||
 * isCDOverriddenByAncestor()` (ibid. ll. 623, 871, 950). `<overridecd>` is
 * imported onto ANY component (orkFile.ts readOverrides, called from the
 * generic component builder) and it survives the appendage strip, so a nose
 * cone, tube, transition or boat tail carrying one landed in `withBase` and
 * not in `noBase`, and the pair's difference stopped being the base-drag law.
 * MEASURED 2026-08-25 on the ARCAS-Long CDX1 body (docs/User files), M0.3, sea
 * level, appendages stripped: with no override the two forms are bit-identical
 * (noBase 0.3114011115956588 either way). Put a 0.05 CD override on the body
 * tube and the old form read noBase 0.0964606 against withBase 0.1890832 — a
 * difference of 0.0926227 where the kernel's own base CD is 0.0426227, 2.17×
 * too much. `total − base` reads 0.1464606, and the difference is exactly
 * 0.0426227. With no override anywhere the two forms agree to at most 2 ulp
 * (max 5.6e-17 absolute, 2.6e-16 relative, measured over M0.05–3.0 on all five
 * validation/fixtures bodies), so no measured number in this file moved.
 *
 * WHAT THIS IS STILL FOR, after v0.103. The kernel now computes this same
 * quantity IN PLACE, at every Mach, for the two streamlined classes
 * (`overrideCDBodyRatio`), so this probe no longer decides what a protuberance
 * charges in flight — it decides what the property panel PRINTS and what the
 * scalar `overrideCD` fallback holds. The two agree: summing the kernel's
 * SymmetricComponent rows in the full rocket reproduces this stripped-rocket
 * probe to at worst 5.6e-17 absolute (0–1 ulp) at all 20 Mach points 0.10–2.00
 * on ARCAS-Long. They part company by ~0.1 % on a design whose fin tips overhang
 * the airframe, because stripping the fins shortens getLengthAerodynamic() and
 * moves Re — there the kernel's in-place sum is the more faithful of the two,
 * being the body drag of the rocket that is actually flying.
 *
 * Cost, measured 2026-08-25: build + one-point sweep ≈ 1–3 ms, cached on the
 * stripped tree, and only ever run for a design that HAS a streamlined
 * protuberance. Sea-level atmosphere (the tree carries no Mach–altitude
 * table); on the ARCAS-Long fixture that is 0.311401 against 0.310470
 * Re-matched to the file's own table, −0.3 %.
 */
export function bodyDragReference(tree: RocketTree): BodyDragReference {
  const known = bodyCdByTree.get(tree);
  if (known) return known;
  // The guard can only trip if a stripped tree still held a streamlined
  // protuberance, which bodyOnlyComponents makes impossible. Belt and braces:
  // bail WITHOUT caching, so a phantom fallback never becomes this design's
  // permanent answer.
  if (probing) return PROTUBERANCE_FALLBACK_BODY_CD;

  const stripped: RocketTree = { ...tree, components: bodyOnlyComponents(tree.components) };
  const key = JSON.stringify(bodyShapeKey(stripped.components));
  const hit = bodyCdByShape.get(key);
  if (hit) {
    // Promote to most-recently-used. A Map iterates in insertion order and
    // `set` on a key it already holds does NOT move it, so this delete is what
    // makes the eviction below LRU instead of first-in-first-out.
    bodyCdByShape.delete(key);
    bodyCdByShape.set(key, hit);
    bodyCdByTree.set(tree, hit);
    return hit;
  }

  let probed: BodyDragReference | null = null;
  probing = true;
  try {
    const rocket = OrkRocket.buildTree(engineTree(stripped));
    try {
      const sweep = rocket.dragSweep({
        machMin: PROTUBERANCE_REF_MACH, machMax: PROTUBERANCE_REF_MACH, machStep: 1, aoaDeg: 0,
      });
      const total = sweep.powerOff.total[0];
      const base = sweep.powerOff.base[0];
      // A body with no drag at all is not a body — an airframe that stripped
      // down to nothing, or a kernel that returned an empty sweep. Take the
      // fallback rather than quietly zeroing the protuberance's contribution.
      // A non-finite kernel value arrives as JSON `null` (OrkEngine.nums() writes
      // that for NaN and Infinity), which Number.isFinite rejects.
      if (Number.isFinite(base) && (total as number) > 0) {
        probed = {
          // The clamp is belt-and-braces: `base` is one of the four addends of
          // `total` (friction + pressure + base + overrideCD), so this goes
          // negative only for a sweep no real body can produce.
          noBase: Math.max(0, total! - base!),
          withBase: total!,
          mach: PROTUBERANCE_REF_MACH,
          measured: true,
        };
      }
    } finally {
      rocket.release();
    }
  } catch {
    // A design the kernel refuses has no drag curve, CG or CP either — the
    // fallback keeps the panel readable instead of throwing out of a render.
    probed = null;
  } finally {
    probing = false;
  }

  // NOTHING UNMEASURED IS EVER CACHED — the same rule as the `probing` bail
  // above, for the same reason: the fallback pair is a placeholder, not this
  // design's answer. Caching it pinned 0.311/0.354, and the panel's "the kernel
  // could not evaluate this design" sentence, on this airframe for the rest of
  // the page's life — nothing invalidates these maps, and resetEngine() cannot:
  // it frees kernel handles, and these are plain numbers it never sees.
  // Re-probing costs less than a measured probe does. MEASURED 2026-08-25
  // (node, packages/engine/dist, 50 warm iterations, the 0.4 m ogive + 0.5 m
  // 200 mm tube of treeModel.test.ts): 1.342 ms for a probe that measures
  // against 0.484 ms for an airframe that strips to nothing and 0.888 ms for a
  // nose cone alone.
  if (!probed) return PROTUBERANCE_FALLBACK_BODY_CD;

  if (bodyCdByShape.size >= BODY_CD_CACHE_MAX) {
    // The first key is the least recently USED, because every hit above
    // re-inserts.
    bodyCdByShape.delete(bodyCdByShape.keys().next().value as string);
  }
  bodyCdByShape.set(key, probed);
  bodyCdByTree.set(tree, probed);
  return probed;
}

/**
 * Drops both body-CD caches. Deliberately NOT wired to resetEngine(): a cached
 * pair is four plain numbers, not a kernel handle, so freeing the engine cannot
 * make one wrong — and the design build (services/buildDesign.ts) calls resetEngine() on
 * every tree edit, so clearing there would re-probe the kernel on every edit
 * and delete the caches' whole reason for existing. Toggling an aero
 * preference cannot stale a cached pair either: the probe always runs
 * flags-off, and at PROTUBERANCE_REF_MACH the flags-on/flags-off spread is
 * -0.34 % (measured, see that constant's note). This exists so a test can start
 * from an empty cache.
 */
export function resetBodyDragCache(): void {
  bodyCdByTree = new WeakMap<RocketTree, BodyDragReference>();
  bodyCdByShape.clear();
}

/** The three drag classes the protuberance schema offers (PROTUBERANCE_CLASSES). */
export type ProtuberanceClass = 'streamlined' | 'streamlinedbase' | 'plate';

/**
 * The drag class a protuberance node resolves to — the ONE copy of that rule.
 * Anything that is not one of the three strings the schema offers (absent, or
 * junk out of a hand-edited file or a stale autosave) becomes the schema's own
 * default, `streamlinedbase`.
 *
 * The property panel MUST call this instead of resolving the class itself. It
 * used to do `String(node['dragClass'] ?? 'streamlinedbase')`, which for a
 * dragClass that is present but NOT a string yields a class this function
 * never returns — so the panel decided the bump was not streamlined and
 * printed a bare Cd with no sentence saying where it came from, while
 * protuberanceCd was quietly using the body CD including base drag.
 */
export function protuberanceClass(node: ComponentNode): ProtuberanceClass {
  const cls = node['dragClass'];
  if (cls === 'streamlined') return 'streamlined';
  if (cls === 'plate') return 'plate';
  return 'streamlinedbase';
}

/**
 * The frontal-area Cd the user typed, or null when there is none — again ONE
 * copy, shared by protuberanceCd and the panel sentence that explains it.
 *
 * ZERO IS NOT AN OVERRIDE. The field is labelled "blank or 0 = from class" and
 * the schema gives its slider smin 0, so the left stop is one drag away;
 * honouring a 0 there hands the kernel a bump that makes NO drag at all, with
 * the panel confirming "The Cd is the one you typed." A zero-Cd protuberance
 * is not something anyone models — it is a component you delete — so 0 falls
 * through to the class exactly like blank. Negative, NaN and non-numeric
 * values fall through the same way (the .ork reader already refuses a negative
 * <cdfrontal> at the file boundary, orkFile.ts).
 */
export function protuberanceExplicitCd(node: ComponentNode): number | null {
  const cd = node['cdFrontal'];
  return typeof cd === 'number' && Number.isFinite(cd) && cd > 0 ? cd : null;
}

/**
 * Frontal-area Cd for a protuberance node (a positive explicit `cdFrontal`
 * always wins — see protuberanceExplicitCd).
 *
 * THE STREAMLINED CLASSES ARE NOT CONSTANTS. RASAero's "Streamlined
 * Protuberance" method — whose class names these are — is stated by its
 * co-author (Chuck Rogers, TRF 197641 #1, 8 Jun 2026):
 *
 *   "The Method is based on the assumption that the Drag Per Unit Frontal Area
 *   of the Streamlined Protuberance is the same as the Drag Per Unit Frontal
 *   Area of the Rocket Body. … if the Streamlined Protuberance Frontal Area is
 *   10% of the Rocket Body Frontal Area, then the Drag Coefficient (CD) of the
 *   Rocket Body will go up by 10%."
 *
 *   "1) … Streamlined with No Base Drag … the increase in the Rocket CD for all
 *   Mach Numbers will be 10% of the Rocket Body CD Not Including Body Base
 *   Drag.  2) … Streamlined with Base Drag … 10% of the Rocket Body CD
 *   Including Body Base Drag."
 *
 * So: Cd(streamlined)     = body CD excluding base drag
 *     Cd(streamlinedbase) = body CD including base drag
 * — measured from THIS design by bodyDragReference, not from a table.
 *
 * WHAT THIS REPLACED, and why (v0.069). Until 2026-08-25 these two classes
 * were the constants 0.10 and 0.22, assembled from Hoerner surface-protuberance
 * values. They were LOW against the method the class names are borrowed from —
 * measured on the ARCAS-Long fixture, whose body CD is 0.311 / 0.354 at M0.3
 * and 0.322 / 0.403 at M1.0: the no-base class was 3.1× low at M0.3 and the
 * with-base class 1.6×, rising to 3.2× / 1.8× at M1.0. They were also the wrong
 * SHAPE — a constant cannot express "a fraction of the body's CD", so the same
 * bump got the same Cd on a slender minimum-diameter bird and a short fat one.
 * The old cross-checks that seemed to support 0.22 — the kernel's own
 * RailButtonCalc (0.142 at M0.3) and Rogers' ÷5 rail-guide convention — are
 * both statements about BLUFF guides, not about streamlined bumps, and neither
 * is this method.
 *
 * THIS NUMBER IS THE MACH-0.3 READING, NOT THE FLOWN ONE (v0.103). Until then
 * the kernel hook was a scalar `overrideCD` and the delivered contribution WAS
 * this value, frozen, for the whole flight — a fraction of the body CD is
 * exactly what a scalar cannot express. The kernel now carries the ratio itself
 * (`overrideCDBodyRatio`, engineTree below) and re-evaluates it against the body
 * CD at the current Mach, which is what Rogers' method says at every Mach.
 * MEASURED on the ARCAS-Long fixture, app-default 20×10 mm `streamlinedbase`
 * bump, area ratio 0.0779664, M0.10–2.00: the frozen scalar delivered
 * 0.0274806940522049 at all 39 points (max/min 1.0000000000000020) where the
 * method's own answer runs 0.0184820 (M2.00) to 0.0333464 (M1.10) — 12.2 % low
 * at M0.10, exact at M0.30, 17.6 % low at the M1.10 transonic peak and 48.7 %
 * high at M2.00.
 *
 * TWO HONEST LIMITS REMAIN. Measured data (Moore, *Approximate Methods for
 * Weapon Aerodynamics* Fig. 4.20, from NWL TR-2337, via 192010 #30) shows a
 * ring/band right around a cylinder adding NO CD at all below M0.70 — the
 * method's proportionality cannot reproduce that shape at any Mach, flat or
 * not. And a protuberance carries no normal force and no CP shift here, the
 * same as RASAero. For actual rail buttons prefer the
 * `railbutton` component, which gets OpenRocket's own Mach- and
 * boundary-layer-dependent treatment.
 */
export function protuberanceCd(tree: RocketTree, node: ComponentNode): number {
  const explicit = protuberanceExplicitCd(node);
  if (explicit !== null) return explicit;
  const cls = protuberanceClass(node);
  if (cls === 'plate') {
    // num, not a typeof test (audit row 522): Math.max(0, NaN) is NaN, so a
    // NaN angle made the plate's Cd, and the kernel's overrideCD, NaN.
    const raw = num(node, 'plateAngle', Math.PI / 4);
    const theta = Math.min(Math.PI / 2, Math.max(0, raw)); // radians, 0..90 deg
    return PROTUBERANCE_PLATE_CD * Math.sin(theta) ** 2;
  }
  const body = bodyDragReference(tree);
  return cls === 'streamlined' ? body.noBase : body.withBase;
}

/**
 * Total frontal area (m²) a protuberance node presents: width × height × count.
 * A non-finite field reads as an absent one (audit row 522): the clamps below
 * do not catch it, since Math.max(0, NaN) is NaN, and this area feeds the
 * carrier's overrideCD and overrideCDBodyRatio in engineTree.
 */
export function protuberanceFrontalArea(node: ComponentNode): number {
  const w = num(node, 'width', 0.02);
  const h = num(node, 'height', 0.01);
  const c = Math.max(1, Math.round(num(node, 'count', 1)));
  return Math.max(0, w) * Math.max(0, h) * c;
}

/**
 * What the kernel puts in an AUTOMATIC transition radius that has no symmetric
 * component to copy from: SymmetricComponent.DEFAULT_RADIUS (SymmetricComponent
 * .java:23), reached through Transition.getAutoForeRadius / getAutoAftRadius
 * (ll. 90, 185) when getPrevious/NextSymmetricComponent() is null.
 */
const AUTO_NO_NEIGHBOUR_RADIUS = 0.025;

/**
 * The rocket's aerodynamic reference area (m²) — EXACTLY the kernel's own:
 * π·(D/2)² of the greatest SYMMETRIC-COMPONENT diameter in the design.
 * `Rocket` is built with `ReferenceType.MAXIMUM` (Rocket.java l. 64) and
 * MAXIMUM.getReferenceLength (ReferenceType.java ll. 24–40) walks
 * `config.getActiveComponents()`, takes the largest fore/aft radius of every
 * `SymmetricComponent`, doubles it, and falls back to
 * `Rocket.DEFAULT_REFERENCE_LENGTH` = 0.01 m (Rocket.java l. 41) when that
 * diameter is under 1 mm. FlightConfiguration ll. 542–543 squares it.
 *
 * ONLY nose cones, transitions and body tubes are SymmetricComponents
 * (BodyTube.java l. 23, Transition.java l. 16, NoseCone.java l. 19). TubeFinSet
 * and LaunchLug extend `Tube extends ExternalComponent` (TubeFinSet.java l. 20,
 * LaunchLug.java l. 17); inner tubes, couplers, centering rings, bulkheads and
 * engine blocks are RingComponents (InnerTube.java l. 29). None of them widens
 * the reference area, however fat — yet ALL of them carry an `outerRadius` in
 * this app's tree (schema.ts, and the .ork/RockSim readers write it too), so
 * taking the max of that key over every node — which is what this used to do —
 * silently used a different area from the kernel's.
 *
 * That mattered because a CD override reaches the kernel ALREADY referenced to
 * the kernel's area and is summed into total CD untouched
 * (BarrowmanCalculator.calculateOverrideCD l. 1141, added at l. 348): there is
 * no re-normalisation to absorb a mismatch. MEASURED 2026-08-25 on a 24 mm
 * airframe wearing 40 mm tube fins — the kernel reports refDiameter 0.024 m,
 * i.e. 0.000452389 m², where the old scan returned π·0.020² = 0.001256637 m²,
 * 2.7778× too big. Its 200 mm² protuberance therefore asked for AND delivered
 * +0.0730819 CD where its own method calls for +0.2030053, and the property
 * panel printed the third-of-the-drag figure as fact. Camera shrouds went the
 * same way — engineTree references their override to this same area.
 *
 * Shared by engineTree and the property panel so the CD a user reads is the CD
 * that reaches the kernel.
 */
export function referenceRadius(tree: RocketTree): number {
  let maxR = 0;
  // The symmetric components in stack order, because a transition's absent
  // radius is AUTOMATIC and what the kernel substitutes depends on whether it
  // HAS a neighbour on that side.
  const sym: ComponentNode[] = [];
  const collect = (nodes: ComponentNode[]) => {
    for (const n of nodes) {
      const t = n.type as string;
      if (t === 'bodytube' || t === 'nosecone' || t === 'transition') sym.push(n);
      collect(n.children ?? []);
    }
  };
  // Automatic ends must see their own assembly's neighbours, not a flattened
  // DFS list that borrows a core tube for a pod (audit 2026-10-11, S4a-3).
  collect(resolveTransitionRadii(tree).components);
  sym.forEach((n, i) => {
    // The nose/tube fallbacks are ComponentFactory's own (ll. 66, 146), so a
    // node with no radius is measured at the radius the kernel will really
    // build it with. An absent TRANSITION radius means AUTOMATIC (ll. 110–119):
    // with a symmetric neighbour on that side the kernel copies ITS radius,
    // which this same scan has already counted, so 0 is right — but with NO
    // neighbour it takes SymmetricComponent.DEFAULT_RADIUS instead
    // (Transition.java ll. 90, 185; SymmetricComponent.java:23), which is a
    // radius nothing else in the tree contributes. MEASURED 2026-08-25 on a
    // 38 mm airframe whose boat tail has a blank aft radius: the kernel flies
    // a 19 → 25 mm flare and reports refDiameter 0.050 m, where scanning the
    // stated radii alone returns 0.038 m — 0.578× its area, so a protuberance
    // there under-asked by 1.73×.
    const t = n.type as string;
    if (t === 'bodytube') {
      maxR = Math.max(maxR, num(n, 'outerRadius', 0.012));
    } else if (t === 'nosecone') {
      maxR = Math.max(maxR, num(n, 'aftRadius', 0.012));
    } else {
      maxR = Math.max(maxR,
        num(n, 'foreRadius', i === 0 ? AUTO_NO_NEIGHBOUR_RADIUS : 0),
        num(n, 'aftRadius', i === sym.length - 1 ? AUTO_NO_NEIGHBOUR_RADIUS : 0));
    }
  });
  // ReferenceType works in DIAMETER, and shoulder radii are not part of it.
  return maxR * 2 < 0.001 ? 0.005 : maxR;
}

export function referenceArea(tree: RocketTree): number {
  const refLength = referenceRadius(tree) * 2;
  return Math.PI * (refLength / 2) ** 2;
}

/**
 * The radius of the airframe surface a part is MOUNTED ON (m) — not the
 * rocket's reference radius, which is the widest tube anywhere in the design.
 *
 * The two coincide on a single-tube rocket and diverge the moment a shroud
 * sits on a payload bay narrower than the fin can; using the reference radius
 * there would charge the curvature of a tube the shroud is not touching.
 *
 * The per-type expressions are exactly the ones all three views already use
 * (Rocket3D.tsx:336/346/365, schematicLayout.ts's renderChain,
 * AftView.tsx:228-232), and the fallbacks are ComponentFactory's own
 * (ll. 66, 146) so the radius measured here is the radius the kernel builds
 * the parent with.
 *
 * A nose cone contributes its BASE radius: engineTree computes no axial
 * stations, so the local radius at the shroud's own station is not available
 * — and the error is conservative, since the crescent GROWS as the true local
 * radius shrinks. An absent transition radius means AUTOMATIC in the kernel,
 * which lands on 0 here and degrades to the uncorrected flat area.
 */
export function mountRadiusOf(parent: ComponentNode | null | undefined): number {
  if (!parent) return 0;
  const nn = (key: string, fb: number): number => num(parent, key, fb);
  const t = parent.type as string;
  if (t === 'bodytube') return nn('outerRadius', 0.012);
  if (t === 'nosecone') return nn('aftRadius', 0.012);
  if (t === 'transition') return Math.max(nn('foreRadius', 0), nn('aftRadius', 0));
  return 0;
}

/**
 * The frontal area (m²) a camera shroud blocks, measured from the surface of
 * the body it is mounted on — the number `engineTree` charges its Cd against.
 *
 * Exported so the property panel prints the SAME area the kernel is handed.
 * The two reach the parent differently — engineTree threads it down its walk,
 * the panel looks it up with `findParent` — so `treeModel.test.ts` pins that
 * they agree on a tree where a wrong radius would show. That is the defect
 * `referenceArea`'s note records happening once already: "the property panel
 * printed the third-of-the-drag figure as fact".
 */
export function fairingFrontalArea(tree: RocketTree, node: ComponentNode): number {
  const nn = (key: string, fb: number): number => num(node, key, fb);
  const parent = node.id ? findParent(tree, node.id) : null;
  return surfaceBumpFrontalArea(
    mountRadiusOf(parent === 'stage' ? null : parent),
    nn('width', 0.025), nn('height', 0.02));
}

/** A camera shroud's Hoerner coefficient, from its two end shapes. */
export function fairingCd(node: ComponentNode): number {
  const { fore, aft } = shroudEnds(node);
  return fairingCdFrontal(fore, aft);
}

/** What a camera shroud adds to the rocket's CD — the override engineTree writes. */
export function fairingDeliveredCd(tree: RocketTree, node: ComponentNode): number {
  return (fairingCd(node) * fairingFrontalArea(tree, node))
    / Math.max(referenceArea(tree), 1e-9);
}

/**
 * The name a camera shroud carries into the kernel — so into every warning the
 * kernel writes about it — and the name buildDesign's THICK_FIN filter matches
 * on (audit 2026-09-30). A blank one is the shroud's default: clearing the Name
 * field stores '', and the kernel's setName replaces a blank name with its own
 * type's, "[FreeformFinSet.FreeformFinSet]", which nothing here could match.
 */
export function shroudKernelName(node: ComponentNode): string {
  return nameOr(node, 'Camera shroud');
}

/**
 * A part's name as a label shows it: its own, or `fallback` when it has none.
 * Blank counts as none — clearing a Name box stores '', and a file can carry
 * only spaces — which `?? fallback` let through, so every label naming the
 * part went blank (board Tier 2, v0.148).
 */
export function nameOr(n: ComponentNode | null | undefined, fallback: string): string {
  return typeof n?.name === 'string' && n.name.trim() !== '' ? n.name : fallback;
}

/**
 * A motor mount's name wherever one is shown — its card, its delay and length
 * boxes, the launch report's delays table, the import and pad-mass notes: its
 * own, or "Motor mount" when it has none or an emptied one. `ifGone` is what a
 * sentence says for a mount the tree no longer has (null / undefined).
 */
export function mountName(mount: ComponentNode | null | undefined, ifGone = 'Motor mount'): string {
  return mount ? nameOr(mount, 'Motor mount') : ifGone;
}

/**
 * What a protuberance adds to the rocket's CD AT PROTUBERANCE_REF_MACH: frontal
 * area × Cd, referenced to the rocket's own reference area — exactly the scalar
 * `overrideCD` handed to the kernel.
 *
 * FOR THE TWO STREAMLINED CLASSES THIS IS NO LONGER THE FLOWN NUMBER (v0.103).
 * engineTree also hands the kernel the area ratio, and the kernel multiplies it
 * by the body CD at the Mach it is flying (BarrowmanCalculator.
 * calculateOverrideCD), so the delivered increment now moves with the airframe's
 * own drag curve. Measured on the ARCAS-Long CDX1 import: this function returns
 * +0.0158488 and the kernel used to deliver +0.0158488 at every Mach from 0.05
 * to 5; it now delivers that at M0.3 and tracks the body elsewhere. The `plate`
 * class and any typed `cdFrontal` still get exactly this value at every Mach —
 * they emit no ratio, deliberately.
 */
export function protuberanceDeliveredCd(tree: RocketTree, node: ComponentNode): number {
  return (protuberanceCd(tree, node) * protuberanceFrontalArea(node))
    / Math.max(referenceArea(tree), 1e-9);
}

/**
 * Engine-boundary transform: app-level modeling the kernel doesn't carry.
 * Pure — the editing tree is untouched; node ids are preserved (setMotorById,
 * componentInfo and selection all keep working).
 *
 * 1. Parachute spill holes: the kernel Parachute knows only Cd, so a hole
 *    becomes the standard area-equivalent reduction
 *    cd_eff = cd · (1 − (d_hole/D)²) (RockSim's treatment).
 * 2. Camera shrouds ('fairing'): lowered to a kernel 1-fin freeform strake of
 *    the shroud's side profile — Barrowman's low-aspect-ratio fin lift IS the
 *    slender-strake (Jones) model — plus a component-CD override for the
 *    protuberance drag (a Hoerner coefficient on the shroud's frontal area,
 *    scaled to the rocket reference area) and the as-built mass as a mass
 *    override.
 *
 *    THE FRONTAL AREA IS MEASURED FROM THE TUBE SURFACE (v0.090): W·H plus
 *    the crescent between the shroud's tangent underside and the arc of the
 *    body it is mounted on — `surfaceBumpFrontalArea`, against the MOUNTING
 *    PARENT's radius (not the rocket's reference radius, which is the widest
 *    tube anywhere). +2.6 % CD on the shroud for the test fixture, +5.0 % on
 *    the app's default shroud on a 54 mm body, +24.5 % on a low wide shroud
 *    on a BT-50. It is a geometry fix, not a coefficient one: it makes the
 *    area right for a coefficient Hoerner measured on a flat wall, and shroud
 *    Cd itself still has no wind-tunnel anchor of its own.
 *
 *    THE MOUNTING ANGLE STEERS THE LIFT (v0.089, Eric: "let's do this for
 *    now"): the strake carries the shroud's own `angleOffset` as its
 *    `rotation`, so the kernel applies its per-instance factor
 *    cna·sin²(theta − angle) (FinSetCalc, same physics as desktop's one-fin
 *    set). Consequences, measured against the committed kernel before
 *    shipping: a shroud at 0°/180° contributes NOTHING to the design tab's
 *    CP/CNa (staticInfo evaluates at theta = 0, where sin² = 0) and a shroud
 *    at ±90° contributes its full strake CNa — the probe fixture swung
 *    stability 7.64 → 6.25 cal across that quarter turn. Drag is unchanged at
 *    every angle (the CD override is angle-independent); windy 6DOF flights
 *    move for ANY nonzero angle, 180° included, because the strake's lateral
 *    CG sits on the shroud's real side. This is the yaw-vs-pitch behaviour
 *    Chuck Rogers' shroud method describes: the shroud lifts in the plane it
 *    sits in, and the design tab measures one plane.
 * 3. Protuberances ('protuberance'): lowered to a kernel RailButton carrying a
 *    CD override and a mass override. For the two streamlined classes that
 *    override is body-CD-referenced (protuberanceCd), so this function probes
 *    the kernel for the design's own body CD first — cached, and only when a
 *    streamlined protuberance is actually present. It is the CHEAPEST CORRECT
 *    carrier —
 *    MEASURED on the ARCAS Long fixture (2026-08-25):
 *      • the delivered CD is EXACTLY the override (0.0158488 asked, 0.0158488
 *        delivered at every Mach from 0.05 to 5),
 *      • friction, pressure and base CD all move by 0.0000000 — BarrowmanCalculator
 *        skips a CD-overridden component in all three loops,
 *      • mass, CG, CP and the warning set all move by exactly 0,
 *    THE FIRST OF THOSE THREE CHANGED IN v0.103, on purpose. The two streamlined
 *    classes now ALSO emit `overrideCDBodyRatio` — Rogers' pure area ratio — and
 *    the kernel multiplies it by the body CD it measures in place at the current
 *    Mach instead of adding a scalar frozen at PROTUBERANCE_REF_MACH. Asked
 *    0.0158488 is still delivered at M0.3; elsewhere the increment follows the
 *    airframe's own drag curve, which is what the method has always said and
 *    what this app's user guide and property panel already claimed. The other
 *    two bullets are untouched: the carrier is still CD-overridden, so all three
 *    computed loops still skip it, and it still contributes no mass, CG or CP.
 *    The `plate` class and any typed `cdFrontal` emit NO ratio and stay exactly
 *    as they were.
 *    and RailButtonCalc.calculateNonaxialForces is empty, so a protuberance
 *    contributes no normal force — which is what RASAero does too.
 *    K9 (docs/open-items.md): SimulationStatus now counts RailButton as a guide,
 *    and BasicEventSimulationEngine uses that effective length at clearance.
 *    Each synthetic carrier emits launchGuide: false; ComponentFactory maps it
 *    to SimulationStatus.NOT_A_LAUNCH_GUIDE in the component comment, so the
 *    guide search skips it without changing its drag, mass or geometry.
 */
/**
 * The coefficient a parachute flies when no Cd is typed: kernelDefaults.ts
 * holds the one copy (Parachute.DEFAULT_CD), re-exported here for the callers
 * that import it from this module.
 */
export { KERNEL_DEFAULT_CD };

// Symbols survive flight-copy spreads but cannot arrive from JSON or leave in a save/share link.
export const FLIGHT_NOZZLE_WEIGHT = Symbol('flightNozzleWeight');
// A motor copy's part of the flown stage exit (m), and its published throat when there is one: with both, the
// nozzle terms fade at the end of the burn (Tier 0 row 203). Set by withFlownNozzles and Batch.
export const FLIGHT_NOZZLE_THROAT = Symbol('flightNozzleThroat');
export const FLIGHT_NOZZLE_COPY_EXIT = Symbol('flightNozzleCopyExit');
export type FlightNozzleNode = ComponentNode & {
  [FLIGHT_NOZZLE_WEIGHT]?: number;
  [FLIGHT_NOZZLE_THROAT]?: number;
  [FLIGHT_NOZZLE_COPY_EXIT]?: number;
};

export function engineTree(tree: RocketTree): RocketTree {
  // Reusable document materials and desktop's plot expressions are metadata, never kernel input.
  tree = { ...tree };
  delete (tree as RocketTree & { documentMaterials?: unknown }).documentMaterials;
  delete (tree as RocketTree & { documentExpressions?: unknown }).documentExpressions;
  // N045: remove annotations before reference-area and body-CD probes as well as the kernel build.
  // A malformed saved mark carrying children must not resize another part's drag reference.
  const withoutMarks = (nodes: ComponentNode[]): ComponentNode[] => nodes.filter(n => (n.type as string) !== 'tubehole').map(n => {
    const next: ComponentNode = { ...n, ...(n.children ? { children: withoutMarks(n.children) } : {}) };
    // Private drag metadata is generated below, never trusted from stored input or body-CD probes.
    delete next['overrideCDReferenceRadius'];
    delete next['overrideCDBodyNormalized'];
    delete next['overrideCDBodyRatio'];
    delete next['overrideCDBodyIncludesBase'];
    return next;
  });
  tree = { ...tree, components: withoutMarks(tree.components) };
  // Rocket reference diameter = the airframe's max diameter (kernel rule).
  const aRef = referenceArea(tree);
  const rRef = referenceRadius(tree);

  const walk = (nodes: ComponentNode[], parent?: ComponentNode): ComponentNode[] => nodes.map((n) => {
    if ((n.type as string) === 'protuberance') {
      const area = protuberanceFrontalArea(n);
      const cd = protuberanceCd(tree, n);
      // WHICH BUMPS TRACK THE BODY (v0.103). Rogers' method is a fraction of the
      // body CD at EVERY Mach, so the two streamlined classes get the kernel's
      // body-proportional override and stop being frozen at
      // PROTUBERANCE_REF_MACH. The other two cases must NOT: `plate` is
      // 1.17·sin²θ, modified-Newtonian ramp pressure, which carries no Mach term
      // correctly; and a typed `cdFrontal` is the user's own constant, which we
      // have no business bending to the body's curve. Both stay flat on purpose.
      const cls = protuberanceClass(n);
      const bodyReferenced = protuberanceExplicitCd(n) === null && cls !== 'plate';
      // The carrier's own geometry is inert (its friction/pressure/base are all
      // skipped under the override) — kept in a sane range purely so nothing
      // downstream sees a degenerate component.
      const od = Math.min(0.05, Math.max(0.001, Math.sqrt(Math.max(area, 1e-8))));
      // THE CARRIER SITS AT THE BUMP'S CENTRE (audit 2026-09-22, row 372). A
      // rail button has length 0 in the kernel, so handing it the bump's own
      // position put its mass at the LEADING edge of a 'top' or 'absolute'
      // bump and the TRAILING edge of a 'bottom' one — L/2 from the drawn
      // centre, which moved the rocket's CG by m·L/(2M) (a 'top' bump
      // overstating the margin); with no position at all it flew at the tube's
      // middle (RailButton's MIDDLE default) where the app draws it from the
      // top. Only 'middle' was right, because it already names the centre. The
      // length is `axialLength`'s, the one the views draw the bump with, and
      // the position `positionOf`'s, the one they place it by.
      const half = axialLength(n) / 2;
      const pos = positionOf(n);
      const centre = pos.method === 'middle' ? pos
        : { method: pos.method, offset: pos.offset + (pos.method === 'bottom' ? -half : half) };
      return {
        type: 'railbutton',
        id: n.id,
        name: nameOr(n, 'Protuberance'),
        // K9 (2026-09-30): the kernel now searches rail buttons for the aft-most
        // launch guide. This carrier is not one - without the flag a design whose
        // only "button" is a protuberance would lose its full-rod (tower) run.
        launchGuide: false,
        outerDiameter: od,
        position: centre,
        // THE CLOCK ANGLE HAS TO RIDE THE CARRIER (v0.103). A protuberance
        // carries its own MOUNT_ANGLE (schema.ts) and every drawing places it
        // there, but this lowering used to emit type/id/name/outerDiameter/
        // position/overrideCD/overrideMass and nothing else — so the angle was
        // dropped one layer EARLIER than the lug's and the button's, and
        // bridging ComponentFactory alone would still never have reached it.
        // It changes no drag (RailButtonCalc.calculatePressureCD takes no
        // angle, and this carrier's CD is overridden anyway); what it changes
        // is the lateral CG the kernel gives the bump — RailButton.java:389-390
        // puts the component CG at cos/sin of this angle times the parent
        // radius — and therefore the 6DOF response to wind. Emitted
        // unconditionally with a 0 fallback so the carrier agrees with the
        // drawings, which all read num(child, 'angleOffset', 0).
        angleOffset: reducePi(num(n, 'angleOffset', 0)),
        overrideCD: (cd * area) / Math.max(aRef, 1e-9),
        // Keep this dimensional drag area when staging changes the live reference.
        overrideCDReferenceRadius: rRef,
        // KEPT, and still the number the property panel quotes: it is the
        // Mach-0.3 value, and it is what the kernel charges if the ratio below
        // is absent — a plate, a typed Cd, or an older kernel artifact.
        ...(bodyReferenced ? {
          // THE PURE AREA RATIO — Rogers' A_prot/A_ref — which the kernel
          // multiplies by the body CD it measures IN PLACE at the current Mach
          // (BarrowmanCalculator.calculateOverrideCD). No `measured` guard is
          // needed: unlike a shroud's normalised Cd this is a geometric ratio,
          // right whether bodyDragReference probed successfully or fell back.
          overrideCDBodyRatio: area / Math.max(aRef, 1e-9),
          overrideCDBodyIncludesBase: cls === 'streamlinedbase',
        } : {}),
        overrideMass: Math.max(0, num(n, 'mass', 0)),
      } as ComponentNode;
    }
    if (n.type === 'fairing') {
      const L = num(n, 'length', 0.08);
      const W = num(n, 'width', 0.025);
      const H = num(n, 'height', 0.02);
      const { fore, aft } = shroudEnds(n);
      const cdFrontal = fairingCdFrontal(fore, aft);
      // The lifting-surface outline follows the two ends independently, the
      // same way the side view draws them: a streamlined end ramps over 30 % of
      // the length, anything else stands up at the wall. (A dome is a ramp as
      // far as a slender-strake lift model can tell — the Barrowman surface
      // sees the planform, not the fillet radius.)
      const rf = fore === 'streamlined' ? 0.3 * L : 0;
      const ra = aft === 'streamlined' ? 0.3 * L : 0;
      const pts: [number, number][] = [[0, 0], [rf, H], [L - ra, H], [L, 0]];
      return {
        type: 'freeformfinset',
        id: n.id,
        name: shroudKernelName(n),
        finCount: 1,
        thickness: W,
        crossSection: 'rounded',
        points: pts,
        // The shroud's clock angle, in the kernel's own key for a fin set's
        // clocking. Angle 0 = +y in both frames (assembly.ts and
        // FinSet.getInstanceOffsets agree), so no sign flip. Emitted
        // unconditionally: rotation 0 is measured bit-identical to the key
        // being absent, and an unconditional emit is testable.
        rotation: num(n, 'angleOffset', 0),
        position: n.position,
        overrideMass: num(n, 'mass', 0.03),
        // THE AREA IS MEASURED FROM THE TUBE SURFACE, not from the shroud's
        // own flat underside (v0.090, Eric: "if it is waiting on my call, fix
        // it"). W*H is the frontal area of a bump on a FLAT wall, which is
        // where the Hoerner coefficient above comes from; the obstruction a
        // real shroud presents runs from the curved surface it is bolted to,
        // so it is W*H PLUS the crescent between the tangent chord and the
        // arc. Under-charge measured before the fix: 5.0 % on the app's
        // default 25x20 shroud on a 54 mm body, 11.9 % for a GoPro-class
        // 45x30 on the same body, 24.5 % for a low wide shroud on a BT-50 —
        // worst on small rockets, which is where a shroud matters most.
        //
        // NOT gated on `conformal`: a conformal shroud fills the crescent
        // with material and a flat-bottomed one leaves it as dead air, and
        // the flow is blocked either way. This is body curvature, not
        // conformal-vs-flat, and the guide's promise that the conformal tick
        // "changes the drawing and the printed shape, not the numbers" stays
        // true only because of that.
        overrideCD: (cdFrontal * surfaceBumpFrontalArea(mountRadiusOf(parent), W, H))
          / Math.max(aRef, 1e-9),
        overrideCDReferenceRadius: rRef,
        // THE SHROUD FOLLOWS THE BODY'S MACH CURVE TOO (v0.103, Eric's ruling
        // 2026-09-04). Unlike a protuberance this is NOT Rogers' pure area ratio:
        // `cdFrontal` is Hoerner's flat-wall frontal coefficient (0.25 streamlined /
        // 0.55 half-round / 1.05 box, meaned across the two ends), which is a
        // different quantity from the body's CD. Handing the kernel `area / aRef`
        // here would silently REPLACE Hoerner's coefficient with the body's CD and
        // move the Mach-0.3 value, which is not what was asked for.
        //
        // So the ratio is normalised: `todayCd / bodyCd(M0.3)`. The kernel then
        // delivers `todayCd * bodyCd(M) / bodyCd(M0.3)` — the Mach-0.3 reading is
        // preserved EXACTLY and only the shape with Mach changes. Measured on the
        // ARCAS-Long fixture, app-default 25x20x80 shroud: +13.8 % at M0.10,
        // 0.0 % at M0.30 by construction, -2.8 % at M0.50, +2.3 % at M0.90,
        // +21.3 % at the M1.10 transonic peak, -17.9 % at M1.50, -32.7 % at M2.00.
        //
        // STATED HONESTLY, because this compounds two unanchored things: those
        // Hoerner coefficients have no wind-tunnel anchor taken on a camera shroud
        // in the first place (the user guide says so), and scaling an unanchored
        // coefficient by a measured body curve does not make it anchored. What it
        // does buy is that a shroud stops being the ONE drag term on the rocket
        // that ignores Mach entirely — it was 11.5-17.1 % of whole-rocket CD,
        // frozen. `includesBase` matches the protuberance's `streamlinedbase`: a
        // shroud has a base, whatever its end shapes.
        //
        // Guarded on a MEASURED, finite, positive reference. bodyDragReference
        // falls back rather than throwing (PROTUBERANCE_FALLBACK_BODY_CD, the
        // ARCAS-Long fixture's own 0.354 with `measured: false`) whenever the
        // stripped-body probe throws or returns total ≤ 0, and a zero would
        // send the ratio to Infinity.
        //
        // THE `measured` TEST IS THE ONE THIS RATIO NEEDS AND THE PROTUBERANCE'S
        // DOES NOT. A protuberance emits Rogers' pure area ratio — geometry,
        // right whichever pair bodyDragReference returned, which is why the
        // branch 90 lines above says no guard is needed. This one is
        // `todayCd / bodyCd(M0.3)`, a NORMALISATION: against the fallback pair
        // it normalises this design's shroud by ANOTHER rocket's drag, and the
        // kernel then delivers `todayCd · bodyCd_real(M) / 0.354` at every Mach
        // — for a small-model body CD of ~0.45 that is +27 % shroud drag, while
        // `fairingDeliveredCd` and the property panel keep printing the
        // unscaled figure. That printed-vs-flown split is exactly the defect
        // `referenceArea`'s note records happening once already. Unmeasured, we
        // emit no ratio and the kernel charges the scalar `overrideCD` above —
        // v0.102 behaviour, frozen at M0.3, which is honest rather than wrong.
        ...(((): Record<string, number | boolean> => {
          const body = bodyDragReference(tree);
          const ref = body.withBase;
          if (!body.measured || !Number.isFinite(ref) || ref <= 1e-9) return {};
          const todayCd = (cdFrontal * surfaceBumpFrontalArea(mountRadiusOf(parent), W, H))
            / Math.max(aRef, 1e-9);
          return { overrideCDBodyRatio: todayCd / ref, overrideCDBodyIncludesBase: true,
            overrideCDBodyNormalized: true };
        })()),
        ...(typeof n['finish'] === 'string' ? { finish: n['finish'] } : {}),
      } as ComponentNode;
    }
    let next: ComponentNode = n.children ? ({ ...n, children: walk(n.children, n) } as ComponentNode) : n;
    // A file's string key is never trusted. Only flight-generated symbol metadata crosses the bridge.
    if ('nozzleExitWeight' in next || FLIGHT_NOZZLE_WEIGHT in next) {
      next = { ...next };
      delete next['nozzleExitWeight'];
      const weight = (n as FlightNozzleNode)[FLIGHT_NOZZLE_WEIGHT];
      if (weight !== undefined) next['nozzleExitWeight'] = weight;
    }
    // C25: the same rule for the throat pair: never from a file, only from the flight copy.
    if ('nozzleThroatDiameter' in next || 'nozzleCopyExitDiameter' in next || FLIGHT_NOZZLE_COPY_EXIT in next) {
      next = { ...next };
      delete next['nozzleThroatDiameter'];
      delete next['nozzleCopyExitDiameter'];
      const throat = (n as FlightNozzleNode)[FLIGHT_NOZZLE_THROAT];
      const copyExit = (n as FlightNozzleNode)[FLIGHT_NOZZLE_COPY_EXIT];
      if (copyExit !== undefined) next['nozzleCopyExitDiameter'] = copyExit;
      if (copyExit !== undefined && throat !== undefined) next['nozzleThroatDiameter'] = throat;
    }
    if (n.type === 'launchlug' || n.type === 'railbutton') {
      next = { ...next, angleOffset: reducePi(num(n, 'angleOffset', 0)) };
    }
    // The panel's "Classic (from cross section)" option stores the EMPTY
    // string, and the bridge validates any airfoilSection it is handed — so
    // picking a section and then Classic again threw "Unknown airfoilSection
    // ''" and failed the whole build (audit 2026-09-22). Empty means none.
    if (typeof n['airfoilSection'] === 'string' && n['airfoilSection'].trim() === '') {
      next = { ...next };
      delete next['airfoilSection'];
    }
    // A non-finite hole is no hole (audit row 522): +Infinity used to pass
    // `dh > 0` and fly the widest vent the canopy can carry.
    const dh = num(n, 'spillHoleDiameter', 0);
    if (n.type === 'parachute' && dh > 0) {
      // The canopy diameter (0.3 m when absent) and the widest vent it can
      // carry, 0.95 D — ONE rule with the property panel's ceiling
      // (tree/canopyVent.ts). `vent` is null unless D > 0:
      const vent = flownCanopyVent(n, dh);
      // `D > 0` IS THE DIVIDE GUARD, not a tidiness check. The 0.3 fallback
      // fires only when `diameter` is ABSENT (NaN and ±Infinity read as
      // absent); a canopy diameter STORED as a literal 0 is a real number,
      // not an absent one, so D was 0, `hole` was
      // min(dh, 0) = 0, and (0/0)**2 is NaN — the node reached
      // OrkRocket.buildTree carrying `cd: NaN`, which OrkEngine writes as JSON
      // null and ComponentFactory reads back as NaN, so `setCD` is never called
      // and the vented chute silently flies the kernel's automatic coefficient
      // instead of the user's. Nothing upstream rejects the zero: the schema's
      // canopy-diameter field has smin 0 and PropertyPanel's `commit` clamps
      // only the maximum. The guarded twin of this same formula —
      // `services/recoverySizing.ts` `canopyCdA` — has bailed on `!(d > 0)`
      // since it was written; this is that bail. `> 0` also rejects a negative
      // diameter, which arrives here by the same route. A NaN or infinite one
      // reads as absent (ventLimit, audit row 522) — the 0.3 m the kernel
      // itself flies for it, since JSON.stringify sends it as null.
      if (vent) {
        // A typed Cd is a finite one: a NaN reached the kernel as null, which
        // flew the automatic 0.80 unscaled by the vent (audit row 522).
        const typedCd = numOpt(n, 'cd');
        const typedBase = typedCd !== undefined;
        const base = typedCd ?? KERNEL_DEFAULT_CD;
        // `cdNominal` keeps the pre-vent figure so the launch report can show
        // both — the vent doing its work, rather than a flown coefficient that
        // silently disagrees with the number in the design panel. The kernel
        // ignores unknown keys, so this rides along harmlessly.
        // `cdAuto` says `base` was the kernel's automatic 0.80 and not a
        // number anyone typed, so the report can label it rather than printing
        // a default as if it were an entry. Rides along like `cdNominal` —
        // ComponentFactory reads named keys only and ignores this one.
        next = {
          ...next, spillHoleDiameter: vent.hole, cd: base * vent.areaFraction, cdNominal: base,
          ...(typedBase ? {} : { cdAuto: true }),
        } as ComponentNode;
      } else next = { ...next, spillHoleDiameter: 0 };
    }
    return next;
  });
  return { ...tree, components: walk(tree.components) };
}

export interface FlownRecoveryDevice {
  id?: string;
  name: string;
  deployEvent?: string;
  cd: number | null;
  cdNominal: number | null;
  cdAutomatic?: boolean;
  diameter: number | null;
  spillHoleDiameter: number | null;
}

/** Capture what the kernel was handed, retaining every device's identity. */
export function flownRecoveryDevices(engine: RocketTree): FlownRecoveryDevice[] {
  const out: FlownRecoveryDevice[] = [];
  const walk = (ns: ComponentNode[]): void => {
    for (const n of ns) {
      if (n.type === 'parachute' || n.type === 'streamer') {
        // A PARACHUTE WITH NO Cd TYPED IS NOT A PARACHUTE WITH NO Cd IN
        // FLIGHT. ComponentFactory calls setCD only for a finite `cd`, so an
        // absent key leaves `cdAutomatic` true and the canopy flies 0.80 —
        // and the report printed a DASH for it. 217 of the 473 catalogue
        // canopies carry no dragCoefficient at all (re-derived from the
        // shipped presets.json, 2026-09-21), plus every hand-built chute.
        const isChute = n.type === 'parachute';
        const typed = numOrNull(n, 'cd');
        const cd = kernelRecoveryCd(n);
        out.push({
          id: n.id,
          name: n.name || (isChute ? 'Parachute' : 'Streamer'),
          ...(typeof n['deployEvent'] === 'string' ? { deployEvent: n['deployEvent'].toLowerCase() } : {}),
          cd,
          cdNominal: numOrNull(n, 'cdNominal') ?? cd,
          cdAutomatic: typed === null || (isChute && n['cdAuto'] === true),
          // The diameter the kernel FLIES (RECOV-DIAM): a chute stating none, or a
          // non-finite one, flies ComponentFactory's default. A streamer has none.
          diameter: isChute ? kernelNum(n, 'diameter') : null,
          spillHoleDiameter: numOrNull(n, 'spillHoleDiameter'),
        });
      }
      walk(n.children ?? []);
    }
  };
  walk(engine.components);
  return out;
}

/**
 * A cluster mount's `overrideMass`, shared out across the `groups` mounts a
 * split replaces it with — or nothing when it has none (audit 2026-09-22,
 * row 357).
 *
 * The override is the WHOLE cluster's mass, not one tube's: the kernel's
 * `MassCalculation.calculateStructure` sets the component's own CG weight to
 * `getOverrideMass()` once, where the geometric mass it replaces is one tube's
 * times the cluster count (`RingComponent.getComponentMass`). Both splits
 * spread `...mount` onto every group, so the full override was copied onto
 * each: a mount with a 100 g override flew 200 g on a 4-ring's two pairs and
 * 300 g on a 6-ring's three, in every combination row, with the CG dragged aft
 * by the extra mass. A CG override is a position and is right on every group
 * as it stands; the subcomponents flag rides along unchanged, and each group's
 * share then stands for its own cloned subtree, which sums back to the whole.
 * `treeModel.test.ts` flies split against unsplit through the kernel.
 */
function overrideMassShare(mount: ComponentNode, groups: number): Partial<ComponentNode> {
  const m = numOrNull(mount, 'overrideMass');
  return m == null ? {} : { overrideMass: m / groups };
}

export interface ClusterSplit {
  tree: RocketTree;
  /** The symmetric group mounts replacing the original cluster mount. */
  mountIds: string[];
  /** Motors per group. */
  groupSize: number;
  pattern: '4-ring' | '6-ring';
}

/**
 * Combination batching (2026-08-05 chat): split a 4-ring / 6-ring cluster
 * mount into TWO symmetric group mounts occupying the SAME tube positions —
 * a 4-ring becomes two 'double' mounts on its diagonals (scale ×√2, ±45°),
 * a 6-ring two '3-ring' mounts on alternating tubes (scale ×√3, 0°/60°).
 * One motor type per kernel cluster mount is the engine's rule, so this is
 * exactly the two-group symmetric arrangement the owner described (2+2 / 3+3).
 * Pure; returns null for anything that isn't a 4-ring/6-ring inner tube.
 */
export function splitClusterTree(tree: RocketTree, mountId: string): ClusterSplit | null {
  const mount = findNode(tree, mountId);
  if (!mount || mount.type !== 'innertube') return null;
  const pattern = mount['cluster'];
  if (pattern !== '4-ring' && pattern !== '6-ring') return null;
  // num, the kernel's own reading (audit row 522): a NaN scale or rotation is
  // null to ComponentFactory, which keeps 1 and 0, while scaling it here would
  // hand every group mount a NaN.
  const s = num(mount, 'clusterScale', 1);
  const phi = num(mount, 'clusterRotation', 0);
  const mk = (sub: string, scaleMul: number, rotAdd: number, suffix: string, externalLinks?: 'drop-external'): ComponentNode => ({
    ...mount,
    ...overrideMassShare(mount, 2),
    id: freshId(),
    name: `${mountName(mount)} ${suffix}`,
    cluster: sub,
    clusterScale: s * scaleMul,
    clusterRotation: phi + rotAdd,
    children: mount.children && cloneParts(mount.children, externalLinks),
  } as ComponentNode);
  const groups = pattern === '4-ring'
    ? [mk('double', Math.SQRT2, Math.PI / 4, '(pair A)'), mk('double', Math.SQRT2, (3 * Math.PI) / 4, '(pair B)', 'drop-external')]
    : [mk('3-ring', Math.sqrt(3), 0, '(trio A)'), mk('3-ring', Math.sqrt(3), Math.PI / 3, '(trio B)', 'drop-external')];
  const walk = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap((n) => {
    if (n.id === mountId) return groups;
    return [n.children ? ({ ...n, children: walk(n.children) } as ComponentNode) : n];
  });
  return {
    tree: { ...tree, components: walk(tree.components) },
    mountIds: groups.map((g) => g.id!),
    groupSize: pattern === '4-ring' ? 2 : 3,
    pattern,
  };
}

/**
 * PAIR-level split of a 6-ring: THREE 'double' mounts, one per opposite-tube
 * pair (hexagon diagonals at 90°/30°/−30° + the base rotation, scale ×2 so
 * each pair's tubes land on the original circumradius). Every pair is
 * individually thrust-balanced about the cluster centre, so ANY per-pair motor
 * assignment is symmetric there — the owner's real-world 2+2+2 (and 4+2)
 * practice (2026-08-05d). An off-axis cluster still has a net moment about the
 * rocket axis; asymmetricThrust.ts checks the actual motor positions.
 * A 4-ring's pair split is already splitClusterTree. Null otherwise.
 */
export function splitClusterPairsTree(tree: RocketTree, mountId: string): ClusterSplit | null {
  const mount = findNode(tree, mountId);
  if (!mount || mount.type !== 'innertube' || mount['cluster'] !== '6-ring') return null;
  const s = num(mount, 'clusterScale', 1); // as splitClusterTree (audit row 522)
  const phi = num(mount, 'clusterRotation', 0);
  const mk = (rotAdd: number, suffix: string, externalLinks?: 'drop-external'): ComponentNode => ({
    ...mount,
    ...overrideMassShare(mount, 3),
    id: freshId(),
    name: `${mountName(mount)} ${suffix}`,
    cluster: 'double',
    clusterScale: s * 2,
    clusterRotation: phi + rotAdd,
    children: mount.children && cloneParts(mount.children, externalLinks),
  } as ComponentNode);
  const groups = [
    mk(Math.PI / 2, '(pair A)'),
    mk(Math.PI / 6, '(pair B)', 'drop-external'),
    mk(-Math.PI / 6, '(pair C)', 'drop-external'),
  ];
  const walk = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap((n) => {
    if (n.id === mountId) return groups;
    return [n.children ? ({ ...n, children: walk(n.children) } as ComponentNode) : n];
  });
  return {
    tree: { ...tree, components: walk(tree.components) },
    mountIds: groups.map((g) => g.id!),
    groupSize: 2,
    pattern: '6-ring',
  };
}

/**
 * Deep copy with fresh ids at every level (clipboard paste, duplicate).
 *
 * "Deep" is now true. It was a per-node SHALLOW spread until 2026-09-08, so
 * every nested value was ALIASED with the original: measured directly,
 * `copy['points'] === src['points']` and `copy.position === src.position` were
 * both `true`, and duplicating a freeform fin set gave two tree nodes whose
 * planform was one array. That is the classic "editing one fin changed the
 * other", and it was latent only because every editor path happens to be
 * immutable (FinPointsEditor maps; scaleRocket re-maps). One in-place
 * `pts[i][0] = x` anywhere would have made it real, across duplicate, paste and
 * both cluster splits.
 *
 * `structuredClone` is deliberately not used: it would also clone any
 * non-cloneable value a node picks up later and throw, and it is measurably
 * slower on the paste path. Copying the two composite shapes the schema
 * actually defines — `points` rows and `position` — is enough, and anything new
 * of that shape must be added here.
 */
export function cloneSubtree(node: ComponentNode): ComponentNode {
  return cloneParts([node])[0]!;
}

function cloneParts(nodes: ComponentNode[], landing?: ReadonlyMap<string, DeviceCharges> | 'drop-external',
  deviceIds = new Map<string, string>()): ComponentNode[] {
  const charges: ComponentNode[] = [];
  const copy = (node: ComponentNode): ComponentNode => {
    const deviceId = isRecoveryDevice(node) ? node.id : undefined;
    const id = freshId();
    if (deviceId) deviceIds.set(deviceId, id);
    const next: ComponentNode = { ...node, id, children: node.children?.map(copy) };
    if (isDeploymentCharge(next)) charges.push(next);
    delete next['fileMotorIds'];
    if (node['motorMount'] === true) next['fileMotorIds'] = [];
    const pts = node['points'];
    if (Array.isArray(pts)) next['points'] = pts.map((r) => (Array.isArray(r) ? [...r] : r));
    if (node.position && typeof node.position === 'object') next.position = { ...node.position };
    return next;
  };
  const copies = nodes.map(copy);
  // RECOVERY-CHARGES-1: a device in the same copy gets a new link. Only the first cluster group keeps external links.
  const claimed = new Set<string>();
  for (const charge of charges) {
    const target = charge['chargeFor'];
    if (typeof target !== 'string') continue;
    const id = deviceIds.get(target);
    if (id) {
      charge['chargeFor'] = id;
    } else if (landing) {
      const slot = landing === 'drop-external' ? undefined : landing.get(target);
      const role = charge['chargeRole'];
      const key = JSON.stringify([target, role]);
      if (slot && isChargeRole(role) && !slot[role] && !claimed.has(key)) {
        claimed.add(key);
      } else {
        delete charge['chargeFor'];
        delete charge['chargeRole'];
      }
    }
  }
  return copies;
}

export function pasteSubtree(tree: RocketTree, parentId: ParentId, node: ComponentNode, cut = false): { tree: RocketTree; newId: string } {
  const deviceIds = new Map<string, string>();
  const copy = cloneParts([node], chargePlan(tree).byDevice, deviceIds)[0]!;
  const pasted = addChild(tree, parentId, copy);
  if (!cut || !deviceIds.size || pasted === tree) return { tree: pasted, newId: copy.id! };

  // Undo might already have restored the device. In that case the old links stay with it.
  for (const id of deviceIds.keys()) if (findNode(tree, id)) deviceIds.delete(id);
  const retarget = (nodes: ComponentNode[]): ComponentNode[] => {
    let next: ComponentNode[] | undefined;
    for (const [i, part] of nodes.entries()) {
      const target = isDeploymentCharge(part) ? part['chargeFor'] : undefined;
      const id = typeof target === 'string' ? deviceIds.get(target) : undefined;
      const children = part.children && retarget(part.children);
      if (id || children !== part.children) {
        (next ??= nodes.slice())[i] = { ...part, children, ...(id ? { chargeFor: id } : {}) };
      }
    }
    return next ?? nodes;
  };
  if (deviceIds.size) {
    return { tree: { ...pasted, components: retarget(pasted.components) }, newId: copy.id! };
  }
  return { tree: pasted, newId: copy.id! };
}

/**
 * Deep-copies a node (fresh ids throughout) and inserts the copy right after
 * the original among its siblings. Returns the new tree and the copy's id.
 */
export function duplicateNode(tree: RocketTree, id: string): { tree: RocketTree; newId: string | null } {
  let newId: string | null = null;
  const walk = (nodes: ComponentNode[]): ComponentNode[] => {
    const idx = nodes.findIndex((n) => n.id === id);
    if (idx >= 0) {
      const src = nodes[idx]!;
      const copy = cloneParts([src], chargePlan(tree).byDevice)[0]!;
      // A STAGE is the one node whose name is positional, so "(copy)" names
      // the one thing the copy is not: duplicating the Sustainer left a
      // "Sustainer (copy)" sitting in the BOOSTER slot (Eric, 18 Sep item 17).
      // Name it for the slot it lands in instead — the same name Add stage
      // would give it — but only while the original still carries the name the
      // app handed it. Rename a stage yourself and it is yours, and the copy
      // gets "(copy)" like any other part.
      const stageIdx = nodes.slice(0, idx).filter((n) => n.type === 'stage').length;
      const positional = src.type === 'stage' && src.name === stageDefaultName(stageIdx);
      if (positional) copy.name = stageDefaultName(stageIdx + 1);
      else if (src.name) copy.name = `${src.name} (copy)`;
      newId = copy.id!;
      // Inserting into a numbered sequence renumbers the rest of it — but only
      // the names the app itself wrote, and only when this insert was itself
      // positional, so a stage anyone has named is never renamed under them.
      let below = stageIdx;
      const after = nodes.slice(idx + 1).map((n) => {
        if (n.type !== 'stage') return n;
        below += 1;
        return positional && n.name === stageDefaultName(below)
          ? ({ ...n, name: stageDefaultName(below + 1) } as ComponentNode)
          : n;
      });
      return [...nodes.slice(0, idx + 1), copy, ...after];
    }
    return nodes.map((n) => (n.children ? ({ ...n, children: walk(n.children) } as ComponentNode) : n));
  };
  return { tree: { ...tree, components: walk(tree.components) }, newId };
}

function hasField(node: ComponentNode, key: string): boolean {
  return FIELDS[node.type]?.some((field) => field.key === key) ?? false;
}

/** Effective finishes in this scope, using the kernel's Regular paint fallback. */
export function surfaceFinishes(nodes: readonly ComponentNode[]): Set<string> {
  const finishes = new Set<string>();
  const visit = (node: ComponentNode, parent?: ComponentNode) => {
    if (hasField(node, FINISH.key)) {
      const stored = node[FINISH.key];
      const finish = typeof stored === 'string' ? stored.toLowerCase() : FINISH.dflt;
      const roughness = surfaceRoughnessOf(node, parent);
      finishes.add(roughness !== undefined ? String(roughness)
        : FINISH.options.some(([value]) => value === finish) ? finish : FINISH.dflt);
    }
    node.children?.forEach(child => visit(child, node));
  };
  nodes.forEach(node => visit(node));
  return finishes;
}

/**
 * Applies a patch to every node in the subtree rooted at rootId that carries the patched fields.
 * A null rootId scopes the patch to the whole rocket.
 */
export function updateSubtreeNodes(tree: RocketTree, rootId: string | null, patch: Partial<ComponentNode>, notes?: string[]): RocketTree {
  const keys = Object.keys(patch).filter(key => key !== 'surfaceRoughness');
  const changesRoughness = Object.hasOwn(patch, 'surfaceRoughness');
  const walk = (nodes: ComponentNode[], inScope: boolean, parent?: ComponentNode): ComponentNode[] => {
    let changed = false;
    const result = nodes.map((node) => {
      const scoped = inScope || node.id === rootId;
      const next = scoped && (!changesRoughness || hasSurfaceFinish(node.type)) && keys.every(key => hasField(node, key))
        ? { ...node, ...patch } : node;
      if (next !== node && changesRoughness && surfaceRoughnessOf(next, parent) === undefined) {
        if (next.surfaceRoughness !== undefined && supportsCustomSurfaceRoughness(next.type)) {
          notes?.push(`“${noteField(nameOr(next, next.type))}”: custom surface roughness ${surfaceRoughnessLabel(next.surfaceRoughness)} exceeds the supported range. Using the ${surfaceFinishPresetLabel(next)} preset instead.`);
        }
        delete next.surfaceRoughness;
      }
      const children = next.children && walk(next.children, scoped, next);
      const updated = children !== next.children ? { ...next, children } : next;
      changed ||= updated !== node;
      return updated;
    });
    return changed ? result : nodes;
  };
  const components = walk(tree.components, rootId === null);
  return components === tree.components ? tree : { ...tree, components };
}

/** Applies a patch to every node that carries the patched fields. */
export function updateAllNodes(tree: RocketTree, patch: Partial<ComponentNode>, notes?: string[]): RocketTree {
  return updateSubtreeNodes(tree, null, patch, notes);
}

/**
 * The radius a component presents at its AFT end (for chain continuity). A
 * non-finite radius is no radius (audit row 522): it would be copied onto the
 * new part as its own.
 */
function aftRadiusOf(n: ComponentNode): number | null {
  return numOrNull(n, 'aftRadius') ?? numOrNull(n, 'outerRadius');
}

/**
 * New components default to the specs of the component they follow: outer
 * diameter continues the airframe line, and material carries over
 * (from the previous sibling, else the parent).
 */
export function inheritDefaults(
  node: ComponentNode,
  parent: ComponentNode | 'stage' | null,
  prevSibling: ComponentNode | null,
): ComponentNode {
  const src = prevSibling ?? (parent && parent !== 'stage' && parent.type !== 'stage' ? parent : null);
  if (!src) return node;
  const out: ComponentNode = { ...node };

  const fields = FIELDS[node.type] ?? [];
  const density = numOpt(src, 'density');
  if (density !== undefined && fields.some(f => f.key === 'density')) {
    out['density'] = density;
    if (src['materialName'] !== undefined) out['materialName'] = src['materialName'];
    else delete out['materialName'];
  }

  // Airframe diameter continuity along the top-level chain.
  const srcAft = aftRadiusOf(src);
  if (srcAft !== null) {
    if (node.type === 'bodytube') out['outerRadius'] = srcAft;
    if (node.type === 'transition') out['foreRadius'] = srcAft;
  }
  // Tube walls: carry the previous tube's thickness — a finite one (audit row 522).
  const srcWall = numOpt(src, 'thickness');
  const parentRadius = parent && parent !== 'stage' && parent['filled'] !== true
    ? numOpt(parent, 'outerRadius') : undefined;
  const radius = numOpt(out, 'outerRadius') ?? (node.type === 'tubecoupler'
    && parent && parent !== 'stage' && parentRadius !== undefined
    ? parentRadius - num(parent, 'thickness', 0.0005) : 0);
  if (srcWall !== undefined
      && src['filled'] !== true
      && ['bodytube', 'innertube', 'tubecoupler'].includes(src.type)
      && srcWall < radius
      && (node.type === 'bodytube' || node.type === 'innertube' || node.type === 'tubecoupler')
      && fields.some((f) => f.key === 'thickness')) {
    out['thickness'] = srcWall;
  }
  return out;
}

/**
 * True if the tree contains a parallel stage (strap-on booster) anywhere,
 * separating OR NOT. For "does anything drop away sideways", which is what a
 * refusal about separation has to ask, use `hasSeparatingParallelStage`.
 */
export function hasParallelStage(tree: RocketTree): boolean {
  const scan = (nodes: ComponentNode[]): boolean =>
    nodes.some((n) => n.type === 'parallelstage' || scan(n.children ?? []));
  return scan(tree.components);
}

/**
 * Does this node come off the rocket sideways — a parallel stage whose
 * separation trigger is anything but Never? Absent is `'ejection'`, the
 * kernel's default (`StageSeparationConfiguration`), exactly as for a serial
 * stage. A strap-on on Never stays bolted on for the whole flight — the kernel
 * flies no branch for it — so it is structure, like a pod set.
 */
export function isSeparatingParallelStage(n: ComponentNode): boolean {
  if (n.type !== 'parallelstage') return false;
  const ev = n['separationEvent'];
  return (typeof ev === 'string' ? ev : 'ejection') !== 'never';
}

/**
 * True if the tree contains a parallel stage that actually separates
 * (`isSeparatingParallelStage`) anywhere. `hasParallelStage` counted a strap-on
 * set to Never too, so the recovery weight refused such a design with "strap-on
 * boosters separate" — a reason that was false for it (audit 2026-09-22).
 */
export function hasSeparatingParallelStage(tree: RocketTree): boolean {
  const scan = (nodes: ComponentNode[]): boolean =>
    nodes.some((n) => isSeparatingParallelStage(n) || scan(n.children ?? []));
  return scan(tree.components);
}

/**
 * All tubes flagged as motor mounts under `nodes`, document order: inner
 * tubes, plus body tubes for minimum-diameter rockets where the motor loads
 * directly in the airframe (kernel BodyTube implements MotorMount, same as
 * the desktop). The subtree form exists for the file importers, which resolve
 * a file's per-stage engine slots against ONE stage's children — the .rkt
 * stale-serial fallback and the .CDX1 launch-stage check both grew private
 * copies of this walk, and the .CDX1 one had silently dropped the type
 * filter (harmless there only because its importer sets `motorMount` on
 * nothing but the stage's aft body tube).
 */
export function mountsIn(nodes: ComponentNode[]): ComponentNode[] {
  const out: ComponentNode[] = [];
  const walk = (list: ComponentNode[]) => {
    for (const n of list) {
      if (isMotorMount(n)) out.push(n);
      walk(n.children ?? []);
    }
  };
  walk(nodes);
  return out;
}

/** All motor mounts in the design (for the motor panel) — {@link mountsIn} over the whole tree. */
export function motorMounts(tree: RocketTree): ComponentNode[] {
  return mountsIn(tree.components);
}

/**
 * True when the node sits on the LAUNCH stage — the LAST one; stage 0 is the
 * sustainer. Only launch-stage motors fire off the launch clock: the kernel
 * resolves an 'automatic' mount anywhere above as "previous stage's ejection
 * charge". The auto-aero Mach probe's cutoff hangs on this distinction, and
 * both of its call sites (Launch and the batch runner) used to hand-roll the
 * same index compare against the same invariant — that top-level components
 * are all stages, which normalizeTree guarantees.
 */
export function isOnLaunchStage(tree: RocketTree, id: string): boolean {
  return stageIndexOf(tree, id) === stages(tree).length - 1;
}

/** The kernel routes a stage's charge/burnout to its upper stage, including a strap-on's carrying stage. */
export function hasIgnitionSourceStage(tree: RocketTree, id: string): boolean {
  return ignitionSourceStages(tree, id).stages.length > 0;
}

export function ignitionSourceStages(tree: RocketTree, id: string, owners = kernelStageIdByNode(tree), serial = stages(tree)) {
  const owner = owners.get(id);
  const index = owner ? serial.findIndex(stage => stage.id === owner) : -1;
  const lower = index < 0 ? undefined : serial[index + 1];
  const sources = lower ? [lower] : [];
  const walk = (nodes: ComponentNode[], carrying?: string) => {
    for (const node of nodes) {
      if (node.type === 'parallelstage' && carrying === owner) sources.push(node);
      walk(node.children ?? [], node.type === 'stage' || node.type === 'parallelstage' ? node.id : carrying);
    }
  };
  if (owner) walk(tree.components);
  return { stages: sources, lower, owners };
}

function hasEmptyStage(nodes: readonly ComponentNode[]): boolean {
  return nodes.some(node => ((node.type === 'stage' || node.type === 'parallelstage') && !node.children?.length)
    || hasEmptyStage(node.children ?? []));
}

export type MissingCharge = 'empty' | 'plugged' | 'separated' | 'no-burnout';
interface ObservedIgnitionClock {
  ignitions: ReadonlyMap<string, number>;
  separations: ReadonlyMap<string, number>;
}

/**
 * One reading of a design for `missingIgnitionCharge`: who owns which mount, which stages can light which, and the
 * answers found so far. A stage asks the stage below, which asks the one below it. Without the answers kept here,
 * a design with several motors in each of many stages was judged again along every path down the rocket: 0.8 s for
 * 3 mounts in each of 12 stages, and nine times that for every two stages more. The motors are sorted by stage
 * once, so a question looks at the motors of the stages that can light it and at no others. A reading holds for
 * one tree, one motor list and one set of overrides.
 */
export interface IgnitionChargeContext {
  readonly tree: FlightTree;
  readonly motors: readonly (readonly [string, MountMotor])[];
  readonly overrides: Pick<SavedConfig, 'ignitions' | 'separations'> | undefined;
  readonly observed: ObservedIgnitionClock | undefined;
  readonly owners: Map<string, string>;
  /** The motors of each stage, in the order of the list: a stage is asked about its own motors only. */
  readonly byStage: Map<string, (readonly [string, MountMotor])[]>;
  readonly serial: ComponentNode[];
  readonly sources: Map<string | undefined, ComponentNode[]>;
  readonly emptyStage: boolean;
  readonly answers: Map<string, MissingCharge | undefined>;
  readonly open: Set<string>;
}

export function ignitionChargeContext(tree: FlightTree, motors: readonly (readonly [string, MountMotor])[],
  overrides?: Pick<SavedConfig, 'ignitions' | 'separations'>, observed?: ObservedIgnitionClock): IgnitionChargeContext {
  const owners = kernelStageIdByNode(tree);
  const byStage = new Map<string, (readonly [string, MountMotor])[]>();
  for (const entry of motors) {
    const owner = owners.get(entry[0]);
    if (!owner) continue;
    const list = byStage.get(owner);
    if (list) list.push(entry);
    else byStage.set(owner, [entry]);
  }
  return { tree, motors, overrides, observed, owners, byStage, serial: stages(tree), sources: new Map(),
    emptyStage: hasEmptyStage(tree.components), answers: new Map(), open: new Set() };
}

/**
 * Dec21:UNLIT-SOURCE-1. Only rules that establish that the charge or burnout will never reach this mount.
 * A caller that asks about several mounts of one design passes one `ignitionChargeContext` for all of them.
 */
export function missingIgnitionCharge(tree: FlightTree, id: string, raw: string | undefined,
  motors: readonly (readonly [string, MountMotor])[], overrides?: Pick<SavedConfig, 'ignitions' | 'separations'>,
  shared?: IgnitionChargeContext): MissingCharge | undefined {
  // A shared reading counts only for the design, the motors and the overrides it was made for.
  const context = shared && shared.tree === tree && shared.motors === motors && shared.overrides === overrides
    ? shared : ignitionChargeContext(tree, motors, overrides);
  return missingCharge(context, id, raw);
}

function missingCharge(context: IgnitionChargeContext, id: string, raw: string | undefined): MissingCharge | undefined {
  const event = knownIgnitionEvent(raw ?? 'automatic');
  if (event !== 'automatic' && event !== 'ejectioncharge' && event !== 'burnout') return undefined;
  // Two stages with one id (a damaged design) can make a stage its own source.
  if (context.open.has(id)) return undefined;
  const key = `${event}\n${id}`;
  if (context.answers.has(key)) return context.answers.get(key);
  context.open.add(id);
  try {
    const answer = judgeMissingCharge(context, id, event);
    context.answers.set(key, answer);
    return answer;
  } finally {
    context.open.delete(id);
  }
}

function ignitionSourcesOf(context: IgnitionChargeContext, id: string): ComponentNode[] {
  const owner = context.owners.get(id);
  let sources = context.sources.get(owner);
  if (!sources) {
    sources = ignitionSourceStages(context.tree, id, context.owners, context.serial).stages;
    context.sources.set(owner, sources);
  }
  return sources;
}

function sourceIgnition(context: IgnitionChargeContext, id: string, motor: MountMotor) {
  // Without an override map the caller has already projected the loadout.
  return context.overrides ? ownEntry(context.overrides.ignitions, id)
    ?? ownEntry(context.tree.ignitionDefaults, id) ?? motor.ignition : motor.ignition;
}

function launchIgnitionTime(ignition: MountMotor['ignition'] | undefined, automaticUsesLaunch: boolean): number | undefined {
  const event = knownIgnitionEvent(ignition?.event);
  if (event === 'launch' || (event === 'automatic' && automaticUsesLaunch)) return ignition?.delay;
  return undefined;
}

function judgeMissingCharge(context: IgnitionChargeContext, id: string,
  event: 'automatic' | 'ejectioncharge' | 'burnout'): MissingCharge | undefined {
  const { overrides, owners, serial, observed } = context;
  const sources = ignitionSourcesOf(context, id);
  if (!sources.length) return undefined;
  // The kernel leaves a stage without parts out (FlightConfiguration.isStageActive): the lowest stage with parts
  // is the launch stage, where Automatic means launch. So a stage just added below changes nothing.
  const at = serial.findIndex(stage => stage.id === owners.get(id));
  if (event === 'automatic' && (at < 0 || !serial.slice(at + 1).some(stage => stage.children?.length))) return undefined;
  let reason: MissingCharge = event === 'burnout' ? 'no-burnout' : 'empty';
  for (const source of sources) {
    const separation = source.id ? ownEntry(overrides?.separations, source.id) : undefined;
    const trigger = (separation?.separationEvent ?? String(source['separationEvent'] ?? '')).toLowerCase().replaceAll('_', '');
    const delay = separation?.separationDelay ?? num(source, 'separationDelay', 0);
    const sourceMotors = source.id ? context.byStage.get(source.id) ?? [] : [];
    const automaticUsesLaunch = source.type === 'parallelstage' || source === serial.at(-1);
    const firstIgnition = event === 'burnout' && trigger === 'ignition' && !observed
      ? sourceMotors.reduce((earliest, [mount, motor]) => {
        const time = launchIgnitionTime(sourceIgnition(context, mount, motor), automaticUsesLaunch);
        return time !== undefined && Number.isFinite(time) ? Math.min(earliest, time) : earliest;
      }, Infinity) : 0;
    for (const [mount, motor] of sourceMotors) {
      const ignition = sourceIgnition(context, mount, motor);
      if (knownUnlitIgnition(ignition?.event, !ignitionSourcesOf(context, mount).length)) continue;
      // A source that waits for such a charge itself gives none.
      if (missingCharge(context, mount, ignition?.event)) continue;
      if (event === 'burnout') {
        // Dec21:S4a-b5 / Dec21:S13a-15-1. The launch clock and the motor's own
        // ignition clock give a definite cutoff. A simultaneous burnout can
        // still trigger ignition, including when burnout queues the cut itself.
        // Before the flight only these two clocks are known. The recorded events of a flight settle every trigger.
        if (!observed && (context.emptyStage || (trigger !== 'launch' && trigger !== 'ignition'))) return undefined;
        const burn = motor.spec?.times?.at(-1);
        const ignitionTime = observed?.ignitions.get(mount) ?? launchIgnitionTime(ignition, automaticUsesLaunch);
        if (burn === undefined || !Number.isFinite(burn) || ignitionTime === undefined || !Number.isFinite(ignitionTime)) return undefined;
        const separationTime = observed ? observed.separations.get(source.id!) : firstIgnition + delay;
        if (separationTime === undefined || !Number.isFinite(separationTime) || !(separationTime < ignitionTime + burn)) return undefined;
        reason = 'separated';
        continue;
      }
      if (motor.meta?.autoDelay) return undefined;
      if (motor.spec?.ejectionDelay === Infinity) {
        if (reason === 'empty') reason = 'plugged';
        continue;
      }
      // Separation removes the source's events from the continuing branch.
      // Before burnout, the earliest possible charge also includes the burn.
      const burn = trigger === 'burnout' ? 0 : motor.spec?.times?.at(-1) ?? 0;
      if (!['launch', 'ignition', 'burnout'].includes(trigger) || !(delay < (motor.spec?.ejectionDelay ?? 0) + burn)) return undefined;
      // The kernel skips a separation next to a stage without parts, and the charge then arrives.
      if (context.emptyStage) return undefined;
      reason = 'separated';
    }
  }
  return reason;
}

/** A blank design — one empty stage — for starting from scratch. */
export function emptyTree(): RocketTree {
  return recordCurrentPlacement({ name: 'New Rocket', components: [makeStage('Sustainer')] });
}

/** The default (reference) rocket as a tree. */
export function defaultTree(): RocketTree {
  const nose = makeNode('nosecone');
  const body = { ...makeNode('bodytube'), length: 0.3, thickness: 0.0003, density: 950 } as ComponentNode;
  const fins = makeNode('trapezoidfinset');
  const mount = makeNode('innertube');
  const chute = makeNode('parachute');
  return recordCurrentPlacement(normalizeTree({
    name: 'My Rocket',
    components: [nose, { ...body, children: [fins, mount, chute] } as ComponentNode],
  }));
}

/**
 * Is this tree still the untouched starter rocket? Compares against a fresh
 * `defaultTree()` with ids stripped — every `normalizeTree`/`defaultTree` call
 * mints new ids, so ids never match and everything else must.
 *
 * TWO callers: the share-link loader (replacing the pristine default needs no
 * confirmation, anything the user actually worked on does) and the Motors
 * panel, which offers the Quick Picks only while the design is still the
 * rocket the Quick Start was written for (Eric, 2026-09-21).
 */
export function isPristineDefault(t: RocketTree): boolean {
  const strip = (n: ComponentNode, legacy = false): unknown => {
    const { id: _id, children, ...rest } = n;
    if (legacy) delete rest['finish'];
    return { ...rest, children: (children ?? []).map(child => strip(child, legacy)) };
  };
  const ref = defaultTree();
  if (t.name !== ref.name) return false;
  const design = JSON.stringify(t.components.map(n => strip(n)));
  return design === JSON.stringify(ref.components.map(n => strip(n)))
    || design === JSON.stringify(ref.components.map(n => strip(n, true)));
}
