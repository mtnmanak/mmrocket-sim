/**
 * Splitting a printable part that does not fit the printer, in 2-D.
 *
 * WHY THERE IS NO MESH BOOLEAN HERE. Every revolved printable part — nose
 * cone, transition, body tube, inner tube, launch lug, coupler, engine block,
 * centering ring, bulkhead, tube fin — is ONE closed (x, r) loop handed to
 * solidMesh's revolveProfile(). So "cut it in half" is half-plane clipping of
 * a simple polygon plus a handful of appended points, then re-revolving.
 * revolveProfile() already guarantees a watertight, outward-wound mesh for any
 * simple closed loop, so every segment inherits that proof instead of needing
 * a CSG library, a repair pass and a new class of failure. Clipping the
 * REVOLVED mesh instead would throw all of that away.
 *
 * Units are pure SI throughout: meters, radians. The x1000 to millimeters
 * lives in services/stlExport.ts and nowhere else; the millimeter figures in
 * the human-readable `reason` strings are formatted for display only.
 *
 * THE JOINT. At a cut the FORE piece grows a male spigot and the AFT piece is
 * left exactly as the clip produced it — its bore already IS the mating
 * surface, and the flat annulus the clip left at x = c is a hard axial stop.
 * That buys two things worth stating out loud:
 *   - the land is the datum, the taper is the register. Assembled length is
 *     set by two flat faces meeting, so it is exact and does not depend on how
 *     far a taper wedges in;
 *   - the spigot is an offset of the REAL bore, so it registers along its
 *     whole length rather than only at its root.
 * See spigotOuter() for the one place that second property has to bend to
 * physics: a taper only inserts if it converges in the insertion direction.
 */
import type { ComponentNode } from '@online-openrocket/engine';
import { fmtSi, INITIAL_UNITS, noticeComparison, noticeQuantity, uiToSi, type UnitSelection } from '../prefs/units.js';
import {
  collapseLoop, componentLoop, hasPrintableRevolvedVolume, NO_PRINTABLE_VOLUME_NOTE, revolvedVolume, type SolidContext,
} from './solidMesh.js';
export { revolvedVolume } from './solidMesh.js';

const EPS = 1e-9;

/** Keep the certified degree value available for reproducing a tight fit. */
export function printAngle(degrees: number, units: UnitSelection): string {
  const exact = `${degrees}°`;
  return units.angle === 'rad' ? `${fmtSi('angle', 'rad', uiToSi('angle', '°', degrees), 9)} rad (${exact})` : exact;
}

/**
 * A printer's usable build volume, in METERS (SI, like everything upstream of
 * the STL writer). A 350 x 320 x 325 mm Bambu H2D is
 * { x: 0.350, y: 0.320, z: 0.325 }.
 */
export interface PrinterVolume {
  /** bed X (m) */
  x: number;
  /** bed Y (m) */
  y: number;
  /** maximum Z (m) */
  z: number;
  /**
   * Keep-out inset (m), default 8 mm: both bed edges in X/Y and the top in Z.
   * A part sits on the bed, so usableBox subtracts no bottom Z allowance.
   */
  margin?: number;
  /** joint clearance per side (m), default 0.15 mm */
  clearance?: number;
  /** override the spigot length (m); default is derived from the local diameter */
  spigot?: number;
  /** refuse to plan more than this many pieces, default 6 */
  maxSegments?: number;
  /** allow the support-free lean before deciding to cut at all, default true */
  lean?: boolean;
}

export interface SplitPlan {
  /** true iff the part prints in ONE piece (possibly leaned) — then cuts is empty */
  fits: boolean;
  /** cut planes as offsets from the FORE end of the printed part (m) */
  cuts: number[];
  /** pieces to print; 0 means "cannot be printed on this machine" */
  segments: number;
  /** tallest single print (m), spigot included */
  tallestPrint: number;
  /** one sentence for the UI, already in millimeters */
  reason: string;
  /** set only when the one-piece fit needed the lean */
  leanUsed?: boolean;
  /**
   * Degrees off vertical the certified lean actually uses. It is NOT a
   * constant: see MAX_LEAN. Set only alongside leanUsed, and the UI must quote
   * this rather than assume 30 — telling a builder "leaned 30°" when the plan
   * leaned 18 is the same class of lie the constant was.
   */
  leanDeg?: number;
  /** Clockwise rotation of the leaned footprint on the bed, degrees. */
  bedRotationDeg?: number;
}

export interface SplitJoint {
  /** per-side clearance (m), default 0.15 mm */
  clearance?: number;
  /** explicit spigot length (m); default max(0.25 x local diameter, 12 mm) capped at 30 mm */
  spigot?: number;
  /** legal cut window in loop x (m) — cuts outside it are refused */
  bodySpan?: [number, number];
  /** part wall (m); cuts must clear each end of bodySpan by this much */
  wall?: number;
}

/** Refusal with a reason the UI can show. Thrown by splitBodyLoop(). */
export class SplitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SplitError';
  }
}

export const DEFAULT_MARGIN = 0.008;
export const DEFAULT_CLEARANCE = 0.00015;
const DEFAULT_MAX_SEGMENTS = 6;
/** Spigot wall: thin enough to stay stiff-but-printable, never thicker than the part's own. */
const SPIGOT_WALL = 0.0016;
const MIN_SPIGOT = 0.006;
const STUB_RADIUS_RATIO = 0.35;
const MIN_STUB_RADIUS = 0.001;
const MAX_STUB_RADIUS = 0.008;
const SOCKET_CHAMFER_RATIO = 0.25;
const MAX_SOCKET_CHAMFER = 0.0005;
const MIN_SOCKET_SKIN = 0.001;

const solidStubRadius = (outer: number) => Math.min(STUB_RADIUS_RATIO * outer, MAX_STUB_RADIUS);
const solidSocketChamfer = (stubRadius: number) => Math.min(SOCKET_CHAMFER_RATIO * stubRadius, MAX_SOCKET_CHAMFER);

/**
 * The overhang a slicer can bridge unsupported, measured from vertical. This
 * is the physical budget the lean spends.
 */
const OVERHANG_LIMIT = (45 * Math.PI) / 180;

/**
 * Ceiling on the support-free lean, radians. Leaning is checked BEFORE cutting
 * because it is free: a part that leans in is one solid print with no joint at
 * all.
 *
 * 30 deg is the CEILING, not the answer. Tipping a part by theta adds theta to
 * the overhang on the meridian that rotates outward, so the real budget is
 * (45 deg - the part's own steepest wall angle) and this constant only stops a
 * perfectly cylindrical part from lying down. It used to be applied
 * unconditionally, derived from ONE shape — a 4:1 tangent ogive, whose steepest
 * wall really is ~14.3 deg off axis (rho = (L^2+R^2)/2R = 1.238 m, slope =
 * L/sqrt(rho^2-L^2) = 0.254), leaving 30.7 deg of budget. Every other nose
 * shape is steeper at the tip and several are far steeper — measured off the
 * 64-sample profiles this file actually cuts, on a 76.2 mm base:
 *
 *   ogive 4:1  14.1 deg   ogive 2:1  28 deg    haack 4:1   24.7 deg
 *   power 0.5  45.0 deg   ellipsoid  54.0 deg
 *
 * (every entry is at 4:1 on a 76.2 mm base. power 0.5 is 45.0 deg there — it
 * reads 26.6 deg only at 8:1, which is what an earlier revision of this table
 * quoted by mistake. At 45 deg it gets no lean at all, which is the point.)
 *
 * so an ellipsoid leaned 30 deg is printing 84 deg of overhang: unsupported air
 * on the cone's underside, or supports that scar one whole side. planAxialSplit
 * now takes the profile's measured slope and leans by
 * min(MAX_LEAN, 45 deg - slope), floored to whole degrees so the number in the
 * reason string is the number the geometry was checked at.
 *
 * The near-flat orientation is deliberately NOT modelled even though it fits
 * far more: it lays the layer lines along the axis, which is exactly the
 * direction an ejection charge loads a nose shoulder, and it drags support
 * scarring down one side of the cone.
 */
