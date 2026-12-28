import type { BatchMountRecord, SimRun } from './simReport.js';
import { validDelayResolution, type MountDelayRecord } from './autoDelaySolver.js';
import { boundedLoadoutMotorNames, motorEntryForIdentity, labelCatalogue } from './motorLabels.js';
import { noteText } from './noteField.js';
import type { ComponentNode } from '@online-openrocket/engine';
import { mountName } from '../tree/treeModel.js';

/** Frozen motor label, with the recorded designation for older runs. */
export function runMotorName(run: Pick<SimRun, 'motor' | 'motorDisplayName'>): string {
  return typeof run.motorDisplayName === 'string' && run.motorDisplayName.trim() ? run.motorDisplayName : run.motor;
}

const MAX_RECORDED_MOUNTS = 64;
export const LOADOUT_UNAVAILABLE = 'Complete motor loadout unavailable';

export function oversizedBatchMounts(value: unknown): boolean {
  return Array.isArray(value) && value.length > MAX_RECORDED_MOUNTS;
}

export function validBatchTargetMountIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(id => typeof id === 'string' && id.length > 0)
    && new Set(value).size === value.length;
}

export function hasMultipleBatchTargets(run: Pick<SimRun, 'batch' | 'batchTargetMountIds'>): boolean {
  return run.batch === true && validBatchTargetMountIds(run.batchTargetMountIds) && run.batchTargetMountIds.length > 1;
}

const MAX_MOUNT_TEXT_LENGTH = 1024;
const boundedMountText = (v: unknown): v is string => typeof v === 'string'
  && v.length <= MAX_MOUNT_TEXT_LENGTH && noteText(v).length <= MAX_MOUNT_TEXT_LENGTH;

/** Validate the optional maker at recording and storage boundaries. */
export function recordedExManufacturer(manufacturer: unknown, value: unknown): string | undefined {
  if (manufacturer !== 'EX' || typeof value !== 'string' || value.length > MAX_MOUNT_TEXT_LENGTH) return undefined;
  const maker = noteText(value).trim();
  return maker && maker !== 'EX' && maker.length <= MAX_MOUNT_TEXT_LENGTH ? maker : undefined;
}

export function displayedMountMotor(motor: string, maker: string): string {
  if (motor.startsWith(`${maker} `)) return motor;
  const label = `${maker} ${motor.replace(/^EX /, '')}`;
  return boundedMountText(label) ? label : motor;
}

/** Persisted evidence is accepted whole or discarded; never infer missing roles. */
export function validBatchMounts(value: unknown): value is BatchMountRecord[] {
  if (!Array.isArray(value) || oversizedBatchMounts(value)) return false;
  const seen = new Set<string>();
  return value.every((m: unknown) => {
    if (!m || typeof m !== 'object') return false;
    const r = m as BatchMountRecord;
    if (!boundedMountText(r.mountId) || !r.mountId || seen.has(r.mountId) || !boundedMountText(r.mountName) || !noteText(r.mountName).trim()
      || !['candidate', 'kept', 'empty'].includes(r.role)
      || (r.role === 'empty' ? r.motor !== null : !boundedMountText(r.motor) || !noteText(r.motor).trim())
      || !Number.isInteger(r.count) || r.count < 1 || r.count > 1000
      || (r.ignition !== undefined && (r.role === 'empty' || !['never', 'flight-stopped', 'after-landing'].includes(r.ignition)))) return false;
    seen.add(r.mountId);
    return true;
  }) && value.some(m => m.role === 'candidate');
}

export const mountDidNotIgnite = (mount: Pick<BatchMountRecord, 'ignition'>): boolean =>
  mount.ignition === 'never' || mount.ignition === 'flight-stopped';

function delayIgnitionText(ignition: NonNullable<BatchMountRecord['ignition']>): string {
  return ignition === 'after-landing' ? 'Ignited after landing' : 'Did not ignite';
}

const ignitionLabel = (ignition: BatchMountRecord['ignition']): string =>
  ignition === 'never' ? ' (never ignites)'
    : ignition === 'flight-stopped' ? ' (did not ignite before the flight stopped)'
      : ignition === 'after-landing' ? ' (ignited after landing)' : '';

export function keptBatchMotorLabels(records: readonly BatchMountRecord[] | undefined): string[] {
  return (records ?? []).flatMap(m => m.role === 'kept' && m.motor !== null && m.ignition === undefined
    ? [`${m.count > 1 ? `${m.count}× ` : ''}${noteText(m.motor)}`] : []);
}

