import { MAX_STATED_MASS_KG, MAX_DIMENSION_M } from '../tree/schema.js';
import { noteField } from './noteField.js';
import { cautionNote } from './importNotes.js';
import { INITIAL_UNITS, noticeEqual, noticeComparison, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import type { MotorDbEntry } from './motorDb.js';
import { clearCurveCache, flownCurve, isSampleList, MAX_MOTOR_THRUST_N, repairSamples, samplesToMotorSpec, type RepairedMotorSpec } from './thrustcurve.js';
import { parseDecimal } from './xmlUtil.js';
import { backUpUnreadableStore } from './storeBackup.js';
import { parseXml, type XmlElement } from './xmlParse.js';
import { usableMotorMasses } from './motorMass.js';
import { delayOptions } from './motorDelayPolicy.js';
import { EX_MOTOR_COUNT_NOTE, EX_SAMPLE_LIMIT_NOTE, EX_TEXT_LIMIT_NOTE, MAX_EX_IMPORT_MOTORS, MAX_EX_MOTOR_SAMPLES, MAX_EX_TEXT_LENGTH } from './exMotorLimits.js';
import type { MotorSpec } from '@online-openrocket/engine';

/** Delay belongs to each mount; this is the exact curve the design loaded. */
export type ExFlightSnapshot = Omit<MotorSpec, 'ejectionDelay'>;
export const MAX_EX_MOTOR_ID_LENGTH = 1024;

/** Preserve a readable prefix while reserving room for any collision suffix. */
export function boundedExId(id: string, suffix = ''): string {
  return id.slice(0, MAX_EX_MOTOR_ID_LENGTH - suffix.length) + suffix;
}

/**
 * User-imported (EX / experimental) motors from RASP .eng or RockSim .rse
 * files. Imported motors persist in localStorage and appear in the motor
 * browser under the "EX" filter, with the original maker shown in its row.
 * Thrust curves live locally — no
 * network involved.
 */

const KEY = 'online-openrocket.ex-motors.v1';

export interface ExMotor {
  /** "ex:" + slug — namespaced so the loader knows curves are local. */
  motorId: string;
  /** Original library identity, when a file assigns a distinct snapshot id. */
  libraryMotorId?: string;
  designation: string;
  /** Manufacturer string from the file (shown as detail; filter shows "EX"). */
  realManufacturer: string;
  /** mm */
  diameter: number;
  /** mm */
  length: number;
  totalWeightG: number;
  propWeightG: number;
  /** "0,3,5" | "P" (plugged — no ejection charge) | "5,10,P" | "" */
  delays: string;
  samples: { time: number; thrust: number }[];
  /**
   * Optional per-sample TOTAL motor mass (kg), from an .rse that turns RockSim's
   * own mass model off (auto-calc-mass="0") — see rseSampleMassesKg.
   */
  sampleMassesKg?: number[];
  /** Constant manual center of gravity from the motor's forward end, in metres. */
  cgXM?: number;
  /**
   * The nozzle EXIT diameter the `.rse` states, in METRES, when the file gives
   * a plausible one. Absent for every `.eng` (the RASP format has no such
   * field) and for the overwhelming majority of `.rse` files, which state
   * `exitDia="0."`.
   *
   * This is the only nozzle figure an EX motor will ever have: the app's
   * nozzle database covers AeroTech and Loki catalogue motors, and an `ex:` id
   * matches nothing in it. Without this the number in a builder's own file was
   * thrown away and they had to type it back by hand (Eric, 2026-09-21).
   */
  exitDiameterM?: number;
  source: 'eng' | 'rse' | 'snapshot';
  addedAt: number;
  /** Exact loaded data when it differs from the original source definition. */
  flightSnapshot?: ExFlightSnapshot;
  /**
   * Set when the curve came out of a design file's own `thrustcurves/` folder
   * (OpenRocket 26.11), not from a motor file the user imported. Such a motor
   * flies and is saved like any other EX motor, but it stays out of the user's
   * library. Read it through isDesignFileMotor: stored data can hold anything.
   */
  origin?: 'design-file';
}

export const isDesignFileMotor = (ex: { origin?: unknown } | null | undefined): boolean => ex?.origin === 'design-file';

/**
 * The plausible band for a stated nozzle exit, as a fraction of the motor’s
 * own case diameter. MEASURED, not invented: across the 279 rows of the
 * shipped nozzle database that carry both figures, exit ÷ casing runs
 * **0.1664** (AeroTech E16-4W, 4.826 mm on 29 mm) to **0.7094** (AeroTech
 * O5500X-PS, 69.52 mm on 98 mm), median 0.4536. The band below is those
 * bounds with a little air either side.
 */
export const EXIT_MIN_FRACTION_OF_CASE = 0.15;
export const EXIT_MAX_FRACTION_OF_CASE = 0.75;

/**
 * A `.rse`’s `exitDia`, in METRES, or null when it is absent, zero or not
 * believable.
 *
 * **THE UNIT IS MILLIMETRES.** Every linear attribute in the format is —
 * desktop OpenRocket’s own RockSim loader divides `dia`, `len` and each
 * point’s `cg` by 1000 and nothing else — and the one real file on this
 * machine carrying a nonzero value settles it: Klima’s B2 states
 * `dia="18." throatDia="3.6" exitDia="5."`, which is a 5 mm exit and an
 * expansion ratio of 1.93 in millimetres, and absurd in any other unit.
 *
 * **WHY A TWO-SIDED GATE AND NOT JUST "SMALLER THAN THE CASE".** A wrong
 * unit fails SAFE on its own: the term is A_exit × Δp, so a file quoting
 * inches and read as millimetres gives 1/645th of the area and the flight
 * comes out conservative. It is the LOW side that therefore needs the check,
 * and a one-sided "exit < dia" bound would pass 1.5 mm on a 29 mm case
 * without blinking. The high side catches the other real mistake — a case
 * diameter typed into the exit field — which is the only way a unit error
 * can over-credit thrust.
 *
 * A rejected value is DROPPED, not clamped: a number we do not believe is
 * worth less than the blank the user can fill in themselves.
 */
export function exitDiameterFromRse(
  exitDiaMm: number | null, caseDiaMm: number, units: UnitSelection = INITIAL_UNITS,
): { exitDiameterM: number } | { rejected: string } | null {
  if (exitDiaMm === null || exitDiaMm === 0) return null;
  if (!Number.isFinite(exitDiaMm)) return { rejected: '(not a plain decimal number)' };
  if (exitDiaMm < 0) return { rejected: `${exitDiaMm} mm (a negative diameter)` };
  if (!Number.isFinite(caseDiaMm) || caseDiaMm <= 0) return null;
  const f = exitDiaMm / caseDiaMm;
  const [low, high] = exitRangeM(caseDiaMm);
  const exitM = exitDiaMm / 1000;
  if (exitM < low) {
    return { rejected: `${exitDiaMm} mm (only ${(f * 100).toFixed(0)}% of the ${noticeQuantity('motorDimensions', caseDiaMm / 1000, units, { parenthesized: true })} case, which is too small to be an exit plane — if the file means inches, type the value yourself in your own units)` };
  }
  if (exitM > high) {
    return { rejected: `${exitDiaMm} mm (${(f * 100).toFixed(0)}% of the ${noticeQuantity('motorDimensions', caseDiaMm / 1000, units, { parenthesized: true })} case — larger than any nozzle in the database, so it reads like a case diameter rather than an exit)` };
  }
  return { exitDiameterM: exitM };
}
// Keep the stated decimal boundaries inclusive through the mm to m conversion.
const exitRangeM = (caseMm: number) => [
  (caseMm * EXIT_MIN_FRACTION_OF_CASE / 1000) * (1 - 1e-9),
  (caseMm * EXIT_MAX_FRACTION_OF_CASE / 1000) * (1 + 1e-9),
] as const;
const sampleMassInRangeKg = (m: number, totalG: number, propG: number) => Number.isFinite(m) && Number.isFinite(m * 1000)
  && m >= (totalG - propG) * 0.99 / 1000 && m <= totalG / 1000 * 1.01;
const usableSampleMasses = (masses: unknown, count: number, totalG: number, propG: number): masses is number[] =>
  Array.isArray(masses) && masses.length === count
  && masses.every((m: unknown) => finite(m) && sampleMassInRangeKg(m, totalG, propG))
  && massesDoNotRise(masses, totalG / 1000);

const orderedMasses = (ex: ExMotor) => repairSamples(ex.samples).keptIndices.map(i => ex.sampleMassesKg![i]!);
/** Measurement equality is relative to the first/total mass, including at dry mass. */
export function massesDoNotRise(masses: readonly number[], total = masses[0]!): boolean {
  return masses.every((m, i) => {
    const previous = i === 0 ? total : masses[i - 1]!;
    return finite(m) && m >= 0 && (m <= previous || noticeEqual(total + (m - previous), total));
  });
}

function storedMassNote(name: string, notes?: string[]): void {
  const note = `EX motor ${noteField(name, 160)}: its stored per-point masses were inconsistent; the burn-off mass curve is used.`;
  if (notes && !notes.includes(note)) notes.push(note);
}

/** Drop inconsistent optional masses; retain one aligned, flyable sample series. */
export function repairFlightSnapshot<T extends ExFlightSnapshot>(snapshot: T, notes?: string[], header?: Pick<ExMotor, 'totalWeightG' | 'propWeightG'>, force = false): T {
  // A captured, already-valid curve may intentionally differ from its source.
  if (!force && validFlightSnapshot(snapshot)) return snapshot;
  // An out-of-range snapshot is refused as a whole. Do not feed its weights
  // into the bounded burn-off converter while trying an optional repair.
  if (!motorWithinRepresentabilityLimits(snapshot)) return snapshot;
  // Retain unrecoverable snapshots for the caller's whole-motor refusal.
  if (!repairableSnapshot(snapshot, header, header ? MAX_STATED_MASS_KG : Infinity)) return snapshot;
  const total = header ? header.totalWeightG / 1000 : snapshot.masses[0]!;
  const dry = header ? (header.totalWeightG - header.propWeightG) / 1000 : Math.min(total, snapshot.masses.at(-1)!);
  if (!usableMotorMasses(header?.totalWeightG ?? total * 1000, header?.propWeightG ?? (total - dry) * 1000)) return snapshot;
  const samples = snapshot.times.map((time, i) => ({ time, thrust: snapshot.thrusts[i]! }));
  const fallback = samplesToMotorSpec({ motorId: 'ex:snapshot', manufacturerAbbrev: 'EX', commonName: snapshot.designation,
    impulseClass: '', avgThrustN: 0, maxThrustN: 0, totImpulseNs: 0, burnTimeS: 0, availability: 'regular',
    designation: snapshot.designation, diameter: snapshot.diameter * 1000,
    length: snapshot.length * 1000, totalWeightG: header ? header.totalWeightG : total * 1000,
    propWeightG: header ? header.propWeightG : (total - dry) * 1000 }, samples, Infinity);
  storedMassNote(snapshot.designation, notes);
  return { ...snapshot, times: fallback.times, thrusts: fallback.thrusts, masses: fallback.masses };
}

export function repairStoredExMotor(ex: ExMotor, notes?: string[]): ExMotor {
  const badPoints = ex.sampleMassesKg !== undefined
    && (!Array.isArray(ex.sampleMassesKg) || ex.sampleMassesKg.length !== ex.samples.length
      || !usableSampleMasses(orderedMasses(ex), repairSamples(ex.samples).samples.length, ex.totalWeightG, ex.propWeightG));
  const flightSnapshot = ex.flightSnapshot && repairFlightSnapshot(ex.flightSnapshot, undefined, ex, badPoints);
  if (badPoints || flightSnapshot !== ex.flightSnapshot) storedMassNote(ex.designation, notes);
  return { ...ex, ...(badPoints ? { sampleMassesKg: undefined } : {}), ...(flightSnapshot ? { flightSnapshot } : {}) };
}
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const positive = (v: unknown): v is number => finite(v) && v > 0;
/** Upper bounds only: legacy shape/curve repair remains the caller's policy. */
export function motorWithinRepresentabilityLimits(spec: Pick<MotorSpec, 'diameter' | 'length' | 'masses'>): boolean {
  return (!finite(spec.diameter) || spec.diameter <= MAX_DIMENSION_M)
    && (!finite(spec.length) || spec.length <= MAX_DIMENSION_M)
    && (!Array.isArray(spec.masses) || spec.masses.every((m: unknown) => !finite(m) || m <= MAX_STATED_MASS_KG));
}
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** A stored EX definition with a readable mass, size or thrust above the simulator's limits (mm/g, or the snapshot's m/kg). */
export function exMotorBeyondLimits(v: unknown): boolean {
  if (!record(v)) return false;
  const over = (x: unknown, limit: number, scale = 1) => finite(x) && x / scale > limit;
  const snap = v['flightSnapshot'];
  return over(v['diameter'], MAX_DIMENSION_M, 1000) || over(v['length'], MAX_DIMENSION_M, 1000)
    || over(v['totalWeightG'], MAX_STATED_MASS_KG, 1000) || over(v['propWeightG'], MAX_STATED_MASS_KG, 1000)
    || (Array.isArray(v['sampleMassesKg']) && v['sampleMassesKg'].some((m: unknown) => over(m, MAX_STATED_MASS_KG)))
    || (Array.isArray(v['samples']) && v['samples'].some((s: unknown) => record(s) && over(s['thrust'], MAX_MOTOR_THRUST_N)))
    || (record(snap) && Array.isArray(snap['thrusts']) && snap['thrusts'].some((f: unknown) => over(f, MAX_MOTOR_THRUST_N)))
    || (record(snap) && (over(snap['diameter'], MAX_DIMENSION_M) || over(snap['length'], MAX_DIMENSION_M)
      || (Array.isArray(snap['masses']) && snap['masses'].some((m: unknown) => over(m, MAX_STATED_MASS_KG)))));
}

