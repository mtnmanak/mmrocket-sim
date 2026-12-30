import { interp, lowerBound } from './coastMath.js';

/** Featherweight phone exports. Repeated LR names are deliberately positional. */
const PREFIX = 'Year,Month,Day,Time,Flight_Time_(s),Sync,';
export const BLUE_RAVEN_HIGH_HEADER = PREFIX
  + 'Gyro_X,Gyro_Y,Gyro_Z,Accel_X,Accel_Y,Accel_Z,Quat_1,Quat_2,Quat_3,Quat_4,Aux_Volts,Current';
const CHANNEL = ',LT_AGL1,GT_AGL2,LT_FANG1,GT_FANG2,GT_FUTANG,LT_TVAL1,GT_TVAL2,LT_VEL1,GT_VEL2,LT_BVEL1,GT_BURN,Armed,Reserved,Reserved';
export const BLUE_RAVEN_LOW_HEADER = PREFIX
  + 'Temperature_(F),Baro_Press_(atm),Baro_Altitude_ASL_(feet),Baro_Altitude_AGL_(feet),Batt_Volts,Apo_Volts,Main_Volts,3rd_Volts,4th_Volts,Velocity_Up,Velocity_DR,Velocity_CR,Inertial_Altitude,Inertial_DR_Position,Inertial_CR_position,Tilt_Angle_(deg),Future_Angle_(deg),Roll_Angle_(deg),Reserved_1,Reserved_2,Reserved_3,Rocket_FER_Hex,Apo_FER_Hex,Main_FER_Hex,3rd_FER_Hex,4th_FER_Hex,Liftoff,Apogee,Press_Increasing,Burnout_Coast,Apo_fired,Main_fired,3rd_fired,4th_fired,Normal_Ascent,Accel_Vel_LE_0,ECI_Vvel_le_0,Tilt Exceeded 90deg,Reserved'
  + CHANNEL.repeat(4);

export const BLUE_RAVEN_MAX_BYTES = 64 * 1024 * 1024;
const MAX_ROWS = 2_000_000;
const MAX_LINE = 65_536;
const FT = .3048;
const ATM = 101325;
const DEG = Math.PI / 180;
type Axes = readonly [Float64Array, Float64Array, Float64Array];
interface Samples {
  timeS: Float64Array;
  /** Civil timestamp at board time zero, without a timezone. */
  startClock: { ms: number; resolutionS: number; minuteOnly: boolean };
  syncPhaseMs?: number;
  droppedTimeSteps: number;
  droppedPartialLine: boolean;
}
export interface BlueRavenHigh extends Samples {
  gyroRadS: Axes;
  accelG: Axes;
  quaternion: readonly [Float64Array, Float64Array, Float64Array, Float64Array];
}
export interface BlueRavenLow extends Samples {
  pressurePa: Float64Array;
  boardTemperatureK: Float64Array;
  baroAltitudeM: Float64Array;
  velocityMs: Axes; // up, downrange, crossrange
  tiltRad: Float64Array;
  /** Bit 0–3 correspond to apo, main, third, fourth. */
  fired: Uint8Array;
  /** Bit 0–3 correspond to liftoff, apogee, pressure increasing, burnout/coast. */
  events: Uint8Array;
}
export interface BlueRavenSummary {
  maxVelocityMs?: number;
  maxAltitudeM?: number;
  firstBurnoutS?: number;
  launchDate?: string;
  launchTime?: string;
}
export interface BlueRavenFlight {
  high: BlueRavenHigh;
  low: BlueRavenLow;
  summary?: BlueRavenSummary;
  notes: string[];
  /** False if the boost identifies the pair but the pressure apogee disagrees. */
  pressureApogeeAgrees?: boolean;
  /** The smoothed board altitude at the qualified pressure event, in metres AGL. */
  boardApogeeM?: number;
}
export type BlueRavenResult = { ok: true; flight: BlueRavenFlight } | { ok: false; reason: string };

