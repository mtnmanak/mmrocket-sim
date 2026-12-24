import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import { mountBore } from '../tree/scaleRocket.js';
import { kernelStageIdByNode, motorMounts, mountName } from '../tree/treeModel.js';
import { motorLengthLimit } from '../tree/motorLength.js';
import { kernelNum } from '../tree/kernelDefaults.js';
import { diameterClass, fitsMount, MOUNT_TOLERANCE_MM, nearestCommonClass } from './motorDb.js';
import { hasAssumedMotorBore } from './assumedBore.js';
import { motorIdentity } from './hardwareMass.js';
import { canDrillToDelay, delayPolicy, fixedPluggedOnly } from './motorDelayPolicy.js';
import { mountedDelayEntry } from './motorLabels.js';
import { withAuto, withDelay } from './mountDelayEdits.js';
import { stableJson } from './dirtyState.js';
import { overrideFor } from './flightState.js';
import type { OrkMotorRef } from './orkFile.js';
import { mountNamesOf } from './designDerivation.js';

// All fields reconcileIncludedMotor/restateBackedOutMotor can write or delete.
// Keep raw bookkeeping too: captureStageMass intentionally discards stale marks,
// whereas a silent stale-mark retirement must be reversible by this receipt.
const STAGE_FIELDS = ['overrideMass', 'overrideCGX', 'overrideSubcomponentsMass',
  'overrideSubcomponentsCG', 'overrideIncludesMotor', 'statedStageFigures'] as const;
const stageFields = (node: Record<string, unknown>) => Object.fromEntries(
  STAGE_FIELDS.filter(key => Object.hasOwn(node, key)).map(key => [key, node[key]]));

export function otherMountStageChanges(before: RocketTree, after: RocketTree) {
  return before.components.flatMap(stage => {
    const next = after.components.find(s => s.id === stage.id);
    if (!stage.id || !next) return [];
    const oldFields = stageFields(stage);
    const newFields = stageFields(next);
    return stableJson(oldFields) === stableJson(newFields) ? []
      : [{ id: stage.id, before: oldFields, after: newFields }];
  });
}

export function otherMountStagesHold(tree: RocketTree, changes: ReturnType<typeof otherMountStageChanges>) {
  return changes.every(change => {
    const stage = tree.components.find(s => s.id === change.id);
    return stage && stableJson(stageFields(stage)) === stableJson(change.after);
  });
}

export function restoreOtherMountStages(tree: RocketTree, changes: ReturnType<typeof otherMountStageChanges>): RocketTree {
  return { ...tree, components: tree.components.map(stage => {
    const change = changes.find(c => c.id === stage.id);
    if (!change) return stage;
    const next = { ...stage };
    for (const key of STAGE_FIELDS) delete next[key];
    return Object.assign(next, change.before);
  }) };
}

/** Inherit the target's delay when the new motor offers it. */
export function otherMountMotor(fresh: MountMotor, old?: MountMotor, ref?: OrkMotorRef): MountMotor {
  const { padMassKg: _mass, padMassWeighedWith: _set, ...unweighed } = fresh;
  const next = { ...unweighed, ignition: old?.ignition ?? fresh.ignition };
  const entry = mountedDelayEntry(fresh);
  const policy = delayPolicy(entry);
  if (fixedPluggedOnly(policy)) return withDelay(next, Infinity);
  if (fresh.spec.ejectionDelay === Infinity && !fresh.meta.autoDelay) return withAuto(next, false);
  if (!old && !ref) return next;
  if (old ? old.meta.autoDelay : ref?.autoDelay && !ref.rktEveryDelay) return withAuto(next, true);
  // RockSim's "every delay" states none: its number, or plugged, only stood in for a motor the app could not match.
  const delay = old ? old.spec.ejectionDelay : ref!.rktEveryDelay ? undefined : ref!.delay;
  const options = policy.kind === 'fixed' ? policy.soldDelays : fresh.meta.availableDelays ?? [];
  if (delay !== undefined) {
    // Dec21:S1e-g1: an adjustable motor also keeps a delay it can be drilled to.
    if (delay === Infinity || options.includes(delay) || canDrillToDelay(entry, delay)) return withDelay(next, delay);
  }
  const finite = options.filter(Number.isFinite);
  const fallback = finite[finite.length - 1] ?? options[options.length - 1];
  return fallback === undefined ? withAuto(withDelay(next, 0), true) : withDelay(next, fallback);
}

function sameMotor(a: MountMotor, b: MountMotor): boolean {
  return motorIdentity(a.meta, a.spec.designation) === motorIdentity(b.meta, b.spec.designation)
    && a.meta.motorId === b.meta.motorId
    && !!a.meta.autoDelay === !!b.meta.autoDelay
    && stableJson({ ...a.spec, ...(a.meta.autoDelay ? { ejectionDelay: null } : {}) })
      === stableJson({ ...b.spec, ...(b.meta.autoDelay ? { ejectionDelay: null } : {}) });
}