/** Dec26:S1c-g1: text has a separate limit from curve points. */
export function exMotorTextRefusal(v: unknown): string | null {
  if (!record(v)) return null;
  const tooLong = (value: unknown) => typeof value === 'string' && value.length > MAX_EX_TEXT_LENGTH;
  if ([v['designation'], v['realManufacturer'], v['delays']].some(tooLong)) return EX_TEXT_LIMIT_NOTE;
  const limit = `${MAX_EX_TEXT_LENGTH.toLocaleString('en-US')} characters`;
  const snapshot = v['flightSnapshot'];
  if (record(snapshot) && tooLong(snapshot['designation'])) return `its loaded name is longer than ${limit}`;
  if (typeof v['motorId'] === 'string' && v['motorId'].length > MAX_EX_MOTOR_ID_LENGTH) {
    return `its motor ID is longer than ${MAX_EX_MOTOR_ID_LENGTH.toLocaleString('en-US')} characters`;
  }
  if (tooLong(v['libraryMotorId'])) return `its library ID is longer than ${limit}`;
  return null;
}

/** Keep just the fields read by the motor loader, curve repair and exporter. */
export function knownExMotorFields(ex: ExMotor): ExMotor {
  const { motorId, libraryMotorId, designation, realManufacturer, diameter, length, totalWeightG, propWeightG,
    delays, samples, sampleMassesKg, cgXM, exitDiameterM, source, addedAt, origin, flightSnapshot } = ex;
  // Old arrays can carry an invalid mass on a discarded point. Preserve the
  // aligned values while leaving a scalar placeholder for the repair checks.
  const numericMasses = (values: number[]) => values.every(Number.isFinite)
    ? values : values.map(value => finite(value) ? value : NaN);
  const snapshot = flightSnapshot && {
    designation: flightSnapshot.designation, diameter: flightSnapshot.diameter, length: flightSnapshot.length,
    times: flightSnapshot.times, thrusts: flightSnapshot.thrusts, masses: numericMasses(flightSnapshot.masses), cgX: flightSnapshot.cgX,
  };
  // In the order in which the readers write them, so that a saved file stays the same text.
  return { motorId, designation, realManufacturer, diameter, length, totalWeightG, propWeightG, delays,
    samples: samples.map(({ time, thrust }) => ({ time, thrust })),
    ...(sampleMassesKg !== undefined ? { sampleMassesKg: Array.isArray(sampleMassesKg) ? numericMasses(sampleMassesKg) : [] } : {}),
    ...(cgXM !== undefined ? { cgXM } : {}), ...(exitDiameterM !== undefined ? { exitDiameterM } : {}),
    source, addedAt, ...(origin === 'design-file' ? { origin } : {}), ...(snapshot ? { flightSnapshot: snapshot } : {}),
    ...(typeof libraryMotorId === 'string' ? { libraryMotorId } : {}) };
}

/** A stored source at the raw limit may gain an origin when loaded, as in v0.227. */
export function validExMotor(v: unknown): v is ExMotor {
  return validateExMotor(v, false);
}

export function validImportedExMotor(v: unknown): v is ExMotor {
  return validateExMotor(v, true);
}

function validateExMotor(v: unknown, freshImport: boolean): v is ExMotor {
  if (!validExMotorFields(v)) return false;
  const curve = flownCurve(v.samples).samples;
  return (!freshImport || curve.length <= MAX_EX_MOTOR_SAMPLES) && hasDistinctThrustPoints(v.samples, curve)
    && (v.flightSnapshot === undefined || repairableSnapshot(v.flightSnapshot, v));
}

/** Archive screening before separately naming legacy curves that cannot fly. */
export function validExMotorFields(v: unknown): v is ExMotor {
  if (!record(v)) return false;
  const totalG = v['totalWeightG'];
  const propG = v['propWeightG'];
  return typeof v['motorId'] === 'string' && v['motorId'].startsWith('ex:') && v['motorId'].length <= MAX_EX_MOTOR_ID_LENGTH
    && (v['flightSnapshot'] === undefined || validFlightSnapshotFields(v['flightSnapshot']))
    && typeof v['designation'] === 'string' && v['designation'].length > 0
    && typeof v['realManufacturer'] === 'string' && typeof v['delays'] === 'string'
    && positive(v['diameter']) && v['diameter'] / 1000 <= MAX_DIMENSION_M
    && positive(v['length']) && v['length'] / 1000 <= MAX_DIMENSION_M
    && (v['cgXM'] === undefined || (finite(v['cgXM']) && v['cgXM'] >= 0 && v['cgXM'] <= v['length'] / 1000))
    && positive(totalG) && totalG / 1000 <= MAX_STATED_MASS_KG
    && positive(propG) && propG / 1000 <= MAX_STATED_MASS_KG && propG <= totalG
    && (!Array.isArray(v['sampleMassesKg']) || v['sampleMassesKg'].every((m: unknown) => !finite(m) || m <= MAX_STATED_MASS_KG))
    && finite(v['addedAt']) && (v['source'] === 'eng' || v['source'] === 'rse'
      || (v['source'] === 'snapshot' && v['flightSnapshot'] !== undefined))
    && Array.isArray(v['samples']) && v['samples'].length >= 2 && v['samples'].length <= MAX_EX_MOTOR_SAMPLES
    // Negative samples cannot fly; refuse them before the kernel (audit 2026-10-11, S1c-4).
    && v['samples'].every((s: unknown) => record(s) && finite(s['time']) && s['time'] >= 0
      && finite(s['thrust']) && s['thrust'] >= 0 && s['thrust'] <= MAX_MOTOR_THRUST_N)
    && (v['exitDiameterM'] === undefined || (positive(v['exitDiameterM'])
      && v['exitDiameterM'] >= exitRangeM(v['diameter'])[0] && v['exitDiameterM'] <= exitRangeM(v['diameter'])[1]));
}

function hasDistinctThrustPoints(samples: { time: number; thrust: number }[], curve = flownCurve(samples).samples): boolean {
  return curve.length >= 2 && curve[curve.length - 1]!.time > 0
    && isSampleList(curve)
    && curve.some(p => p.thrust > 0)
    && curve.every((p, i) => Number.isFinite(p.time) && (i === 0 || p.time > curve[i - 1]!.time));
}

