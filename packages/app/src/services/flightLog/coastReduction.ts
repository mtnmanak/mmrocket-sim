import type { BlueRavenFlight, BlueRavenHigh } from './blueRaven.js';
import {
  BIN_COUNT, COAST_SETTLING_S, G0, GAS_R, MACH_MAX, MACH_MIN, MIN_SECONDS, boundedLeastSquares, clamp, collectBins, hasUsableUncertainty, interp, lowerBound,
  median, medianFilter, segmentBins, smooth, solve, type CoastBin,
} from './coastMath.js';

const EARTH_RADIUS_M = 6_371_000;
const BLOCK_S = .02;
const DEG = Math.PI / 180;
const MAX_ASCENT_S = 180;
const MAX_BACKWARD_DISAGREEMENT = .03;
const ANGLE_UNCERTAINTY_RAD = 3 * DEG;
const ACCELEROMETER_SCALE_UNCERTAINTY = .01;
// Wind, port pressure and the unmeasured air column can bias a pressure-fit speed.
const RESIDUAL_DRAG_FRACTION = .025;
const PRESSURE_LAG_S = .05;
// Rounded up from the equivalent lapse error in the reference comparisons.
const LAPSE_SD_K_PER_M = .0045;
type Vector = [number, number, number];

export interface CoastTemperatureLevel {
  pressurePa: number;
  temperatureK: number;
  /** Relative humidity from 0 to 1. Defaults to dry air. */
  relativeHumidity?: number;
}

export interface CoastConditions {
  gravityMs2: number;
  padAirTemperatureK: number;
  /** Positive for cooling with altitude. Defaults to 0.0065 K/m. */
  lapseKPerM?: number;
  /** Up to 512 distinct pressure levels, in either order. Overrides the lapse column. */
  temperatureProfile?: readonly CoastTemperatureLevel[];
  coastingMassKg: number;
}

interface Speed {
  ms: number;
  timeS: number;
}
interface Estimate extends Speed {
  uncertaintyMs: number;
}
interface PressureApogee {
  timeS: number;
  pressurePa: number;
  heightAglM: number;
}
interface Measurement {
  bins: CoastBin[];
  coastingMassKg: number;
  coastWindow?: { startS: number; endS: number; fitStartS: number };
  pressureApogee?: PressureApogee;
  firstMotionS?: number;
  /** Air-relative speed using the pressure-fit anchor. */
  topSpeed?: Estimate;
  /** Ground-relative three-component LR speed. */
  boardTopSpeed?: Speed;
  /** Speed at the fit anchor, integrated backwards from pressure apogee. */
  backward?: { speedAtFitStartMs: number; speedDisagreementFraction: number; bins: CoastBin[] };
  coastTiltRad?: number;
  calibration?: { zeroG: number; zeroUncertaintyG: number; spinAxisCorrectionRad?: number };
}
export type CoastReduction = Measurement & ({ usable: true } | { usable: false; reasons: string[] });

const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vector, b: Vector): Vector =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a: Vector) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vector): Vector => {
  const n = length(a);
  return [a[0] / n, a[1] / n, a[2] / n];
};

function rotate(w: number, u: Vector, v: Vector): Vector {
  const a = cross(u, v);
  const b = cross(u, a);
  return [v[0] + 2 * (w * a[0] + b[0]), v[1] + 2 * (w * a[1] + b[1]), v[2] + 2 * (w * a[2] + b[2])];
}

function atmosphere(pad: number, kelvin: number, lapse: number, gravity: number) {
  // The dry hydrostatic column above the pad, with an isothermal layer above
  // the troposphere. Altitudes in this reducer are relative to the pad.
  const top = 11000;
  const temperature = (h: number) => kelvin - lapse * Math.min(h, top);
  const troposphereP = (h: number) => lapse === 0 ? pad * Math.exp(-gravity * h / (GAS_R * kelvin))
    : pad * Math.exp(gravity / (GAS_R * lapse) * Math.log1p(-lapse * h / kelvin));
  const pTop = troposphereP(top);
  const tTop = temperature(top);
  return {
    temperature,
    pressure: (h: number) => h <= top ? troposphereP(h) : pTop * Math.exp(-gravity * (h - top) / (GAS_R * tTop)),
    height: (p: number) => p < pTop ? top - GAS_R * tTop / gravity * Math.log(p / pTop)
      : lapse === 0 ? -GAS_R * kelvin / gravity * Math.log(p / pad)
      : -kelvin / lapse * Math.expm1(GAS_R * lapse / gravity * Math.log(p / pad)),
  };
}
type Air = ReturnType<typeof atmosphere>;