const MAX_LEAN = (30 * Math.PI) / 180;

const dimension = (v: number, units: UnitSelection, parenthesized = false): string =>
  noticeQuantity('length', v, units, { parenthesized });

/** max(0.25 x local diameter, 12 mm), capped at 30 mm. */
function spigotLengthFor(diameter: number): number {
  return Math.min(Math.max(0.25 * diameter, 0.012), 0.030);
}

/**
 * The build volume minus keep-clear, in METERS.
 *
 * The margin is asymmetric on purpose, and the asymmetry is physical: X and Y
 * lose it TWICE because the part is inset from both bed edges, but Z loses it
 * ONCE because the part sits ON the bed at z = 0 and only needs headroom at the
 * top (gantry, and the slicer's own ceiling).
 *
 * An earlier revision took 2*m off Z as well, purely to reproduce a segment
 * count asserted in the brief that was itself wrong — it came from a 25 mm
 * spigot estimate, where spigotLengthFor() gives 19.05 mm on a 76.2 mm part.
 * The effect was an 8 mm band of parts (309-317 mm on an H2D) being split when
 * they would have printed whole. Do not "restore" the symmetry: the counts to
 * check against are re-derived in splitSolid.test.ts, not remembered.
 */
export function usableBox(printer: PrinterVolume): { x: number; y: number; z: number } {
  const m = Math.max(printer.margin ?? DEFAULT_MARGIN, 0);
  return { x: printer.x - 2 * m, y: printer.y - 2 * m, z: printer.z - m };
}

/** Certify the full rectangular footprint, including rotations between the bed axes. */
function bedRotation(length: number, width: number, x: number, y: number): number | undefined {
  const r = Math.hypot(length, width);
  const phi = Math.atan2(width, length);
  const candidates = [0, Math.PI / 2];
  for (const [limit, shift] of [[x, phi], [y, Math.PI / 2 - phi]] as const) {
    if (limit >= r) continue;
    const delta = Math.acos(Math.min(1, Math.max(0, limit / r)));
    for (const angle of [shift - delta, shift + delta]) {
      if (angle > 0 && angle < Math.PI / 2) candidates.push(angle);
    }
  }
  candidates.sort((a, b) => a - b);
  // Prefer an interval's interior over a just-fitting edge, leaving room for rounding.
  const probes = [0, Math.PI / 2, ...candidates.slice(1).map((b, i) => (candidates[i]! + b) / 2), ...candidates];
  return probes.find(angle => length * Math.cos(angle) + width * Math.sin(angle) <= x + EPS
    && length * Math.sin(angle) + width * Math.cos(angle) <= y + EPS);
}

/**
 * How many pieces a part of `totalLength` and `maxRadius` needs, and where to
 * cut. Lengths in METERS.
 *
 * Every segment before a cut reserves (usable Z - spigot length); the final
 * segment can use full usable Z. The male spigot protrudes past the cut plane
 * and is part of what the printer has to build. Forgetting it is the classic
 * off-by-one-segment bug — a 381 mm part on a 220 mm Prusa plans as 2 x 190.5
 * mm, then each half turns out to be 209.6 mm tall.
 *
 * The reserved spigot is derived from `maxRadius`, i.e. the LARGEST spigot any
 * cut on this part could produce: spigotLengthFor() is monotone in diameter
 * and the local diameter at a cut can only be <= the max, so planning with the
 * max makes the plan a fixed point — wherever the cuts land, the real joints
 * are never taller than what was reserved.
 */
export function planAxialSplit(
  totalLength: number, maxRadius: number, printer: PrinterVolume, maxSlope = 0, units: UnitSelection = INITIAL_UNITS,
): SplitPlan {
  const dim = (v: number, parenthesized = false) => dimension(v, units, parenthesized);
  const none = (reason: string): SplitPlan =>
    ({ fits: false, cuts: [], segments: 0, tallestPrint: totalLength, reason });

  if (!(totalLength > 0) || !(maxRadius > 0)) return none('Part has no printable size.');
  const u = usableBox(printer);
  const dia = 2 * maxRadius;
  const bed = Math.min(u.x, u.y);
  if (u.z <= 0 || bed <= 0) return none('Build volume is smaller than the margin.');
  if (dia > bed + EPS) {
    const [actual, limit] = noticeComparison('length', dia, bed, units);
    return none(
      `${actual.startsWith('just ') ? `Diameter is just over the ${limit}` : `Ø${actual} is wider than the ${limit}`} usable bed — no axial cut makes a part narrower.`,
    );
  }

  if (totalLength <= u.z + EPS) {
    const [actual, limit] = noticeComparison('length', totalLength, u.z, units, { parenthesized: true });
    return {
      fits: true, cuts: [], segments: 1, tallestPrint: totalLength,
      reason: actual === limit ? `Fits upright in one piece — uses the full ${limit} usable Z.` : actual.startsWith('just ') ? `Fits upright in one piece — just under the ${limit} usable Z.` : `Fits upright in one piece (${actual} of ${limit}).`,
    };
  }

  if (printer.lean !== false) {
    // How far this PARTICULAR part may tip before its own steepest wall eats
    // the 45 deg overhang budget. Try whole degrees before the bed limit.
    const slope = Math.max(maxSlope, 0);
    // +EPS before the floor: MAX_LEAN round-trips through radians as
    // 29.999999999999996 deg, and flooring that to 29 would silently shave a
    // degree off every cylinder.
    const maxLeanDeg = Math.floor(
      (Math.min(MAX_LEAN, Math.max(OVERHANG_LIMIT - slope, 0)) * 180) / Math.PI + 1e-9,
    );
    // Below a degree there is nothing to gain and the arithmetic is noise.
    // The bed-limited angle also covers fit windows narrower than a degree.
    const maxLean = Math.min(MAX_LEAN, Math.max(OVERHANG_LIMIT - slope, 0));
    // Footprint length is monotone in this search: a shorter rectangle always fits.
    let maxFoot = Math.max(u.x, u.y);
    let upperFoot = Math.hypot(u.x, u.y);
    for (let i = 0; i < 60; i++) {
      const mid = (maxFoot + upperFoot) / 2;
      if (bedRotation(mid, dia, u.x, u.y) !== undefined) maxFoot = mid;
      else upperFoot = mid;
    }
    const bedLean = Math.asin(Math.min(1, maxFoot / Math.hypot(totalLength, dia)))
      - Math.atan2(dia, totalLength);
    const fractional = Math.min(maxLean, bedLean) * 180 / Math.PI;
    const candidates = Array.from({ length: maxLeanDeg }, (_, i) => maxLeanDeg - i);
    // Try the fewest printed decimals first. Certify each printed value below.
    if (fractional > 0) {
      for (let digits = 1; digits <= 10; digits++) {
        const scale = 10 ** digits;
        for (const rounded of [Number(fractional.toFixed(digits)), Math.floor(fractional * scale) / scale]) {
          if (rounded > 0 && rounded <= maxLean * 180 / Math.PI) candidates.push(rounded);
        }
      }
    }
    for (const leanDeg of candidates) {
      const lean = (leanDeg * Math.PI) / 180;
      // Bounding box of the part tipped by `lean` off vertical. Note this is
      // only worth trying for slender parts: height = L*cos + D*sin beats L
      // only when L/D > (1 - cos)/sin = 3.73 at 30 deg, so a stubby part just
      // reports the upright answer.
      const h = totalLength * Math.cos(lean) + dia * Math.sin(lean);
      const foot = totalLength * Math.sin(lean) + dia * Math.cos(lean);
      const rotation = bedRotation(foot, dia, u.x, u.y);
      if (h <= u.z + EPS && rotation !== undefined) {
        // Round only the display instruction, and certify that exact angle too.
        let bedDeg: number | undefined;
        for (let digits = 0; digits <= 8; digits++) {
          const rounded = Number((rotation * 180 / Math.PI).toFixed(digits));
          const bedAngle = rounded * Math.PI / 180;
          if (foot * Math.cos(bedAngle) + dia * Math.sin(bedAngle) <= u.x + EPS
            && foot * Math.sin(bedAngle) + dia * Math.cos(bedAngle) <= u.y + EPS) {
            bedDeg = rounded;
            break;
          }
        }
        if (bedDeg === undefined) continue;
        return {
          fits: true, cuts: [], segments: 1, tallestPrint: h, leanUsed: true, leanDeg,
          bedRotationDeg: bedDeg,
          reason: `Fits in one piece leaned ${printAngle(leanDeg, units)} off vertical (${dim(h, true)} tall)${bedDeg > 0 ? `, with the footprint rotated ${printAngle(bedDeg, units)} on the bed` : ''} — its `
            + `steepest wall is ${printAngle(Math.round((slope * 180) / Math.PI), units)} off axis, so the checked outer walls `
            + `stay within ${printAngle(45, units)} of vertical.`,
        };
      }
    }
  }

  const spigot = printer.spigot ?? spigotLengthFor(dia);
  const span = u.z - spigot;
  if (span <= 0) {
    const [actual, limit] = dim(spigot) === dim(u.z)
      ? noticeComparison('length', spigot, u.z, units) : [dim(spigot), dim(u.z)];
    return none(actual === limit ? `The spigot fills the ${limit} usable Z — it leaves no usable height.` : actual.startsWith('just ') ? `Spigot is just over the ${limit} usable Z — it leaves no usable height.` : `A ${actual} spigot leaves no usable height in ${limit} of Z.`);
  }
  // Apply the same metre tolerance as the one-piece fit, before division.
  const n = Math.max(2, Math.ceil((totalLength - spigot - EPS) / span));
  const cap = printer.maxSegments ?? DEFAULT_MAX_SEGMENTS;
  if (n > cap) {
    return none(
      `Would need more than ${cap} pieces (limit ${cap}).`,
    );
  }

  const cuts: number[] = [];
  const head = Math.min(totalLength / n, span);
  for (let i = 1; i < n; i++) cuts.push(head * i);
  const last = totalLength - head * (n - 1);
  const tallestPrint = Math.max(head + spigot, last);
  return {
    fits: false, cuts, segments: n, tallestPrint,
    reason: `${dim(totalLength) === dim(u.z) ? 'Part is just over' : `${dim(totalLength)} does not fit`} ${dim(u.z)} of usable Z — `
      + `${n} pieces${dim(head) === dim(last) ? ` of ${dim(head)}` : ` of ${dim(head)}-${dim(last)}`}, tallest print ${dim(tallestPrint)} including any spigot.`,
  };
}