/** Exact loaded data is accepted only when every array can fly unchanged. */
export function validFlightSnapshot(v: unknown): v is ExFlightSnapshot {
  return repairableSnapshot(v) && v.masses.length === v.times.length
    && v.masses.every(m => finite(m) && m >= 0 && Number.isFinite(m * 1000))
    && massesDoNotRise(v.masses);
}

function repairableSnapshot(v: unknown, header?: Pick<ExMotor, 'totalWeightG' | 'propWeightG'>, maxMass = MAX_STATED_MASS_KG): v is ExFlightSnapshot {
  return validFlightSnapshotFields(v, maxMass) && v.cgX >= 0 && v.cgX <= v.length
    && Number.isFinite(v.diameter * 1000) && Number.isFinite(v.length * 1000)
    && isSampleList(v.times.map((time, i) => ({ time, thrust: v.thrusts[i]! })))
    && (header !== undefined || (positive(v.masses[0]) && Number.isFinite(v.masses[0] * 1000)
      && finite(v.masses.at(-1)) && massesDoNotRise([v.masses[0], v.masses.at(-1)!])));
}

/** Specific per-motor failure after the shared structural gate. */
export function exMotorFlightProblem(ex: ExMotor): string {
  if (!ex.samples.some(p => p.thrust > 0)) return 'no positive thrust in the source curve';
  const source = flownCurve(ex.samples).samples;
  if (!hasDistinctThrustPoints(ex.samples, source)) return 'source thrust curve has fewer than two distinct thrust points or non-finite integrated impulse';
  const s = ex.flightSnapshot;
  const samples = s ? s.times.map((time, i) => ({ time, thrust: s.thrusts[i]! })) : source;
  if (!samples.some(p => p.thrust > 0)) return 'no positive thrust';
  if (!Number.isFinite(totals(samples).impulse)) return 'integrated impulse is not finite';
  if (!hasDistinctThrustPoints(samples)) return 'fewer than two distinct thrust points';
  if (s && (s.cgX < 0 || s.cgX > s.length)) return 'captured CG outside the motor';
  if (s && (!Number.isFinite(s.diameter * 1000) || !Number.isFinite(s.length * 1000))) return 'converted dimensions are not finite';
  if ((s?.masses ?? ex.sampleMassesKg ?? []).some(m => !Number.isFinite(m * 1000))) return 'converted per-point masses are not finite';
  return 'per-point masses contradict the motor mass or rise outside the measurement band';
}

function validFlightSnapshotFields(v: unknown, maxMass = MAX_STATED_MASS_KG): v is ExFlightSnapshot {
  if (!record(v) || typeof v['designation'] !== 'string' || !v['designation']
    || !positive(v['diameter']) || v['diameter'] > MAX_DIMENSION_M
    || !positive(v['length']) || v['length'] > MAX_DIMENSION_M || !finite(v['cgX'])) return false;
  const times = v['times'], thrusts = v['thrusts'], masses = v['masses'];
  return Array.isArray(times) && times.length >= 2 && times.length <= MAX_EX_MOTOR_SAMPLES
    && times[0] === 0
    && times.every((t: unknown, i: number) => finite(t) && t >= 0 && (i === 0 || t > times[i - 1]))
    && Array.isArray(thrusts) && thrusts.length === times.length && thrusts.every((f: unknown) => finite(f) && f >= 0 && f <= MAX_MOTOR_THRUST_N)
    && Array.isArray(masses) && masses.every((m: unknown) => !finite(m) || m <= maxMass);
}

/**
 * The library as last CHANGED, while that change is not in storage — null
 * whenever storage holds the current list (audit 2026-09-22).
 *
 * A failed write used to be swallowed, and every reader goes back to
 * localStorage (fetchMotorSpec's `getExMotor` among them), so a motor the
 * notice had just called imported could not fly even in the same session:
 * "Imported motor … is no longer stored". Holding the list here keeps it
 * flying until the page goes away, which is exactly what the notice says.
 */
let unstored: ExMotor[] | null = null;

/** The identity fields a Save writes, checked without today's flight-data refusals. */
export type ExMotorIdentity = Pick<ExMotor, 'motorId' | 'designation' | 'realManufacturer'>;

export function validExMotorIdentity(v: unknown): v is ExMotorIdentity {
  return record(v) && typeof v['motorId'] === 'string' && v['motorId'].startsWith('ex:')
    && v['motorId'].length <= MAX_EX_MOTOR_ID_LENGTH
    && typeof v['designation'] === 'string' && !!v['designation']
    && typeof v['realManufacturer'] === 'string';
}

/**
 * A stored EX definition (a motor spec's or an unmatched reference's
 * `exDefinition`) that Save can write and compare: the identity a Save writes
 * and the samples exMotorIdentity reads. Deliberately not today's whole
 * validExMotor: a definition an older build captured can fail a later refusal
 * while every reader copes (cloud session 10).
 */
export function validStoredExDefinition(v: unknown): boolean {
  const samples = record(v) ? v['samples'] : undefined;
  return validExMotorIdentity(v) && Array.isArray(samples) && samples.every(record);
}

/** Save can retain a legacy maker even when its curve cannot be loaded (audit 2026-10-11, S1c-5 integration). */
export type ExLibraryEntry = ExMotorIdentity & Partial<ExMotor>;

export function loadExMotorIdentities(): ExMotorIdentity[] {
  return readExLibrary(false);
}

/** Save can compare loadable curves and still name makers from refused definitions. */
export function loadExMotorExportLibrary(): ExLibraryEntry[] {
  return readExLibrary(true);
}

function readExLibrary(includeCurves: boolean): ExLibraryEntry[] {
  try {
    const list: unknown = unstored ?? JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(list)) return [];
    return list.flatMap((value: unknown) => {
      if (!validExMotorIdentity(value)) return [];
      if (includeCurves && validExMotor(value)) return [libraryMotor(knownExMotorFields(value))];
      // Export metadata only: never expose rejected curves to a motor loader.
      return [{ motorId: value.motorId, designation: value.designation, realManufacturer: value.realManufacturer,
        ...('delays' in value && typeof value.delays === 'string' ? { delays: value.delays } : {}) }];
    });
  } catch {
    return [];
  }
}

export function designFileMotorIdPrefix(id: string): string | undefined {
  return /^ex:file-[0-9a-f]{32}-/.exec(id)?.[0];
}

function libraryMotor(motor: ExMotor): ExMotor {
  if (!Object.hasOwn(motor, 'origin')) return motor;
  const { origin: _origin, ...ordinary } = motor;
  return ordinary;
}

let pendingIdRepairs = 0;
let pendingIdVariants = false;
let unsavedIdRepair: { before: string; after: string } | null = null;
const ID_REPAIR_KEY = `${KEY}.id-repairs`;

function storedIdRepairs(): { count: number; hasVariants: boolean } {
  const [storedCount, kind] = (localStorage.getItem(ID_REPAIR_KEY) ?? '').split(':');
  const count = Number(storedCount);
  return Number.isSafeInteger(count) && count > 0
    ? { count, hasVariants: kind !== 'identical' }
    : { count: 0, hasVariants: false };
}

function rememberSavedIdRepairs(): void {
  unsavedIdRepair = null;
  if (!pendingIdRepairs) return;
  try {
    const saved = storedIdRepairs();
    const kind = saved.hasVariants || pendingIdVariants ? '' : ':identical';
    localStorage.setItem(ID_REPAIR_KEY, `${saved.count + pendingIdRepairs}${kind}`);
    pendingIdRepairs = 0;
    pendingIdVariants = false;
  } catch { /* Keep the notice in memory if the marker cannot be saved. */ }
}

export function acknowledgeExMotorIdRepair(): void {
  pendingIdRepairs = 0;
  pendingIdVariants = false;
  try { localStorage.removeItem(ID_REPAIR_KEY); } catch { /* Storage may be unavailable. */ }
}

const storedMassText = (value: unknown): string => value !== null && typeof value === 'object'
  ? Array.isArray(value) ? 'list' : 'object'
  : noteField(String(value));

