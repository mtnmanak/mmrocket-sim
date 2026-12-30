import { noteField } from './noteField.js';
import { noticeChange, noticeEqual } from '../prefs/units.js';
import { cautionNote } from './importNotes.js';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { numOpt } from '../tree/nodeNum.js';
import { ancestorsOf, nameOr } from '../tree/treeModel.js';
import { axialLength } from '../tree/position.js';
import { IMPULSE_PREFIX, looseDesignation, prefixWithoutSplit } from './designationText.js';
import { sameExManufacturer, sameMotorManufacturer } from './motorDb.js';
import { displayNamedMotorManufacturer } from './motorManufacturer.js';

/**
 * A stage mass/CG override that STILL CONTAINS a motor's weight, and putting
 * it right the moment that motor is loaded. (2026-09-08.)
 *
 * WHAT WENT WRONG. The RASAero importer applies the author's own stated stage
 * launch weight as a stage override with the motor backed out
 * (`rasaeroFile.ts`, "measured launch weight + CG -> stage mass/CG
 * overrides"). When the file names a motor the catalogue does not have, there
 * is no weight to back out: nothing is mounted on that stage, so the stated
 * figure describes the rocket as it will actually fly here, and the importer
 * applies it whole and says so in its note ("the stated 23.310 lb is used as
 * it stands — it still includes that motor's weight").
 *
 * That is right until the user loads the motor — an EX motor through Browse
 * motor database, or a catalogue that later gains the row. Then the motor's
 * mass is added ON TOP of an override that already holds it, and nothing on
 * screen contradicts the result.
 *
 * MEASURED on `MESOS_Last_Preflight_File.CDX1` (2026-09-08), the file whose
 * author published the flight: the two stages import at 23.310 lb and
 * 63.740 lb, 87.050 lb together, which is exactly the launch weight the file
 * states. Load the two EX motors it names (M787 6.972 kg, O4374 24.394 kg,
 * from the author's own .eng files) and the rocket weighs 70.851 kg — 156 lb
 * against the file's own 87 lb, +79 % — and flies about a fifth of the real
 * altitude. Neither number is announced anywhere.
 *
 * The CG is wrong the same way and for the same reason: the stated CG is the
 * LAUNCH CG, motors included, so the override already carries the motor's
 * moment and the mounted motor's moment is added on top of it.
 *
 * WHAT THIS DOES. The importer marks such a stage with the designation of the
 * motor whose weight is still inside its overrides ({@link
 * OVERRIDE_INCLUDES_MOTOR}). When a motor is later assigned to a mount in that
 * stage, {@link reconcileIncludedMotor} does the subtraction the importer
 * could not: mass override −= the motor's launch mass, CG override
 * back-transformed against the motor, and the mark removed so it can never
 * fire twice. Everything it changes, it says in one plain-English note.
 *
 * WHERE THE MOTOR'S CG IS TAKEN TO BE. This function uses `spec.cgX`, the
 * loaded motor's own figure. The importer uses the same figure since board
 * Tier 0 row 81 (2026-10-11): it backs out the spec its curve load returns,
 * and puts the CG at the geometric MIDPOINT only when that curve cannot load
 * (a `MOTOR_DB` row publishes no CG). Catalogue curves and EX sources with
 * no usable manual CG also use the midpoint. A valid manual `.rse` CG or
 * captured EX snapshot CG can differ. On MESOS's booster the mass ratio
 * a/b is 24.394/4.518 = 5.4, so 34 mm of assumed motor CG moves the stage's
 * CG override by ~7 in.
 *
 * WHY A MARK RATHER THAN A DERIVED TEST. "This mount had an unresolved motor
 * reference and its stage has a mass override" is nearly the same condition
 * and is wrong for desktop OpenRocket files: a desktop stage override is a
 * DRY structure mass with the motor already outside it, so subtracting there
 * would make the rocket too light. Only this importer creates the
 * motor-inclusive state, so only this importer may mark it.
 *
 * WHY NOT REFUSE THE STATED WEIGHT INSTEAD. Refusing would send those designs
 * back to the fabricated 2 mm-wall mass, which put 36 of 39 corpus files under
 * HALF their own stated weight and aborted 17 flights on static instability
 * (docs/research/trf-file-corpus-2026-08-25.md §1). The stated weight is right
 * for the rocket as imported; it is only the later motor that breaks it.
 *
 * ONLY THE MOTOR THE MARK NAMES MAY BE BACKED OUT (2026-09-08, from review —
 * this replaces the rule v0.120 shipped, which backed out whatever motor
 * arrived). `stated − loadedMotor` is the airframe ONLY when the loaded motor
 * is the one still inside `stated`. Load any other and the subtraction is
 * arithmetic on two unrelated numbers, and it is not a small error:
 *
 *   MEASURED on `PePe2.CDX1` (2026-09-08). Eight simulations, each with its
 *   own stated launch weight for the same airframe-plus-motor: 47 lb with
 *   N5800-CS (which the matcher could not find until audit 2026-09-23, so the
 *   stage imported marked), 24.2 lb with M1297W, 19.7 lb with K510. Open it
 *   and switch to simulation 6
 *   and v0.120 wrote 47 − 10.22 = 36.78 lb as "airframe" against that
 *   simulation's own ~13.98 lb, flew the rocket at 47.0 lb against the file's
 *   own 24.2 (+94 %), called it 'info', and spent the mark so no later route
 *   could put it right.
 *
 * So a motor that is not the one named cannot correct the figure — and the
 * figure it arrives on top of is a launch weight holding a motor the rocket is
 * not carrying, which is 30–50 % of that weight on these files. Both overrides
 * are CLEARED and the stage falls back to its computed geometry, with a note
 * that quotes the file's own number so the user can type it back. That is the
 * same "a wrong override is worse than none" ruling the two refusal branches
 * below already run on, and the same one the import block itself runs on.
 *
 * Each RASAero configuration now carries its own derived stage mass/CG
 * snapshot, including this mark when its motor was unresolved. Import and
 * configuration switch restore that snapshot before reconciliation. A swap
 * on the live configuration still obeys the matching-only rule above; live
 * overrides (and a spent mark) are synced before switching away or saving.
 */

/**
 * Node key on a STAGE: the designation of the motor whose weight is still
 * inside this stage's `overrideMass` (and `overrideCGX`, when it has one).
 * A plain string so it round-trips through the .ork writer as one element.
 */
export const OVERRIDE_INCLUDES_MOTOR = 'overrideIncludesMotor';

