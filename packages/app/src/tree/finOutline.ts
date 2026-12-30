import type { ComponentNode } from '@online-openrocket/engine';
import { INITIAL_UNITS, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import { MAX_DIMENSION_M, MAX_FIN_POINT_M } from './schema.js';
import { enclosesArea } from './polygon.js';

/**
 * Freeform fin outline validation — the browser-side copy of the kernel's
 * `FreeformFinSet.intersects()`
 * (engine-java/src/carved/java/info/openrocket/core/rocketcomponent/FreeformFinSet.java:556-607).
 *
 * WHY THIS EXISTS. On the desktop a self-intersecting outline is a non-event:
 * `setPoints` runs `intersects()`, logs a warning and rolls the points back —
 * to the DEFAULT fin, without a word. Here it is fatal, on purpose: the kernel
 * bridge reads that refusal and `OrkRocket.buildTree` throws `Fin set "<name>":
 * its outline crosses or touches itself…` (ComponentFactory.setOutline, since
 * the 2026-09-22 audit — until then the refusal's own `%g` log line threw
 * "Unknown format conversion: g" under TeaVM, which named nothing). App.tsx
 * catches that into an error banner and
 * `built` becomes null: the design loses mass, CG, CP, stability, the stats
 * drawer, every export and both Launch buttons, until the user manually undoes
 * an edit that looked perfectly fine on the canvas. Both file importers already
 * pre-empt the one case they can generate — a repeated tip point on a zero-tip-
 * chord fin (services/rasaeroFile.ts, services/rocksimFile.ts) — and
 * rasaeroFile.test.ts pins that end to end. This module is the same guard for
 * outlines the user edits by hand, which is the path the importers never cover.
 *
 * THE INTERSECTION TEST MUST MATCH THE KERNEL, NOT MERELY APPROXIMATE IT.
 * A stricter test refuses outlines the simulator would have flown; a looser one
 * lets the crash through. So `relativeCcw` below is a transcription of
 * java.awt.geom.Line2D.relativeCCW rather than the usual sign-of-cross-product
 * shortcut: Java resolves the collinear case by projecting onto the segment,
 * which makes two segments that merely TOUCH at an endpoint count as
 * intersecting. That is exactly how a duplicated point crashes the build — the
 * zero-length edge it creates leaves edges i-1 and i+1 sharing a point while
 * still being 2 apart in index, so the kernel's "adjacent edges can't
 * intersect" skip does not apply to them.
 */

export type FinOutlinePoint = readonly [number, number];

/** FreeformFinSet.java:25 — the kernel's own "same point" epsilon. */
const IGNORE_SMALLER_THAN = 1e-12;

/**
 * FreeformFinSet.java:28 — `setPoints` pulls any x or y past this (metres)
 * back to it BEFORE it runs `intersects()`.
 */
export { MAX_FIN_POINT_M } from './schema.js';
/** Same point ceiling as the file readers; retained data is never truncated. */
export const MAX_FIN_OUTLINE_POINTS = 5000;

/** Four maximum-size outlines, measured as candidate edge pairs. */
export function finOutlineWorkBudget() {
  const pairs = (points: number) => points * (points - 1) / 2;
  let remaining = 4 * pairs(MAX_FIN_OUTLINE_POINTS);
  return (pointCount: number): boolean => {
    const work = pairs(pointCount);
    if (work > remaining) return false;
    remaining -= work;
    return true;
  };
}

export function oversizedFinOutline(node: ComponentNode): boolean {
  return node.type === 'freeformfinset' && Array.isArray(node['points'])
    && node['points'].length > MAX_FIN_OUTLINE_POINTS;
}

export const FIN_DRAWING_OMISSION_NOTE = 'Fin outlines over the point limit are left out of this drawing. '
  + 'Simplify a copy of the outline to see the fins.';

export function hasOversizedFinOutline(nodes: ComponentNode[], hidden?: ReadonlySet<string>): boolean {
  return nodes.some(node => (!node.id || !hidden?.has(node.id))
    && (oversizedFinOutline(node) || hasOversizedFinOutline(node.children ?? [], hidden)));
}

/**
 * The outline as the kernel's `setPoints` hands it to `intersects()`
 * (FreeformFinSet.java:274-287): translated so point 0 is the origin (only
 * when it is off it by more than the kernel's 1e-12 on the SQUARED distance),
 * then every x or y past 2.5 m pulled back to 2.5 m. Transcribed quirk and
 * all: the y snap is built from the ORIGINAL point, so a point past 2.5 m on
 * both axes keeps its x. The parent-body clamps `update()` applies after this
 * need the body, and are not modelled here — they never were.
 */
export function kernelFinPoints(points: readonly FinOutlinePoint[]): FinOutlinePoint[] {
  const [x0, y0] = points[0] ?? [0, 0];
  const move = IGNORE_SMALLER_THAN < x0 * x0 + y0 * y0;
  return points.map(([px, py]) => {
    const x = move ? px + -x0 : px;
    const y = move ? py + -y0 : py;
    let q: FinOutlinePoint = [x, y];
    if (x > MAX_FIN_POINT_M) q = [MAX_FIN_POINT_M, y];
    if (y > MAX_FIN_POINT_M) q = [x, MAX_FIN_POINT_M];
    return q;
  });
}

/**
 * Two points closer than this (metres) are treated as one. 1 nm is far below
 * anything reachable through the UI: the coordinate table rounds the DISPLAY
 * unit to 4 decimals, which is 1e-7 m even in millimetres, so no two rows a
 * user can type land inside this window unless they are meant to be identical.
 */
const COINCIDENT_M = 1e-9;

/** java.awt.geom.Line2D.relativeCCW, transcribed. */
function relativeCcw(
  x1: number, y1: number, x2: number, y2: number, px: number, py: number,
): number {
  let dx2 = x2 - x1;
  let dy2 = y2 - y1;
  let dpx = px - x1;
  let dpy = py - y1;
  let ccw = dpx * dy2 - dpy * dx2;
  if (ccw === 0) {
    // Colinear: classify by the projection onto the segment, so a point
    // BEYOND either end reads as off-segment rather than as "on the line".
    ccw = dpx * dx2 + dpy * dy2;
    if (ccw > 0) {
      dpx -= dx2;
      dpy -= dy2;
      ccw = dpx * dx2 + dpy * dy2;
      if (ccw < 0) ccw = 0;
    }
  }
  return ccw < 0 ? -1 : ccw > 0 ? 1 : 0;
}

/** java.awt.geom.Line2D.linesIntersect, transcribed. Touching counts. */
function linesIntersect(a: FinOutlinePoint, b: FinOutlinePoint,
                        c: FinOutlinePoint, d: FinOutlinePoint): boolean {
  return relativeCcw(a[0], a[1], b[0], b[1], c[0], c[1])
       * relativeCcw(a[0], a[1], b[0], b[1], d[0], d[1]) <= 0
    && relativeCcw(c[0], c[1], d[0], d[1], a[0], a[1])
       * relativeCcw(c[0], c[1], d[0], d[1], b[0], b[1]) <= 0;
}

/**
 * Closed planforms in one axial/radial frame. Contact counts: an edge or
 * corner meeting another fin is material contact even without its thickness.
 * Shared root edges also count. A zero-area outline cannot collide.
 */
export function finOutlinesMeet(a: readonly FinOutlinePoint[], b: readonly FinOutlinePoint[]): boolean {
  if (!enclosesArea(a) || !enclosesArea(b)) return false;
  for (let i = 0; i < a.length; i++) {
    const p = a[i]!;
    const q = a[(i + 1) % a.length]!;
    for (let j = 0; j < b.length; j++) {
      const r = b[j]!;
      const s = b[(j + 1) % b.length]!;
      if (Math.max(p[0], q[0]) < Math.min(r[0], s[0]) || Math.max(r[0], s[0]) < Math.min(p[0], q[0])
        || Math.max(p[1], q[1]) < Math.min(r[1], s[1]) || Math.max(r[1], s[1]) < Math.min(p[1], q[1])) continue;
      if (linesIntersect(p, q, r, s)) return true;
    }
  }
  // No edges meet: one outline may still sit wholly inside the other.
  const inside = ([x, y]: FinOutlinePoint, loop: readonly FinOutlinePoint[]): boolean => {
    let result = false;
    for (let i = 0; i < loop.length; i++) {
      const p = loop[i]!;
      const q = loop[(i + 1) % loop.length]!;
      if ((p[1] > y) !== (q[1] > y) && x < p[0] + (q[0] - p[0]) * (y - p[1]) / (q[1] - p[1])) result = !result;
    }
    return result;
  };
  return inside(a[0]!, b) || inside(b[0]!, a);
}

/**
 * The first self-intersection the kernel would find, as the two edge indices
 * (0-based, edge i is points[i] -> points[i+1]), or null if there is none.
 * Same loop bounds, same 2-apart skip and same co-located-endpoints exemption
 * as FreeformFinSet.intersects().
 * A moved vertex can restrict the scan if the previous outline was validated
 * and that vertex is the only change. Moving the origin always scans fully.
 */
export function finOutlineIntersection(
  points: readonly FinOutlinePoint[], movedVertex = 0,
): { target: number; comparison: number } | null {
  const edgeCount = points.length - 1;
  for (let target = 0; target < edgeCount; target++) {
    // Unchanged edges can only cross one of the two edges incident to the
    // moved vertex. Keep the full scan's ordering for the first reported hit.
    const scanAll = movedVertex === 0 || target === movedVertex - 1 || target === movedVertex;
    const first = scanAll ? target + 2 : Math.max(target + 2, movedVertex - 1);
    const end = scanAll ? edgeCount : Math.min(edgeCount, movedVertex + 1);
    const t1 = points[target]!;
    const t2 = points[target + 1]!;
    for (let comparison = first; comparison < end; comparison++) {
      const c1 = points[comparison]!;
      const c2 = points[comparison + 1]!;
      // The kernel's one exemption: a fin whose first and last points are
      // co-located closes on itself legitimately.
      if (target === 0 && points.length === comparison + 2
        && Math.hypot(t1[0] - c2[0], t1[1] - c2[1]) < IGNORE_SMALLER_THAN) continue;
      if (linesIntersect(t1, t2, c1, c2)) return { target, comparison };
    }
  }
  return null;
}

/**
 * Why an outline cannot be used, in words for the user, or null when it is
 * fine. Checks, in the order a user is most likely to hit them:
 *
 *  - fewer than 3 points, or a coordinate that is not a finite number
 *  - two consecutive points in the same place (the zero-length edge that the
 *    kernel refuses as a self-intersection, i.e. the build failure above)
 *  - a root chord that is not positive — the kernel defines a freeform fin's
 *    length as `points[last].x - points[0].x` (FreeformFinSet.update():447 and
 *    clampFirstPoint():493), so a trailing corner at or forward of the leading
 *    one gives a fin of zero or negative length
 *  - a self-intersecting outline
 *  - and the last two again on the outline the kernel actually tests
 *    (`kernelFinPoints`), whenever that differs from the one drawn. Audit
 *    2026-09-22: checked on the raw points only, `[0,0] [2.6,1] [2.7,2] [3,0]`
 *    validated clean, the kernel snapped it to `[0,0] [2.5,1] [2.5,2] [2.5,0]`
 *    — whose last edge runs through the first edge's end — and the build died
 *    with "Unknown format conversion: g".
 */
/** Linear coordinate checks remain available even above the intersection budget. */
export function finCoordinateProblem(
  points: readonly FinOutlinePoint[] | undefined | null, units: UnitSelection = INITIAL_UNITS,
): string | null {
  if (!points || points.length < 3) return 'A fin outline needs at least 3 points.';
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
      return `Point ${i + 1} is not a pair of numbers.`;
    }
    if (Math.abs(p[0]) > MAX_DIMENSION_M || Math.abs(p[1]) > MAX_DIMENSION_M) {
      return `Point ${i + 1} exceeds the fin coordinate limit of ${noticeQuantity('length', MAX_DIMENSION_M, units)}; reduce it before flying or cutting the fin.`;
    }
  }
  return null;
}