function checkSize(text: string) {
  if (text.length > BLUE_RAVEN_MAX_BYTES) throw new Error('The file exceeds 64 MiB.');
  if (text.length * 3 <= BLUE_RAVEN_MAX_BYTES) return;
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const next = text.charCodeAt(i + 1);
    if (c >= 0xd800 && c <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      bytes += 4;
      i++;
    } else bytes += c < 128 ? 1 : c < 2048 ? 2 : 3;
    if (bytes > BLUE_RAVEN_MAX_BYTES) throw new Error('The file exceeds 64 MiB.');
  }
}

// CSV records in these exports occupy one physical line. Cap the field count
// before storing fields, and the line size before scanning for escaped quotes.
function fields(line: string, capacity: number): string[] {
  const out: string[] = [];
  let from = 0;
  while (from <= line.length) {
    if (out.length === capacity) throw new Error('Too many columns in a Blue Raven record.');
    let end: number;
    if (line[from] === '"') {
      end = from + 1;
      let closed = false;
      while (end < line.length) {
        if (line[end++] !== '"') continue;
        if (line[end] !== '"') {
          closed = true;
          break;
        }
        end++;
      }
      if (!closed) throw new Error('A quoted CSV field never closes.');
      if (end < line.length && line[end] !== ',') throw new Error('Unexpected text after a quoted CSV field.');
      out.push(line.slice(from + 1, end - 1).replaceAll('""', '"'));
    } else {
      end = line.indexOf(',', from);
      if (end < 0) end = line.length;
      const value = line.slice(from, end);
      if (value.includes('"')) throw new Error('Unexpected quote in a CSV field.');
      out.push(value.trim());
    }
    if (end === line.length) break;
    from = end + 1;
  }
  return out;
}

function* lines(text: string) {
  let from = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (from < text.length) {
    let end = from;
    while (end < text.length && text.charCodeAt(end) !== 10) {
      if (end - from >= MAX_LINE) throw new Error('A Blue Raven record exceeds 64 KiB.');
      end++;
    }
    const terminated = end < text.length;
    const line = text.slice(from, text.charCodeAt(end - 1) === 13 ? end - 1 : end);
    yield { line, terminated };
    from = end + 1;
  }
}

const DECIMAL = /^[+-]?(?:\d{1,20}(?:\.\d{0,20})?|\.\d{1,20})(?:[eE][+-]?\d{1,3})?$/;
function numeric(value: string, min: number, max: number, label = 'numeric field') {
  const n = DECIMAL.test(value) ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < min || n > max)
    throw new Error(`A Blue Raven numeric field (${label}) is invalid or out of range.`);
  return n;
}

function startClock(row: string[], timeS: number): Samples['startClock'] {
  const y = numeric(row[0]!, 2000, 2199);
  const m = numeric(row[1]!, 1, 12);
  const d = numeric(row[2]!, 1, 31);
  const day = Date.UTC(y, m - 1, d);
  if (![y, m, d].every(Number.isInteger) || new Date(day).getUTCDate() !== d)
    throw new Error('The Blue Raven start date or time is invalid.');
  return civilClock(day, row[3]!, timeS);
}

function civilClock(day: number, time: string, timeS = 0): Samples['startClock'] {
  const clock = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{1,2})(?:\.(\d{1,6}))?$/.exec(time);
  if (!clock) throw new Error('The Blue Raven start date or time is invalid.');
  const h = numeric(clock[1] ?? '0', 0, 23);
  const min = numeric(clock[2]!, 0, 59);
  const sec = numeric(clock[3]!, 0, 59) + Number('0.' + (clock[4] ?? '0'));
  return { ms: day + 1000 * (3600 * h + 60 * min + sec - timeS),
    resolutionS: 10 ** -(clock[4]?.length ?? 0), minuteOnly: clock[1] === undefined };
}