/** Number duplicate display names in design order, before any role filtering. */
export function namedBatchMounts<T extends { mountName: string }>(
  mounts: readonly T[], clean = noteText, boundNumberedName: (name: string) => string = name => name,
): T[] {
  const names = mounts.map(m => clean(m.mountName).trim().replace(/\s+/g, ' '));
  const totals = new Map<string, number>();
  for (const name of names) totals.set(name, (totals.get(name) ?? 0) + 1);
  const reserved = new Set(names);
  const seen = new Map<string, number>();
  return mounts.map((m, i) => {
    const name = names[i]!;
    let index = (seen.get(name) ?? 0) + 1;
    if (totals.get(name)! === 1) return { ...m, mountName: name };
    let mountName = boundNumberedName(`${name} ${index}`);
    while (reserved.has(mountName)) mountName = boundNumberedName(`${name} ${++index}`);
    seen.set(name, index);
    reserved.add(mountName);
    return { ...m, mountName };
  });
}

/** The numbered mount card headings, with an optional display sanitizer for API callers. */
export function mountNamesOf(
  mounts: readonly ComponentNode[], clean?: (name: string) => string, boundNumberedName?: (name: string) => string,
): Record<string, string> {
  return Object.fromEntries(namedBatchMounts(mounts.map(m => ({ id: m.id!, mountName: mountName(m) })), clean, boundNumberedName)
    .map(m => [m.id, m.mountName]));
}