export function loadExMotors(notes?: string[], units: UnitSelection = INITIAL_UNITS, acknowledgeRepair = true): ExMotor[] {
  const unreadable = () => {
    if (notes) cautionNote(notes, 'I15.ex-library-unreadable', 'The stored motor library could not be read. Its data was left in this browser. Keep the original .eng, .rse or .txt files so you can re-import the motors you need.');
    return [];
  };
  const noteIdRepair = () => {
    if (!notes) return;
    let saved = { count: 0, hasVariants: false };
    try { saved = storedIdRepairs(); } catch { /* The in-memory notice remains available. */ }
    const count = pendingIdRepairs + saved.count;
    if (!count) return;
    cautionNote(notes, 'I15.ex-library-ids', `Some older motor library entries had a shared ID. The app gave ${count === 1 ? 'the later entry its own ID' : `${count} later entries their own IDs`} so each row loads separately.`
      + (pendingIdVariants || saved.hasVariants ? ' Check the curve when choosing a variant.' : '')
      + (unsavedIdRepair ? ' Browser storage did not save the new IDs.' : ''));
    if (acknowledgeRepair) acknowledgeExMotorIdRepair();
  };
  if (unstored) {
    // V257-3: disk can accept the ID repair before it has room for the import.
    try {
      if (unsavedIdRepair && localStorage.getItem(KEY) === unsavedIdRepair.before) {
        localStorage.setItem(KEY, unsavedIdRepair.after);
        rememberSavedIdRepairs();
      }
    } catch { /* Keep the repaired list and new imports available in memory. */ }
    noteIdRepair();
    return unstored;
  }
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) {
      unsavedIdRepair = null;
      acknowledgeExMotorIdRepair();
      return [];
    }
    if (unsavedIdRepair && raw !== unsavedIdRepair.before) {
      pendingIdRepairs = 0;
      pendingIdVariants = false;
      unsavedIdRepair = null;
    }
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return unreadable();
    const reserved = new Set(list.flatMap(value => validExMotorIdentity(value) ? [value['motorId']] : []));
    const firstById = new Map<string, ExMotor>();
    const nextSuffix = new Map<string, number>();
    const valid: ExMotor[] = [];
    let idRepairs = 0;
    let hasVariants = false;
    for (const [index, value] of list.entries()) {
      if (validExMotor(value)) {
        let entry = value;
        const first = firstById.get(value.motorId);
        if (first) {
          let suffix = nextSuffix.get(value.motorId) ?? 2;
          let id: string;
          do { id = boundedExId(value.motorId, `~${suffix++}`); } while (reserved.has(id));
          nextSuffix.set(value.motorId, suffix);
          reserved.add(id);
          const alias = value.libraryMotorId
            ?? (value.designation === first.designation && value.realManufacturer === first.realManufacturer ? value.motorId : undefined);
          entry = { ...value, motorId: id, ...(alias !== undefined ? { libraryMotorId: alias } : {}) };
          list[index] = entry;
          idRepairs++;
          hasVariants ||= exMotorIdentity(first) !== exMotorIdentity(value);
        } else {
          firstById.set(value.motorId, value);
        }
        valid.push(repairStoredExMotor(libraryMotor(knownExMotorFields(entry)), notes));
        continue;
      }
      // The browser reports these once on opening; routine library lookups
      // only refuse them, without repeating notices (audit 2026-10-11, S1c-5).
      if (notes) {
        const designation = record(value) && typeof value['designation'] === 'string' ? value['designation'] : '';
        const name = /[^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(designation)
          ? noteField(designation, 160).trim() || '(unnamed)' : '(unnamed)';
        const reason = !record(value) ? null
          : !finite(value['totalWeightG']) ? `loaded mass “${storedMassText(value['totalWeightG'])}” is not a finite number`
            : !finite(value['propWeightG']) ? `propellant mass “${storedMassText(value['propWeightG'])}” is not a finite number`
              : massProblem(value['propWeightG'], value['totalWeightG'], units)
                ?? (validExMotorFields(value) ? exMotorFlightProblem(value) : null);
        cautionNote(notes, 'I15.stored-ex-refused', `Stored EX motor ${noteField(name)} was not loaded: ${reason ?? 'invalid dimensions, curve or motor fields'}. Re-import its original .eng, .rse or .txt file.`);
      }
    }
    if (idRepairs) {
      if (raw !== unsavedIdRepair?.before) {
        pendingIdRepairs += idRepairs;
        pendingIdVariants ||= hasVariants;
      }
      const after = JSON.stringify(list);
      try { localStorage.setItem(KEY, after); rememberSavedIdRepairs(); }
      catch { unsavedIdRepair = { before: raw, after }; }
    }
    noteIdRepair();
    return valid;
  } catch {
    return unreadable();
  }
}

/** A library write: the list as it now stands, and whether it reached storage. */
export interface ExLibraryWrite {
  motors: ExMotor[];
  stored: boolean;
  /** Not written because the stored library is not a list the app can read and could not be copied aside; it was left unchanged. */
  unreadable?: true;
  /** Unreadable stored data was copied aside, even if the subsequent write failed. */
  backedUp?: true;
  partlyBackedUp?: true;
}

export const exLibraryBackupNote = (write: ExLibraryWrite): string => !write.stored
  ? 'Unreadable motor data was set aside in a recovery copy in this browser. No new library was saved.'
  : write.partlyBackedUp
  ? 'Refused motor entries were set aside in a recovery copy in this browser. The rest of the library was kept.'
  : 'The stored motor library could not be read. The app kept a copy of it in this browser and started a new library.';

// A re-import keeps its id; mounted nozzle consumers must still refresh
// even without a parent render (audit 2026-10-11, S3c-2).
let revision = 0;
const listeners = new Set<() => void>();
export const exMotorRevision = () => revision;
export function subscribeExMotors(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function changedLibrary(): void {
  revision++;
  for (const listener of listeners) listener();
}

/**
 * THE STORED ENTRIES A WRITE KEEPS (cloud session 20, the My parts rule of audit
 * S7-3). loadExMotors refuses entries that fail validExMotor (a damaged one, or
 * one a newer build wrote) and reads a non-list as empty; add, delete and
 * restore wrote what it returned, so one write erased them. They are kept
 * in a raw backup before being dropped. If that copy fails they stay ahead
 * of the library, unless this write stores or removes their motor id. A
 * stored value that is not a list the app can read is copied to its side key
 * first and the write starts a new library (`backedUp`; cloud session 20);
 * null, and nothing may be written over it, when that copy cannot be made.
 * Blocked storage reads as empty, so the write fails as it always did.
 */
function refusedStoredEntries(ids: ReadonlySet<string>): { kept: unknown[]; backedUp: boolean; partlyBackedUp?: true } | null {
  let raw: string | null;
  try { raw = localStorage.getItem(KEY); } catch { return { kept: [], backedUp: false }; }
  let list: unknown;
  try { list = raw === null ? [] : JSON.parse(raw); } catch { list = undefined; }
  if (!Array.isArray(list)) {
    return raw !== null && backUpUnreadableStore(KEY, raw) ? { kept: [], backedUp: true } : null;
  }
  const invalid = list.filter(v => !validExMotor(v));
  if (invalid.length > 0 && backUpUnreadableStore(KEY, JSON.stringify(invalid))) {
    return { kept: [], backedUp: true, partlyBackedUp: true };
  }
  return { kept: list.filter(v => !validExMotor(v) && !(record(v) && typeof v['motorId'] === 'string' && ids.has(v['motorId']))),
    backedUp: false };
}

/**
 * Writes the library, and says whether it stuck (audit 2026-09-22).
 *
 * localStorage is one ~5 MB pool per origin, and an EX library can be most of
 * it: a tester's 891-motor rasp.eng is 753 KB of JSON. On a quota refusal the
 * downloaded-curve cache is emptied — a convenience that refills itself, where
 * this list is the user's own work —
 * and the write is tried once more. If that
 * fails too the list lives in memory for the session and `stored` is false, so
 * the caller can say so instead of promising it survives a reload.
 */
let exhaustedStorage: Storage | undefined;
let exhaustedCacheSize: number | undefined;
function persist(entries: ExMotor[], removed: readonly string[] = []): ExLibraryWrite {
  const motors = entries.map(libraryMotor);
  const stored = refusedStoredEntries(new Set([...motors.map(m => m.motorId), ...removed]));
  if (stored === null) {
    unstored = motors;
    changedLibrary();
    return { motors, stored: false, unreadable: true };
  }
  const { kept, backedUp, partlyBackedUp } = stored;
  const json = JSON.stringify([...kept, ...motors]);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      localStorage.setItem(KEY, json);
      rememberSavedIdRepairs();
      exhaustedCacheSize = undefined;
      unstored = null;
      changedLibrary();
      return { motors, stored: true, ...(backedUp ? { backedUp: true as const } : {}), ...(partlyBackedUp ? { partlyBackedUp: true as const } : {}) };
    } catch {
      try {
        const storage = localStorage;
        if (attempt === 0 && (exhaustedStorage !== storage || exhaustedCacheSize !== storage.length)) {
          clearCurveCache();
          exhaustedStorage = storage;
          exhaustedCacheSize = storage.length;
        } else break;
      } catch { break; }
    }
  }
  unstored = motors;
  changedLibrary();
  return { motors, stored: false, ...(backedUp ? { backedUp: true as const } : {}),
    ...(partlyBackedUp ? { partlyBackedUp: true as const } : {}) };
}

/** Storage metadata and masses on discarded points do not affect motor identity. */
export function exMotorIdentity(m: ExMotor): string {
  const sampleMasses = Array.isArray(m.sampleMassesKg) && m.sampleMassesKg.length === m.samples.length
    && m.samples.every(s => finite(s.time) && finite(s.thrust)) ? orderedMasses(m) : m.sampleMassesKg;
  return JSON.stringify([
    m.designation, m.realManufacturer, m.diameter, m.length, m.totalWeightG, m.propWeightG,
    m.delays, m.samples.map(s => [s.time, s.thrust]), sampleMasses ?? null, m.exitDiameterM ?? null, m.cgXM ?? null,
    m.flightSnapshot ? flightIdentity(m.flightSnapshot) : null,
  ]);
}

/** Design archives never replace a library motor, even on an id collision. */
export function restoreExMotors(added: readonly ExMotor[], notes: string[]): Map<string, string> {
  const library = [...loadExMotors()];
  const ids = new Map<string, string>();
  const byIdentity = new Map<string, ExMotor>();
  for (const motor of library) {
    const identity = exMotorIdentity(motor);
    if (!byIdentity.has(identity)) byIdentity.set(identity, motor);
  }
  const usedIds = new Set(library.map(m => m.motorId));
  const designations = new Set(library.map(m => m.designation));
  const nextSuffix = new Map<string, number>();
  let changed = false;
  for (const motor of added) {
    const identity = exMotorIdentity(motor);
    const same = byIdentity.get(identity);
    if (same) { ids.set(motor.motorId, same.motorId); continue; }
    let id = motor.motorId;
    let suffix = nextSuffix.get(id) ?? 2;
    while (usedIds.has(id)) id = boundedExId(motor.motorId, `~${suffix++}`);
    nextSuffix.set(motor.motorId, suffix);
    if (designations.has(motor.designation)) {
      notes.push(`Embedded EX motor ${noteField(motor.designation)}: a different library motor has the same name; both were kept.`);
    }
    const restored = { ...motor, motorId: id };
    library.push(restored);
    byIdentity.set(identity, restored);
    usedIds.add(id);
    designations.add(motor.designation);
    ids.set(motor.motorId, id);
    changed = true;
  }
  const write = changed ? persist(library) : null;
  if (write && !write.stored) {
    cautionNote(notes, 'I15.ex-session-only', 'Embedded EX motors are available for this session but were not saved in browser storage. Keep the .ork file and reopen it after reloading.');
  }
  if (write?.backedUp) {
    cautionNote(notes, 'I15.ex-library-backed-up', exLibraryBackupNote(write));
  }
  return ids;
}

