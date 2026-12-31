import type { RocketTree } from '@online-openrocket/engine';
import type { FlightOverrides, MountMotor } from '../model/design.js';
import { motorMounts, primaryMountSelector } from '../tree/treeModel.js';
import { isDesignFileMotor, legacyExLibraryMatch, type ExLibraryEntry } from './exMotors.js';
import type { RepairedMotorSpec } from './thrustcurve.js';
import { delayOptions } from './motorDelayPolicy.js';
import { refToExportMotor } from './motorMatch.js';
import { mountDelayContexts, mountedDelaySelection, type MountDelayContext } from './autoDelaySolver.js';
import { displayNamedMotorManufacturer } from './motorManufacturer.js';
import { manufacturerMatches, sameExManufacturer, sameMotorManufacturer } from './motorDb.js';
import type { OrkExportMotor, OrkMotorRef } from './orkFile.js';
import { lookupTable } from './xmlUtil.js';

/**
 * A MOUNT'S MOTOR AS THE .ork WRITER TAKES IT — the one copy of the mapping.
 *
 * App's Save (and the .rkt, .CDX1 and share link, which read the same maps)
 * and the crash-recovery download (services/autosaveBackup.ts) both call it.
 * There were two (audit 2026-09-30, item 23): App's render-scope closures,
 * which no test could reach without mounting App, and the crash path's own
 * copy, kept apart because App is what crashed. The copies drifted: the crash
 * path wrote an Auto mount at its provisional delay and left the Auto flags
 * off. Nothing here needs App: no React, no storage — the EX library is
 * handed in.
 */

/**
 * The EX library, asked for only when an EX motor needs it: loadExMotors
 * parses the whole stored library (a tester's runs to 750 KB), and most
 * designs carry no EX motor.
 */
export type ExLibrary = () => readonly ExLibraryEntry[];

/** One lazy lookup for an entire export, from the first legacy motor that needs it. */
export function memoizeExLibrary(load: ExLibrary): ExLibrary {
  let library: ReturnType<ExLibrary> | undefined;
  return () => {
    library ??= load();
    return library;
  };
}

/**
 * Each Auto mount's flown delay from one complete flight, by configuration
 * id ('' for a design with none active) and mount id — orkFlightData's
 * flownAutoDelays, or the copy of it the session keeps for the crash path.
 */
export type FlownAutoDelays = Readonly<Record<string, Readonly<Record<string, number>>>>;

/**
 * An own entry, read safely: configuration ids are file-sourced free text, so
 * "constructor" must find nothing rather than Object's own.
 */
function own<T>(table: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return table !== undefined && Object.hasOwn(table, key) ? table[key] : undefined;
}

/** The delay `mountId`'s Auto flew in this configuration, when a flight says. */
function flownDelay(flown: FlownAutoDelays | undefined, configKey: string, mountId: string): number | undefined {
  const s = own(own(flown, configKey), mountId);
  return typeof s === 'number' && Number.isFinite(s) && s >= 0 ? s : undefined;
}

/** An EX motor's saved identity and delay listing. */
function exExportFields(mm: MountMotor, exLibrary: ExLibrary): Pick<OrkExportMotor, 'manufacturer' | 'exMotorId' | 'exDelays'> {
  const definition = (mm.spec as RepairedMotorSpec | undefined)?.exDefinition;
  const mounted = mm.meta.availableDelays;
  const listedDelays = mounted?.length ? mounted.map(d => Number.isFinite(d) ? String(d) : 'P').join(',') : undefined;
  const storedDelays = typeof definition?.delays === 'string' ? definition.delays : undefined;
  // A captured identity and its available delays are sufficient. Retain the
  // legacy fallback for an embedded definition with no recorded delay listing.
  const lib = definition && (listedDelays !== undefined || storedDelays) ? [] : exLibrary();
  // The exact library entry (meta.exMotorId, pinned at pick time) wins over
  // the designation-only find: two vendors' same-designation curves coexist
  // (motorId = slug(manufacturer+designation)), and the designation find
  // wrote whichever vendor imported first into the file.
  const id = mm.meta.exMotorId || definition?.motorId;
  const match = id && !definition ? legacyExLibraryMatch(lib, id, mm.spec, mounted) : undefined;
  const entry = id ? (match ? match.entry : lib.find(m => m.motorId === id))
    : lib.find(m => m.designation === mm.spec?.designation);
  const raw = (definition ?? entry)?.realManufacturer;
  const exDelays = listedDelays ?? (storedDelays || (match?.ambiguous ? undefined : entry?.delays)
    || (mounted || storedDelays !== undefined ? '' : undefined));
  // An .rse with no mfg attribute carries the 'EX' sentinel — a display
  // badge, not a manufacturer. Omit it from the file: no desktop motor is
  // literally named EX (the match would always fail), while omission lets
  // the designation-only description tier still find the motor.
  return { manufacturer: raw && raw !== 'EX' ? raw : undefined,
    exMotorId: definition ? (mm.meta.exMotorId ?? definition.motorId) : (entry?.motorId ?? mm.meta.exMotorId ?? 'ex:snapshot'),
    ...(exDelays !== undefined ? { exDelays } : {}) };
}