/** The motor being assigned, straight off its `MotorSpec`. */
export interface AttachedMotor {
  /** What the user actually loaded — may differ from the motor the file named. */
  designation: string;
  manufacturer?: string;
  /** Loaded mass at t = 0 (kg): `spec.masses[0]`. */
  launchMassKg: number;
  /** Overall length (m): `spec.length`. */
  lengthM: number;
  /** CG from the motor's leading end (m): `spec.cgX`. */
  cgXFromFrontM: number;
}

function sameStatedMotorMaker(fileMaker: string | undefined, motor: AttachedMotor): boolean {
  const file = displayNamedMotorManufacturer(fileMaker);
  const loaded = displayNamedMotorManufacturer(motor.manufacturer);
  return !file || !loaded || sameExManufacturer(file, loaded)
    || sameMotorManufacturer(file, loaded, motor.designation);
}

/** Unit-aware formatters, injected — this module holds no unit preference. */
export interface StatedWeightText {
  mass: (kg: number, against?: number) => string;
  length: (m: number, against?: number) => string;
}

export interface ReconciledStatedWeight {
  /** The tree with the stage's overrides corrected and the mark removed. */
  tree: RocketTree;
  /** What changed and what to do about it; null when nothing needed saying. */
  note: string | null;
  severity: 'info' | 'warn';
}

/** RASAero's stated figures belong to axial stages. A strap-on owns its own mounts. */
function stageOf(tree: RocketTree, mountId: string): { stage: ComponentNode; index: number } | null {
  const stage = ancestorsOf(tree, mountId).find(n => n.type === 'stage' || n.type === 'parallelstage');
  if (stage?.type !== 'stage') return null;
  const index = tree.components.indexOf(stage);
  return index === -1 ? null : { stage, index };
}

/**
 * A node's own axial length — the kernel's (`position.axialLength`), so one
 * that carries none is its type's default, as the kernel builds it. It was 0
 * (until audit 2026-09-30): a stage frame summed from it came up short of the
 * kernel's by every cleared tube, the defect ledger row 373 had closed in
 * `position.ts` alone.
 *
 * SHARED WITH THE IMPORTER (2026-09-08, from review). `rasaeroFile.ts` held
 * its own copy of this, of {@link stageLength} and of {@link cgFromCombined},
 * and the two halves of one calculation cannot be allowed to drift: the
 * importer writes `overrideCGX` in the frame these functions define and this
 * module reads it back in the same frame. They live here because the import
 * already depends on this module (for {@link OVERRIDE_INCLUDES_MOTOR}) and not
 * the other way round.
 */
export const nodeLength = (n: ComponentNode): number => axialLength(n);

/** A stage's own length: its DIRECT children only, so pods add nothing. */
export const stageLength = (st: ComponentNode | undefined): number =>
  (st?.children ?? []).reduce((sum, c) => sum + nodeLength(c), 0);

/** Moment subtraction can leave a few ULPs beyond a valid stage endpoint.
 * Use the shared arithmetic-residue band, in metres. */
export function boundedStageCg(cg: number, length: number): number {
  if (!Number.isFinite(cg) || !Number.isFinite(length)) return cg;
  if (cg < 0 && noticeEqual(cg, 0)) return 0;
  if (cg > length && noticeEqual(cg, length)) return length;
  return cg;
}

/**
 * Do these two strings name the same motor?
 *
 * MIRRORS `motorDb.findDbMotor`'s rank-0 and rank-1 rules deliberately: a
 * motor only reaches a marked stage because that matcher paired the file's
 * designation with a catalogue row (or because the user loaded an `.eng` whose
 * header carries the file's own designation), so the test for "this IS the
 * motor the file named" has to be the same test that put it there. Case and
 * surrounding space are ignored; a leading `HP-` and a Cesaroni impulse prefix
 * are stripped, so the catalogue's “381I224-15A” compares as “I224-15A”; and a
 * delay suffix on either side is tolerated, so “I224” in the file matches
 * “I224-15A” in the catalogue. (This said the file's “N5800-CS” matched the
 * catalogue's “5800N5800-CS”; the catalogue row is “20146N5800-P”, and it
 * never did.) Separators between letters are dropped, as the matcher's rank 0
 * drops them ({@link looseDesignation}): Loki's “K1127-LB” is RockSim's
 * “K1127LB”, and until the second review of audit 2026-09-23 a stage weight
 * saved under one was cleared, as a different motor's, when the other loaded.
 *
 * WHAT IT DOES NOT MIRROR (audit 2026-09-23): findDbMotor's match by common
 * name and propellant code — “N5800-CS” to 20146N5800-P, Cesaroni's N5800
 * C-Star. That needs the row's propellant, which a string compare cannot see.
 * A fresh import never marks such a motor now (the importer finds it and backs
 * it out), but a design saved from an import before then still carries the
 * mark, and when that motor loads on it this reads as a different motor: the
 * overrides are cleared with a warning instead of the motor being taken out.
 * The safe side — nothing is counted twice — though not the exact figure. Nor
 * does it mirror the matcher's leave for a catalogue designation with no digit
 * in it (Quest's “MICRO_MAXX_II”) to begin a longer one: here either side may
 * be the short one, and “MICRO_MAXX” would begin “MICRO_MAXX_II”, another
 * motor. A mark naming a Quest Micro Maxx with a delay is cleared, not backed
 * out.
 *
 * THE PREFIX MATCH MAY NOT CUT A NUMBER IN HALF (2026-09-08, from review). It
 * was `x.startsWith(y) || y.startsWith(x)` with no floor at all, so “M1297W”
 * matched “M1” and “M787” matched “M7871” — a mark naming a short designation
 * would let an unrelated motor of the same impulse letter be treated as the one
 * still inside the stated weight and subtracted from it. A delay suffix always
 * begins with a delimiter (“I224-15A”) or a propellant letter (“I224W”), never
 * with another digit, so the guard is exactly that: the character after the
 * prefix in the longer string must not be a digit. No pair in the shipped
 * 1,155-row catalogue was affected either way; this closes the shape, not a
 * reported bug. findDbMotor itself did not carry the guard until audit
 * 2026-09-23, so for two weeks this "mirror" had it while the matcher sent
 * RockSim's “G115-WT” to AeroTech's G11. Both carry it now, in the form the
 * review of that audit settled on: the cut may not fall BETWEEN TWO DIGITS,
 * but may fall between a letter and a digit — “H128W” begins “H128W14A”, a
 * delay glued to AeroTech's propellant letter, which “no digit after the cut”
 * refused — and a short side with no digit in it begins nothing.
 *
 * Kept as string comparison rather than a `findDbMotor` call so this module
 * stays free of the 1,155-row catalogue — `orkFile.ts` imports it, and the
 * .ork reader has no business pulling in `motors.json`.
 */