function profileAtmosphere(levels: readonly CoastTemperatureLevel[], pad: number, gravity: number): Air | null {
  if (levels.length < 2 || levels.length > 512) return null;
  const rows = [...levels];
  for (const row of rows) {
    if (!row || !(row.pressurePa >= 50 && row.pressurePa <= 310000
      && row.temperatureK >= 150 && row.temperatureK <= 350
      && (row.relativeHumidity ?? 0) >= 0 && (row.relativeHumidity ?? 0) <= 1)) return null;
  }
  rows.sort((a, b) => b.pressurePa - a.pressurePa);
  const logP = rows.map(row => -Math.log(row.pressurePa));
  if (logP.some((p, i) => i > 0 && p <= logP[i - 1]!)) return null;
  const virtual = rows.map(({ pressurePa, temperatureK, relativeHumidity = 0 }) => {
    const saturation = 611.2 * Math.exp(17.67 * (temperatureK - 273.15) / (temperatureK - 29.65));
    return temperatureK / (1 - .378 * Math.min(.2, relativeHumidity * saturation / pressurePa));
  });
  const sea = -Math.log(pad);
  const knots = [sea, ...logP.filter(p => p > -Math.log(pad * .9995))];
  if (knots.at(-1)! < -Math.log(50)) knots.push(-Math.log(50));
  // Integrate the virtual temperature in log pressure, anchored at the
  // measured pad pressure. Between supplied levels use log-pressure interpolation.
  const pressures = [sea];
  const temperatures = [interp(logP, virtual, sea)];
  const heights = [0];
  for (let i = 1; i < knots.length; i++) {
    const from = knots[i - 1]!;
    for (let j = 1; j <= 40; j++) {
      const next = from + (knots[i]! - from) * j / 40;
      const temp = interp(logP, virtual, next);
      const height = heights.at(-1)!;
      heights.push(height + GAS_R * .5 * (temp + temperatures.at(-1)!) * (next - pressures.at(-1)!)
        / (gravity * (1 - 2 * height / EARTH_RADIUS_M)));
      pressures.push(next);
      temperatures.push(temp);
    }
  }
  return {
    temperature: h => interp(heights, temperatures, h),
    pressure: h => Math.exp(-interp(heights, pressures, h)),
    height: p => interp(pressures, heights, -Math.log(p)),
  };
}

function quietPad(high: BlueRavenHigh) {
  const a = high.accelG;
  const from = lowerBound(high.timeS, -1.95);
  const to = lowerBound(high.timeS, -.6);
  if (to - from < 50 || high.timeS[to - 1]! - high.timeS[from]! < .4) return null;
  const mean: Vector = [0, 0, 0];
  const n = to - from;
  const groups = 8;
  let meanVariance = 0;
  for (let axis = 0; axis < 3; axis++) {
    const samples = a[axis]!.subarray(from, to);
    const center = median(Array.from(samples));
    const span = Math.max(.015, 4 * 1.4826 * median(Array.from(samples, x => Math.abs(x - center))));
    const groupMeans = [];
    let sum = 0, sum2 = 0;
    for (let group = 0; group < groups; group++) {
      const first = Math.floor(group * n / groups), end = Math.floor((group + 1) * n / groups);
      let subtotal = 0;
      for (let i = first; i < end; i++) {
        const x = clamp(samples[i]! - center, -span, span);
        subtotal += x;
        sum2 += x * x;
      }
      sum += subtotal;
      groupMeans.push(subtotal / (end - first));
    }
    const offset = sum / n;
    mean[axis] = center + offset;
    const independent = (sum2 - n * offset ** 2) / (n * (n - 1));
    const grouped = groupMeans.reduce((total, value) => total + (value - offset) ** 2, 0) / (groups * (groups - 1));
    meanVariance += Math.max(independent, grouped);
  }
  const padNorm = length(mean);
  // Keep twice the estimated pad-mean error below half of the held-zero allowance.
  if (padNorm < .7 || padNorm > 1.3 || 2 * Math.sqrt(meanVariance) > HELD_ZERO.uncertainty / 2) return null;
  let axis = 0;
  for (let j = 1; j < 3; j++) if (Math.abs(mean[j]!) > Math.abs(mean[axis]!)) axis = j;
  const nose: Vector = [0, 0, 0];
  nose[axis] = Math.sign(mean[axis]!);
  const q = high.quaternion;
  const w = q[0][from]!;
  const u: Vector = [q[1][from]!, q[2][from]!, q[3][from]!];
  const norm = Math.hypot(w, ...u);
  const up = unit(mean);
  return { axis, nose, padNorm, up: norm > .5 ? rotate(w / norm, [u[0] / norm, u[1] / norm, u[2] / norm], up) : up };
}
type Pad = NonNullable<ReturnType<typeof quietPad>>;

function firstMotion(high: BlueRavenHigh, pad: Pad) {
  const t = high.timeS;
  const a = high.accelG[pad.axis]!;
  const from = lowerBound(t, -1.9);
  const to = lowerBound(t, .6);
  const filtered = smooth(a.subarray(from, to), 5);
  // The crossing must continue through the board's launch mark. The last
  // below-threshold sample before it also rules out an isolated igniter bump.
  let lastBelow = -1;
  const mark = lowerBound(t, .05) - from;
  for (let j = 0; j < mark && j < filtered.length; j++)
    if (filtered[j]! * pad.nose[pad.axis]! <= pad.padNorm + .3) lastBelow = j;
  if (lastBelow < 0 || lastBelow + 1 >= mark || mark >= filtered.length
    || t[from + mark]! - t[from + lastBelow + 1]! < .014) return null;
  return t[from + lastBelow + 1]! - .01;
}