/** The exact delay and Auto mode exported for this mount. */
export function orkMotorDelay(
  mm: MountMotor, flownS: number | undefined, context?: MountDelayContext, listed = mm.meta?.availableDelays,
) {
  const { autoSelected, auto, legacyAuto, delay } = mountedDelaySelection(mm, context);
  const flown = auto || legacyAuto ? flownS : undefined;
  // Until Auto has flown, write a sold-plugged motor without a charge, also while its ignition is off (Never).
  const provisional = !context?.missingCharge && (auto || autoSelected) && listed?.length && listed.every(d => !Number.isFinite(d)) ? Infinity : delay;
  // Keep the user's Auto selection if this mount can be enabled again.
  return { delay: flown ?? provisional, auto: autoSelected || flown !== undefined, fromFlight: flown !== undefined,
    unlit: autoSelected && !auto };
}

/**
 * One mounted motor for the writer. `flownS`: the delay its Auto flew, when a
 * flight says. An Auto mount is written at it — what it flies — rather than at
 * its provisional first flight, which a Save used to write and a reopen then
 * flew (seam review of audit 2026-09-22); with no such flight it keeps the
 * provisional delay and the Save says so (orkFile.autoDelaySaveNote).
 *
 * `meta` and `ignition` are read with `?.`: the crash path reads a stored
 * session, which anything can have written.
 */
export function toOrkMotor(
  mm: MountMotor, flownS: number | undefined, exLibrary: ExLibrary, weighed = hasPadMass(mm), context?: MountDelayContext,
): OrkExportMotor {
  // EX motors: the file gets the REAL manufacturer from the imported
  // .eng/.rse, never the "EX" browser badge (the desktop would hunt for a
  // manufacturer literally named EX and lose the motor). Only design-file
  // EX curves have a digest from the same desktop motor to carry forward.
  const ex = mm.meta?.manufacturer === 'EX';
  const exFields = ex ? exExportFields(mm, exLibrary) : undefined;
  const designation = mm.spec?.designation ?? mm.label ?? 'Unknown EX motor';
  // A substitution can retain the file's digest/type. Desktop prefers a digest
  // even over a different maker/designation. Match the resolved row, not the
  // file's spelling. Without a bound motor ID, an older stored identity cannot
  // be confirmed: omit it so desktop resolves the loaded maker and designation.
  const sameMaker = !!mm.meta?.orkManufacturer && !!mm.meta.manufacturer
    && manufacturerMatches(mm.meta.orkManufacturer, mm.meta.manufacturer, mm.spec?.designation);
  const sameMotor = !ex && mm.meta?.orkMotorId !== undefined
    && mm.meta.orkMotorId === mm.meta.motorId && (!mm.meta.orkManufacturer || sameMaker);
  // Open and the chooser bind an EX ID only when it matches the file's motor.
  // An unconfirmed legacy EX record cannot retain the file's type either.
  const sameExMaker = !!mm.meta?.orkManufacturer && !!exFields?.manufacturer
    && (sameExManufacturer(mm.meta.orkManufacturer, exFields.manufacturer)
      || manufacturerMatches(mm.meta.orkManufacturer, exFields.manufacturer));
  const sameExMotor = ex && mm.meta.orkMotorId !== undefined
    && mm.meta.orkMotorId === mm.meta.motorId && (!displayNamedMotorManufacturer(mm.meta.orkManufacturer) || sameExMaker);
  const keepsDigest = sameMotor || (sameExMotor && isDesignFileMotor((mm.spec as RepairedMotorSpec | undefined)?.exDefinition));
  // <type> uses desktop Motor.Type names. Retain a compatible file value
  // when its identity matches; omit it when neither source knows the type.
  const listed = exFields?.exDelays ? delayOptions({ delays: exFields.exDelays }) : undefined;
  const { delay, auto, fromFlight, unlit } = orkMotorDelay(mm, flownS, context, listed);
  const loadedType = ex ? undefined : mm.meta?.type === 'SU' ? 'single'
    : mm.meta?.type === 'reload' ? 'reload'
    : mm.meta?.type === 'hybrid' ? 'hybrid'
    : undefined;
  // EX's SU default cannot describe its source file's type. Catalogue types
  // are authoritative, including when a legacy record carries a stale type.
  const type = (sameExMotor || (sameMotor && (!loadedType || mm.meta?.orkType === loadedType)) ? mm.meta?.orkType : undefined)
    ?? loadedType;
  const maker = mm.meta?.manufacturer;
  const fileMaker = sameMotor ? mm.meta?.orkManufacturer ?? maker : maker;
  // Use the installed ID that stageMotors compares. The bundle copies this export model before writing XML.
  const nozzleMotorId = mm.meta?.motorId ?? mm.meta?.exMotorId;
  return {
    designation,
    ...(nozzleMotorId ? { nozzleMotorId } : {}),
    ...(mm.meta.statedNozzleExitM === undefined ? {} : { statedNozzleExitM: mm.meta.statedNozzleExitM }),
    ...(ex ? { exMotorSpec: mm.spec } : {}),
    ...(!ex && (mm.spec as RepairedMotorSpec | undefined)?.curveAsFiled === true ? { curveAsFiled: true as const } : {}),
    // The confirmed file identity wins over the display abbreviation — but the
    // thrustcurve abbrevs (AeroTech/Cesaroni/Estes…) are registered desktop
    // alternate names, so a database-picked motor still matches.
    ...(ex ? exFields : { manufacturer: weighed ? manufacturerForWeighing(fileMaker, maker, mm.spec?.designation) : fileMaker }),
    ...((sameMotor || sameExMotor) && mm.meta?.cdx1SourceManufacturer
      ? { cdx1SourceManufacturer: mm.meta.cdx1SourceManufacturer } : {}),
    ...((sameMotor || sameExMotor) && mm.meta?.cdx1SourceEngine
      ? { cdx1SourceEngine: mm.meta.cdx1SourceEngine } : {}),
    ...(type ? { type } : {}),
    ...(keepsDigest && mm.meta?.orkDigest ? { digest: mm.meta.orkDigest } : {}),
    diameter: mm.spec?.diameter ?? 0,
    length: mm.spec?.length ?? 0,
    delay,
    ...(auto ? { autoDelay: true as const } : {}),
    ...(auto ? { autoDelayFrom: fromFlight ? 'flown' : unlit ? 'unlit' : 'provisional' } : {}),
    ignitionEvent: mm.ignition?.event,
    ignitionDelay: mm.ignition?.delay,
    // The weighed pad mass rides out with the motor it was weighed with; the
    // writer lifts it to a rocket-level <measuredpadmass configid> and never
    // puts it inside <motor>. The set key is NOT written — it is rebuilt at
    // open from the file's own set.
    ...(hasPadMass(mm) ? { padMassKg: mm.padMassKg } : {}),
  };
}

