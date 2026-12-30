import type { FlightResult } from '@online-openrocket/engine';
import { APP_VERSION } from '../version.js';
import { padAir } from './atmosphere.js';
import { barometricRunAtmosphere } from './barometricAltitude.js';
import { coastFromSim, compareCoastBins } from './flightLog/coastFromSim.js';
import { G0 } from './flightLog/coastMath.js';
import type { LaunchConditions } from './launchConditions.js';
import type { RealFlight } from './realFlights.js';
import { aeroModelLabel, kernelGravity, PHYSICS_REVISION, type SimRun } from './simReport.js';
import { validRunExportContext } from './runExportContext.js';

const finite = (value: number | undefined | null) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const positive = (value: number | undefined | null) => value != null && value > 0 ? finite(value) : null;

export function realFlightDefaults(run?: SimRun, currentLaunch?: LaunchConditions, singleStage = false) {
  const launch = validRunExportContext(run?.exportContext) ? run.exportContext.launch : currentLaunch;
  const model = barometricRunAtmosphere(run)?.model ?? { aeroMode: run?.aeroModel, effectiveKbf: run?.rogersKbf };
  const air = launch ? padAir(launch, model) : null;
  const burnoutKg = positive(run?.burnoutMass);
  const liftoffKg = positive(run?.launchMass);
  return {
    temperatureK: air?.temperatureK ?? null,
    gravityMs2: launch && air ? kernelGravity(launch.latitudeDeg, air.altitudeM) : G0,
    burnoutKg,
    propellantKg: singleStage && liftoffKg !== null && burnoutKg !== null && liftoffKg > burnoutKg ? liftoffKg - burnoutKg : null,
  };
}

export function freezeRealFlightSimulation(run: SimRun, dragReason: string, replay?: FlightResult,
  singleStage = true): RealFlight['simulated'] {
  const coast = replay ? coastFromSim(replay) : undefined;
  const burnoutKg = coast?.coastMassKg ?? positive(run.burnoutMass);
  return {
    apogeeM: finite(run.maxAltitude),
    barometricApogeeM: finite(run.barometricApogeeM),
    groundSpeedMs: finite(run.maxVelocity),
    airSpeedMs: coast?.topSpeed?.ms ?? finite(run.maxAirspeedMs),
    burnoutKg,
    // Preserve the version 1 archive representation for saved comparisons.
    bins: singleStage && burnoutKg !== null ? coast?.bins.map(({ cdaM2, ...bin }) =>
      ({ ...bin, cdaPerMassM2Kg: cdaM2 / burnoutKg, uncertaintyM2Kg: 0 })) ?? [] : [],
    dragReason: dragReason || (!singleStage ? 'Coast drag comparison is available for single-stage flights.'
      : burnoutKg === null ? 'The simulation has no weight after burnout.'
        : !coast?.bins.length ? 'The simulation has too little clean upward coast in the supported Mach range.' : ''),
    runAppVersion: run.appVersion ?? run.exportContext?.appVersion ?? null,
    comparisonAppVersion: APP_VERSION,
    model: run.aeroModel ? aeroModelLabel(run.aeroModel, run.rogersKbf) : null,
    physicsRevision: run.physicsRevision ?? null,
    replayPhysicsRevision: replay ? PHYSICS_REVISION : null,
  };
}

export function realFlightDrag(log: RealFlight['log'], simulated: RealFlight['simulated']) {
  if (log?.burnout == null || simulated.burnoutKg === null || log.reasons.length || simulated.dragReason) return null;
  const mass = simulated.burnoutKg;
  return compareCoastBins(log.bins, simulated.bins.map(({ cdaPerMassM2Kg, mach, machLow, machHigh, seconds }) =>
    ({ cdaM2: cdaPerMassM2Kg * mass, mach, machLow, machHigh, seconds })), log.burnout.kg);
}
