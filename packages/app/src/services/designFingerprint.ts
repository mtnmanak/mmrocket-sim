import type { MountMotor, SavedConfig } from '../model/design.js';
import { foldDeployEvent } from '../tree/deployEvent.js';
import { num } from '../tree/nodeNum.js';
import { boundedNozzleDiameter } from '../tree/nozzles.js';
import { findNode, motorMountPaths, nozzleStages, primaryMountSelector } from '../tree/treeModel.js';
import { mountedDelaySelection } from './autoDelaySolver.js';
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
  const hasMaskedExit = activeConfigId === null && nozzleStages(tree).some(stage => {
    const { id } = stage;
    if (!id) return false;
    const live = boundedNozzleDiameter(stage['nozzleExitDiameter']);
    return source.some(config => {
      const saved = ownEntry(config.nozzles, id);
      return saved !== undefined && boundedNozzleDiameter(saved) !== live;
    });
  });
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

const DISPLAY_ELEMENTS = new Set([
  'name', 'comment', 'designer', 'revision', 'kitname', 'designtype', 'mmrsimprovenance',
  'appearance', 'insideappearance', 'color', 'colour', 'decal', 'preset', 'linestyle',
  'simulations', 'simulation', 'conditions', 'docprefs', 'masscomponenttype',
  'mmrsim-tube-holes', 'conformal',
]);
const MATERIAL_ELEMENTS = new Set(['material', 'linematerial', 'filletmaterial']);
const TEXT_ELEMENTS = new Set(['designation', 'manufacturer', 'digest', 'overrideincludesmotor']);
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const numberText = (value: string): string => {
  const s = value.trim();
  return NUMBER.test(s) && Number.isFinite(Number(s)) ? String(Number(s)) : value;
};

function canonicalOrk(xml: string): string {
  const rows = new Map<string, string[]>();
  let part = 0;

  // Scan only the app writer's XML. It uses double-quoted, escaped
  // attributes, escaped leaf text and indentation between children.
  const shared: string[] = [];
  let output = shared;
  let configDepth = -1;
  const parents: string[] = [];
  let excluded = 0;
  const body = xml.slice(xml.indexOf('?>') + 2);
  let end = 0;
  for (const token of body.matchAll(/<(\/)?([\w-]+)((?:\s+[\w-]+="[^"]*")*)\s*(\/?)>|([^<]+)/g)) {
    if (token.index !== end) throw new Error('Unsupported .ork writer output');
    const [raw, closing, tag, attrs, selfClosing, leaf] = token;
    end += raw.length;
    if (tag === undefined) {
      if (excluded || !leaf || !leaf.trim()) continue;
      const parent = parents.at(-1);
      if (parent && MATERIAL_ELEMENTS.has(parent)) continue;
      if (parent === 'id') output.push(String(++part));
      else if (parent === 'motorloadoutrefusal') output.push('true');
      else if (parent) output.push(TEXT_ELEMENTS.has(parent) ? leaf : numberText(leaf));
      continue;
    }
    if (closing) {
      if (parents.pop() !== tag) throw new Error('Unbalanced .ork writer output');
      if (excluded) excluded--;
      else output.push(raw);
      if (parents.length === configDepth) {
        output = shared;
        configDepth = -1;
      }
      continue;
    }
    if (!selfClosing) parents.push(tag);
    if (excluded || DISPLAY_ELEMENTS.has(tag)) {
      if (!selfClosing) excluded++;
      continue;
    }
    const attributes: string[] = [];
    let config: string | undefined;
    for (const [, name, value] of attrs!.matchAll(/([\w-]+)="([^"]*)"/g)) {
      if (!name || value === undefined) continue;
      if (name === 'configid') { config = value; continue; }
      if ((tag === 'motorconfiguration' && name === 'default') || name === 'creator'
          || (MATERIAL_ELEMENTS.has(tag) && (name === 'group' || name === 'mmrsim-fillet-fallback'))) continue;
      attributes.push(` ${name}="${numberText(value)}"`);
    }
    attributes.sort();
    // Anchor each explicit config block in the shared XML, then sort whole rows.
    if (config !== undefined) {
      let row = rows.get(config);
      if (!row) { row = []; rows.set(config, row); }
      output = row;
      output.push(`@${shared.length}:`);
      configDepth = parents.length - 1;
    }
    output.push(`<${tag}${attributes.join('')}${selfClosing ? '/' : ''}>`);
  }
  if (end !== body.length || parents.length) throw new Error('Incomplete .ork writer output');
  return shared.join('') + JSON.stringify([...rows.values()].map(row => row.join('')).sort());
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
