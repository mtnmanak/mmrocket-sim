import { fmtSi, siToUi, type Quantity, type UnitSelection } from '../prefs/units.js';
import { formatRunStability, mainFlightStoppedClimbing, reachedApogeeAt, runStabilityState, type SimRun } from './simReport.js';
import { stabilityReadout } from '../components/stabilityWording.js';
import { candidateDelayText } from './batchLoadout.js';
import { guideExitValueSource, type GuideExitValue } from './guideExitValues.js';

interface RunColumn {
  id: string;
  label: string;
  quantity?: Quantity;
  unit?: string;
  loadWindow?: boolean;
  guideValue?: GuideExitValue;
  value: (run: SimRun) => unknown;
}

/** N058: only recorded, sustainer/stack summaries; no new flight statistics. */
export const RUN_SUMMARY_COLUMNS: RunColumn[] = [
  { id: 'maxAltitude', label: 'Apogee', quantity: 'altitude', value: r => r.maxAltitude },
  { id: 'maxVelocity', label: 'Max V', quantity: 'velocity', value: r => r.maxVelocity },
  { id: 'optimumDelayS', label: 'Opt. delay', unit: 's', value: r => r.optimumDelayS },
  { id: 'recommendedDelayS', label: 'Recommended delay', unit: 's', value: r => r.recommendedDelayS },
  { id: 'rodExitVelocity', label: 'Rod exit', quantity: 'velocity', value: r => r.rodExitVelocity },
  { id: 'maxMach', label: 'Max Mach', value: r => r.maxMach },
  { id: 'maxAcceleration', label: 'Max acceleration', quantity: 'acceleration', value: r => r.maxAcceleration },
  { id: 'timeToApogee', label: 'Time to apogee', unit: 's', value: r => reachedApogeeAt(r) },
  { id: 'timeToBurnout', label: 'Time to first burnout', unit: 's', value: r => r.timeToBurnout },
  { id: 'timeToRodDeparture', label: 'Time to guide exit', unit: 's', value: r => r.timeToRodDeparture },
  { id: 'velocityAtDeployment', label: 'First deployment speed', quantity: 'velocity', value: r => r.velocityAtDeployment },
  { id: 'altitudeAtDeployment', label: 'First deployment altitude', quantity: 'altitude', value: r => r.altitudeAtDeployment },
  { id: 'groundHitVelocity', label: 'Ground-hit speed', quantity: 'velocity', value: r => r.groundHitVelocity },
  { id: 'landingRate', label: 'Final descent rate', quantity: 'velocity', value: r => r.landingRate },
  { id: 'totalFlightTime', label: 'Flight time', unit: 's', value: r => r.totalFlightTime },
  { id: 'landingDistanceM', label: 'Landing drift', quantity: 'distance', value: r => r.landingDistanceM },
  { id: 'landingBearingDeg', label: 'Landing bearing', unit: '°', value: r => r.landingBearingDeg },
  { id: 'maxRollRateRadS', label: 'Max absolute roll rate', unit: 'rad/s', value: r => r.maxRollRateRadS },
  { id: 'launchMass', label: 'Launch mass', quantity: 'mass', value: r => r.launchMass },
  { id: 'burnoutMass', label: 'Recovery mass', quantity: 'mass', value: r => r.burnoutMass },
  { id: 'launchCG', label: 'Launch CG', quantity: 'length', guideValue: 'cg', value: r => r.launchCG },
  { id: 'launchCP', label: 'Launch CP', quantity: 'length', guideValue: 'cp', value: r => r.launchCP },
  { id: 'launchStaticMarginCal', label: 'Launch stability', unit: 'cal', guideValue: 'stability', value: r => r.launchStaticMarginCal },
  { id: 'launchStaticMarginPct', label: 'Launch stability by length', unit: '%', guideValue: 'stability', value: r => r.launchStaticMarginPct },
  { id: 'rodExitAoa', label: 'Angle of attack at first CP sample or unguided departure', quantity: 'angle', value: r => r.rodExitAoa },
  { id: 'thrustToWeightAtRod', label: 'Thrust / weight at guide exit', value: r => r.thrustToWeightAtRod },
  { id: 'maxQ', label: 'Max dynamic pressure (ascent)', loadWindow: true, quantity: 'pressure', value: r => r.loads?.maxQ?.value },
  { id: 'maxQAlpha', label: 'Max q·α (ascent)', loadWindow: true, quantity: 'pressure', unit: '·rad', value: r => r.loads?.maxQAlpha?.value },
  { id: 'maxQTime', label: 'Time at max Q (ascent)', loadWindow: true, unit: 's', value: r => r.loads?.maxQ?.time },
  { id: 'maxQAltitude', label: 'Altitude at max Q (ascent)', loadWindow: true, quantity: 'altitude', value: r => r.loads?.maxQ?.altitude },
  { id: 'maxQMach', label: 'Mach at max Q (ascent)', loadWindow: true, value: r => r.loads?.maxQ?.mach },
  { id: 'maxQAoa', label: 'Angle of attack at max Q (ascent)', loadWindow: true, quantity: 'angle', value: r => r.loads?.maxQ?.aoa },
  { id: 'maxQAlphaTime', label: 'Time at max q·α (ascent)', loadWindow: true, unit: 's', value: r => r.loads?.maxQAlpha?.time },
  { id: 'maxQAlphaAltitude', label: 'Altitude at max q·α (ascent)', loadWindow: true, quantity: 'altitude', value: r => r.loads?.maxQAlpha?.altitude },
  { id: 'maxQAlphaMach', label: 'Mach at max q·α (ascent)', loadWindow: true, value: r => r.loads?.maxQAlpha?.mach },
  { id: 'maxQAlphaAoa', label: 'Angle of attack at max q·α (ascent)', loadWindow: true, quantity: 'angle', value: r => r.loads?.maxQAlpha?.aoa },
];

