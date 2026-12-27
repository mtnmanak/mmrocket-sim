import { expect } from 'vitest';
import { normalizeRunCommentTypes, type DeploymentReport, type DesignMatchKey, type FreshSimRun } from './simReport.js';
import type { AckKey } from './warningAck.js';

/**
 * A run with its wall-clock and random fields set aside, for comparing two
 * Launches of one design (the headless Launch's tests, 2026-10-01). `id` and
 * `when` come from Date.now()/Math.random() (simReport's buildSimRun), and
 * `execMs` and the delay solve's `elapsedMs` are wall time
 * (autoDelaySolver). EVERYTHING ELSE must match exactly — floats included:
 * same process, same kernel, same inputs. Never compare a run against a
 * hard-coded kernel float (CI's Node 22 and a desktop's Node 24 can differ in
 * the last bits); compare two computed runs, as every caller of this does.
 */
export function comparable(run: FreshSimRun) {
  const { id: _id, when: _when, execMs: _ms, warningAckDesignId: _warningAckDesignId, ...rest } = run;
  normalizeRunCommentTypes(rest);
  return {
    ...rest,
    ...(rest.delayResolution ? { delayResolution: { ...rest.delayResolution, elapsedMs: 0 } } : {}),
  };
}

/** A provenance key as plain values: the key of the saved file is made on demand (Dec26:BX26-1), and two functions are never equal. */
export const provenanceValues = <T extends Pick<DesignMatchKey, 'fileKey'>>(key: T) => ({ ...key, fileKey: [key.fileKey?.(true), key.fileKey?.(false)] });

/**
 * `comparable`, less the fields that carry a node id: the design, motor-set,
 * whole-set and per-mount motor-data keys, and each delay row's mount id.
 * Recovery-event and deployment ids are renumbered while preserving their
 * relationships and every payload. Ids are minted per parse (treeModel's freshId, a
 * module-level counter), so two parses of the same bytes number the
 * same parts differently — this is how a run from `simulateFile` (its own
 * parse) is compared with one from another parse of the same file. Every other
 * field must still match exactly. (Moved here from simulateFile.test.ts,
 * 2026-10-01, when the agreement test began calling simulateFile too.)
 */
export function idFree(run: FreshSimRun) {
  expect(typeof run.motorDataKey).toBe('string');
  const {
    designKey: _d, motorSetKey: _m, motorDataKey: _md, motorDataKeys: _mds, delayMountId, delayResolution, ...rest
  } = comparable(run);
  const ids = new Map<string, number>();
  const renumber = (id: string): number => {
    if (!ids.has(id)) ids.set(id, ids.size);
    return ids.get(id)!;
  };
  const renumberDeployment = (deployment: DeploymentReport) => ({
    ...deployment,
    ...(deployment.sourceId === undefined ? {} : { sourceId: renumber(deployment.sourceId) }),
  });
  const renumberAck = (ack: AckKey | null) => ack === null ? null : {
    ...ack, subject: ack.subject.map(([kind, subject, role]) => [kind, kind === 'id' ? renumber(subject) : subject, ...(role ? [role] : [])]),
  };
  return {
    ...rest,
    // J1 Launch also freezes loadout evidence. Preserve every field while
    // normalizing per-parse ids with the same map used by recovery events.
    ...(rest.batchMounts ? { batchMounts: rest.batchMounts.map(m => ({ ...m, mountId: renumber(m.mountId) })) } : {}),
    ...(delayMountId ? { delayMountId: renumber(delayMountId) } : {}),
    deployments: rest.deployments.map(renumberDeployment),
    ...(rest.branches ? { branches: rest.branches.map(branch => ({ ...branch,
      ...(branch.stageId === undefined ? {} : { stageId: renumber(branch.stageId) }),
      deployments: branch.deployments.map(renumberDeployment),
    })) } : {}),
    ...(rest.recoveryEvents ? { recoveryEvents: rest.recoveryEvents.map((event) => ({
      ...event,
      ...(event.sourceId === undefined ? {} : { sourceId: renumber(event.sourceId) }),
      ...(event.motorMountId === undefined ? {} : { motorMountId: renumber(event.motorMountId) }),
    })) } : {}),
    ...(rest.commentAcks ? { commentAcks: rest.commentAcks.map(renumberAck) } : {}),
    ...(rest.simWarningAcks ? { simWarningAcks: rest.simWarningAcks.map(renumberAck) } : {}),
    delayResolution: delayResolution
      && { ...delayResolution, mounts: delayResolution.mounts.map(({ mountId: _id, ...m }) => m) },
  };
}