/** Why addExMotors refuses a motor; importMotorFiles names each refused motor with it. */
export const refusedExMotorNote = (designation: string) =>
  `Motor ${noteField(designation)}: invalid dimensions, curve or motor fields; it was not stored.`;

/** An import's write, and what it did to motors that share a maker and name. */
export interface ExImport extends ExLibraryWrite {
  /** Designations retained from this selection, in batch order. */
  imported: string[];
  /** Designations that replaced a library entry with the same id — a re-import, usually. */
  replaced: string[];
  /** Designations for which different definitions were kept under separate ids. */
  duplicates: string[];
  /** Different burnout times reported for separate entries of the same maker and name. */
  burnoutChanges: { designation: string; storedEnd: number; importedEnd: number }[];
}

function flownEnd(motor: ExMotor): number {
  // A loaded snapshot can have a different endpoint from its source curve.
  const snapshot = motor.flightSnapshot && repairStoredExMotor(motor).flightSnapshot;
  return snapshot?.times.at(-1) ?? flownCurve(motor.samples).samples.at(-1)!.time;
}

/**
 * Adds one import's motors to the library (audit 2026-09-22 for the dedupe).
 *
 * The id is the maker and name, so two motors can share one. Within a batch
 * they used to both go in, and every lookup (`find`) answered with the first,
 * so the second was unreachable; the tester's 891-motor rasp.eng lists AMW
 * K475WW twice, once with a 0 s delay and once with 100 (no charge). An exact
 * repeat is now dropped, and a different motor under a taken id is kept as
 * `<id>~2`, `~3` … — `~` is a character slug() never writes. Exact matches
 * keep their id, and a changed definition replaces a same-name entry only
 * when both the library and the import have a single variant of that name
 * and the flown endpoint stays the same.
 */
export function addExMotors(added: ExMotor[]): ExImport {
  for (const motor of added) {
    const name = motor.designation;
    if (!validImportedExMotor(motor)) throw new Error(refusedExMotorNote(name));
  }
  const library = loadExMotors();
  const usedIds = new Set(library.map(m => m.motorId));
  const byIdentity = new Map<string, ExMotor>();
  const byName = new Map<string, { first: ExMotor; count: number; earliestEnd: number; latestEnd: number }>();
  const nameKey = (m: ExMotor) => JSON.stringify([m.realManufacturer, m.designation]);
  for (const m of library) {
    const key = nameKey(m);
    const variants = byName.get(key);
    const end = flownEnd(m);
    if (variants) {
      variants.count++;
      variants.earliestEnd = Math.min(variants.earliestEnd, end);
      variants.latestEnd = Math.max(variants.latestEnd, end);
    } else {
      byName.set(key, { first: m, count: 1, earliestEnd: end, latestEnd: end });
    }
    const identity = exMotorIdentity(m);
    if (!byIdentity.has(identity)) byIdentity.set(identity, m);
  }
  const incoming = new Map<string, { motor: ExMotor; key: string }>();
  const nameCounts = new Map<string, number>();
  for (const motor of added) {
    const identity = exMotorIdentity(motor);
    if (incoming.has(identity)) continue;
    const key = nameKey(motor);
    incoming.set(identity, { motor, key });
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  // Target the matched row by identity.
  const updates = new Map<ExMotor, ExMotor>();
  const newEntries: ExMotor[] = [];
  const batchNames = new Set<string>();
  const duplicates: string[] = [];
  const burnoutChanges: ExImport['burnoutChanges'] = [];
  const nextSuffix = new Map<string, number>();
  for (const [identity, { motor: m, key }] of incoming) {
    const variants = byName.get(key);
    let prior = byIdentity.get(identity);
    if (!prior && variants) {
      const importedEnd = flownEnd(m);
      // One differing stored endpoint suffices for the receipt, even with many variants.
      const storedEnd = [variants.earliestEnd, variants.latestEnd].find(end => !noticeEqual(end, importedEnd));
      if (storedEnd !== undefined) {
        burnoutChanges.push({ designation: m.designation, storedEnd, importedEnd });
      } else if (variants.count === 1 && nameCounts.get(key) === 1) {
        prior = variants.first;
      }
    }
    let id = prior?.motorId ?? m.motorId;
    if (!prior) {
      let n = nextSuffix.get(m.motorId) ?? 2;
      while (usedIds.has(id)) id = boundedExId(m.motorId, `~${n++}`);
      nextSuffix.set(m.motorId, n);
      usedIds.add(id);
    }
    if (batchNames.has(key) || (!prior && variants)) duplicates.push(m.designation);
    batchNames.add(key);
    const entry = id === m.motorId ? m : { ...m, motorId: id };
    if (prior) updates.set(prior, entry);
    else newEntries.push(entry);
  }
  const replaced = library.filter(m => updates.has(m)).map(m => m.designation);
  const existing = library.map(m => updates.get(m) ?? m);
  const imported = Array.from(incoming.values(), ({ motor }) => motor.designation);
  return { ...persist([...existing, ...newEntries]), imported, replaced, duplicates, burnoutChanges };
}

export function deleteExMotor(motorId: string): ExLibraryWrite {
  return persist(loadExMotors().filter((m) => m.motorId !== motorId), [motorId]);
}

export function getExMotor(motorId: string): ExMotor | undefined {
  return loadExMotors().find((m) => m.motorId === motorId);
}

export function sameListedExMotor(listed: ExMotor | undefined, current: ExMotor): boolean {
  return !!listed && listed.motorId === current.motorId && listed.source === current.source
    && exMotorIdentity(listed) === exMotorIdentity(current);
}

/** Dec21:S3a-2: reject a stale picker row even if the new curve kept its id. */
export function requireListedExMotor(designation: string, listed: ExMotor | undefined, current: ExMotor | undefined): ExMotor {
  const name = noteField(designation);
  if (!current) throw new Error(`Imported motor “${name}” is no longer stored. Reopen this dialog to refresh the list.`);
  // The row and report also use the source format. Import time and the archive's
  // original library id are storage metadata.
  if (!sameListedExMotor(listed, current)) {
    throw new Error(`Imported motor “${name}” changed after it was listed. Reopen this dialog to refresh the list.`);
  }
  return current;
}

/** NAR impulse class letter for a total impulse (Ns). */
export function impulseClassOf(totImpulseNs: number): string {
  if (totImpulseNs <= 0) return '?';
  // A ends at 2.5 Ns and each class doubles.
  const idx = Math.max(0, Math.ceil(Math.log2(totImpulseNs / 2.5)));
  return String.fromCharCode('A'.charCodeAt(0) + Math.min(idx, 25));
}

function totals(samples: { time: number; thrust: number }[]) {
  let impulse = 0;
  let maxThrust = 0;
  for (let i = 1; i < samples.length; i++) {
    impulse += ((samples[i]!.time - samples[i - 1]!.time)
      * (samples[i]!.thrust + samples[i - 1]!.thrust)) / 2;
  }
  for (const s of samples) maxThrust = Math.max(maxThrust, s.thrust);
  const burnTime = samples.length ? samples[samples.length - 1]!.time : 0;
  return { impulse, maxThrust, burnTime };
}

function noteBurnoutRepair(name: string, originalEnd: number, flownEnd: number, notes?: string[]): void {
  if (originalEnd !== flownEnd) {
    notes?.push(`${noteField(name)}: repairing coincident thrust points changed the burnout time. This can shift motor ejection.`);
  }
}

/** Preserve a numeric minus or exponent sign for the common delay validator. */
function raspDelayTokens(field: string): string {
  const tokens: string[] = [];
  let start = 0;
  for (let i = 0; i < field.length; i++) {
    const ch = field[i];
    if (ch === '-') {
      const next = field[i + 1] ?? '';
      if (i === start && /[\d.]/.test(next)) continue;
      if (/\d/.test(next) && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)[eE]$/.test(field.slice(start, i))) continue;
    } else if (ch !== ',') continue;
    if (i > start) tokens.push(field.slice(start, i));
    start = i + 1;
  }
  if (start < field.length) tokens.push(field.slice(start));
  return tokens.join(',');
}

/** Shape an EX motor as a browser/database row, retaining its EX filter identity. */
export function exToDbEntry(m: ExMotor): MotorDbEntry {
  m = repairStoredExMotor(m);
  // The picker must describe what Launch flies, including archived snapshots
  // whose original source definition differs (audit 2026-10-11, S1c-2).
  const snapshot = m.flightSnapshot;
  const samples = snapshot ? snapshot.times.map((time, i) => ({ time, thrust: snapshot.thrusts[i]! }))
    : flownCurve(m.samples).samples;
  const { impulse, maxThrust, burnTime } = totals(samples);
  const totalKg = snapshot?.masses[0];
  const dryKg = snapshot?.masses.at(-1);
  return {
    motorId: m.motorId,
    manufacturerAbbrev: 'EX',
    realManufacturer: m.realManufacturer,
    exSource: m.source,
    designation: snapshot?.designation ?? m.designation,
    commonName: snapshot?.designation ?? m.designation,
    impulseClass: impulseClassOf(impulse),
    diameter: snapshot ? snapshot.diameter * 1000 : m.diameter,
    length: snapshot ? snapshot.length * 1000 : m.length,
    avgThrustN: burnTime > 0 ? impulse / burnTime : 0,
    maxThrustN: maxThrust,
    totImpulseNs: impulse,
    burnTimeS: burnTime,
    totalWeightG: totalKg !== undefined ? totalKg * 1000 : m.totalWeightG,
    propWeightG: totalKg !== undefined && dryKg !== undefined ? (totalKg - dryKg) * 1000 : m.propWeightG,
    delays: m.delays || undefined,
    availability: 'regular',
    type: 'SU',
  };
}

/** The same pure EX conversion for loading a motor and checking a design archive. */
export function exToMotorSpec(ex: ExMotor, ejectionDelay: number): RepairedMotorSpec {
  ex = repairStoredExMotor(ex);
  const spec = ex.flightSnapshot ? { ...structuredClone(ex.flightSnapshot), ejectionDelay }
    : sourceMotorSpec(ex, ejectionDelay);
  // Capture at load time, including for MotorBrowser and session recovery.
  return { ...spec, exDefinition: structuredClone(ex) };
}