function hasPadMass(motor: Pick<MountMotor, 'padMassKg'>): boolean {
  const kg = motor.padMassKg;
  return typeof kg === 'number' && Number.isFinite(kg) && kg > 0;
}

function manufacturerForWeighing(fileMaker: string | undefined, maker: string | undefined, designation?: string): string | undefined {
  return fileMaker && maker && !sameMotorManufacturer(fileMaker, maker, designation) ? maker : fileMaker;
}

/**
 * THE PRIMARY GATE: `padMassKg` deleted from every entry except the primary
 * mount's — in-tree ids only (primaryMountOf), so a record for a mount the
 * tree no longer has can neither win nor lose it. A value orphaned on a
 * record that stopped being primary (a motor loaded on a higher stage) is
 * never applied and must never be written; a configuration whose primary is
 * an unmatched reference writes the reference's value. The writer takes the
 * first value it finds per configuration, so this is what makes it one.
 *
 * ONE EXCEPTION, A TIE: when the primary carries no pad mass, the first mount
 * that ties it (same stage, same rank — mountsTie) and carries one keeps its
 * value. The order a set is handed in decides such a tie, and it is not the
 * file's: importApply attaches a file's pad mass to the first of two such
 * mounts IN THE FILE, and when that mount's motor could not be loaded and the
 * other's could, the working set (loaded motors first) dropped it from Save,
 * share links and the crash file — after the import note had said it was "kept
 * so the file saves unchanged". The same when the file's motor is loaded later
 * and adopts the value behind the other mount's record. Never from a lower
 * stage or rank, and never over the primary's own.
 */
function padMassOnPrimaryOnly(
  motors: Record<string, OrkExportMotor>, tree: RocketTree,
): Record<string, OrkExportMotor> {
  const carries = (m: OrkExportMotor | undefined): boolean => m !== undefined && 'padMassKg' in m;
  const ids = Object.keys(motors);
  const withMass = ids.filter(id => carries(motors[id]));
  if (withMass.length === 0) return motors;
  const selectPrimary = primaryMountSelector(tree);
  const primary = selectPrimary(ids);
  const candidate = selectPrimary(withMass);
  // A weighed candidate can only win against the primary by being first in a tie.
  const keeper = primary !== null && candidate !== null && selectPrimary([candidate, primary]) === candidate
    ? candidate : primary;
  const out = lookupTable<OrkExportMotor>({});
  for (const [id, m] of Object.entries(motors)) {
    if (id !== keeper && 'padMassKg' in m) {
      const { padMassKg: _p, ...rest } = m;
      out[id] = rest;
    } else {
      out[id] = m;
    }
  }
  return out;
}

