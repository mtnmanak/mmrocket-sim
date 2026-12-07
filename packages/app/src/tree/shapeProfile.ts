/**
 * Nose-cone / transition radius profiles — an exact port of the carved
 * kernel's Transition.Shape.getRadius() implementations and the
 * Transition.getRadius() outer-profile logic (incl. the clipped path), so the
 * 2D schematic and the 3D view draw the same geometry the engine flies.
 *
 * Kernel semantics mirrored here (issue batch 2026-08-11a):
 * - A nose cone is never clipped (NoseCone.isClipped() → false): its profile
 *   is Shape.getRadius(x, aftRadius, length, param) directly.
 * - A transition built by the bridge keeps the kernel default clipped state,
 *   which setShapeType() leaves at type.isClippable() — so ellipsoid / power /
 *   haack transitions simulate (and therefore must draw) CLIPPED: the profile
 *   is the continuation of the virtual nose shape, cut off at the fore radius.
 *   Conical / ogive / parabolic transitions are never clippable.
 * - A node CAN override that default (the .ork <shapeclipped> flag, forwarded
 *   to the engine bridge as node['clipped']): outerProfile's `clipped`
 *   argument mirrors Transition.isClipped() — non-clippable shapes ignore it
 *   entirely, absent means the kernel default (clipped), and an explicit
 *   false draws the unclipped delta shape r1 + shape(x, r2−r1, length), the
 *   same profile the engine then flies.
 */

const MINFEATURE = 0.001;
const CLIP_PRECISION = 0.0001;
/**
 * The most bisection steps calculateClip takes. Every input that converged
 * before this bound existed does so well inside it — its interval starts at
 * most 2^11 × the length and halves each step, so a length the clip precision
 * can still resolve (below 2^39 m, where one ULP passes 1e-4 m) needs about
 * 64 steps and a real transition ~21. Those return exactly as they did; only
 * the inputs that used to spin for ever now stop (audit 2026-09-22).
 */
const CLIP_MAX_STEPS = 200;

const safeSqrt = (v: number): number => Math.sqrt(Math.max(0, v));
const pow2 = (x: number): number => x * x;
const pow3 = (x: number): number => x * x * x;

/** Mirrors Transition.Shape.defaultParameter() in the carved kernel. */
export function shapeParamDefault(shape: string): number {
  switch (shape) {
    case 'ogive':
    case 'parabolic':
      return 1.0;
    case 'power':
      return 0.5;
    default:
      return 0.0; // conical, ellipsoid, haack
  }
}

/** Mirrors Shape.usesParameter() — whether the shape-parameter field matters. */
export function shapeUsesParameter(shape: string): boolean {
  return shape === 'ogive' || shape === 'power' || shape === 'parabolic' || shape === 'haack';
}

/** Mirrors Shape.maxParameter() (haack tops out at LV-Haack, 1/3). */
export function shapeParamMax(shape: string): number {
  return shape === 'haack' ? 1 / 3 : 1;
}

/** Mirrors Shape.isClippable() — ellipsoid, power and haack transitions clip. */
export function shapeIsClippable(shape: string): boolean {
  return shape === 'ellipsoid' || shape === 'power' || shape === 'haack';
}

/**
 * Shape.getRadius(x, radius, length, param): radius of the pure shape at
 * distance x from its (virtual) tip. Exact port, shape by shape.
 */
export function shapeRadius(shape: string, x: number, radius: number, length: number, param: number): number {
  switch (shape) {
    case 'conical':
      return radius * x / length;
    case 'ellipsoid': {
      const xs = x * radius / length;
      return safeSqrt(2 * radius * xs - xs * xs); // radius/length * sphere
    }
    case 'power': {
      if (param <= 0.00001) {
        return x <= 0.00001 ? 0 : radius;
      }
      return radius * Math.pow(x / length, param);
    }
    case 'parabolic':
      return radius * ((2 * x / length - param * pow2(x / length)) / (2 - param));
    case 'haack': {
      const theta = Math.acos(1 - 2 * x / length);
      if (param === 0) {
        return radius * safeSqrt((theta - Math.sin(2 * theta) / 2) / Math.PI);
      }
      return radius * safeSqrt((theta - Math.sin(2 * theta) / 2 + param * pow3(Math.sin(theta))) / Math.PI);
    }
    case 'ogive':
    default: {
      // Impossible to calculate ogive for length < radius, scale instead.
      if (length < radius) {
        x = x * radius / length;
        length = radius;
      }
      if (param < MINFEATURE) {
        return shapeRadius('conical', x, radius, length, param);
      }
      const R = safeSqrt((pow2(length) + pow2(radius)) *
        (pow2((2 - param) * length) + pow2(param * radius)) / (4 * pow2(param * radius)));
      const L = length / param;
      const y0 = safeSqrt(R * R - L * L);
      return safeSqrt(R * R - (L - x) * (L - x)) - y0;
    }
  }
}

/**
 * Transition.calculateClip(): solve clipLength from
 * r1 == getRadius(clipLength, r2, clipLength + length) by binary search.
 * Assumes r1 < r2 (the caller has already flipped).
 *
 * The search is BOUNDED, where the kernel's `for(;;)` is not. It exits only
 * when max − min < CLIP_PRECISION, and once the clip passes 2^39 m ≈ 5.5e11 m
 * one ULP is wider than that: the midpoint stops moving and the loop never
 * ends. A power-0.5 transition 3e12 m long — any finite length an importer
 * keeps, from a crafted file or share link — froze the tab on its first
 * render (audit 2026-09-22). Past CLIP_MAX_STEPS the midpoint is returned as
 * it stands. The carved kernel runs the identical unbounded loop, which this
 * bound cannot reach: keeping such a length out of a design at import is the
 * other half of that finding, and lives with the importers' own checks.
 */
