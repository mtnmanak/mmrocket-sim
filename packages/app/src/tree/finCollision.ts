import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { finCoordinateProblem, finOutlineIntersection, finOutlinesMeet, kernelFinPoints } from './finOutline.js';
import { finOnMount, flatMount } from './finRoot.js';
import { KERNEL_DEFAULT_FIN_POINTS, kernelNum } from './kernelDefaults.js';
import { axialLength, positionOf, startFromPosition } from './position.js';
import { enclosesArea } from './polygon.js';
import { applyFieldLimit, fieldLimit } from './schema.js';
import { finPlanformPoints } from './finPlanform.js';
import { tubeFinRadius, tubeFinWall } from './tubefins.js';
import { num } from './nodeNum.js';

export interface FinComparisonBudget {
  comparisons: number;
  limit: number;
}

/** Clip at a straight boundary, keeping points on the boundary. */
function clipOutline(points: [number, number][], distance: (p: [number, number]) => number): [number, number][] {
  const clipped: [number, number][] = [];
  let previous = points.at(-1);
  for (const point of points) {
    const delta = distance(point);
    if (previous) {
      const priorDelta = distance(previous);
      if ((priorDelta < 0 && delta > 0) || (priorDelta > 0 && delta < 0)) {
        const f = priorDelta / (priorDelta - delta);
        clipped.push([previous[0] + (point[0] - previous[0]) * f, previous[1] + (point[1] - previous[1]) * f]);
      }
    }
    if (delta >= 0) clipped.push(point);
    previous = point;
  }
  return clipped;
}

export function finCantStock(node: ComponentNode) {
  const cant = Math.min(Math.PI / 12, Math.abs(num(node, 'cant', 0)));
  const halfThickness = applyFieldLimit(fieldLimit(node.type, 'thickness')!, kernelNum(node, 'thickness')) / 2;
  return { cos: Math.cos(cant), sin: Math.sin(cant), halfThickness };
}

/** A convex patch of stock projected onto the tube's cross-section. */
function meetsAnnulus(loop: [number, number][], inner: number, outer: number): boolean {
  if (!loop.length || !loop.some(([x, y]) => Math.hypot(x, y) >= inner)) return false;
  let positive = false, negative = false;
  let previous = loop.at(-1)!;
  for (const point of loop) {
    const [x, y] = previous;
    const dx = point[0] - x, dy = point[1] - y;
    const lengthSquared = dx * dx + dy * dy;
    const f = lengthSquared > 0 ? Math.max(0, Math.min(1, -(x * dx + y * dy) / lengthSquared)) : 0;
    if (Math.hypot(x + f * dx, y + f * dy) <= outer) return true;
    const cross = x * dy - y * dx;
    positive ||= cross > 0;
    negative ||= cross < 0;
    previous = point;
  }
  // If the origin is inside the patch, its closest distance is zero.
  return positive !== negative;
}

/**
 * Sibling planforms in one parent frame, shared by import and Align fins.
 * Only constant-radius body tubes, parent-relative positions and valid single
 * lobes are sound here. Undefined means keep the caller's old span decision;
 * budget.comparisons > budget.limit distinguishes work exhaustion.
 */