/** Axial extent [x0, x1] of a loop. */
function extentOf(loop: ReadonlyArray<[number, number]>): [number, number] {
  let x0 = Infinity;
  let x1 = -Infinity;
  for (const [x] of loop) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
  }
  return [x0, x1];
}

function maxRadiusOf(loop: ReadonlyArray<[number, number]>): number {
  let r = 0;
  for (const [, v] of loop) if (v > r) r = v;
  return r;
}

/**
 * Steepest OUTER wall angle off the part's axis (radians) — the number the
 * lean has to spend its 45 deg overhang budget on. See MAX_LEAN.
 *
 * The outer skin is recovered as the upper envelope of the loop: at each
 * abscissa the loop carries the outer radius and the bore radius (bodyLoop()
 * builds the bore from the very same samples), and the outer one is by
 * construction the larger. Slopes are CHORDS between consecutive samples, not
 * analytic tangents, because a chord is what revolveProfile() emits and
 * therefore what the slicer sees — several shapes (haack, power, ellipsoid)
 * are vertical at the tip in closed form and would otherwise report 90 deg for
 * a facet that is nothing of the kind.
 *
 * `span` restricts the walk to the plain body. Shoulders are cylindrical, so
 * they contribute nothing but their own radial STEP, which is a face and not a
 * wall — including it would read a 2.5 mm step over one 4.76 mm sample as a
 * 28 deg wall and veto the lean on every nose that has a shoulder.
 */
function maxOuterSlope(
  loop: ReadonlyArray<[number, number]>, span?: readonly [number, number],
): number {
  const lo = span ? span[0] - EPS : -Infinity;
  const hi = span ? span[1] + EPS : Infinity;
  const skin = new Map<number, number>();
  for (const [x, r] of loop) {
    if (x < lo || x > hi) continue;
    const prev = skin.get(x);
    if (prev === undefined || r > prev) skin.set(x, r);
  }
  const xs = [...skin.keys()].sort((a, b) => a - b);
  let worst = 0;
  for (let i = 1; i < xs.length; i++) {
    const dx = xs[i]! - xs[i - 1]!;
    if (dx <= EPS) continue;
    // Magnitude, not sign: a part is printed base down, and whichever way the
    // wall runs, ONE meridian rotates outward when the part is tipped.
    const s = Math.atan2(Math.abs(skin.get(xs[i]!)! - skin.get(xs[i - 1]!)!), dx);
    if (s > worst) worst = s;
  }
  return worst;
}

/**
 * Radii where the loop crosses the plane x = c, ascending.
 *
 * This is the whole legality test for a cut plane. A plain wall gives exactly
 * two crossings — the bore and the outer skin — and Sutherland-Hodgman then
 * yields a simple polygon on each side. Anything else means the profile
 * doubles back at c (a capped shoulder emits [L+len, 0] then [L+len-cap, 0]),
 * and clipping THERE produces a zero-width bridge: a non-manifold STL that
 * Bambu Studio silently "repairs" into something that is not the part.
 *
 * Half-open rule [px, qx): a vertex sitting exactly on the plane — which is
 * what outerProfile(..., extraX) deliberately produces at a cut — is counted
 * by exactly one of its two edges, so each wall still reports one crossing.
 * fromFore uses (px, qx] instead, giving the incoming value at a vertical step.
 */
function crossingsAt(loop: ReadonlyArray<[number, number]>, c: number, fromFore = false): number[] {
  const out: number[] = [];
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const [px, pr] = loop[i]!;
    const [qx, qr] = loop[(i + 1) % n]!;
    if (fromFore ? px < c && qx >= c : px <= c && qx > c) {
      out.push(pr + ((qr - pr) * (c - px)) / (qx - px));
    } else if (fromFore ? qx < c && px >= c : qx <= c && px > c) {
      out.push(qr + ((pr - qr) * (c - qx)) / (px - qx));
    }
  }
  return out.sort((a, b) => a - b);
}