export function flightIdentity(s: ExFlightSnapshot): string {
  return JSON.stringify([s.designation, s.diameter, s.length, s.times, s.thrusts, s.masses, s.cgX]);
}

/** The installed flight data and its source definition, independent of the selected delay or archive ID. */
export function mountedExDefinitionKey(spec: MotorSpec): string {
  const ex = (spec as RepairedMotorSpec).exDefinition;
  return JSON.stringify([flightIdentity(spec), validStoredExDefinition(ex) ? exMotorIdentity(ex!) : null]);
}

/** Legacy mounts carry only the exact engine data. Compare everything they could capture. */
export function sameMountedExDefinition(a: MotorSpec, b: MotorSpec): boolean {
  const aDefinition = (a as RepairedMotorSpec).exDefinition;
  const bDefinition = (b as RepairedMotorSpec).exDefinition;
  return validStoredExDefinition(aDefinition) && validStoredExDefinition(bDefinition)
    ? mountedExDefinitionKey(a) === mountedExDefinitionKey(b)
    : flightIdentity(a) === flightIdentity(b);
}

/** Attach source data to a legacy curve only when the source reproduces its flown definition. */
export function mountedExSource(id: string, spec: MotorSpec, lookup = getExMotor): ExMotor | undefined {
  const captured = (spec as RepairedMotorSpec).exDefinition;
  if (captured !== undefined) return captured;
  const live = lookup(id);
  return live && sameMountedExDefinition(spec, exToMotorSpec(live, spec.ejectionDelay)) ? live : undefined;
}

/** V257-3: resolve legacy shared IDs using evidence from the mounted motor. */
export function legacyExLibraryMatch<T extends ExLibraryEntry>(library: readonly T[], id: string, spec?: Partial<MotorSpec>,
  delays?: readonly number[]): { entry: T | undefined; ambiguous: boolean } {
  const first = library.find(m => m.motorId === id);
  const variants = library.filter(m => {
    if (m.motorId === id || m.libraryMotorId === id) return true;
    // v0.257 wrote the suffix without recording the previous ID.
    const suffix = /~\d+$/.exec(m.motorId)?.[0];
    return first !== undefined && suffix !== undefined && boundedExId(id, suffix) === m.motorId
      && m.designation === first.designation && m.realManufacturer === first.realManufacturer;
  });
  if (first && variants.length < 2) return { entry: first, ambiguous: false };
  const definition = (m: T) => validExMotor(m) ? exToMotorSpec(m, spec?.ejectionDelay ?? 0) : undefined;
  if (spec && validFlightSnapshot(spec)) {
    const identity = flightIdentity(spec);
    const curveMatches = variants.filter(m => { const flown = definition(m); return flown && flightIdentity(flown) === identity; });
    if (curveMatches.length === 1) return { entry: curveMatches[0], ambiguous: false };
    if (curveMatches.length) variants.splice(0, variants.length, ...curveMatches);
    else if (!first) return { entry: undefined, ambiguous: false };
  } else if (!first) {
    return { entry: undefined, ambiguous: false };
  }
  const listedDelays = delays?.map(d => Number.isFinite(d) ? String(d) : 'P').sort().join(',');
  const matches = variants.filter(m => {
    const flown = definition(m);
    return (!spec || !flown || ((!spec.diameter || spec.diameter === flown.diameter) && (!spec.length || spec.length === flown.length)
      && (spec.masses?.[0] === undefined || spec.masses[0] === flown.masses[0])
      && (spec.masses?.at(-1) === undefined || spec.masses.at(-1) === flown.masses.at(-1))))
      && (listedDelays === undefined || (m.delays !== undefined
        && delayOptions(m).map(d => Number.isFinite(d) ? String(d) : 'P').sort().join(',') === listedDelays));
  });
  return matches.length === 1 ? { entry: matches[0], ambiguous: false } : { entry: first, ambiguous: true };
}

function sourceMotorSpec(ex: ExMotor, ejectionDelay: number): RepairedMotorSpec {
  const cgX = ex.cgXM ?? ex.length / 2000;
  const modeledMass = () => ({ ...samplesToMotorSpec(exToDbEntry(ex), ex.samples, ejectionDelay), cgX });
  if (ex.sampleMassesKg?.length === ex.samples.length) {
    const repaired = repairSamples(ex.samples);
    const samples = [...repaired.samples];
    const masses = repaired.keptIndices.map((i) => ex.sampleMassesKg![i]!);
    if (!usableSampleMasses(masses, samples.length, ex.totalWeightG, ex.propWeightG)) {
      return modeledMass();
    }
    if (samples[0]!.time > 0) {
      samples.unshift({ time: 0, thrust: 0 });
      masses.unshift(ex.totalWeightG / 1000);
    }
    if (!massesDoNotRise(masses, ex.totalWeightG / 1000)) {
      return modeledMass();
    }
    return {
      designation: ex.designation, diameter: ex.diameter / 1000, length: ex.length / 1000,
      times: samples.map(s => s.time), thrusts: samples.map(s => s.thrust), masses,
      cgX, ejectionDelay,
      ...(repaired.repairs.length ? { curveRepairs: repaired.repairs } : {}),
    };
  }
  return modeledMass();
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * Why a motor's loaded/propellant pair cannot describe a real motor, or null
 * when it can (grams). The same test isHeaderMasses applies to a downloaded
 * curve's header, applied per MOTOR at import (audit 2026-09-22): an EX motor
 * with more propellant than loaded mass used to import and then fail at fly
 * time, naming thrustcurve.org for a file off the user's own disk — and a
 * tester's 891-motor rasp.eng carries two (K700RT 901 g of propellant in a
 * 175 g motor; L1000S 1,301 in 1,248).
 */
function massProblem(propG: number, totG: number, units: UnitSelection = INITIAL_UNITS): string | null {
  if (!Number.isFinite(propG) || !Number.isFinite(totG)) return 'propellant and loaded mass must be finite numbers in grams';
  if (!(totG > 0)) return `loaded mass ${noticeQuantity('mass', totG / 1000, units)} is not a mass`;
  if (!(propG > 0)) return `propellant mass ${noticeQuantity('mass', propG / 1000, units)} is not a mass`;
  if (totG / 1000 > MAX_STATED_MASS_KG || propG / 1000 > MAX_STATED_MASS_KG) return 'motor mass is beyond the numbers the simulator can handle; this motor was not loaded';
  if (propG > totG && !noticeEqual(propG / 1000, totG / 1000)) {
    const [propellant, loaded] = noticeComparison('mass', propG / 1000, totG / 1000, units, { parenthesized: true });
    return propellant.startsWith('just ') ? `slightly more propellant than loaded mass (${loaded})` : `more propellant (${propellant}) than loaded mass (${loaded})`;
  }
  return null;
}

/**
 * RASP .eng parser. Format: ';' comment lines; a header line
 *   name diameter(mm) length(mm) delays(dash-sep|P) propMass(kg) totalMass(kg) mfr
 * followed by "time thrust" pairs. Files may contain several motors back to
 * back.
 *
 * A motor ends at the next header or the end of the file, not at its first
 * zero-thrust sample (audit 2026-09-22). Ending
 * there cut a two-pulse motor off at the gap and then refused the whole file,
 * reading its second pulse's first sample as a header. Distinct zero-thrust
 * points after the last positive sample are kept, as in the RockSim reader.
 *
 * Seven or more fields start a header attempt. Invalid header fields skip
 * that block and name the motor in `notes`. A six-field header is accepted
 * for a makerless motor when its numeric fields and delay list are readable.
 */