/** Group the frozen motor names in order of first appearance on the design. */
export function mountLoadoutGroups(mounts: readonly BatchMountRecord[]): BatchMountRecord[][] {
  const groups = new Map<string, BatchMountRecord[]>();
  for (const m of mounts) {
    const key = JSON.stringify([m.motor, m.ignition]);
    const group = groups.get(key) ?? [];
    group.push(m);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Format already-named mounts; role subsets must never allocate names again. */
export function mountLoadoutText(mounts: readonly BatchMountRecord[]): string {
  return mountLoadoutGroups(mounts).map(group => {
    const first = group[0]!;
    if (first.motor === null) return `${group.map(m => noteText(m.mountName)).join(', ')} empty`;
    // With unequal counts the multiplier must stay beside its own mount.
    const unequal = group.some(m => m.count !== first.count);
    const locations = group.map((m, i) => `${unequal || (i === 0 && m.count > 1) ? `×${m.count} ` : ''}${i === 0 || unequal ? 'in ' : ''}${noteText(m.mountName)}`);
    return `${noteText(first.motor)}${ignitionLabel(first.ignition)} ${locations.join(', ')}`;
  }).join('; ');
}

type LoadoutRun = Pick<SimRun, 'batch' | 'batchMounts' | 'delayResolution' | 'completeMotorCount' | 'batchLoadoutUnavailable'>
  & Partial<Pick<SimRun, 'manufacturer' | 'motorConfig' | 'batchTargetMountIds' | 'motor' | 'motorDisplayName' | 'motorCount' | 'delayMountId'>>;

/** Older Launch rows can still prove their total when only display bounds failed. */
export function launchMountCountsMatch(run: Pick<SimRun, 'batch' | 'batchMounts' | 'motorConfig' | 'motorCount' | 'importedSummary'>): boolean {
  if (run.batch === true || run.motorConfig || run.importedSummary || !Array.isArray(run.batchMounts)
    || !Number.isSafeInteger(run.motorCount)) return false;
  const ids = new Set<string>();
  let total = 0;
  let leads = 0;
  for (const mount of run.batchMounts) {
    if (!mount || typeof mount.mountId !== 'string' || !mount.mountId || ids.has(mount.mountId)
      || (mount.role !== 'candidate' && mount.role !== 'kept')
      || !Number.isSafeInteger(mount.count) || mount.count < 1) return false;
    ids.add(mount.mountId);
    total += mount.count;
    if (mount.role === 'candidate') leads++;
  }
  return leads === 1 && total === run.motorCount;
}

/** Launch totals survive even when the bounded mount breakdown does not. */
export function motorCountScope(run: Pick<SimRun, 'importedSummary' | 'batch' | 'motorConfig' | 'batchTargetMountIds' | 'batchMounts' | 'completeMotorCount'>): string {
  if (run.importedSummary) return 'not recorded';
  if (hasMultipleBatchTargets(run)) return 'installed in candidate mounts';
  if (run.motorConfig?.startsWith('mixed')) return 'all candidate groups';
  if (run.batch === true || run.motorConfig) return 'candidate group';
  return completeFlightMotorCount(run) ? 'installed in complete flight' : 'scope unknown';
}

/** Whether a Batch row flew motors besides its candidate, from the loadout or, where that is missing, the delay record. */
export function hasKeptBatchMotors(run: Pick<SimRun, 'batch' | 'motorConfig' | 'batchMounts' | 'boosterMotors' | 'delayResolution' | 'batchTargetMountIds'>): boolean {
  if (run.batch !== true && !run.motorConfig) return false;
  if (validBatchMounts(run.batchMounts)) return run.batchMounts.some(m => m.role === 'kept');
  if (Array.isArray(run.boosterMotors) && run.boosterMotors.length > 0) return true;
  // The groups of a mixed row are candidates too, and its delay record does not tell them from a kept motor.
  if (run.motorConfig?.startsWith('mixed') || !validDelayResolution(run.delayResolution)) return false;
  const targets = validBatchTargetMountIds(run.batchTargetMountIds) ? run.batchTargetMountIds : [];
  return targets.length ? run.delayResolution.mounts.some(m => !targets.includes(m.mountId)) : run.delayResolution.mounts.length > 1;
}

/** A 4+2 row flew three pairs, two of which shared a motor. */
function mixedGroupCount(config: string): number {
  return config === 'mixed 4+2' ? 3 : config.split('+').length;
}

/** Explain where the three scalar motor identity fields come from. */
export function motorIdScope(run: SimRun): string {
  if (run.importedSummary) return '';
  const mounts = validBatchMounts(run.batchMounts) ? run.batchMounts : [];
  const delays = validDelayResolution(run.delayResolution) ? run.delayResolution.mounts : [];
  const config = run.motorConfig;
  if (config && /^mixed \d+(?:\+\d+)+$/.test(config)) {
    // A 4+2 row flies three groups of two: count them as Mount composition and Group delays number them.
    const groups = Math.max(mixedGroupCount(config), ...delays.map(m => m.group ?? 0));
    return `Diameter, Motor ID and Mount path: first of ${groups} motor groups`;
  }

  if (run.batch === true || run.motorConfig) {
    const count = hasMultipleBatchTargets(run) ? run.batchTargetMountIds!.length
      : mounts.filter(m => m.role === 'candidate').length;
    const firstMount = count > 1 ? `Mount path: first of ${count} candidate mounts` : '';
    if (!hasKeptBatchMotors(run)) return firstMount;
    const candidate = 'Diameter, Motor ID and Mount path: Batch candidate, not the kept motors';
    return firstMount ? `${candidate}; ${firstMount}` : candidate;
  }

  if (mounts.filter(m => m.role !== 'empty').length < 2 && delays.length < 2 && !hasLegacyLaunchPeers(run)) return '';
  // The loadout frozen at launch names the reported motor's mount; a damaged delay mount cannot overrule it.
  const leads = mounts.filter(m => m.role === 'candidate');
  const reportedId = leads.length === 1 ? leads[0]!.mountId : recordedPrimaryMountId(run, '');
  const reportedPath = mounts.find(m => m.mountId === reportedId)?.mountPath
    ?? delays.find(m => m.mountId === reportedId)?.mountPath;
  return reportedPath && reportedPath === run.mountPath
    ? 'Diameter, Motor ID and Mount path: reported motor'
    : 'Diameter and Motor ID: reported motor; Mount path: launch mount';
}

/** The recorded Launch motor whose metadata and delay the report shows. */
export function reportedLaunchMotor(run: Pick<SimRun, 'batch' | 'importedSummary' | 'batchMounts' | 'motorConfig' | 'completeMotorCount' | 'motor' | 'motorDisplayName' | 'manufacturer' | 'boosterMotors'>): string {
  if (run.batch === true || run.motorConfig || run.importedSummary) return '';
  if (validBatchMounts(run.batchMounts)) {
    const lead = namedBatchMounts(run.batchMounts).filter(m => m.role === 'candidate');
    if (lead.length === 1) return `${noteText(lead[0]!.motor!)} in ${noteText(lead[0]!.mountName)}`;
  }
  return (completeFlightMotorCount(run) || hasLegacyLaunchPeers(run)) && runMotorName(run)
    ? `${noteText(runMotorName(run))}${run.manufacturer ? ` (${noteText(run.manufacturer)})` : ''} · mount unavailable` : '';
}

/** Use the actual source of the scalar delay, including a non-primary Batch target. */
export function recordedPrimaryMountId(run: Pick<SimRun, 'batch' | 'batchMounts' | 'delayMountId'>, fallback: string): string {
  if (run.delayMountId) return run.delayMountId;
  if (!validBatchMounts(run.batchMounts)) return fallback;
  const lead = run.batchMounts.filter(m => m.role === 'candidate');
  return lead.length === 1 ? lead[0]!.mountId : fallback;
}

export function completeFlightMotorCount(run: Pick<SimRun, 'batch' | 'batchMounts' | 'importedSummary' | 'motorConfig' | 'completeMotorCount'>): boolean {
  return run.batch !== true && !run.importedSummary && !run.motorConfig && (run.completeMotorCount === true
    || validBatchMounts(run.batchMounts) || oversizedBatchMounts(run.batchMounts));
}

/** What each motor that did not burn in flight did instead, by mount. */
export function nonFlightDelayLabels(run?: Pick<SimRun, 'batchMounts'>): Map<string, string> {
  return new Map(validBatchMounts(run?.batchMounts)
    ? run.batchMounts.flatMap(m => m.ignition === undefined ? [] : [[m.mountId, delayIgnitionText(m.ignition)]]) : []);
}

/** What mounts that all stayed out of the flight did, in one statement. null when one of them burned in flight. */
function sharedIgnitionText(texts: readonly (string | undefined)[]): string | null {
  const distinct = new Set(texts);
  if (!distinct.size || distinct.has(undefined)) return null;
  return distinct.size === 1 ? [...distinct][0]! : 'No ignition in flight';
}

/**
 * What the motor behind a run's one delay figure did, when it did not burn in flight: the figure then says nothing about
 * the flight. Where the source is not recorded, every mount it could be must have stayed out of the flight. null when it
 * burned in flight, or when the record cannot tell.
 */
export function recordedScalarIgnition(run: Pick<SimRun, 'batch' | 'batchMounts' | 'delayMountId'>): string | null {
  const labels = nonFlightDelayLabels(run);
  const source = recordedPrimaryMountId(run, '');
  if (source) return labels.get(source) ?? null;
  return sharedIgnitionText(labels.size ? run.batchMounts!.filter(m => m.role === 'candidate').map(m => labels.get(m.mountId)) : []);
}

/** Catalogue fields describe one reported motor on a mixed complete loadout. */
export function separatelyScopedMotorMetadata(run: LoadoutRun & Pick<SimRun, 'motorConfig' | 'boosterMotors'>): boolean {
  if (run.batch === true || run.motorConfig) return false;
  if (validBatchMounts(run.batchMounts)) return new Set(run.batchMounts.map(m => m.motor)).size > 1;
  return completeFlightMotorCount(run) || Boolean(run.boosterMotors?.length);
}

/** Frozen installed loadout, also captured by Launch; never read today's picker. */
export function flownLoadoutText(run: LoadoutRun & Pick<SimRun, 'importedSummary' | 'motorConfig' | 'motor' | 'motorDisplayName' | 'manufacturer'>): string | null {
  if (run.batch === true) return batchLoadoutText(run);
  if (validBatchMounts(run.batchMounts)) {
    const first = run.batchMounts[0]!;
    return run.batchMounts.length === 1 && first.count === 1 && first.ignition === undefined
      ? null : mountLoadoutText(run.batchMounts);
  }
  if (!completeFlightMotorCount(run)) return null;
  const motor = noteText(runMotorName(run) || 'Unknown motor');
  return `${motor}${run.manufacturer ? ` (${noteText(run.manufacturer)})` : ''} · mount breakdown unavailable`;
}

/** Peers establish a mixed Launch, while the recorded total has unknown scope. */
export function hasLegacyLaunchPeers(run: Pick<SimRun, 'batch' | 'batchMounts' | 'motorConfig' | 'importedSummary' | 'boosterMotors'>): boolean {
  return run.batch !== true && !run.motorConfig && !run.importedSummary && !!run.boosterMotors?.length && !validBatchMounts(run.batchMounts);
}

export const PER_MOUNT_OPTIMA_UNAVAILABLE = 'Per-mount optima unavailable';

export function multipleRecordedDelayMounts(run: Parameters<typeof hasLegacyLaunchPeers>[0]): boolean {
  return hasLegacyLaunchPeers(run)
    || (validBatchMounts(run.batchMounts) && run.batchMounts.filter(mount => mount.role !== 'empty').length > 1);
}

/** Without the frozen loadout, a fixed delay cannot establish that a mount ignited. */
export function unavailableBatchDelayText(run: Pick<SimRun, 'batch' | 'motorConfig' | 'batchMounts' | 'batchLoadoutUnavailable'>): string | null {
  return (run.batch === true || run.motorConfig?.startsWith('mixed'))
    && (run.batchLoadoutUnavailable === true || oversizedBatchMounts(run.batchMounts)) ? 'Per-mount delays unavailable' : null;
}

type LaunchDelayEvidence = Pick<SimRun, 'batch' | 'batchMounts' | 'importedSummary' | 'motorConfig' | 'completeMotorCount' | 'launchAllUnlit'>;

/** A missing complete Launch loadout cannot establish a flown delay. */
export function missingLaunchLoadoutDelayText(run: LaunchDelayEvidence): string | null {
  if (!completeFlightMotorCount(run) || validBatchMounts(run.batchMounts)) return null;
  return run.launchAllUnlit === true ? 'Did not ignite' : 'Delay unavailable';
}

/** Qualify recorded delays while preserving ignition evidence. */
export function candidateDelayText(run: LaunchDelayEvidence & Pick<SimRun, 'delayResolution' | 'batchLoadoutUnavailable' | 'delayMountId' | 'boosterMotors'>
  & Partial<Pick<SimRun, 'optimumDelayS' | 'recommendedDelayS'>>,
  field: 'flownDelay' | 'rawOptimum' | 'recommendedDelay', format: (value: number) => string,
  mode: 'display' | 'workbook' | 'details' = 'display'): string | null {
  const batch = run.batch === true || run.motorConfig === 'single' || Boolean(run.motorConfig?.startsWith('mixed'));
  const unavailable = unavailableBatchDelayText(run);
  if (unavailable) return mode === 'details' ? null : unavailable;

  const mounts = validBatchMounts(run.batchMounts) ? run.batchMounts : null;
  const resolution = validDelayResolution(run.delayResolution) ? run.delayResolution : null;
  const scalar = field === 'rawOptimum' ? run.optimumDelayS : run.recommendedDelayS;
  // The motor behind the run's one figure did not burn in flight: that figure is no archived optimum to pass on either.
  const scalarState = mode === 'details' ? null : recordedScalarIgnition(run);
  if (mode !== 'details' && field !== 'flownDelay' && !resolution && !scalarState
      && (run.delayResolution !== undefined || multipleRecordedDelayMounts(run))
      && typeof scalar === 'number' && Number.isFinite(scalar)) {
    return `Legacy summary ${field === 'rawOptimum' ? 'optimum' : 'recommendation'}: ${format(scalar)} · ${PER_MOUNT_OPTIMA_UNAVAILABLE}`;
  }
  let shown: readonly Pick<BatchMountRecord, 'mountId' | 'mountName' | 'ignition'>[];
  if (mounts) {
    if (!batch && mode === 'workbook' && field === 'flownDelay'
        && mounts.find(m => m.mountId === recordedPrimaryMountId(run, ''))?.ignition === 'after-landing') {
      return 'Ignited after landing';
    }
    shown = namedBatchMounts(mounts).filter(m => batch ? m.role === 'candidate' : m.role !== 'empty');
    // The workbook's cell is the run's one figure, so it follows the motor behind it. The CSV and the tables name each
    // mount, and answer for the whole row only when none of its motors burned in flight and no delay record is left.
    const optimum = field !== 'flownDelay';
    const state = mode === 'workbook' ? (resolution && (batch || optimum) ? null : scalarState)
      : mode === 'display' && !resolution && (batch || optimum)
        ? sharedIgnitionText(shown.map(m => m.ignition && delayIgnitionText(m.ignition))) : null;
    if (state) return state;
    const hasNonFlightMount = shown.some(m => m.ignition !== undefined);
    if (batch && shown.length > 1 && !resolution) return mode === 'details' ? null : 'Per-mount delays unavailable';
    if (!batch && shown.every(mountDidNotIgnite)) {
      return field === 'flownDelay' && mode !== 'details' ? 'Did not ignite' : null;
    }
    if (mode !== 'display') {
      // A secondary mount's qualifier belongs in details if the primary can still supply a scalar.
      const primaryId = batch && hasNonFlightMount ? recordedPrimaryMountId(run, '') : '';
      const primaryLit = shown.some(m => m.mountId === primaryId && m.ignition === undefined);
      const discloseInPrimary = batch && hasNonFlightMount && !primaryLit;
      if ((mode === 'workbook') !== discloseInPrimary) return null;
    }
    const hasFiringKeptMotor = batch && mounts.some(m => m.role === 'kept' && m.ignition === undefined);
    if (!hasNonFlightMount && (!resolution || (shown.length < 2 && !hasFiringKeptMotor))) return null;
  } else {
    const missing = missingLaunchLoadoutDelayText(run);
    // Without the loadout no per-mount value is established, whichever delay field is asked for.
    if (missing) return field === 'flownDelay' && mode !== 'details' ? missing : null;
    // Archived rows can supply recorded names without establishing loadout roles.
    const legacy = resolution?.mounts;
    if (mode === 'workbook' || !legacy || legacy.length < 2 || oversizedBatchMounts(legacy)
      || !legacy.every(m => [m.mountId, m.mountName, m.motorIdentity].every(boundedMountText))) return null;
    shown = legacy;
  }
  const delays = new Map(resolution?.mounts.map(d => [d.mountId, d[field]]));
  const values = shown.map(m => m.ignition === undefined ? delays.get(m.mountId) ?? null : delayIgnitionText(m.ignition).toLowerCase());
  if (mode === 'details' && values.every(value => value === values[0])) return null;
  return shown.map((m, i) => {
    const name = noteText(m.mountName).trim() || noteText(m.mountId);
    const value = values[i];
    return `${name}: ${value === 'plugged' ? 'P' : value == null ? 'unavailable' : typeof value === 'string' ? value : format(value)}`;
  }).join('; ');
}

export const SAME_MOTOR_CONFIG_LABEL = 'Same motor in every target';

/** Mixed tags name the pattern; the candidate motor count includes all pod copies. */
export function batchMotorConfigLabel(run: Pick<SimRun, 'motorConfig' | 'motorCount'>): string {
  const tag = run.motorConfig;
  if (tag === 'single') return SAME_MOTOR_CONFIG_LABEL;
  if (!tag) return '';
  const pattern = /^mixed (\d+\+\d+(?:\+\d+)?)$/.exec(tag);
  const count = pattern?.[1]?.split('+').reduce((sum, size) => sum + Number(size), 0);
  return count && (run.motorCount ?? 0) > count ? `${tag} per cluster` : noteText(tag);
}

const legacyRecords = new WeakMap<LoadoutRun, { evidence: LoadoutRun['delayResolution']; mounts: BatchMountRecord[] | null }>();

/** Delay vectors use solver order; frozen batch names belong to mount ids. */
export function delayReportMotorNames(mounts: readonly MountDelayRecord[], run: Pick<SimRun, 'batch' | 'batchMounts'> = {},
  mountOrder: readonly string[] = []): Map<string, string | null> | null {
  if (validBatchMounts(run.batchMounts)) {
    return new Map(run.batchMounts.map(m => [m.mountId, m.motor]));
  }
  // Legacy evidence still needs identity resolution. Use design order where
  // available, with a stable id order for mounts no longer in today's tree.
  const order = new Map(mountOrder.map((id, i) => [id, i]));
  const ordered = [...mounts].sort((a, b) => (order.get(a.mountId) ?? Infinity) - (order.get(b.mountId) ?? Infinity)
    || (a.mountId < b.mountId ? -1 : a.mountId > b.mountId ? 1 : 0));
  const catalogue = labelCatalogue();
  const names = boundedLoadoutMotorNames(ordered.map(m => motorEntryForIdentity(m.motorIdentity, catalogue)), catalogue);
  return names ? new Map(ordered.map((m, i) => [m.mountId, names[i]!])) : null;
}

export function batchLoadoutText(run: LoadoutRun): string | null {
  if (run.batch !== true) return null;
  if (run.batchLoadoutUnavailable || oversizedBatchMounts(run.batchMounts)) return LOADOUT_UNAVAILABLE;
  if (validBatchMounts(run.batchMounts)) {
    // A homogeneous sweep can now target several mounts; separate-ring mixes
    // also need their tube names. Legacy split-cluster group labels already
    // carry their counts and retain their compact configuration heading.
    const severalTargets = run.batchMounts.length > 1 && ((!run.motorConfig?.startsWith('mixed') && hasMultipleBatchTargets(run))
      || run.batchMounts.every(m => m.motor === run.batchMounts![0]!.motor)
      || run.batchMounts.every(m => m.count === 1));
    const only = run.batchMounts.length === 1 ? run.batchMounts[0]! : undefined;
    const maker = only?.role === 'candidate' && typeof run.manufacturer === 'string' ? noteText(run.manufacturer).trim() : '';
    const prefix = maker && !only?.motor?.startsWith(`${maker} `) ? `${maker} ` : '';
    return severalTargets || (only && only.count > 1) || run.batchMounts.some(m => m.role !== 'candidate' || m.ignition !== undefined)
      ? prefix + mountLoadoutText(namedBatchMounts(run.batchMounts)) : null;
  }
  const legacy = legacyLoadoutRecords(run);
  if (!legacy) return null;
  if (!run.motorConfig?.startsWith('mixed')) {
    // The row counts its candidate's motors, and that mount was appended after every retained one. With several
    // candidate mounts the count is their total, and no mount's own.
    const count = Number.isSafeInteger(run.motorCount) && !hasMultipleBatchTargets(run) ? run.motorCount! : 1;
    const lead = legacy.findIndex(m => m.mountId === run.delayMountId);
    const at = lead < 0 ? legacy.length - 1 : lead;
    // A retained mount's count was never recorded. Beside the same motor, the label would print it as a false ×1.
    const alone = legacy.every((m, i) => i === at || m.motor !== legacy[at]!.motor);
    return mountLoadoutText(count > 1 && alone ? legacy.map((m, i) => i === at ? { ...m, count } : m) : legacy);
  }
  // Dec21:S7f-b5: the vector supplies locations while the saved motor text supplies the candidate counts.
  const recorded = run.motor ? noteText(runMotorName({ motor: run.motor, motorDisplayName: run.motorDisplayName })).trim() : '';
  if (!recorded) return `${mountLoadoutText(legacy)} · motor counts per mount unavailable`;
  const targets = validBatchTargetMountIds(run.batchTargetMountIds) ? run.batchTargetMountIds : [];
  // Legacy split-cluster sweeps appended the candidate mounts after all retained assignments.
  // A 4+2 pattern used three pairs, two of which had the same motor.
  const groups = mixedGroupCount(run.motorConfig);
  const kept = targets.length ? legacy.filter(m => !targets.includes(m.mountId)) : legacy.slice(0, Math.max(0, legacy.length - groups));
  return kept.length ? `${recorded}; ${mountLoadoutText(kept)}` : recorded;
}

function legacyLoadoutRecords(run: LoadoutRun): BatchMountRecord[] | null {
  const legacy = run.delayResolution;
  const cached = legacyRecords.get(run);
  if (cached && cached.evidence === legacy) return cached.mounts;
  // Check size limits before resolving identities or constructing any display text.
  if (!legacy || !Array.isArray(legacy.mounts) || legacy.mounts.length < 2 || oversizedBatchMounts(legacy.mounts)
    || !legacy.mounts.every(m => m && [m.mountId, m.mountName, m.motorIdentity]
      .every(v => boundedMountText(v) && noteText(v).trim())) || !validDelayResolution(legacy)) return null;
  const catalogue = labelCatalogue();
  const motors = boundedLoadoutMotorNames(legacy.mounts.map(m => motorEntryForIdentity(m.motorIdentity, catalogue)), catalogue);
  if (!motors) return null;
  // Solver order cannot establish design-order numbers. Repeat recorded names.
  const mounts: BatchMountRecord[] = legacy.mounts.map((m, i) => ({
    mountId: m.mountId, mountName: m.mountName, role: 'kept',
    motor: motors[i]!, count: 1,
  }));
  legacyRecords.set(run, { evidence: legacy, mounts });
  return mounts;
}

/** New exports need explicit roles; legacy delay vectors cannot identify a candidate. */
export function batchOtherMountsText(run: LoadoutRun): string {
  return run.batch === true && validBatchMounts(run.batchMounts)
    ? mountLoadoutText(namedBatchMounts(run.batchMounts).filter(m => m.role !== 'candidate')) : '';
}