interface Block {
  t: number;
  a: Vector;
  gyro: Vector;
  raw: number;
  lateral: number;
  cos: number;
  attitude: [number, number, number, number] | null;
}

function blocks(high: BlueRavenHigh, pad: Pad, endS: number) {
  const t = high.timeS;
  const from = lowerBound(t, -2.1);
  const to = lowerBound(t, endS);
  if (to - from < 50) return null;
  const dts: number[] = [];
  for (let i = from + 1; i < Math.min(from + 1001, to); i++) dts.push(t[i]! - t[i - 1]!);
  const dt = median(dts);
  if (dt > .005 || dt < .0002) return null;
  const size = Math.round(BLOCK_S / dt);
  const out: Block[] = [];
  for (let i = from; i + size <= to; i += size) {
    if ((i > from && t[i]! - t[i - 1]! > .05) || t[i + size - 1]! - t[i]! > .05) return null;
    const a: Vector = [0, 0, 0];
    const gyro: Vector = [0, 0, 0];
    const q: [number, number, number, number] = [0, 0, 0, 0];
    let time = 0;
    for (let k = i; k < i + size; k++) {
      time += t[k]!;
      for (let j = 0; j < 3; j++) {
        a[j]! += high.accelG[j]![k]! / size;
        gyro[j]! += high.gyroRadS[j]![k]! / size;
      }
      let product = 0;
      for (let j = 0; j < 4; j++) product += q[j]! * high.quaternion[j]![k]!;
      for (let j = 0; j < 4; j++) q[j]! += (product < 0 ? -1 : 1) * high.quaternion[j]![k]!;
    }
    const norm = Math.hypot(q[0], q[1], q[2], q[3]);
    const attitude: Block['attitude'] = norm > size / 2 ? [q[0] / norm, q[1] / norm, q[2] / norm, q[3] / norm] : null;
    const nose = attitude ? rotate(attitude[0], [attitude[1], attitude[2], attitude[3]], pad.nose) : null;
    const raw = dot(a, pad.nose);
    out.push({ t: time / size, a, gyro, raw, lateral: Math.sqrt(Math.max(0, dot(a, a) - raw ** 2)),
      attitude, cos: nose ? clamp(dot(nose, pad.up), -1, 1) : NaN });
  }
  return out;
}

function spinProjection(data: Block[], start: number, end: number, pad: Pad) {
  const rotating = data.slice(start, end + 1).filter(b => length(b.gyro) > 150 * DEG);
  if (rotating.length < 25) return undefined;
  const direction = Math.sign(median(rotating.map(b => dot(b.gyro, pad.nose))));
  const sum: Vector = [0, 0, 0];
  for (const b of rotating) for (let j = 0; j < 3; j++) sum[j]! += direction * b.gyro[j]!;
  if (!length(sum)) return undefined;
  const axis = unit(sum);
  const angle = Math.acos(clamp(dot(axis, pad.nose), -1, 1));
  if (angle <= 8 * DEG) {
    for (let i = Math.max(0, start - 25); i <= end; i++) {
      const b = data[i]!;
      b.raw = dot(b.a, axis);
      if (b.attitude) {
        const [w, x, y, z] = b.attitude;
        b.cos = clamp(dot(rotate(w, [x, y, z], axis), pad.up), -1, 1);
      }
      b.lateral = Math.sqrt(Math.max(0, dot(b.a, b.a) - b.raw ** 2));
    }
  }
  return angle;
}

function anchorTilt(data: readonly Block[], index: number) {
  const time = data[index]!.t;
  const angles: number[] = [];
  for (let i = Math.max(0, index - 2); i < Math.min(data.length, index + 3); i++) {
    const block = data[i]!;
    if (Math.abs(block.t - time) <= .031 && Number.isFinite(block.cos)) angles.push(Math.acos(block.cos));
  }
  return angles.length ? median(angles) : null;
}

function apogeeFromPressure(t: Float64Array, p: Float64Array, air: Air, start: number, stop: number) {
  const from = lowerBound(t, start);
  const to = lowerBound(t, stop);
  if (to - from < 12) return null;
  const dt = (t[to - 1]! - t[from]!) / (to - from - 1);
  const raw = p.subarray(from, to);
  const filtered = medianFilter(raw, 2 * Math.min(25, Math.floor(.25 / dt)) + 1);
  const smoothed = smooth(filtered, Math.min(100, Math.max(1, Math.round(1 / dt))));
  let peak = 0;
  for (let i = 1; i < raw.length; i++) if (smoothed[i]! < smoothed[peak]!) peak = i;
  const top = t[from + peak]!;
  // Ignore post-deployment pressure. As in back.py, use a parabola fitted
  // from the last three seconds of ascent, with a bounded vertex.
  const pressure = smooth(filtered, Math.min(20, Math.max(1, Math.round(.2 / dt))));
  const m = Array.from({ length: 3 }, () => [0, 0, 0]);
  const rhs = [0, 0, 0];
  let count = 0;
  for (let i = lowerBound(t, top - 3) - from; i < peak; i++) {
    if (i < 0) continue;
    const x = t[from + i]! - top;
    const row = [1, x, x * x];
    const y = air.height(pressure[i]!);
    for (let j = 0; j < 3; j++) {
      rhs[j]! += row[j]! * y;
      for (let k = 0; k < 3; k++) m[j]![k]! += row[j]! * row[k]!;
    }
    count++;
  }
  const q = count >= 10 ? solve(m, rhs) : null;
  const vertex = q && q[2]! < 0 ? clamp(top - q[1]! / (2 * q[2]!), top - .5, top + 3) : top;
  return { observedS: top, timeS: vertex, pressurePa: smoothed[peak]!, heightAglM: air.height(smoothed[peak]!) };
}