export function parseEng(text: string, notes?: string[], units: UnitSelection = INITIAL_UNITS): ExMotor[] {
  const motors: ExMotor[] = [];
  const skipped: string[] = [];
  const lines = text.split(/\r\n|[\r\n]/);
  let header: string[] | null = null;
  /** Why the current header's motor is being skipped; its data lines are read past. */
  let refused: string | null = null;
  let samples: { time: number; thrust: number }[] = [];
  let motorCount = 0;
  let validHeaderSeen = false;

  const finish = () => {
    const h = header;
    const pts = samples;
    const why = refused;
    header = null;
    refused = null;
    samples = [];
    if (!h) return;
    if (why) { skipped.push(why); return; }
    if (pts.length === 0) { skipped.push(`${noteField(h[0]!)}: no thrust data`); return; }
    const name = h[0]!;
    const [, diaMm, lenMm, delays, propKg, totKg, ...mfr] = h;
    if (parseDecimal(diaMm) / 1000 > MAX_DIMENSION_M || parseDecimal(lenMm) / 1000 > MAX_DIMENSION_M) {
      skipped.push(`${noteField(name)}: motor size is beyond the numbers the simulator can handle; this motor was not loaded`);
      return;
    }
    // Like the RockSim reader and desktop OpenRocket, keep distinct trailing
    // zero-thrust points. The final timestamp controls burnout and ejection.
    pts.sort((a, b) => a.time - b.time);
    if (pts[0]!.time > 0) pts.unshift({ time: 0, thrust: 0 });
    if (pts.length > MAX_EX_MOTOR_SAMPLES) { skipped.push(`${noteField(name)}: ${EX_SAMPLE_LIMIT_NOTE}`); return; }
    const problem = massProblem(parseDecimal(propKg) * 1000, parseDecimal(totKg) * 1000, units);
    if (problem) { skipped.push(`${noteField(name)}: ${problem}`); return; }
    if (pts.length < 2) { skipped.push(`${noteField(name)}: no thrust data`); return; }
    if (!pts.some(p => p.thrust > 0)) { skipped.push(`${noteField(name)}: no positive thrust; this motor cannot launch a rocket`); return; }
    const curve = flownCurve(pts).samples;
    if (!Number.isFinite(totals(curve).impulse)) {
      skipped.push(`${noteField(name)}: integrated impulse is not finite`); return;
    }
    if (!hasDistinctThrustPoints(pts, curve)) { skipped.push(`${noteField(name)}: fewer than two distinct thrust points`); return; }
    noteBurnoutRepair(name, pts.at(-1)!.time, curve.at(-1)!.time, notes);
    motors.push({
      motorId: boundedExId(`ex:${slug(`${mfr.join(' ') || 'ex'}-${name}`)}`),
      designation: name,
      realManufacturer: mfr.join(' ') || 'EX',
      diameter: parseDecimal(diaMm),
      length: parseDecimal(lenMm),
      totalWeightG: parseDecimal(totKg) * 1000,
      // massProblem accepts equality residue; store the valid boundary once.
      propWeightG: Math.min(parseDecimal(propKg) * 1000, parseDecimal(totKg) * 1000),
      // 'P' in the RASP delay field means PLUGGED — no ejection charge at all
      // — and it must survive into the delays string. Emptying it here (what
      // this line used to do) made exToDbEntry emit `delays: undefined`, and
      // thrustcurve's delayOptions then offered a made-up 0 s: a plugged EX
      // motor defaulted to it, and the kernel fired an ejection charge at
      // burnout on a motor that has none — a deployment at peak velocity on a
      // flight the real motor cannot produce. delayOptions maps 'P'/'PLUGGED'
      // to Infinity (the app's plugged representation, round-tripped through
      // simStore as the string "Infinity"), so passing the token straight
      // through is the whole fix. A mixed field ('5-10-P') always worked; only
      // the pure-'P' case — the normal one for high-power EX motors — did not.
      delays: raspDelayTokens(delays ?? ''),
      samples: pts,
      source: 'eng',
      addedAt: Date.now(),
    });
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith(';')) continue;
    const tok = line.split(/\s+/);
    // ENG-NOMAKER-1: OpenMotor omits the seventh field for an unknown maker. A row of six numbers is no header: a motor has a name.
    const makerless = tok.length === 6 && !Number.isFinite(parseDecimal(tok[0]))
      && [tok[1], tok[2], tok[4], tok[5]].every(field => Number.isFinite(parseDecimal(field)))
      && raspDelayTokens(tok[3]!).split(',').every(delay => /^p$/i.test(delay) || Number.isFinite(parseDecimal(delay)));
    if (tok.length >= 7 || makerless) {
      finish();
      if (++motorCount > MAX_EX_IMPORT_MOTORS) throw new Error(EX_MOTOR_COUNT_NOTE);
      header = tok;
      const diameter = parseDecimal(tok[1]);
      const length = parseDecimal(tok[2]);
      if (!(Number.isFinite(diameter) && diameter > 0 && Number.isFinite(length) && length > 0)) {
        refused = `${noteField(tok[0]!)}: diameter/length missing or not a positive number`;
      } else if (!Number.isFinite(parseDecimal(tok[4])) || !Number.isFinite(parseDecimal(tok[5]))) {
        refused = `Propellant and total mass must be numbers in “${noteField(line, 60)}” — `
          + `read “${noteField(tok[4]!)}” and “${noteField(tok[5]!)}”.`;
      }
      // Before any header has parsed, a line whose diameter and length are both words is prose
      // (a README.txt in an EX folder), not a motor to skip: refuse the file as the base did.
      if (!validHeaderSeen && !Number.isFinite(diameter) && !Number.isFinite(length)) {
        throw new Error(`Not a RASP header line: “${noteField(line, 60)}”`);
      }
      if (!refused) validHeaderSeen = true;
      continue;
    }
    if (!header) throw new Error(`Not a RASP header line: “${noteField(line, 60)}”`);
    if (refused) continue; // a skipped motor's data lines are read past to the next header
    if (samples.length >= MAX_EX_MOTOR_SAMPLES) { refused = `${noteField(header[0]!)}: ${EX_SAMPLE_LIMIT_NOTE}`; continue; }
    const [t, f] = tok.map(parseDecimal);
    if (tok.length !== 2 || !Number.isFinite(t) || !Number.isFinite(f)) {
      throw new Error(`Bad data line: “${noteField(line, 60)}”`);
    }
    // Name the motor and point at import, not an unnamed kernel refusal
    // after a successful import (audit 2026-10-11, S1c-4).
    if (t! < 0 || f! < 0) {
      refused = `${noteField(header[0]!)}: data point ${samples.length + 1} has negative time or thrust (${t!}, ${f!})`;
      continue;
    }
    if (f! > MAX_MOTOR_THRUST_N) {
      refused = `${noteField(header[0]!)}: data point ${samples.length + 1} exceeds the maximum thrust of 10,000,000 N`;
      continue;
    }
    samples.push({ time: t!, thrust: f! });
  }
  finish(); // the last motor ends with the file
  if (motors.length === 0) {
    throw new Error(skipped.length
      ? skipped.join(' · ')
      : 'No motors found in .eng file');
  }
  if (skipped.length) {
    notes?.push(`skipped ${skipped.length} motor${skipped.length === 1 ? '' : 's'} — ${skipped.join(' · ')}`);
  }
  return motors;
}

/**
 * The per-sample masses an .rse flies, in kg of TOTAL motor mass, or undefined
 * when the impulse-proportional model should fly instead (audit 2026-09-22).
 *
 * RockSim's `m` is the PROPELLANT still aboard, not the motor's mass: in the
 * 1,275 engine records of the local .rse corpus the first point equals propWt
 * in 1,239 and initWt in none. Read as total mass it put a motor in the air
 * lighter by its whole case. And RockSim's own `auto-calc-mass` — on in all
 * 1,275, and on unless the file says "0"/"false", which is desktop's reading
 * (RockSimMotorLoader) — says the points are NOT the model to fly: desktop
 * rebuilds the curve from initWt/propWt then, and so does this app.
 *
 * With it off, the points fly: as propellant aboard plus the case (initWt −
 * propWt) when they start at propWt, as total mass when they start at initWt,
 * and not at all when they start at neither — a file that contradicts itself,
 * or whose points carry a mass that is missing, blank, negative or not a
 * number, is named in `notes` and flies the model.
 */
function rseSampleMassesKg(
  data: XmlElement[], name: string, keptIndices: number[], initG: number, propG: number, notes?: string[], units: UnitSelection = INITIAL_UNITS, designFile = false,
): number[] | undefined {
  const raws = data.map(point => point.getAttribute('m'));
  const masses = raws.map(parseDecimal);
  const bad = keptIndices.find(i => !(Number.isFinite(masses[i]) && masses[i]! >= 0));
  if (bad !== undefined) {
    const raw = raws[bad]!;
    const label = designFile ? 'mass' : 'm';
    const said = raws.every(rawMass => rawMass === null) ? `no point has ${designFile ? 'a mass' : 'an m'}`
      : `point ${bad + 1} of ${masses.length} has `
        + (raw === null ? `no ${label}` : raw.trim() === '' ? `a blank ${label}` : `${label}=“${noteField(raw, 20)}”`);
    notes?.push(`${noteField(name)}: its per-point masses could not be used (${said}), so burn-off is spread in proportion `
      + 'to impulse instead.');
    return undefined;
  }
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.01 * b;
  const start = masses[keptIndices[0]!]!;
  const propellant = near(start, propG);
  if (propellant || near(start, initG)) {
    const low = propellant ? 0 : initG - propG;
    const high = propellant ? propG : initG;
    const inRange = (m: number) => m >= low * 0.99 && m <= high * 1.01;
    if (keptIndices.every(i => inRange(masses[i]!))) {
      const kept = new Set(keptIndices);
      const converted = masses.map((m, i) => {
        // Keep storage aligned with the raw thrust points. Discarded masses
        // can exceed storage limits even within the curve's 1% tolerance.
        if (!kept.has(i)) return initG / 1000;
        const caseG = propellant ? initG - propG : 0;
        const total = m + caseG;
        return Number.isFinite(total) ? total / 1000 : m / 1000 + caseG / 1000;
      });
      const ordered = keptIndices.map(i => converted[i]!);
      if (usableSampleMasses(ordered, ordered.length, initG, propG)) return converted;
      notes?.push(`${noteField(name)}: its per-point masses increase during the burn or exceed its loaded mass, so burn-off is spread in proportion to impulse instead.`);
      return undefined;
    }
    notes?.push(`${noteField(name)}: its per-point masses fall outside ${noticeQuantity('mass', low / 1000, units)}–${noticeQuantity('mass', high / 1000, units)}, contradicting its `
      + 'loaded/propellant masses, so burn-off is spread in proportion to impulse instead.');
    return undefined;
  }
  notes?.push(`${noteField(name)}: its per-point masses start at ${noticeQuantity('mass', start / 1000, units)}, which is neither its loaded mass `
    + `(${noticeQuantity('mass', initG / 1000, units, { parenthesized: true })}) nor its propellant (${noticeQuantity('mass', propG / 1000, units, { parenthesized: true })}), so burn-off is spread in proportion to impulse instead.`);
  return undefined;
}

const rseManual = (el: XmlElement, attribute: string): boolean => /^(0|false)$/i.test((el.getAttribute(attribute) ?? '').trim());

function rseConstantCgM(data: XmlElement[], keptIndices: number[], lengthMm: number, name: string, notes?: string[]): number | undefined {
  const positions = keptIndices.map(i => parseDecimal(data[i]!.getAttribute('cg')));
  const first = positions[0]!;
  if (positions.some(cg => !Number.isFinite(cg) || cg < 0 || cg > lengthMm)) {
    notes?.push(`${noteField(name)}: its manual CG values are missing or invalid. The flight uses the case midpoint.`);
  } else if (positions.some(cg => cg !== first)) {
    notes?.push(`${noteField(name)}: its manual CG varies during the burn. The flight uses the case midpoint.`);
  } else return first / 1000;
  return undefined;
}

/**
 * RockSim .rse parser (engine-database XML; attrs in mm/g).
 *
 * `notes` collects what the import should TELL the user about a motor it did
 * import — a nozzle exit it read and would not believe, per-point masses it
 * could not use — and each motor it skipped. A motor with no usable masses or
 * no thrust data is skipped and named (audit 2026-09-22), not allowed to sink
 * every other motor in the file; only a file with nothing usable is refused.
 */