export function namesSameMotor(a: string, b: string): boolean {
  const norm = (d: string): string =>
    looseDesignation(d.trim().toLowerCase().replace(/^hp-/, '').replace(IMPULSE_PREFIX, ''));
  const x = norm(a);
  const y = norm(b);
  if (x === '' || y === '') return false;
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  return prefixWithoutSplit(short, long);
}

/**
 * The designation of the motor still inside this stage's overrides, or null.
 * `mountId` may be any descendant owned by the axial stage.
 */
export function includedMotorOf(tree: RocketTree, mountId: string): string | null {
  const found = stageOf(tree, mountId);
  const mark = found?.stage[OVERRIDE_INCLUDES_MOTOR];
  return typeof mark === 'string' && mark !== '' ? mark : null;
}

/** Replaces one stage node, allowing keys to be DELETED (updateNode cannot). */
function replaceStage(tree: RocketTree, index: number, next: ComponentNode): RocketTree {
  return { ...tree, components: tree.components.map((s, i) => (i === index ? next : s)) };
}

/**
 * Desktop `getCGFromCombinedCG` (SimulationHandler.java:487-492): the CG of B
 * given A's CG, the combined CG of A+B, and both masses. `bMass > 0` is the
 * caller's to check — desktop does not, and divides by a stage mass of zero
 * whenever the override above it was skipped.
 *
 * The import (`rasaeroFile.ts`) and this module run the SAME back-transform in
 * opposite directions, so they share one copy of it — see {@link nodeLength}.
 */
export const cgFromCombined = (
  aMass: number, bMass: number, aCg: number, combinedCg: number,
): number => combinedCg * (1 + aMass / bMass) - aCg * (aMass / bMass);

/** The loaded motor a stated stage weight is backed out against: what the flight carries. */
export interface BackedOutMotor {
  /** Loaded mass at t = 0 (kg): the flown curve's `spec.masses[0]`. */
  massKg: number;
  /** Overall length (m). */
  lengthM: number;
  /** CG from the motor's leading end (m). */
  cgXFromFrontM: number;
}

/**
 * A stage's own mass, from its motor-inclusive launch weight (the file's
 * cumulative weight with the stack above it already taken off): desktop's
 * `launchWt − motor.getLaunchMass()`. `motor` null is desktop's no-motor path,
 * which subtracts nothing.
 *
 * THE ONE COPY (2026-10-11, board Tier 2: a re-picked motor kept the stage CG
 * worked out for the old one). `rasaeroFile.ts` runs it at import and
 * {@link restateBackedOutMotor} runs it again when that motor is loaded with
 * different figures, so a re-pick lands exactly where a re-open would.
 */
export const stageMassWithoutMotor = (launchKg: number, motor: BackedOutMotor | null): number =>
  motor && noticeEqual(launchKg, motor.massKg) ? 0 : launchKg - (motor?.massKg ?? 0);

/**
 * Desktop `getStageCGWithoutMotorCG` (SimulationHandler.java:504-524): the
 * stage's own CG from the CG of the stage AND its motor, both measured from
 * the STAGE's own front (the frame `overrideCGX` is written in). NaN when it
 * cannot be done, never a guess.
 *
 * The motor's aft face is the mount's aft end (BodyTube.getMotorPosition =
 * `length − motorLength + overhang`; the importer sets no overhang), so its
 * front is that minus its length and its CG is `cgXFromFrontM` further back.
 * `stageMassKg` must be the OVERRIDDEN stage mass (desktop's own comment at
 * :510), so the mass is worked out first. `mount` must be a DIRECT child of the
 * stage — the only kind the importer builds (its `aftTube`); with no mount
 * there is no motor to place and the combined CG stands, as desktop's other
 * branch returns it.
 */
export function stageCgWithoutMotor(
  stage: ComponentNode, mount: ComponentNode | undefined, motor: BackedOutMotor | null,
  stageMassKg: number, launchCgM: number,
): number {
  if (!motor) return boundedStageCg(launchCgM, stageLength(stage));
  if (!(stageMassKg > 0)) return NaN; // no overridden mass to divide by
  if (!mount) return boundedStageCg(launchCgM, stageLength(stage));
  const kids = stage.children ?? [];
  const at = kids.indexOf(mount);
  if (at === -1) return NaN;
  const mountFrontX = kids.slice(0, at).reduce((sum, c) => sum + nodeLength(c), 0);
  const motorCgX = mountFrontX + nodeLength(mount) - motor.lengthM + motor.cgXFromFrontM;
  return boundedStageCg(cgFromCombined(motor.massKg, stageMassKg, motorCgX, launchCgM), stageLength(stage));
}

/**
 * Node key on a STAGE whose overrides the RASAero importer worked out by
 * backing a motor out of the file's stated launch weight and CG:
 * the file's own figures for that stage, so the back-out can be done again
 * when that motor is loaded with different figures (board Tier 2, 2026-10-11).
 *
 * WHY. The override is the stated weight minus the motor as the import knew
 * it. When the motor that is later loaded weighs or measures something else —
 * the K62N's length corrected from 274 to 374.25 mm in v0.148, or a curve that
 * could not load at import so the catalogue's mass stood in for it — the
 * override still holds the old motor's arithmetic, and the rocket no longer
 * totals what the file states. Measured on the K62N design in
 * rasaeroStatedFigures.test.ts: the stale stage CG put the launch CG 18 mm
 * forward of the file's and read 4.85 cal against the 4.57 the file's own
 * figures give, until the file was opened again.
 *
 * `massKg` / `cgM` are the overrides those figures produced, so a stage whose
 * overrides have since been typed, cleared or scaled is told apart from one
 * still holding the import's own numbers, and left alone. The app saves the
 * record alongside those overrides so a later pick can correct them again.
 */
export const STATED_STAGE_FIGURES = 'statedStageFigures';

export interface StatedStageFigures {
  /** The recorded outputs still contain the unresolved motor's mass and moment. */
  includesMotor?: true;
  /** The originally backed-out motor: catalogue name, or the unresolved file name. */
  motor: string;
  /** The maker named for an unresolved motor, if the file supplied one. */
  manufacturer?: string;
  /** The file's designation, which can differ from another maker's catalogue fallback. */
  fileMotor?: string;
  /**
   * The mount it was backed out of: the stage's aft-most body tube when the
   * file was opened (the importer's `aftTube`, desktop getMotorMountForStage).
   * Only a motor loaded in THAT mount restates the figures; the same motor in
   * a second mount the user added to the stage sits elsewhere, and backing it
   * out there would move the stage CG to a place the file never stated. A
   * record without one (written before it was kept) restates only for the
   * stage's aft-most body tube, the mount the importer would have used.
   */
  mountId?: string;
  /** The tube the present overrides were worked out in, when the motor sits in another one than the file's. */
  loadedMountId?: string;
  /** The stage plus that motor, the stack above already off (kg). */
  launchKg?: number;
  /** The `overrideMass` last written from it; absent when back-out was rejected. */
  massKg?: number;
  /** The CG of the stage plus that motor, from the stage's own front (m). */
  launchCgM?: number;
  /** The `overrideCGX` last written from it; absent when back-out was rejected. */
  cgM?: number;
}

