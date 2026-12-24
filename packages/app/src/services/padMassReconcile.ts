import { noteField } from './noteField.js';
import { ownEntry } from './ownEntry.js';
import type { RocketTree } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import { findNode, motorMounts, mountName, mountsTie } from '../tree/treeModel.js';
import { namedBatchMounts } from './batchLoadout.js';
import { stripRefPadMass, type migrateLegacyPadMass } from './configSync.js';
import { catalogueWeighingMotors, LEGACY_PAD_MASS_KEY, type HardwareMassResult } from './hardwareMass.js';
import type { HeldNote } from './notices.js';
import type { OrkMotorRef } from './orkFile.js';

const namesOf = (tree: RocketTree) => new Map(namedBatchMounts(motorMounts(tree)
  .map(m => ({ id: m.id!, mountName: mountName(m) }))).map(m => [m.id, m.mountName]));

/**
 * WHAT BECAME OF A WEIGHED PAD MASS AT RESTORE — the decisions, and the
 * sentences that say so, behind the notice bar's `pad-mass-moved` entry.
 *
 * v0.116 and v0.117 stored the weighed pad mass (motor in) beside the Measured
 * box's two airframe figures; from v0.118 it rides on the primary mount's
 * motor record, because a pad weight is one rocket with one motor set in it.
 * Such a session is migrated at restore onto the primary's record under the
 * `'legacy'` key (configSync.migrateLegacyPadMass), and the first build then
 * checks the value against the motor now loaded. And since the 2026-09-22
 * audit (row 356) a session saved with a pod or strap-on motor picked before
 * the core's has its weighing moved onto the core's record
 * (treeModel.padMassOntoRankedPrimary).
 *
 * Extracted from App.tsx in the 2026-09-22 audit (row 501, extraction #7 of
 * 8 September): a four-way migration branch whose copy no test could assert
 * while it sat inside a component's effect and state initializer.
 * App.render.test.tsx mounts App on a v0.117 session for the two commonest
 * outcomes; padMassReconcile.test.ts covers every branch.
 */

/** The unit-aware words a note is written with — App's, so the user's unit. */
export interface PadMassText {
  /** A mass in the user's unit ("7480 g"). */
  mass: (kg: number) => string;
  /** A motor named without its delay grain ("H220", not "H220-14"): the weighing belongs to the motor. */
  motorName: (label: string, mount?: MountMotor) => string;
}

/**
 * The note the RESTORE already knows how to write, before any build: a v0.117
 * pad mass with no motor to belong to (dropped), or a weighing the core-first
 * ranking moved to another record — so the value is not seen to jump from one
 * card to another unexplained. Null when neither happened.
 */
export function restoredPadMassNote(
  legacy: Pick<ReturnType<typeof migrateLegacyPadMass>, 'outcome' | 'kg'> | null,
  ranked: { from?: string; to?: string; kg?: number } | null,
  { tree, motors, text }: { tree: RocketTree; motors: Record<string, MountMotor>; text: PadMassText },
): HeldNote | null {
  // A 'dropped' kg is finite: migrateLegacyPadMass refuses any other.
  // eslint-disable-next-line mmr/compound-number-guard -- a pad-mass record, quoted as it stands (audit row 522)
  if (legacy?.outcome === 'dropped' && typeof legacy.kg === 'number') {
    return {
      severity: 'warn',
      tier: 'caution',
      text: `The weighed pad mass you entered before this version (${text.mass(legacy.kg)}) had no motor loaded`
        + ' to belong to and was not kept. Weigh the rocket with the motor in and type it under that'
        + ' motor on Motors & Configuration.',
    };
  }
  // eslint-disable-next-line mmr/compound-number-guard -- a pad-mass record, quoted as it stands (audit row 522)
  if (ranked?.from && ranked.to && typeof ranked.kg === 'number') {
    const names = namesOf(tree);
    const from = ownEntry(motors, ranked.from);
    const to = ownEntry(motors, ranked.to);
    return {
      severity: 'info',
      // D7 I16: the weighing now rides a different flown carrier — Caution.
      tier: 'caution',
      text: `The weighed pad mass (${text.mass(ranked.kg)}) now sits under ${to ? noteField(text.motorName(to.label, to)) : 'another motor'}`
        + ` on ${noteField(names.get(ranked.to) ?? mountName(findNode(tree, ranked.to), 'its mount'))}, not under`
        + ` ${from ? noteField(text.motorName(from.label, from)) : 'the motor'} on ${noteField(names.get(ranked.from) ?? mountName(findNode(tree, ranked.from), 'its mount'))}:`
        + ' the weighed hardware now rides with the core\'s motor ahead of a pod\'s or a strap-on\'s, where it used'
        + ' to ride with whichever was picked first. The value itself is unchanged.',
    };
  }
  return null;
}

