import type { NoteType } from '../services/noteTypes.js';
import { noteField } from '../services/noteField.js';
import { fmtSi, INITIAL_UNITS, noticeQuantity, uiToSi, type UnitSelection } from '../prefs/units.js';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { num, numOpt } from './nodeNum.js';
import { kernelNum, KERNEL_DEFAULT_FIN_POINTS } from './kernelDefaults.js';
import { absoluteStations, axialLength, positionOf, startFromPosition } from './position.js';
import { assemblyInstanceCount, finCountOf } from './counts.js';
import { assemblyBoundingRadius, isAssembly, resolveAssemblyRadius } from './assembly.js';
// mountRadiusOf, not a fourth copy of "how wide is the tube under this part".
// It is the expression all three views and engineTree already use, fallbacks
// included (treeModel.ts l. 806), and the wake window below is a fraction of
// that radius — a wrong radius would silently retune the trigger. The import
// costs this module the engine value-import treeModel carries; measured, that
// is one extra kernel eval in the vitest worker for mountAngle.test.ts (~165 ms
// by treeModel.ts's own note) and nothing at all in the bundle, which already
// holds the kernel in its eager entry chunk.
import { mountRadiusOf, nameOr } from './treeModel.js';
import { lookupTable } from '../services/xmlUtil.js';
import { enclosesArea } from './polygon.js';
import { finOnMount, flatMount, profileMount } from './finRoot.js';
import { finPlanformPoints } from './finPlanform.js';
import { finOutlineIntersection, finOutlineProblem, oversizedFinOutline } from './finOutline.js';
import { tubeFinRadius, tubeFinWall } from './tubefins.js';
import { noseEnds } from './tailCone.js';
import { isConformal, shroudHalfWidth } from './shroud.js';
import { displayTransitionEnds, resolveTransitionRadii } from './transitionRadii.js';

/**
 * Clock angles around the airframe: where a surface-mounted part can SNAP to,
 * and when one is somewhere it must not be.
 *
 * Eric, 2026-08-31: *"Most of the items we rotate around the body tube that are
 * singular tend to be either exactly in line with a fin or exactly between two
 * fins. We also should probably have a collision detection for anything that is
 * also in line with the rail buttons — rail buttons usually can't have anything
 * else in line with them (especially fins) or there would be no way to slide
 * the rocket onto the launch rail."*
 *
 * A pod set or a parallel stage rotates its whole sub-chain. The rail and
 * wake checks and the snap buttons apply that rotation before comparing
 * parts on a shared axis.
 */

function freeformPoints(n: ComponentNode): readonly (readonly [number, number])[] | null {
  if (oversizedFinOutline(n)) return null;
  const points = n['points'] ?? KERNEL_DEFAULT_FIN_POINTS;
  if (!(kernelNum(n, 'thickness') > 0) || !Array.isArray(points) || points.length < 3
    || !points.every(p => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))) return null;
  return points;
}

function mountedOutline(n: ComponentNode, parent: ComponentNode | undefined, points: readonly (readonly [number, number])[],
  nominalMountEnds = false,
) {
  const radius = mountRadiusOf(parent);
  if (!parent) return finOnMount(points, 0, flatMount(radius, 0));
  const length = axialLength(parent);
  const ends = parent.type === 'nosecone' ? noseEnds(parent, radius)
    : parent.type === 'transition' ? displayTransitionEnds(parent) : null;
  const mount = parent.type === 'transition' || ends
    ? profileMount(typeof parent['shape'] === 'string' ? parent['shape'] : parent.type === 'nosecone' ? 'ogive' : 'conical',
      numOpt(parent, 'shapeParameter'), length, ends?.fore ?? num(parent, 'foreRadius', radius),
      ends?.aft ?? num(parent, 'aftRadius', radius), parent['clipped'] as boolean | undefined)
    : flatMount(radius, length);
  const front = startFromPosition(positionOf(n), axialLength(n), length);
  if (nominalMountEnds && ends && length > 0) {
    const { radiusAt } = mount;
    // RockSim de-collision predates the clipped curve at the exact endpoint.
    // Keep its eligibility decision so a drawing change cannot rotate imported fins.
    mount.radiusAt = x => x === 0 ? ends.fore : x === length ? ends.aft : radiusAt(x);
  }
  return finOnMount(points, front, mount);
}

/**
 * A sound outline can cross its own root where it sits: a straight edge runs through a curved body. The 3D pieces
 * (tree/pieces.ts) leave such a fin out, while the side and Aft views draw it.
 */
export function finSeatCrosses(n: ComponentNode, parent?: ComponentNode): boolean {
  const points = n.type === 'freeformfinset' ? freeformPoints(n) : null;
  return points !== null && finOutlineProblem(points.map(([x, y]) => [x, y])) === null
    && mountedOutline(n, parent, points).lobes.some(l => finOutlineIntersection([...l, l[0]!]) !== null);
}

export const isFinSet = (n: ComponentNode, parent?: ComponentNode, options?: { nominalMountEnds: boolean }): boolean => {
  if (n.type === 'tubefinset') {
    const bodyRadius = parent ? mountRadiusOf(parent) : 0.012;
    const radius = tubeFinRadius(n, bodyRadius);
    return axialLength(n) > 0 && radius > 0 && tubeFinWall(n, radius,
      parent?.['filled'] === true ? bodyRadius : parent ? kernelNum(parent, 'thickness') : undefined) > 0;
  }
  if (n.type.endsWith('finset') && !(kernelNum(n, 'thickness') > 0)) return false;
  if (n.type === 'freeformfinset') {
    const points = freeformPoints(n);
    return points !== null && (parent
      ? mountedOutline(n, parent, points, options?.nominalMountEnds).lobes.some(enclosesArea) : enclosesArea(points));
  }
  if (n.type === 'ellipticalfinset' && !(kernelNum(n, 'rootChord') > 0)) return false;
  if (n.type === 'trapezoidfinset' && !(kernelNum(n, 'rootChord') + kernelNum(n, 'tipChord') > 0)) return false;
  return n.type.endsWith('finset') && kernelNum(n, 'height') > 0;
};