/** Remember the imported launch figures while their motor is still unresolved. */
export function includedMotorFigures(stage: ComponentNode, only?: 'mass' | 'cg'): StatedStageFigures | undefined {
  const motor = stage[OVERRIDE_INCLUDES_MOTOR];
  if (typeof motor !== 'string' || !motor) return undefined;
  const record = statedFiguresOf(stage);
  if (record?.includesMotor && record.motor === motor) return record;
  const massKg = only === 'cg' ? undefined : numOpt(stage, 'overrideMass');
  const cgM = only === 'mass' ? undefined : numOpt(stage, 'overrideCGX');
  if (massKg === undefined && cgM === undefined) return undefined;
  return { motor, includesMotor: true, ...(massKg !== undefined ? { launchKg: massKg, massKg } : {}),
    ...(cgM !== undefined ? { launchCgM: cgM, cgM } : {}) };
}

/** Retyping a dry override ends correction. An unresolved mark can keep its other figure (Dec21:S3a-b1). */
export function retireIncludedMotorFigure(stage: ComponentNode, figure: 'mass' | 'cg'): Partial<ComponentNode> {
  const figures = includedMotorFigures(stage);
  if (!figures) {
    const dry = statedFiguresOf(stage);
    return dry && (figure === 'mass' ? dry.launchKg : dry.launchCgM) !== undefined
      ? { [STATED_STAGE_FIGURES]: undefined } : {};
  }
  // The other figure keeps the file's motor and mount.
  const kept: StatedStageFigures = { motor: figures.motor, includesMotor: true,
    ...(figures.manufacturer ? { manufacturer: figures.manufacturer } : {}),
    ...(figures.mountId ? { mountId: figures.mountId } : {}) };
  if (figure === 'mass' && figures.cgM !== undefined) {
    return { [STATED_STAGE_FIGURES]: { ...kept, cgM: figures.cgM, launchCgM: figures.launchCgM } };
  }
  if (figure === 'cg' && figures.massKg !== undefined) {
    return { [STATED_STAGE_FIGURES]: { ...kept, massKg: figures.massKg, launchKg: figures.launchKg } };
  }
  return { [OVERRIDE_INCLUDES_MOTOR]: undefined, [STATED_STAGE_FIGURES]: undefined };
}

/** A stage's stated figures, or null when it carries none (or a malformed record). */
export function statedFiguresOf(stage: ComponentNode): StatedStageFigures | null {
  const rec = stage[STATED_STAGE_FIGURES] as unknown;
  if (typeof rec !== 'object' || rec === null) return null;
  const r = rec as Record<string, unknown>;
  if (typeof r['motor'] !== 'string' || r['motor'] === '') return null;
  const fin = (k: string) => (typeof r[k] === 'number' && Number.isFinite(r[k]) ? (r[k] as number) : undefined);
  const out: StatedStageFigures = { motor: r['motor'] };
  if (r['includesMotor'] === true) out.includesMotor = true;
  if (typeof r['manufacturer'] === 'string' && r['manufacturer'].trim()) out.manufacturer = r['manufacturer'].trim();
  if (typeof r['fileMotor'] === 'string' && r['fileMotor'] !== '') out.fileMotor = r['fileMotor'];
  if (typeof r['mountId'] === 'string' && r['mountId'] !== '') out.mountId = r['mountId'];
  if (typeof r['loadedMountId'] === 'string' && r['loadedMountId'] !== '') out.loadedMountId = r['loadedMountId'];
  for (const k of ['launchKg', 'massKg', 'launchCgM', 'cgM'] as const) {
    const v = fin(k);
    if (v !== undefined) out[k] = v;
  }
  // Inputs survive a rejected catalogue back-out so the actual EX motor can
  // recover them; an output still requires its input (audit 2026-10-11, S1c-1).
  if (out.massKg !== undefined && out.launchKg === undefined) return null;
  if (out.cgM !== undefined && out.launchCgM === undefined) return null;
  return out.launchKg === undefined && out.launchCgM === undefined ? null : out;
}

const nearly = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/**
 * Do the tracked overrides still hold what the stated figures produced?
 * A record may track only one figure after an edit, including after back-out.
 */
export function statedFiguresHold(
  rec: StatedStageFigures, overrideMass: number | undefined, overrideCGX: number | undefined,
  subMass: unknown, subCg: unknown,
): boolean {
  const holds = (want: number | undefined, cur: number | undefined) =>
    (want === undefined ? cur === undefined : cur !== undefined && nearly(want, cur));
  // Unresolved launch figures still need their motor removed with unticked boxes.
  // Dry figures stop tracking the file when their replacement boxes are unticked.
  // A dry record with a launch input but no output still tracks a rejected
  // figure. Retry it only while the user has left that override blank.
  return (rec.launchKg === undefined || holds(rec.massKg, overrideMass))
    && (rec.launchCgM === undefined || holds(rec.cgM, overrideCGX))
    && (rec.includesMotor || ((rec.massKg === undefined || subMass === true) && (rec.cgM === undefined || subCg === true)));
}

/**
 * Backs the motor out of a stage's stated launch figures AGAIN, with the
 * figures of the motor loaded now — exactly as opening the file again would
 * ({@link stageMassWithoutMotor}, {@link stageCgWithoutMotor}, the importer's
 * own arithmetic). Null — the common case — when the mount's stage carries no
 * {@link STATED_STAGE_FIGURES}, when the motor is not the one they were worked
 * out for (the airframe figure stands under any other motor, as a re-open would
 * leave it), or when nothing moves.
 *
 * Overrides that no longer hold what the import wrote (typed, cleared or
 * scaled since) are the user's, not the file's: the record is dropped quietly
 * and they are left as they stand. A back-out that cannot be done any more
 * clears what it cannot back, as the import skips it: a weight that leaves no
 * airframe takes both overrides, a CG outside the stage takes the CG alone.
 */