export function parseRse(text: string, notes?: string[], units: UnitSelection = INITIAL_UNITS,
  { designFile = false }: { designFile?: boolean } = {}): ExMotor[] {
  // Through the parser seam (xmlParse.ts); same message as before it.
  const doc = parseXml(text, designFile ? 'the curve is not valid XML' : 'Not valid XML (.rse)');
  const engines: XmlElement[] = [];
  const pending = doc.documentElement ? [doc.documentElement] : [];
  while (pending.length) {
    const el = pending.pop()!;
    if (el.tagName === 'engine') {
      engines.push(el);
      if (engines.length > MAX_EX_IMPORT_MOTORS) throw new Error(EX_MOTOR_COUNT_NOTE);
    } else if (el.tagName === 'engine-database' || el.tagName === 'engine-list') {
      const children = Array.from(el.children);
      for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]!);
    }
  }
  if (engines.length === 0) throw new Error(designFile ? 'the stored curve contains no motor' : 'No <engine> entries in .rse file');
  if (designFile && engines.length !== 1) throw new Error('the stored curve must contain exactly one motor');
  if (engines.length > MAX_EX_IMPORT_MOTORS) throw new Error(EX_MOTOR_COUNT_NOTE);

  const motors: ExMotor[] = [];
  const skipped: string[] = [];
  for (const el of engines) {
    const attr = (n: string) => el.getAttribute(n) ?? '';
    // Every number through parseDecimal, as the .ork and .rkt readers take
    // theirs (audit 2026-09-30). `Number()` read an absent or blank attribute
    // as 0 and `0x10` as 16, where desktop's Double.parseDouble refuses both.
    const numAttr = (n: string, fb = 0) => {
      const v = parseDecimal(el.getAttribute(n));
      return Number.isFinite(v) ? v : fb;
    };
    const name = attr('code') || 'EX motor';
    const failurePrefix = designFile ? '' : `Motor ${noteField(name)}: `;
    // OpenRocket throws "Initial mass missing" on this; a file without it would
    // otherwise import as a 0 g motor and fly.
    if (!(numAttr('initWt') > 0)) {
      skipped.push(`${failurePrefix}${designFile ? 'initial mass' : 'initial mass (initWt)'} missing or zero`);
      continue;
    }
    // …and "Propellant mass missing" on this one: a motor with no propellant, or
    // more than it weighs loaded, cannot burn down to a real mass.
    const propellant = el.getAttribute('propWt');
    if (!Number.isFinite(parseDecimal(propellant))) {
      const label = designFile ? 'propellant mass' : 'propellant mass (propWt)';
      skipped.push(`${failurePrefix}${label} ${propellant === null ? 'missing' : `“${noteField(propellant, designFile ? 40 : undefined)}” is not a finite number`}`);
      continue;
    }
    const massWrong = massProblem(numAttr('propWt'), numAttr('initWt'), units);
    if (massWrong) {
      skipped.push(`${failurePrefix}${massWrong}`);
      continue;
    }
    const totalWeightG = numAttr('initWt');
    const propWeightG = Math.min(numAttr('propWt'), totalWeightG);
    // …and "Diameter missing" / "Length missing" on these. A zero is refused
    // too: a 0 mm motor was offered for every mount (diameterClass(0) is 0,
    // and 0 fits any bore), and a 0 mm long one put its CG at its top face.
    if (numAttr('dia') / 1000 > MAX_DIMENSION_M || numAttr('len') / 1000 > MAX_DIMENSION_M) {
      skipped.push(`${failurePrefix}motor size is beyond the numbers the simulator can handle; this motor was not loaded`);
      continue;
    }
    const dimension = (['dia', 'len'] as const).find((a) => !(numAttr(a, NaN) > 0));
    if (dimension) {
      const label = dimension === 'dia' ? 'diameter' : 'length';
      skipped.push(`${failurePrefix}${label}${designFile ? '' : ` (${dimension})`} missing or not a positive number`);
      continue;
    }
    const mfr = attr('mfg') || 'EX';
    if (el.querySelectorAll(':scope > data').length > 1) {
      skipped.push(`${failurePrefix}${designFile ? 'the motor has more than one set of thrust data' : 'multiple data elements'}`);
      continue;
    }
    const data = Array.from(el.querySelectorAll(':scope > data > eng-data'));
    if (data.length > MAX_EX_MOTOR_SAMPLES) { skipped.push(`${failurePrefix}${EX_SAMPLE_LIMIT_NOTE}`); continue; }
    // Every point's time and thrust, or the motor is skipped with the point
    // named. Desktop refuses the file ("Illegal motor data point encountered");
    // a point read as 0 — `Number(null)` — put a zero-thrust dip in the curve,
    // and one dropped joined its neighbours with a straight line, unsaid.
    const unread = (d: XmlElement, a: 't' | 'f'): string | null => {
      const raw = d.getAttribute(a);
      const label = designFile ? (a === 't' ? 'time' : 'thrust') : a;
      return Number.isFinite(parseDecimal(raw)) ? null : raw === null ? `no ${label}` : `${label}=“${noteField(raw, 20)}”`;
    };
    const bad = data.findIndex((d) => unread(d, 't') !== null || unread(d, 'f') !== null);
    if (bad >= 0) {
      const why = [unread(data[bad]!, 't'), unread(data[bad]!, 'f')].filter((w) => w !== null).join(', ');
      skipped.push(`${failurePrefix}data point ${bad + 1} of ${data.length} cannot be read (${why})`);
      continue;
    }
    const samples = data.map((d) => ({
      time: parseDecimal(d.getAttribute('t')),
      thrust: parseDecimal(d.getAttribute('f')),
    }));
    if (samples.some(s => s.thrust > MAX_MOTOR_THRUST_N)) {
      skipped.push(`${failurePrefix}a data point exceeds the maximum thrust of 10,000,000 N`);
      continue;
    }
    // Match the RASP refusal before storing an unflyable curve (audit 2026-10-11, S1c-4).
    const negative = samples.findIndex(s => s.time < 0 || s.thrust < 0);
    if (negative >= 0) {
      const point = samples[negative]!;
      skipped.push(`${failurePrefix}data point ${negative + 1} has negative time or thrust (${point.time}, ${point.thrust})`);
      continue;
    }
    if (samples.length < 2) {
      skipped.push(`${failurePrefix}no thrust data`);
      continue;
    }
    const curve = flownCurve(samples).samples;
    if (curve.length > MAX_EX_MOTOR_SAMPLES) { skipped.push(`${failurePrefix}${EX_SAMPLE_LIMIT_NOTE}`); continue; }
    if (!Number.isFinite(totals(curve).impulse)) {
      skipped.push(`${failurePrefix}integrated impulse is not finite`);
      continue;
    }
    if (!hasDistinctThrustPoints(samples, curve)) {
      skipped.push(`${failurePrefix}fewer than two distinct thrust points or no positive thrust; this motor cannot launch a rocket`);
      continue;
    }
    const manualMass = rseManual(el, 'auto-calc-mass');
    const manualCg = rseManual(el, 'auto-calc-cg');
    const keptIndices = manualMass || manualCg ? repairSamples(samples).keptIndices : [];
    const massPoints = manualMass ? keptIndices.map(i => data[i]!) : data;
    if (massPoints.some(d => parseDecimal(d.getAttribute('m')) / 1000 > MAX_STATED_MASS_KG)) {
      skipped.push(`${failurePrefix}point mass is beyond the numbers the simulator can handle; this motor was not loaded`);
      continue;
    }
    noteBurnoutRepair(name, samples.reduce((end, point) => Math.max(end, point.time), 0), curve.at(-1)!.time, notes);
    const length = numAttr('len');
    const cgXM = manualCg ? rseConstantCgM(data, keptIndices, length, name, notes) : undefined;
    // The nozzle exit, when the file states a believable one. 1,274 of the
    // 1,275 engine records in the local .rse corpus say exitDia="0."; the one
    // that does not is a real 5 mm exit on an 18 mm Klima B2. A published throat
    // lets the nozzle corrections fade near burnout. Imported throats are ignored,
    // so these motors keep the full corrections until burnout.
    const exitText = el.getAttribute('exitDia')?.trim();
    const exit = designFile ? undefined : exitDiameterFromRse(exitText ? parseDecimal(exitText) : null, numAttr('dia'), units);
    // Said, not just dropped (audit 2026-09-22): the v0.137 notes and the guide
    // promise an out-of-band exit "is ignored with a note", and without one an
    // inches-denominated file lost its exit with nothing to say why.
    if (exit && 'rejected' in exit) {
      notes?.push(`${noteField(name)}: its nozzle exit, exitDia ${exit.rejected}, was not used.`);
    }
    motors.push({
      motorId: boundedExId(`ex:${slug(`${mfr}-${name}`)}`),
      designation: name,
      realManufacturer: mfr,
      diameter: numAttr('dia'),
      length,
      totalWeightG,
      propWeightG,
      delays: attr('delays').split(',').map((s) => s.trim()).filter(Boolean).join(','),
      samples,
      sampleMassesKg: manualMass ? rseSampleMassesKg(data, name, keptIndices, totalWeightG, propWeightG, notes, units, designFile) : undefined,
      ...(cgXM !== undefined ? { cgXM } : {}),
      ...(exit && 'exitDiameterM' in exit ? { exitDiameterM: exit.exitDiameterM } : {}),
      source: 'rse' as const,
      addedAt: Date.now(),
    });
  }
  if (motors.length === 0) throw new Error(skipped.join(' · '));
  if (skipped.length) {
    notes?.push(`skipped ${skipped.length} motor${skipped.length === 1 ? '' : 's'} — ${skipped.join(' · ')}`);
  }
  return motors;
}

/** Parse by extension/content — returns the motors found in the file, and `notes` what to say about them. */
export function parseMotorFile(fileName: string, text: string, notes?: string[], units: UnitSelection = INITIAL_UNITS): ExMotor[] {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.rse') || text.trimStart().startsWith('<')) return parseRse(text, notes, units);
  return parseEng(text, notes, units);
}
