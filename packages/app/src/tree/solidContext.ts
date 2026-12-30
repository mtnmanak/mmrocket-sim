import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { finRootChord, finTabSpan } from './finTab.js';
import { num, numOpt } from './nodeNum.js';
import { axialLength, positionOf, startFromPosition } from './position.js';
import { outerProfile } from './shapeProfile.js';
import type { SolidContext } from './solidMesh.js';
import { noseEnds } from './tailCone.js';
import { kernelDefault, kernelNum } from './kernelDefaults.js';
import { displayTransitionEnds, resolveTransitionRadii } from './transitionRadii.js';
import { flatMount, type MountSurface } from './finRoot.js';
import { profileMountOf } from './schematicLayout.js';
import { clusterCount } from './cluster.js';
import { innerTubeSections } from './tubeLayout.js';

/** Radius tolerance (m): 0.5 mm diameter catalogue rounding/clearance. Shared with components/ringFit.ts (tree/ may not import components/). */
export const RING_FIT_TOLERANCE = 0.00025;

/**
 * Outside radius (m) shared by ring fit checks and fabrication outputs.
 * A stated radius takes precedence over the enclosing bore. When neither
 * is available, the outputs label the 12 mm fallback as assumed.
 */
export function ringOuterRadius(node: ComponentNode, ctx: SolidContext): { r: number; assumed: boolean } {
  const own = numOpt(node, 'outerRadius');
  if (own !== undefined) return { r: Math.max(0, own), assumed: false };
  const bore = ctx.parentInnerRadius;
  if (bore !== undefined && Number.isFinite(bore)) return { r: Math.max(0, bore), assumed: false };
  return { r: 0.012, assumed: true };
}

/**
 * Parent-derived diameters for the printable (STL) and cuttable (DXF) exports
 * of ONE component: rings, bulkheads, couplers and engine blocks size to the
 * bore they sit in, a centering ring's own bore comes from the inner tubes it
 * overlaps (`overlappingTubeRadius`), a tube-fin set sizes to its body, and a
 * fin's tab is cut no deeper than the body at the tab (`tabMaxDepth`). Both
 * exporters and the paper fin template read this SAME context, or the printed
 * and the machined version of one part would come out different sizes.
 *
 * THE BORE IS RESOLVED THE WAY THE KERNEL RESOLVES AN AUTOMATIC RADIUS
 * (audit 2026-09-22). This used to live in PropertyPanel.tsx and set the bore
 * only when the parent carried a numeric `outerRadius`. A coupler from the Add
 * menu stores `{length, thickness}` and never does — its radius is automatic —
 * and neither does a nose cone or a transition. So the standard av-bay layout,
 * a bulkhead inside a coupler, exported a 24.0 mm disc labelled plainly
 * "Bulkhead" whatever the airframe diameter, while the kernel flew the right
 * size. Now, per RadiusRingComponent/ThicknessRingComponent.getOuterRadius
 * (a part with an automatic radius takes its RadialParent's inner radius at
 * BOTH of its ends, clamped into the parent, and keeps the smaller):
 *
 *  - body tube / inner tube: outer radius less the wall, as before;
 *  - coupler: its OWN outer radius when it states one (a catalogue or
 *    imported part), else — automatic — the bore of ITS parent at the
 *    coupler's station; less its wall either way;
 *  - nose cone / transition: the profile's radius at the part's station,
 *    less the wall, with automatic transition ends resolved from neighbours.
 *
 * Anything else leaves the bore unset, and the exporters then label the part
 * "(assumed size)" and say so under the 🖨 button rather than printing a
 * placeholder disc as if it were measured.
 * File mode preserves the kernel's radius-minus-wall sizing in filled tapered
 * hosts; the default fabrication mode refuses stock inside those solid hosts.
 */
