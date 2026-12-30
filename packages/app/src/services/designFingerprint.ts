import type { MountMotor, SavedConfig } from '../model/design.js';
import { foldDeployEvent } from '../tree/deployEvent.js';
import { num } from '../tree/nodeNum.js';
import { boundedNozzleDiameter } from '../tree/nozzles.js';
import { findNode, motorMountPaths, nozzleStages, primaryMountSelector } from '../tree/treeModel.js';
import { mountedDelaySelection } from './autoDelaySolver.js';
import { canonicalOrk } from './canonicalOrk.js';
import { hasMaskedWorkingNozzle } from './configSnapshot.js';
import { syncActiveConfig } from './configSync.js';
import { currentSetKeyOf, type DesignState } from './designDerivation.js';
import { flightIdentity, type ExMotor } from './exMotors.js';
import { holdsOverrides, isWorkingSettings, resolveFlightState } from './flightState.js';
import { effectiveWeighedWith } from './hardwareMass.js';
import { knownIgnitionEvent } from './ignitionEvent.js';
import { reconcileConfigTree } from './importApply.js';
import { nozzleForMountedEx } from './nozzleDb.js';
import { installedStageMotorKey, stageMotors } from './nozzleFollow.js';
import { orkMotorSet } from './orkExportMotors.js';
import { exportOrk, type OrkExportConfig } from './orkFile.js';
import { ownEntry } from './ownEntry.js';
import { captureTreeStageMass } from './stageMassOverrides.js';
import type { RepairedMotorSpec } from './thrustcurve.js';

export type FingerprintDesign = Pick<DesignState,
  'tree' | 'savedConfigs' | 'activeConfigId' | 'detachedOverrides' | 'mountMotors' | 'unmatchedRefs' | 'measured'>
  & Partial<Pick<DesignState, 'launch'>>;

