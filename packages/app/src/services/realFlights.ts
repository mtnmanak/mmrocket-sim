import type { CoastBin } from './flightLog/coastMath.js';
import { BIN_COUNT, binEdge } from './flightLog/coastMath.js';

export const MAX_REAL_FLIGHTS = 500;
export const MAX_REAL_FLIGHT_IMPORT_BYTES = 32 * 1024 * 1024;
const MAX_RECORD_BYTES = 64 * 1024;
export const ALTIMETERS = ['Barometric', 'GPS', 'Other or optical'] as const;
export type Altimeter = typeof ALTIMETERS[number];
export type WeightSource = 'from the simulation' | 'entered' | 'weighed' | 'weighed liftoff minus simulated propellant';
export interface FlightWeight { kg: number; source: WeightSource }
export interface LogResults {
  coastTiltRad?: number;
  apogeeM: number | null;
  apogeeSource?: 'summary' | 'log';
  pressureApogeeM: number | null;
  topSpeed: { ms: number; uncertaintyMs: number } | null;
  boardTopSpeedMs: number | null;
  bins: CoastBin[];
  notes: string[];
  reasons: string[];
}
export interface RealFlight {
  id: string;
  runId: string;
  rocket: string;
  configuration: string;
  motor: string;
  recordedAt: number;
  date: string;
  dateEntered?: boolean;
  altimeter: Altimeter | '';
  altimeterEntered?: boolean;
  apogeeM: number | null;
  topSpeedMs: number | null;
  notes: string;
  log: (LogResults & {
    names: string[];
    padTemperatureK: number | null;
    padTemperatureFromSimulation: boolean;
    gravityMs2: number;
    liftoff: FlightWeight | null;
    burnout: FlightWeight | null;
    propellantKg?: number;
  }) | null;
  simulated: {
    apogeeM: number | null;
    barometricApogeeM: number | null;
    groundSpeedMs: number | null;
    airSpeedMs: number | null;
    burnoutKg: number | null;
    bins: CoastBin[];
    dragReason: string;
    runAppVersion: string | null;
    comparisonAppVersion: string;
    model: string | null;
    physicsRevision: string | null;
    replayPhysicsRevision: string | null;
  };
}

type Check = (value: unknown) => boolean;
const text = (max: number): Check => value => typeof value === 'string' && value.length <= max;
const id: Check = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 256;
const number = (min: number, max: number): Check => value => typeof value === 'number'
  && Number.isFinite(value) && value >= min && value <= max;
const nullable = (check: Check): Check => value => value === null || check(value);
const list = (check: Check, max: number, min = 0): Check => value => Array.isArray(value)
  && value.length <= max && value.length >= min && value.every(check);
// Exact, own properties at every level keep unknown data and prototype keys out of storage and exports.
const object = (schema: Record<string, Check>, optional: Record<string, Check> = {}): Check => value => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  const keys = Object.keys(schema);
  return keys.every(key => Object.hasOwn(row, key) && schema[key]!(row[key]))
    && Object.keys(row).every(key => Object.hasOwn(schema, key) || (Object.hasOwn(optional, key) && optional[key]!(row[key])));
};
const altitude = nullable(number(-1e7, 1e7));
const measuredAltitude = nullable(number(0, 1e7));
const speed = number(0, 1e6);
const mass = number(Number.MIN_VALUE, 1e7);
const weight = nullable(object({ kg: mass, source: value => value === 'from the simulation' || value === 'entered'
  || value === 'weighed' || value === 'weighed liftoff minus simulated propellant' }));
const isBin = object({ machLow: number(.2, .95), machHigh: number(.2, .95), mach: number(.2, .95),
  cdaPerMassM2Kg: number(0, 1e6), uncertaintyM2Kg: number(0, 1e6), seconds: number(Number.MIN_VALUE, 1e7) });