/** Sutherland-Hodgman against x <= c (keepLess) or x >= c. Exact: a half-plane is convex. */
function clipHalfPlane(
  loop: ReadonlyArray<[number, number]>, c: number, keepLess: boolean,
): Array<[number, number]> {
  const inside = (p: [number, number]): boolean => (keepLess ? p[0] <= c : p[0] >= c);
  const out: Array<[number, number]> = [];
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const p = loop[i]!;
    const q = loop[(i + 1) % n]!;
    const pi = inside(p);
    if (pi) out.push(p);
    if (pi !== inside(q)) {
      const t = (c - p[0]) / (q[0] - p[0]);
      out.push([c, p[1] + (q[1] - p[1]) * t]);
    }
  }
  // A vertex exactly ON the plane makes SH emit it twice (once as an inside
  // point, once as a degenerate intersection) — collapseLoop eats the pair.
  return collapseLoop(out);
}

/**
 * Replace the BORE end (r smallest) of the flat face a clip left at x = c with
 * `insert`, which is written bore-end-first: out along the face, aft, and back
 * to wherever it rejoins the part. If the loop happens to traverse the face
 * the other way it is inserted reversed. Winding itself is not our problem —
 * revolveProfile() normalizes it from the signed area.
 *
 * `trimX` drops the bore-path vertices between trimX and the face, which is
 * what makes the lead-in ramp local: without it, `insert`'s last point would
 * connect straight to the next surviving bore vertex — the FAR END of the
 * piece on a plain tube — and quietly taper the entire bore, adding a seventh
 * of the part's mass.
 */
function spliceAtFace(
  piece: ReadonlyArray<[number, number]>, c: number,
  insert: ReadonlyArray<[number, number]>, trimX?: number, units: UnitSelection = INITIAL_UNITS,
): Array<[number, number]> {
  const n = piece.length;
  for (let i = 0; i < n; i++) {
    const a = piece[i]!;
    const b = piece[(i + 1) % n]!;
    if (Math.abs(a[0] - c) > EPS || Math.abs(b[0] - c) > EPS) continue;
    const boreIsB = b[1] < a[1];
    const iBore = boreIsB ? (i + 1) % n : i;
    const step = boreIsB ? 1 : -1;
    const at = (k: number): number => ((k % n) + n) % n;

    const skip = new Set<number>([iBore]);
    if (trimX !== undefined) {
      // The bore path runs monotonically away from the face, so walking one
      // way and stopping at the first vertex past the ramp is enough.
      for (let d = 1; d < n - 2; d++) {
        const v = piece[at(iBore + step * d)]!;
        if (v[0] <= trimX + EPS) break;
        skip.add(at(iBore + step * d));
      }
    }

    const seq = boreIsB ? insert : [...insert].reverse();
    const out: Array<[number, number]> = [];
    for (let j = 0; j < n; j++) {
      if (j === iBore) out.push(...seq);
      else if (!skip.has(j)) out.push(piece[j]!);
    }
    return out;
  }
  throw new SplitError(`No cut face found at ${dimension(c, units)}.`);
}

/**
 * Outer surface of the spigot over [c, c + len], as (x, r) samples taken at
 * the bore's own breakpoints so the polyline is EXACT rather than resampled.
 *
 * The rule is a running minimum of the bore, not the bore itself. A tapered
 * plug only inserts if it converges in the insertion direction: where the bore
 * WIDENS aft (a nose cone) an offset copy of it would be fatter at its tip
 * than the socket mouth and could not enter at all, so the running minimum
 * flattens it to a cylinder at the mouth radius. Where the bore narrows aft (a
 * reducing transition) the running minimum IS the bore, and the spigot is the
 * full-length tapered register the design asks for. Either way
 * S(x) <= bore(x) - clearance and S is non-increasing, which is exactly the
 * condition for it to slide freely to the land.
 *
 * Returns null if the bore is unusable (solid, or the profile stops being a
 * plain wall) before MIN_SPIGOT of length is available.
 */
function spigotOuter(
  loop: ReadonlyArray<[number, number]>, c: number, len: number, clearance: number, minWall: number,
): Array<[number, number]> | null {
  const xs = new Set<number>([c, c + len]);
  const steps = new Set<number>();
  for (const [i, [x]] of loop.entries()) {
    if (x > c && x < c + len) xs.add(x);
    if (x === loop[(i + 1) % loop.length]![0]) steps.add(x);
  }
  const sorted = [...xs].sort((a, b) => a - b);
  const out: Array<[number, number]> = [];
  let run = Infinity;
  for (const x of sorted) {
    const cr = crossingsAt(loop, x);
    if (cr.length !== 2) break;
    // Sample both faces of a step. At an ordinary vertex keep the aft sample.
    const fore = steps.has(x) ? crossingsAt(loop, x, true) : cr;
    if (fore.length !== 2) break;
    run = Math.min(run, cr[0]!, fore[0]!);
    const r = run - clearance;
    if (r <= minWall + EPS) break;
    out.push([x, r]);
  }
  if (out.length < 2 || out[out.length - 1]![0] - c < MIN_SPIGOT) return null;
  return out;
}

const SPIGOT_ROOM_FRACTION = 0.9;

/** A spigot must leave room at the far end, including for the next joint's lead-in ramp. */
function spigotRoom(segment: number, clearance: number, nextJoint: boolean): number {
  const ramp = nextJoint ? Math.min(clearance + SPIGOT_WALL, 0.4 * segment) : 0;
  return Math.max(Math.min(SPIGOT_ROOM_FRACTION * segment, segment - ramp), 0);
}

/**
 * Cut ONE closed (x, r) loop — the same loop bodyLoop() produces — into
 * N loops at the given cut planes, each ready for an UNMODIFIED
 * revolveProfile(). Cuts are in loop x, meters, and need not be sorted.
 * Supply joint.bodySpan for a loop with shoulders.
 *
 * Throws SplitError rather than returning a broken part: a cut inside a
 * shoulder, within one wall of an end, or anywhere the profile is not a plain
 * two-crossing wall is refused with a sentence the UI can show.
 */
export function splitBodyLoop(
  loop: ReadonlyArray<[number, number]>, cuts: readonly number[], joint: SplitJoint = {}, units: UnitSelection = INITIAL_UNITS,
): Array<Array<[number, number]>> {
  return buildSplitJoints(loop, cuts, joint, units).loops;
}