export function finOutlinePrecheck(
  points: readonly FinOutlinePoint[] | undefined | null, units: UnitSelection = INITIAL_UNITS,
): string | null {
  if (points && points.length > MAX_FIN_OUTLINE_POINTS) {
    return 'This outline has too many points to validate here (limit 5,000). The original points are kept. Simplify a copy before editing or cutting the fin.';
  }
  const coordinateProblem = finCoordinateProblem(points, units);
  if (coordinateProblem) return coordinateProblem;
  if (!points) return null; // The coordinate check above already explains absent points.
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= COINCIDENT_M) {
      return `Points ${i} and ${i + 1} are in the same place — move one of them or delete it.`;
    }
  }
  const root = points[points.length - 1]![0] - points[0]![0];
  if (!(root > 0)) {
    return 'The last point must be aft of the first — the fin would have no root chord.';
  }
  return null;
}

export function finOutlineProblem(
  points: readonly FinOutlinePoint[] | undefined | null, units: UnitSelection = INITIAL_UNITS,
  reserveIntersectionCheck?: (pointCount: number) => string | null, movedVertex?: number,
): string | null {
  const problem = finOutlinePrecheck(points, units);
  if (problem || !points) return problem;
  const budgetProblem = reserveIntersectionCheck?.(points.length);
  if (budgetProblem) return budgetProblem;
  const hit = finOutlineIntersection(points, movedVertex);
  if (hit) {
    return `The outline crosses itself — edge ${hit.target + 1}–${hit.target + 2} meets `
      + `edge ${hit.comparison + 1}–${hit.comparison + 2}.`;
  }
  const placed = kernelFinPoints(points);
  if (placed.every((p, i) => p[0] === points[i]![0] && p[1] === points[i]![1])) return null;
  const limit = noticeQuantity('length', MAX_FIN_POINT_M, units);
  const PULLED = `once the simulator pulls every point more than ${limit} aft of or above the first one `
    + `back to ${limit}`;
  for (let i = 1; i < placed.length; i++) {
    const a = placed[i - 1]!;
    const b = placed[i]!;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= COINCIDENT_M) {
      return `Points ${i} and ${i + 1} land in the same place ${PULLED} — keep the fin within ${limit}.`;
    }
  }
  const placedHit = finOutlineIntersection(placed, movedVertex);
  if (placedHit) {
    return `The outline crosses itself ${PULLED} — edge ${placedHit.target + 1}–${placedHit.target + 2} `
      + `meets edge ${placedHit.comparison + 1}–${placedHit.comparison + 2}. Keep the fin within ${limit}.`;
  }
  return null;
}