type Spec = readonly [index: number, min: number, max: number, scale?: number, offset?: number];
const HR: Spec[] = [
  [6, -1e5, 1e5, DEG], [7, -1e5, 1e5, DEG], [8, -1e5, 1e5, DEG],
  [9, -1000, 1000], [10, -1000, 1000], [11, -1000, 1000],
  [12, -2, 2], [13, -2, 2], [14, -2, 2], [15, -2, 2],
];
const LR: Spec[] = [
  [7, .0001, 3, ATM], [6, -459.67, 500, 5 / 9, 255.3722222222222],
  [9, -1e7, 1e7, FT], [15, -1e6, 1e6, FT], [16, -1e6, 1e6, FT], [17, -1e6, 1e6, FT],
  [21, -360, 360, DEG],
];

function readRate(text: string, expected: 'high'): BlueRavenHigh;
function readRate(text: string, expected: 'low'): BlueRavenLow;
function readRate(text: string, expected: 'high' | 'low'): BlueRavenHigh | BlueRavenLow {
  checkSize(text);
  const rows = lines(text);
  const header = fields(rows.next().value?.line ?? '', 102);
  if (header.at(-1) === '') header.pop();
  if (header[28] === 'Apo_FER_H  ex') header[28] = 'Apo_FER_Hex';
  if (header[44] === 'ECI_Alt_LT_500ft') header[44] = 'Reserved';
  const high = expected === 'high';
  if (header.join(',') !== (high ? BLUE_RAVEN_HIGH_HEADER : BLUE_RAVEN_LOW_HEADER))
    throw new Error(`Expected a Blue Raven ${high ? 'high' : 'low'}-rate header.`);
  const spec = high ? HR : LR;
  let columns = Array.from({ length: spec.length + (high ? 1 : 3) }, () => new Float64Array(1024));
  let kept = 0;
  let count = 0;
  let droppedTimeSteps = 0;
  let droppedPartialLine = false;
  const syncPhases = new Uint32Array(250);
  let syncSamples = 0;
  let clock: Samples['startClock'] | undefined;
  for (const { line, terminated } of rows) {
    if (++count > MAX_ROWS) throw new Error('The file exceeds 2,000,000 data rows.');
    if (!line.trim()) continue;
    const row = fields(line, header.length + 1);
    if (row.length === header.length + 1 && row.at(-1) === '') row.pop();
    if (row.length < header.length && !terminated) {
      droppedPartialLine = true;
      break;
    }
    if (row.length !== header.length) throw new Error('A Blue Raven record has the wrong column count.');
    const time = numeric(row[4]!, -3600, 86400, header[4]);
    if (kept && time <= columns[0]![kept - 1]!) {
      droppedTimeSteps++;
      continue;
    }
    if (kept === columns[0]!.length) columns = columns.map(old => {
      const next = new Float64Array(Math.min(MAX_ROWS, old.length * 2));
      next.set(old);
      return next;
    });
    clock ??= startClock(row, time);
    columns[0]![kept] = time;
    // The millisecond counter wraps every 250 ticks. Older converted exports
    // can omit it. Only use a phase when nearly every observed tick agrees.
    if (kept < 256) {
      const sync = DECIMAL.test(row[5]!) ? Number(row[5]) : NaN;
      if (Number.isInteger(sync) && sync >= 0 && sync < 250) {
        const phase = ((Math.round(1000 * time) - sync) % 250 + 250) % 250;
        syncPhases[phase]!++;
        syncSamples++;
      }
    }
    for (let k = 0; k < spec.length; k++) {
      const [index, min, max, scale = 1, offset = 0] = spec[k]!;
      columns[k + 1]![kept] = numeric(row[index]!, min, max, header[index]) * scale + offset;
    }
    if (!high) {
      for (let k = 0; k < 4; k++) {
        columns[8]![kept]! += (numeric(row[36 + k]!, 0, 1) > 0 ? 1 : 0) << k;
        columns[9]![kept]! += (numeric(row[32 + k]!, 0, 1) > 0 ? 1 : 0) << k;
      }
    }
    kept++;
  }
  if (!clock || kept < 2) throw new Error('A Blue Raven file needs at least two complete, advancing samples.');
  const column = (i: number) => columns[i]!.subarray(0, kept);
  const phase = syncPhases.findIndex(count => count >= .95 * Math.min(kept, 256));
  const common = { timeS: column(0), startClock: clock, droppedTimeSteps, droppedPartialLine,
    syncPhaseMs: syncSamples >= 15 && phase >= 0 ? phase : undefined };
  if (high) return { ...common, gyroRadS: [column(1), column(2), column(3)],
    accelG: [column(4), column(5), column(6)], quaternion: [column(7), column(8), column(9), column(10)] };
  return { ...common, pressurePa: column(1), boardTemperatureK: column(2), baroAltitudeM: column(3),
    velocityMs: [column(4), column(5), column(6)], tiltRad: column(7),
    fired: Uint8Array.from(column(8)), events: Uint8Array.from(column(9)) };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function launchDate(value: string) {
  const parts = /^(\d{1,2})-([a-z]{3})-(\d{2}|\d{4})$/i.exec(value);
  let iso = value;
  if (parts) {
    const month = MONTHS.indexOf(parts[2]!.toLowerCase()) + 1;
    const year = parts[3]!.length === 2 ? '20' + parts[3] : parts[3]!;
    iso = [year, String(month).padStart(2, '0'), parts[1]!.padStart(2, '0')].join('-');
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso) && Number.isFinite(Date.parse(iso))
    && new Date(iso).toISOString().slice(0, 10) === iso) return iso;
  return undefined;
}

