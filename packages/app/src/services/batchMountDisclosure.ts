import type { IgnitionEvent, MotorSpec, RocketTree } from '@online-openrocket/engine';
import type { FlightTree, IgnitionTuple, MountMotor } from '../model/design.js';
import { hasIgnitionSourceStage, findNode, motorMounts, mountsIn, mountMotorCount, mountName, stageIdByNode } from '../tree/treeModel.js';
import { knownUnlitIgnition } from './ignitionEvent.js';
import { mountBore } from '../tree/scaleRocket.js';
import { CLUSTER_OPTIONS, clusterCount } from '../tree/cluster.js';
import { mountedDelayEntry, recordedLoadoutMotorNames } from './motorLabels.js';
import { delayPolicy, fixedPluggedOnly } from './motorDelayPolicy.js';
import { overrideFor } from './flightState.js';
import { noteField, noteText } from './noteField.js';
import type { BatchMountOption } from './batchSweep.js';
import { describeFlownIgnition } from './flightOverrideSummary.js';
import { mountLoadoutText, namedBatchMounts } from './batchLoadout.js';
import type { BatchMountRecord } from './simReport.js';
import { motorIdentity } from './hardwareMass.js';
import { batchRingChoice, batchRingSplits, withinHalfMillimetre } from './batchRing.js';
import type { OrkMotorRef } from './orkFile.js';

export type BatchUnmatchedRefs = Readonly<Record<string, Pick<OrkMotorRef, 'designation'> & Partial<OrkMotorRef>>>;

/** A replaced, loaded or build-refused mount has a different reason for its loadout. */
export function batchUnresolvedMounts(mounts: readonly BatchMountOption[], targetIds: readonly string[],
  motors: Record<string, MotorSpec>, refused: ReadonlySet<string>, refs?: BatchUnmatchedRefs) {
  return new Map(mounts.flatMap(({ id }) => {
    const ref = overrideFor(refs, id);
    return ref && !targetIds.includes(id) && !refused.has(id) && !overrideFor(motors, id)
      ? [[id, noteField(ref.designation, 256)] as const] : [];
  }));
}

