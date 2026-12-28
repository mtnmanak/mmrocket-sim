import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { flownDeployEvent } from '../tree/deployEvent.js';
import { num } from '../tree/nodeNum.js';
import { findNode, kernelStageIdByNode, suppressingAncestor } from '../tree/treeModel.js';
import { padAir, type AtmosphereModel } from './atmosphere.js';
import { chargeBay, type ChargeBay } from './chargeBay.js';
import type { LaunchConditions } from './launchConditions.js';
import type { RecoveryByStage } from './recoveryMass.js';
import type { SimRun } from './simReport.js';

/**
 * RECOVERY-CHARGES-1: where the calculator's values come from. Nothing here is a guess:
 * what the design, the launch conditions and the matching flight do not say is null.
 */
export type OpeningHeight =
  | { heightM: number; source: 'flight' | 'setting' }
  | { heightM: null; source: 'never' | 'not-opened' | 'unknown' };

export interface ChargeSource {
  bay: ChargeBay;
  opening: OpeningHeight;
  siteAltitudeM: number;
  padTemperatureK: number;
  /** Recovery weight of what this device brings down, and the nose cone with its contents (kg). */
  wholeKg: number | null;
  pushedKg: number | null;
  /** Shoulder length of that nose cone (m). */
  travelM: number | null;
}

/**
 * Where a device opens, above the launch site: as flown by the matching flight, else the
 * altitude its deployment is set to. An apogee or motor-ejection device without a matching
 * flight has no known height. `device` carries the deployment that flies.
 */
export function openingHeight(device: ComponentNode, run: Pick<SimRun, 'deployments' | 'branches'> | undefined): OpeningHeight {
  const heights = [...(run?.deployments ?? []), ...(run?.branches ?? []).flatMap(branch => branch.deployments ?? [])]
    .filter(d => d.sourceId !== undefined && d.sourceId === device.id)
    .flatMap(d => d.altitude !== null && Number.isFinite(d.altitude) ? [d.altitude] : []);
  // The highest opening needs the most powder.
  if (heights.length) return { heightM: Math.max(0, ...heights), source: 'flight' };
  const event = flownDeployEvent(device['deployEvent']);
  if (event === 'never') return { heightM: null, source: 'never' };
  const set = event === 'altitude' ? num(device, 'deployAltitude', 200) : NaN;
  if (Number.isFinite(set) && set >= 0) return { heightM: set, source: 'setting' };
  return { heightM: null, source: run ? 'not-opened' : 'unknown' };
}

export function chargeSource(device: ComponentNode, from: {
  tree: RocketTree;
  /** The tree with the active configuration's deployment settings. */
  flightTree: RocketTree;
  launch: Pick<LaunchConditions, 'launchAltitudeM' | 'temperatureC' | 'pressureHPa'>;
  atmosphereModel?: AtmosphereModel;
  /** The last flight, only while it still matches the design. */
  run: Pick<SimRun, 'deployments' | 'branches'> | undefined;
  recoveryByStage: RecoveryByStage;
  motorLengthM: (mountId: string) => number | null;
  /** Kernel mass of a part with everything inside it (kg). */
  sectionMass: (node: ComponentNode) => number | null;
}): ChargeSource {
  const { tree, recoveryByStage } = from;
  const air = padAir(from.launch, from.atmosphereModel);
  const bay = chargeBay(tree, device, from.motorLengthM);
  const groups = recoveryByStage.state === 'ok' ? recoveryByStage.groups : [];
  const stageId = kernelStageIdByNode(tree).get(device.id!);
  const group = groups.find(g => stageId !== undefined && g.stageIds.includes(stageId)) ?? (groups.length === 1 ? groups[0] : undefined);
  // A stage weighed as a whole says nothing about its nose cone alone.
  const nose = bay.nose?.id && !suppressingAncestor(tree, bay.nose.id, 'overrideSubcomponentsMass', 'overrideMass') ? bay.nose : null;
  const shoulder = bay.nose ? num(bay.nose, 'shoulderLength', 0) : 0;
  return {
    bay, opening: openingHeight(findNode(from.flightTree, device.id!) ?? device, from.run),
    siteAltitudeM: air.altitudeM, padTemperatureK: air.temperatureK,
    wholeKg: group?.mass.state === 'ok' ? group.mass.mass : null,
    pushedKg: nose && from.sectionMass(nose), travelM: shoulder > 0 ? shoulder : null,
  };
}