export function readBlueRavenSummary(text: string) {
  const summary: BlueRavenSummary = {};
  let skipped = false;
  const quantities = {
    'max velocity': ['maxVelocityMs', 0, 1e6, { '': FT, 'ft/s': FT, 'feet/sec': FT, 'm/s': 1 }],
    'max altitude': ['maxAltitudeM', -1e6, 1e7, { '': FT, ft: FT, feet: FT, m: 1 }],
    'time to first burnout': ['firstBurnoutS', 0, 86400, { '': 1, s: 1, sec: 1 }],
  } as const;
  try {
    checkSize(text);
    const rows = lines(text);
    if (fields(rows.next().value?.line ?? '', 8)[0]!.toLowerCase() !== 'rocket name')
      return { summary, skipped: true };
    let count = 0;
    for (const { line } of rows) {
      if (++count > MAX_ROWS) { skipped = true; break; }
      try {
        const [label, value, separateUnit] = fields(line, 16);
        const [key, labelUnit] = (label ?? '').toLowerCase().split(/[()]/).map(part => part.trim());
        if (key === 'launch date') {
          const date = launchDate(value?.trim() ?? '');
          if (date) summary.launchDate = date;
          else skipped = true;
        } else if (key === 'launch time') {
          const time = value?.trim() ?? '';
          civilClock(0, time);
          summary.launchTime = time;
        } else if (key && Object.hasOwn(quantities, key)) {
          const [field, min, max, units] = quantities[key as keyof typeof quantities];
          const parts = /^([^\s]+)\s*(.*)$/.exec(value?.trim() ?? '');
          const unit = (parts?.[2] || separateUnit || labelUnit || '').trim().toLowerCase();
          // Ignore future unit names while preserving other usable summary fields.
          if (!parts || !Object.hasOwn(units, unit)) skipped = true;
          else summary[field] = numeric(parts[1]!, min, max) * (units as Record<string, number>)[unit]!;
        }
      } catch { skipped = true; }
    }
  } catch { skipped = true; }
  return { summary, skipped };
}

export const BLUE_RAVEN_SUMMARY_NOTE = 'Some Blue Raven summary values could not be read and were skipped.';
export const BLUE_RAVEN_SUMMARY_DATE_NOTE = 'The Blue Raven summary has a different launch date and was skipped.';
const SUMMARY_TIME_NOTE = 'The Blue Raven summary has a different launch time and was skipped.';
export const BLUE_RAVEN_CLOCK_NOTE = 'The two files carry different clock times. Check that both are from the same flight.';
function padReference(high: BlueRavenHigh) {
  const from = lowerBound(high.timeS, -1.95);
  const to = lowerBound(high.timeS, -.6);
  if (from >= to) return null;
  const mean = high.accelG.map(a => a.subarray(from, to).reduce((sum, value) => sum + value, 0) / (to - from));
  const axis = mean.reduce((best, value, a) => Math.abs(value) > Math.abs(mean[best]!) ? a : best, 0);
  return { from, to, mean, axis };
}