export function restateBackedOutMotor(
  tree: RocketTree,
  mountId: string,
  motor: AttachedMotor,
  text: StatedWeightText,
): ReconciledStatedWeight | null {
  const found = stageOf(tree, mountId);
  if (!found) return null;
  const { stage, index } = found;
  const rec = statedFiguresOf(stage);
  // The file's motor may load as an EX after a differently named catalogue
  // fallback was backed out (audit 2026-10-11, S1c-1). Keep both identities.
  if (!rec || !sameStatedMotorMaker(rec.manufacturer, motor) || !(namesSameMotor(motor.designation, rec.motor)
      || (rec.fileMotor && namesSameMotor(motor.designation, rec.fileMotor)))) return null;

  const { [STATED_STAGE_FIGURES]: _rec, ...rest } = stage as ComponentNode & Record<string, unknown>;
  const unrecorded = rest as ComponentNode;
  const near = nearly;
  if (rec.includesMotor || !statedFiguresHold(rec, numOpt(stage, 'overrideMass'), numOpt(stage, 'overrideCGX'),
    stage['overrideSubcomponentsMass'], stage['overrideSubcomponentsCG'])) {
    return { tree: replaceStage(tree, index, unrecorded), note: null, severity: 'info' };
  }
  const kids = stage.children ?? [];
  const mount = kids.find((c) => c.id === mountId);
  if (!mount) return null; // not a direct child: nothing the import placed
  // A cleared record still has launch figures to back out on any direct mount,
  // as when the file's motor is first resolved. Dry figures belong to the tube
  // they were worked out in, and moving the motor to the file's own tube restates them.
  const tubes = kids.filter((c) => c.type === 'bodytube');
  const recordedFor = rec.mountId ?? tubes[tubes.length - 1]?.id;
  const hadOverride = rec.massKg !== undefined || rec.cgM !== undefined;
  if (hadOverride && mount.id !== recordedFor && mount.id !== rec.loadedMountId) return null;

  const flown: BackedOutMotor = {
    massKg: motor.launchMassKg, lengthM: motor.lengthM, cgXFromFrontM: motor.cgXFromFrontM,
  };
  const dry = rec.launchKg === undefined ? undefined : stageMassWithoutMotor(rec.launchKg, flown);
  const cg = rec.launchCgM === undefined ? undefined
    : stageCgWithoutMotor(stage, mount, flown, dry ?? 0, rec.launchCgM);
  const len = stageLength(stage);
  const massOk = dry === undefined || dry > 0;
  const cgOk = cg === undefined || (massOk && cg >= 0 && cg <= len);
  const same = (a: number | undefined, b: number | undefined) =>
    a === undefined ? b === undefined : b !== undefined && near(a, b);
  if (massOk && same(dry, rec.massKg)
    && ((cgOk && same(cg, rec.cgM))
      || (!cgOk && rec.cgM === undefined && numOpt(stage, 'overrideCGX') === undefined))) {
    return null;
  }

  const name = nameOr(stage, 'Stage');
  const who = `“${noteField(motor.designation)}”`;
  const next: ComponentNode = { ...unrecorded };
  // Rejection by the loaded fallback must not spend the launch inputs: a
  // later EX motor can recover them (audit 2026-10-11, S1c-1).
  const after: StatedStageFigures = { motor: rec.motor, ...(rec.fileMotor ? { fileMotor: rec.fileMotor } : {}),
    ...(rec.manufacturer ? { manufacturer: rec.manufacturer } : {}),
    ...(rec.mountId ? { mountId: rec.mountId } : {}),
    ...(rec.launchKg !== undefined ? { launchKg: rec.launchKg } : {}),
    ...(rec.launchCgM !== undefined ? { launchCgM: rec.launchCgM } : {}) };
  const parts: string[] = [];
  let severity: ReconciledStatedWeight['severity'] = 'info';
  const cleared: string[] = [];
  if (dry !== undefined) {
    if (massOk) {
      next['overrideMass'] = dry;
      next['overrideSubcomponentsMass'] = true;
      after.massKg = dry;
      if (rec.massKg === undefined) parts.push(`its mass override is now ${text.mass(dry)}`);
      else if (!near(dry, rec.massKg)) parts.push(`its mass override ${noticeChange(text.mass(rec.massKg), text.mass(dry), text.mass(rec.massKg, dry).startsWith('just '))}`);
    } else {
      delete next['overrideMass'];
      delete next['overrideSubcomponentsMass'];
      if (rec.massKg !== undefined) {
        severity = 'warn';
        cleared.push('mass');
      }
    }
  }
  if (cg !== undefined) {
    if (cgOk) {
      next['overrideCGX'] = cg;
      next['overrideSubcomponentsCG'] = true;
      after.cgM = cg;
      if (rec.cgM === undefined) parts.push(`its CG override is now ${text.length(cg)} from the stage’s own front`);
      else if (!near(cg, rec.cgM)) parts.push(`its CG override ${noticeChange(text.length(rec.cgM), text.length(cg), text.length(rec.cgM, cg).startsWith('just '))} from the stage’s own front`);
    } else {
      delete next['overrideCGX'];
      delete next['overrideSubcomponentsCG'];
      if (rec.cgM !== undefined) {
        severity = 'warn';
        cleared.push('CG');
      }
    }
  }
  if (mount.id !== recordedFor && (after.massKg !== undefined || after.cgM !== undefined)) after.loadedMountId = mount.id;
  next[STATED_STAGE_FIGURES] = after;
  const loaded = `${who} loaded now weighs ${text.mass(motor.launchMassKg)} and is ${text.length(motor.lengthM)} long`;
  const typedCg = rec.launchCgM === undefined && numOpt(stage, 'overrideCGX') !== undefined;
  return {
    tree: replaceStage(tree, index, next),
    severity,
    note: !parts.length && !cleared.length ? null
      : `“${noteField(name)}”: ${rec.cgM === undefined && after.cgM === undefined ? 'its mass override comes from the RASAero file’s stated launch weight'
        : 'its overrides come from the RASAero file’s stated launch weight and CG'} with ${who} backed out. `
      + `The ${loaded}, so it has been backed out again, as opening the file again would do`
      + `${parts.length > 0 ? ` — ${parts.join(', and ')}` : ''}.`
      + (cleared.length > 0
        ? ` Backing it out no longer leaves a ${cleared.join(' or ')} inside the stage, so the stage’s `
          + `${cleared.join(' and ')} override${cleared.length > 1 ? 's have' : ' has'} been cleared and the stage is back on its `
          + (typedCg
            ? 'computed mass. The CG you entered is still in use.' : 'computed geometry.')
          + ' Check the figures in the file, or type your own under Overrides.'
        : ''),
  };
}

