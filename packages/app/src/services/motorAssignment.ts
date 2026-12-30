import { noteField, noteText } from './noteField.js';
import type { UnitSelection } from '../prefs/units.js';
import { tooWideExitNote } from './exitWidth.js';
import { groupText, highestTier, infoLine, withoutLines } from './importNotes.js';
import { overrideFor } from './flightState.js';
import type { MotorSpec, RocketTree } from '@online-openrocket/engine';
import { loadoutRefusalEvidence, savedConfigLabel, type MountMotor, type SavedConfig } from '../model/design.js';
import { motorMounts, primaryMountSelector } from '../tree/treeModel.js';
import { adoptsRefPadMass, assignMotorRecord, replacesExDefinition, sameMotorCaseSize } from './configSync.js';
import { mountedExSource } from './exMotors.js';
import { ignitionDefaultFor } from './ignitionDefault.js';
import { attachedOf } from './importApply.js';
import type { HeldNote } from './notices.js';
import type { NoteTier } from '../components/Note.js';
import { NEWER_ORK_FORMAT_PREFIX, type OrkMotorRef } from './orkFile.js';
import type { MotorMeta } from './simReport.js';
import { reconcileIncludedMotor, type StatedWeightText } from './statedLaunchWeight.js';
import { mountedMotorName } from './motorLabels.js';
import { manufacturerMatches, sameExManufacturer, sameMotorManufacturer } from './motorDb.js';
import { displayNamedMotorManufacturer } from './motorManufacturer.js';
import { baseDesignation } from './motorMatch.js';
import { mountedNozzleExit } from './nozzleFollow.js';
import type { RepairedMotorSpec } from './thrustcurve.js';

interface MotorAssignmentInput {
  tree: RocketTree;
  targetMountId: string;
  label: string;
  spec: MotorSpec;
  meta: MotorMeta;
  replaced?: MountMotor;
  fromOtherMount?: boolean;
  refs: Record<string, OrkMotorRef>;
  savedConfigs: readonly SavedConfig[];
  activeConfigId: string | null;
  massText: (kg: number) => string;
  exitText: (m: number) => string;
  units?: UnitSelection;
  statedWeightText: StatedWeightText;
}

function exMaker({ spec, meta }: MountMotor): string | undefined {
  const maker = (spec as RepairedMotorSpec).exDefinition?.realManufacturer;
  return maker ?? (meta.exMotorId ? mountedExSource(meta.exMotorId, spec)?.realManufacturer : undefined);
}

/** OR2611-EXIT-1: each destination owns its own design-file exit. */
export function assignmentExit(droppedRef: OrkMotorRef | undefined, replaced: MountMotor | undefined, fresh: MountMotor,
  exitText?: MotorAssignmentInput['exitText'], fromOtherMount = false, units?: UnitSelection): string | undefined {
  if (fromOtherMount) {
    const { statedNozzleExitM: _sourceExit, ...meta } = fresh.meta;
    fresh.meta = meta;
  }
  const isEx = fresh.meta.exMotorId !== undefined;
  const previous = !droppedRef && (isEx || fromOtherMount) && fresh.meta.statedNozzleExitM === undefined ? replaced : undefined;
  const exit = mountedNozzleExit(droppedRef ?? previous?.meta, () => undefined);
  if (exit == null) return;
  const source = droppedRef ?? previous?.spec;
  if (!source) return;
  const adopt = (): string | undefined => {
    const wide = tooWideExitNote(fresh.spec.designation, exit, fresh.spec.diameter, units);
    if (wide) return exitText && wide;
    fresh.meta = { ...fresh.meta, statedNozzleExitM: exit };
    return undefined;
  };
  const sourceExId = droppedRef?.exMotorId ?? previous?.meta.exMotorId;
  const { designation, diameter, length } = fresh.spec;
  const sizesKnown = source.diameter > 0 && source.length > 0 && diameter > 0 && length > 0;
  const sameSize = sameMotorCaseSize(source, fresh.spec);
  // An import can replace a library motor's case under the same id.
  if (sourceExId?.trim() && sourceExId === fresh.meta.exMotorId && (sameSize || !sizesKnown)) return adopt();
  // One catalogue row on both mounts, whatever the file calls its maker ("Kosdon by AeroTech" names two).
  if (fromOtherMount && !isEx && previous?.meta.motorId !== undefined && previous.meta.motorId === fresh.meta.motorId) return adopt();
  if (baseDesignation(source.designation) !== baseDesignation(designation)) return;
  const maker = droppedRef
    ? displayNamedMotorManufacturer(droppedRef.manufacturer) ?? displayNamedMotorManufacturer(droppedRef.exDefinition?.realManufacturer)
    : displayNamedMotorManufacturer(previous?.meta.orkManufacturer)
      ?? displayNamedMotorManufacturer(previous?.meta.exMotorId ? exMaker(previous) : previous?.meta.manufacturer);
  const pickedMaker = displayNamedMotorManufacturer(isEx ? exMaker(fresh) : fresh.meta.manufacturer);
  const makersKnown = !!maker && !!pickedMaker;
  const sameMaker = makersKnown && (isEx
    ? sameExManufacturer(maker, pickedMaker) || manufacturerMatches(maker, pickedMaker, designation)
      || manufacturerMatches(pickedMaker, maker, designation)
    : sameMotorManufacturer(maker, pickedMaker, designation));
  if (sameSize && sameMaker && (isEx || sourceExId === undefined)) return adopt();
  if (!exitText) return;
  const motor = maker ? `the ${noteField(maker)} ${noteField(source.designation)}` : noteField(source.designation);
  const reason = makersKnown && sizesKnown && (!sameMaker || !sameSize)
    ? 'The motor you loaded differs in maker or case size, so that exit is not used.'
    : 'The app could not confirm that the motor you loaded is the same one, so that exit is not used.';
  return `The file states a nozzle exit of ${exitText(exit)} for ${motor}. ${reason}`;
}