function integrateBoost(high: BlueRavenHigh) {
  const pad = padReference(high);
  if (!pad) return null;
  const { axis, mean, to } = pad;
  const padG = mean[axis]!;
  if (!(Math.abs(padG) >= .7 && Math.abs(padG) <= 1.3)) return null;
  const t = high.timeS;
  const axial = high.accelG[axis]!;
  const speed = [0];
  const acceleration = (k: number) => 9.80665 * (axial[k]! / padG - 1);
  let peak = 0;
  let peakTime = 0;
  let burnout = 0;
  let negative: number | undefined;
  for (let i = to + 1; i < t.length && t[i]! <= 180; i++) {
    const dt = t[i]! - t[i - 1]!;
    if (dt > .05) return null;
    const next = speed.at(-1)! + .5 * dt * (acceleration(i - 1) + acceleration(i));
    speed.push(next);
    if (next > peak) { peak = next; peakTime = t[i]!; }
    if (!burnout && peak > 10) {
      if (axial[i]! / padG < -.02) {
        negative ??= t[i]!;
        if (t[i]! - negative >= .035) burnout = negative;
      } else negative = undefined;
    }
    if (burnout && t[i]! > burnout + .35) break;
  }
  return burnout ? { time: t.subarray(to, to + speed.length), speed, peak, peakTime, burnout } : null;
}

const boardSpeed = (low: BlueRavenLow, i: number) => Math.hypot(low.velocityMs[0][i]!, low.velocityMs[1][i]!, low.velocityMs[2][i]!);

function boostOffset(boost: NonNullable<ReturnType<typeof integrateBoost>>, low: BlueRavenLow) {
  const points: { t: number; speed: number }[] = [];
  for (let i = lowerBound(low.timeS, -.4); i < low.timeS.length && low.timeS[i]! <= boost.peakTime + .04; i++)
    points.push({ t: low.timeS[i]!, speed: boardSpeed(low, i) });
  let best = Infinity;
  let offset = 0;
  for (let step = -100; step <= 100; step++) {
    const shift = step * .0025;
    let aa = 0, ab = 0, bb = 0;
    for (const p of points) {
      const match = interp(boost.time, boost.speed, p.t - shift);
      aa += match ** 2;
      ab += match * p.speed;
      bb += p.speed ** 2;
    }
    if (aa <= 0) continue;
    const error = bb - ab ** 2 / aa;
    if (error < best) { best = error; offset = shift; }
  }
  return offset;
}

/** Boost comparison in ground speed, with a common elapsed clock. */
export function compareBlueRavenBoost(high: BlueRavenHigh, low: BlueRavenLow) {
  const boost = integrateBoost(high);
  return boost && scoreBoost(boost, low);
}

function scoreBoost(boost: NonNullable<ReturnType<typeof integrateBoost>>, low: BlueRavenLow) {
  const t = low.timeS;
  const burnout = low.events.findIndex((event, j) => t[j]! >= 0 && t[j]! <= 180 && (event & 8) !== 0);
  if (burnout < 0) return null;
  let peak = 0;
  let peakTime = 0;
  let error = 0;
  let count = 0;
  const end = Math.min(boost.time.at(-1)!, boost.burnout + .25);
  for (let i = lowerBound(t, 0); i < t.length && t[i]! <= end; i++) {
    const speed = boardSpeed(low, i);
    if (speed > peak) { peak = speed; peakTime = t[i]!; }
    error += (interp(boost.time, boost.speed, t[i]!) - speed) ** 2;
    count++;
  }
  if (count < 10 || peak < 10) return null;
  return { peakFraction: Math.abs(boost.peak / peak - 1), peakTimeS: Math.abs(boost.peakTime - peakTime),
    rmsFraction: Math.sqrt(error / count) / peak, burnoutTimeS: Math.abs(boost.burnout - t[burnout]!) };
}