function buildSplitJoints(
  loop: ReadonlyArray<[number, number]>, cuts: readonly number[], joint: SplitJoint, units: UnitSelection,
): { loops: ComponentSplit['loops']; matingBore: number } {
  const dim = (v: number, parenthesized = false) => dimension(v, units, parenthesized);
  const src = collapseLoop(loop.map(([x, r]) => [x, Math.max(r, 0)] as [number, number]));
  if (src.length < 3) throw new SplitError('Profile is empty.');
  const sorted = [...cuts].sort((a, b) => a - b);
  if (sorted.length === 0) return { loops: [src], matingBore: 0 };

  const [x0, x1] = extentOf(src);
  const clearance = Math.max(joint.clearance ?? DEFAULT_CLEARANCE, 0);

  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i]!;
    if (i > 0 && c - sorted[i - 1]! < MIN_SPIGOT) {
      throw new SplitError(`Cuts at ${dim(sorted[i - 1]!)} and ${dim(c)} are too close together.`);
    }
    if (!(c > x0 + EPS && c < x1 - EPS)) {
      throw new SplitError(`Cut at ${dim(c)} is outside the part.`);
    }
    if (joint.bodySpan) {
      const [b0, b1] = joint.bodySpan;
      // One wall thickness clear of each end of the body, and never more than
      // a quarter of the body (a 3 mm centring ring has no interior at all).
      const inset = Math.min(Math.max(joint.wall ?? 0, 0.001), (b1 - b0) / 4);
      if (b1 - b0 <= EPS || c < b0 + inset - EPS || c > b1 - inset + EPS) {
        throw new SplitError(
          `Cut at ${dim(c)} lands in a shoulder or against an end face — cuts are only legal `
          + `between ${dim(b0 + inset)} and ${dim(b1 - inset)}, where the wall is plain. `
          + 'A shoulder is a mating surface and the profile doubles back inside it.',
        );
      }
    }
    const cr = crossingsAt(src, c);
    if (cr.length !== 2) {
      throw new SplitError(
        `The profile crosses ${dim(c)} ${cr.length} times — that is not a plain wall, `
        + 'and clipping there would produce a non-manifold shell.',
      );
    }
  }

  const bounds = [x0, ...sorted, x1];
  const pieces: Array<Array<[number, number]>> = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    let p: Array<[number, number]> = [...src];
    if (i > 0) p = clipHalfPlane(p, bounds[i]!, false);
    if (i + 2 < bounds.length) p = clipHalfPlane(p, bounds[i + 1]!, true);
    if (p.length < 3) throw new SplitError(`Piece ${i + 1} came out empty.`);
    pieces.push(p);
  }

  let matingBore = 0;
  for (let k = 0; k < sorted.length; k++) {
    const c = sorted[k]!;
    const [bore, outer] = crossingsAt(src, c) as [number, number];
    const wallAtCut = outer - bore;
    // The spigot may not run past the far end of the piece it plugs into...
    const segAft = bounds[k + 2]! - c;
    // ...NOR into that piece's own lead-in ramp. When the next bound is
    // another cut, the piece this spigot enters grows a spigot of its own at
    // its far end, and doing so RAMPS ITS BORE DOWN over (clearance + ts)
    // before that cut (see the ramp below). The two features overlap whenever
    // 0.1 * segAft < clearance + ts, i.e. under about 17.5 mm of segment: a
    // Ø60 mm, 3 mm wall tube cut at 30 and 42 mm put the spigot tip at 40.80
    // mm with an OD of 26.85 mm where the bore had already ramped to 26.45 —
    // 0.4 mm of radial interference, so the joint jams 0.55 mm short of its
    // land and the assembled length is wrong. The mesh stays watertight, so
    // nothing downstream catches it; subtracting the ramp here does.
    // SPIGOT_WALL is the ceiling on the next joint's ts, so this is an upper
    // bound on the ramp and therefore conservative.
    const room = spigotRoom(segAft, clearance, k + 1 < sorted.length);
    let len = Math.min(joint.spigot ?? spigotLengthFor(2 * outer), room);

    if (bore <= EPS) {
      // Constraint: a solid part has no bore, so there is nowhere to put an
      // internal spigot. Fall back to an on-axis stub and a matching socket —
      // the same land-is-the-datum joint, just registered on the axis.
      const rs = solidStubRadius(outer);
      if (rs < MIN_STUB_RADIUS || len < MIN_SPIGOT) {
        throw new SplitError(
          `The part is solid at ${dim(c)} and too small (Ø${dim(2 * outer, true)}) for an on-axis `
          + 'stub — print it whole, or hollow it out first.',
        );
      }
      len = Math.min(len, 0.020);
      // The socket is cut DEEPER than the stub is long. Both used to be `len`,
      // which is zero axial clearance: the stub bottoms out at exactly the
      // moment the flat land seats, so any positive length error — elephant
      // foot on the stub's first layer, over-extrusion on the face it prints
      // against, a seam blob — holds the two flat faces apart and the
      // assembled length is no longer set by the land, which is the one
      // property this joint (and README.txt) promises. Worse, the socket is
      // blind and the stub is solid, so the 30-minute epoxy the README calls
      // for is hydraulically trapped and holds the joint open by itself. The
      // relief is a reservoir for it; the hollow-spigot path below needs
      // neither because its bore is open through.
      const relief = Math.max(clearance, 0.0003);
      const floorBacking = Math.max(0.001, relief);
      let depth = len + relief;
      // ...and a 45 deg lead-in at the mouth, which starts the stub straight
      // and gives squeezed-out epoxy a fillet to sit in instead of a wedge
      // that levers the land open. Check the skin along the socket as well
      // as at its mouth so the loop stays simple on a reducing solid.
      const chamfer = solidSocketChamfer(rs);
      // Keep at least 1 mm of skin even around the widest (chamfered) socket.
      // Check every outer-profile breakpoint, not only the cut face: a solid
      // reducing transition can run out of skin before the blind socket ends.
      const minOuter = rs + clearance + chamfer + MIN_SOCKET_SKIN;
      const xs = [...new Set([c, c + depth, ...src.map(([x]) => x)
        .filter(x => x > c && x < c + depth)])].sort((a, b) => a - b);
      let safeEnd = c;
      let previousOuter = outer;
      let reason = 'narrows too fast for an on-axis socket';
      let remedy = 'print it whole, or hollow it out first';
      for (const x of xs) {
        // Check the incoming edge before the outgoing edge. A vertical step
        // has two radii at one x; interpolating toward the outgoing one would
        // miss a step-up neck or shorten a step-down joint unnecessarily.
        if (x > c) {
          const incoming = crossingsAt(src, x, true);
          if (incoming.length !== 2) {
            safeEnd -= floorBacking;
            reason = 'changes shape (a step, a second wall) within the socket depth';
            remedy = 'print it whole';
            break;
          }
          if (incoming[0]! > EPS) {
            safeEnd -= floorBacking;
            reason = 'opens into a bore within the socket depth';
            remedy = 'print it whole';
            break;
          }
          const radius = incoming[1]!;
          if (radius < minOuter) {
            // Between breakpoints the incoming skin is linear.
            if (previousOuter >= minOuter && previousOuter > radius) {
              safeEnd += (x - safeEnd) * (previousOuter - minOuter) / (previousOuter - radius);
            }
            break;
          }
          safeEnd = x;
        }
        const cr = crossingsAt(src, x);
        // At a step or bore opening, the socket needs a backed floor before
        // that face; ending on the face itself can double the loop back.
        if (x > c && (cr.length !== 2 || cr[0]! > EPS || cr[1]! < minOuter)) {
          safeEnd = x - floorBacking;
        }
        if (cr.length !== 2) {
          reason = 'changes shape (a step, a second wall) within the socket depth';
          remedy = 'print it whole';
          break;
        }
        if (cr[0]! > EPS) {
          reason = 'opens into a bore within the socket depth';
          remedy = 'print it whole';
          break;
        }
        if (cr[1]! < minOuter) {
          if (x === c) {
            reason = `has too little material at the cut for this socket clearance and a ${dim(MIN_SOCKET_SKIN)} wall`;
            remedy = 'lower the joint clearance in Preferences → 3D printing, or print it whole';
          }
          break;
        }
        safeEnd = x;
        previousOuter = cr[1]!;
      }
      // A discontinuity just beyond the planned floor can still leave a
      // membrane thinner than the required backing. Inspect that material too.
      for (const [x] of src) {
        if (x <= c + depth || x > c + depth + floorBacking) continue;
        const cr = crossingsAt(src, x);
        if (cr.length !== 2 || cr[0]! > EPS || cr[1]! < minOuter) {
          safeEnd = Math.min(safeEnd, x - floorBacking);
          if (cr.length !== 2 || cr[0]! > EPS) {
            reason = cr.length !== 2
              ? 'changes shape (a step, a second wall) within the socket depth'
              : 'opens into a bore within the socket depth';
            remedy = 'print it whole';
          }
        }
      }
      if (k + 1 < sorted.length && sorted[k + 1]! - floorBacking < safeEnd) {
        safeEnd = sorted[k + 1]! - floorBacking;
        reason = 'has insufficient solid backing before the next cut';
        remedy = 'reduce the joint clearance, or print it whole';
      }
      if (safeEnd < c + depth) {
        depth = safeEnd - c;
        len = Math.min(len, depth - relief);
      }
      if (len < MIN_SPIGOT) {
        throw new SplitError(`The part is solid at ${dim(c)} and ${reason} — ${remedy}.`);
      }
      // No ramp on either side: a stub and its socket both overlap the solid
      // face radially, so they are already attached to it.
      pieces[k] = spliceAtFace(pieces[k]!, c, [[c, rs], [c + len, rs], [c + len, 0]], undefined, units);
      pieces[k + 1] = spliceAtFace(pieces[k + 1]!, c, [
        [c, rs + clearance + chamfer], [c + chamfer, rs + clearance],
        [c + depth, rs + clearance], [c + depth, 0],
      ], undefined, units);
      matingBore = Math.max(matingBore, 2 * (rs + clearance));
      continue;
    }

    const ts = Math.min(wallAtCut, SPIGOT_WALL);
    if (len < MIN_SPIGOT || ts <= EPS) {
      throw new SplitError(`No room for a spigot at ${dim(c)} (wall ${dim(wallAtCut, true)}).`);
    }
    const face = spigotOuter(src, c, len, clearance, ts);
    if (!face) {
      throw new SplitError(
        `The bore at ${dim(c)} is too shallow or too narrow to register a spigot in.`,
      );
    }
    // Aft along the spigot's outer face, across its end, then fore along its
    // inner face — and then a short ramp back out to the bore.
    //
    // The ramp is not cosmetic. The spigot's OD is (bore - clearance), so its
    // wall sits entirely INSIDE the part's bore and shares no radius with the
    // part's own wall: without something joining them the spigot is a floating
    // tube. The ramp narrows the bore from `bore` to the spigot's ID over
    // (clearance + ts), a 45° internal lead-in, which both attaches the spigot
    // and thickens the wall into a boss right where the joint is loaded.
    const back: Array<[number, number]> = [];
    for (let i = face.length - 1; i >= 0; i--) {
      const [x, r] = face[i]!;
      back.push([x, Math.max(r - ts, 0)]);
    }
    // Dec21:S4b-g3: keep the foot on the body side of a fore shoulder step.
    const pieceStart = bounds[k]!;
    const bodyStart = joint.bodySpan?.[0] ?? pieceStart;
    const distanceToBodyStart = c - bodyStart;
    const bodyRoom = bodyStart > pieceStart ? distanceToBodyStart - Math.min(2 * EPS, distanceToBodyStart / 2) : Infinity;
    const ramp = Math.min(clearance + ts, 0.4 * (c - pieceStart), bodyRoom);
    const rampR = crossingsAt(src, c - ramp)[0] ?? bore;
    pieces[k] = spliceAtFace(pieces[k]!, c, [...face, ...back, [c - ramp, rampR]], c - ramp, units);
    matingBore = Math.max(matingBore, 2 * bore);
  }

  return { loops: pieces.map((p) => collapseLoop(p)), matingBore };
}

