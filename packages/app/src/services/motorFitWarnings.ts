import type { EngineWarning, RocketTree } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import { INITIAL_UNITS, noticeEqual, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import { motorLengthLimit } from '../tree/motorLength.js';
import { motorRoomMeasurer } from '../tree/motorRoom.js';
import { mountBore } from '../tree/scaleRocket.js';
import { hasAssumedMotorBore } from './assumedBore.js';
import { findNode, motorMounts, mountName, updateNode } from '../tree/treeModel.js';
import { fitsMount, MOUNT_TOLERANCE_MM } from './motorDb.js';
import { noteField, noteText } from './noteField.js';
import { mountNamesOf } from './batchLoadout.js';

type FitEvidence = { actualM: number; limitM: number } & (
  { kind: 'estimated-room'; limitedBy?: string } | { kind: 'length-limit' | 'bore' }
);

function fitDetail(fit: FitEvidence, mount: string, motor: string, units: UnitSelection): string {
  const name = `“${mount}”: ${motor}`;
  const actual = noticeQuantity('motorDimensions', fit.actualM, units, { against: fit.limitM });
  const limit = noticeQuantity('motorDimensions', fit.limitM, units);
  if (fit.kind === 'bore') return noteText(`${name}: motor diameter ${actual} exceeds the mount bore ${limit}. `
    + 'The real rocket could not be built this way. The simulation still flies this motor and does not model the interference.');
  const estimated = fit.kind === 'estimated-room';
  const stopName = estimated && typeof fit.limitedBy === 'string' ? noteField(fit.limitedBy) : '';
  const stop = stopName.trim() ? `, to “${stopName}”` : '';
  return noteText(`${name}: Motor length ${actual} exceeds ${estimated ? 'estimated room' : 'Max motor length'} ${limit}${stop}. `
    + (estimated ? 'The modelled motor room is an estimate; check the real clearance. ' : 'Check the real clearance. ')
    + 'The motor may hit parts inside the rocket; the simulation does not model this collision.');
}

/** Older warnings keep their original message when no valid SI evidence was saved. */
export function motorFitWarningDetail(warning: EngineWarning, units: UnitSelection): string | null {
  if (!('motorFit' in warning) || warning.motorFit === null || typeof warning.motorFit !== 'object') return null;
  const fit = warning.motorFit as Partial<FitEvidence>;
  const kindMatches = warning.key === 'MOTOR_TOO_WIDE' ? fit.kind === 'bore'
    : warning.key === 'MOTOR_TOO_LONG' && (fit.kind === 'estimated-room' || fit.kind === 'length-limit');
  const [mount, motor] = Array.isArray(warning.sources) ? warning.sources : [];
  return kindMatches && typeof mount?.name === 'string' && typeof motor?.name === 'string'
    && Number.isFinite(fit.actualM) && Number.isFinite(fit.limitM)
    ? fitDetail(fit as FitEvidence, noteField(mount.name), noteField(motor.name), units) : null;
}

/** Advice only: the kernel has no motor/airframe collision model. */
export function motorFitWarnings(tree: RocketTree, motors: readonly (readonly [string, MountMotor])[],
  units: UnitSelection = INITIAL_UNITS, displayName = noteField,
  opts?: { boundNumberedName?: (n: string) => string; names?: Record<string, string>; includeMountId?: boolean },
): EngineWarning[] {
  const warnings: (EngineWarning & { motorFit: FitEvidence })[] = [];
  let names: Record<string, string> | undefined;
  let measureRoom: ReturnType<typeof motorRoomMeasurer> | undefined;
  for (const [id, motor] of motors) {
    const mount = findNode(tree, id);
    if (!mount) continue;
    let labels: [mount: string, motor: string] | undefined;
    const add = (motorFit: FitEvidence) => {
      names ??= opts?.names ?? mountNamesOf(motorMounts(tree), displayName, opts?.boundNumberedName);
      labels ??= [Object.hasOwn(names, id) ? names[id]! : displayName(mountName(mount)), noteField(motor.label)];
      const [mountLabel, motorLabel] = labels;
      warnings.push({ key: motorFit.kind === 'bore' ? 'MOTOR_TOO_WIDE' : 'MOTOR_TOO_LONG', priority: 'NORMAL',
        message: fitDetail(motorFit, mountLabel, motorLabel, units), motorFit,
        sources: [{ ...(opts?.includeMountId ? { id } : {}), name: mountLabel }, { name: motorLabel }] });
    };
    const limit = motorLengthLimit(mount);
    const estimate = limit === null ? (measureRoom ??= motorRoomMeasurer(tree))(id, motor.spec.diameter) : null;
    const room = limit ?? estimate?.lengthM;
    if (room !== undefined && motor.spec.length > room + 1e-9) {
      if (estimate) {
        // Check the raw name first: a host formatter may turn a control-only
        // name into a visible placeholder such as "?".
        const limitedBy = noteField(estimate.limitedBy).trim() ? displayName(estimate.limitedBy) : '';
        add({ kind: 'estimated-room', actualM: motor.spec.length, limitM: room,
          ...(noteField(limitedBy).trim() ? { limitedBy } : {}) });
      } else {
        add({ kind: 'length-limit', actualM: motor.spec.length, limitM: room });
      }
    }
    const bore = mountBore(mount);
    const limitM = bore + MOUNT_TOLERANCE_MM / 1000;
    if (!hasAssumedMotorBore(mount) && motor.spec.diameter > limitM && !noticeEqual(motor.spec.diameter, limitM)) {
      add({ kind: 'bore', actualM: motor.spec.diameter, limitM: bore });
    }
  }
  return warnings;
}

/** File choices span configurations; keep original choices after ordinary motor edits. */
export function refreshFileMotorIds(tree: RocketTree, motorSets: readonly Record<string, MountMotor>[],
  keepExisting = false, mountIds?: ReadonlySet<string>): RocketTree {
  for (const mount of motorMounts(tree)) {
    if (mountIds && !mountIds.has(mount.id!)) continue;
    const previous = mount['fileMotorIds'];
    const ids = [...new Set([
      ...(keepExisting && Array.isArray(previous) ? previous.filter((id): id is string => typeof id === 'string') : []),
      ...motorSets.flatMap(motors => {
        const motor = Object.hasOwn(motors, mount.id!) ? motors[mount.id!] : undefined;
        const id = motor?.meta.motorId ?? motor?.meta.exMotorId;
        return id && !fitsMount(mountBore(mount) * 1000, { diameter: motor!.spec.diameter * 1000 }) ? [id] : [];
      }),
    ])];
    // An unchanged answer must not create a tree edit and cancel a held link flight.
    if ((ids.length || Array.isArray(previous)) && JSON.stringify(previous) !== JSON.stringify(ids)) {
      tree = updateNode(tree, mount.id!, { fileMotorIds: ids });
    }
  }
  return tree;
}
