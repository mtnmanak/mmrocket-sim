import { BLUE_RAVEN_MAX_BYTES, readBlueRaven, type BlueRavenFlight } from './flightLog/blueRaven.js';
import { reduceCoast, type CoastConditions } from './flightLog/coastReduction.js';
import type { LogResults } from './realFlights.js';

export function blueRavenFilesError(files: readonly Pick<File, 'size'>[]): string {
  if (files.length < 2 || files.length > 3) return 'Choose the high-rate and low-rate Blue Raven files together. You can include their summary.';
  if (files.length === 2 && files.some(file => file.size > BLUE_RAVEN_MAX_BYTES)) return 'The file exceeds 64 MiB.';
  return '';
}

export async function readRealFlightLog(files: readonly Pick<File, 'size' | 'text'>[]) {
  const error = blueRavenFilesError(files);
  if (error) return { ok: false as const, reason: error };
  try {
    const reads = await Promise.allSettled(files.map(async file => {
      if (file.size > BLUE_RAVEN_MAX_BYTES) throw new Error('The file exceeds 64 MiB.');
      return file.text();
    }));
    const texts = reads.map(read => read.status === 'fulfilled' ? read.value : undefined);
    if (texts.length === 2) {
      const failed = reads.find(read => read.status === 'rejected');
      if (failed) throw failed.reason;
      return readBlueRaven(texts[0]!, texts[1]!);
    }
    const header = (text?: string) => text?.slice(0, 1024).split(/\r?\n/, 1)[0];
    const high = texts.findIndex(text => header(text)?.includes('Accel_X'));
    const low = texts.findIndex(text => header(text)?.includes('Baro_Press_(atm)'));
    if (high < 0 || low < 0) {
      const failed = reads.find(read => read.status === 'rejected');
      if (failed) throw failed.reason;
      return { ok: false as const, reason: 'Choose one high-rate and one low-rate Blue Raven file.' };
    }
    return readBlueRaven(texts[high]!, texts[low]!, texts.find((_, i) => i !== high && i !== low) ?? '');
  } catch (error) { return { ok: false as const, reason: error instanceof Error && error.message === 'The file exceeds 64 MiB.'
    ? error.message : 'Could not read the Blue Raven files.' }; }
}

export function reduceRealFlightLog(flight: BlueRavenFlight, conditions: CoastConditions): LogResults & { launchDate: string } {
  const result = reduceCoast(flight, conditions);
  const summaryApogee = flight.summary?.launchDate && flight.summary.launchTime ? flight.summary.maxAltitudeM : undefined;
  const fromSummary = summaryApogee !== undefined && summaryApogee >= 0;
  const boardApogee = flight.boardApogeeM;
  const apogeeM = fromSummary ? summaryApogee : boardApogee !== undefined && boardApogee >= 0 ? boardApogee : null;
  return {
    launchDate: flight.summary?.launchDate ?? new Date(flight.high.startClock.ms).toISOString().slice(0, 10),
    ...(result.coastTiltRad === undefined ? {} : { coastTiltRad: result.coastTiltRad }),
    apogeeM,
    ...(apogeeM === null ? {} : { apogeeSource: fromSummary ? 'summary' as const : 'log' as const }),
    pressureApogeeM: result.pressureApogee?.heightAglM ?? null,
    topSpeed: result.topSpeed ? { ms: result.topSpeed.ms, uncertaintyMs: result.topSpeed.uncertaintyMs } : null,
    boardTopSpeedMs: result.boardTopSpeed?.ms ?? null,
    bins: result.bins,
    notes: flight.notes,
    reasons: result.usable ? [] : result.reasons,
  };
}

export type LogRequest = { id: number; files?: File[]; conditions: CoastConditions };
export type LogAnswer = { id: number } & ({ result: LogResults & { launchDate: string } } | { error: string });