/**
 * Decisions only: App reads its live tree/references after the motor fetch and
 * applies these effects in order (audit 2026-10-11, S2-8). A RASAero correction
 * stays separate so its note wins over a pad-mass note, and a stale mark can
 * advance the tree without adding an invisible undo step.
 */
export function planMotorAssignment(input: MotorAssignmentInput) {
  const { tree, targetMountId, label, spec, refs, savedConfigs, activeConfigId, massText, statedWeightText, replaced } = input;
  const { cdx1SourceEngine: _sourceEngine, ...meta } = input.meta;
  const fresh: MountMotor = { label, spec, meta,
    ignition: ignitionDefaultFor(tree, { mountId: targetMountId, propellant: meta.propellant }) };
  // CDX1-NAMES-1: original text belongs to this mount's imported assignment.
  // A motor picked from the user's own files comes with exMotorId alone; the file's motor holds the same id in both.
  const pickedId = meta.motorId ?? meta.exMotorId;
  if (replaced?.meta.cdx1SourceEngine && pickedId !== undefined
    && replaced.meta.orkMotorId === pickedId && replaced.meta.motorId === pickedId
    && replaced.meta.exMotorId === meta.exMotorId && replaced.spec.designation === spec.designation
    && replaced.spec.diameter === spec.diameter && replaced.spec.length === spec.length) {
    fresh.meta.cdx1SourceEngine = replaced.meta.cdx1SourceEngine;
    fresh.meta.motorId = pickedId;
    fresh.meta.orkMotorId = pickedId;
  }
  const droppedRef = overrideFor(refs, targetMountId);
  const exitNote = assignmentExit(droppedRef, input.replaced, fresh, input.exitText, input.fromOtherMount, input.units);
  const { [targetMountId]: _dropped, ...remainingRefs } = refs;
  const repairedConfig = savedConfigs.find(c => c.id === activeConfigId && c.motorLoadoutRefusal);
  const repairNotice = repairedConfig ? {
    id: `motor-loadout-repaired:${repairedConfig.id}`,
    severity: 'warn' as const,
    text: `Your motor assignment replaces the ambiguous imported loadout for “${noteField(savedConfigLabel(repairedConfig, tree))}”. `
      + 'Check all motor assignments before launching.',
  } : undefined;
  let padMassNote: string | undefined;
  // Each note's tier is set here, by the branch that writes it (D7 §4):
  // carrying the file's weighing over is a receipt; losing it is I16 Caution,
  // as the open's and the restore's own pad-mass-dropped lines are.
  let padMassTier: NoteTier | undefined;
  const adoptedKg = adoptsRefPadMass(droppedRef, fresh);
  if (adoptedKg !== undefined) {
    padMassNote = `The file's weighed pad mass (${massText(adoptedKg)}) was weighed with ${noteField(droppedRef!.designation)},`
      + ` which is loaded now — it sits under ${noteField(mountedMotorName(fresh))} on this mount, and the line there says what`
      + ' it carries.';
    padMassTier = 'information';
  } else if (droppedRef && typeof droppedRef.padMassKg === 'number' && droppedRef.padMassKg > 0) {
    const pickedMaker = meta.exMotorId ? exMaker(fresh) : undefined;
    const caseSizeDiffers = droppedRef.diameter !== spec.diameter || droppedRef.length !== spec.length;
    const hasEx = droppedRef.exMotorId !== undefined || meta.exMotorId !== undefined;
    const describe = (maker: string | undefined, name: string, diameter: number, length: number, exId?: string) => {
      const details: string[] = [];
      if (caseSizeDiffers) {
        details.push(diameter > 0 && length > 0
          ? `${statedWeightText.length(diameter)} × ${statedWeightText.length(length)}` : 'case size incomplete');
      }
      if (hasEx) details.push(exId === undefined ? 'catalogue motor' : exId?.trim() ? `EX ID ${noteField(exId)}` : 'unreadable EX ID');
      return `${noteField(maker?.trim() || 'Unknown maker')} ${noteField(name)}${details.length ? ` (${details.join(', ')})` : ''}`;
    };
    const original = describe(droppedRef.exDefinition?.realManufacturer || droppedRef.manufacturer, droppedRef.designation,
      droppedRef.diameter, droppedRef.length, droppedRef.exMotorId);
    const replacement = describe(pickedMaker || meta.manufacturer, mountedMotorName(fresh),
      spec.diameter, spec.length, meta.exMotorId);
    padMassNote = `The file’s pad mass was weighed with ${original}. Re-weigh with ${replacement} installed.`;
    padMassTier = 'caution';
  }
  const reconciliation = reconcileIncludedMotor(tree, targetMountId, attachedOf(fresh.spec, fresh.meta), statedWeightText);
  return { fresh, droppedRef, remainingRefs, repairedConfig, repairNotice, padMassNote, padMassTier, exitNote,
    reconciliation,
    // The reconcile's own severity is its line's tier, the rule
    // reconcileAllIncludedMotors applies on the open and a switch (D7 I17).
    reconciliationTier: (reconciliation?.severity === 'warn' ? 'caution' : 'information') as NoteTier };
}