export interface ComponentSplit {
  plan: SplitPlan;
  label: string;
  /**
   * Revolved volume of the WHOLE part before any cut (m^3). It is the
   * denominator the UI prices the joints against — the segments carry spigots
   * and bosses that are ADDED material, and on a thin-walled part that is a
   * third of the filament.
   */
  wholeVolume: number;
  /** fore -> aft; empty when the part prints whole or cannot be split */
  loops: Array<Array<[number, number]>>;
  /** Largest mating diameter (m) at a cut, excluding the socket chamfer. Zero without a split. */
  matingBore: number;
}

/**
 * Where n-1 cut planes may actually go, in loop x.
 *
 * planAxialSplit() spaces cuts evenly over the part because it is handed a
 * length and a radius and knows nothing else. splitBodyLoop() then REFUSES any
 * cut that lands in a shoulder — correctly; the profile doubles back in there
 * — and the whole plan collapsed to segments: 0 even when a perfectly legal
 * placement existed two millimetres away. The named 3" nose at 5 pieces put
 * its fourth cut on 304.8 mm, the exact cone/shoulder boundary, and reported
 * "cannot be split" for a part that splits into five printable pieces.
 *
 * The caller first tries the even placement, nudged into the legal window,
 * followed by bounded alternatives within each cut's available span.
 *
 * `need` carries the tail: after cut i there are (n - i) pieces left and none
 * may exceed `span`, so the cut cannot sit fore of x1 - (n - i) * span. `cap`
 * carries the head and the window. If need > cap this piece count is
 * impossible and the caller tries one more piece.
 */
function placeCuts(
  x0: number, x1: number, lo: number, hi: number,
  n: number, span: number, finalSpan: number, minPiece: number, fraction: number | null,
  solidWindows: ReadonlyArray<[number, number]> = [],
): number[] | null {
  const cuts: number[] = [];
  let prev = x0;
  for (let i = 1; i < n; i++) {
    const cap = Math.min(hi, prev + span, x1 - minPiece);
    const need = Math.max(lo, prev + minPiece, x1 - (n - i - 1) * span - finalSpan);
    if (need > cap + EPS) return null;
    const even = x0 + ((x1 - x0) * i) / n;
    let cut = fraction === null ? Math.min(Math.max(even, need), cap) : need + fraction * (cap - need);
    let distance = Infinity;
    for (const [start, end] of solidWindows) {
      const lower = Math.max(need, start), upper = Math.min(cap, end);
      if (lower > upper) continue;
      const midpoint = (lower + upper) / 2;
      if (Math.abs(midpoint - even) >= distance) continue;
      cut = midpoint;
      distance = Math.abs(midpoint - even);
    }
    cuts.push(cut);
    prev = cut;
  }
  if (x1 - prev > finalSpan + EPS) return null;
  return cuts;
}

/** A tube profile has two axial walls within the allowed radial change and two radial end faces. */
export function isStraightBore(loop: ReadonlyArray<[number, number]>, x0: number, x1: number, outer: number, radialTolerance = EPS): boolean {
  const bore = Math.min(...loop.map(([, r]) => r));
  const minWall = radialTolerance === EPS ? EPS : 2 * radialTolerance;
  return bore > EPS && outer - bore > minWall && loop.every(([x, r], i) => {
    const [nextX, nextR] = loop[(i + 1) % loop.length]!;
    return (r - bore <= radialTolerance && nextR - bore <= radialTolerance)
      || (outer - r <= radialTolerance && outer - nextR <= radialTolerance)
      || (x - x0 <= EPS && nextX - x0 <= EPS)
      || (x1 - x <= EPS && x1 - nextX <= EPS);
  });
}