/** Outermost radius of the exposed fin, independent of its cross-section. */
function finReach(n: ComponentNode, parent: ComponentNode | undefined, radius: number): number | null {
  if (n.type === 'tubefinset') return isFinSet(n, parent) ? radius + 2 * tubeFinRadius(n, radius) : null;
  return finRadialSpan(n, parent)?.tip ?? null;
}

function finRadialSpan(n: ComponentNode, parent: ComponentNode | undefined): { root: number; tip: number } | null {
  const points = n.type === 'freeformfinset' ? freeformPoints(n) : isFinSet(n, parent) ? finPlanformPoints(n) : null;
  if (!points) return null;
  // finOnMount treats the last point as the trailing root, even at zero chord.
  const chord = kernelNum(n, 'rootChord');
  const seated = n.type === 'trapezoidfinset' && points.at(-1)![1] !== 0
    ? [...points, [chord, 0] as const] : points;
  const { r0, lobes } = mountedOutline(n, parent, seated);
  let root = Infinity;
  let tip = 0;
  for (const lobe of lobes) {
    if (!enclosesArea(lobe)) continue;
    for (const [, y] of lobe) {
      root = Math.min(root, r0 + y);
      tip = Math.max(tip, r0 + y);
    }
  }
  return root < Infinity ? { root, tip } : null;
}

export function hasSurfaceSize(n: ComponentNode): boolean {
  // Flight inputs clamp a bump count to at least one; its drawings do too.
  if (n.type === 'railbutton') return num(n, 'outerDiameter', 0.0097) > 0 && num(n, 'totalHeight', 0.0097) > 0;
  if (n.type === 'fairing' || (n.type as string) === 'protuberance') {
    return axialLength(n) > 0 && kernelNum(n, 'height') > 0 && kernelNum(n, 'width') > 0;
  }
  return n.type !== 'launchlug' || (axialLength(n) > 0 && kernelNum(n, 'outerRadius') > 0);
}

/** RASAero hardware carries drag dimensions but its file supplies no placement. */
function isRasaeroHardware(n: ComponentNode): boolean {
  return (n.type as string) === 'protuberance'
    && (n['rasaeroHardware'] === 'railguide' || n['rasaeroHardware'] === 'launchshoe');
}

/**
 * Wrap to [−π, π) — the kernel's own range (MathUtil.reducePi).
 *
 * HALF-OPEN, and the docstring said `(−π, π]` until 2026-09-08:
 * `reducePi(Math.PI)` returns −π, not +π. `defaultParams('railbutton')` sets
 * `angleOffset: Math.PI`, so the clash warning reads `"Rail button" at -180°
 * is in line with …` — measured, verbatim. Cosmetic, because `angleGap` takes
 * `Math.abs`; recorded because the range is what every caller reasons from.
 */
export function reducePi(a: number): number {
  return a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
}

/** Smallest unsigned angle between two clock positions, 0…π. */
export function angleGap(a: number, b: number): number {
  return Math.abs(reducePi(a - b));
}

/**
 * ONE ANGULAR FRAME: the set of components that share a clock-angle zero.
 *
 * That is the WHOLE INLINE STACK — every stage's subtree, however many tubes
 * and stages deep — because stages are stacked, not rotated, and the physical
 * lines this file reasons about (a fin's plane, the launch rail) run the full
 * length of the assembled rocket standing on the pad. What breaks the frame is
 * an ASSEMBLY: a pod set or a parallel stage rotates its whole sub-chain, so
 * its contents form their own frame. The rail check joins frames on a shared
 * axis after applying the assembly's roll.
 *
 * The motor-room estimate keeps every assembly separate so it checks only the
 * mount's own airframe.
 */
export interface AngularFrame {
  members: ComponentNode[];
  /** Root children of each assembly found in this frame — each its own frame. */
  assemblies: ComponentNode[][];
}

function collectFrame(nodes: ComponentNode[]): AngularFrame {
  const members: ComponentNode[] = [];
  const assemblies: ComponentNode[][] = [];
  const walk = (ns: ComponentNode[]) => {
    for (const n of ns) {
      if (n.type === 'podset' || n.type === 'parallelstage') {
        // The assembly NODE belongs to this frame — its own angleOffset is a
        // clock angle in the PARENT's frame, so it can snap to the parent's
        // fins like any other surface part. Its CHILDREN do not: they live in
        // the rotated sub-chain, which is its own frame.
        members.push(n);
        assemblies.push(n.children ?? []);
        continue;
      }
      members.push(n);
      walk(n.children ?? []);
    }
  };
  walk(nodes);
  return { members, assemblies };
}

const RADIAL_TOLERANCE_M = 1e-9;

interface FrameMember {
  node: ComponentNode;
  parent?: ComponentNode;
  roll: number;
  centeredAssembly?: boolean;
}

/** Merge every centered copy into the parent frame, retaining each part's local mounting geometry. */
function collectSharedAxisFrame(roots: ComponentNode[], compare: () => boolean) {
  const members: FrameMember[] = [];
  const offAxis = new Set<ComponentNode>();
  const walk = (nodes: ComponentNode[], roll: number, parent?: ComponentNode): boolean => {
    for (const node of nodes) {
      if (!compare()) return false;
      if (isAssembly(node.type)) {
        const centeredAssembly = Math.abs(resolveAssemblyRadius(node, mountRadiusOf(parent))) <= RADIAL_TOLERANCE_M;
        members.push({ node, parent, roll, centeredAssembly });
        if (centeredAssembly) {
          const base = roll + num(node, 'angleOffset', 0);
          const count = assemblyInstanceCount(node);
          for (let i = 0; i < count; i++) {
            if (!walk(node.children ?? [], base + (2 * Math.PI * i) / count, node)) return false;
          }
        } else {
          offAxis.add(node);
        }
      } else {
        members.push({ node, parent, roll });
        if (!walk(node.children ?? [], roll, node)) return false;
      }
    }
    return true;
  };
  walk(roots, 0);
  return { members, offAxis };
}