/** Nearest physical stage: a parallel booster is not its carrying core stage. */
function peers(tree: RocketTree, sourceId: string) {
  const stages = kernelStageIdByNode(tree);
  const stage = stages.get(sourceId);
  return stage === undefined ? [] : motorMounts(tree).filter(m => stages.get(m.id!) === stage);
}

/**
 * The case sizes a mount can stand for. An estimated wall leaves two readings: a thick 38 mm tube is nearest 38 by its
 * outside diameter only, a thin 29 mm airframe (34 mm outside) nearest 29 by its estimated bore only.
 */
function boreGroupsMm(mount: ComponentNode): number[] {
  return hasAssumedMotorBore(mount)
    ? [nearestCommonClass(kernelNum(mount, 'outerRadius') * 2000), nearestCommonClass(mountBore(mount) * 1000)]
    : [Math.round(mountBore(mount) * 1000)];
}

const sameBoreGroup = (a: readonly number[], b: readonly number[]): boolean => a.some(x => b.some(y =>
  diameterClass(x) === diameterClass(y) || Math.abs(x - y) <= MOUNT_TOLERANCE_MM));

function boreSkipReason(mount: ComponentNode, sourceGroupsMm: readonly number[], motorDiameterMm: number) {
  // The outside diameter still bounds what can fit when the wall is estimated.
  const fitDiameterMm = hasAssumedMotorBore(mount) ? kernelNum(mount, 'outerRadius') * 2000 : mountBore(mount) * 1000;
  if (!fitsMount(fitDiameterMm, { diameter: motorDiameterMm })) return 'narrow';
  return sameBoreGroup(boreGroupsMm(mount), sourceGroupsMm) ? null : 'bore';
}

/** Pending offers track exact bores. Loaded receipts track whether each bore still fits the pick. */
export function otherMountShape(tree: RocketTree, sourceId: string, loadedMotorDiameterMm?: number): string {
  const stages = kernelStageIdByNode(tree);
  const mounts = peers(tree, sourceId);
  const source = mounts.find(m => m.id === sourceId);
  const sourceBoresMm = source ? boreGroupsMm(source) : [];
  return JSON.stringify(mounts.map(m => [m.id, stages.get(m.id!), mountName(m),
    loadedMotorDiameterMm === undefined || !source ? [mountBore(m), hasAssumedMotorBore(m), boreGroupsMm(m)]
      : boreSkipReason(m, sourceBoresMm, loadedMotorDiameterMm) === null,
    motorLengthLimit(m)]));
}

export function otherMountPlan(tree: RocketTree, motors: Record<string, MountMotor>, sourceId: string, refs: Record<string, OrkMotorRef> = {}) {
  const source = overrideFor(motors, sourceId);
  const names = mountNamesOf(motorMounts(tree));
  const mounts = peers(tree, sourceId);
  const sourceMount = mounts.find(m => m.id === sourceId);
  const targets: { id: string; name: string; replaces?: string; loadLabel?: string; boreAssumed?: true }[] = [];
  const skipped: { id: string; name: string; reason: 'narrow' | 'bore' | 'short'; limit?: number }[] = [];
  if (!source || !sourceMount) return { targets, skipped };
  const sourceBores = boreGroupsMm(sourceMount);
  for (const mount of mounts) {
    const id = mount.id!;
    if (id === sourceId) continue;
    const name = names[id]!;
    const limit = motorLengthLimit(mount);
    const boreSkip = boreSkipReason(mount, sourceBores, source.spec.diameter * 1000);
    if (boreSkip) skipped.push({ id, name, reason: boreSkip });
    else if (limit !== null && source.spec.length > limit + 1e-9) skipped.push({ id, name, reason: 'short', limit });
    else {
      const old = overrideFor(motors, id);
      const ref = overrideFor(refs, id);
      const next = otherMountMotor(source, old, ref);
      if (old && sameMotor(old, next)) continue;
      const replaces = old?.label ?? ref?.designation;
      targets.push({ id, name, loadLabel: next.label, ...(replaces ? { replaces } : {}),
        ...(hasAssumedMotorBore(mount) ? { boreAssumed: true } : {}) });
    }
  }
  return { targets, skipped };
}

/** Restore only the affected mounts; absent records/references become absent again. */
export function restoreOtherMounts<T>(current: Record<string, T>, before: Record<string, T>, ids: readonly string[]): Record<string, T> {
  const next = { ...current };
  for (const id of ids) {
    if (Object.hasOwn(before, id)) next[id] = before[id]!;
    else delete next[id];
  }
  return next;
}
