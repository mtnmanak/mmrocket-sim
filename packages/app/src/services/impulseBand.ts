import { OrkRocket, type RocketTree } from '@online-openrocket/engine';
import { engineTree } from '../tree/treeModel.js';
import { firingMotors, ignitionEvidence } from './flownCurves.js';
import { installedMounts, reflyRun, type LaunchFlight, type ReflyInput } from './flightRunner.js';
import { kernelSimOptions, type LaunchConditions } from './launchConditions.js';
import { isBlackPowder } from './motorDb.js';
import type { SimRun } from './simReport.js';
import { reachedApogee } from './finishComparison.js';

export const IMPULSE_BAND_HELP = 'A comparison aid. It re-flies with thrust 10% lower and higher for black-powder motors '
  + 'and 3% lower and higher for other motors, including composite. The curve times, main result and saved run stay as flown.';

export interface ImpulseBand {
  lowerThrustApogeeM: number | null;
  higherThrustApogeeM: number | null;
  percentages: number[];
}

/** Reuse the main flight's delay vector and model on a separate handle. */
export function flyImpulseBand(input: {
  tree: RocketTree;
  assigned: ReflyInput['assigned'];
  hardware: ReflyInput['hardware'];
  refusedMountIds: readonly string[];
  launch: LaunchConditions;
  primaryMountId: string;
  flight: LaunchFlight;
  run: Pick<SimRun, 'aeroModel' | 'rogersKbf'>;
}): ImpulseBand | null {
  const { tree, hardware, launch, primaryMountId, flight, run } = input;
  const installed = installedMounts(input.assigned, input.refusedMountIds);
  // Keep the old perturbation set: a probe can touch down later than the original flight.
  const evidence = ignitionEvidence(flight.result);
  const firing = firingMotors(flight.result, tree, installed, { ...evidence, inFlight: evidence.ignited });
  if (!firing.length || !reachedApogee(flight.result)) return null;
  const bands = new Map(firing.map(([id, motor]) => {
    return [id, isBlackPowder({ propInfo: motor.meta.propellant }) ? 10 : 3];
  }));
  const fly = { hybrid: run.aeroModel === 'hybrid', supersonic: flight.usedSupersonic, kbf: run.rogersKbf === true };
  const rocket = OrkRocket.buildTree(engineTree(tree));
  try {
    const apogee = (direction: -1 | 1): number | null => {
      const assigned = installed.map(([id, motor]) => {
        const factor = 1 + direction * (bands.get(id) ?? 0) / 100;
        return [id, factor === 1 ? motor : { ...motor, spec: {
          ...motor.spec, thrusts: motor.spec.thrusts.map(thrust => thrust * factor),
        } }] as const;
      });
      try {
        const result = reflyRun(rocket, { tree, assigned, hardware, primaryMountId, delayS: flight.flownDelayS,
          delayResolution: flight.delayResolution, motorIdentityVerified: true,
          simOptions: kernelSimOptions(launch, { aeroMode: run.aeroModel, effectiveKbf: fly.kbf }), fly, restore: fly });
        return result.events.some(event => event.type === 'GROUND_HIT')
          && reachedApogee(result) && Number.isFinite(result.summary.maxAltitude)
          ? result.summary.maxAltitude : null;
      } catch {
        return null;
      }
    };
    return { lowerThrustApogeeM: apogee(-1), higherThrustApogeeM: apogee(1),
      percentages: [...new Set(bands.values())].sort((a, b) => a - b) };
  } finally {
    rocket.release();
  }
}