export const DEFAULT_RUN_COLUMNS = ['maxAltitude', 'maxVelocity', 'optimumDelayS', 'rodExitVelocity'];

/** On-screen unit suffix; run-table downloads have separate fixed columns. */
export function summaryUnitSuffix(column: RunColumn, units: UnitSelection): string | undefined {
  return column.id === 'maxQAlpha' ? `·${units.angle}` : column.unit;
}

export function normalizeRunColumns(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.every(v => typeof v === 'string')) return undefined;
  const known = new Set(RUN_SUMMARY_COLUMNS.map(c => c.id));
  return [...new Set(value.filter(v => known.has(v)))];
}

function roundedUnitless(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return Number.isFinite(rounded) ? String(rounded) : '—';
}

export function summaryCell(column: RunColumn, run: SimRun, units: UnitSelection): string {
  const field = column.id === 'optimumDelayS' ? 'rawOptimum' : column.id === 'recommendedDelayS' ? 'recommendedDelay' : null;
  const mixed = field && candidateDelayText(run, field, v => column.id === 'optimumDelayS' ? `${v.toFixed(1)}s` : roundedUnitless(v));
  if (mixed) return mixed;
  const value = column.value(run);
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  if (column.id === 'maxQAlpha') {
    const load = siToUi('angle', units.angle, value);
    const display = siToUi('pressure', units.pressure, load);
    // At this scale the three-decimal ladder can keep at most one significant digit.
    return display !== 0 && Math.abs(display) < 0.01
      ? String(Number(display.toPrecision(4)))
      : fmtSi('pressure', units.pressure, load);
  }
  const text = column.quantity ? fmtSi(column.quantity, units[column.quantity], value)
    : column.id === 'optimumDelayS' ? `${value.toFixed(1)}s` : roundedUnitless(value);
  if (column.id === 'maxAltitude' && mainFlightStoppedClimbing(run)) return `${text} (highest recorded, stopped before apogee)`;
  if (column.id === 'maxRollRateRadS' && run.cantedFins === true) return `${text} (rough estimate for canted fins)`;
  if (column.id === 'velocityAtDeployment' && run.importedSummary) {
    const basis = run.storedDeploymentBasis === 'last-ground-speed' ? 'ground speed at last deployment'
      : run.storedDeploymentBasis === 'unknown' || run.lastDeploymentGroundSpeed === undefined
        ? 'basis and device unknown' : 'first-opening airspeed';
    return `${text} (imported, ${basis})`;
  }
  const source = column.guideValue ? guideExitValueSource(run, column.guideValue, value) : 'flight sample';
  let readout = text;
  if (column.guideValue === 'stability') {
    const state = runStabilityState(run);
    if (run.importedSummary) return '';
    if (state && state !== 'ok') {
      const margin = formatRunStability(run, column.id === 'launchStaticMarginCal' ? 'cal' : 'pct', state);
      readout = stabilityReadout(state, margin.unit ? text : margin.value);
    }
  }
  return source === 'flight sample' || source === 'unavailable' ? readout : `${readout} (${source})`;
}
