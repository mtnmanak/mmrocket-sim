import { noteField, noteText } from './noteField.js';
import { MOTOR_PICKER_LABEL } from './motorPickerLabel.js';
import { INITIAL_UNITS, noticeNumber, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import type { MotorSpec } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import {
  displayDesignation, motorLabel, findDbMotor, getCatalogue, isAvailable, isHighPower, manufacturerMatches, matchDbMotor, MOTOR_DB, sameExManufacturer, unsoldInfixDelay,
  type CatalogueOverlay, type DbMotorMatch, type MotorDbEntry,
} from './motorDb.js';
import { validCdx1SourceEngine, type OrkExportMotor, type OrkMotorRef } from './orkFile.js';
import type { MotorMeta } from './simReport.js';
import { knownIgnitionEvent } from './ignitionEvent.js';
import { namedMotorManufacturer } from './motorManufacturer.js';
import { delayPolicy, legacyRktDefaultDelay, listedDmsDelayOutsideRange, motorDelayFacts, policyDelayOptions } from './motorDelayPolicy.js';
import { applyCatalogueCurveChoice, bundledDigestOwners, knownNoPublishedCurve, defaultDelay, fetchMotorSpec, motorCurveFiles, NoPublishedCurveError, quarantinedCurveNote } from './thrustcurve.js';
import { looseDesignation, stripDelay } from './designationText.js';
import { rocksimCurveNote } from './rocksimCurveNote.js';
import { digestCurveNote, FLOWN_SAVED_CURVE } from './digestCurveNote.js';
import { tooWideExitNote } from './exitWidth.js';
import { E31_CONFLICT, G80_EQUIVALENT, isE31Conflict } from './motorMatchPolicy.js';
import { exToDbEntry, exToMotorSpec, loadExMotors, type ExMotor } from './exMotors.js';

/**
 * Resolving ONE motor reference out of a design file to something the kernel
 * can fly. Lifted out of App.tsx because it decides WHICH MOTOR a file flies —
 * the numbers on screen and in the .ork written back out — and inside a
 * component closure it could not be reached by a test at all.
 *
 * The precedence used to be built-ins first, matched on
 * `key.startsWith(ref.designation)` alone. That is a prefix test over three
 * hand-written 18 mm Estes approximations, so `'C6-5'.startsWith('C6')` fired
 * on essentially every Estes-class file and returned before the shipped
 * 1,129-motor database was ever consulted. Measured against the built-ins'
 * own curves (trapezoidal integral) and the shipped catalog:
 *
 *   - Apogee C6 (13 mm, 9.98 Ns) flew the 18 mm built-in at 10.40 Ns, and was
 *     re-exported at 18 mm / 70 mm because the writer takes the substituted
 *     spec's dimensions.
 *   - Estes C6 (8.82 Ns) flew at 10.40 Ns — 18 % high on total impulse.
 *   - Estes A8 (2.50 Ns) flew the built-in A8-3 at 1.89 Ns — 24 % LOW.
 *
 * The scope, stated exactly because the first account of it was too broad:
 * three designations (A8, B6, C6, at any delay — every file format writes the
 * designation bare), on the FILE-IMPORT path only (.ork, .rkt, .CDX1, share
 * links), for every maker of those motors. Browse motor database always used
 * the real data.
 *
 * v0.105 (2026-09-04) put the database first and kept the built-ins as an
 * offline fallback. v0.107 (2026-09-05) removed them: the owner's ruling was
 * that fixing the precedence while leaving invented data in the app was the
 * wrong fix. Offline is now served by shipping every published curve
 * (thrustcurve.ts bundledSimFiles), and there is no fallback below the
 * database — a motor that cannot be loaded is reported, never substituted.
 */

/**
 * A motor designation or picker label with its delay removed, case kept:
 * "H220-14", "H220-P", "H220-p" and the picker's "H220 (auto delay)" are all
 * "H220"; "I224-15A" is left whole (a delay with a propellant letter is NOT a
 * bare delay).
 *
 * THE ONE COPY of the rule (audit 2026-09-22, Dead code row 575). There were
 * three: this module's (tested, but called by nothing in production), the
 * catalogue overlay's private copy of the same regex, and App's baseLabel,
 * which had drifted: case-sensitive and untrimmed, so "H220-p" kept its "-p",
 * while the overlay's copy never knew "(auto delay)", so a changed motor flown
 * on auto delay was never named as loaded. App's labels and the overlay's
 * matcher both call this now.
 */
export { stripDelay };

/**
 * `stripDelay`, lower-cased: the key two spellings of one motor share
 * ("C6-5" and "C6" are both "c6"). The catalogue overlay matches on it.
 */
export function baseDesignation(designation: string): string {
  return stripDelay(designation).toLowerCase();
}

/**
 * The file's own motor identity, carried on the meta so a later Save can write
 * it back verbatim when it still matches the loaded motor (desktop digest tier).
 * 'unknown' is our reader's fallback and 'custom' our old writer's — both are
 * sentinels, not manufacturers, and must not be re-exported.
 */
export function fileMotorIdentity(ref: OrkMotorRef): Partial<MotorMeta> {
  return {
    ...(namedMotorManufacturer(ref.manufacturer)
      ? { orkManufacturer: ref.manufacturer,
        ...(ref.matchContext?.source === 'rasaero' ? { cdx1SourceManufacturer: ref.manufacturer } : {}) } : {}),
    ...(validCdx1SourceEngine(ref.cdx1SourceEngine) ? { cdx1SourceEngine: ref.cdx1SourceEngine } : {}),
    ...(ref.motorType ? { orkType: ref.motorType } : {}),
    ...(ref.digest ? { orkDigest: ref.digest } : {}),
    ...(ref.statedNozzleExitM === undefined ? {} : { statedNozzleExitM: ref.statedNozzleExitM }),
  };
}

export function fileCustomDelay(ref: OrkMotorRef, motor: MountMotor): number | undefined {
  const stated = ref.statedDelay ?? ref.delay;
  const row = motor.meta.delayPolicyMotor;
  if (ref.rktEveryDelay || ref.autoDelay || motor.meta.autoDelay || stated !== motor.spec.ejectionDelay || !row) return undefined;
  return listedDmsDelayOutsideRange(row, stated) ? stated : undefined;
}

/** RASAero names carry the delay: one that the motor is not sold with leaves the booster at 0 s. */
export function fileUnsoldDelay(ref: OrkMotorRef, db: MotorDbEntry): number | undefined {
  return ref.matchContext?.source === 'rasaero' && ref.delay === 0 && ref.statedDelay === undefined
    ? unsoldInfixDelay(db, ref.designation) : undefined;
}

/**
 * A motor reference nothing matched, in the shape the .ork writer takes.
 *
 * Written back VERBATIM. Before this the reference was reduced to its
 * designation string at import and the rest — manufacturer, diameter, length,
 * delay, ignition and the `<digest>` that is desktop's silent-match tier —
 * was dropped, so pressing Save .ork emitted that configuration with no motor
 * on the mount at all and the user's only copy of the reference was gone.
 */
export function refToExportMotor(ref: OrkMotorRef): OrkExportMotor {
  return {
    ...(ref.exMotorId !== undefined ? { exMotorId: ref.exMotorId } : {}),
    ...(ref.exDefinition ? { exDefinition: ref.exDefinition } : {}),
    ...(ref.exMotorMissing ? { exMotorMissing: true as const } : {}),
    designation: ref.designation,
    ...(ref.statedNozzleExitM === undefined ? {} : { statedNozzleExitM: ref.statedNozzleExitM }),
    ...(namedMotorManufacturer(ref.manufacturer)
      ? { manufacturer: ref.manufacturer } : {}),
    ...(ref.motorType ? { type: ref.motorType } : {}),
    ...(ref.digest ? { digest: ref.digest } : {}),
    ...(ref.curveAsFiled ? { curveAsFiled: true as const } : {}),
    diameter: ref.diameter,
    length: ref.length,
    delay: ref.delay,
    ...(ref.ignitionEvent ? { ignitionEvent: ref.ignitionEvent } : {}),
    ...(ref.ignitionDelay !== undefined ? { ignitionDelay: ref.ignitionDelay } : {}),
    // A pad mass the file left on an unmatched primary (v0.118) goes back out
    // with it, so Save cannot lose a number the user weighed; the key is
    // written only when set, the same rule as orkExportMotors.toOrkMotor.
    ...(typeof ref.padMassKg === 'number' && ref.padMassKg > 0 ? { padMassKg: ref.padMassKg } : {}),
    // RockSim's "every delay", so a .rkt Save hands RockSim its −1 back.
    ...(ref.rktEveryDelay ? { rktEveryDelay: true as const } : {}),
  };
}

/** The result of resolving one file reference. */
export interface MotorMatchResult {
  /** @atestani TRF #162, Eric 2026-10-06: UI asks from match evidence, not warning text. */
  otherMaker?: { ref: OrkMotorRef; candidates: MotorDbEntry[] };
  /** The exact line answered by the other-maker question, including any EX candidates. */
  otherMakerNote?: string;
  motor?: MountMotor;
  /**
   * What happened, for the import note. The importer surfaces it only when
   * `motor` is absent: since 2026-09-05 a curve that cannot be had loads
   * nothing, so a loaded motor is always the database's own. (An
   * `approximated` flag for a built-in curve standing in was never set after
   * that ruling and went, audit 2026-09-22, Dead code row 577.)
   */
  note: string;
  /** Confirmed EX-library match, informational at open and never repeated on apply. */
  infoNote?: string;
  /**
   * Why nothing loaded, when nothing did: the catalogue has no such motor, or
   * has it with no thrust curve anywhere. For a sentence that has to say it
   * without the note's "pick one via Browse motor database" — the wrong advice
   * when the file has another configuration that flies (importApply.planImport).
   */
  missing?: 'database' | 'curve' | 'quarantined';
  /**
   * Said at the open even though a motor loaded, because the match was not a
   * confirmed one ({@link unconfirmedMatchNote}): another maker's motor than
   * the file names, one of several that match equally well, or an
   * out-of-production row for a file that names no maker. Worded as a record
   * of the match — what the file said and what it loaded as — so it stays true
   * after the user loads another motor (the stale "Motor: … loaded" line Big
   * Dog reported was a claim about the mount, not about the open). `motor`
   * carries it too (MountMotor.openNote), so applying the configuration it
   * belongs to says it again.
   */
  openNote?: string;
  /** Digest-only disclosure, superseded if the design archive has the curve. */
  digestNote?: string;
}

/** Injection points, so the network and the catalog can be stubbed in tests. */
export interface MotorMatchDeps {
  units?: UnitSelection;
  legacyRktDefaults?: boolean;
  findDb?: typeof findDbMotor;
  /** An import can share catalogue lookups while building each motor separately. */
  resolveRow?: typeof resolveDbRow;
  /** Keep match tiers, rivals and curve-equivalence policy on the chosen rows (2026-10-01). */
  catalogue?: MotorDbEntry[];
  /** Positive bundled-curve ownership, injectable without a network or a fixed catalogue. */
  digestOwners?: typeof bundledDigestOwners;
  embeddedMotor?: (ex: ExMotor, delay: number) => { db: MotorDbEntry; spec: ReturnType<typeof exToMotorSpec> };
  exMotors?: ExMotor[];
  /**
   * `digest` is the file's own motor `<digest>`, when it has one: the curve
   * file desktop flew, which fetchMotorSpec flies instead of its usual pick
   * when the motor has it (thrustcurve.ts pickDigestFile).
   */
  fetchSpec?: (motor: MotorDbEntry, ejectionDelay: number, digest?: string) => Promise<MotorSpec>;
}

/** fetchMotorSpec in MotorMatchDeps.fetchSpec's shape. */
export const fetchSpecByDigest = (motor: MotorDbEntry, ejectionDelay: number, digest?: string, units?: UnitSelection,
  overlay?: CatalogueOverlay | null): Promise<MotorSpec> => fetchMotorSpec(motor, ejectionDelay, undefined, { digest, units, overlay, openingDesign: true });

function catalogueCurveNotes(ref: OrkMotorRef, row: MotorDbEntry, spec: MotorSpec, legacyRktDefaults?: boolean) {
  return Promise.all([
    rocksimCurveNote(ref, row, spec, undefined, legacyRktDefaults),
    digestCurveNote(ref, row, undefined, motorCurveFiles(spec), spec),
  ]);
}

/** Curve disclosures for the catalogue row and the spec that actually loaded. */
export async function catalogueCurveNote(ref: OrkMotorRef, row: MotorDbEntry, spec: MotorSpec, legacyRktDefaults?: boolean): Promise<string | undefined> {
  return (await catalogueCurveNotes(ref, row, spec, legacyRktDefaults)).filter(Boolean).join('\n') || undefined;
}

/**
 * A catalogue motor with its curve loaded, shaped the way App keeps a mounted
 * motor. Shared by the importer below, the default motor a new design starts
 * with (App.tsx) and the quick-pick list (MotorPicker.tsx) — one place builds
 * the meta, so the three cannot drift.
 */
export function mountMotorFromDb(
  db: MotorDbEntry,
  spec: MotorSpec,
  delay: number,
  ignition: MountMotor['ignition'],
  extraMeta: Partial<MotorMeta> = {},
  catalogue?: readonly MotorDbEntry[],
  legacyRktDefaults?: boolean,
): MountMotor {
  // Plugged motors (Infinity delay) display the standard "-P" suffix, and an
  // auto-delay motor the browser's own "(auto delay)" — `delay` is then only
  // its provisional first flight (MotorBrowser.load).
  const label = motorLabel(db, delay, { autoDelay: extraMeta.autoDelay, legacyRktDefaults }, catalogue);
  return {
    label,
    spec,
    meta: {
      label,
      manufacturer: db.manufacturerAbbrev,
      availableDelays: policyDelayOptions(db),
      ...(delayPolicy(db, legacyRktDefaults).kind !== 'unknown' ? { delayPolicyMotor: motorDelayFacts(db) } : {}),
      type: db.type,
      propellant: db.propInfo,
      motorCase: db.caseInfo,
      highPower: isHighPower(db),
      motorId: db.motorId,
      ...extraMeta,
    },
    ignition,
  };
}

/**
 * Loads a named catalogue motor — "Estes" "C6" at a 5 s delay — with its
 * published curve. null when the catalogue has no such motor; throws when it
 * has the motor but no curve can be had (no bundled file and no network).
 */
export async function loadCatalogueMotor(
  manufacturer: string,
  designation: string,
  delay: number,
  deps: MotorMatchDeps = {},
): Promise<MountMotor | null> {
  const findDb = deps.findDb ?? findDbMotor;
  const fetchSpec = deps.fetchSpec ?? ((motor, delay) => fetchMotorSpec(motor, delay, undefined, { units: deps.units }));
  // The catalogue the row came from, when it is the live one: an automatic
  // check can install while the curve loads (the first-visit starter in
  // App.tsx), and App works out that check's notice from the motors loaded
  // when its result arrives — so a motor that lands with the pre-check row
  // never gets one (2026-10-28 audit, D).
  const live = deps.catalogue ? null : getCatalogue();
  let db = findDb(designation, undefined, deps.catalogue, manufacturer);
  if (!db) return null;
  let spec = await fetchSpec(db, delay);
  if (live && getCatalogue() !== live) {
    const now = findDb(designation, undefined, undefined, manufacturer);
    if (now && JSON.stringify(now) !== JSON.stringify(db)) {
      db = now;
      spec = await fetchSpec(db, delay);
    }
  }
  return mountMotorFromDb(db, spec, delay, { event: 'automatic', delay: 0 });
}

export const MOTOR_LENGTH_TOLERANCE_MM = 5;

function matchesExIdentity(ref: OrkMotorRef, ex: ExMotor, db: MotorDbEntry, maker: string | null): boolean {
  return maker !== null && sameExManufacturer(maker, ex.realManufacturer)
    && (db.designation.trim().toLowerCase() === ref.designation.trim().toLowerCase()
      || baseDesignation(db.designation) === baseDesignation(ref.designation))
    && (!(ref.diameter > 0) || Math.abs(db.diameter - ref.diameter * 1000) <= 0.5);
}

/** @atestani TRF #162, Eric 2026-10-06: opening and the import dialog must agree. */
export function matchingExMotors(ref: OrkMotorRef, library: ExMotor[]): ExMotor[] {
  const maker = namedMaker(ref);
  if (!maker) return [];
  const matches = library.filter(ex => {
    // Match the motor that flies, not its archived source's potentially different
    // designation or geometry (audit 2026-10-11, S1c-2 follow-up).
    const db = exToDbEntry(ex);
    return matchesExIdentity(ref, ex, db, maker)
      && (!(ref.length > 0) || Math.abs(db.length - ref.length * 1000) <= MOTOR_LENGTH_TOLERANCE_MM);
  });
  // The file's own spelling of the maker comes first; another spelling counts only when there is none.
  const spelled = matches.filter(ex => ex.realManufacturer.trim().toLowerCase() === maker.toLowerCase());
  return spelled.length ? spelled : matches;
}

/**
 * Matches ONE imported motor reference against the shipped motor database
 * (published curves, manufacturer-aware). Returns the loaded motor (absent when
 * nothing matched) and the note describing what happened; the caller decides
 * whether the note surfaces (applied config) or waits (presets).
 */
export async function matchImportedMotor(
  ref: OrkMotorRef,
  deps: MotorMatchDeps = {},
): Promise<MotorMatchResult> {
  const digestOwners = ref.exMotorId === undefined && ref.digest
    ? await (deps.digestOwners ?? bundledDigestOwners)(ref.digest) : [];
  // An open resolves each motor's row, then waits for its curve, and an
  // automatic catalogue check can install during that wait — the same race
  // as the starter's (loadCatalogueMotor): the opened motor landed with the
  // pre-check row. Only the live catalogue moves; a caller's own does not,
  // and an embedded EX reference never looks at the catalogue at all.
  const live = deps.catalogue || ref.exMotorId !== undefined ? null : getCatalogue();
  const resolveRow = deps.resolveRow ?? resolveDbRow;
  const before = live && JSON.stringify(resolveRow(ref, deps, digestOwners));
  const first = checkedExit(ref, await matchImportedMotorOnce(ref, deps, digestOwners), deps.units);
  if (!live || getCatalogue() === live || JSON.stringify(resolveRow(ref, deps, digestOwners)) === before) return first;
  return checkedExit(ref, await matchImportedMotorOnce(ref, deps, digestOwners), deps.units);
}

/** The file may leave out the case size or state another one, so a stated exit is checked against the motor that loaded. */
function checkedExit(ref: OrkMotorRef, result: MotorMatchResult, units?: UnitSelection): MotorMatchResult {
  const { motor } = result;
  const wide = motor && tooWideExitNote(ref.designation, motor.meta.statedNozzleExitM, motor.spec.diameter, units);
  if (!wide) return result;
  const { statedNozzleExitM: _tooWide, ...meta } = motor.meta;
  const openNote = [result.openNote, wide].filter(Boolean).join('\n');
  return { ...result, openNote, motor: { ...motor, meta, openNote } };
}

/** The catalogue row a reference resolves to, and how (null `how` when the caller injected findDb). */
export function resolveDbRow(ref: OrkMotorRef, deps: MotorMatchDeps = {}, digestOwners: readonly string[] = []): { how: DbMotorMatch | null; dbMatch: MotorDbEntry | null; conflict: boolean } {
  // RockSim refs carry no motor diameter (0) — match by designation only.
  const diameterMm = ref.diameter > 0 ? ref.diameter * 1000 : undefined;
  const length = Number.isFinite(ref.length) && ref.length > 0 ? { lengthMm: ref.length * 1000 } : {};
  const outcome: { conflict?: boolean } = {};
  const identity = { digestOwners, ...length, legacyRktDefaults: deps.legacyRktDefaults };
  let how = deps.findDb ? null : matchDbMotor(ref.designation, diameterMm, deps.catalogue, ref.manufacturer, ref.matchContext, deps.units, outcome, identity);
  if (!deps.findDb && !how && !outcome.conflict && diameterMm !== undefined) {
    how = matchDbMotor(ref.designation, diameterMm, deps.catalogue, ref.manufacturer, ref.matchContext, deps.units, outcome,
      { ...identity, diameterToleranceMm: 5, unique: true });
    if (how) how.reason = [how.reason,
      `The file gives a motor diameter of ${noticeQuantity('motorDimensions', ref.diameter, deps.units ?? INITIAL_UNITS)}, but this catalogue motor is ${noticeQuantity('motorDimensions', how.motor.diameter / 1000, deps.units ?? INITIAL_UNITS)} — a difference of ${noticeQuantity('motorDimensions', Math.abs(how.motor.diameter - diameterMm) / 1000, deps.units ?? INITIAL_UNITS)}. Different motors can change thrust, mass and flight results.`]
      .filter(Boolean).join(' ');
  }
  const dbMatch = deps.findDb
    ? (ref.matchContext ? deps.findDb(ref.designation, diameterMm, undefined, ref.manufacturer, ref.matchContext)
      : deps.findDb(ref.designation, diameterMm, undefined, ref.manufacturer))
    : how?.motor ?? null;
  return { how, dbMatch, conflict: outcome.conflict === true };
}

async function matchImportedMotorOnce(
  ref: OrkMotorRef,
  deps: MotorMatchDeps,
  digestOwners: readonly string[],
): Promise<MotorMatchResult> {
  const fetchSpec = deps.fetchSpec ?? ((motor, delay, digest) => fetchSpecByDigest(motor, delay, digest, deps.units));

  // Never cast: an event none of the five reached the build verbatim, which put
  // the motor on the handle and then refused it (audit 2026-09-22). The .ork
  // reader already maps one to AUTOMATIC with a note; this is the backstop for
  // a reference from anywhere else, and AUTOMATIC is where desktop
  // OpenRocket's reader leaves a mount whose value it ignores.
  const ignition: MountMotor['ignition'] = {
    event: knownIgnitionEvent(ref.ignitionEvent) ?? 'automatic',
    delay: ref.ignitionDelay ?? 0,
  };
  const fileIdentity = fileMotorIdentity(ref);
  if (ref.exMotorId !== undefined) {
    const ex = ref.exMotorMissing ? undefined : ref.exDefinition;
    if (!ex) return { note: `EX motor ${noteField(ref.designation)}: its embedded definition is missing or refused; re-import the original .eng, .rse or .txt.`, missing: 'curve' };
    try {
      const { db, spec } = deps.embeddedMotor?.(ex, ref.delay)
        ?? { db: exToDbEntry(ex), spec: exToMotorSpec(ex, ref.delay) };
      // An explicit embedded ID already selected the snapshot. The library's
      // length check only applies when choosing a candidate for a reference.
      const maker = namedMaker(ref) ?? namedMotorManufacturer(ex.realManufacturer);
      const ownMotor = ref.exMotorId === ex.motorId && matchesExIdentity(ref, ex, db, maker);
      return {
        motor: mountMotorFromDb(db, spec, ref.delay, ignition, {
          ...(ownMotor ? { ...fileIdentity, orkMotorId: db.motorId } : {}), exMotorId: ex.motorId,
        }),
        note: `Motor: EX ${motorLabel(db, ref.delay)} (loaded from the embedded motor library).`,
      };
    } catch (error) {
      return { note: `EX motor ${noteField(ref.designation)} could not be loaded: ${noteText(error instanceof Error ? error.message : String(error))}` };
    }
  }

  const resolved = (deps.resolveRow ?? resolveDbRow)(ref, deps, digestOwners);
  if (resolved.conflict) {
    return { note: `Motor ${noteField(ref.designation, 160)}: folded simulations supply motor mass and burn-time evidence that does not agree on a motor. No motor was loaded; check the original simulations and choose the motor.`, missing: 'database' };
  }
  let { how, dbMatch } = resolved;
  const sourceMotorId = dbMatch?.motorId;
  // @atestani, TRF #162, 2026-10-06: an imported curve for the named maker
  // beats another maker's catalogue guess, but never a same-maker match.
  const maker = namedMaker(ref);
  const exMatches = maker && (!dbMatch || namesOtherMaker(ref, dbMatch))
    ? matchingExMotors(ref, deps.exMotors ?? loadExMotors()) : [];
  if (exMatches.length === 1 && maker) {
    const ex = exMatches[0]!;
    try {
      const db = exToDbEntry(ex);
      // Every-delay refers to the motor that actually loads; retain explicit
      // Auto on other references too (audit 2026-10-11, S7a-2).
      const delay = ref.rktEveryDelay ? defaultDelay(db) ?? 0 : ref.delay;
      const autoDelay = ref.rktEveryDelay ? defaultDelay(db) === null : ref.autoDelay;
      const spec = exToMotorSpec(ex, delay);
      const note = `Motor “${noteField(ref.designation)}”: loaded as your imported EX motor ${noteField(ex.realManufacturer.trim())} ${noteField(db.designation)} — the motor database has no ${noteField(maker)} ${noteField(ref.designation)}.`;
      return {
        motor: mountMotorFromDb(db, spec, delay, ignition, { ...fileIdentity, orkMotorId: db.motorId, exMotorId: ex.motorId,
          ...(autoDelay ? { autoDelay: true } : {}) }),
        note, infoNote: note,
      };
    } catch (error) {
      return { note: `EX motor ${noteField(ref.designation)} could not be loaded: ${noteText(error instanceof Error ? error.message : String(error))}` };
    }
  }
  const exCandidatesNote = exMatches.length > 1
    ? ` Your imported EX motors include ${exMatches.length} that match it (${exMatches.map(ex => `${noteField(ex.realManufacturer.trim())} ${noteField(exToDbEntry(ex).designation)} [${noteField(ex.motorId)}]`).join('; ')}); pick one via “${MOTOR_PICKER_LABEL}”.`
    : '';
  /** Why the curve could not be had, when it could not. */
  let failure: unknown = null;
  if (dbMatch) {
    try {
      const loadedRow = how?.curveEquivalent ?? dbMatch;
      const everyDelayDefault = deps.legacyRktDefaults ? legacyRktDefaultDelay : defaultDelay;
      const matchedDefault = ref.rktEveryDelay ? everyDelayDefault(loadedRow) : null;
      const matchedDelay = ref.rktEveryDelay ? matchedDefault ?? 0 : ref.delay;
      const autoDelay = ref.rktEveryDelay ? matchedDefault === null : ref.autoDelay;
      let spec;
      if (how?.curveEquivalent) {
        const target = how.curveEquivalent;
        // The exception is activated by an actually usable curve, not a count
        // in metadata. Failure leaves the original missing-curve report intact.
        spec = await fetchSpec(target, matchedDelay, ref.digest);
        // Compare length with the row whose curve actually loaded, retaining
        // the original choice as evidence when substitution changes the length.
        const lengthAlternatives = !how.digestPicked ? [dbMatch, ...(how.lengthAlternatives ?? [])].filter(m => m.motorId !== target.motorId
          && Number.isFinite(ref.length) && ref.length > 0 && Number.isFinite(m.length) && m.length > 0
          && Math.abs(m.length - ref.length * 1000) <= 5) : [];
        dbMatch = target;
        how = { motor: target, tier: how.tier, rivals: [], lengthAlternatives, reason: G80_EQUIVALENT };
      } else spec = await fetchSpec(dbMatch, matchedDelay, ref.digest);
      if (ref.curveAsFiled) spec = applyCatalogueCurveChoice(spec, dbMatch.motorId, dbMatch.totImpulseNs, true, dbMatch.propWeightG);
      // The file's maker is written back beside the row's designation only when
      // it IS the row's maker (review of audit 2026-09-23): "Cesaroni Technology
      // Inc." beside AMW's "2245K1075-P" names no motor, and desktop OpenRocket
      // filters on the maker strictly (ThrustCurveMotorSetDatabase.findMotors),
      // so a Save wrote a motor desktop cannot find. The row's own maker goes
      // out instead (App: `orkManufacturer ?? manufacturer`).
      const identity: Partial<MotorMeta> = { ...fileIdentity };
      if (namesOtherMaker(ref, dbMatch)) {
        delete identity.orkManufacturer;
        delete identity.statedNozzleExitM;
      }
      else identity.orkMotorId = sourceMotorId;
      // Reject only proven foreign ownership. Unknown digests and equivalent
      // catalogue spellings must survive; Save/share/recovery are synchronous.
      if (identity.orkDigest) {
        const loadedRow = dbMatch;
        const owners = digestOwners;
        const equivalent = (id: string): boolean => {
          if (id === loadedRow.motorId) return true;
          const owner = getCatalogue().find(m => m.motorId === id) ?? MOTOR_DB.find(m => m.motorId === id);
          const key = (m: MotorDbEntry) => looseDesignation(displayDesignation(m.designation, m.manufacturerAbbrev).trim().toLowerCase());
          return !!owner && manufacturerMatches(owner.manufacturerAbbrev, loadedRow.manufacturerAbbrev)
            && key(owner) === key(loadedRow);
        };
        if (owners.length && !owners.some(equivalent)) {
          delete identity.orkDigest;
          delete identity.orkType;
        }
      }
      // Every-delay gets its provisional setting and Auto policy from the row
      // whose curve loaded, including on a catalogue retry or substitution.
      const motor = mountMotorFromDb(dbMatch, spec, matchedDelay, ignition,
        autoDelay ? { ...identity, autoDelay: true } : identity, deps.catalogue, deps.legacyRktDefaults);
      const matchNote = (unconfirmedMatchNote(ref, dbMatch, how, deps.units) ?? '') + exCandidatesNote;
      const [rocksimNote, curveNote] = await catalogueCurveNotes(ref, dbMatch, spec, deps.legacyRktDefaults);
      // A stored curve can replace every sentence but the one that says the design's own curve flies.
      const digestNote = curveNote?.includes(FLOWN_SAVED_CURVE) ? undefined : curveNote;
      const openNote = [matchNote, rocksimNote, curveNote].filter(Boolean).join('\n') || undefined;
      const customDelay = fileCustomDelay(ref, motor);
      const unsoldDelay = fileUnsoldDelay(ref, dbMatch);
      return {
        motor: { ...motor, ...(openNote ? { openNote } : {}), ...(customDelay === undefined ? {} : { fileCustomDelay: customDelay }),
          ...(unsoldDelay === undefined ? {} : { fileUnsoldDelay: unsoldDelay }) },
        ...(namesOtherMaker(ref, dbMatch) ? {
          otherMaker: { ref, candidates: [dbMatch, ...(how?.motor.motorId === dbMatch.motorId ? how.rivals : [])] },
          otherMakerNote: matchNote,
        } : {}),
        note: `Motor: ${noteField(dbMatch.manufacturerAbbrev)} ${noteField(motor.label)} (loaded from the motor database).`,
        ...(openNote ? { openNote } : {}),
        ...(digestNote ? { digestNote } : {}),
      };
    } catch (err) {
      // No curve to be had this time — reported below, never substituted.
      failure = err;
    }
  }

  // There is no fallback below the database, deliberately. Until 2026-09-05
  // three hand-written approximate curves stood in here (see the header), and
  // a motor that quietly flies the wrong curve is worse than one that says it
  // could not be loaded. With every published curve now shipped in the bundle
  // (thrustcurve.ts bundledSimFiles) "none exists" is reached only for the ~80
  // catalogued motors thrustcurve.org has no simulator file for at all — and
  // it is SAID only when that is known: thrustcurve.org answered so
  // (NoPublishedCurveError), or the motor is one of the shipped catalogue's and
  // the shipped bundle, loaded, has nothing for it — or, under a curated
  // snapshot overlay, the snapshot's curves file, read, has nothing for it
  // either (thrustcurve.ts knownNoPublishedCurve, D.7). Any other failure —
  // offline with a motor the catalogue check added since, a bundle chunk that
  // would not load, a timeout — is not that, and the note repeats the reason instead
  // (audit 2026-09-30): it said "publishes none" for every one, and a user
  // went looking for a file they did not need.
  if (dbMatch) {
    const quarantine = quarantinedCurveNote(failure);
    if (quarantine) {
      return { note: `${noteText(quarantine)}${exCandidatesNote}`, missing: 'quarantined' };
    }
    if (failure instanceof NoPublishedCurveError || await knownNoPublishedCurve(dbMatch.motorId)) {
      return {
        note: `Motor “${noteField(ref.designation)}” is in the motor database but has no thrust curve — thrustcurve.org publishes none for it. Import its .eng/.rse/.txt via “${MOTOR_PICKER_LABEL}”.${exCandidatesNote}`,
        missing: 'curve',
      };
    }
    return {
      note: `Motor “${noteField(ref.designation)}” is in the motor database, but its thrust curve could not be loaded: ${
        noteText(failure instanceof Error ? failure.message : String(failure))}${exCandidatesNote}`,
    };
  }
  return { note: `Motor “${noteField(ref.designation)}” ${isE31Conflict(ref.designation)
    ? E31_CONFLICT : `matched no motor in the motor database — pick one via “${MOTOR_PICKER_LABEL}”.`}${exCandidatesNote}`, missing: 'database' };
}

/** A manufacturer a file actually names — not empty, and not our reader's or writer's sentinel. */
function namedMaker(ref: OrkMotorRef): string | null {
  return namedMotorManufacturer(ref.manufacturer);
}

/** Does the file name a maker, and one that is not this row's? */
export function namesOtherMaker(ref: OrkMotorRef, db: MotorDbEntry): boolean {
  return namedMaker(ref) !== null && !manufacturerMatches(ref.manufacturer, db.manufacturerAbbrev, db.designation);
}

/**
 * A catalogue row as the open note names it: maker, designation, size, impulse,
 * propellant. The diameter to a tenth of a millimetre, not as stored: ten rows
 * carry float noise (Jambol's and Ultra's 13.000000000000002 mm), and the note
 * printed it (second review of audit 2026-09-23). The RAW designation when
 * another row in the same note would read the same — AeroTech's HP-H45W and
 * H45W both display as “H45W”, and the note named “AeroTech H45W” twice.
 */
export function describeRow(m: MotorDbEntry, all: readonly MotorDbEntry[] = [m], units: UnitSelection = INITIAL_UNITS): string {
  const facts = [noticeQuantity('motorDimensions', m.diameter / 1000, units, { parenthesized: true }), `${Math.round(m.totImpulseNs * 10) / 10} Ns`,
    ...(m.propInfo ? [noteField(m.propInfo)] : []), ...(isAvailable(m) ? [] : ['out of production'])];
  const shown = displayDesignation(m.designation, m.manufacturerAbbrev);
  const twin = all.some((o) => o !== m && o.manufacturerAbbrev === m.manufacturerAbbrev
    && displayDesignation(o.designation, o.manufacturerAbbrev) === shown);
  return `${noteField(m.manufacturerAbbrev)} ${noteField(twin ? m.designation : shown)} (${facts.join(', ')})`;
}

/**
 * One open note for a motor that `mounts` mounts carry — a cluster built as
 * separate mounts — said once, with the count (the rule the .rkt reader's
 * sentinel notes follow): PELTZER_Swarm_JR.rkt's twelve F32 mounts gave twelve
 * identical three-sentence warnings. Every note {@link unconfirmedMatchNote}
 * writes opens with `Motor “<designation>”`, and the count goes after it.
 */
export function withMountCount(note: string, mounts: number): string {
  return mounts > 1 ? note.replace(/^(Motor \u201C[^\u201D]*\u201D)/, `$1 (${mounts} mounts)`) : note;
}

function motorLengthNote(ref: OrkMotorRef, db: MotorDbEntry, alternatives: MotorDbEntry[], units: UnitSelection): string | undefined {
  if (!(Number.isFinite(ref.length) && ref.length > 0 && Number.isFinite(db.length) && db.length > 0)
      || Math.abs(ref.length * 1000 - db.length) <= 5 || !alternatives.length) return undefined;
  const shown = alternatives.slice(0, 2).map(m => noteField(m.designation)).join('; ');
  const more = alternatives.length > 2 ? `; and ${alternatives.length - 2} other${alternatives.length === 3 ? '' : 's'}` : '';
  return `The file gives this motor as ${noticeQuantity('motorDimensions', ref.length, units)} long, which fits ${shown}${more} rather than the loaded ${noteField(db.designation)} (${noticeQuantity('motorDimensions', db.length / 1000, units)}). Different motors can change thrust, mass and flight results.`;
}

function productionMotorNote(db: MotorDbEntry, alternatives: MotorDbEntry[], units: UnitSelection): string | undefined {
  if (isAvailable(db) || !alternatives.length) return undefined;
  const shown = alternatives.slice(0, 2).map(m => {
    const differences: string[] = [];
    const usable = (a: number, b: number) => Number.isFinite(a) && a > 0 && Number.isFinite(b) && b > 0;
    if (usable(m.length, db.length) && Math.abs(m.length - db.length) > 5) {
      differences.push(noticeQuantity('motorDimensions', m.length / 1000, units, { parenthesized: true }),
        `${noticeQuantity('motorDimensions', Math.abs(m.length - db.length) / 1000, units, { parenthesized: true })} ${m.length < db.length ? 'shorter' : 'longer'}`);
    }
    if (usable(m.totalWeightG, db.totalWeightG)
        && Math.abs(m.totalWeightG - db.totalWeightG) > Math.max(1, 0.05 * Math.max(m.totalWeightG, db.totalWeightG))) {
      differences.push(`${noticeQuantity('mass', Math.abs(m.totalWeightG - db.totalWeightG) / 1000, units, { parenthesized: true })} ${m.totalWeightG < db.totalWeightG ? 'less' : 'more'} total mass`);
    }
    if (usable(m.totImpulseNs, db.totImpulseNs)
        && Math.abs(m.totImpulseNs - db.totImpulseNs) > 0.03 * Math.max(m.totImpulseNs, db.totImpulseNs)) {
      differences.push(`${noticeNumber(Math.abs(m.totImpulseNs - db.totImpulseNs), 1)} Ns ${m.totImpulseNs < db.totImpulseNs ? 'less' : 'more'} total impulse`);
    }
    const delays = (text: string | undefined) => [...new Set((text ?? '').split(',').map(d => d.trim().toLowerCase()).filter(Boolean))].sort().join(',');
    if (m.delays?.trim() && db.delays?.trim() && delays(m.delays) !== delays(db.delays)) {
      differences.push(`delays offered: ${noteField(m.delays)}`);
    }
    return `${noteField(m.designation)}${differences.length ? ` (${differences.join(', ')})` : ''}`;
  });
  const more = alternatives.length > 2 ? `; and ${alternatives.length - 2} other${alternatives.length === 3 ? '' : 's'}` : '';
  return `${noteField(db.manufacturerAbbrev)} also makes the in-production ${shown.join('; ')}${more}; pick ${alternatives.length === 1 ? 'it' : 'one'} via “${MOTOR_PICKER_LABEL}” if that is the motor you fly. Different motors can change thrust, mass and flight results.`;
}

/**
 * The open's sentence for a motor that loaded but was not CONFIRMED by the
 * file (review of audit 2026-09-23): the file names another maker than the
 * row's (“K1075-SK” filed under Cesaroni opens on AMW's Skidmark K1075); the
 * file's name runs on past the maker's common name in letters the matcher
 * cannot read (“G80NBT” under AeroTech opens on the G80T, AeroTech's only
 * G80); other rows match exactly as well (“H123-SK”: Cesaroni's 29 mm and
 * 38 mm Skidmark H123); or the file names no maker and the row, matched short of its full
 * designation, is out of production (“H55” opens on AeroTech's H55W). Until
 * then each of those loaded in silence — the import note reports only motor
 * problems, and the mount card shows a common name and a delay.
 *
 * `how` is the matcher's own account of the pick; it is used only when it
 * picked this same row, so a stubbed lookup (tests) gets the maker check alone.
 */
export function unconfirmedMatchNote(
  ref: OrkMotorRef, db: MotorDbEntry, how: DbMotorMatch | null, units: UnitSelection = INITIAL_UNITS,
): string | undefined {
  const firm = how && how.motor.motorId === db.motorId ? how : null;
  const other = namesOtherMaker(ref, db);
  // Tier 4 only: the maker's only row of a common name, the rest unread. A
  // full designation with letters after it (tier 3) is left silent — in the
  // corpus those are makers' own suffixes, Estes's “A10T” (13 mm), Quest's
  // “A6Q”, Ellis's “I150EM”, RATT's “H70H”, and 48 files would have opened
  // with a warning (55 sentences) for motors they name correctly.
  const unread = firm?.tier === 4;
  const oopGuess = namedMaker(ref) === null && !isAvailable(db) && (firm?.tier ?? 0) > 0;
  const rivals = firm?.rivals ?? [];
  const lengthNote = motorLengthNote(ref, db, firm?.lengthAlternatives ?? [], units);
  const productionNote = productionMotorNote(db, (firm?.productionAlternatives ?? [])
    .filter(m => !lengthNote || !firm?.lengthAlternatives?.slice(0, 2).some(named => named.motorId === m.motorId)), units);
  if (!other && !unread && !oopGuess && rivals.length === 0 && !firm?.reason && !lengthNote && !productionNote) return undefined;
  const named = [db, ...rivals, ...(firm?.productionAlternatives ?? []), ...(firm?.lengthAlternatives ?? [])];
  const row = describeRow(db, named, units);
  const opened = other
    ? `Motor “${noteField(ref.designation)}”: the file names ${noteField(namedMaker(ref)!)}, but it loaded as ${row} — the motor the database matched to it.`
    : unread
      ? `Motor “${noteField(ref.designation)}” matched no motor in the database exactly; it loaded as the closest, ${row}.`
      : oopGuess
        ? `Motor “${noteField(ref.designation)}”: the file names no manufacturer, and it loaded as ${row} — the motor the database matched to it.`
        : `Motor “${noteField(ref.designation)}” loaded as ${row}.`;
  const shown = rivals.slice(0, 3).map((r) => describeRow(r, named, units));
  const more = rivals.length > shown.length ? `; and ${rivals.length - shown.length} more` : '';
  const also = rivals.length === 0 ? ''
    : /^j360[- _]*sk$/i.test(ref.designation.trim())
      ? ` Another catalogue motor is a plausible alternative for this incomplete identity: ${shown.join('; ')}${more}.`
      : ` ${rivals.length === 1 ? 'Another motor matches' : `${rivals.length} other motors match`} it as well: ${shown.join('; ')}${more}. Different motors can change thrust, mass and flight results.`;
  const consequence = 'Different motors can change thrust, mass and flight results.';
  const parts = [also, firm?.reason, lengthNote, productionNote].filter((s): s is string => !!s);
  // Remove only our trailing sentence, preserving the same words inside file text.
  const details = parts.map(s => (s.endsWith(consequence) ? s.slice(0, -consequence.length) : s).trim()).filter(Boolean).join(' ');
  const remedy = !productionNote || other || unread || oopGuess || rivals.length || firm?.reason || lengthNote
    ? ` Check it is the motor you fly, or pick another via “${MOTOR_PICKER_LABEL}”.` : '';
  return `${opened}${details ? ` ${details}` : ''}${parts.some(s => s.endsWith(consequence)) ? ` ${consequence}` : ''}${remedy}`;
}