/** What the build knows, and the rocket it was built from. */
export interface LegacyPadMassInput {
  /** What the build derived from the pad mass (`built.hardware`); null with no build. */
  hardware: HardwareMassResult | null;
  primaryMountId: string | null;
  /**
   * The primary as the FILE sees it — among the assigned motors AND the
   * unmatched references (App's `filePrimaryMountId`).
   */
  filePrimaryMountId: string | null;
  motors: Record<string, MountMotor>;
  unmatchedRefs: Record<string, OrkMotorRef>;
  tree: RocketTree;
  /** The set identity a re-keyed weighing is keyed to (App's `currentSetKey`). */
  currentSetKey: string;
  text: PadMassText;
}

/** What to do about a legacy pad mass, once a build has judged it. */
export type LegacyPadMassStep =
  /** Delete both pad-mass keys from the primary's record, and say why. */
  | { kind: 'drop'; mountId: string; note: HeldNote }
  /** Keep the value, keyed to the set now loaded, and say where it went. */
  | { kind: 'rekey'; mountId: string; key: string; note: HeldNote };

/**
 * Reconciling a LEGACY pad mass — what makes v0.116's screenshots impossible.
 * A value keyed 'legacy' (a v0.116/v0.117 session, or a bare-form .ork attached
 * at open) reaches the build with no set key, so `hardware` is the
 * arithmetic's verdict on it against the motor now loaded, while the field
 * renders BLANK. After that first build: accepted (ok, or a motor with no mass
 * curve to separate it from) → the record is re-keyed to the current set and
 * the note says where it went; refused → the keys are deleted and the note
 * names the value and the motor, so nothing is ever shown refused under a
 * number that looks live.
 *
 * Null — nothing to do yet — with no build, no primary, no legacy value on the
 * primary's record, or a verdict of 'none' for any reason but a missing mass
 * curve: 'no-motor' (the kernel refused the primary's curve) stays pending, and
 * the next build that accepts a motor decides.
 */
export function reconcileLegacyPadMass(input: LegacyPadMassInput): LegacyPadMassStep | null {
  const { hardware: h, primaryMountId, filePrimaryMountId, text } = input;
  if (!h || !primaryMountId) return null;
  const rec = ownEntry(input.motors, primaryMountId);
  // Both writers of the legacy key write a finite kg beside it
  // (migrateLegacyPadMass, planImport), and hardwareMass refuses a
  // non-finite weighing before any arithmetic.
  // eslint-disable-next-line mmr/compound-number-guard -- a pad-mass record, read as it stands (audit row 522)
  if (!rec || rec.padMassWeighedWith !== LEGACY_PAD_MASS_KEY || typeof rec.padMassKg !== 'number') return null;
  const kg = rec.padMassKg;
  const name = text.motorName(rec.label, rec);
  // The file's primary is a reference the app could not load (a v0.117
  // session with the sustainer unmatched and the booster loaded): the field
  // is withheld on that card and the export gate keeps the reference's
  // slot, so a value placed here would be flown, invisible, and absent from
  // the saved file. Dropped with a notice, like a refusal (2026-09-08 review).
  if (filePrimaryMountId !== primaryMountId) {
    const fileRef = filePrimaryMountId ? ownEntry(input.unmatchedRefs, filePrimaryMountId) : undefined;
    const where = filePrimaryMountId ? namesOf(input.tree).get(filePrimaryMountId)
      ?? mountName(findNode(input.tree, filePrimaryMountId), 'a removed mount') : 'a removed mount';
    return {
      kind: 'drop',
      mountId: primaryMountId,
      note: {
        severity: 'warn',
        tier: 'caution',
        text: `The weighed pad mass you entered before this version (${text.mass(kg)}) could not be placed: the`
          + ` motor the file names on ${noteField(where)} (${noteField(fileRef?.designation ?? 'unknown')}) is not loaded, so the app`
          + ' cannot tell which motors it was weighed with. Load that motor, or re-weigh with the motors you'
          + ' have in and type it under the top motor on Motors & Configuration.',
      },
    };
  }
  if (h.state === 'implausible') {
    const catalogue = catalogueWeighingMotors(h, name);
    return {
      kind: 'drop',
      mountId: primaryMountId,
      note: {
        severity: 'warn',
        tier: 'caution',
        text: h.reason === 'negative'
          ? `The weighed pad mass entered before this version (${text.mass(kg)}) was not kept: it is lighter`
            + ` than the dry rocket plus the ${catalogue}, so it was weighed with a different motor.`
            + ' Re-weigh with this motor in and type it under it on Motors & Configuration.'
          : `The weighed pad mass entered before this version (${text.mass(kg)}) was not kept: against the`
            + ` ${catalogue} it would carry more hardware than the airframe itself. Re-weigh with this`
            + ' motor in and type it under it on Motors & Configuration.',
      },
    };
  }
  if (h.state === 'ok' || (h.state === 'none' && h.why === 'no-mass-curve')) {
    return {
      kind: 'rekey',
      mountId: primaryMountId,
      key: input.currentSetKey,
      note: {
        severity: 'info',
        // Pure re-keying is Information; a weighing that carries nothing yet is Caution (D7 I16).
        ...(h.state === 'none' ? { tier: 'caution' as const } : {}),
        text: `The weighed pad mass you entered in the Measured mass & CG box (${text.mass(kg)}) now belongs`
          + ` to the motor it was weighed with: it sits under ${noteField(name)} on Motors & Configuration, and the line there`
          + ' says what it carries. If that is not the motor you weighed with, clear it and re-weigh.'
          + (h.state === 'none'
            ? ` ${noteField(name)} carries no mass curve, so nothing is carried until a motor with one is loaded.`
            : ''),
      },
    };
  }
  return null;
}