export function solidContextFor(tree: RocketTree, node: ComponentNode, purpose: 'fabrication' | 'file' | 'catalogue' = 'fabrication',
  resolvedTree = resolveTransitionRadii(tree)): SolidContext {
  const ctx: SolidContext = {};
  if (node.type === 'transition' && node.id) {
    const find = (nodes: ComponentNode[]): ComponentNode | undefined => {
      for (const n of nodes) {
        if (n.id === node.id) return n;
        const hit = find(n.children ?? []);
        if (hit) return hit;
      }
      return undefined;
    };
    const resolved = find(resolvedTree.components);
    if (resolved) {
      ctx.foreRadius = numOpt(resolved, 'foreRadius');
      ctx.aftRadius = numOpt(resolved, 'aftRadius');
    }
  }
  const chain = node.id ? ancestry(resolvedTree, node.id) : null;
  const parent = chain?.[0];
  if (!parent) return ctx;
  if (parent.type === 'bodytube') {
    ctx.bodyThickness = parent['filled'] === true
      ? num(parent, 'outerRadius', kernelDefault('bodytube', 'outerRadius')!)
      : num(parent, 'thickness', kernelDefault('bodytube', 'thickness')!);
  }
  const bore = boreAt(chain, 0, node, purpose !== 'file');
  if (bore !== undefined) ctx.parentInnerRadius = bore;
  const pOuter = numOpt(parent, 'outerRadius');
  if (pOuter !== undefined) ctx.bodyRadius = pOuter;
  const statedBore = purpose === 'fabrication' && node.type === 'centeringring' ? numOpt(node, 'innerRadius') : undefined;
  const { widest: mountOuter, unresolved, couplerTooWide } = overlappingTubes(parent, node, statedBore !== undefined);
  if (mountOuter !== undefined) ctx.mountOuterRadius = mountOuter;
  if (statedBore !== undefined) Object.assign(ctx, statedRingFit(chain, node, statedBore, ringOuterRadius(node, ctx).r));
  if (purpose === 'fabrication' && node.type === 'centeringring' && statedBore === undefined && parent.type === 'tubecoupler') {
    const crossing = statedRingFit(chain, node, ctx.mountOuterRadius ?? 0, ringOuterRadius(node, ctx).r, true);
    if (crossing.mountLayoutUnresolved) ctx.mountLayoutUnresolved = true;
    if (crossing.mountRequiredRadius !== undefined) {
      ctx.mountOuterRadius = Math.max(ctx.mountOuterRadius ?? 0, crossing.mountRequiredRadius);
    }
  }
  if (unresolved) ctx.mountLayoutUnresolved = true;
  if (couplerTooWide) ctx.mountCouplerTooWide = true;
  if (TABBED_FINS.has(node.type)) {
    // Cut the root against the same surface as the views (audit 2026-10-11, S4b-1).
    const len = axialLength(parent);
    ctx.finFront = startFromPosition(positionOf(node), axialLength(node), len);
    if (parent.type === 'bodytube') {
      ctx.finMount = flatMount(num(parent, 'outerRadius', 0.012), len);
    } else if (parent.type === 'transition' || parent.type === 'nosecone') {
      const ends = parent.type === 'nosecone' ? noseEnds(parent, num(parent, 'aftRadius', 0.012))
        : displayTransitionEnds(parent);
      ctx.finMount = profileMountOf(parent, len, ends.fore, ends.aft);
    }
    if (ctx.finMount) {
      const depth = tabMaxDepth(node, ctx.finFront, ctx.finMount);
      if (depth !== undefined) ctx.tabMaxDepth = depth;
    }
  }
  return ctx;
}

/** The fabrication bore alone, for callers that already resolved transition radii. */
export function resolvedParentBore(tree: RocketTree, node: ComponentNode): number | undefined {
  const chain = node.id ? ancestry(tree, node.id) : null;
  return chain ? boreAt(chain, 0, node) : undefined;
}

/**
 * The radius a parachute, streamer or shock cord sizes its packed bundle to
 * when its radius is AUTOMATIC: `MassObject.getMaxParentRadius` over this
 * tree, 0 where there is none (no parent, a solid tube) — and 0 is no answer,
 * so the caller keeps the part's own radius, as `MassObject.getAutoRadius`
 * does. A nose cone gives its base radius and a transition the larger of its
 * ends (outer radii, as desktop takes them: no wall comes off); a tube or a
 * coupler its inner radius, a coupler stating no radius taking the bore it
 * sits in (boreAt). Transition ends a part omits are resolved from neighbours.
 */