/** On a straight bore, the aft piece dictates the spigot length the next piece must carry. */
function placeTubeCuts(
  x0: number, x1: number, lo: number, hi: number,
  n: number, z: number, aftSpan: number, spigot: number, clearance: number, minPiece: number,
): { cuts: number[] | null; clampedAtMinimum: boolean } | null {
  const cuts: number[] = [];
  let aft = x1;
  let span = aftSpan;
  let clampedAtMinimum = false;
  // Work from the unjointed aft piece toward the fore end. Budget each cut
  // using its own shortened spigot and leave stock for the remaining pieces.
  for (let i = n - 1; i > 0; i--) {
    const fullSpanCut = aft - span;
    const cut = Math.max(lo + (i - 1) * minPiece, fullSpanCut);
    if (cut > hi + EPS) return null;
    const interior = i < n - 1;
    const length = Math.min(spigot, spigotRoom(aft - cut, clearance, interior));
    const clamped = interior && cut > fullSpanCut;
    if (length < MIN_SPIGOT) return clamped ? { cuts: null, clampedAtMinimum: true } : null;
    // The exact joint builder can reject a clamp right at the minimum after rounding.
    clampedAtMinimum ||= clamped && length <= MIN_SPIGOT + EPS;
    cuts.push(cut);
    span = z - length;
    aft = cut;
  }
  return aft - x0 <= span + EPS ? { cuts: cuts.reverse(), clampedAtMinimum } : null;
}

/** Candidate cuts where the profile can fit a stub and still back its socket. */
function solidJointWindows(
  loop: ReadonlyArray<[number, number]>, b0: number, b1: number, socketAllowance: number, clearance: number,
): [number, number][] {
  const stations = [...new Set([b0, b1, ...loop.map(([x]) => x).filter(x => x > b0 && x < b1)])]
    .sort((a, b) => a - b);
  const skinAndGap = MIN_SOCKET_SKIN + clearance;
  // Solve outer >= stub + chamfer + clearance + skin. The stub and chamfer
  // are proportional up to their caps, so the first of these thresholds to
  // be met gives the smallest radius that can take the socket mouth.
  const minOuter = Math.max(MIN_STUB_RADIUS / STUB_RADIUS_RATIO, Math.min(
    skinAndGap / (1 - (1 + SOCKET_CHAMFER_RATIO) * STUB_RADIUS_RATIO),
    (skinAndGap + MAX_SOCKET_CHAMFER) / (1 - STUB_RADIUS_RATIO),
    skinAndGap + MAX_SOCKET_CHAMFER + MAX_STUB_RADIUS,
  ));
  const windows: [number, number][] = [];
  for (let i = 1; i < stations.length; i++) {
    const a = stations[i - 1]!, b = stations[i]!;
    const fore = crossingsAt(loop, a), aft = crossingsAt(loop, b, true);
    if (fore.length !== 2 || aft.length !== 2 || fore[0]! > EPS || aft[0]! > EPS) continue;
    const ra = fore[1]!, rb = aft[1]!;
    if (Math.max(ra, rb) < minOuter) continue;
    // Between vertices the skin is linear. Find the exact radius threshold
    // rather than rounding up to the next profile sample.
    const crossing = () => a + (b - a) * (minOuter - ra) / (rb - ra);
    const lo = ra < minOuter ? crossing() : a;
    const hi = rb < minOuter ? crossing() : b;
    const previous = windows.at(-1);
    if (previous && lo === previous[1]) previous[1] = hi;
    else windows.push([lo, hi]);
  }
  // Reserve the stub's minimum insertion, extra socket depth and blind floor.
  // The exact joint still checks the cut's own stub radius along the socket.
  return windows.flatMap(([lo, hi]) => hi - lo >= socketAllowance ? [[lo, hi - socketAllowance]] : []);
}

/**
 * End-to-end: plan a component's split and produce the segment loops. Returns
 * null for anything that is not a revolved part (fins are plates — a flat
 * prism or a shaped section — not revolves; they are split by nothing here).
 *
 * Deliberately two-pass. The first pass builds the loop to measure the part,
 * the second REBUILDS it with the cut planes handed to outerProfile() as
 * extraX so each cut lands on an exact curve sample instead of on a chord.
 *
 * Callers: `plan.fits` means export the single existing solid — never re-emit
 * a one-piece part as a one-entry zip. `plan.segments === 0` means refuse and
 * show `plan.reason`.
 */
