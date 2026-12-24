import { APP_VERSION } from '../version.js';
import { validStoredLaunchNumber, type LaunchConditions } from './launchConditions.js';
import { validWeatherSnapshot, type WeatherSnapshot } from './weatherSnapshot.js';
import { validWindLevels, validWindProfileSource } from './windProfile.js';

type AutomaticAir = Pick<LaunchConditions, 'temperatureC' | 'pressureHPa'>;

/** Empirical flight-data collection (open-items §4): provenance only, never a physics or .ork input. */
export interface RunExportContext {
  appVersion: string;
  // Older runs can omit these fields after undoing a weather receipt.
  launch: Omit<LaunchConditions, keyof AutomaticAir> & Partial<AutomaticAir>;
  weather: WeatherSnapshot | null;
}

export function runExportContext(launch: LaunchConditions, weather: WeatherSnapshot | null = null): RunExportContext {
  return structuredClone({
    appVersion: APP_VERSION,
    launch: { ...launch, temperatureC: launch.temperatureC ?? null, pressureHPa: launch.pressureHPa ?? null },
    weather,
  });
}

export function validRunExportContext(value: unknown): value is RunExportContext {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (typeof v['appVersion'] !== 'string' || !v['launch'] || typeof v['launch'] !== 'object' || Array.isArray(v['launch'])) return false;
  const launch = v['launch'] as Record<string, unknown>;
  for (const key of ['launchRodLengthM', 'windAverage', 'windStdDev', 'launchRodAngleDeg', 'launchAltitudeM', 'latitudeDeg']) {
    if (!validStoredLaunchNumber(key, launch[key])) return false;
  }
  for (const key of ['temperatureC', 'pressureHPa', 'longitudeDeg', 'launchRodAimDeg']) {
    if (launch[key] != null && !validStoredLaunchNumber(key, launch[key])) return false;
  }
  // Historical recordings can exceed today's editor limits. An emptied Time step box is recorded as null: it flies the default.
  for (const key of ['timeStepS', 'maxFlightTimeS']) {
    const value = launch[key];
    if (value != null && (!validStoredLaunchNumber(key, value) || value <= 0)) return false;
  }
  if (launch['launchGuideAllowance'] !== undefined && typeof launch['launchGuideAllowance'] !== 'boolean') return false;
  if (launch['geodeticMethod'] !== undefined && (typeof launch['geodeticMethod'] !== 'string'
    || !['flat', 'spherical', 'wgs84'].includes(launch['geodeticMethod']))) return false;
  if (launch['windLevels'] !== undefined && !validWindLevels(launch['windLevels'])) return false;
  if (launch['windProfileSource'] !== undefined
    && (!Array.isArray(launch['windLevels']) || !launch['windLevels'].length
      || !validWindProfileSource(launch['windProfileSource']))) return false;
  return v['weather'] === null || validWeatherSnapshot(v['weather']) !== null;
}