// Rotate a vector by a recorded, normalized quaternion.
function rotateAt(high: BlueRavenHigh, i: number, x: number, y: number, z: number) {
  const [qw, qx, qy, qz] = high.quaternion.map(q => q[i]!);
  const norm = Math.hypot(qw!, qx!, qy!, qz!);
  if (norm < .5) return null;
  const w = qw! / norm, a = qx! / norm, b = qy! / norm, c = qz! / norm;
  const u = 2 * (b * z - c * y), v = 2 * (c * x - a * z), q = 2 * (a * y - b * x);
  return [x + w * u + b * q - c * v, y + w * v + c * u - a * q, z + w * q + a * v - b * u];
}

function tiltMatch(high: BlueRavenHigh, low: BlueRavenLow, end: number) {
  const pad = padReference(high);
  if (!pad) return null;
  const { from, mean, axis } = pad;
  const up = rotateAt(high, from, mean[0]!, mean[1]!, mean[2]!);
  if (!up) return null;
  const norm = Math.hypot(...up);
  const nose = [0, 0, 0];
  nose[axis] = Math.sign(mean[axis]!);
  const angle = (i: number) => {
    const n = rotateAt(high, i, nose[0]!, nose[1]!, nose[2]!);
    if (!n) return NaN;
    const dot = n.reduce((sum, value, j) => sum + value * up[j]!, 0) / norm;
    return Math.acos(Math.max(-1, Math.min(1, dot)));
  };
  const ht = high.timeS, lt = low.timeS;
  let error = 0, count = 0;
  let j = lowerBound(ht, 0);
  for (let i = lowerBound(lt, 0); i < lt.length && lt[i]! <= end; i++) {
    while (j < ht.length && ht[j]! < lt[i]!) j++;
    if (j < 1 || j >= ht.length || ht[j]! - ht[j - 1]! > .05) continue;
    const f = (lt[i]! - ht[j - 1]!) / (ht[j]! - ht[j - 1]!);
    const a = angle(j - 1), b = angle(j);
    const delta = (1 - f) * a + f * b - low.tiltRad[i]!;
    if (!Number.isFinite(delta)) continue;
    error += delta ** 2;
    count++;
  }
  return count >= 10 ? Math.sqrt(error / count) : null;
}
export function blueRavenBoostMismatch(match: NonNullable<ReturnType<typeof compareBlueRavenBoost>>) {
  return Math.max(match.peakFraction / .06, match.peakTimeS / .25, match.rmsFraction / .06, match.burnoutTimeS / .6);
}

const civilDay = (clock: Samples['startClock']) => Math.floor(clock.ms / 86400000);

function clocksAgree(h: Samples['startClock'], l: Samples['startClock']) {
  let difference = Math.abs(h.ms - l.ms) / 1000;
  // Some spreadsheet exports omit the hour. Compare the displayed minutes
  // when both civil dates agree.
  if (h.minuteOnly || l.minuteOnly) {
    difference %= 3600;
    difference = Math.min(difference, 3600 - difference);
  }
  return civilDay(h) === civilDay(l) && difference <= Math.max(.1, h.resolutionS + l.resolutionS);
}

function quietCoastAt(time: Float64Array, axial: Float64Array, apogeeS: number) {
  let started = -1;
  for (let i = lowerBound(time, Math.max(-1, apogeeS - .7)); i < time.length && time[i]! <= apogeeS - .04; i++) {
    if (Math.abs(axial[i]!) >= 1) started = -1;
    else {
      if (started < 0 || time[i]! - time[i - 1]! > .3) started = i;
      if (time[i]! - time[started]! >= .08) return true;
    }
  }
  return false;
}