function designXml(design: FingerprintDesign, exMotors: readonly ExMotor[], refusedMountIds: readonly string[]): string {
  const { tree, mountMotors, measured, activeConfigId, detachedOverrides } = design;
  const unmatchedRefs = design.unmatchedRefs ?? {};
  const synced = syncActiveConfig(design.savedConfigs, activeConfigId, { tree, motors: mountMotors, unmatchedRefs });
  const mountPaths = motorMountPaths(tree);
  const mountIds = new Set(mountPaths.keys());
  const exById = new Map(exMotors.map(m => [m.motorId, m]));
  const exLibrary = () => exMotors;
  const source: SavedConfig[] = [...synced];
  let workingId = activeConfigId;
  const hasMaskedExit = activeConfigId === null && hasMaskedWorkingNozzle(tree, source);
  // When every saved row overrides a default, only the None row can carry it.
  const hasMaskedIgnition = activeConfigId === null && Object.keys(source[0]?.ignitions ?? {}).some(id => {
    if (!mountIds.has(id)) return false;
    const live = ownEntry(tree.ignitionDefaults, id);
    const event = knownIgnitionEvent(live?.event) ?? 'automatic';
    const delay = live?.delay ?? 0;
    const saved = source.map(config => ownEntry(config.ignitions, id));
    return saved.every(tuple => tuple !== undefined) && saved.some(tuple =>
      (knownIgnitionEvent(tuple.event) ?? 'automatic') !== event || tuple.delay !== delay);
  });
  const hasMaskedDeployment = activeConfigId === null && Object.keys(source[0]?.deployments ?? {}).some(id => {
    const node = findNode(tree, id);
    if (node?.type !== 'parachute' && node?.type !== 'streamer') return false;
    const saved = source.map(config => ownEntry(config.deployments, id));
    const event = foldDeployEvent(String(node['deployEvent'] ?? 'ejection'));
    const events = saved.map(tuple => tuple?.deployEvent);
    if (events.every(value => value !== undefined) && events.some(value => foldDeployEvent(value) !== event)) return true;
    return (['deployAltitude', 'deployDelay'] as const).some(field => {
      const values = saved.map(tuple => tuple?.[field]);
      const live = num(node, field, field === 'deployAltitude' ? 200 : 0);
      return values.every(value => value !== undefined) && values.some(value => value !== live);
    });
  });
  const hasWorkingSettings = isWorkingSettings({
    active: source.some(c => c.id === activeConfigId),
    hasMotors: Object.keys(mountMotors).some(id => mountIds.has(id)),
    hasUnmatched: Object.keys(unmatchedRefs).some(id => mountIds.has(id)),
    // Save also preserves the live stage mass/CG layer in a detached row
    // when saved configurations own stage mass/CG snapshots.
    hasOverrides: holdsOverrides(detachedOverrides ?? {}) || hasMaskedExit || hasMaskedIgnition || hasMaskedDeployment
      || source.some(c => !!c.stageMassOverrides),
  });
  if (source.length === 0 || hasWorkingSettings) {
    const ids = new Set(source.map(c => c.id));
    let id = 'working';
    while (ids.has(id)) id += '-';
    workingId = id;
    source.push({ id, name: null, isDefault: false, motors: mountMotors, unmatchedRefs, ...detachedOverrides });
  }
  const working = resolveFlightState(tree, synced, activeConfigId, detachedOverrides ?? {}, mountMotors);
  // The editor's build verdict applies to the working loadout only.
  const previousLoadout = new Map(stageMotors(working.tree, Object.entries(working.mountMotors)
    .filter(([id]) => mountIds.has(id)), refusedMountIds).map(stage => [stage.stageId, installedStageMotorKey(stage)]));
  const selectPrimary = primaryMountSelector(tree);
  const curveIdentities = new Map<number[], { spec: MountMotor['spec']; identity: string }>();
  const configs = source.map((config): OrkExportConfig => {
    const assigned = Object.entries(config.motors).filter(([id]) => mountIds.has(id));
    const primary = selectPrimary(assigned.map(([id]) => id));
    const current = currentSetKeyOf(tree, assigned);
    const records = Object.fromEntries(assigned.map(([id, mm]): [string, MountMotor] => {
      const key = effectiveWeighedWith(mm.padMassWeighedWith);
      const ex = mm.meta.exMotorId || (mm.spec as RepairedMotorSpec).exDefinition;
      return [id, { ...mm,
        ...(id !== primary || (key !== undefined && key !== current) ? { padMassKg: undefined } : {}),
        meta: { ...mm.meta, orkManufacturer: undefined, ...(ex ? { manufacturer: 'EX', orkType: undefined } : {}) },
      }];
    }));
    const motors = orkMotorSet({ records, refs: config.unmatchedRefs, tree, mountIds,
      configKey: config.id, first: 'records', exLibrary });
    const physicalRecords = Object.values(records);
    for (const [id, motor] of Object.entries(motors)) {
      const record = ownEntry(records, id);
      if (!record) continue;
      const { spec } = record;
      let curve = curveIdentities.get(spec.times);
      if (!curve || curve.spec.thrusts !== spec.thrusts || curve.spec.masses !== spec.masses
        || curve.spec.designation !== spec.designation || curve.spec.diameter !== spec.diameter
        || curve.spec.length !== spec.length || curve.spec.cgX !== spec.cgX) {
        curve = { spec, identity: flightIdentity(spec) };
        curveIdentities.set(spec.times, curve);
      }
      motor.fingerprintCurve = curve.identity;
      if (motor.autoDelay) {
        // The probe starts from the mounted delay, which can drive staging.
        motor.fingerprintAuto = JSON.stringify([String(record.spec.ejectionDelay), mountedDelaySelection(record).constraint ?? null]);
      }
      if (motor.exMotorId !== undefined) {
        const effectiveId = record.meta.exMotorId ?? record.meta.motorId;
        motor.fingerprintExExit = effectiveId?.startsWith('ex:')
          ? nozzleForMountedEx(effectiveId, physicalRecords, key => exById.get(key))?.exitDiameterM ?? null
          : null;
      }
    }
    const kg = primary === null ? undefined : ownEntry(records, primary)?.padMassKg;
    const path = primary === null ? undefined : mountPaths.get(primary);
    const fingerprintPadMass = typeof kg === 'number' && Number.isFinite(kg) && kg > 0 && path ? { kg, path } : undefined;
    // The writer reads the live stage values when no row projection is supplied.
    if (config.id === workingId) {
      return { ...config, motors, fingerprintPadMass, stageMassOverrides: undefined, nozzles: undefined };
    }
    const projected = reconcileConfigTree(tree, config, { mass: String, length: String }, previousLoadout).tree;
    const nozzles = Object.fromEntries(nozzleStages(projected).flatMap(stage =>
      stage.id ? [[stage.id, boundedNozzleDiameter(stage['nozzleExitDiameter'])]] : []));
    return { ...config, motors, fingerprintPadMass, stageMassOverrides: captureTreeStageMass(projected), nozzles };
  });
  let nextId = 0;
  return exportOrk({ name: tree.name ?? 'My Rocket', tree, configs, measured, launch: design.launch,
    newId: () => String(++nextId), forFingerprint: true });
}

export async function flightDesignFingerprint(
  design: FingerprintDesign, exMotors: readonly ExMotor[] = [], refusedMountIds: readonly string[] = [],
): Promise<string | undefined> {
  try {
    const input = new TextEncoder().encode(canonicalOrk(designXml(design, exMotors, refusedMountIds)));
    const digest = await crypto.subtle.digest('SHA-256', input);
    return 'fp1:' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  } catch { return undefined; }
}