interface StateSample { n: number; z: number; v: number; h: number; speed: number; q: number; mach: number }
type Zero = { g: number; uncertainty: number; held: boolean };
const HELD_ZERO: Zero = { g: 0, uncertainty: .02, held: true };

function fitCoast(data: Block[], start: number, air: Air, pad: Pad, gravity: number,
  pressureT: Float64Array, pressure: Float64Array, boardSpeed: Float64Array, zero: Zero) {
  const anchor = data[start]!.t;
  const end = data[data.length - 1]!.t;
  const obs: { i: number; f: number; p: number; sigma: number }[] = [];
  const t = data.map(b => b.t);
  const stride = Math.max(1, Math.round(.1 / ((pressureT.at(-1)! - pressureT[0]!) / (pressureT.length - 1))));
  const pp = smooth(pressure, Math.min(50, stride));
  for (let j = lowerBound(pressureT, anchor); j < pressureT.length && pressureT[j]! <= end; j += stride) {
    const i = lowerBound(t, pressureT[j]!);
    const f = i ? (pressureT[j]! - t[i - 1]!) / (t[i]! - t[i - 1]!) : 1;
    obs.push({ i, f, p: pp[j]!, sigma: Math.hypot(3, .01 * boardSpeed[j]! ** 2 / gravity) });
  }
  if (obs.length < 10) return null;
  const p0 = interp(pressureT, pp, anchor);
  const h0 = air.height(p0);
  const probe = Math.min(anchor + .7, end);
  const initialSpeed = (air.height(interp(pressureT, pp, probe)) - h0) / (probe - anchor);
  const observedTilt = anchorTilt(data, start);
  const angle = observedTilt ?? 10 * DEG;
  const gl = gravity / G0;
  const state = (x: number[], includeLead = false): StateSample[] => {
    const off = zero.held ? zero.g : x[4]!;
    const n = data.map(b => b.raw * (gl - off) / pad.padNorm + off);
    const direction = clamp(angle + x[3]!, 0, 80 * DEG);
    const s: StateSample[] = Array(data.length);
    const sample = (i: number, z: number, v: number, h: number) => {
      const speed = Math.max(.1, Math.hypot(Math.max(v, 0), h));
      const temp = air.temperature(z);
      s[i] = { n: n[i]!, z, v, h, speed, q: .5 * air.pressure(z) / (GAS_R * temp) * speed ** 2,
        mach: speed / Math.sqrt(1.4 * GAS_R * temp) };
    };
    sample(start, h0 + x[1]!, x[0]!, x[0]! * Math.tan(direction));
    const advance = (i: number, j: number) => {
      const a = s[i]!;
      const dt = t[j]! - t[i]!;
      const speed = Math.max(.5, Math.hypot(a.v, a.h));
      const g = gravity * (1 - 2 * a.z / EARTH_RADIUS_M);
      const av = G0 * n[i]! * a.v / speed - g;
      const ah = G0 * n[i]! * a.h / speed;
      const v = a.v + dt * av;
      const h = a.h + dt * ah;
      const nextSpeed = Math.max(.5, Math.hypot(v, h));
      const nv = a.v + .5 * dt * (av + G0 * n[j]! * v / nextSpeed - g);
      const nh = a.h + .5 * dt * (ah + G0 * n[j]! * h / nextSpeed);
      sample(j, a.z + .5 * dt * (a.v + nv), nv, nh);
    };
    for (let i = start + 1; i < data.length; i++) advance(i - 1, i);
    if (includeLead) for (let i = start - 1; i >= 0; i--) advance(i + 1, i);
    return s;
  };
  const normalization = Math.sqrt(obs.length / 15);
  const residual = (x: number[]) => {
    const s = state(x);
    const r = new Float64Array(obs.length + (zero.held ? 3 : 4));
    for (const [k, { i, f, p, sigma }] of obs.entries()) {
      const b = s[i]!;
      const a = s[i - 1] ?? b;
      const q = a.q + f * (b.q - a.q);
      const z = a.z + f * (b.z - a.z);
      const d = (z - air.height(Math.max(50, p - x[2]! * q))) / (sigma * normalization);
      // Soft-L1 for pressure measurements only. Keep the priors quadratic.
      r[k] = d * Math.sqrt(2 / (Math.hypot(1, d) + 1));
    }
    r[obs.length] = x[1]! / 30;
    r[obs.length + 1] = x[2]! / .03;
    r[obs.length + 2] = x[3]! / (observedTilt === null ? 2 * ANGLE_UNCERTAINTY_RAD : ANGLE_UNCERTAINTY_RAD);
    if (!zero.held) r[obs.length + 3] = (x[4]! - zero.g) / zero.uncertainty;
    return r;
  };
  const initial = [clamp(initialSpeed, 5, 1500), 0, 0, 0];
  const lo = [5, -400, -.12, -20 * DEG];
  const hi = [1500, 400, .12, 20 * DEG];
  const scale = [3, 5, .01, DEG];
  if (!zero.held) { initial.push(zero.g); lo.push(-.25); hi.push(.25); scale.push(.01); }
  const fit = boundedLeastSquares(residual, initial, lo, hi, scale);
  const limits = fit.x.some((p, i) => Math.min(p - lo[i]!, hi[i]! - p) <= .01 * (hi[i]! - lo[i]!));
  return { ...fit, anchor: start, samples: state(fit.x, true), limits, zero: zero.held ? zero.g : fit.x[4]! };
}

