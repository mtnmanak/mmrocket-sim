import type { FlightResult, FlightSeries } from '@online-openrocket/engine';
import { flightAtmospherePressure, isaAltitudeForPressure, padAir, type AtmosphereModel, type PadConditions } from './atmosphere.js';
import type { SimRun } from './simReport.js';

export const BAROMETRIC_ALTITUDE_LABEL = 'A barometric altimeter would read';
export const BAROMETRIC_ALTITUDE_KEY = 'barometricAltitude';
export const BAROMETRIC_ALTITUDE_HELP = 'Uses the inverse of the layered International Standard Atmosphere pressure formula, '
  + 'zeroed at the pad. The app evaluates the flown atmosphere between its altitude grid points. '
  + 'The RRC3, Raven, StratoLogger and AltOS use this pad-zeroed convention. Other conventions exist, '
  + 'including the temperature factor applied after the reading in NAR altitude contests.';

export interface BarometricAtmosphere {
  launch: PadConditions;
  model: AtmosphereModel;
}

export function barometricRunAtmosphere(run?: Pick<SimRun, 'exportContext' | 'aeroModel' | 'rogersKbf'>): BarometricAtmosphere | undefined {
  const launch = run?.exportContext?.launch;
  return launch ? { launch, model: { aeroMode: run.aeroModel, effectiveKbf: run.rogersKbf } } : undefined;
}

type PressureAltitudeReader = (series: FlightSeries, i: number) => number;

export function barometricReader(atmosphere?: BarometricAtmosphere): PressureAltitudeReader {
  const pressureAt = atmosphere && flightAtmospherePressure(padAir(atmosphere.launch, atmosphere.model), atmosphere.model);
  return (series, i) => {
    const recorded = series['P']?.[i] ?? NaN;
    if (!(recorded > 0) || !Number.isFinite(recorded)) return NaN;
    const height = series.altitude?.[i] ?? NaN;
    const pressure = pressureAt && Number.isFinite(height) ? pressureAt(height) : recorded;
    return isaAltitudeForPressure(pressure, atmosphere?.model);
  };
}

export function barometricPadAltitude(series: FlightSeries | undefined, read = barometricReader()): number {
  if (!series) return NaN;
  const pad = series.altitude?.findIndex((height, i) => Math.abs(height ?? Infinity) < 1e-6
    && Number.isFinite(read(series, i))) ?? -1;
  return read(series, pad);
}

export function barometricAltitudeSeries(series: FlightSeries, pad: number, read = barometricReader()): (number | null)[] {
  return series.time.map((_, i) => {
    const height = read(series, i) - pad;
    return Number.isFinite(height) ? height : null;
  });
}

/** Read the pressure at the highest geometric sample of a flight that reached apogee. */
export function barometricApogee(result: FlightResult, atmosphere?: BarometricAtmosphere): number | null {
  if (!result.events?.some(event => event.type === 'APOGEE')) return null;
  const { series } = result;
  if (!series) return null;
  let peak = -1;
  let highest = -Infinity;
  let last = -Infinity; // the last sample with a height
  series.altitude?.forEach((height, i) => {
    if (height == null || !Number.isFinite(height)) return;
    last = height;
    if (height > highest) {
      highest = height;
      peak = i;
    }
  });
  // An earlier local peak can leave an APOGEE event even while a later
  // ignition sends a truncated flight up to a new high.
  if (highest - last <= 1e-6
    && result.events.some(event => event.type === 'SIMULATION_END' || event.type === 'SIM_ABORT')
    && !result.events.some(event => event.type === 'GROUND_HIT')) return null;
  const read = barometricReader(atmosphere);
  const altitude = read(series, peak) - barometricPadAltitude(series, read);
  return Number.isFinite(altitude) ? altitude : null;
}