function calculateClip(shape: string, param: number, length: number, r1: number, r2: number): number {
  let min = 0;
  let max = length;
  if (r1 === 0 || length <= 0) return 0;
  let n = 0;
  while (shapeRadius(shape, max, r2, max + length, param) - r1 < 0) {
    min = max;
    max *= 2;
    n++;
    if (n > 10) break;
  }
  for (let step = 0; step < CLIP_MAX_STEPS; step++) {
    const clip = (min + max) / 2;
    if (max - min < CLIP_PRECISION) return clip;
    const val = shapeRadius(shape, clip, r2, clip + length, param);
    if (val - r1 > 0) {
      max = clip;
    } else {
      min = clip;
    }
  }
  return (min + max) / 2;
}

/**
 * The abscissas outerProfile() samples: the even 0..length ladder, plus any
 * caller-supplied `extra` merged in (sorted, deduped, clamped to the span).
 *
 * WHY the extras exist: a consumer that has to CUT the profile at some x — the
 * 3D-print splitter in tree/splitSolid.ts — otherwise lands its cut plane on a
 * chord between two samples instead of on the true curve. The error is tiny
 * (a 3" 4:1 tangent ogive has a ~1238 mm ogive radius, so a 4.76 mm chord has
 * a 0.0023 mm sagitta, three orders below print resolution, and it is the same
 * on both sides of the cut so the pieces still mate) but asking for the exact
 * sample costs nothing and keeps "the printed part is the geometry the engine
 * flies" literally true.
 *
 * The no-extras path returns the SAME array, built by the same expression, in
 * the same order as before this parameter existed — every existing call site
 * is bit-identical, and `splitSolid.test.ts` pins that — the describe block
 * "outerProfile extraX is purely additive". (It said `shapeProfile.test.ts`
 * until 2026-09-08: the CLAIM was true, the pointer was not, and there is no
 * such assertion in this module's own test file.)
 */
function sampleXs(length: number, steps: number, extra?: readonly number[]): number[] {
  const xs: number[] = [];
  for (let i = 0; i <= steps; i++) xs.push((i / steps) * length);
  if (!extra || extra.length === 0) return xs;
  for (const e of extra) {
    if (!Number.isFinite(e) || e < 0 || e > length) continue;
    // Within a collapse tolerance of an existing sample, REPLACE it: the
    // caller's abscissa is the one that must survive (it is a cut plane), and
    // two points 1 nm apart would be collapsed to one downstream anyway.
    const j = xs.findIndex((v) => Math.abs(v - e) <= 1e-9);
    if (j >= 0) xs[j] = e;
    else xs.push(e);
  }
  xs.sort((a, b) => a - b);
  return xs;
}

/**
 * Sampled outer profile of a nose cone or transition: steps+1 points
 * [x, r] with x from 0 (fore end) to `length` (aft end). The shape
 * parameter is clamped exactly like Transition.setShapeParameter().
 * Nose cones are this with foreR = 0.
 *
 * `extraX` (optional, meters, in this profile's own x) merges exact samples at
 * the given abscissas — see sampleXs(). Purely additive: omit it and nothing
 * changes.
 *
 * `clipped` (optional) is the node's stored clipped flag (node['clipped'],
 * from .ork <shapeclipped>). Absent = kernel default = clipped; it only
 * matters on clippable shapes (ellipsoid/power/haack) — exactly
 * Transition.isClipped(), which returns false outright for the rest.
 */
export function outerProfile(
  shape: string, param: number | undefined, length: number,
  foreR: number, aftR: number, steps = 32, extraX?: readonly number[],
  clipped?: boolean,
): [number, number][] {
  const radiusAt = profileRadius(shape, param, length, foreR, aftR, clipped);
  return sampleXs(length, steps, extraX).map((x) => [x, radiusAt(x)]);
}

/**
 * The same profile as a FUNCTION of x (m from the fore end): what
 * `Transition.getRadius(x)` returns, clamped the same way — the fore radius
 * forward of the part, the aft radius aft of it. `outerProfile` samples it;
 * a fin set reads its mount's surface through it (tree/finRoot.ts), which
 * needs the radius at stations of its own rather than on the sample ladder.
 */
export function profileRadius(
  shape: string, param: number | undefined, length: number,
  foreR: number, aftR: number, clipped?: boolean,
): (x: number) => number {
  const p = Math.min(Math.max(param ?? shapeParamDefault(shape), 0), shapeParamMax(shape));

  if (length <= 0) return (x) => x < 0 ? foreR : aftR;
  if (foreR === aftR) return () => foreR;

  // Transition.getRadius() normalizes to the small end first: r1 < r2,
  // x measured from the small end, flipped back afterwards.
  const flipped = foreR > aftR;
  const r1 = flipped ? aftR : foreR;
  const r2 = flipped ? foreR : aftR;
  // (clipped ?? true): the kernel default IS clipped; the flag can only turn
  // clipping OFF, and only on clippable shapes (Transition.isClipped()).
  const clip = r1 > 0 && shapeIsClippable(shape) && (clipped ?? true);
  const clipLength = clip ? calculateClip(shape, p, length, r1, r2) : 0;

  return (x: number): number => {
    if (x < 0 || (x === 0 && !clip)) return foreR;
    if (x >= length) return aftR;
    const at = flipped ? length - x : x;
    if (clip) return shapeRadius(shape, clipLength + at, r2, clipLength + length, p);
    return r1 + shapeRadius(shape, at, r2 - r1, length, p);
  };
}