function apogeeZero(data: Block[], state: StateSample[], pad: Pad, gravity: number) {
  const near = state.flatMap((s, i) => s.v > 1 && data[i]!.t > data[data.length - 1]!.t - 8
    ? [{ s, raw: data[i]!.raw }] : []);
  const guess = near.filter(({ s }) => -s.n > .06 && -s.n < .5);
  const rate = median((guess.length >= 20 ? guess : near).map(({ s }) => Math.max(-s.n, 1e-4) / s.q));
  const slow = near.filter(({ s }) => rate * s.q < .30);
  if (slow.length < 40 || slow.filter(({ s }) => rate * s.q < .10).length * BLOCK_S < .4) return HELD_ZERO;
  // Finish-matrix blind calibration: extrapolate drag to zero q without a
  // simulated drag table. Vary the Reynolds exponent to carry its uncertainty.
  const reference = median(slow.map(({ s }) => s.q / s.speed));
  const fits = [.12, 0, .25].map(exponent => {
    const scale = gravity / G0 / pad.padNorm;
    const rows = slow.map(({ s, raw }): Vector => [1 - raw / pad.padNorm,
      s.q * (s.q / s.speed / reference) ** -exponent, -scale * raw]);
    let weights = rows.map(() => 1);
    let x: number[] | null = null;
    for (let i = 0; i < 4; i++) {
      const m = [[0, 0], [0, 0]];
      const rhs = [0, 0];
      rows.forEach(([a, b, y], j) => {
        const w = weights[j]!;
        m[0]![0]! += w * a * a;
        m[0]![1]! += w * a * b;
        m[1]![1]! += w * b * b;
        rhs[0]! += w * a * y;
        rhs[1]! += w * b * y;
      });
      m[1]![0] = m[0]![1]!;
      x = solve(m, rhs);
      if (!x) return null;
      const residuals = rows.map(([a, b, y]) => Math.abs(y - a * x![0]! - b * x![1]!));
      const sigma = 1.48 * median(residuals.slice()) + 1e-6;
      weights = residuals.map(r => 1 / Math.max(1, r / (2 * sigma)));
    }
    return x;
  });
  const [base, flat, steep] = fits;
  if (!base || !flat || !steep || base[1]! <= 0 || Math.abs(base[0]!) > .25) return HELD_ZERO;
  return { g: base[0]!, uncertainty: Math.hypot(.004, (flat[0]! - steep[0]!) / 2), held: false };
}

function clipped(high: BlueRavenHigh, from: number, to: number) {
  // These CSVs carry no range flag. A flat trace at an axis peak is
  // evidence of saturation without assuming a hardware rail.
  const start = lowerBound(high.timeS, from);
  const end = lowerBound(high.timeS, to);
  for (const axis of high.accelG) {
    let peak = 0;
    for (let j = start; j < end; j++) peak = Math.max(peak, Math.abs(axis[j]!));
    if (peak < 8) continue;
    let flat = 1;
    for (let j = start + 1; j < end; j++) {
      flat = Math.abs(axis[j]!) >= .985 * peak && Math.abs(axis[j]! - axis[j - 1]!) < .0005 ? flat + 1 : 1;
      if (flat >= 6) return true;
    }
  }
  return false;
}

function coastForceStep(samples: readonly StateSample[]) {
  // Compare force on either side of a possible step, evaluating the earlier
  // drag at the later dynamic pressure. The averages require a sustained change.
  const count = Math.round(.25 / BLOCK_S);
  const gap = Math.round(.06 / BLOCK_S);
  const force = [0];
  const pressure = [0];
  for (const sample of samples) {
    force.push(force.at(-1)! + sample.n);
    pressure.push(pressure.at(-1)! + sample.q);
  }
  for (let i = 2 * count + gap; i + count + gap < samples.length; i++) {
    const from = i - gap, to = i + gap;
    if (samples[from - count]!.mach > .80 || samples[to + count]!.mach < .20) continue;
    const before = (force[from]! - force[from - count]!) / (pressure[from]! - pressure[from - count]!);
    const after = (force[to + count]! - force[to]!) / count;
    const expected = before * (pressure[to + count]! - pressure[to]!) / count;
    if (Math.abs(after - expected) > .12 + .15 * Math.abs(expected)) return true;
  }
  return false;
}