/** The frame CONTAINING the given node: the inline stack, or its assembly. */
export function frameContaining(tree: RocketTree, id: string): ComponentNode[] | null {
  return frameContainingResolved(resolveTransitionRadii(tree), id);
}

export function frameContainingResolved(tree: RocketTree, id: string): ComponentNode[] | null {
  const frames: ComponentNode[][] = [tree.components];
  while (frames.length) {
    const roots = frames.pop()!;
    const { members, assemblies } = collectFrame(roots);
    if (members.some((m) => m.id === id)) return members;
    frames.push(...assemblies);
  }
  return null;
}

/**
 * Every fin's clock angle among the given frame members.
 *
 * `rotation` is the fin set's clocking (the kernel's `baseRotation`) and the
 * instances are evenly spaced: `rotation + 2πi/N`, exactly what
 * `FinSet.getInstanceAngles` computes and what all three views already mirror.
 */
function parentsAmong(members: ComponentNode[]): Map<ComponentNode, ComponentNode> {
  return new Map(members.flatMap(parent => (parent.children ?? []).map(child => [child, parent] as const)));
}

interface FinClock { count: number; rotation: number }

function anglesForFins(clocks: FinClock[]): number[] {
  const out: number[] = [];
  for (const { count, rotation } of clocks) {
    for (let i = 0; i < count; i++) out.push(reducePi(rotation + (2 * Math.PI * i) / count));
  }
  return out;
}

function finClocksAmong(members: ComponentNode[]): FinClock[] {
  const parents = parentsAmong(members);
  return members.filter(node => isFinSet(node, parents.get(node)))
    .map(node => ({ count: finCountOf(node), rotation: num(node, 'rotation', 0) }));
}

export function finAnglesAmong(members: ComponentNode[]): number[] {
  return anglesForFins(finClocksAmong(members));
}

/**
 * The fins among a single parent's children.
 *
 * TEST-ONLY, and labelled as such since 2026-09-08. It called itself a
 * "back-compat wrapper", which implies a production caller — there is none, and
 * the module does not use it internally either. It survives because 17
 * assertions in mountAngle.test.ts read better through it than through
 * `finAnglesAmong(parent.children ?? [])` repeated 17 times. Anything that
 * needs this in production should call `finAnglesAmong` directly.
 */
export function finAnglesOn(parent: ComponentNode): number[] {
  return finAnglesAmong([parent, ...parent.children ?? []]);
}

/** Midpoints of the clear angular gaps in the combined fin arrangement. */
export function betweenFinAnglesAmong(members: ComponentNode[]): number[] {
  return clearMidpoints(finAnglesAmong(members));
}

function clearMidpoints(fins: number[], window = IN_LINE_TOLERANCE + 5e-13): number[] {
  return Array.from(clearGaps(fins, window), ({ midpoint }) => midpoint);
}

function* clearGaps(fins: number[], window: number) {
  const angles = [...new Set(fins)].sort((a, b) => a - b);
  for (let i = 0; i < angles.length; i++) {
    const a = angles[i]!;
    const b = angles[i + 1] ?? angles[0]! + 2 * Math.PI;
    const margin = (b - a) / 2 - window;
    if (margin > 0) yield { midpoint: reducePi((a + b) / 2), margin };
  }
}

/** TEST-ONLY, for the same reason as {@link finAnglesOn} above. */
export function betweenFinAnglesOn(parent: ComponentNode): number[] {
  return betweenFinAnglesAmong([parent, ...parent.children ?? []]);
}

/** The candidate nearest `from`, or null when there are no candidates. */
export function nearestAngle(candidates: number[], from: number): number | null {
  let best: number | null = null;
  let bestGap = Infinity;
  for (const c of candidates) {
    const g = angleGap(c, from);
    if (g < bestGap) { bestGap = g; best = c; }
  }
  return best;
}

/** Snap in the selected part's local clock, using its first copy when repeated. */
export function finSnapAngles(tree: RocketTree, id: string, from: number): { inline: number; between: number | null } | null {
  const frames = [resolveTransitionRadii(tree).components];
  const budget = warningBudget(() => 0);
  while (frames.length) {
    const { members, offAxis } = collectSharedAxisFrame(frames.pop()!, budget.compare);
    if (budget.limited) return null;
    const selected = members.find(({ node }) => node.id === id);
    if (!selected) {
      for (const node of offAxis) frames.push(node.children ?? []);
      continue;
    }
    // A selected assembly's own fins turn with its angleOffset, so they are never a target for it (they would move with
    // every click). Other parts in the shared frame still snap to them.
    const own = new Set<ComponentNode>();
    const mark = (ns: ComponentNode[]) => { for (const n of ns) { own.add(n); mark(n.children ?? []); } };
    mark(selected.node.children ?? []);
    const eligible = members.filter(({ node, parent }) => !own.has(node) && isFinSet(node, parent));
    const clocks = eligible.map(({ node, roll }) => ({ count: finCountOf(node), rotation: roll - selected.roll + num(node, 'rotation', 0) }));
    const fins = anglesForFins(clocks);
    const inline = nearestAngle(fins, from);
    const tubes = eligible.flatMap(({ node, parent }, i) => {
      if (node.type !== 'tubefinset') return [];
      const bodyRadius = mountRadiusOf(parent);
      const radius = tubeFinRadius(node, bodyRadius);
      return anglesForFins([clocks[i]!]).map(angle => ({ angle, radius, distance: bodyRadius + radius }));
    });
    const seatRadius = mountRadiusOf(selected.parent);
    const gaps = clearMidpoints(fins).filter(mid => !tubes.some(tube =>
      !budget.compare() || railHitsCircle(seatRadius, angleGap(mid, tube.angle), tube)));
    return inline === null || budget.limited ? null : { inline, between: nearestAngle(gaps, from) };
  }
  return null;
}