export function massObjectParentRadius(tree: RocketTree, id: string): number {
  const chain = ancestry(resolveTransitionRadii(tree), id);
  const parent = chain?.[0];
  if (!chain || !parent) return 0;
  const inner = (outer: number | undefined): number =>
    outer === undefined ? 0 : Math.max(outer - num(parent, 'thickness', kernelDefault(parent.type, 'thickness') ?? 0), 0);
  switch (parent.type) {
    case 'nosecone': return num(parent, 'aftRadius', kernelDefault('nosecone', 'aftRadius')!);
    case 'transition': return Math.max(numOpt(parent, 'foreRadius') ?? 0, numOpt(parent, 'aftRadius') ?? 0);
    case 'bodytube':
      return parent['filled'] === true ? 0 : inner(num(parent, 'outerRadius', kernelDefault('bodytube', 'outerRadius')!));
    case 'innertube': return inner(num(parent, 'outerRadius', kernelDefault('innertube', 'outerRadius')!));
    // Packed recovery follows kernel sizing, including filled tapered hosts.
    case 'tubecoupler': return inner(numOpt(parent, 'outerRadius') ?? boreAt(chain, 1, parent, false));
    default: return 0;
  }
}

/**
 * The bore an AUTOMATIC centering ring takes, as `CenteringRing.getInnerRadius`
 * finds it: the largest outer radius among the inner tubes beside the part
 * that overlap it axially — touching at an end counts, since the kernel skips
 * a tube only when the part ends before it starts or starts after it ends —
 * and none when no tube does (the kernel then flies a solid disc, and the
 * exports say the bore is assumed). Stations are in the parent's frame, as
 * `boreAt` reads them; the kernel compares the same two positions.
 *
 * This took the FIRST inner tube in the parent wherever it sat (audit
 * 2026-09-30), so a forward ring around an 18 mm payload tube printed and cut
 * with the bore of the 29 mm motor mount listed before it — and `.ork` writes
 * `auto` for every automatic ring, so that was the common case.
 */
function overlappingTubes(parent: ComponentNode, node: ComponentNode, fabricatesStatedBore: boolean): {
  widest?: number; unresolved: boolean; couplerTooWide?: boolean;
} {
  const pLen = axialLength(parent);
  const span = (n: ComponentNode): [number, number] => {
    const len = axialLength(n);
    const start = startFromPosition(positionOf(n), len, pLen);
    return [start, start + len];
  };
  const [fore, aft] = span(node);
  let widest: number | undefined;
  let unresolved = false;
  const couplerSections: ReturnType<typeof innerTubeSections> = [];
  for (const tube of parent.children ?? []) {
    if (tube === node) continue;
    if (tube.type === 'tubecoupler') {
      if (!fabricatesStatedBore) couplerSections.push(...innerTubeSections(tube, pLen).filter(s => s.end >= fore && s.start <= aft));
      continue;
    }
    if (tube.type !== 'innertube') continue;
    const [tubeFore, tubeAft] = span(tube);
    const overlaps = aft >= tubeFore && fore <= tubeAft;
    const r = kernelNum(tube, 'outerRadius');
    if (fabricatesStatedBore) {
      if (overlaps) widest = Math.max(widest ?? r, r);
      continue;
    }
    const sections = innerTubeSections(tube, pLen).filter(s => s.end >= fore && s.start <= aft);
    if (!sections.length) continue;
    // Descendants can obstruct fabrication, but cannot create a kernel bore.
    if (!overlaps) { unresolved = true; continue; }
    const cluster = typeof tube['cluster'] === 'string' ? tube['cluster'] : undefined;
    if (overlaps && (clusterCount(cluster) > 1 || Math.abs(numOpt(tube, 'radialPosition') ?? 0) > 1e-9)) unresolved = true;
    if (sections.some(s => Math.hypot(s.y, s.z) + s.r > r + 1e-9)) unresolved = true;
    widest = Math.max(widest ?? r, r);
  }
  if (fabricatesStatedBore) return { widest, unresolved: false };
  // A coupler cannot set the kernel bore, but its contents can cross one.
  const stated = numOpt(node, 'innerRadius');
  const bore = widest ?? (stated !== undefined && stated > 0 ? stated : undefined);
  const obstructing = bore === undefined ? [] : couplerSections.filter(s =>
    Math.hypot(s.y, s.z) + s.r > bore + (widest === undefined ? RING_FIT_TOLERANCE : 1e-9));
  const automaticCouplerBore = node.type === 'centeringring' && bore === undefined && stated === undefined;
  const offAxis = (automaticCouplerBore ? couplerSections : obstructing)
    .some(s => Math.hypot(s.y, s.z) > 1e-9 || s.clustered);
  // Keep off-axis advice when both causes occur; never use it for a solely
  // centred tube wider than the direct mount tube or the stated hole.
  const couplerTooWide = !unresolved && !offAxis && obstructing.length > 0;
  return { widest, unresolved: unresolved || offAxis || obstructing.length > 0, couplerTooWide };
}

