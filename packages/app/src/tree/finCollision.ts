import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { finCoordinateProblem, finOutlineIntersection, finOutlinesMeet, kernelFinPoints } from './finOutline.js';
import { finOnMount, flatMount } from './finRoot.js';
import { KERNEL_DEFAULT_FIN_POINTS, kernelNum } from './kernelDefaults.js';
import { axialLength, positionOf, startFromPosition } from './position.js';
import { enclosesArea } from './polygon.js';
import { applyFieldLimit, fieldLimit } from './schema.js';
import { finPlanformPoints } from './solidMesh.js';
import { tubeFinRadius, tubeFinWall } from './tubefins.js';
import { num } from './nodeNum.js';

export interface FinComparisonBudget {
  comparisons: number;
  limit: number;
}

/** Clip a planform at one axial or radial bound, keeping points on the bound. */
function clipOutline(points: [number, number][], axis: 0 | 1, bound: number, side: 1 | -1): [number, number][] {
  const clipped: [number, number][] = [];
  let previous = points.at(-1);
  for (const point of points) {
    const delta = side * (point[axis] - bound);
    if (previous) {
      const priorDelta = side * (previous[axis] - bound);
      if ((priorDelta < 0 && delta > 0) || (priorDelta > 0 && delta < 0)) {
        const across = (axis === 0 ? 1 : 0);
        const value = previous[across] + (point[across] - previous[across]) * priorDelta / (priorDelta - delta);
        clipped.push(axis === 0 ? [bound, value] : [value, bound]);
      }
    }
    if (delta >= 0) clipped.push(point);
    previous = point;
  }
  return clipped;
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
    // RockSim checks collisions before sanitising. Use the same field limit;
    // kernelNum already uses the starting thickness for non-finite values.
    const halfThickness = applyFieldLimit(fieldLimit(plate.type, 'thickness')!, kernelNum(plate, 'thickness')) / 2;
    const [start, low] = tubeOutline[0]!;
    const [end, high] = tubeOutline[2]!;
    const cant = Math.min(Math.PI / 12, Math.abs(num(plate, 'cant', 0)));
    const centre = low + tubeRadius;
    if (cant === 0) {
      if (boreRadius <= halfThickness) return meet(tubeOutline, plateOutline);
      const boreHeight = Math.sqrt((boreRadius - halfThickness) * (boreRadius + halfThickness));
      const near = meet(rectangle(start, end, low, centre - boreHeight), plateOutline);
      return near === false ? meet(rectangle(start, end, centre + boreHeight, high), plateOutline) : near;
    }

    // Use the mesh's cant about the root mid-chord. Invert both tube ends
    // for both stock faces. Between those stations each edge of the available
    // stock has a linear tangential coordinate, so the maximum distance from
    // the bore axis is at a clipped vertex. Keep the outer radial bounds of
    // the existing planform check.
    const cos = Math.cos(cant);
    const sin = Math.sin(cant);
    const chord = axialLength(plate);
    const pivot = startFromPosition(positionOf(plate), chord, length) + chord / 2;
    const axialReach = halfThickness * sin;
    const cuts = [start - axialReach, start + axialReach, end - axialReach, end + axialReach]
      .map(x => pivot + (x - pivot) / cos).sort((a, b) => a - b);
    if (boreRadius <= 0) return meet(rectangle(cuts[0]!, cuts[3]!, low, high), plateOutline);
    // Each clip grows its input by at most half. Reserve both radial passes
    // and three axial slabs, each with two clipping passes and a vertex walk.
    budget.comparisons += 36 * plateOutline.length;
    if (budget.comparisons > budget.limit) return undefined;
    const withinHeight = clipOutline(clipOutline(plateOutline, 1, low, 1), 1, high, -1);
    // Contact needs stock that reaches the bore AND stock no farther than
    // the tube's outer radius: a slab's stock is connected, so together they
    // put stock in the wall. The nearest point is bounded below by the
    // nearest radial and tangential offsets taken separately; both ranges are
    // set at vertices, because each stock face's tangential coordinate rises
    // with the axial one. The bound can only admit contact, never miss it, so
    // stock wholly beside the tube no longer counts (W3F r3).
    const nearest = (lo: number, hi: number) => lo <= 0 && hi >= 0 ? 0 : Math.min(Math.abs(lo), Math.abs(hi));
    for (let i = 0; i < cuts.length - 1; i++) {
      const slab = clipOutline(clipOutline(withinHeight, 0, cuts[i]!, 1), 0, cuts[i + 1]!, -1);
      let reachesBore = false;
      let radialLow = Infinity, radialHigh = -Infinity, tangentialLow = Infinity, tangentialHigh = -Infinity;
      for (const [x, y] of slab) {
        const relativeX = x - pivot;
        const axial = pivot + relativeX * cos;
        const near = Math.max(-halfThickness, Math.min(halfThickness, (axial - end) / sin));
        const far = Math.max(-halfThickness, Math.min(halfThickness, (axial - start) / sin));
        const nearFace = relativeX * sin + near * cos;
        const farFace = relativeX * sin + far * cos;
        if (Math.hypot(y - centre, Math.max(Math.abs(nearFace), Math.abs(farFace))) >= boreRadius) reachesBore = true;
        radialLow = Math.min(radialLow, y - centre);
        radialHigh = Math.max(radialHigh, y - centre);
        tangentialLow = Math.min(tangentialLow, nearFace, farFace);
        tangentialHigh = Math.max(tangentialHigh, nearFace, farFace);
      }
      if (reachesBore && Math.hypot(nearest(radialLow, radialHigh), nearest(tangentialLow, tangentialHigh)) <= tubeRadius) {
        return true;
      }
    }
    return false;
  };
}