/**
 * A record's weighed pad mass, deleted: BOTH keys or neither — never a null
 * value (dirtyState hashes keys). A mount with no record, or a record with no
 * pad mass, comes back by identity. The pad-mass field's clear (App's
 * `setPadMass(id, null)`) and a dropped legacy value are this one updater
 * (2026-10-01), so the headless settle drops what the app drops.
 */
export function dropPadMass(mountId: string): (prev: Record<string, MountMotor>) => Record<string, MountMotor> {
  return (prev) => {
    const cur = ownEntry(prev, mountId);
    if (!cur || !('padMassKg' in cur)) return prev;
    const { padMassKg: _p, padMassWeighedWith: _w, ...rest } = cur;
    return { ...prev, [mountId]: rest };
  };
}

/**
 * The pad-mass field's commit (App's `setPadMass`), SI kg or null for a clear,
 * weighed with the set `setKey`. Writes BOTH keys on `mountId` or deletes BOTH
 * ({@link dropPadMass}).
 *
 * A typed or cleared value also supersedes any pad mass on a record whose
 * mount TIES `mountId` (same stage, same rank — mountsTie). The Save gate
 * keeps such a mount's value when the primary carries none
 * (orkExportMotors.ts padMassOnPrimaryOnly, the file's own value behind a
 * tied mount), so one left there came back on the next Save after the
 * primary's own was cleared: a value the user had replaced, and the app had
 * neither shown nor flown. Records on any other mount keep theirs, as they
 * did.
 */
export function typedPadMass(
  tree: RocketTree, mountId: string, kg: number | null, setKey: string,
): (prev: Record<string, MountMotor>) => Record<string, MountMotor> {
  return (prev) => {
    const cur = ownEntry(prev, mountId);
    if (!cur) return prev;
    let next = prev;
    for (const id of Object.keys(prev)) {
      if (id !== mountId && mountsTie(tree, id, mountId)) next = dropPadMass(id)(next);
    }
    if (kg === null || !Number.isFinite(kg) || kg <= 0) return dropPadMass(mountId)(next);
    return { ...next, [mountId]: { ...cur, padMassKg: kg, padMassWeighedWith: setKey } };
  };
}

/**
 * What a legacy step WRITES, as functional updaters — App hands them to its
 * setters (a write in the same flush, the starter motor landing or a pick, is
 * composed with, never clobbered), and `applyLegacyPadMassStep` applies them
 * to plain values for the headless settle. ONE rule for both.
 *
 * 'drop' deletes both keys and strips any pad mass the file left on an
 * unmatched reference, exactly as the field's clear does (a typed or dropped
 * value supersedes it); 'rekey' keeps the value under the set now loaded and
 * leaves the references alone (`refs` absent: nothing to write).
 */
export function legacyPadMassWrite(step: LegacyPadMassStep): {
  motors: (prev: Record<string, MountMotor>) => Record<string, MountMotor>;
  refs?: (prev: Record<string, OrkMotorRef>) => Record<string, OrkMotorRef>;
} {
  if (step.kind === 'drop') return { motors: dropPadMass(step.mountId), refs: stripRefPadMass };
  return {
    motors: (prev) => {
      const motor = ownEntry(prev, step.mountId);
      return motor ? { ...prev, [step.mountId]: { ...motor, padMassWeighedWith: step.key } } : prev;
    },
  };
}

/** A legacy step applied to plain values — the headless twin of App's effect writing it into state. */
export function applyLegacyPadMassStep<S extends { mountMotors: Record<string, MountMotor>; unmatchedRefs?: Record<string, OrkMotorRef> }>(
  state: S, step: LegacyPadMassStep,
): S {
  const write = legacyPadMassWrite(step);
  const mountMotors = write.motors(state.mountMotors);
  if (!write.refs) return { ...state, mountMotors };
  return { ...state, mountMotors, unmatchedRefs: write.refs(state.unmatchedRefs ?? {}) };
}