export function splitComponent(
  node: ComponentNode, ctx: SolidContext, printer: PrinterVolume, units: UnitSelection = INITIAL_UNITS,
): ComponentSplit | null {
  const dim = (v: number, parenthesized = false) => dimension(v, units, parenthesized);
  const first = componentLoop(node, ctx);
  if (!first) return null;
  const [x0, x1] = first.loop.length ? extentOf(first.loop) : first.bodySpan;
  const total = x1 - x0;
  const maxRadius = maxRadiusOf(first.loop);
  const wholeVolume = revolvedVolume(first.loop);
  const unsplit = { label: first.label, wholeVolume, loops: [], matingBore: 0 };
  if (!hasPrintableRevolvedVolume(first.loop)) {
    return { plan: { fits: false, cuts: [], segments: 0, tallestPrint: total, reason: NO_PRINTABLE_VOLUME_NOTE },
      ...unsplit };
  }
  const plan = planAxialSplit(total, maxRadius, printer, maxOuterSlope(first.loop, first.bodySpan), units);
  if (plan.fits) return { plan, ...unsplit };

  const u = usableBox(printer);
  const spigot = printer.spigot ?? spigotLengthFor(2 * maxRadius);
  // The joint builder can shorten the nominal spigot. Try the original
  // placement first, then use the minimum allowance and measure the result.
  const minimum = Math.min(spigot, MIN_SPIGOT);
  const shortestPlan = minimum === spigot ? plan
    : planAxialSplit(total, maxRadius, { ...printer, spigot: minimum, lean: false }, 0, units);
  if (shortestPlan.segments < 2) return { plan, ...unsplit };
  const spans = [...new Set([u.z - spigot, u.z - minimum])];
  const clearance = Math.max(printer.clearance ?? DEFAULT_CLEARANCE, 0);
  // Keep the strict tube predicate for thin cylindrical walls. A near-cylinder
  // can also share the cut placement and still goes through joint and bed checks.
  const straightBore = isStraightBore(first.loop, x0, x1, maxRadius, EPS)
    || (node.type === 'transition' && (node['shape'] ?? 'conical') === 'conical'
      && isStraightBore(first.loop, x0, x1, maxRadius, 0.0001 + Number.EPSILON));
  // The shortest piece a joint can be built on: MIN_SPIGOT of plug, plus the
  // lead-in ramp the piece's own aft joint cuts out of the same bore (D4).
  const minPiece = MIN_SPIGOT + clearance + SPIGOT_WALL;
  const [b0, b1] = first.bodySpan;
  // The same window splitBodyLoop() enforces, so a placement that passes here
  // is one it will accept — plus room at each end for the joint itself.
  const inset = Math.min(Math.max(first.wall, 0.001), (b1 - b0) / 4);
  const lo = Math.max(b0 + inset, x0 + minPiece);
  let hi = Math.min(b1 - inset, x1 - minPiece);
  const beforeShoulder = crossingsAt(first.loop, b1, true);
  const inShoulder = crossingsAt(first.loop, b1);
  const stubRadius = beforeShoulder.length === 2 ? solidStubRadius(beforeShoulder[1]!) : 0;
  const socketSkin = stubRadius + clearance + solidSocketChamfer(stubRadius) + MIN_SOCKET_SKIN;
  const relief = Math.max(clearance, 0.0003);
  const socketAllowance = MIN_SPIGOT + relief + Math.max(0.001, relief) + EPS;
  if (beforeShoulder.length === 2 && beforeShoulder[0]! <= EPS
    && inShoulder.length === 2 && (inShoulder[0]! > EPS || inShoulder[1]! < socketSkin)) {
    // A solid body needs a blind socket before a hollow or narrow shoulder, including
    // its relief and backed floor. Leave EPS for rounding at MIN_SPIGOT.
    hi = Math.min(hi, b1 - socketAllowance);
  }

  const cap = printer.maxSegments ?? DEFAULT_MAX_SEGMENTS;
  type CutRejection = 'joint' | 'height';
  type CutFit = ReturnType<typeof buildSplitJoints> & { cuts: number[]; tallestPrint: number };
  let fit: CutFit | undefined;
  let heightRejected = false;
  let windowRejected = false;
  let jointFailure: string | undefined;
  let solidWindows: [number, number][] | undefined;
  const placements = [null, 1, 0, 0.5, 0.25, 0.75, 0.125, 0.375, 0.625, 0.875, 'solid'] as const;
  const attempts = spans.flatMap(span => placements.map(placement => ({ span, placement })));
  let n = shortestPlan.segments;
  const tryCuts = (candidate: number[]): CutFit | CutRejection => {
    const exact = componentLoop(node, ctx, candidate) ?? first;
    let joints: ReturnType<typeof buildSplitJoints>;
    try {
      joints = buildSplitJoints(exact.loop, candidate, {
        clearance: printer.clearance ?? DEFAULT_CLEARANCE,
        spigot: printer.spigot,
        bodySpan: exact.bodySpan,
        wall: exact.wall,
      }, units);
    } catch (err) {
      if (!(err instanceof SplitError)) throw err;
      jointFailure ??= err.message;
      return 'joint';
    }
    const height = Math.max(...joints.loops.map(loop => {
      const [fore, aft] = extentOf(loop);
      return aft - fore;
    }));
    if (height > u.z + EPS) {
      heightRejected = true;
      return 'height';
    }
    return { ...joints, cuts: candidate, tallestPrint: height };
  };
  try {
    for (; n <= cap; n++) {
      const tried = new Set<string>();
      const rejected: { cuts: number[]; reason: CutRejection }[] = [];
      for (const { span, placement } of attempts) {
        const candidate = placement === 'solid'
          ? placeCuts(x0, x1, lo, hi, n, span, u.z, minPiece, null,
            solidWindows ??= solidJointWindows(first.loop, b0, b1, socketAllowance, clearance))
          : placeCuts(x0, x1, lo, hi, n, span, u.z, minPiece, placement);
        if (!candidate) {
          // Attribute a refusal to the cut window only if the same attempt could
          // place cuts with joint spacing alone, before checking the body ends.
          if (!windowRejected && placement !== 'solid') {
            windowRejected = placeCuts(x0, x1, x0 + minPiece, x1 - minPiece, n, span, u.z, minPiece, placement) !== null;
          }
          continue;
        }
        const key = candidate.join(',');
        if (tried.has(key)) continue;
        tried.add(key);
        const result = tryCuts(candidate);
        if (typeof result !== 'string') {
          fit = result;
          break;
        }
        rejected.push({ cuts: candidate, reason: result });
      }
      if (fit) break;

      // A cut can acquire enough material for its joint before the resulting
      // piece grows too tall. Refine adjacent mixed rejections before adding a
      // piece. Interpolating the cuts preserves their window and spacing bounds.
      rejected.sort((a, b) => a.cuts[0]! - b.cuts[0]!);
      for (let i = 1; !fit && i < rejected.length; i++) {
        const left = rejected[i - 1]!, right = rejected[i]!;
        if (left.reason === right.reason) continue;
        let joint = left.reason === 'joint' ? left.cuts : right.cuts;
        let height = left.reason === 'height' ? left.cuts : right.cuts;
        for (let step = 0; step < 8; step++) {
          const candidate = joint.map((cut, j) => (cut + height[j]!) / 2);
          const result = tryCuts(candidate);
          if (result === 'joint') joint = candidate;
          else if (result === 'height') height = candidate;
          else {
            fit = result;
            break;
          }
        }
      }
      // If the full-height tail's spigot leaves too little stock for the
      // preceding joint, also try a tail that leaves minPiece plus rounding room.
      if (!fit && straightBore) {
        const aftSpigotLimit = u.z - minPiece - EPS;
        const aftSpans = Math.min(spigot, spigotRoom(u.z, clearance, false)) > aftSpigotLimit
          ? [u.z, aftSpigotLimit / SPIGOT_ROOM_FRACTION] : [u.z];
        const shortestAftSpan = aftSpans.at(-1);
        for (const aftSpan of aftSpans) {
          const placement = placeTubeCuts(x0, x1, lo, hi, n, u.z, aftSpan, spigot, clearance, minPiece);
          // If the cut window leaves an interior joint at or below its minimum,
          // retry the shortest start once, 1 mm shorter. At most three placement
          // passes and three certifications per piece count.
          if (placement?.clampedAtMinimum && aftSpan === shortestAftSpan) {
            aftSpans.push(aftSpan - 0.001);
          }
          const candidate = placement?.cuts;
          if (!candidate) continue;
          const key = candidate.join(',');
          if (tried.has(key)) continue;
          tried.add(key);
          const result = tryCuts(candidate);
          if (typeof result !== 'string') {
            fit = result;
            break;
          }
        }
      }
      if (fit) break;
    }
  } catch (err) {
    return { plan: { fits: false, cuts: [], segments: 0, tallestPrint: plan.tallestPrint, reason: String(err) },
      ...unsplit };
  }
  if (!fit) {
    // Dec21:S4b-6: the planner checked a bounded set of placements.
    let reason = `No split into ${cap} pieces or fewer was found for this printer.`;
    if (heightRejected) {
      if (plan.segments !== 0 || spigot >= u.z || windowRejected || jointFailure) {
        reason += ` The tested pieces including their joints exceed ${dim(u.z)} of usable Z.`;
      }
    } else if (jointFailure) {
      reason += ` ${jointFailure}`;
    } else if (windowRejected) {
      const blockedBy = b0 > x0 + EPS || b1 < x1 - EPS ? 'Shoulders or end faces' : 'End faces';
      reason += ` ${blockedBy} block the attempted cuts.`;
    }
    return {
      plan: {
        fits: false, cuts: [], segments: 0, tallestPrint: plan.tallestPrint, reason,
      },
      ...unsplit,
    };
  }

  const { cuts, loops, matingBore, tallestPrint } = fit;
  const moved = n !== plan.segments
    || cuts.some((c, i) => {
      const planned = plan.cuts[i];
      return planned == null || Math.abs(c - (x0 + planned)) > EPS;
    });
  const ends = [x0, ...cuts, x1];
  const lens = ends.slice(1).map((e, i) => e - ends[i]!);
  const shortest = dim(Math.min(...lens));
  const longest = dim(Math.max(...lens));
  const shoulderMovedCut = plan.cuts.some(cut =>
    (b0 > x0 + EPS && x0 + cut < lo - EPS) || (b1 < x1 - EPS && x0 + cut > hi + EPS));
  let spacing = '';
  if (moved) {
    if (shoulderMovedCut) spacing = ', spaced to keep every cut out of the shoulders';
    else if (jointFailure && !heightRejected) spacing = ', spaced to leave room for the joints';
    else spacing = ', spaced to fit the build volume';
  }
  const lead = dim(total) === dim(u.z) || (moved && noticeComparison('length', total, u.z, units)[0].startsWith('just '))
    ? 'Part is just over' : `${dim(total)} does not fit`;
  return {
    plan: {
      fits: false, cuts: cuts.map(c => c - x0), segments: n, tallestPrint,
      reason: `${lead} ${dim(u.z)} of usable Z — ${n} pieces of ${shortest === longest ? shortest : `${shortest}-${longest}`}`
        + `${spacing}, tallest print ${dim(tallestPrint)} including any spigot.`,
    },
    label: first.label, wholeVolume, loops, matingBore,
  };
}