/**
 * Takes a newly assigned motor's weight back out of the stage overrides that
 * still contain it. Returns null — the overwhelmingly common case — when the
 * mount's stage carries no mark, so the caller pays one tree scan and nothing
 * else.
 *
 * ONLY the motor the mark names is backed out ({@link namesSameMotor}); any
 * other one clears the overrides instead, for the reason measured in the module
 * header. Callers that hold several mounts must offer the matching one FIRST —
 * {@link reconcileAllIncludedMotors} does.
 *
 * The mark is removed on EVERY path that returns, including the refusals: once
 * a motor is on the stage the stated launch weight has been spent, and a mark
 * left behind would fire again on the next motor.
 */
export function reconcileIncludedMotor(
  tree: RocketTree,
  mountId: string,
  motor: AttachedMotor,
  text: StatedWeightText,
): ReconciledStatedWeight | null {
  const found = stageOf(tree, mountId);
  if (!found) return null;
  const { stage, index } = found;
  const named = stage[OVERRIDE_INCLUDES_MOTOR];
  // No motor still inside the overrides; a catalogued one may have been backed
  // out of them, with figures the motor loaded now no longer has.
  if (typeof named !== 'string' || named === '') return restateBackedOutMotor(tree, mountId, motor, text);

  const {
    [OVERRIDE_INCLUDES_MOTOR]: _mark, ...unmarked
  } = stage as ComponentNode & Record<string, unknown>;
  const cleared = unmarked as ComponentNode;
  const recorded = statedFiguresOf(stage);
  if (recorded?.includesMotor && recorded.motor === named && !statedFiguresHold(recorded, numOpt(stage, 'overrideMass'), numOpt(stage, 'overrideCGX'),
    stage['overrideSubcomponentsMass'], stage['overrideSubcomponentsCG'])) {
    delete cleared[STATED_STAGE_FIGURES];
    return { tree: replaceStage(tree, index, cleared), note: null, severity: 'info' };
  }
  delete cleared[STATED_STAGE_FIGURES];
  const included = includedMotorFigures(stage);
  const authored: Partial<ComponentNode> = {};
  if (included?.massKg === undefined && numOpt(stage, 'overrideMass') !== undefined) {
    authored['overrideMass'] = stage['overrideMass'];
    authored['overrideSubcomponentsMass'] = stage['overrideSubcomponentsMass'];
    delete cleared['overrideMass'];
    delete cleared['overrideSubcomponentsMass'];
  }
  if (included?.cgM === undefined && numOpt(stage, 'overrideCGX') !== undefined) {
    authored['overrideCGX'] = stage['overrideCGX'];
    authored['overrideSubcomponentsCG'] = stage['overrideSubcomponentsCG'];
    delete cleared['overrideCGX'];
    delete cleared['overrideSubcomponentsCG'];
  }
  const replace = (next: ComponentNode) => replaceStage(tree, index, { ...next, ...authored });
  const stated = numOpt(cleared, 'overrideMass');
  if (stated === undefined) delete cleared['overrideMass'];
  const name = nameOr(stage, 'Stage');
  const fileMaker = included?.manufacturer;
  const sameMaker = sameStatedMotorMaker(fileMaker, motor);
  const who = `“${noteField(!sameMaker && fileMaker ? `${fileMaker} ${named}` : named)}”`;
  const hasMass = stated !== undefined && stated > 0;
  const hasCg = numOpt(cleared, 'overrideCGX') !== undefined;
  const clearedOverrides = hasMass && hasCg ? 'mass and CG overrides have' : hasMass ? 'mass override has' : 'CG override has';

  // ---- a motor that is NOT the one the mark names (2026-09-08, from review) ----
  // Nothing here can be corrected: the figure holds `named`, whose weight is
  // the one thing this app does not have, and it is about to be flown under a
  // different motor. Clear rather than subtract — the module header measures
  // what subtracting did on PePe2 (+94 %) — and quote the file's own figure in
  // the note so the user can put it back by hand.
  if (!namesSameMotor(motor.designation, named) || !sameMaker) {
    if (!hasMass && !hasCg) {
      // Nothing left to clear — both were cleared by hand already. Drop the
      // stale mark quietly, exactly as the matching path does below.
      return { tree: replace(cleared), note: null, severity: 'info' };
    }
    const bare = { ...cleared };
    delete bare['overrideMass'];
    delete bare['overrideSubcomponentsMass'];
    delete bare['overrideCGX'];
    delete bare['overrideSubcomponentsCG'];
    if (cleared['overrideSubcomponentsMass'] === true && (!hasCg || cleared['overrideSubcomponentsCG'] === true)) {
      bare[STATED_STAGE_FIGURES] = { motor: named, ...(recorded?.mountId ? { mountId: recorded.mountId } : {}),
        ...(fileMaker ? { manufacturer: fileMaker } : {}),
        ...(hasMass ? { launchKg: stated } : {}),
        ...(hasCg ? { launchCgM: numOpt(cleared, 'overrideCGX') } : {}) } satisfies StatedStageFigures;
    }
    const figures = hasMass && hasCg ? `launch weight of ${text.mass(stated)} and center of gravity`
      : hasMass ? `launch weight of ${text.mass(stated)}` : 'launch center of gravity';
    const weight = hasMass ? ' Keeping the launch weight would count the weight of both motors.' : '';
    const stability = hasCg ? ' Keeping the launch center of gravity would give the flight the wrong stability margin.' : '';
    const remedy = hasMass && hasCg ? 'the measured dry weight and center of gravity'
      : hasMass ? 'the measured dry weight' : 'the measured dry center of gravity';
    return {
      tree: replace(bare),
      severity: 'warn',
      // "MATCHED NO MOTOR ... WHEN THE FILE WAS IMPORTED", not "is not in the
      // motor database" (audit 2026-09-23): a mark written before the matcher
      // read Cesaroni's propellant codes can name a motor it finds now — PePe2's
      // “N5800-CS” is the 20146N5800-P — and namesSameMotor, catalogue-free,
      // cannot tell that that is the motor loaded. Clearing is still the safe
      // side there. Nor "was not in the motor database": the 20146N5800-P was
      // (second review), and the matcher cannot tell a motor the catalogue lacks
      // from one it misread — the wording motorMatch uses for the same reason.
      note: `“${noteField(name)}”: the RASAero file's ${figures} still include${hasMass && hasCg ? '' : 's'} ${who}. `
        + `${who} matched no motor in the motor database when the file was imported. The motor loaded now is `
        + `“${noteField(!sameMaker && motor.manufacturer ? `${motor.manufacturer} ${motor.designation}` : motor.designation)}”.${weight}${stability} The stage’s ${clearedOverrides} been cleared `
        + (Object.keys(authored).length ? `and the figure you entered is still in use. ` : 'and it is back on its computed geometry. ')
        + `Enter ${remedy} under Overrides if you have it.`,
    };
  }

  if (stated === undefined || !(stated > 0)) {
    // No mass override to correct — cleared by hand, or the file stated a CG
    // and no usable weight. A CG override that is still here IS motor-inclusive
    // (that is what the mark says) and cannot be back-transformed without a
    // stage mass to divide by, so it goes: the same "a wrong override is worse
    // than none" ruling the branch below runs on. With no CG either there is
    // nothing to correct and nothing worth a notice — just drop the stale mark.
    if (numOpt(cleared, 'overrideCGX') === undefined) {
      return { tree: replace(cleared), note: null, severity: 'info' };
    }
    const bare = { ...cleared };
    delete bare['overrideCGX'];
    delete bare['overrideSubcomponentsCG'];
    return {
      tree: replace(bare),
      severity: 'warn',
      note: `“${noteField(name)}”: the CG the RASAero file stated for that stage was a LAUNCH CG with ${who} `
        + ('overrideMass' in authored
          ? 'still inside it. The mass you entered is still in use. Without the file’s stage weight, the app cannot work out the CG with the motor removed. '
          : 'still inside it, and the stage has no file weight to back that motor out of. ')
        + 'That motor is loaded now, so the CG override has been cleared and the stage is back on its computed CG '
        + 'rather than one that counts the motor twice. Type your own under Overrides if you have '
        + 'measured it.',
    };
  }

  const dry = noticeEqual(stated, motor.launchMassKg) ? 0 : stated - motor.launchMassKg;
  if (!(dry > 0)) {
    // The stated weight cannot have contained this motor. A WRONG override is
    // worse than none — the doctrine the import block itself runs on — so both
    // overrides go and the stage falls back to its computed geometry.
    const bare = { ...cleared };
    delete bare['overrideMass'];
    delete bare['overrideSubcomponentsMass'];
    delete bare['overrideCGX'];
    delete bare['overrideSubcomponentsCG'];
    if (cleared['overrideSubcomponentsMass'] === true
      && (numOpt(cleared, 'overrideCGX') === undefined || cleared['overrideSubcomponentsCG'] === true)) {
      bare[STATED_STAGE_FIGURES] = { motor: named, ...(fileMaker ? { manufacturer: fileMaker } : {}),
        ...(recorded?.mountId ? { mountId: recorded.mountId } : {}), launchKg: stated,
        ...(numOpt(cleared, 'overrideCGX') !== undefined ? { launchCgM: numOpt(cleared, 'overrideCGX') } : {}) } satisfies StatedStageFigures;
    }
    const statedText = text.mass(stated);
    const motorText = text.mass(motor.launchMassKg);
    const sameDisplay = noticeEqual(stated, motor.launchMassKg) || text.mass(motor.launchMassKg, stated).startsWith('just ');
    return {
      tree: replace(bare),
      severity: 'warn',
      note: `“${noteField(name)}”: the ${statedText} the RASAero file stated for that stage was a launch `
        + `weight with its motor still inside it, but ${who} `
        + (sameDisplay ? `weighs ${noticeEqual(stated, motor.launchMassKg) ? 'as much as' : 'slightly more than'} that on its own`
          : `weighs ${motorText} on its own — as much as the whole stage or more`)
        + ', so the file’s weight cannot be right for this '
        + `motor. The stage’s ${clearedOverrides} been cleared `
        + (Object.keys(authored).length ? 'and the figure you entered is still in use. ' : 'and it is back on its computed geometry. ')
        + 'Check the weight in the file, or type your own under Overrides.',
    };
  }

  const next: ComponentNode = { ...cleared, overrideMass: dry };
  // A motor first resolved after import needs the same re-pick record as a
  // catalogue back-out (audit 2026-10-11, S7b-1).
  // A saved file does not name the mount: the import would have used the aft-most tube, as restateBackedOutMotor reads it.
  const own = recorded?.mountId ?? stage.children?.filter(c => c.type === 'bodytube').at(-1)?.id ?? mountId;
  const figures: StatedStageFigures = { motor: named, mountId: own, ...(fileMaker ? { manufacturer: fileMaker } : {}),
    ...(own !== mountId ? { loadedMountId: mountId } : {}),
    launchKg: stated, massKg: dry };
  const parts = [`its mass override is now ${text.mass(dry)} of airframe`];
  let severity: ReconciledStatedWeight['severity'] = 'info';
  let trailer = '';

  // ---- CG, the same double count and the same back-transform ----
  // Read as the two branches above read it: a non-finite CG is no override
  // (audit row 522), which the kernel already ignores.
  const statedCg = numOpt(cleared, 'overrideCGX');
  if (statedCg !== undefined) {
    figures.launchCgM = statedCg;
    // Where the motor's CG sits, measured from the STAGE's own front — which
    // is the frame the importer wrote `overrideCGX` in. The motor's aft face
    // is the mount's aft end (BodyTube.getMotorPosition with no overhang), so
    // its front is that minus the motor's length and its CG is `spec.cgX`
    // further back. Only a mount that is a DIRECT child of the stage can be
    // placed this way; that is the only kind this importer ever builds, and
    // anything else leaves the CG unplaceable rather than guessed.
    const kids = stage.children ?? [];
    const at = kids.findIndex((c) => c.id === mountId);
    const mount = at === -1 ? undefined : kids[at];
    const mountAftX = mount
      ? kids.slice(0, at).reduce((sum, c) => sum + nodeLength(c), 0) + nodeLength(mount)
      : NaN;
    const motorCgX = mountAftX - motor.lengthM + motor.cgXFromFrontM;
    const len = stageLength(stage);
    const cg = boundedStageCg(cgFromCombined(motor.launchMassKg, dry, motorCgX, statedCg), len);
    if (cg >= 0 && cg <= len) {
      next['overrideCGX'] = cg;
      Object.assign(figures, { launchCgM: statedCg, cgM: cg });
      parts.push(`its CG override is now ${text.length(cg)} from the stage’s own front`);
    } else {
      delete next['overrideCGX'];
      delete next['overrideSubcomponentsCG'];
      severity = 'warn';
      const cgText = Number.isFinite(cg) ? text.length(cg, cg < 0 ? 0 : len) : 'nowhere computable';
      trailer = cgText.startsWith('just ')
        ? ` Its CG override could not be corrected — backing the motor out puts the stage’s own CG ${cg < 0 ? 'just before the stage front' : `just beyond the ${text.length(len)} stage end`}, outside it. The CG override has been cleared; type your measured CG under Overrides.`
        : ' Its CG override could not be corrected the same way — backing the motor out puts the '
        + `stage’s own CG ${Number.isFinite(cg) ? text.length(cg, cg < 0 ? 0 : len) : 'nowhere computable'} into a `
        + `${text.length(len)} stage, which is outside it — so the CG override has been cleared and the `
        + 'stage is back on its computed CG. Type your own under Overrides if you have measured it.';
    }
  }

  // Only retain figures that can still describe the user's override settings.
  if (cleared['overrideSubcomponentsMass'] === true
    && (statedCg === undefined || cleared['overrideSubcomponentsCG'] === true)) {
    next[STATED_STAGE_FIGURES] = figures;
  }
  const unticked = [
    numOpt(next, 'overrideMass') !== undefined && next['overrideSubcomponentsMass'] !== true,
    numOpt(next, 'overrideCGX') !== undefined && next['overrideSubcomponentsCG'] !== true,
  ].filter(Boolean).length;
  return {
    tree: replace(next),
    severity,
    note: `“${noteField(name)}”: the ${text.mass(stated)} the RASAero file stated for that stage was a launch weight `
      + `with ${who} still inside it. That motor is loaded now, so its ${text.mass(motor.launchMassKg)} has `
      + `been taken back out — ${parts.join(', and ')}. Without that the motor would have been counted `
      + `twice and the rocket would fly ${text.mass(motor.launchMassKg)} heavy. `
      + (included?.cgM === undefined && numOpt(authored, 'overrideCGX') !== undefined
        ? 'The CG you entered is still in use. Clear the mass override to use the computed mass.'
        : 'Clear the overrides under Overrides to go back to the computed geometry.')
      + trailer
      + (unticked > 0
        ? ` Your unticked Use instead of everything inside ${unticked === 1 ? 'box has' : 'boxes have'} been kept unticked.` : ''),
  };
}