function checkPair(high: BlueRavenHigh, recording: BlueRavenLow) {
  let low = recording;
  const h = high.startClock;
  const l = low.startClock;
  if (Math.abs(civilDay(h) - civilDay(l)) > 1) throw new Error('The two files have different launch dates.');
  const clocksDiffer = !clocksAgree(h, l);
  const boostTrace = integrateBoost(high);
  const phase = high.syncPhaseMs === undefined || low.syncPhaseMs === undefined ? undefined
    : ((low.syncPhaseMs - high.syncPhaseMs + 375) % 250 - 125) / 1000;
  const estimated = boostTrace ? boostOffset(boostTrace, low) : 0;
  // Resolve the counter wrap using the boost shape when the ambiguity matters.
  const offset = phase === undefined ? estimated : phase + .25 * Math.round((estimated - phase) / .25);
  if (Math.abs(offset) > .05 + 1e-9) throw new Error('The rate files are more than 0.05 s out of step.');
  if (offset) low = { ...low, timeS: low.timeS.map(t => t - offset) };
  const ht = high.timeS;
  const lt = low.timeS;
  if (Math.max(ht[0]!, lt[0]!) > 0 || Math.min(ht[ht.length - 1]!, lt[lt.length - 1]!) <= 0)
    throw new Error('The two files do not overlap around liftoff.');
  const first = lt.findIndex(t => t > 0);
  const charge = low.fired.findIndex((bits, i) => bits !== 0 && lt[i]! > 0);
  const ascentEnd = charge < 0 ? lt.length : charge;
  const radius = 12;
  // Average pressure before locating the event. A brief minimum after
  // ejection can be lower than the pressure at the top of the ascent.
  const pressureMinimum = (end: number) => {
    if (first < 0 || end <= first + 1) return -1;
    const p = low.pressurePa;
    let minimum = Infinity;
    let top = -1;
    let sum = 0;
    for (let i = first; i < Math.min(first + radius + 1, end); i++) sum += p[i]!;
    for (let i = first; i < end; i++) {
      const n = Math.min(i + radius + 1, end) - Math.max(first, i - radius);
      if (sum / n < minimum) { minimum = sum / n; top = i; }
      if (i - radius >= first) sum -= p[i - radius]!;
      if (i + radius + 1 < end) sum += p[i + radius + 1]!;
    }
    return top;
  };
  // Retain the raw minimum for unusually short/sparse device exports.
  let rawTop = -1;
  let fast = -1;
  let speed = 0;
  if (first >= 0) for (let k = first; k < lt.length; k++) {
    if (rawTop < 0 || low.pressurePa[k]! < low.pressurePa[rawTop]!) rawTop = k;
  }
  const a = high.accelG;
  let axis = 0;
  for (let j = 1; j < 3; j++) if (Math.abs(a[j]![0]!) > Math.abs(a[axis]![0]!)) axis = j;
  const axial = a[axis]!;
  const cleanTop = pressureMinimum(ascentEnd);
  const apogee = cleanTop >= 0 && (charge < 0 ? ascentEnd - first > radius
    : lt[charge]! - lt[cleanTop]! >= .3 || quietCoastAt(ht, axial, lt[cleanTop]!)) ? cleanTop : rawTop;
  for (let k = 0; k < apogee; k++) {
    if (lt[k]! < 0) continue;
    const v = Math.hypot(low.velocityMs[0][k]!, low.velocityMs[1][k]!, low.velocityMs[2][k]!);
    if (v > speed) {
      speed = v;
      fast = k;
    }
  }
  if (apogee < 0 || lt[apogee]! > ht[ht.length - 1]! + .2 || fast < 0 || fast >= apogee || speed < 10)
    throw new Error('The two files lack overlapping acceleration and pressure-apogee events.');
  const sign = Math.sign(axial[0]!) || 1;
  let boost = false;
  for (let k = lowerBound(ht, -1), end = Math.min(lt[apogee]! + .2, lt[fast]! + .35); k < ht.length && ht[k]! <= end; k++) {
    if (axial[k]! * sign > 1.4) { boost = true; break; }
  }
  if (!boost)
    throw new Error('The acceleration and velocity records disagree near launch or burnout.');
  // The firmware apogee flag can come from the inertial solution. Check
  // the barometer's event against the other file's low-force coast instead.
  const pressureApogeeAgrees = quietCoastAt(ht, axial, lt[apogee]!);
  const match = boostTrace && scoreBoost(boostTrace, low);
  const strong = match !== null && blueRavenBoostMismatch(match) <= 1;
  if (clocksDiffer && !strong)
    throw new Error('The two files have different clock times and the boost records do not match.');
  if (!pressureApogeeAgrees && !strong)
    throw new Error('The pressure apogee does not agree with the high-rate coast.');
  if (!strong) throw new Error('The acceleration and velocity records do not match through boost.');
  const end = Math.max(lt[fast]! + .25, lt[apogee]! - 2);
  const tilt = tiltMatch(high, low, end);
  if (tilt === null || tilt > 3 * DEG) throw new Error('The tilt records do not match through boost and coast.');
  let boardApogeeM: number | undefined;
  if (pressureApogeeAgrees && cleanTop === apogee) {
    const from = Math.max(first, apogee - radius);
    const to = Math.min(ascentEnd, apogee + radius + 1);
    boardApogeeM = low.baroAltitudeM.subarray(from, to).reduce((sum, altitude) => sum + altitude, 0) / (to - from);
  }
  return { clocksDiffer, pressureApogeeAgrees, low, boardApogeeM };
}