/** Reduce one paired recording. Every result uses the board's elapsed clock. */
export function reduceCoast(flight: BlueRavenFlight, options: CoastConditions): CoastReduction {
  const gravity = options.gravityMs2;
  const kelvin = options.padAirTemperatureK;
  const lapse = options.lapseKPerM ?? .0065;
  const mass = options.coastingMassKg;
  const result: Measurement = { bins: [], coastingMassKg: mass };
  const refuse = (...reasons: string[]): CoastReduction => ({ ...result, usable: false, reasons });
  if (!(gravity >= 8 && gravity <= 12 && kelvin >= 180 && kelvin <= 350
    && lapse >= 0 && lapse <= .012 && Number.isFinite(mass) && mass > 0))
    return refuse('Enter site gravity, ambient pad air temperature and a positive coasting mass.');
  if (flight.pressureApogeeAgrees === false)
    return refuse('The pressure apogee does not agree with the high-rate coast.');
  const { high, low } = flight;
  const time = low.timeS;
  const p = low.pressurePa;
  const pad = quietPad(high);
  const pPad = p.slice(lowerBound(time, -1.95), lowerBound(time, -.6));
  const padPressure = median(pPad);
  if (!pad || pPad.length < 10 || !(padPressure > 0)
    || pPad.at(-1)! - pPad[0]! > 120) return refuse('There is too little quiet pad data before launch.');
  const motion = firstMotion(high, pad);
  if (motion === null) return refuse('Could not locate sustained first motion before the board’s liftoff mark.');
  result.firstMotionS = motion;
  const air = options.temperatureProfile === undefined ? atmosphere(padPressure, kelvin, lapse, gravity)
    : profileAtmosphere(options.temperatureProfile, padPressure, gravity);
  if (!air) return refuse('Enter a valid pressure and air temperature profile.');
  const departure = low.fired.findIndex((v, i) => v !== 0 && time[i]! > motion);
  const deploy = departure < 0 ? Infinity : time[departure]!;
  const last = Math.min(time.at(-1)!, high.timeS.at(-1)!, MAX_ASCENT_S);
  const pressureEnd = Math.min(last, deploy);
  const peak = apogeeFromPressure(time, p, air, Math.max(0, motion), pressureEnd);
  if (!peak) return refuse('The pressure trace does not contain a usable apogee.');
  result.pressureApogee = { timeS: peak.timeS, pressurePa: peak.pressurePa, heightAglM: peak.heightAglM };
  const rawBlocks = blocks(high, pad, Math.min(peak.observedS + .5, pressureEnd));
  if (!rawBlocks) return refuse('The high-rate acceleration is too sparse or has a gap during ascent.');
  const t = rawBlocks.map(b => b.t);
  const raw = rawBlocks.map(b => b.raw);
  const filter = medianFilter(raw, 13);
  const filtered = smooth(raw, 3);
  const launch = lowerBound(t, motion);
  const finish = lowerBound(t, Math.min(peak.observedS, pressureEnd));
  let negative = -1;
  let run = 0;
  for (let i = launch; i < finish; i++) {
    if (filter[i]! < -.06) {
      if (++run >= 5) { negative = i - 4; break; }
    } else run = 0;
  }
  if (negative < 0) return refuse('The acceleration does not show a clean burnout and coast.');
  run = 0;
  for (let i = negative + 5; i < finish; i++) {
    // Brief ejection spikes do not constitute sustained propulsion.
    if (filter[i]! > .3) {
      if (++run >= 5) return refuse('The acceleration trace may contain more than one burn.');
    } else run = 0;
  }
  if (clipped(high, motion, Math.min(peak.observedS, pressureEnd)))
    return refuse('An accelerometer channel clipped during ascent.');
  let deepest = negative;
  for (let i = negative + 1; i < finish && t[i]! < t[negative]! + 3; i++)
    if (filtered[i]! < filtered[deepest]!) deepest = i;
  const start = lowerBound(t, t[deepest]! + COAST_SETTLING_S);
  let stop = Math.min(peak.observedS, deploy, last);
  // Evaluate jolts once per block. Compare the local lateral and axial
  // levels on either side before cutting an otherwise clean coast.
  const baseline = smooth(raw.map(Math.abs), 25);
  const first = lowerBound(high.timeS, t[deepest]! + 1.4);
  const end = lowerBound(high.timeS, stop);
  let block = start;
  let previous = -1;
  for (let i = first; i < end; i++) {
    while (block + 1 < t.length && t[block + 1]! <= high.timeS[i]!) block++;
    if (block === previous || Math.hypot(high.accelG[0][i]!, high.accelG[1][i]!, high.accelG[2][i]!) <= 3 + baseline[block]!) continue;
    previous = block;
    if (block < 30 || block + 30 >= rawBlocks.length) continue;
    const before = rawBlocks.slice(block - 30, block - 5);
    const after = rawBlocks.slice(block + 5, block + 30);
    const a = median(before.map(b => b.raw));
    if (Math.abs(median(after.map(b => b.raw)) - a) > .15 + .4 * Math.abs(a)
      || median(after.map(b => b.lateral)) > .5 + 2 * median(before.map(b => b.lateral))) {
      stop = high.timeS[i]!;
      break;
    }
  }
  const endIndex = lowerBound(t, stop - .1);
  if (endIndex - start < 45) return refuse('There is too little clean upward coast before apogee or deployment.');
  const spin = spinProjection(rawBlocks, start, endIndex - 1, pad);
  const coast = rawBlocks.slice(start, endIndex);
  const startTilt = anchorTilt(rawBlocks, start);
  if (startTilt !== null) result.coastTiltRad = startTilt;
  if (startTilt !== null && startTilt > 25 * DEG)
    return refuse('The rocket flew more than 25° off vertical, so its drag cannot be measured from this log.');
  const speed = time.map((_, i) => Math.hypot(low.velocityMs[0][i]!, low.velocityMs[1][i]!, low.velocityMs[2][i]!));
  let boardPeak = lowerBound(time, Math.max(0, motion));
  for (let i = boardPeak + 1; i < time.length && time[i]! < stop; i++) if (speed[i]! > speed[boardPeak]!) boardPeak = i;
  result.boardTopSpeed = { ms: speed[boardPeak]!, timeS: time[boardPeak]! };
  let anchor = coast.findIndex(b => interp(time, speed, b.t)
    < .90 * Math.sqrt(1.4 * GAS_R * air.temperature(air.height(interp(time, p, b.t)))));
  if (anchor < 0 || anchor > coast.length - 100) anchor = 0;
  let zero = HELD_ZERO;
  let fit = fitCoast(coast, anchor, air, pad, gravity, time, p, speed, zero);
  if (!fit) return refuse('The pressure and acceleration have too few shared coast samples.');
  for (let i = 0; i < 4; i++) {
    zero = apogeeZero(coast, fit.samples, pad, gravity);
    const crossing = fit.samples.findIndex(s => s.mach < .90);
    const next = crossing >= 0 && crossing <= coast.length - 100 ? crossing : anchor;
    const settled = next === anchor && i > 0;
    anchor = next;
    const refit = fitCoast(coast, anchor, air, pad, gravity, time, p, speed, zero);
    if (!refit) break;
    fit = refit;
    if (settled) break;
  }
  const s = fit.samples;
  const k = fit.anchor;
  const fitTilt = anchorTilt(coast, k) ?? startTilt ?? 10 * DEG;
  const angleFraction = 2 * Math.tan(Math.min(80 * DEG, fitTilt)) * ANGLE_UNCERTAINTY_RAD;
  result.coastWindow = { startS: coast[0]!.t, endS: coast[coast.length - 1]!.t, fitStartS: coast[k]!.t };
  result.calibration = { zeroG: fit.zero, zeroUncertaintyG: zero.uncertainty, spinAxisCorrectionRad: spin };
  const backwards = new Float64Array(s.length);
  const tail = s.length - 1;
  const cosine = (a: StateSample) => clamp(a.v / a.speed, .01, 1);
  const decel = (a: StateSample) => gravity * (1 - 2 * a.z / EARTH_RADIUS_M) - a.n * G0 * cosine(a);
  let integ = gravity * (peak.timeS - coast[tail]!.t);
  for (let i = tail; i >= 0; i--) {
    if (i < tail) integ += .5 * (decel(s[i]!) + decel(s[i + 1]!)) * (coast[i + 1]!.t - coast[i]!.t);
    backwards[i] = integ / Math.max(.2, cosine(s[i]!));
  }
  const check: number[] = [];
  const all: number[] = [];
  const binChecks = Array.from({ length: BIN_COUNT }, () => ({ sum: 0, seconds: 0 }));
  const receiveCheck = (index: number, sample: { value: number; seconds: number }) => {
    const bin = binChecks[index]!;
    bin.sum += sample.value * sample.seconds;
    bin.seconds += sample.seconds;
  };
  for (let i = 0; i < s.length; i++) {
    const a = s[i]!;
    if (a.v <= 0 || cosine(a) < .6) continue;
    const difference = backwards[i]! / a.speed - 1;
    const b = s[i - 1];
    if (b && b.v > 0 && cosine(b) >= .6) {
      const dt = coast[i]!.t - coast[i - 1]!.t;
      if (dt <= .05) segmentBins(
        { mach: b.mach, value: backwards[i - 1]! / b.speed - 1, uncertainty: 0, seconds: dt },
        { mach: a.mach, value: difference, uncertainty: 0, seconds: dt }, dt, receiveCheck);
    }
    if (a.mach < MACH_MIN || a.mach >= MACH_MAX) continue;
    all.push(difference);
    if (a.mach >= .4 && a.mach < .8) check.push(difference);
  }
  const agreement = median(check.length ? check : all);
  const speedSd = Math.max(.005 * s[k]!.speed, Math.sqrt(Math.max(0, fit.covariance[0]![0]!)), Math.abs(backwards[k]! - s[k]!.speed));
  const bins = (back: boolean) => collectBins(receive => {
    for (let i = 1; i < s.length; i++) {
      const dt = coast[i]!.t - coast[i - 1]!.t;
      if (dt <= 0 || dt > .05 || s[i]!.v <= 0 || (back && (cosine(s[i]!) < .6 || backwards[i]! <= 0))) continue;
      const row = (j: number) => {
        const a = s[j]!;
        const v = back ? backwards[j]! : a.speed;
        const relative = v / a.speed;
        const q = a.q * relative ** 2;
        const value = -a.n * G0 / q;
        const uncertainty = Math.hypot(
          G0 * zero.uncertainty * Math.abs(1 - coast[j]!.raw / pad.padNorm) / q,
          value * Math.max(.01, 2 * speedSd / v, 2 * Math.abs(agreement)),
          value * 2 / air.temperature(a.z), value * ACCELEROMETER_SCALE_UNCERTAINTY,
          value * angleFraction, value * RESIDUAL_DRAG_FRACTION,
          value * (2 * Math.abs(decel(a)) * PRESSURE_LAG_S / v),
          value * (options.temperatureProfile === undefined ? LAPSE_SD_K_PER_M * Math.max(0, a.z) / air.temperature(a.z) : 0),
        );
        return { mach: a.mach * relative, value, uncertainty, seconds: dt };
      };
      segmentBins(row(i - 1), row(i), dt, receive);
    }
  }).map(({ value, uncertainty, ...bin }) => ({ ...bin, cdaPerMassM2Kg: value, uncertaintyM2Kg: uncertainty }));
  result.bins = bins(false);
  result.backward = { speedAtFitStartMs: backwards[k]!, speedDisagreementFraction: agreement, bins: bins(true) };
  // Plain first-motion integral, translated by the difference at the coast
  // anchor. This preserves measured changes of speed through boost and tailoff.
  const anchorSample = lowerBound(high.timeS, coast[k]!.t);
  const startSample = lowerBound(high.timeS, motion);
  const acceleration = high.accelG[pad.axis]!;
  const zeroG = fit.zero;
  const tilt = rawBlocks.map(b => Number.isFinite(b.cos) ? Math.max(.3, b.cos) : Math.cos(10 * DEG));
  const cos = smooth(tilt, 13);
  const at = (i: number) => {
    const n = acceleration[i]! * pad.nose[pad.axis]! * (gravity / G0 - zeroG) / pad.padNorm + zeroG;
    return G0 * n - gravity * interp(t, cos, high.timeS[i]!);
  };
  let v = 0;
  let best = 0;
  let bestIndex = startSample;
  let prior = at(startSample);
  for (let i = startSample + 1; i <= anchorSample; i++) {
    const a = at(i);
    v += .5 * (prior + a) * (high.timeS[i]! - high.timeS[i - 1]!);
    prior = a;
    if (v > best) { best = v; bestIndex = i; }
  }
  const topSpeed = best - v + s[k]!.speed;
  result.topSpeed = { ms: topSpeed, timeS: high.timeS[bestIndex]!,
    uncertaintyMs: Math.hypot(speedSd, G0 * zero.uncertainty * (coast[k]!.t - high.timeS[bestIndex]!),
      ACCELEROMETER_SCALE_UNCERTAINTY * topSpeed, angleFraction * topSpeed,
      Math.abs(decel(s[k]!)) * PRESSURE_LAG_S) };
  const reasons: string[] = [];
  if (coastForceStep(s)) reasons.push('The coast acceleration changed abruptly, which can indicate thrust or separation.');
  if (result.bins.length < 3) reasons.push('Fewer than three Mach bins contain enough upward coast data.');
  if (!fit.converged || fit.limits || !Number.isFinite(speedSd)) reasons.push('The pressure fit did not settle away from its limits.');
  if (stop < peak.timeS - .5 || peak.timeS > last + .2 || !Number.isFinite(agreement))
    reasons.push('There is no usable backward speed check before deployment or the end of the recording.');
  else if (Math.abs(agreement) > MAX_BACKWARD_DISAGREEMENT)
    reasons.push('The pressure-fit and backward coast speeds disagree by more than 3%.');
  else if (binChecks.some(b => b.seconds + 1e-9 >= MIN_SECONDS && Math.abs(b.sum / b.seconds) > MAX_BACKWARD_DISAGREEMENT))
    reasons.push('The pressure-fit and backward coast speeds disagree by more than 3% in a Mach bin.');
  const usableBins = result.bins.filter(hasUsableUncertainty);
  if (result.bins.length >= 3 && usableBins.length < 3)
    reasons.push('Fewer than three Mach bins have a drag uncertainty of 15% or less.');
  if (reasons.length) return refuse(...reasons);
  return { ...result, usable: true, bins: usableBins,
    backward: { ...result.backward, bins: result.backward.bins.filter(hasUsableUncertainty) } };
}