export function finCollisionFor(_tree: RocketTree, parent: ComponentNode) {
  const length = axialLength(parent);
  const radius = kernelNum(parent, 'outerRadius');
  const mount = flatMount(radius, length);
  const outlines = new Map<ComponentNode, [number, number][] | undefined>();
  const rectangle = (start: number, end: number, low: number, high: number): [number, number][] =>
    [[start, low], [end, low], [end, high], [start, high]];
  const buildOutline = (node: ComponentNode, budget: FinComparisonBudget): [number, number][] | undefined => {
    const dimensions = node.type === 'tubefinset' ? ['length', 'outerRadius']
      : ['rootChord', 'tipChord', 'sweep', 'height'];
    if (dimensions.some(key => node[key] !== undefined && !Number.isFinite(node[key]))) return undefined;
    if (dimensions.some(key => key !== 'sweep' && kernelNum(node, key) < 0)) return undefined;
    const position = positionOf(node);
    // Import de-collision precedes resolveAbsolutePositions and base extensions;
    // Auto-align also receives unresolved absolute positions. Do not guess.
    if (!['top', 'middle', 'bottom'].includes(position.method) || !Number.isFinite(position.offset)) return undefined;
    const start = startFromPosition(position, axialLength(node), length);
    if (!Number.isFinite(start)) return undefined;
    let placed: [number, number][];
    if (node.type === 'tubefinset') {
      const height = 2 * tubeFinRadius(node, radius);
      const end = start + axialLength(node);
      placed = rectangle(start, end, radius, radius + height);
    } else {
      let points: [number, number][] | null;
      if (node.type === 'freeformfinset') {
        const raw = node['points'];
        // Missing points fly a kernel default, not a known explicit outline.
        if (!Array.isArray(raw) || raw.some(p => !Array.isArray(p))) return undefined;
        points = (raw as [number, number][]).map(([x, y]) => [x, y]);
        if (finCoordinateProblem(points)) return undefined;
        // The importer writes this fallback explicitly for absent/bad points.
        // Conservatively exclude matching outlines too: provenance is unknown.
        if (points.length === KERNEL_DEFAULT_FIN_POINTS.length && KERNEL_DEFAULT_FIN_POINTS.every(
          ([x, y], i) => x === points![i]![0] && y === points![i]![1])) return undefined;
        // Interior surface contacts or buried points can split the fin into
        // lobes or leave an empty run along the body. Keep the old span rule.
        if (points.slice(1, -1).some(([, y]) => y <= 1e-9)) return undefined;
        const normalized = kernelFinPoints(points);
        if (normalized.some(([x, y], i) => x !== points![i]![0] || y !== points![i]![1])) return undefined;
      } else {
        if (node.type !== 'trapezoidfinset' && node.type !== 'ellipticalfinset') return undefined;
        points = finPlanformPoints(node);
        if (!points) return undefined;
        // Mesh contours drop a closing point within 0.1 micrometres of the
        // first. Seating needs the user's exact trailing ROOT endpoint:
        // without it a zero-root-chord fin's trailing tip becomes the root.
        const rootEnd: [number, number] = [kernelNum(node, 'rootChord'), 0];
        const last = points.at(-1)!;
        if (last[0] !== rootEnd[0] || last[1] !== rootEnd[1]) points.push([...rootEnd]);
        // A zero tip chord (a triangle) comes back with its tip twice; the
        // repeated vertex makes a zero-length edge that the self-intersection
        // check reads as a crossing. Drop exact consecutive repeats.
        points = points.filter((p, i) => i === 0 || p[0] !== points![i - 1]![0] || p[1] !== points![i - 1]![1]);
      }
      if (finCoordinateProblem(points) || points[0]![0] !== 0 || points[0]![1] !== 0
        || points.at(-1)![1] !== 0) return undefined;
      // Validation is quadratic too. Reserve it before inspecting edge pairs.
      budget.comparisons += points.length * points.length;
      if (budget.comparisons > budget.limit) return undefined;
      if (finOutlineIntersection(points)) return undefined;
      const seated = finOnMount(points, start, mount);
      if (seated.lobes.length !== 1) return undefined;
      placed = seated.lobes[0]!.map(([x, y]) => [start + x, y + seated.r0]);
    }
    if (!enclosesArea(placed)) return undefined;
    return placed;
  };
  const outline = (node: ComponentNode, budget: FinComparisonBudget) => {
    if (outlines.has(node)) return outlines.get(node);
    const placed = buildOutline(node, budget);
    // An unsupported shape stays unsupported. A budget refusal depends on
    // this call's available work and must never enter the cache.
    if (budget.comparisons <= budget.limit) outlines.set(node, placed);
    return placed;
  };
  return (a: ComponentNode, b: ComponentNode, budget: FinComparisonBudget): boolean | undefined => {
    if (parent.type !== 'bodytube' || (parent['outerRadius'] !== undefined && !Number.isFinite(parent['outerRadius']))
      || (parent['length'] !== undefined && !Number.isFinite(parent['length']))
      || !Number.isFinite(radius) || radius < 0
      || !Number.isFinite(length) || length <= 0) return undefined;
    if (++budget.comparisons > budget.limit) return undefined;
    const first = outline(a, budget);
    if (budget.comparisons > budget.limit) return undefined;
    const second = outline(b, budget);
    if (!first || !second) return undefined;
    const meet = (left: [number, number][], right: [number, number][]) => {
      // Reserve the worst case, including area and containment walks.
      budget.comparisons += left.length * right.length + 2 * (left.length + right.length);
      return budget.comparisons > budget.limit ? undefined : finOutlinesMeet(left, right);
    };
    if ((a.type === 'tubefinset') === (b.type === 'tubefinset')) return meet(first, second);
    const [tube, tubeOutline, plate, plateOutline] = a.type === 'tubefinset'
      ? [a, first, b, second] as const : [b, second, a, first] as const;
    const tubeRadius = tubeFinRadius(tube, radius);
    const parentWall = parent['filled'] === true ? radius : kernelNum(parent, 'thickness');
    const boreRadius = tubeRadius - tubeFinWall(tube, tubeRadius, parentWall);
    const { cos, sin, halfThickness } = finCantStock(plate);
    const [start, low] = tubeOutline[0]!;
    const [end, high] = tubeOutline[2]!;
    const centre = low + tubeRadius;
    if (sin === 0) {
      if (boreRadius <= halfThickness) return meet(tubeOutline, plateOutline);
      const boreHeight = Math.sqrt((boreRadius - halfThickness) * (boreRadius + halfThickness));
      const near = meet(rectangle(start, end, low, centre - boreHeight), plateOutline);
      return near === false ? meet(rectangle(start, end, centre + boreHeight, high), plateOutline) : near;
    }

    // Clip canted stock to the axial tube ends, then test it in the tube's
    // cross-section. The two coordinates used in each distance describe one
    // point on the stock, including a possible closest point along an edge.
    const chord = axialLength(plate);
    const pivot = startFromPosition(positionOf(plate), chord, length) + chord / 2;
    const fore = start - pivot, aft = end - pivot;
    budget.comparisons += 36 * plateOutline.length;
    if (budget.comparisons > budget.limit) return undefined;
    let [x0, y0] = plateOutline.at(-1)!;
    for (const [x1, y1] of plateOutline) {
      const xAt = (f: number) => x0 - pivot + f * (x1 - x0);
      const axial = ([f, z]: [number, number]) => xAt(f) * cos - z * sin;
      const stock = rectangle(0, 1, -halfThickness, halfThickness);
      const clipped = clipOutline(clipOutline(stock, p => axial(p) - fore), p => aft - axial(p));
      const projection = clipped.map(([f, z]): [number, number] =>
        [xAt(f) * sin + z * cos, y0 - centre + f * (y1 - y0)]);
      if (meetsAnnulus(projection, boreRadius, tubeRadius)) return true;
      x0 = x1;
      y0 = y1;
    }

    // At a fixed radial height, projection endpoints come from outline edges
    // or where a thickness face meets one of the two axial cuts. Each such
    // cut edge is a radial segment. If it reaches the wall without an outline
    // edge touching it, it must cross the outer circle. Also test one point
    // on that circle for the case where stock contains the entire annulus.
    const insidePlate = (x: number, y: number) => {
      let inside = false;
      let [px, py] = plateOutline.at(-1)!;
      for (const [qx, qy] of plateOutline) {
        if ((py > y) !== (qy > y) && x < px + (qx - px) * (y - py) / (qy - py)) inside = !inside;
        px = qx;
        py = qy;
      }
      return inside;
    };
    for (const [axial, z] of [[fore, -halfThickness], [aft, halfThickness]] as const) {
      const x = (axial + z * sin) / cos;
      const t = x * sin + z * cos;
      if (Math.abs(t) > tubeRadius) continue;
      const radial = Math.sqrt((tubeRadius - t) * (tubeRadius + t));
      if (insidePlate(pivot + x, centre - radial) || insidePlate(pivot + x, centre + radial)) return true;
    }
    const atZero = Math.max(fore, -halfThickness / sin);
    return atZero <= Math.min(aft, halfThickness / sin) && insidePlate(pivot + atZero * cos, high);
  };
}