/**
 * How close counts as "in line with".
 *
 * 10° is a judgement, not a derivation, and it is stated wherever it shows: on
 * a 54 mm airframe it is about 5 mm of arc, which is the order of a 1010 rail's
 * slot — close enough that a fin there fouls the rail, far enough that it does
 * not fire on a shroud someone deliberately put a third of the way round. The
 * warning names the actual separation so the reader can judge it themselves.
 */
export const IN_LINE_TOLERANCE = (10 * Math.PI) / 180;

const angle = (rad: number, units: UnitSelection): string => {
  const unit = units.angle;
  return `${fmtSi('angle', unit, reducePi(rad), unit === '°' ? 1 : 3)}${unit === '°' ? '' : ' '}${unit}`;
};

const nameOf = nameOr;

/**
 * Design-time interference around the rail.
 *
 * Two distinct errors, both of which stop a rocket going on the pad:
 *
 *  1. Something shares a rail button's clock angle. The rail occupies that line
 *     for the whole length of the rocket, so a fin, lug, shroud or bump there
 *     collides with it on the way up the rail.
 *  2. Two rail buttons on the same airframe at DIFFERENT angles. One rail is a
 *     straight line; buttons that do not share a clock angle cannot both engage
 *     it. (Two buttons at the SAME angle is the normal build, and OpenRocket
 *     also expresses that as one component with `instanceCount` 2 — collinear
 *     by construction, which is why this only fires on separate nodes.)
 *
 * Returns plain sentences, ready for the same warning strip the kernel's own
 * warnings use.
 */
export function railInterferenceWarnings(tree: RocketTree, units: UnitSelection = INITIAL_UNITS): string[] {
  return railInterferenceFindings(tree, units).map(f => f.text);
}

/**
 * One rail-line finding with the parts it names (D7 §5, R08): the Design
 * view attaches it to those parts, with a way to select them, instead of
 * burying a mechanical fit problem among aerodynamic footnotes.
 */
export interface RailFinding {
  type: NoteType;
  text: string;
  /** The parts the sentence names, button first; ids as in the tree. */
  parts: { id: string; name: string }[];
}

function warningBudget(count: () => number, sentenceReserve = 512) {
  let comparisons = 0, characters = 0, limited = false;
  return {
    get limited() { return limited; },
    compare: () => {
      if (++comparisons > 100_000 || count() >= 1000) limited = true;
      return !limited;
    },
    report: (...names: string[]) => {
      characters += sentenceReserve + names.reduce((sum, name) => sum + name.length, 0);
      if (characters > 1024 * 1024 - 1024) limited = true;
      return !limited;
    },
  };
}

function railHitsCircle(start: number, gap: number, { distance, radius }: { distance: number; radius: number }): boolean {
  const along = distance * Math.cos(gap);
  const across = distance * Math.sin(gap);
  return distance + radius > start
    && Math.hypot(Math.max(0, start - along), across) <= radius + RADIAL_TOLERANCE_M;
}