/**
 * Every mount at once — the shape three of the four callers actually need.
 *
 * WHY IT EXISTS (2026-09-08, from review). `reconcileIncludedMotor` was wired
 * into the two paths that were obvious when it was written — Browse motor
 * database, and the open loop — and a motor reaches a mount by FOUR routes.
 * The two that were missed put the double count straight back:
 *
 *  - APPLYING A FLIGHT CONFIGURATION. A RASAero file's simulations often name
 *    different motors, and only the applied one is matched at open. Open
 *    `PePe2.CDX1` (simulation 1 names N5800-CS, which the matcher could not
 *    find until audit 2026-09-23, over a stated 47 lb), switch to simulation 6 (M1297W, catalogued,
 *    10.22 lb) and the stage weighed 57.2 lb against that simulation's own
 *    24.2 lb — +136 %, in one click, with nothing on screen. (That switch
 *    mounts a motor the stated weight never held, so what it now gets is the
 *    module header's clearing branch and a warn note, not a subtraction.)
 *  - UNDO. Motors live outside the tree and the undo stack is the tree alone,
 *    so Ctrl+Z after loading the motor restored the marked, uncorrected
 *    override while the motor stayed mounted.
 *
 * Both are the same shape: a tree and a set of mounted motors that arrived
 * together. So the fix is one function that takes both, and every caller that
 * changes either runs it. Identity when nothing is marked, which is every
 * design but a RASAero import naming a motor the catalogue does not have —
 * and that case costs one pass over the stage list and nothing more.
 *
 * THE MATCHING MOUNT GOES FIRST (2026-09-08, from review). The mark is on the
 * STAGE and the first mount in it spends it, so a cluster or a two-mount stage
 * decided by `Object.keys` insertion order which motor was backed out —
 * measured at 15.0 kg against a correct 10.5 on a two-mount marked stage, and
 * the answer changed with the order the motors were loaded in. Every mount
 * whose motor IS the one its stage's mark names is offered first, so the
 * correction never depends on that order. The mark still names ONE motor, so a
 * stage flying two of them backs out one — the importer builds exactly one
 * mount per stage (`rasaeroFile.aftTube`), so reaching that needs a mount added
 * by hand after the import, and the note names the weight it did take out.
 *
 * Notes are the CALLER's to show. Every route that mounts a motor writes them
 * into the notice strip, undo and redo included: a stage mass that moves by
 * tens of pounds is not something to do silently, whatever the keystroke that
 * caused it (that reverses the "silent on undo" choice v0.120 shipped — the
 * `silent` parameter its docblock described never existed in the code).
 */