export interface OrkMotorSetInput {
  /** The motors loaded, keyed by mount id. */
  records: Readonly<Record<string, MountMotor>>;
  /** The motors the file named that nothing could load, keyed by mount id. */
  refs?: Readonly<Record<string, OrkMotorRef>>;
  tree: RocketTree;
  /** A caller that already indexed this revision can reuse its mount ids. */
  mountIds?: ReadonlySet<string>;
  /** Effective ignition overrides for records that have not been resolved. */
  ignitions?: FlightOverrides['ignitions'];
  /** Every configuration's flown Auto delays; this set's are `flown[configKey]`. */
  flown?: FlownAutoDelays;
  /** This set's configuration: its id, or '' for a design with none active. */
  configKey: string;
  exLibrary: ExLibrary;
  /**
   * Which come first in the set, the loaded motors or the references. It
   * decides one thing: which of two mounts in the same stage and rank keeps
   * the weighed pad mass WHEN BOTH CARRY ONE, because primaryMountOf ranks
   * such a tie by the order it is handed. Each caller keeps the order App has
   * always built its set in, so no Save changes (verifier's review of audit
   * 2026-09-30, item 23):
   * - 'records' for the working set, as App.filePrimaryMountId ranks it, so
   *   the value written is the one under the card that shows the field;
   * - 'refs' for a stored configuration, as exportConfigs spread it; a mount
   *   with both writes its loaded motor, in the reference's place.
   * When the primary carries none, the order decides nothing: a tied mount
   * carrying one keeps it whichever order is used (padMassOnPrimaryOnly) —
   * the file's value, which importApply attaches by the file's own order and
   * which sits under no field — until a value typed or cleared on the card
   * supersedes it (padMassReconcile.ts typedPadMass).
   */
  first: 'records' | 'refs';
}

/**
 * One configuration's motors for the writer: its loaded motors, the file's
 * own references on the mounts with nothing loaded, and the weighed pad mass
 * on the primary mount alone.
 */
export function orkMotorSet(input: OrkMotorSetInput): Record<string, OrkExportMotor> {
  const { records, refs, tree, flown, configKey, exLibrary, first } = input;
  const lookupExLibrary = memoizeExLibrary(exLibrary);
  const motors = lookupTable<OrkExportMotor>({});
  // Motors the import could not resolve ride back out VERBATIM on any mount
  // that still has nothing on it. Without this the file the user saved came
  // out with that mount empty: opening it again in desktop OpenRocket showed
  // a configuration with no motor, and the original reference — the
  // manufacturer, the diameter and length, and the <digest> that is
  // desktop's silent-match tier — was gone from their only copy. A mount
  // that HAS a matched motor writes that motor: the user's choice wins (with
  // the references first, it replaces its mount's reference, in its place).
  const mountIds = input.mountIds ?? new Set(motorMounts(tree).map((m) => m.id));
  const addRefs = (): void => {
    for (const [id, ref] of Object.entries(refs ?? {})) {
      if (!Object.hasOwn(motors, id) && mountIds.has(id)) motors[id] = { ...refToExportMotor(ref), unresolvedReference: true };
    }
  };
  if (first === 'refs') addRefs();
  const assigned = Object.entries(records).filter(([id]) => mountIds.has(id));
  const contextOf = mountDelayContexts(tree, assigned, input.ignitions ? { ignitions: input.ignitions } : undefined);
  for (const [id, mm] of assigned) {
    motors[id] = toOrkMotor(mm, flownDelay(flown, configKey, id), lookupExLibrary, false, contextOf(id, mm));
  }
  if (first !== 'refs') addRefs();
  const kept = padMassOnPrimaryOnly(motors, tree);
  // The reader checks every motor in the weighed configuration, even though
  // only one mount carries the mass. Use the loaded maker for any ambiguous
  // file spelling once we know the configuration will actually write a mass.
  if (Object.values(kept).some(hasPadMass)) {
    for (const [id, m] of Object.entries(kept)) {
      if (m.exMotorId || m.unresolvedReference) continue;
      const loaded = own(records, id);
      m.manufacturer = manufacturerForWeighing(m.manufacturer, loaded?.meta?.manufacturer, loaded?.spec?.designation);
    }
  }
  return kept;
}
