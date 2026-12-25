import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import { mountBore } from '../tree/scaleRocket.js';
import { kernelStageIdByNode, motorMounts, mountName } from '../tree/treeModel.js';
import { motorLengthLimit } from '../tree/motorLength.js';
import { kernelNum } from '../tree/kernelDefaults.js';
import { diameterClass, fitsMount, MOUNT_TOLERANCE_MM } from './motorDb.js';
import { hasAssumedMotorBore } from './assumedBore.js';
import { motorIdentity } from './hardwareMass.js';
import { canDrillToDelay, delayPolicy, fixedPluggedOnly, listedDmsDelayOutsideRange } from './motorDelayPolicy.js';
import { mountedDelayEntry } from './motorLabels.js';
import { withAuto, withDelay } from './mountDelayEdits.js';
import { stableJson } from './dirtyState.js';
import { overrideFor } from './flightState.js';
import type { OrkMotorRef } from './orkFile.js';
import { mountNamesOf } from './designDerivation.js';
import { assignmentExit } from './motorAssignment.js';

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
    if (delay === Infinity || options.includes(delay) || canDrillToDelay(entry, delay)
      || listedDmsDelayOutsideRange(entry, delay)) return withDelay(next, delay);
  }
  const finite = options.filter(Number.isFinite);
  const fallback = finite[finite.length - 1] ?? options[options.length - 1];
  return fallback === undefined ? withAuto(withDelay(next, 0), true) : withDelay(next, fallback);
}

function sameMotor(a: MountMotor, b: MountMotor): boolean {
  return motorIdentity(a.meta, a.spec.designation) === motorIdentity(b.meta, b.spec.designation)
    && a.meta.motorId === b.meta.motorId
    && a.meta.statedNozzleExitM === b.meta.statedNozzleExitM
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

/** The least a tube is wider than its bore, both walls together (mm). */
const THIN_WALLS_MM = 0.5;

const outsideMm = (mount: ComponentNode): number => kernelNum(mount, 'outerRadius') * 2000;

/** Are these mounts of one size? Their bores say so, or a tube whose wall was guessed has the other's bore with a thinner wall. */
function sameSize(a: ComponentNode, b: ComponentNode): boolean {
  const x = Math.round(mountBore(a) * 1000), y = Math.round(mountBore(b) * 1000);
  if (diameterClass(x) === diameterClass(y) || Math.abs(x - y) <= MOUNT_TOLERANCE_MM) return true;
  if (hasAssumedMotorBore(a) === hasAssumedMotorBore(b)) return false;
  const [guessed, measured] = hasAssumedMotorBore(a) ? [a, b] : [b, a];
  const bore = mountBore(measured) * 1000;
  return bore >= mountBore(guessed) * 1000 && bore <= outsideMm(guessed) - THIN_WALLS_MM + 1e-9;
}

function boreSkipReason(mount: ComponentNode, source: ComponentNode, motorDiameterMm: number) {
  // The outside diameter still bounds what can fit when the wall is guessed.
  const fits = hasAssumedMotorBore(mount) ? motorDiameterMm <= outsideMm(mount) - THIN_WALLS_MM + 1e-9
    : fitsMount(mountBore(mount) * 1000, { diameter: motorDiameterMm });
  if (!fits) return 'narrow';
  return sameSize(mount, source) ? null : 'bore';
}

/** Pending offers track exact bores. Loaded receipts track whether each bore still fits the pick. */
export function otherMountShape(tree: RocketTree, sourceId: string, loadedMotorDiameterMm?: number): string {
  const stages = kernelStageIdByNode(tree);
  const mounts = peers(tree, sourceId);
  const source = mounts.find(m => m.id === sourceId);
  return JSON.stringify(mounts.map(m => [m.id, stages.get(m.id!), mountName(m),
    loadedMotorDiameterMm === undefined || !source ? [mountBore(m), hasAssumedMotorBore(m) ? outsideMm(m) : null]
      : boreSkipReason(m, source, loadedMotorDiameterMm) === null,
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
  for (const mount of mounts) {
    const id = mount.id!;
    if (id === sourceId) continue;
    const name = names[id]!;
    const limit = motorLengthLimit(mount);
    const boreSkip = boreSkipReason(mount, sourceMount, source.spec.diameter * 1000);
    if (boreSkip) skipped.push({ id, name, reason: boreSkip });
    else if (limit !== null && source.spec.length > limit + 1e-9) skipped.push({ id, name, reason: 'short', limit });
    else {
      const old = overrideFor(motors, id);
      const ref = overrideFor(refs, id);
      const fresh = { ...source };
      assignmentExit(ref, old, fresh, undefined, true);
      const next = otherMountMotor(fresh, old, ref);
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