/** Dec21:S4b-b2 / Dec21:W3-r24: compare a stated bore to the crossing tubes at their actual positions. */
function statedRingFit(chain: ComponentNode[], node: ComponentNode, inside: number, outside: number, automatic = false): SolidContext {
  const length = axialLength(node);
  let host = chain[0]!;
  const siblings = host.children ?? [];
  let fore = startFromPosition(positionOf(node), length, axialLength(host));
  // A ring inside a coupler can still be crossed by a tube attached to the airframe.
  for (const parent of chain.slice(1)) {
    if (host.type !== 'tubecoupler' || parent.type === 'stage') break;
    fore += startFromPosition(positionOf(host), axialLength(host), axialLength(parent));
    host = parent;
  }
  const hostLength = axialLength(host);
  let required = 0;
  let offsetReach = 0;
  for (const child of host.children ?? []) {
    if (child.type !== 'innertube' && child.type !== 'tubecoupler') continue;
    for (const { tube, start, end, y, z, r, clustered } of innerTubeSections(child, hostLength)) {
      if (end <= fore + 1e-9 || start >= fore + length - 1e-9) continue;
      const distance = Math.hypot(y, z);
      const tubeBore = r - Math.max(0, kernelNum(tube, 'thickness'));
      if (distance - r >= outside - 1e-9 || distance + outside <= tubeBore + 1e-9) continue;
      const edge = distance + r;
      if (edge <= inside + 1e-9) continue;
      if (clustered || distance > 1e-9) {
        offsetReach = Math.max(offsetReach, edge);
        continue;
      }
      const direct = child === tube || siblings.includes(tube);
      const tolerance = direct && inside > 0 ? RING_FIT_TOLERANCE : 0;
      if (edge > inside + tolerance + 1e-9) required = Math.max(required, edge);
    }
  }
  // An automatic bore can grow to clear a centered tube regardless of order.
  const bore = automatic ? Math.max(inside, required) : inside;
  if (offsetReach > bore + 1e-9) return { mountLayoutUnresolved: true };
  return required > 0 ? { mountRequiredRadius: required } : {};
}

/** The node's ancestors, nearest first (stage last), or null if it is not in the tree. */
function ancestry(tree: RocketTree, id: string): ComponentNode[] | null {
  const walk = (nodes: ComponentNode[], path: ComponentNode[]): ComponentNode[] | null => {
    for (const n of nodes) {
      if (n.id === id) return [...path].reverse();
      const hit = walk(n.children ?? [], [...path, n]);
      if (hit) return hit;
    }
    return null;
  };
  return walk(tree.components, []);
}

/**
 * Inner radius (m) of `chain[i]` over the axial span `child` occupies inside
 * it, or undefined when it cannot be resolved. `chain[i + 1]` is that host's
 * own parent, which an automatic-radius coupler needs.
 */