/** Use the live loadout for both the weighing change and the receipt App displays. */
export function assignMotorRecords(
  prev: Record<string, MountMotor>, tree: RocketTree, targetMountId: string,
  plan: Pick<ReturnType<typeof planMotorAssignment>, 'fresh' | 'droppedRef' | 'remainingRefs'>
    & Partial<Pick<ReturnType<typeof planMotorAssignment>, 'padMassNote' | 'padMassTier'>>,
): Record<string, MountMotor> {
  const next = assignMotorRecord(prev, targetMountId, plan.fresh, {
    tree,
    // Only a dropped reference can satisfy a sentinel on the old primary.
    primaryMountId: plan.droppedRef ? primaryMountSelector(tree)(motorMounts(tree)
      .map((m) => m.id).filter((id): id is string => typeof id === 'string' && Object.hasOwn(prev, id))) : null,
    droppedRef: plan.droppedRef,
    remainingRefs: plan.remainingRefs,
  });
  if (replacesExDefinition(overrideFor(prev, targetMountId), plan.fresh)
    && Object.entries(prev).some(([id, motor]) => motor.padMassKg !== undefined && next[id]?.padMassKg === undefined)) {
    const note = `${noteField(mountedMotorName(plan.fresh))} has a different imported definition. Re-weigh the rocket with these motors installed.`;
    plan.padMassNote = plan.padMassNote ? `${plan.padMassNote} ${note}` : note;
    plan.padMassTier = 'caution';
  }
  return next;
}

/** Retire only this configuration's obsolete refusal, preserving the rest of the import note. */
export function retireLoadoutNote(prev: HeldNote | null, repairedConfig: SavedConfig): HeldNote | null {
  if (!prev) return prev;
  const refusal = repairedConfig.motorLoadoutRefusal && noteText(repairedConfig.motorLoadoutRefusal);
  const obsolete = new Set<string>();
  let applied: string | undefined;
  if (refusal) {
    obsolete.add(refusal);
    const suffix = ` ${loadoutRefusalEvidence(refusal)}`;
    for (const line of prev.group?.lines ?? []) {
      if (line.kind === 'I12.loadout-refused' && line.configuration === repairedConfig.id) obsolete.add(line.text);
    }
    const switchRefusal = prev.group?.lines.find(line => line.kind === 'I12.loadout-refused'
      && line.text.startsWith('Flight configuration “') && line.text.endsWith(`” applied.${suffix}`));
    if (switchRefusal) {
      obsolete.add(switchRefusal.text);
      applied = switchRefusal.text.slice(0, -suffix.length);
    }
  }
  // The group loses the same line; every other line keeps its tier.
  const group = prev.group && refusal
    ? withoutLines(prev.group, obsolete) : prev.group;
  let text = prev.text.split('\n').filter(line => !obsolete.has(line)).join('\n');
  if (group && applied && !group.lines.some(line => line.kind === 'config-applied' && line.text === applied)) {
    group.lines.unshift(infoLine(applied, 'config-applied'));
    text = groupText(group);
  }
  if (!text) return null;
  return { ...prev, text, ...(group ? { group } : {}),
    ...(group && prev.severity === 'warn' && highestTier(group.lines) === 'information'
      && !group.lines.some(l => l.text.startsWith(NEWER_ORK_FORMAT_PREFIX)) ? { severity: 'info' } : {}) };
}
