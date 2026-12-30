export const G0 = 9.80665;
export const GAS_R = 287.053;
export const MACH_MIN = .20;
export const MACH_MAX = .95;
export const BIN_COUNT = 15;
export const MIN_SECONDS = .10;
export const COAST_SETTLING_S = .4;

export interface CoastBin {
  machLow: number;
  machHigh: number;
  mach: number;
  cdaPerMassM2Kg: number;
  /** One standard uncertainty, in m²/kg. */
  uncertaintyM2Kg: number;
  seconds: number;
}

export const hasUsableUncertainty = (bin: CoastBin) => bin.uncertaintyM2Kg <= .15 * bin.cdaPerMassM2Kg;

export const binEdge = (index: number) => (20 + 5 * index) / 100;
export const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

export function lowerBound(t: ArrayLike<number>, x: number) {
  let lo = 0;
  let hi = t.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (t[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function interp(t: ArrayLike<number>, y: ArrayLike<number>, x: number) {
  const k = lowerBound(t, x);
  if (k === 0 || k === t.length) return y[k === 0 ? 0 : k - 1] ?? NaN;
  const fraction = (x - t[k - 1]!) / (t[k]! - t[k - 1]!);
  return y[k - 1]! + fraction * (y[k]! - y[k - 1]!);
}

export function median(values: Float64Array | number[]) {
  if (!values.length) return NaN;
  values.sort((a, b) => a - b);
  const i = values.length >>> 1;
  return values.length % 2 ? values[i]! : (values[i - 1]! + values[i]!) / 2;
}

export function medianFilter(values: ArrayLike<number>, width: number) {
  const out = new Float64Array(values.length);
  const buffer = new Float64Array(width);
  const half = width >>> 1;
  for (let i = 0; i < values.length; i++) {
    for (let j = 0; j < width; j++) buffer[j] = values[clamp(i + j - half, 0, values.length - 1)]!;
    out[i] = median(buffer);
  }
  return out;
}

export function smooth(values: ArrayLike<number>, width: number) {
  const result = new Float64Array(values.length);
  const half = width >>> 1;
  const read = (i: number) => values[clamp(i, 0, values.length - 1)]!;
  let sum = 0;
  for (let i = 0; i < width; i++) sum += read(i - half);
  for (let i = 0; i < values.length; i++) {
    result[i] = sum / width;
    sum += read(i + width - half) - read(i - half);
  }
  return result;
}

/** Small dense systems only. Partial pivoting also detects a singular fit. */
export function solve(matrix: number[][], rhs: number[]) {
  const n = rhs.length;
  const a = matrix.map((row, i) => [...row, rhs[i]!]);
  for (let i = 0; i < n; i++) {
    let pivot = i;
    for (let j = i + 1; j < n; j++) if (Math.abs(a[j]![i]!) > Math.abs(a[pivot]![i]!)) pivot = j;
    if (Math.abs(a[pivot]![i]!) < 1e-12) return null;
    [a[i], a[pivot]] = [a[pivot]!, a[i]!];
    const row = a[i]!;
    const d = row[i]!;
    for (let k = i; k <= n; k++) row[k]! /= d;
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const other = a[j]!;
      const scale = other[i]!;
      for (let k = i; k <= n; k++) other[k]! -= scale * row[k]!;
    }
  }
  return a.map(row => row[n]!);
}

export function boundedLeastSquares(residual: (x: number[]) => Float64Array,
  initial: number[], low: number[], high: number[], scale: number[]) {
  const n = initial.length;
  let x = initial.map((p, i) => clamp(p, low[i]!, high[i]!));
  let r = residual(x);
  const norm = (v: Float64Array) => v.reduce((sum, a) => sum + a * a, 0);
  let cost = norm(r);
  let damp = .001;
  let normal: number[][] = [];
  let converged = false;
  for (let iteration = 0; iteration < 40; iteration++) {
    const derivatives = x.map((p, i) => {
      const xx = x.slice();
      const delta = scale[i]! * .001 * (p + scale[i]! * .001 > high[i]! ? -1 : 1);
      xx[i]! += delta;
      return residual(xx).map((value, j) => (value - r[j]!) * scale[i]! / delta);
    });
    const dot = (a: Float64Array, b: Float64Array) => a.reduce((sum, value, i) => sum + value * b[i]!, 0);
    normal = derivatives.map(a => derivatives.map(b => dot(a, b)));
    const gradient = derivatives.map(a => -dot(a, r));
    const free = x.map((p, i) => !(p === low[i] && gradient[i]! < 0 || p === high[i] && gradient[i]! > 0));
    if (gradient.every((g, i) => !free[i] || Math.abs(g) < 1e-6)) {
      converged = true;
      break;
    }
    const system = normal.map((row, i) => row.map((v, j) => {
      if (!free[i] || !free[j]) return i === j ? 1 : 0;
      return i === j ? v + damp * Math.max(1, v) : v;
    }));
    const step = solve(system, gradient.map((g, i) => free[i] ? g : 0));
    if (!step) break;
    const candidate = x.map((p, i) => clamp(p + step[i]! * scale[i]!, low[i]!, high[i]!));
    const rr = residual(candidate);
    const cc = norm(rr);
    if (cc < cost) {
      x = candidate;
      r = rr;
      if (cost - cc < 1e-8 * (1 + cost)) {
        converged = true;
        break;
      }
      cost = cc;
      damp = Math.max(1e-8, damp * .3);
    } else {
      damp *= 10;
      if (step.every(s => Math.abs(s) < 1e-7)) {
        converged = true;
        break;
      }
    }
  }
  const inverseColumns = Array.from({ length: n }, (_, i) =>
    normal.length ? solve(normal, scale.map((_, j) => i === j ? 1 : 0)) : null);
  const covariance = inverseColumns.map((column, i) =>
    scale.map((s, j) => (column?.[j] ?? NaN) * s * scale[i]!));
  return { x, covariance, converged };
}

export interface BinSample { mach: number; value: number; seconds: number; uncertainty: number }

/** Treat adjoining samples as a line segment and split dwell at Mach edges. */
export function segmentBins(a: BinSample, b: BinSample, seconds: number, receive: (index: number, row: BinSample) => void) {
  if (!(seconds > 0) || !Number.isFinite(a.value + b.value + a.mach + b.mach)) return;
  const delta = b.mach - a.mach;
  const index = (m: number) => clamp(Math.floor((m * 100 - 20) / 5), 0, BIN_COUNT - 1);
  for (let i = index(Math.min(a.mach, b.mach)); i <= index(Math.max(a.mach, b.mach)); i++) {
    const lo = binEdge(i);
    const hi = binEdge(i + 1);
    if (delta === 0) {
      if (a.mach >= lo && a.mach < hi) receive(i, {
        mach: a.mach, value: (a.value + b.value) / 2, seconds,
        uncertainty: (a.uncertainty + b.uncertainty) / 2,
      });
      continue;
    }
    const u = (lo - a.mach) / delta;
    const v = (hi - a.mach) / delta;
    const from = Math.max(0, Math.min(u, v));
    const to = Math.min(1, Math.max(u, v));
    if (from >= to) continue;
    const m = (from + to) / 2;
    receive(i, { mach: a.mach + m * delta, value: a.value + m * (b.value - a.value),
      seconds: seconds * (to - from), uncertainty: a.uncertainty + m * (b.uncertainty - a.uncertainty) });
  }
}

export function collectBins(fill: (receive: (index: number, row: BinSample) => void) => void) {
  const sums = Array.from({ length: BIN_COUNT }, () => ({ seconds: 0, value: 0, mach: 0, uncertainty: 0 }));
  fill((i, row) => {
    const bin = sums[i]!;
    bin.seconds += row.seconds;
    bin.value += row.seconds * row.value;
    bin.mach += row.seconds * row.mach;
    // Weather, calibration and speed error correlate within each bin.
    bin.uncertainty += row.seconds * row.uncertainty;
  });
  return sums.flatMap((b, i) => b.seconds + 1e-9 >= MIN_SECONDS && b.value > 0
    ? [{ machLow: binEdge(i), machHigh: binEdge(i + 1), seconds: b.seconds,
      mach: b.mach / b.seconds, value: b.value / b.seconds, uncertainty: b.uncertainty / b.seconds }]
    : []);
}