export function railInterferenceFindings(tree: RocketTree, units: UnitSelection = INITIAL_UNITS): RailFinding[] {
  const deg = (rad: number) => angle(rad, units);
  tree = resolveTransitionRadii(tree);
  const out: RailFinding[] = [];
  const byText = new Map<string, { finding: RailFinding; ids: Set<string> }>();
  const budget = warningBudget(() => out.length);
  const addFinding = (finding: RailFinding) => {
    let entry = byText.get(finding.text);
    if (!entry) {
      entry = { finding: { ...finding, parts: [] }, ids: new Set() };
      byText.set(finding.text, entry);
      out.push(entry.finding);
    }
    for (const part of finding.parts) {
      if (entry.ids.has(part.id)) continue;
      entry.ids.add(part.id);
      entry.finding.parts.push(part);
    }
  };
  // ASSEMBLIES BELONG HERE, and they are the biggest things on the list. A pod
  // set or a parallel booster hangs off the airframe at its own `angleOffset`
  // in the PARENT's frame — collectSharedAxisFrame pushes the assembly NODE into
  // `members` for exactly that reason — but until v0.104 the classifier below
  // tested railbutton, then isFinSet, then this set, so an assembly matched
  // none of the three and was dropped. With the app's own defaults that is a
  // silent miss on the worst case there is: `defaultParams('parallelstage')`
  // gives instanceCount 2 / angleOffset 0 and `defaultParams('railbutton')`
  // gives angleOffset π, so the SECOND strap-on sits exactly on the rail line
  // for the full length of the airframe — a rocket that cannot go on the rail —
  // while the same function warned about a 4 mm launch lug in the same place.
  const SURFACE = new Set(['launchlug', 'fairing', 'protuberance', 'podset', 'parallelstage']);
  // Fallback names, the same courtesy WAKE_SOURCE_NAME does below: an unnamed
  // part appears in quotes inside the sentence, and `podset` is not a word the
  // app shows anywhere (DISPLAY_NAME calls it "Pod set"). Kept local rather
  // than imported from schema.ts so this module stays free of the editor
  // tables, which is why WAKE_SOURCE_NAME is local too.
  const SURFACE_NAME: Record<string, string> = lookupTable({
    launchlug: 'Launch lug',
    fairing: 'Camera shroud',
    protuberance: 'Protuberance',
    podset: 'Pod set',
    parallelstage: 'Booster',
  });

  interface RailButton { angle: number; name: string; id: string; radius: number }
  interface RailFin { angle: number; owner: string; id: string; reach: number }

  const checkFrame = (roots: ComponentNode[]) => {
    if (budget.limited) return;
    const frame = {
      buttons: [] as RailButton[],
      fins: [] as RailFin[],
      others: [] as { angle: number; name: string; id: string; halfAngle: number;
        section?: { top: number; halfWidth: number }; body?: { distance: number; radius: number }; assembly?: boolean }[],
    };
    const { members, offAxis } = collectSharedAxisFrame(roots, budget.compare);
    if (budget.limited) return;
    for (const { node: n, parent, roll, centeredAssembly } of members) {
      if (centeredAssembly || !hasSurfaceSize(n) || (isRasaeroHardware(n) && numOpt(n, 'angleOffset') === undefined)) continue;
      const radius = mountRadiusOf(parent);
      if (n.type === 'railbutton') {
        frame.buttons.push({ angle: reducePi(roll + num(n, 'angleOffset', 0)), name: nameOf(n, 'Rail button'),
          id: n.id ?? '', radius });
      } else {
        const reach = finReach(n, parent, radius);
        if (reach !== null && n.type === 'tubefinset') {
          const tubeRadius = tubeFinRadius(n, radius);
          for (const angle of anglesForFins([{ count: finCountOf(n), rotation: roll + num(n, 'rotation', 0) }])) {
            if (!budget.compare()) return;
            frame.others.push({ angle, name: nameOf(n, 'Tube fins'), id: n.id ?? '', halfAngle: 0,
              body: { radius: tubeRadius, distance: radius + tubeRadius } });
          }
        } else if (reach !== null) {
          const c = finCountOf(n);
          const rot = roll + num(n, 'rotation', 0);
          for (let i = 0; i < c; i++) {
            if (!budget.compare()) return;
            frame.fins.push({ angle: reducePi(rot + (2 * Math.PI * i) / c), owner: nameOf(n, 'Fins'), id: n.id ?? '', reach });
          }
        } else if (SURFACE.has(n.type as string)) {
          const assembly = isAssembly(n.type);
          const distance = assembly ? resolveAssemblyRadius(n, radius) : 0;
          const lugRadius = n.type === 'launchlug' ? kernelNum(n, 'outerRadius') : 0;
          const body = assembly ? { distance: Math.abs(distance), radius: assemblyBoundingRadius(n) }
            : lugRadius > 0 ? { distance: radius + lugRadius, radius: lugRadius } : undefined;
          if (body && body.radius <= 0) continue;
          const base = roll + num(n, 'angleOffset', 0) + (distance < 0 ? Math.PI : 0);
          const c = assembly ? assemblyInstanceCount(n) : 1;
          let halfAngle = 0;
          let section: { top: number; halfWidth: number } | undefined;
          const fairing = n.type === 'fairing';
          if (radius > 0 && (fairing || (n.type as string) === 'protuberance')) {
            const conformal = fairing && isConformal(n);
            const width = kernelNum(n, 'width');
            const halfWidth = fairing ? shroudHalfWidth(radius, width, conformal) : width / 2;
            halfAngle = conformal ? Math.asin(halfWidth / radius) : Math.atan2(halfWidth, radius);
            section = { top: radius + kernelNum(n, 'height'), halfWidth };
          }
          for (let i = 0; i < c; i++) {
            if (!budget.compare()) return;
            frame.others.push({
              angle: reducePi(base + (2 * Math.PI * i) / c),
              name: nameOf(n, SURFACE_NAME[n.type as string] ?? n.type),
              id: n.id ?? '',
              halfAngle,
              section,
              body,
              assembly,
            });
          }
        }
      }
    }

    // The button's name is QUOTED, like every other name in these sentences
    // (AUDIT row 238). Bare at the front, it was read as a kernel token:
    // formatWarningText strips a leading `[Warning.X]` and puts that key's
    // label in its place, so a rail button a .ork named
    // `[Warning.NO_RECOVERY_DEVICE]` read "No recovery device — the rocket
    // comes down ballistic — at 0° is in line with …", and one named "[cam]"
    // lost its name.
    for (const b of frame.buttons) {
      for (const f of frame.fins) {
        if (!budget.compare()) return;
        if (f.reach < b.radius - RADIAL_TOLERANCE_M) continue;
        const g = angleGap(b.angle, f.angle);
        if (g <= IN_LINE_TOLERANCE && budget.report(b.name, f.owner)) {
          addFinding({ type: 'rail-fin-inline', text: `“${noteField(b.name)}” at ${deg(b.angle)} is in line with a fin of “${noteField(f.owner)}” (${deg(g)} apart) — the rail runs down that line, so the fin fouls it. Move one of them.`,
            parts: [{ id: b.id, name: b.name }, { id: f.id, name: f.owner }] });
        }
      }
      for (const o of frame.others) {
        if (!budget.compare()) return;
        const g = angleGap(b.angle, o.angle);
        const inline = g <= IN_LINE_TOLERANCE;
        if (o.body && (o.body.distance + o.body.radius <= b.radius
          || (!inline || !o.assembly) && !railHitsCircle(b.radius, g, o.body))) continue;
        if (o.body || inline || g <= o.halfAngle) {
          if (!inline && o.section) {
            // Beyond the rail's in-line allowance, the ray must reach the button radius.
            const { top, halfWidth } = o.section;
            const reach = Math.min(top / Math.cos(g), halfWidth / Math.sin(g));
            if (reach < b.radius - RADIAL_TOLERANCE_M) continue;
          }
          if (!budget.report(b.name, o.name)) return;
          const text = inline
            ? `“${noteField(b.name)}” at ${deg(b.angle)} is in line with “${noteField(o.name)}” (${deg(g)} apart) — both sit on the rail's line.`
            : `“${noteField(o.name)}” extends across the rail line of “${noteField(b.name)}” (${deg(g)} apart) — the part can foul the rail during launch.`;
          addFinding({ type: inline ? 'rail-part-inline' : 'rail-part-crossing', text,
            parts: [{ id: b.id, name: b.name }, { id: o.id, name: o.name }] });
        }
      }
    }
    // Compare the assembly's fins in the parent frame as well as checking its own rail buttons below.
    const checkAssemblyFins = (assembly: FrameMember, y: number, z: number, roll: number) => {
      const { node, parent } = assembly;
      const distance = resolveAssemblyRadius(node, mountRadiusOf(parent));
      const children = collectSharedAxisFrame(node.children ?? [], budget.compare).members;
      const count = assemblyInstanceCount(node);
      const base = roll + assembly.roll + num(node, 'angleOffset', 0);
      for (let i = 0; i < count; i++) {
        if (!budget.compare()) return;
        const turn = base + i * 2 * Math.PI / count;
        const cy = y + distance * Math.cos(turn);
        const cz = z + distance * Math.sin(turn);
        for (const child of children) {
          if (!budget.compare()) return;
          const fin = child.node;
          if (isAssembly(fin.type) && !child.centeredAssembly) {
            checkAssemblyFins(child, cy, cz, turn);
            continue;
          }
          if (!fin.type.endsWith('finset')) continue;
          const tube = fin.type === 'tubefinset';
          const seat = mountRadiusOf(child.parent);
          const tubeRadius = tube && isFinSet(fin, child.parent) ? tubeFinRadius(fin, seat) : 0;
          const span = tube ? null : finRadialSpan(fin, child.parent);
          if (!span && !tubeRadius) continue;
          const owner = nameOf(fin, tube ? 'Tube fins' : 'Fins');
          for (const direction of anglesForFins([{ count: finCountOf(fin), rotation: turn + child.roll + num(fin, 'rotation', 0) }])) {
            for (const button of frame.buttons) {
              if (!budget.compare()) return;
              let crosses: boolean;
              if (span) {
                const { root, tip } = span;
                const gap = direction - button.angle;
                const across = cz * Math.cos(button.angle) - cy * Math.sin(button.angle);
                const sine = Math.sin(gap);
                const along = cy * Math.cos(button.angle) + cz * Math.sin(button.angle);
                const cosine = Math.cos(gap);
                const crossing = -across / sine;
                crosses = Math.abs(sine) <= 1e-12
                  ? Math.abs(across) <= RADIAL_TOLERANCE_M && along + Math.max(root * cosine, tip * cosine) >= button.radius
                  : crossing >= root && crossing <= tip && along + crossing * cosine >= button.radius;
              } else {
                const y = cy + (seat + tubeRadius) * Math.cos(direction);
                const z = cz + (seat + tubeRadius) * Math.sin(direction);
                crosses = railHitsCircle(button.radius, angleGap(Math.atan2(z, y), button.angle),
                  { distance: Math.hypot(y, z), radius: tubeRadius });
              }
              if (!crosses) continue;
              if (!budget.report(button.name, owner)) return;
              addFinding({ type: 'rail-part-crossing',
                text: `“${noteField(owner)}” extends across the rail line of “${noteField(button.name)}” — the fin can foul the rail during launch.`,
                parts: [{ id: button.id, name: button.name }, { id: fin.id ?? '', name: owner }] });
            }
          }
        }
      }
    };
    if (frame.buttons.length) {
      for (const member of members) {
        if (offAxis.has(member.node)) checkAssemblyFins(member, 0, 0, 0);
        if (budget.limited) return;
      }
    }
    if (frame.buttons.length > 1) {
      const first = frame.buttons[0]!.angle;
      const odd = frame.buttons.find((b) => angleGap(b.angle, first) > 1e-6);
      if (odd) {
        if (!budget.compare()) return;
        if (!budget.report(frame.buttons[0]!.name, odd.name)) return;
        addFinding({ type: 'rail-buttons-misaligned', text: `Rail buttons on this airframe are at different angles (${deg(first)} and ${deg(odd.angle)}) — one rail is a straight line, so they cannot both engage it.`,
          parts: [{ id: frame.buttons[0]!.id, name: frame.buttons[0]!.name }, { id: odd.id, name: odd.name }] });
      }
    }
    for (const node of offAxis) checkFrame(node.children ?? []);
  };

  // ONE frame for the whole inline stack, all stages together. The rail is
  // engaged on the PAD, with every stage assembled — a booster's buttons and a
  // sustainer's fins really do share the rail's line at the only moment the
  // rail matters. (v0.088 cut per stage; that was over-cautious and also made
  // this check disagree with the snap buttons about what a frame is.)
  checkFrame(tree.components);

  // Two buttons at the same angle raise the same sentence twice; say it once.
  if (budget.limited) out.push({ type: 'RAIL_CHECK_INCOMPLETE', text: '[Warning.RAIL_CHECK_INCOMPLETE] Not all rail clearances were checked; a part may still foul the rail and prevent a clean launch. Check every rail button and fin for clearance before flying.', parts: [] });
  return out;
}

