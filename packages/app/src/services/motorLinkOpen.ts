import type { RocketTree } from '@online-openrocket/engine';
import type { NoteTier } from '../components/Note.js';
import { launchMountOf, nameOr, stageIndexOf, stages } from '../tree/treeModel.js';
import { motorLabel, type MotorDbEntry } from './motorDb.js';
import type { DelayHint, MotorLinkParams } from './motorLink.js';
import { noteField, noteText } from './noteField.js';
import { canDrillToDelay, delayOptions, delayPolicy, isSoldDelay, listedDmsDelayNote, policyDelayOptions, revisedFixedDefault } from './motorDelayPolicy.js';
import { defaultDelay, quarantinedCurveNote, type TcMotor } from './thrustcurve.js';
import type { UnitSelection } from '../prefs/units.js';
import { fmtStepS } from './orkFile.js';

export interface LinkNote { tier: NoteTier; text: string }
export type MotorLinkPlan =
  | { kind: 'fly'; mountId: string; motor: TcMotor; delay: number; autoDelay: boolean; notes: LinkNote[] }
  | { kind: 'no-flight'; notes: LinkNote[] };

/** Same provisional delay as the Motors tab when no prescribed delays exist. */
export function chooseLinkDelay(motor: TcMotor, hint: DelayHint | null): number {
  const wanted = hint === 'plugged' ? Infinity : hint;
  // An explicit delay the catalogue lists is flown as recorded, as before the delay-policy work, even when it
  // is not one the motor is sold with (a link made earlier must fly what it flew).
  // Dec21:S1e-g1: an adjustable motor also offers every setting it can be drilled to.
  return wanted !== null && (policyDelayOptions(motor).includes(wanted) || delayOptions(motor).includes(wanted)
    || canDrillToDelay(motor, wanted))
    ? wanted : defaultDelay(motor) ?? 0;
}

// Keep all motor-link user copy here so it can be reviewed together.
export function motorLinkLoadFailure(motor: TcMotor, delay: number, autoDelay = false, error?: unknown): string {
  const quarantine = quarantinedCurveNote(error);
  const reason = quarantine ? noteText(quarantine)
    : `The link's motor “${noteField(motorLabel(motor, delay, { autoDelay }))}” could not be loaded.`;
  return `${reason} The design is open; no flight was run.`;
}

const setting = (seconds: number) => seconds === Infinity ? 'plugged' : `${fmtStepS(seconds)} s`;

const copy = {
  unknown: (id: string, date: string, hasMount: boolean) => `The link asked for motor ID “${noteField(id)}”, which this app's motor list (dated ${noteField(date)}) does not have. No motor was loaded from the link`
    + (hasMount ? ' — pick one on Motors & Configuration.' : '.'),
  noMount: 'This design has no motor mount, so the motor in the link could not be loaded.',
  others: (stage: string, n: number) => `The link set only the ${stage} motor. ${n} other motor mount(s) are empty — add motors on the Motors tab.`,
};

export function planMotorLink(input: {
  tree: RocketTree; mountIds: string[]; params: MotorLinkParams;
  catalogue: readonly MotorDbEntry[]; catalogueDate: string;
  loadedMountIds?: string[];
  units?: UnitSelection;
}): MotorLinkPlan {
  const { tree, params } = input;
  const notes: LinkNote[] = params.problems.map(text => ({ tier: 'information', text }));
  if (params.motorId === null) return { kind: 'no-flight', notes };
  const mountId = launchMountOf(tree, input.mountIds);
  const motor = input.catalogue.find(m => m.motorId === params.motorId);
  if (mountId === null) notes.push({ tier: 'information', text: copy.noMount });
  if (!motor) notes.push({ tier: 'information', text: copy.unknown(params.motorId, input.catalogueDate, mountId !== null) });
  if (mountId === null || !motor) return { kind: 'no-flight', notes };
  const delay = chooseLinkDelay(motor, params.delayHint);
  const requested = params.delayHint === 'plugged' ? Infinity : params.delayHint;
  const listedDmsNote = requested !== null && requested === delay ? listedDmsDelayNote(motor, delay) : undefined;
  const autoDelay = policyDelayOptions(motor).length === 0 && !listedDmsNote
    && (requested === null || !canDrillToDelay(motor, requested));
  if (requested !== null && (requested !== delay || autoDelay)) {
    const consequence = delay === Infinity
      ? '. The motor is plugged, so it fires no ejection charge. Recovery that depends on its charge will not deploy.'
      : `, so the app uses ${autoDelay ? 'Auto (optimal)' : setting(delay)}. If recovery uses the motor’s ejection charge, it can open at a different time.`;
    notes.push({ tier: 'caution',
      text: `The link requested ${setting(requested)} for ejection delay. This motor does not offer that setting${consequence}` });
  }
  const policy = delayPolicy(motor);
  if (requested !== null && requested === delay && !autoDelay && policy.kind === 'fixed' && !isSoldDelay(policy, delay)) {
    const choice = delay === Infinity ? `${setting(delay)} setting` : `ejection delay of ${setting(delay)}`;
    const consequence = delay === Infinity ? ' With this setting, recovery that relies on the motor’s charge will not deploy.' : '';
    notes.push({ tier: 'information', text: `The link's ${choice} is not one this motor is sold with. The app flies it as a Custom simulation; check the delays the motor is sold with before buying.${consequence}` });
  }
  if (listedDmsNote) notes.push({ tier: 'information', text: `The link requested ${listedDmsNote}` });
  if (requested === null) {
    const revised = revisedFixedDefault(motor);
    if (revised) notes.push({ tier: 'information', text: `The link contains no ejection delay. ${revised.note}` });
  }
  // The flight warning strip owns motor-fit advice on every entry path.
  const emptyOthers = input.mountIds.filter(id => id !== mountId && !input.loadedMountIds?.includes(id)).length;
  if (emptyOthers > 0) notes.push({ tier: 'information',
    text: copy.others(noteField(nameOr(stages(tree)[stageIndexOf(tree, mountId)], 'launch-stage')), emptyOthers) });
  return { kind: 'fly', mountId, motor, delay, autoDelay, notes };
}

/** Only an untouched link design without a file or a paused autosave may be replaced. */
export function motorLinkMayReplace(s: {
  motorLinkMark: string | null; currentMark: string;
  designFile: import('./designFileName.js').DesignFileRef | null; autosavePaused: boolean;
}): boolean {
  return s.motorLinkMark === s.currentMark && s.designFile === null && !s.autosavePaused;
}