export function reconcileAllIncludedMotors(
  tree: RocketTree,
  motors: Record<string, AttachedMotor>,
  text: StatedWeightText,
): { tree: RocketTree; notes: string[]; severity: 'info' | 'warn' } {
  // The 99 % case: no stage in this design is marked or carries stated figures
  // (STATED_STAGE_FIGURES), so no mount can spend a mark or restate a back-out,
  // and the per-mount tree walk below is pure cost. Undo/redo run this on
  // EVERY keystroke's worth of history, so it is worth the four lines.
  const anyMark = tree.components.some((st) => {
    const mark = st[OVERRIDE_INCLUDES_MOTOR];
    return (typeof mark === 'string' && mark !== '') || statedFiguresOf(st) !== null;
  });
  if (!anyMark) return { tree, notes: [], severity: 'info' };

  const ids = Object.keys(motors);
  const matchesItsMark = (mountId: string): boolean => {
    const stage = stageOf(tree, mountId)?.stage;
    const named = stage?.[OVERRIDE_INCLUDES_MOTOR];
    if (typeof named !== 'string' || !named) return false;
    const motor = motors[mountId]!;
    return namesSameMotor(motor.designation, named)
      && sameStatedMotorMaker(stage && statedFiguresOf(stage)?.manufacturer, motor);
  };
  const ordered = [...ids.filter(matchesItsMark), ...ids.filter((id) => !matchesItsMark(id))];

  let next = tree;
  const notes: string[] = [];
  let severity: 'info' | 'warn' = 'info';
  for (const mountId of ordered) {
    const fix = reconcileIncludedMotor(next, mountId, motors[mountId]!, text);
    if (!fix) continue;
    next = fix.tree;
    // The fix's own severity is its line's tier (D7 I17): a cleared or
    // replaced override is Caution; an exact back-out is a receipt.
    if (fix.note) {
      if (fix.severity === 'warn') cautionNote(notes, 'I17.reconcile', fix.note); else notes.push(fix.note);
    }
    if (fix.severity === 'warn') severity = 'warn';
  }
  return { tree: next, notes, severity };
}