const and = (names: string[]) => names.length < 3 ? names.join(' and ')
  : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`;

/** Empty targets have ignition settings too; App supplies configuration overrides. */
export function batchTargetIgnition(tree: RocketTree, ignitions: Record<string, IgnitionTuple>, id: string) {
  return overrideFor(ignitions, id) ?? overrideFor((tree as FlightTree).ignitionDefaults, id) ?? { event: 'automatic' as const, delay: 0 };
}

/** One definition for the checkbox, disclosure and sweep target set. */
export function batchMatchingMounts(tree: RocketTree, mounts: readonly BatchMountOption[], selected: BatchMountOption) {
  const target = findNode(tree, selected.id);
  const stages = stageIdByNode(tree);
  const stage = stages.get(selected.id);
  return mounts.filter(m => {
    if (m.id === selected.id) return true;
    const node = findNode(tree, m.id);
    return !!target && !!node && stage !== undefined && stages.get(m.id) === stage
      && withinHalfMillimetre(mountBore(node) - mountBore(target));
  });
}

export function batchTargetsDefault(mounts: readonly BatchMountOption[], motors: Record<string, MotorSpec>,
  metadata: Record<string, MountMotor>, ids: Record<string, string | undefined>) {
  const identity = (id: string) => {
    const spec = overrideFor(motors, id);
    if (!spec) return null;
    const meta = overrideFor(metadata, id)?.meta;
    return overrideFor(ids, id) ?? motorIdentity(meta ?? {}, spec.designation);
  };
  return mounts.every(m => identity(m.id) === identity(mounts[0]!.id));
}

/** A split gives descendant mounts fresh IDs, so their assignments cannot carry over. */
export function retainedClusterChildMounts(tree: RocketTree, selectedId: string, motors: Record<string, MotorSpec>,
  refusedMountIds?: readonly string[]): string[] {
  return mountsIn(findNode(tree, selectedId)?.children ?? [])
    .flatMap(m => m.id && overrideFor(motors, m.id) && !refusedMountIds?.includes(m.id) ? [m.id] : []);
}

/** Current picker evidence only; completed rows always use their frozen loadout. */
export function batchMountDisclosure(tree: RocketTree, mounts: readonly BatchMountOption[], selected: BatchMountOption,
  motors: Record<string, MotorSpec>, metadata: Record<string, MountMotor>, ids: Record<string, string | undefined>,
  ignitions: Record<string, { event: IgnitionEvent; delay: number }>, targetIds: readonly string[] = [selected.id],
  refusedMountIds?: readonly string[], includeSingles = true, unmatchedRefs?: BatchUnmatchedRefs,
  ringChoice?: ReturnType<typeof batchRingChoice>) {
  const target = findNode(tree, selected.id);
  const names = new Map(namedBatchMounts(motorMounts(tree).map(m => ({ id: m.id, mountName: mountName(m) })))
    .map(m => [m.id, m.mountName]));
  const nameOf = (id: string) => names.get(id) ?? noteText(mountName(findNode(tree, id)));
  const count = mountMotorCount(tree, selected.id);
  const refused = new Set(refusedMountIds);
  const unresolved = batchUnresolvedMounts(mounts, targetIds, motors, refused, unmatchedRefs);
  const others = mounts.filter(m => !targetIds.includes(m.id));
  const omitted = others.filter(m => refused.has(m.id));
  const replacements = targetIds.filter(id => refused.has(id));
  const matchingMounts = batchMatchingMounts(tree, mounts, selected);
  const matching = matchingMounts.some(m => !targetIds.includes(m.id));
  const groups = new Map<string, { motor: string | null; names: string[] }>();
  const keptMounts: BatchMountRecord[] = [];
  const entries = others.flatMap(m => {
    if (refused.has(m.id)) return [];
    const spec = overrideFor(motors, m.id);
    if (!spec) return [];
    const meta = overrideFor(metadata, m.id)?.meta;
    const entry = mountedDelayEntry({ spec, meta: { ...meta, label: '', motorId: overrideFor(ids, m.id) ?? meta?.motorId } });
    const delay = meta?.autoDelay ? fixedPluggedOnly(delayPolicy(entry)) ? Infinity : NaN : spec.ejectionDelay;
    return [{ ...entry, flownDelay: delay }];
  });
  const motorNames = recordedLoadoutMotorNames(entries);
  const ignitionSuffix = (id: string) => {
    const tuple = batchTargetIgnition(tree, ignitions, id);
    if (knownUnlitIgnition(tuple.event, !hasIgnitionSourceStage(tree, id))) return ' (never ignites)';
    return (tuple.event === 'automatic' || tuple.event === 'launch') && tuple.delay === 0 ? ''
      : ` (ignition: ${noteText(describeFlownIgnition(tuple))})`;
  };
  let index = 0;
  for (const m of others) {
    if (refused.has(m.id) || unresolved.has(m.id)) continue;
    const spec = overrideFor(motors, m.id);
    const motor = spec && motorNames ? motorNames[index++]! + ignitionSuffix(m.id) : null;
    const key = JSON.stringify(motor);
    const group = groups.get(key) ?? { motor, names: [] };
    group.names.push(nameOf(m.id));
    groups.set(key, group);
    if (motor !== null) keptMounts.push({ mountId: m.id, mountName: nameOf(m.id), role: 'kept', motor,
      count: mountMotorCount(tree, m.id) });
  }
  const kept = [...groups.values()].filter(g => g.motor !== null);
  const empty = [...groups.values()].find(g => g.motor === null);
  const targetName = (id: string) => `${mountMotorCount(tree, id) > 1 ? `×${mountMotorCount(tree, id)} ` : ''}${nameOf(id)}${ignitionSuffix(id)}`;
  const targetUnlit = targetIds.every(id =>
    knownUnlitIgnition(batchTargetIgnition(tree, ignitions, id).event, !hasIgnitionSourceStage(tree, id)));
  const singleTarget = targetIds.length === 1;
  const targetText = singleTarget ? `${nameOf(selected.id)}${ignitionSuffix(selected.id)}` : and(targetIds.map(targetName));
  const sentences = [includeSingles
    ? `Candidates fly ${singleTarget && count > 1 ? `×${count} ` : ''}in ${targetText}${singleTarget ? ' only' : ''}.`
    : `The sweep targets ${singleTarget ? `${count} motor positions in ` : ''}${targetText}.`];
  if (targetUnlit) sentences.push(targetIds.length > 1
    ? 'These mounts keep their own ignition settings, so no candidate motor will burn in these flights.'
    : `${nameOf(selected.id)} keeps its own ignition setting (${noteText(describeFlownIgnition(batchTargetIgnition(tree, ignitions, selected.id)))}), so no candidate motor will burn in these flights.`);
  if (keptMounts.some(m => m.count > 1)) sentences.push(`Each flight keeps ${mountLoadoutText(keptMounts)}.`);
  else if (kept.length) sentences.push(`${and(kept.map(g => `${and(g.names)} ${g.names.length === 1 ? 'keeps' : 'keep'} ${g.motor!}`))} for every flight.`);
  if (empty) sentences.push(`${and(empty.names)} ${empty.names.length === 1 ? 'stays' : 'stay'} empty.`);
  const refusalSentences = [...unresolved].map(([id, motor]) => `${nameOf(id)} stays empty because the motor “${motor}” could not be matched.`);
  if (omitted.length) refusalSentences.push(`${and(omitted.map(m => nameOf(m.id)))} ${omitted.length === 1
    ? 'was refused at build time and is left empty for the next sweep' : 'were refused at build time and are left empty for the next sweep'}.`);
  if (replacements.length) refusalSentences.push(`${and(replacements.map(nameOf))} can receive a replacement candidate for the motor refused at build time.`);
  sentences.push(...refusalSentences);
  if (matching) sentences.push('Each row is that mix, not the candidate in every tube.');
  const layout = target?.type === 'innertube' && typeof target['cluster'] === 'string' ? target['cluster'] : 'single';
  const canSplitLayout = layout === '4-ring' || layout === '6-ring';
  const childMounts = canSplitLayout ? retainedClusterChildMounts(tree, selected.id, motors, refusedMountIds) : [];
  const layoutLabel = CLUSTER_OPTIONS.find(([value]) => value === layout)?.[1];
  let mixedUnavailable = !canSplitLayout
    ? target?.type === 'innertube' && (clusterCount(layout) > 1 || !layoutLabel)
      ? `Mixed batches (2+2, 3+3) need a 4-ring or 6-ring cluster; this mount's layout is ${noteText(layoutLabel ?? layout)}.`
      : mounts.length > 1 || count > 1 ? `Mixed batches (2+2, 3+3) need one inner tube with Cluster layout 4-ring or 6-ring. ${nameOf(selected.id)} ${count > 1
        ? `represents ${count} tubes in the flown design, so each candidate flies in all ${count}.`
        : 'is a single tube, so each candidate flies in it alone.'}`
        : 'Mixed batches (2+2, 3+3) need a 4-ring or 6-ring cluster or a ring of separate inner tubes.'
    : null;
  const qualifying = others.find(m => {
    const node = findNode(tree, m.id);
    return node?.type === 'innertube' && (node['cluster'] === '4-ring' || node['cluster'] === '6-ring')
      && retainedClusterChildMounts(tree, m.id, motors, refusedMountIds).length === 0;
  });
  if (mixedUnavailable && qualifying) mixedUnavailable += ` Choose ${nameOf(qualifying.id)} in the mount picker for mixed batches.`;
  if (targetIds.length === 1 && batchRingSplits(tree, matchingMounts).halves) {
    mixedUnavailable = `Tick Use all ${matchingMounts.length} matching mounts for mixed batches on this ring of separate tubes.`;
  }
  if (targetIds.length > 1) {
    const ring = batchRingSplits(tree, mounts.filter(m => targetIds.includes(m.id)));
    mixedUnavailable = ring.halves ? null
      : `Mixed batches (2+2, 3+3) need four or six single inner tubes evenly spaced on one ring, with matching bores and a shared body tube, inner tube or tube coupler as parent.`;
    if (mixedUnavailable && canSplitLayout && childMounts.length === 0) {
      const half = clusterCount(layout) / 2;
      mixedUnavailable += ` Untick Use all ${matchingMounts.length} matching mounts for mixed ${half}+${half} on ${nameOf(selected.id)}.`;
    }
  }
  if (mixedUnavailable) {
    const { ring, suggested, several } = ringChoice ?? batchRingChoice(tree, matchingMounts, selected.id);
    if (several === 'tube') mixedUnavailable = 'This tube fits more than one ring of four or six tubes, so Batch does not offer mixed batches on a ring.';
    else if (several === 'axis') mixedUnavailable = 'More than one ring of tubes fits. For mixed batches, choose a tube of the ring you want in the mount picker.';
    else if (ring) mixedUnavailable = `Tick Use only ${ring.length} ring mounts for mixed batches on the ring alone.`;
    // The ring tube matches other mounts than the centre tube does, so ask again from there.
    else if (suggested && batchRingChoice(tree, batchMatchingMounts(tree, mounts, suggested[0]!), suggested[0]!.id).ring) {
      mixedUnavailable = `Choose ${nameOf(suggested[0]!.id)} in the mount picker, then tick Use only ${suggested.length} ring mounts for mixed batches.`;
    }
  }
  if (targetIds.length === 1 && childMounts.length) {
    mixedUnavailable = `Mixed batches cannot keep the motors nested inside this cluster (${and(childMounts.map(nameOf))}). The same-motor sweep keeps those motors.`;
  }
  const showSetup = others.length || replacements.length || targetIds.length > 1 || ignitionSuffix(selected.id);
  return { text: (motorNames ? (showSetup ? sentences : []) : refusalSentences).join(' ') || null,
    matching, targetUnlit, hasOmissions: omitted.length > 0 || unresolved.size > 0, mixedUnavailable, matchingMounts,
    targetNames: targetIds.map(nameOf), splitOmitsMotors: childMounts.length > 0,
    matchingLabel: `Use all ${matchingMounts.length} matching mounts (${matchingMounts.map(m => nameOf(m.id)).join(', ')})` };
}