/**
 * Types whose wake is worth flagging: a bluff bump standing off the airframe.
 *
 * `launchlug` is in the rail check's SURFACE set and is deliberately NOT here.
 * A lug is a slender streamwise tube, not a bluff body, and the only thing the
 * corpus says about lug wakes is a different question entirely — that the
 * SECOND of two lugs is assumed to ride in the FIRST's wake
 * (docs/research/trf-aero-research-2026-08-25.md l. 162). Adding it would fire
 * on nearly every mid-power rocket for a wake nobody has claimed reaches a fin.
 */
const WAKE_SOURCES = new Set(['fairing', 'protuberance']);

/** Fallback names, so an unnamed part still reads as a thing in the sentence. */
const WAKE_SOURCE_NAME: Record<string, string> = lookupTable({
  fairing: 'Camera shroud',
  protuberance: 'Protuberance',
});

/**
 * How far downstream a bump is still treated as sitting in front of a fin,
 * measured in the bump's OWN height off the surface.
 *
 * A STATED GEOMETRIC CUTOFF, not a physics claim — there is no correlation in
 * this repo that survives at these gaps (see the note on wakeShadowWarnings).
 * 20 heights is chosen from the two ends it has to satisfy: a nose-mounted
 * camera 1.5 m ahead of the fin can must not speak (for the app's default
 * 20 mm shroud this cutoff is 400 mm), and the only quantitative wake
 * observation anywhere in the corpus — @Buckeye's rail button, CFD at M 0.3,
 * *"the wake closes about two diameters behind the button"* — argues the
 * structure is short-lived, so a generous cutoff would be claiming more than
 * anyone has measured. It is a judgement, and the sentence names the actual
 * gap in millimetres so a reader can apply their own.
 */
export const WAKE_REACH_HEIGHTS = 20;