const bins: Check = value => {
  if (!Array.isArray(value) || !list(isBin, BIN_COUNT)(value)) return false;
  const edges = Array.from({ length: BIN_COUNT }, (_, i) => binEdge(i));
  const rows = value as CoastBin[];
  return rows.every((bin, i) => {
    const index = edges.indexOf(bin.machLow);
    return index !== -1 && bin.machHigh === binEdge(index + 1)
      && (i === 0 || bin.machLow > rows[i - 1]!.machLow)
      && bin.mach >= bin.machLow - 1e-12 && bin.mach <= bin.machHigh + 1e-12;
  });
};
const realFlightShape = object({
  id, runId: id, rocket: text(2048), configuration: text(2048), motor: text(2048),
  recordedAt: value => Number.isSafeInteger(value) && number(0, 8.64e15)(value),
  date: value => value === '' || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value),
  altimeter: value => value === '' || ALTIMETERS.some(label => label === value),
  apogeeM: measuredAltitude, topSpeedMs: nullable(speed), notes: text(2000),
  log: nullable(object({ names: list(text(1024), 3, 2), apogeeM: measuredAltitude, pressureApogeeM: altitude,
    topSpeed: nullable(object({ ms: speed, uncertaintyMs: speed })), boardTopSpeedMs: nullable(speed), bins,
    notes: list(text(512), 12), reasons: list(text(512), 12), padTemperatureK: nullable(number(150, 350)),
    padTemperatureFromSimulation: value => typeof value === 'boolean', gravityMs2: number(8, 12), liftoff: weight, burnout: weight }, {
    coastTiltRad: number(0, Math.PI), apogeeSource: value => value === 'summary' || value === 'log', propellantKg: mass,
  })),
  simulated: object({ apogeeM: altitude, barometricApogeeM: altitude, groundSpeedMs: nullable(speed),
    airSpeedMs: nullable(speed), burnoutKg: nullable(mass), bins, dragReason: text(512), runAppVersion: nullable(text(128)),
    comparisonAppVersion: text(128), model: nullable(text(128)), physicsRevision: nullable(text(128)), replayPhysicsRevision: nullable(text(128)) }),
}, { dateEntered: value => typeof value === 'boolean', altimeterEntered: value => typeof value === 'boolean' });

export function validRealFlight(value: unknown): value is RealFlight {
  if (!realFlightShape(value)) return false;
  const row = value as RealFlight;
  if (row.apogeeM === null && row.topSpeedMs === null && row.log === null) return false;
  // A full store must still fit in one importable backup.
  const json = JSON.stringify(row);
  return json.length * 3 <= MAX_RECORD_BYTES || new TextEncoder().encode(json).byteLength <= MAX_RECORD_BYTES;
}

/** The file for a backup or a bundle. The browser keeps the site's exact gravity; the file gets one decimal,
 * because the exact figure and the site altitude give the latitude. */
export function realFlightArchive(records: readonly RealFlight[]) {
  return { format: 'mmrocket-real-flights', schemaVersion: 1, records: records.map(row => row.log
    ? { ...row, log: { ...row.log, gravityMs2: Math.round(row.log.gravityMs2 * 10) / 10 } } : row) };
}

export async function readRealFlightArchive(file: Pick<File, 'size' | 'text'>): Promise<RealFlight[]> {
  if (file.size > MAX_REAL_FLIGHT_IMPORT_BYTES) throw new Error('Choose a real flights file no larger than 32 MiB.');
  const source = await file.text();
  let raw: unknown;
  try { raw = JSON.parse(source); }
  catch { throw new Error('This file could not be read as real flights JSON.'); }
  if (!object({ format: value => value === 'mmrocket-real-flights', schemaVersion: value => value === 1,
    records: list(validRealFlight, MAX_REAL_FLIGHTS) })(raw)) {
    throw new Error('Choose a version 1 real flights file with up to 500 valid records.');
  }
  return (raw as { records: RealFlight[] }).records;
}

export function newestRealFlight(records: readonly RealFlight[]): RealFlight | undefined {
  return records.reduce<RealFlight | undefined>((newest, flight) =>
    !newest || flight.recordedAt > newest.recordedAt ? flight : newest, undefined);
}

export function realFlightMeasurements(flight: Pick<RealFlight, 'apogeeM' | 'altimeter' | 'topSpeedMs' | 'log'>) {
  const airSpeed = flight.topSpeedMs === null && flight.log?.reasons.length === 0 ? flight.log.topSpeed : null;
  return {
    apogeeM: flight.apogeeM ?? flight.log?.apogeeM ?? null,
    topSpeedMs: flight.topSpeedMs ?? airSpeed?.ms ?? null,
    airSpeed,
    altimeter: flight.apogeeM !== null ? flight.altimeter : flight.log?.apogeeM != null ? 'Barometric' : flight.altimeter,
  };
}

export function realFlightId(): string {
  return crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4)),
    word => word.toString(16).padStart(8, '0')).join('');
}