function boreAt(chain: ComponentNode[], i: number, child: ComponentNode, fabrication = true): number | undefined {
  const host = chain[i];
  if (!host) return undefined;
  switch (host.type) {
    case 'nosecone':
    case 'transition': {
      // Transition.getInnerRadius subtracts the wall even when filled. File
      // writers keep that kernel size; fabrication cannot fit stock in a solid.
      if (fabrication && host['filled'] === true) return 0;
      // The profile's radius at both ends of the part (`profileRadiiAt`, the
      // kernel bridge's defaults), less the wall (2 mm by default). A
      // transition radius it omits is AUTOMATIC there — taken from the
      // neighbouring part — and is not read as 0 here: that came out 17.2 mm
      // where the kernel flies 18.0, unflagged. Unresolved, the part is
      // labelled "(assumed size)" instead. The snapshot above resolves neighbours.
      // A drawing placeholder is useful for a fin's seat/tab, but cannot
      // certify the bore that internal stock must fit.
      if (host.type === 'transition' && (numOpt(host, 'foreRadius') === undefined || numOpt(host, 'aftRadius') === undefined)) return undefined;
      const len = axialLength(child);
      const pos = positionOf(child);
      const start = startFromPosition(pos, len, axialLength(host));
      const radii = profileRadiiAt(host, [start, start + len]);
      if (!radii) return undefined;
      const r = Math.min(...radii) - Math.max(num(host, 'thickness', 0.002), 0);
      return Number.isFinite(r) ? Math.max(0, r) : undefined;
    }
    case 'tubecoupler': {
      // Automatic unless it states its own: the kernel bridge sets
      // outerRadiusAutomatic exactly when the node has no outerRadius.
      const outer = numOpt(host, 'outerRadius') ?? boreAt(chain, i + 1, host, fabrication);
      if (outer === undefined) return undefined;
      const r = outer - Math.max(num(host, 'thickness', 0.0005), 0);
      return Math.max(0, r);
    }
    default: {
      // Body tube, inner tube, and any other parent stating an outer radius:
      // preserve a resolved zero bore rather than inventing printable stock. A SOLID
      // body tube has no bore at all (BodyTube.getInnerRadius is 0 when
      // filled), so a part inside it has nothing to size itself to.
      if (host.type === 'bodytube' && host['filled'] === true) return 0;
      const outer = numOpt(host, 'outerRadius') ?? kernelDefault(host.type, 'outerRadius');
      if (outer === undefined) return undefined;
      return Math.max(0, outer - num(host, 'thickness', kernelDefault(host.type, 'thickness') ?? 0.001));
    }
  }
}

/**
 * A nose cone's or transition's OUTER radius at stations `xs` (m from its
 * front), each clamped into its length as `Transition.getRadius` clamps it —
 * or undefined for any other part. The caller resolves automatic neighbours;
 * remaining unresolved ends use the same placeholder as the drawn fin root.
 * A field the node omits reads the kernel bridge's own default
 * (ComponentFactory: nose 70 mm long, 12 mm aft radius, ogive; transition
 * 50 mm, conical), or "the way the kernel resolves it" is not true of a
 * hand-built or share-link tree.
 */
function profileRadiiAt(host: ComponentNode, xs: readonly number[]): number[] | undefined {
  if (host.type !== 'nosecone' && host.type !== 'transition') return undefined;
  const nose = host.type === 'nosecone';
  const L = axialLength(host);
  // A nose cone's base is its aft end — or, flipped into a tail cone, its fore end.
  const ends = nose ? noseEnds(host, num(host, 'aftRadius', 0.012)) : displayTransitionEnds(host);
  const foreR = ends.fore;
  const aftR = ends.aft;
  const at = xs.map((x) => Math.min(Math.max(x, 0), L));
  const shape = typeof host['shape'] === 'string' ? (host['shape'] as string) : nose ? 'ogive' : 'conical';
  const param = numOpt(host, 'shapeParameter');
  const clipped = typeof host['clipped'] === 'boolean' ? (host['clipped'] as boolean) : undefined;
  // Exact samples AT the stations (outerProfile's extraX), not the nearest of
  // the curve's regular steps.
  const prof = outerProfile(shape, param, L, foreR, aftR, 1, at, clipped);
  const radii: number[] = [];
  for (const x of at) {
    const r = prof.find(([px]) => Math.abs(px - x) <= 1e-9)?.[1];
    if (r === undefined) return undefined;
    radii.push(r);
  }
  return radii;
}

/** The fin types that carry a through-the-wall tab (schema.ts FIN_TABS). */
const TABBED_FINS = new Set(['trapezoidfinset', 'ellipticalfinset', 'freeformfinset']);

/**
 * The deepest a fin's through-the-wall tab can reach: the parent body's
 * radius at the tab's front and trailing edges, the smaller of the two —
 * `FinSet.getMaxTabHeight`, which the kernel's `setTabHeight` clamps the tab
 * to (audit 2026-09-30). A body tube has one radius (`BodyTube.getRadius`);
 * a nose cone or transition is read along its profile at the tab, placed as
 * the kernel places it (the fin's front plus `finTabFront` along its root
 * chord). Sample the actual stations: a tab ahead of a clipped transition
 * sees the nominal fore radius, while a tab at its face sees the curve.
 */
function tabMaxDepth(fin: ComponentNode, start: number, mount: MountSurface): number | undefined {
  const tab = finTabSpan(fin, finRootChord(fin), undefined);
  if (!tab) return undefined;
  return Math.min(mount.radiusAt(start + tab.x0), mount.radiusAt(start + tab.x1));
}