/**
 * How far off a fin's line a bump still counts as standing IN FRONT of it.
 *
 * NOT `IN_LINE_TOLERANCE` on its own, and that is the whole point of this
 * function. The 10° above is derived from a 1010 rail's SLOT — a rail is a
 * line. A shroud is a body, and its own width covers more azimuth than 10° on
 * every airframe a camera is normally flown on: the half-angle it subtends,
 * asin(W / 2R), is 27.6° for the app's default 25 mm shroud on a 54 mm body,
 * 19.5° on 75 mm, 14.8° on 98 mm, and 56.4° for a 45 mm GoPro-class shroud on
 * a 54 mm body. A bare 10° window would stay silent on a shroud clocked 20°
 * off a fin while the shroud's own body physically covers that fin.
 *
 * So the window is the subtended half-angle (derived) PLUS the 10° — the same
 * judgement it always was, doing a different job here: an allowance for a wake
 * being wider than the body that sheds it, which every wake is.
 *
 * With no usable mount radius — an absent transition radius reads as 0 through
 * `mountRadiusOf`, as does a bump on something that is not airframe — the
 * derived term cannot be computed, so this falls back to the bare tolerance
 * rather than to asin(1) = 90°, which would fire on nearly every design.
 */
function wakeWindow(width: number, mountRadius: number): number {
  if (!(mountRadius > 0) || !(width > 0)) return IN_LINE_TOLERANCE;
  return Math.asin(Math.min(1, width / (2 * mountRadius))) + IN_LINE_TOLERANCE;
}

/** The nearest wake gap with a midpoint that still clears after display rounding. */
function wakeClearAdvice(angles: number[], window: number, from: number, unit: UnitSelection['angle']): string {
  let best: string | null = null;
  let bestGap = Infinity;
  let hasGap = false;
  for (const { midpoint, margin } of clearGaps(angles, window + 5e-13)) {
    hasGap = true;
    const gap = angleGap(midpoint, from);
    if (gap >= bestGap) continue;
    // Round exactly as shown in the warning and check the value the field will store.
    for (const digits of [0, 1, 2, 3, 4]) {
      const shown = fmtSi('angle', unit, midpoint, digits);
      if (angleGap(midpoint, uiToSi('angle', unit, Number(shown))) >= margin) continue;
      best = `${shown}${unit === '°' ? '' : ' '}${unit}`;
      bestGap = gap;
      break;
    }
  }
  if (best) return ` Set "Angle around body" to about ${best} to clear this check.`;
  return hasGap ? ' The clear gap is narrower than the displayed angle precision.' : ' No angle clears the wake check.';
}

/**
 * A camera shroud (or protuberance) standing in front of a fin.
 *
 * WHAT THE APP DOES TODAY. It charges that fin its full normal force, as if the
 * shroud were not there. `treeModel.engineTree` lowers a shroud to an
 * INDEPENDENT 1-fin kernel surface, and the kernel's
 * `BarrowmanCalculator.calculateComponentNonAxialForces` (patches/…/
 * BarrowmanCalculator.java ll. 363–390) computes every component's instance
 * forces in isolation and merges them — there is no cross-component term
 * anywhere in it. Measured on a 54 mm fixture with the app's default 80×25×20
 * shroud 220 mm ahead of a 3-fin set: cpWorst 0.623443963 m, cnaWorst
 * 10.160125562, CD at M 0.3 0.693915199 — the same to ~15 significant digits
 * (max spread 1 ULP) with the shroud clocked at 0, 30, 45, 60, 90 and 180°.
 * Shroud clocking is invisible to every number the app shows. This function
 * changes none of them; it says so out loud, which is this repo's rule for a
 * known limit.
 *
 * WHY NO SIZE IS QUOTED. The evidence that the wake reaches the fins at all is
 * one qualitative sentence from @Buckeye's CFD — the camera's periodic wake
 * shedding *"can interact with the fins downstream"* — with no fin-force delta,
 * no alpha sweep and no clocking variation behind it. The standard wake
 * correlations (Schlichting far-wake similarity; Silverstein & Katzoff, the one
 * DATCOM 4.4.1 uses) were both applied to this geometry and both disqualified:
 * every gap a camera rocket actually has sits at x/(Cd·H) = 12–28 against a
 * validity floor near 50, the two disagree threefold on wake width, and one
 * returns a NEGATIVE dynamic pressure for an ordinary box shroud at a 100 mm
 * gap. Publishing a number off those would be inventing a calibration.
 *
 * WHY THE SENTENCE CLAIMS NO NET BIAS. This one term moves CP forward, and that
 * is worth saying. What it must NOT say is that the app's margin is therefore
 * optimistic overall: @Buckeye's own CFD puts Barrowman CP up to 2.3 calibers
 * TOO FAR FORWARD of his measurements, an order of magnitude the other way.
 * Both facts belong to the reader; the user guide carries the second.
 *
 * The app's own "▲ on a fin" snap button puts a shroud exactly here on purpose,
 * because that is where a camera gets the fin in shot. This is a stated
 * modelling limit on a reasonable build, not a mistake by the user, and the
 * sentence is worded that way.
 */
export function wakeShadowWarnings(tree: RocketTree, units: UnitSelection = INITIAL_UNITS): string[] {
  return wakeShadowFindings(tree, units).map(finding => finding.text);
}

