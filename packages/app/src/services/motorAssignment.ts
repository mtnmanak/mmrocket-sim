import { noteField, noteText } from './noteField.js';
import { groupText, highestTier, infoLine, withoutLines } from './importNotes.js';
import { overrideFor } from './flightState.js';
import type { MotorSpec, RocketTree } from '@online-openrocket/engine';
import { loadoutRefusalEvidence, savedConfigLabel, type MountMotor, type SavedConfig } from '../model/design.js';
import { motorMounts, primaryMountOf } from '../tree/treeModel.js';
import { adoptsRefPadMass, assignMotorRecord, matchesWeighedMotor } from './configSync.js';
import { loadExMotorIdentities } from './exMotors.js';
import { ignitionDefaultFor } from './ignitionDefault.js';
import { attachedOf } from './importApply.js';
import type { HeldNote } from './notices.js';
import type { NoteTier } from '../components/Note.js';
import type { OrkMotorRef } from './orkFile.js';
import type { MotorMeta } from './simReport.js';
import { reconcileIncludedMotor, type StatedWeightText } from './statedLaunchWeight.js';
import { mountedMotorName } from './motorLabels.js';
import { manufacturerMatches, sameExManufacturer } from './motorDb.js';
import { namedMotorManufacturer } from './motorManufacturer.js';
import { baseDesignation, MOTOR_LENGTH_TOLERANCE_MM } from './motorMatch.js';
import { mountedNozzleExit } from './nozzleFollow.js';
import type { RepairedMotorSpec } from './thrustcurve.js';

interface MotorAssignmentInput {
  tree: RocketTree;
  targetMountId: string;
  label: string;
  spec: MotorSpec;
  meta: MotorMeta;
  replaced?: MountMotor;
  refs: Record<string, OrkMotorRef>;
  savedConfigs: readonly SavedConfig[];
  activeConfigId: string | null;
  massText: (kg: number) => string;
  exitText: (m: number) => string;
  statedWeightText: StatedWeightText;
}

function exMaker({ spec, meta }: MountMotor): string | undefined {
  const maker = (spec as RepairedMotorSpec).exDefinition?.realManufacturer;
  return maker ?? loadExMotorIdentities().find(ex => ex.motorId === meta.exMotorId)?.realManufacturer;
}

function matchesExExit(source: Pick<OrkMotorRef, 'diameter' | 'length'>, manufacturer: string | undefined, fresh: MountMotor): boolean {
  const maker = namedMotorManufacturer(manufacturer);
  const pickedMaker = namedMotorManufacturer(exMaker(fresh));
  const { designation, diameter, length } = fresh.spec;
  return !!maker && !!pickedMaker && maker !== 'EX' && pickedMaker !== 'EX'
    && (sameExManufacturer(maker, pickedMaker) || manufacturerMatches(maker, pickedMaker, designation)
      || manufacturerMatches(pickedMaker, maker, designation))
    && source.diameter > 0 && source.length > 0 && diameter > 0 && length > 0
    && Math.abs(source.diameter * 1000 - diameter * 1000) <= 0.5
    && Math.abs(source.length * 1000 - length * 1000) <= MOTOR_LENGTH_TOLERANCE_MM;
}

/** OR2611-EXIT-1: the dropped reference owns the exit, or an EX pick can inherit it from the motor on this mount. */
function assignmentExit(droppedRef: OrkMotorRef | undefined, replaced: MountMotor | undefined, fresh: MountMotor,
  exitText: MotorAssignmentInput['exitText']): string | undefined {
  const isEx = fresh.meta.exMotorId !== undefined;
  const previous = !droppedRef && isEx && fresh.meta.statedNozzleExitM === undefined ? replaced : undefined;
  const exit = mountedNozzleExit(droppedRef ?? previous?.meta, () => undefined);
  if (exit == null) return;
  const source = droppedRef ?? previous?.spec;
  if (!source || baseDesignation(source.designation) !== baseDesignation(fresh.spec.designation)) return;
  const manufacturer = droppedRef
    ? namedMotorManufacturer(droppedRef.manufacturer) ?? droppedRef.exDefinition?.realManufacturer
    : previous?.meta.orkManufacturer ?? (previous?.meta.exMotorId ? exMaker(previous) : previous?.meta.manufacturer);
  if (isEx ? matchesExExit(source, manufacturer, fresh) : droppedRef && matchesWeighedMotor(droppedRef, fresh)) {
    fresh.meta = { ...fresh.meta, statedNozzleExitM: exit };
    return;
  }
  const motor = manufacturer ? `the ${noteField(manufacturer)} ${noteField(source.designation)}` : noteField(source.designation);
  return `The file states a nozzle exit of ${exitText(exit)} for ${motor}.`
    + ' The motor you loaded differs in maker or case size, so that exit is not used.';
}

/**
 * Decisions only: App reads its live tree/references after the motor fetch and
 * applies these effects in order (audit 2026-10-11, S2-8). A RASAero correction
 * stays separate so its note wins over a pad-mass note, and a stale mark can
 * advance the tree without adding an invisible undo step.
 */
export function planMotorAssignment(input: MotorAssignmentInput) {
  const { tree, targetMountId, label, spec, meta, refs, savedConfigs, activeConfigId, massText, statedWeightText } = input;
  const fresh: MountMotor = { label, spec, meta,
    ignition: ignitionDefaultFor(tree, { mountId: targetMountId, propellant: meta.propellant }) };
  const droppedRef = overrideFor(refs, targetMountId);
  const exitNote = assignmentExit(droppedRef, input.replaced, fresh, input.exitText);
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
    const pickedMaker = meta.exMotorId
      ? loadExMotorIdentities().find(ex => ex.motorId === meta.exMotorId)?.realManufacturer : undefined;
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
  const reconciliation = reconcileIncludedMotor(tree, targetMountId, attachedOf(spec), statedWeightText);
  return { fresh, droppedRef, remainingRefs, repairedConfig, repairNotice, padMassNote, padMassTier, exitNote,
    reconciliation,
    // The reconcile's own severity is its line's tier, the rule
    // reconcileAllIncludedMotors applies on the open and a switch (D7 I17).
    reconciliationTier: (reconciliation?.severity === 'warn' ? 'caution' : 'information') as NoteTier };
}

/** Re-derive the primary inside App's updater: two fetched picks can land in one flush. */
export function assignMotorRecords(
  prev: Record<string, MountMotor>, tree: RocketTree, targetMountId: string,
  plan: Pick<ReturnType<typeof planMotorAssignment>, 'fresh' | 'droppedRef' | 'remainingRefs'>,
): Record<string, MountMotor> {
  return assignMotorRecord(prev, targetMountId, plan.fresh, {
    tree,
    primaryMountId: primaryMountOf(tree, motorMounts(tree)
      .map((m) => m.id).filter((id): id is string => typeof id === 'string' && Object.hasOwn(prev, id))),
    droppedRef: plan.droppedRef,
    remainingRefs: plan.remainingRefs,
  });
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
      && !group.lines.some(l => l.text.startsWith('Warning: this file uses format ')) ? { severity: 'info' } : {}) };
}