/** Check two already parsed recordings without re-reading CSV. */
export function pairBlueRaven(high: BlueRavenHigh, low: BlueRavenLow, summary?: BlueRavenSummary): BlueRavenResult {
  try {
    const { clocksDiffer, pressureApogeeAgrees, low: alignedLow, boardApogeeM } = checkPair(high, low);
    const notes: string[] = [];
    if (clocksDiffer) notes.push(BLUE_RAVEN_CLOCK_NOTE);
    for (const [name, data] of [['High-rate', high], ['Low-rate', low]] as const) {
      if (data.droppedTimeSteps) notes.push(`${name}: dropped ${data.droppedTimeSteps} duplicate or backwards time steps.`);
      if (data.droppedPartialLine) notes.push(`${name}: dropped an incomplete final line.`);
    }
    if (summary?.launchDate) {
      const day = Date.parse(summary.launchDate);
      const rateClocks = [high.startClock, low.startClock];
      if (!rateClocks.some(clock => civilDay(clock) === day / 86400000)) {
        notes.push(BLUE_RAVEN_SUMMARY_DATE_NOTE);
        summary = undefined;
      } else if (summary.launchTime) {
        const clock = civilClock(day, summary.launchTime);
        if (!rateClocks.some(rate => clocksAgree(rate, clock))) {
          notes.push(SUMMARY_TIME_NOTE);
          summary = undefined;
        }
      }
    }
    return { ok: true, flight: { high, low: alignedLow, summary, notes, pressureApogeeAgrees, boardApogeeM } };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'Could not read the Blue Raven files.' };
  }
}

/** Files may be supplied in either order. A single-rate reader is also exported below. */
export function readBlueRaven(first: string, second: string, summaryText?: string): BlueRavenResult {
  try {
    const header = lines(first).next().value?.line ?? '';
    const lowFirst = fields(header, 102)[6] === 'Temperature_(F)';
    const high = readRate(lowFirst ? second : first, 'high');
    const low = readRate(lowFirst ? first : second, 'low');
    const optional = summaryText === undefined ? undefined : readBlueRavenSummary(summaryText);
    const result = pairBlueRaven(high, low, optional?.summary);
    if (result.ok && result.flight.summary && optional?.skipped) result.flight.notes.push(BLUE_RAVEN_SUMMARY_NOTE);
    return result;
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'Could not read the Blue Raven files.' };
  }
}

export const readBlueRavenHigh = (text: string) => readRate(text, 'high');
export const readBlueRavenLow = (text: string) => readRate(text, 'low');