export function wakeShadowFindings(tree: RocketTree, units: UnitSelection = INITIAL_UNITS): { type: NoteType; text: string }[] {
  const deg = (rad: number) => angle(rad, units);
  tree = resolveTransitionRadii(tree);
  const out: { type: NoteType; text: string }[] = [];
  const seen = new Set<string>();
  const budget = warningBudget(() => out.length, 1024);
  // Stations in the rocket frame, WHOLE STACK — the same frame the rail check
  // chose, and the only frame in which "upstream of" means anything during
  // boost, when every stage is still attached and the margin matters.
  const stations = absoluteStations(tree);

  interface Source { node: ComponentNode; roll: number; name: string; angle: number; height: number; window: number; end: number }
  interface Downstream { owner: string; leading: number; angles: number[] }

  const checkFrame = (roots: ComponentNode[]) => {
    if (budget.limited) return;
    const { members, offAxis } = collectSharedAxisFrame(roots, budget.compare);
    if (budget.limited) return;
    const sources: Source[] = [];
    const downstream: Downstream[] = [];

    for (const { node: n, parent, roll } of members) {
      if (!hasSurfaceSize(n)) continue;
      const st = n.id ? stations.get(n.id) : undefined;
      if (!st) continue;
      if (WAKE_SOURCES.has(n.type as string)) {
        if (isRasaeroHardware(n) && st.parent) {
          // A new position reference can preserve the importer's assumed station.
          const parentStation = st.parent.id ? stations.get(st.parent.id) : undefined;
          const parentLength = axialLength(st.parent);
          const length = axialLength(n);
          const assumedStart = startFromPosition({ method: 'middle', offset: 0 }, length, parentLength);
          const pos = positionOf(n);
          const localStart = parentStation ? st.start - parentStation.start
            : pos.method === 'absolute' ? undefined : startFromPosition(pos, length, parentLength);
          if (localStart !== undefined && Math.abs(localStart - assumedStart) <= 1e-9) continue;
        }
        const height = kernelNum(n, 'height');
        const width = kernelNum(n, 'width');
        // No height off the surface, no bluff wake to reason about — and the
        // cutoff below is measured in heights, so it has nothing to divide by.
        if (!(height > 0)) continue;
        sources.push({
          node: n, roll,
          name: nameOf(n, WAKE_SOURCE_NAME[n.type as string] ?? (n.type as string)),
          angle: reducePi(roll + num(n, 'angleOffset', 0)),
          height,
          window: wakeWindow(width, mountRadiusOf(st.parent)),
          end: st.end,
        });
      } else if (isFinSet(n, parent) && n.type !== 'tubefinset') {
        // Tube fins are excluded deliberately. `finAnglesAmong` happily returns
        // 6 instances for a tube fin ring, but a ring of tubes is a duct, not a
        // plate standing in a wake, and nothing in the corpus bears on what a
        // bump upstream of one does. Silence is the honest answer there.
        const angles = anglesForFins([{ count: finCountOf(n), rotation: roll + num(n, 'rotation', 0) }]);
        downstream.push({ owner: nameOf(n, 'Fins'), leading: st.start, angles });
      }
    }

    const adviceByPart = new Map<ComponentNode, { angles: number[]; rotation?: string }>();
    const warnings: { s: Source; f: Downstream; gap: number; nearest: number }[] = [];
    for (const s of sources) {
      if (budget.limited) break;
      const advice = adviceByPart.get(s.node) ?? { angles: [] };
      adviceByPart.set(s.node, advice);
      for (const f of downstream) {
        if (!budget.compare()) break;
        // A wake needs somewhere downstream to go: the bump's AFT end has to be
        // strictly forward of the fin's leading edge. That is all this
        // condition is — it is NOT a claim about what the physics does when the
        // two overlap axially. (Measured: cpWorst reverts to the fins-only
        // value once the shroud's own CP is aft of it, with NO overlap at all,
        // because `getWorstCP` is a 360-step roll sweep that then picks the
        // plane where the shroud is edge-on. That reversion is an artefact of
        // the sweep, not of overlap; it is spelled out because reading it as an
        // overlap effect is the easy mistake and it has been made once already.)
        const gap = f.leading - s.end;
        if (!(gap > 0)) continue;
        if (gap > WAKE_REACH_HEIGHTS * s.height) continue;
        // Report the NEAREST instance of the set, once. A 6-fin set can put two
        // instances inside the window at different separations, which would
        // otherwise be two sentences about one piece of geometry.
        let nearest = Infinity;
        for (const a of f.angles) {
          nearest = Math.min(nearest, angleGap(s.angle, a));
          advice.angles.push(reducePi(a - s.roll));
        }
        if (!(nearest <= s.window)) continue;
        if (!budget.report(s.name, f.owner)) break;
        warnings.push({ s, f, gap, nearest });
      }
    }
    for (const { s, f, gap, nearest } of warnings) {
      if (out.length >= 1000 && !budget.compare()) break;
      // Use the gaps between fins this wake can reach, in the part's local
      // clock. Include every centered copy of the part.
      const advice = adviceByPart.get(s.node)!;
      if (!budget.limited && advice.rotation === undefined) {
        advice.rotation = wakeClearAdvice(advice.angles, s.window, num(s.node, 'angleOffset', 0), units.angle);
      }
      const rotation = advice.rotation ?? '';
      const gapText = noticeQuantity('length', gap, units);
      const heights = Number((gap / s.height).toFixed(1));
      // The name is QUOTED, as the rail sentences' are since AUDIT row 238:
      // `stripBrackets` (simWarnings.ts) strips a LEADING bracketed token from
      // every warning string, so a part someone called "[cam]" would lose its
      // name if the sentence opened with it bare.
      const text = (
        `“${noteField(s.name)}” at ${deg(s.angle)} sits ${gapText} ahead of a fin of “${noteField(f.owner)}” — `
        + `${heights} times its own height upstream, ${deg(nearest)} off that fin's line. `
        + 'The wake it sheds is not modelled: that fin is flown at full free-stream dynamic '
        + 'pressure, so the CP shown is computed as if the shroud were not there. On its own '
        + 'that term moves CP forward, toward less margin — but nothing in hobby software '
        + `models it and no measurement sizes it.${rotation}`
      );
      if (!seen.has(text)) { seen.add(text); out.push({ type: 'shroud-wake', text }); }
    }

    for (const node of offAxis) checkFrame(node.children ?? []);
  };

  checkFrame(tree.components);

  // Two identical bumps (a pair of cable tunnels, say) raise one sentence.
  if (budget.limited) out.push({ type: 'WAKE_CHECK_INCOMPLETE', text: '[Warning.WAKE_CHECK_INCOMPLETE] Not all shroud wakes were checked; a fin may still be in a shroud wake. Check shroud and fin positions before flying.' });
  return out;
}
