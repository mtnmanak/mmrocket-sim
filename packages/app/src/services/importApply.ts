import { noteField, noteText } from './noteField.js';
import { MOTOR_PICKER_LABEL } from './motorPickerLabel.js';
import { motorFitWarnings, refreshFileMotorIds } from './motorFitWarnings.js';
import { lookupTable } from './xmlUtil.js';
import { INITIAL_UNITS, noticeEqual, noticeNumber, type UnitSelection } from '../prefs/units.js';
import { applyStageMass, pruneStageMass } from './stageMassOverrides.js';
import { ownEntry } from './ownEntry.js';
import { knownIgnitionEvent } from './ignitionEvent.js';
import { hasSimulationExtensions } from './orkExtensions.js';
import { restoreConfigLabels } from './motorLabels.js';
import { exToDbEntry, exToMotorSpec, isDesignFileMotor, loadExMotorIdentities, restoreExMotors, type ExMotor } from './exMotors.js';
import { fileCurveNote, fileCurveResolver, type FileMotorCurves } from './fileMotorCurve.js';
import { bundledDigestOwnerLookup, curveAbsenceSource, curveSnapshot, type RepairedMotorSpec } from './thrustcurve.js';
import { launchFieldLabels } from './formatLoss.js';
import type { RocketTree } from '@online-openrocket/engine';
import type { FlightOverrides, FlightTree, MountMotor, SavedConfig } from '../model/design.js';
import { loadoutRefusalEvidence, loadoutRefusalMessage, savedConfigLabel } from '../model/design.js';
import { namedBatchMounts } from './batchLoadout.js';
import { DEFAULT_CONDITIONS, DEFAULT_MAX_FLIGHT_TIME_S, DEFAULT_TIME_STEP_S, flownMaxFlightTimeS, type LaunchConditions } from './launchConditions.js';
import type { NoticeSeverity } from '../components/NoticeBar.js';
import { designFingerprint, type DesignSnapshot } from './dirtyState.js';
import { LEGACY_PAD_MASS_KEY, motorIdentity } from './hardwareMass.js';
import type { Sequencer } from './latestWins.js';
import { throwIfAborted } from './abortSignal.js';
import { matchImportedMotor, resolveDbRow, withMountCount, type MotorMatchDeps, type MotorMatchResult } from './motorMatch.js';
import { listedDmsDelayNote } from './motorDelayPolicy.js';
import { ambiguousMotorManufacturer, getCatalogue, getCatalogueOverlay, manufacturerMatches, sameMotorManufacturer } from './motorDb.js';
import {
  fmtStepS, NEWER_ORK_FORMAT_PREFIX, type MeasuredFigures, type OrkFlightConfig, type OrkImportResult, type OrkMotorRef,
  type OrkTreeImportResult,
} from './orkFile.js';
import { adoptsRefPadMass, padMassSetKey, syncActiveConfig } from './configSync.js';
import { namedMotorManufacturer } from './motorManufacturer.js';
import {
  reconcileAllIncludedMotors, type AttachedMotor, type StatedWeightText,
} from './statedLaunchWeight.js';
import { followNozzle, installedStageMotorKey, stageMotors, type StageMotors } from './nozzleFollow.js';
import { inactiveStageNames, resolveFlightState, sparsify } from './flightState.js';
import { resolveRktStaging, type RktImportResult } from './rocksimFile.js';
import { cdx1StagingGapNote } from './rasaeroFile.js';
import { isStatedGuideNote, rktGuideLengthText, statedGuideNotes } from './statedGuides.js';
import { inactiveStagesDisclosure } from './runConfiguration.js';
import {
  appendNotes, carryFlags, cautionNote, flagNote, groupText, isStringNoteArray, noteFlags, renameNote, tierLines, type ImportNote, type NoteGroup,
} from './importNotes.js';
import type { TreeHistory } from '../hooks/useTreeHistory.js';
import { numOrNull } from '../tree/nodeNum.js';
import { findShroudCandidates, type ShroudCandidate } from '../tree/shroudConvert.js';
import {
  applyStageNozzles, asStageNodes, emptyTree, findNode, motorMounts, mountMotorCount, mountName, mountsIn, normalizeTree,
  primaryMountOf, primaryMountSelector, updateNode,
} from '../tree/treeModel.js';

/**
 * WHAT AN OPEN, A CONFIGURATION SWITCH AND ✕ NEW PUT ON SCREEN — decided here,
 * written by App (audit 2026-09-22, extraction #3).
 *
 * These were ~370 lines inside App.tsx that decided motors, pad-mass keys and
 * nozzles, and two rules were written twice there: the launch merge (once in
 * the `setLaunch` updater, once again for the saved mark) and the pad-mass key
 * (once at import, once for the set on screen). Drift between either pair makes
 * a freshly opened file read as unsaved, or its weighed pad mass read as
 * weighed with a different motor set. Each function below returns a PLAN, and
 * App both applies it and takes the saved mark from that same object — so what
 * is on screen and what is marked as on disk cannot be assembled apart.
 *
 * WHAT IS PURE AND WHAT IS NOT. The planners — `planImport`, `planConfigSwitch`,
 * `planOrkSave`, `importMark`, `starterMotorMayLand` — are pure, and so is
 * `planNewDesign` but for one deliberate effect: it claims the open sequence
 * it is handed, so an Open still in flight cannot land over the new design.
 * The effectful edges are named for what they touch: `resolveImportMotors` is
 * where every await of a file open lives (one catalogue lookup, and possibly a
 * thrustcurve.org fetch, per motor the file names); `openShareLink` runs the
 * share-link path's awaits, claiming its sequence before the first; and
 * `applyImportPlan` / `applyConfigSwitchPlan` write a plan through the setters
 * App hands them.
 */

/**
 * What the design importers hand the shared apply path (file open AND share
 * link). Structural subset of OrkTreeImportResult so importRkt/importCdx1
 * results fit too — a .rkt's `launch` can hold its site and rod length, and a
 * .CDX1's only what RASAero states; the flight-configuration fields are
 * optional.
 */
export type ImportedDesign = Pick<OrkTreeImportResult, 'name' | 'hasRocketName' | 'tree' | 'motors' | 'notes' | 'noteTiers' | 'expand' | 'launch' | 'launchSiteRefused' | 'measured' | 'longitudeCheck' | 'embeddedExMotors'>
  & Partial<Pick<OrkImportResult, 'configs' | 'chosenConfigId' | 'configSources' | 'configNotes' | 'configLaunch' | 'launchForSite' | 'configLabelNotes' | 'storedSimulations' | 'desktopPredictions' | 'newerFormat'>>
  & Pick<RktImportResult, 'rktStaging'>
  // RASAero files carry a Mach-Alt table; the drag panel offers it as a
  // sweep condition so a user can reproduce tunnel-matched Reynolds.
  & {
    /** The file's own rocket name before the file door applies a display-name fallback. */
    fileRocketName?: string;
    /** Bounded, raw curve members from a zipped .ork, released from this object by resolveImportMotors. */
    fileCurves?: FileMotorCurves;
    /** In-memory prepared share import: reuse exact catalogue IDs and curves, never designation-match again. */
    resolvedMotors?: ResolvedImportMotors; machAlt?: [number, number][]; sourceFormat?: 'ork' | 'rkt' | 'cdx1' };

/** One mount's motor in the shape the stated-launch-weight reconcile takes. */
export function attachedOf(spec: MountMotor['spec']): AttachedMotor {
  return {
    designation: spec.designation,
    launchMassKg: spec.masses[0] ?? 0,
    lengthM: spec.length,
    cgXFromFrontM: spec.cgX,
  };
}

/** A whole mount set in that shape — every path that mounts more than one. */
export function attachedSet(motors: Record<string, MountMotor>): Record<string, AttachedMotor> {
  return Object.fromEntries(Object.entries(motors).map(([id, m]) => [id, attachedOf(m.spec)]));
}

/**
 * THE launch-conditions merge for an opened design — ONE rule, where App had
 * two copies (the `setLaunch` updater and the saved mark) that had to be kept in
 * step by hand.
 *
 * Every field the file carried is applied, explicit nulls included (an ISA file
 * sets temperature/pressure to null deliberately), and the panel's fields the
 * file did not mention are kept. timeStepS is the exception to "keep what the
 * file didn't mention": it is a FIDELITY setting belonging to the file, not a
 * site condition the user set. Merging it made it sticky — open a .ork carrying
 * 0.01 and every later design, including .rkt and .CDX1 imports that carry no
 * step at all, silently inherited it and ran several times slower forever. So
 * it is always assigned, and a file without one goes back to the engine default.
 *
 * The geodetic model is the same kind of setting — desktop keeps it beside the
 * time step in its simulation options — and follows the same rule: a file that
 * names no model opens on the default Spherical Earth rather than inheriting
 * the previous design's. That is a .ork with no simulation, which carries no
 * launch conditions at all, a .rkt, which can supply its site and guide length
 * (board row 80), and a .CDX1, whose launch site has no such setting. A .ork that HAS conditions always names one, because its reader
 * writes desktop's own rule for a missing `<geodeticmethod>` (flat).
 */
export function importedLaunch(
  prev: LaunchConditions, fromFile: Partial<LaunchConditions> | undefined,
): LaunchConditions {
  const next = fromFile
    ? { ...prev, ...fromFile, timeStepS: fromFile.timeStepS }
    : { ...prev, timeStepS: undefined };
  if (fromFile && !fromFile.cdx1PressureConversion
    && ('pressureHPa' in fromFile || 'launchAltitudeM' in fromFile)) {
    delete next.cdx1PressureConversion;
  }
  // Older files must open with guide allowance on, even after an off design.
  if (fromFile?.launchGuideAllowance == null) delete next.launchGuideAllowance;
  if (fromFile?.geodeticMethod == null) delete next.geodeticMethod;
  if (fromFile?.maxFlightTimeS == null) delete next.maxFlightTimeS;
  // A file without a profile must not inherit the previous rocket's winds.
  if (!fromFile?.windLevels?.length) {
    delete next.windLevels;
    delete next.windProfileSource;
  }
  return next;
}

/** Describe only fields the merge really keeps, not the fidelity/profile resets. */
export function retainedLaunchNote(
  format: ImportedDesign['sourceFormat'], prev: LaunchConditions, fromFile: Partial<LaunchConditions> | undefined,
  /** The importer has already said which site the file stated and why it was not taken (ImportedDesign.launchSiteRefused). */
  siteRefusedNoted = false,
  launchAbsenceExplained = false,
): string | null {
  if (format !== 'rkt' && format !== 'cdx1' && format !== 'ork') return null;
  const profileReset = prev.windLevels?.length && !fromFile?.windLevels?.length
    ? ' The previous winds aloft were removed; the flight uses the surface wind at every height.' : '';
  const reset = new Set(['timeStepS', 'maxFlightTimeS', 'geodeticMethod', 'launchGuideAllowance']);
  const kept = (Object.keys(launchFieldLabels) as (keyof LaunchConditions)[])
    .filter(k => !reset.has(k) && k in prev && !(fromFile && k in fromFile));
  let message = '';
  if (format === 'rkt') {
    const site = fromFile?.latitudeDeg !== undefined;
    const guide = fromFile?.launchRodLengthM !== undefined;
    if (kept.length && site) {
      const fields = ['latitude', 'longitude', ...(fromFile.launchAltitudeM !== undefined ? ['site altitude'] : []),
        ...(guide ? ['Rod length'] : [])];
      const last = fields.pop()!;
      const took = `${fields.join(', ')} and ${last}`;
      message = `The .rkt supplied ${took}. Launch conditions keep the settings you had for the other surface conditions.`;
    } else if (kept.length && guide) {
      message = 'The .rkt supplied Rod length. Launch conditions keep the settings you had for the other surface conditions, including the launch site.';
    } else if (kept.length && siteRefusedNoted) {
      message = 'Launch conditions keep the settings you had for the surface conditions, including the launch site. Those settings will be used for the next flight.';
    } else if (kept.length) {
      message = (launchAbsenceExplained ? '' : 'The .rkt supplied neither a launch site nor a Rod length. ')
        + 'Launch conditions keep the settings you had for the surface conditions.';
    }
  } else if (format === 'ork') {
    if (!fromFile && kept.length) message = `This .ork carries no simulation launch conditions — the Launch panel keeps the settings you had for ${kept.map(k => launchFieldLabels[k]).join(', ')}. Those settings will be used for the next flight.`;
    else if (kept.length) message = `This .ork carries no ${kept.map(k => launchFieldLabels[k]).join(', ')} — the Launch panel keeps the settings you had for those fields. Those settings will be used for the next flight.`;
  } else if (kept.length) {
    message = `This .CDX1 carries no ${kept.map(k => launchFieldLabels[k]).join(', ')} — the Launch panel keeps the settings you had for those fields.`;
  }
  return (message || profileReset) ? `${message}${profileReset} Check Launch conditions before flying.`.trim() : null;
}

export function configurationImportNotes(config: SavedConfig | undefined): ImportNote[] {
  if (!isStringNoteArray(config?.stageMassNotes)) return [];
  const kinds = isStringNoteArray(config.stageMassNoteKinds) ? config.stageMassNoteKinds : [];
  // Mass and CG entered by hand since then: nothing is computed with default walls any more.
  const computed = Object.entries(config.stageMassOverrides ?? {}).some(([id, own]) => config.stageActiveness?.[id] !== false
    && (own.overrideMass === undefined || own.overrideCGX === undefined));
  return config.stageMassNotes.flatMap((note, index): ImportNote[] => {
    const kind = kinds[index] ?? 'I17.override-not-applied';
    if (kind === 'I17.computed-stage' && !computed) return [];
    return isStatedGuideNote(kind) ? [] : [{ kind, tier: 'caution', text: `At file import: ${noteText(note)}` }];
  });
}

/** Every motor an opened design names, resolved. */
export interface ResolvedImportMotors {
  /** The applied set's references, by mount id. */
  working: Record<string, MotorMatchResult>;
  /**
   * Every OTHER configuration's matches, by configuration id then mount id —
   * `undefined` where nothing matched. The applied configuration is not here:
   * its motors are `working`, reused rather than re-fetched.
   */
  configs: Record<string, Record<string, MountMotor | undefined>>;
  /**
   * The same matches whole — note and reason included — for the configuration
   * planImport opens instead of the reader's pick (see flyablePick), whose
   * unloaded motors then have to be reported the way `working`'s are. Optional
   * so a hand-built resolution in a test need not carry it.
   */
  configResults?: Record<string, Record<string, MotorMatchResult>>;
}

export type ImportMotorLookups = Required<Pick<MotorMatchDeps, 'digestOwners' | 'embeddedMotor'>>;

/**
 * The awaits of an open, and nothing else: every reference the file names,
 * matched in the order the file lists them (the applied set first, then each
 * other configuration). `match` is injectable for tests.
 */
export async function resolveImportMotors(
  imported: ImportedDesign,
  match: (ref: OrkMotorRef, resolveRow: typeof resolveDbRow, lookups: ImportMotorLookups) => Promise<MotorMatchResult> =
    (ref, resolveRow, lookups) => matchImportedMotor(ref, { resolveRow, ...lookups }),
  signal?: AbortSignal,
  { legacyRktDefaults, units }: { legacyRktDefaults?: boolean; units?: UnitSelection } = {},
): Promise<ResolvedImportMotors> {
  let catalogue = getCatalogue();
  let overlay = getCatalogueOverlay();
  const owners = new Map<string, readonly string[]>();
  const digestOwners = bundledDigestOwnerLookup();
  const embedded = new Map<ExMotor, ReturnType<ImportMotorLookups['embeddedMotor']>>();
  const lookups: ImportMotorLookups = { digestOwners, embeddedMotor: (ex, delay) => {
    let prepared = embedded.get(ex);
    if (!prepared) {
      const db = exToDbEntry(ex);
      const spec = exToMotorSpec(ex, delay);
      // Keep the same captured definition. The delay and outer spec belong to each mount.
      Object.freeze(spec.times);
      Object.freeze(spec.thrusts);
      Object.freeze(spec.masses);
      const definition = spec.exDefinition!;
      definition.samples.forEach(Object.freeze);
      Object.freeze(definition.samples);
      if (definition.sampleMassesKg) Object.freeze(definition.sampleMassesKg);
      if (definition.flightSnapshot) {
        Object.freeze(definition.flightSnapshot.times);
        Object.freeze(definition.flightSnapshot.thrusts);
        Object.freeze(definition.flightSnapshot.masses);
        Object.freeze(definition.flightSnapshot);
      }
      Object.freeze(definition);
      prepared = { db, spec };
      embedded.set(ex, prepared);
    }
    return { db: prepared.db, spec: { ...prepared.spec, ejectionDelay: delay } };
  } };
  const rows = new WeakMap<ReturnType<typeof getCatalogue>, Map<string, ReturnType<typeof resolveDbRow>>>();
  const resolveRow: typeof resolveDbRow = (ref, deps = {}, digestOwners = []) => {
    if (deps.findDb) return resolveDbRow(ref, deps, digestOwners);
    const catalogue = deps.catalogue ?? getCatalogue();
    let matches = rows.get(catalogue);
    if (!matches) rows.set(catalogue, matches = new Map());
    const context = ref.matchContext;
    // Everything resolveDbRow reads; it knows a digest only by its owners.
    // Only the catalogue decision is shared. The curve, delay, ignition and
    // saved or displayed evidence are still handled for each reference.
    const key = JSON.stringify([ref.designation, ref.manufacturer, String(ref.diameter), String(ref.length),
      digestOwners, context?.source, String(context?.mountBoreMm), String(context?.explicitDelay),
      context?.physical, context?.foldedPhysical, context?.rasaeroCase, deps.legacyRktDefaults ?? false, deps.units ?? INITIAL_UNITS]);
    let resolution = matches.get(key);
    if (!resolution) {
      resolution = resolveDbRow(ref, { ...deps, catalogue }, digestOwners);
      matches.set(key, resolution);
    }
    return resolution;
  };
  const row = (ref: OrkMotorRef) => {
    const resolved = resolveRow(ref, { legacyRktDefaults }, ref.digest ? owners.get(ref.digest) : undefined);
    const motorId = resolved.dbMatch?.motorId;
    const overlay = getCatalogueOverlay();
    return {
      match: JSON.stringify([resolved, motorId && curveSnapshot(motorId, overlay)?.curves.sha256]),
      absence: motorId ? curveAbsenceSource(overlay) : undefined,
    };
  };
  const withFileCurve = fileCurveResolver(imported.fileCurves, units);
  delete imported.fileCurves;
  const matches: { ref: OrkMotorRef; before: ReturnType<typeof row> | undefined; apply: (result: MotorMatchResult) => void; result?: MotorMatchResult }[] = [];
  const applyMatch = async (entry: typeof matches[number]) => {
    const { ref, apply } = entry;
    throwIfAborted(signal);
    const result = await withFileCurve(ref, async () => {
      const matched = await match(ref, resolveRow, lookups);
      throwIfAborted(signal);
      return matched;
    }, entry.result);
    throwIfAborted(signal);
    apply(result);
    entry.result = result;
  };
  const resolve = async (ref: OrkMotorRef, apply: (result: MotorMatchResult) => void) => {
    throwIfAborted(signal);
    if (ref.exMotorId === undefined && ref.digest && !owners.has(ref.digest)) owners.set(ref.digest, await digestOwners(ref.digest));
    const before = ref.exMotorId === undefined ? row(ref) : undefined;
    const entry = { ref, before, apply };
    await applyMatch(entry);
    if (ref.exMotorId === undefined) matches.push(entry);
  };
  const working: Record<string, MotorMatchResult> = lookupTable({});
  for (const [nodeId, ref] of Object.entries(imported.motors)) {
    await resolve(ref, result => { working[nodeId] = result; });
  }
  const chosenId = imported.chosenConfigId ?? null;
  const configs: Record<string, Record<string, MountMotor | undefined>> = lookupTable({});
  const configResults: Record<string, Record<string, MotorMatchResult>> = lookupTable({});
  for (const cfg of imported.configs ?? []) {
    if (cfg.id === chosenId) continue;
    const matched: Record<string, MountMotor | undefined> = lookupTable({});
    const results: Record<string, MotorMatchResult> = lookupTable({});
    for (const [nodeId, ref] of Object.entries(cfg.motors)) {
      await resolve(ref, result => { results[nodeId] = result; matched[nodeId] = result.motor; });
    }
    configs[cfg.id] = matched;
    configResults[cfg.id] = results;
  }
  // A later mount's await can leave an earlier match on the pre-check row or curve publication.
  // Revisit changed resolutions across the whole open, with bounded retries.
  for (let pass = 0; pass < 2 && (getCatalogue() !== catalogue || getCatalogueOverlay() !== overlay); pass++) {
    catalogue = getCatalogue();
    overlay = getCatalogueOverlay();
    for (const entry of matches) {
      const now = row(entry.ref);
      if (now.match === entry.before?.match
        && (entry.result?.missing !== 'curve' || now.absence === entry.before?.absence)) continue;
      entry.before = now;
      await applyMatch(entry);
    }
  }
  return { working, configs, configResults };
}

/** The configuration planImport opens in place of the reader's pick, and why. */
interface FlyablePick {
  cfg: OrkFlightConfig;
  /** Its references' matches, in `working`'s shape. */
  matches: Record<string, MotorMatchResult>;
  /** The warning that names the simulation passed over and the motor it lacks. */
  skipNote: string;
}

/**
 * WHICH CONFIGURATION AN OPEN SHOWS, once the catalogue has been asked (seam
 * review of audit 2026-09-22 — the one outcome regression on real designs).
 *
 * The .rkt reader makes each stored simulation a configuration and opens the
 * first that motors the launch stage, but it cannot see the catalogue. 31 real
 * designs — seven of them the owner's: Level2-PELTZER.rkt, 4in WM Extreme.rkt,
 * Wildman_2stage.rkt … — flew on open at v0.137, when the last engine set in
 * the file won each mount, and afterwards opened on a first simulation whose
 * motor is not in the database (Level2-PELTZER's J240-RL): no motor loaded, no
 * primary mount, Launch unavailable, and a note sending the user to Browse
 * motor database while six of its seven configurations fly. Swept offline over
 * the 593 multi-configuration .rkt files in the owner's RockSim corpus and the
 * tester uploads, 36 opened that way; with this all 36 open on one that can
 * leave the pad, and the 6 still opening with no motor have none that could.
 * (Level2-PELTZER's J240-RL and Wildman_2stage's L1030-RL are Cesaroni motors
 * named by propellant code, which the matcher reads since audit 2026-09-23:
 * those files open their first simulation again, and fly it.)
 *
 * So: when the reader's pick puts nothing loadable on the stage that lifts off
 * (its own lowest motorised stage) and another configuration does, open the
 * first such — one that motors the tree's bottom stage before one that only
 * motors a stage above it, the reader's own preference. Only where the READER
 * chose (`configSources`): a .ork names its default configuration itself, and
 * that is its author's choice, kept even when it cannot fly. A reader's pick
 * with no motors, or with nothing better to go to, is kept as it was.
 *
 * The .rkt reader's sentence for a configuration that motors only an upper
 * stage (its openedNoteFor) says no simulation that motors the bottom stage has
 * a motor there that loads — true only because of the preference above. Keep
 * the two together.
 */
function flyablePick(imported: ImportedDesign, resolved: ResolvedImportMotors): FlyablePick | null {
  const sources = imported.configSources;
  const configs = imported.configs ?? [];
  const chosen = configs.find((c) => c.id === imported.chosenConfigId);
  if (!sources || !chosen || configs.length < 2) return null;
  const stageOf = new Map<string, number>();
  asStageNodes(imported.tree).forEach((s, i) => {
    for (const m of mountsIn(s.children ?? [])) if (m.id) stageOf.set(m.id, i);
  });
  const bottom = asStageNodes(imported.tree).length - 1;
  const loaded = (c: OrkFlightConfig, id: string): boolean =>
    c === chosen ? !!ownEntry(resolved.working, id)?.motor : !!ownEntry(ownEntry(resolved.configs, c.id), id);
  /** The mounts that light first: the configuration's lowest motorised stage. */
  const liftoff = (c: OrkFlightConfig): string[] => {
    const ids = Object.keys(c.motors).filter((id) => stageOf.has(id));
    if (ids.length === 0) return [];
    const lowest = Math.max(...ids.map((id) => stageOf.get(id)!));
    return ids.filter((id) => stageOf.get(id) === lowest);
  };
  const flies = (c: OrkFlightConfig): boolean => liftoff(c).some((id) => loaded(c, id));
  const own = liftoff(chosen);
  if (own.length === 0 || flies(chosen)) return null;
  const candidates = configs.filter((c) => c !== chosen && flies(c));
  const cfg = candidates.find((c) => liftoff(c).some((id) => stageOf.get(id) === bottom)) ?? candidates[0];
  if (!cfg) return null;
  const results = resolved.configResults?.[cfg.id] ?? {};
  const matches: Record<string, MotorMatchResult> = lookupTable({});
  for (const [id, ref] of Object.entries(cfg.motors)) {
    const motor = ownEntry(ownEntry(resolved.configs, cfg.id), id);
    matches[id] = ownEntry(results, id) ?? { ...(motor ? { motor } : {}), note: motor ? '' : `Motor “${noteField(ref.designation)}” could not be loaded.` };
  }
  // Why the reader's pick was passed over, per motor, in the matcher's own
  // terms but WITHOUT its advice: "pick one via Browse motor database" is the
  // wrong fix when another configuration of the same file flies.
  const why = own.map((id) => {
    const d = noteField(chosen.motors[id]!.designation);
    const missing = ownEntry(resolved.working, id)?.missing;
    return missing === 'database' ? `${d} matched no motor in the motor database`
      : missing === 'quarantined' ? `${d} has a withheld thrust curve that contains another motor's data`
        : missing === 'curve' ? `${d} is in the motor database but has no thrust curve`
          : `${d} could not be loaded`;
  });
  const skipNote = `${noteText(ownEntry(sources, chosen.id) ?? 'The first simulation')} was not opened: `
    + `${[...new Set(why)].join('; ')}, so it could not leave the pad.`;
  return { cfg, matches, skipNote };
}

/**
 * The reader's notes with one configuration's (`configNotes`) swapped for
 * another's, at the place the first one's stood — the rest keep their order.
 */
function swapConfigNotes(
  notes: readonly string[], configNotes: Record<string, string[]> | undefined,
  from: string, to: string, lead: string,
): string[] {
  const out = [...notes];
  let at = -1;
  for (const n of ownEntry(configNotes, from) ?? []) {
    const i = out.indexOf(n);
    if (i < 0) continue;
    if (at < 0 || i < at) at = i;
    out.splice(i, 1);
  }
  out.splice(at < 0 ? out.length : at, 0, lead, ...(ownEntry(configNotes, to) ?? []));
  return out;
}

/** Apply-time nozzle and stage mass/CG state. Flight layers stay off the tree. */
export function configOntoTree(
  tree: RocketTree,
  cfg: Pick<SavedConfig, 'deployments' | 'separations' | 'nozzles' | 'stageMassOverrides'>,
): RocketTree {
  // audit 2026-10-11, FC-4: these two families retain Apply-time semantics.
  // Recovery, separation and ignition are resolved for flight, never baked here.
  const next = applyStageMass(tree, cfg.stageMassOverrides);
  return cfg.nozzles ? applyStageNozzles(next, cfg.nozzles) : next;
}

/** Apply the stored stage settings and reconcile them with the loadout that comes with them. */
export function reconcileConfigTree(
  tree: RocketTree, cfg: SavedConfig, text: StatedWeightText, previousLoadout?: ReadonlyMap<string, string>,
) {
  const spent = reconcileAllIncludedMotors(configOntoTree(tree, cfg), attachedSet(cfg.motors), text);
  const stated = cfg.nozzles ?? {};
  if (!previousLoadout && Object.keys(stated).length === 0) return { ...spent, nozzleStated: [] };
  const effective = resolveFlightState(spent.tree, [cfg], cfg.id, {}, cfg.motors);
  const mountIds = new Set(motorMounts(effective.tree).map(m => m.id));
  const loadout = stageMotors(effective.tree, Object.entries(effective.mountMotors).filter(([id]) => mountIds.has(id)));
  const nozzleStated = loadout.filter(stage => Object.hasOwn(stated, stage.stageId));
  // Apply seeds the stated stages and lets the editor's follow effect issue its
  // notices. The inactive-row projection needs only the settled tree: either
  // result of the published-exit lookup clears an old manual exit to automatic.
  if (!previousLoadout) return { ...spent, nozzleStated };
  const clears = lookupTable<null>({});
  for (const stage of loadout) {
    const id = stage.stageId;
    const previous = previousLoadout.get(id);
    if (!previous || Object.hasOwn(stated, id) || previous === installedStageMotorKey(stage)) continue;
    const node = findNode(spent.tree, id);
    if (node && followNozzle({ hadMotorsBefore: true, previousLabel: '',
      currentValueM: numOrNull(node, 'nozzleExitDiameter'), publishedM: null }).kind !== 'none') {
      clears[id] = null;
    }
  }
  return { ...spent, tree: Object.keys(clears).length ? applyStageNozzles(spent.tree, clears) : spent.tree, nozzleStated };
}

/**
 * The sentences for motors a file did not confirm (MotorMatchResult.openNote),
 * each once however many mounts carry its motor, with the count: a cluster built
 * as separate mounts carries one motor each, and PELTZER_Swarm_JR.rkt's twelve
 * F32 mounts said the same three sentences twelve times (second review of audit
 * 2026-09-23 — the rule the .rkt reader's own sentinel notes follow). In the
 * order the mounts first say them.
 */
export function unconfirmedNotes(perMount: readonly (string | undefined)[]): string[] {
  // Each line in a motor's openNote gets its own count across the mounts.
  const counts = new Map<string, number>();
  for (const n of perMount) {
    if (n) for (const line of n.split('\n')) if (line) counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return [...counts].map(([n, mounts]) => withMountCount(n, mounts));
}

/** The codes that motorOpenCautions gives: App retires these lines when an answered motor question replaces them. */
export const isMotorOpenCaution = (kind: string | undefined): boolean =>
  kind === 'I12.motor-unconfirmed' || kind === 'I11.motor-nozzle-exit-too-wide';

export function motorOpenCautions(perMount: readonly (string | undefined)[]): ImportNote[] {
  // Match the sentence carried by saved motors, including a mount count. File-curve cautions are separate lines.
  const wideExit = /^Motor \u201c[^\u201d]*\u201d(?: \(\d+ mounts\))?: the file states a [\d.e+-]+ mm nozzle exit, but the case is [\d.e+-]+ mm wide\. The app ignored this exit\./;
  return unconfirmedNotes(perMount).map(text => ({
    kind: wideExit.test(text) ? 'I11.motor-nozzle-exit-too-wide' : 'I12.motor-unconfirmed',
    tier: 'caution',
    text,
  }));
}

/** What the file says about a motor's delay, told of the delay that flies: gone once the user sets another. */
export const isFileDelayNote = (kind: string | undefined): boolean => kind === 'I12.unsold-delay' || kind === 'I12.listed-custom-delay';
export function appliedFileDelayNotes(motors: readonly MountMotor[]): ImportNote[] {
  const unsold = unconfirmedNotes(motors.map(({ fileUnsoldDelay, meta, spec }) => {
    if (fileUnsoldDelay === undefined || !Number.isFinite(fileUnsoldDelay) || meta.autoDelay || spec.ejectionDelay !== 0) return undefined;
    return `Motor “${noteField(meta.manufacturer ?? '')} ${noteField(meta.delayPolicyMotor?.designation ?? spec.designation)}”: the file names a ${noticeNumber(fileUnsoldDelay)} s delay, which is not sold for this motor. `
      + 'The app uses 0 s, so the ejection charge fires at burnout. Check the delay before flying.';
  })).map((text): ImportNote => ({ kind: 'I12.unsold-delay', tier: 'caution', text }));
  return [...unsold, ...unconfirmedNotes(motors.map(({ fileCustomDelay, meta, spec }) => {
    const row = meta.delayPolicyMotor;
    if (fileCustomDelay === undefined || meta.autoDelay || fileCustomDelay !== spec.ejectionDelay || !row) return undefined;
    const delay = listedDmsDelayNote(row, fileCustomDelay);
    return delay && `Motor “${noteField(meta.manufacturer ?? '')} ${noteField(row.designation)}”: the file states ${delay}`;
  })).map((text): ImportNote => ({ kind: 'I12.listed-custom-delay', tier: 'information', text }))];
}

/** What App writes for an opened design, and the mark it takes over it. */
export interface ImportPlan {
  embeddedExMotors?: ExMotor[];
  longitudeCheck?: OrkTreeImportResult['longitudeCheck'];
  /**
   * Exactly the state App writes, in the shape the saved mark hashes — the
   * mark is `designFingerprint(snapshot)` and nothing else.
   */
  snapshot: DesignSnapshot;
  /** The working set's unresolved references (see SavedConfig.unmatchedRefs). */
  unmatchedRefs: Record<string, OrkMotorRef>;
  machAlt: [number, number][] | undefined;
  /**
   * The import note, and whether it reads as a warning. `group` is the same
   * note as the bar draws it — "Loaded …" as its heading, every other line with
   * the tier its producer set (D7 §4); `text` is the whole of it, as before.
   */
  note: { text: string; severity: NoticeSeverity; expand?: boolean; group: NoteGroup };
  /** Hand-rolled camera shrouds to offer the native fairing for. */
  shrouds: ShroudCandidate[];
}

/** Apply RockSim-derived tuples to fresh motor/reference maps and the sparse config layer. */
export function applyRktIgnitions(tree: FlightTree, derived: NonNullable<SavedConfig['ignitions']>,
  motors: Record<string, MountMotor>, unmatchedRefs?: Record<string, OrkMotorRef>, overrides?: SavedConfig['ignitions'],
): NonNullable<SavedConfig['ignitions']> {
  const ignitions = lookupTable({ ...overrides });
  for (const [id, ignition] of Object.entries(derived)) {
    const fallback = ownEntry(tree.ignitionDefaults, id);
    if (!fallback || sparsify(fallback, ignition)) ignitions[id] = ignition;
    else delete ignitions[id];
    const motor = ownEntry(motors, id);
    if (motor) motors[id] = { ...motor, ignition };
    const ref = ownEntry(unmatchedRefs, id);
    if (ref && unmatchedRefs) unmatchedRefs[id] = { ...ref, ignitionEvent: ignition.event, ignitionDelay: ignition.delay };
  }
  return ignitions;
}

/**
 * Everything an open decides once its motors are resolved. `launch` is the
 * panel's conditions as they stand AFTER the last await (App's launch mirror),
 * so a wind typed while the file was opening is kept and the mark agrees with
 * it (audit 2026-09-22).
 */
export function planImport(
  imported: ImportedDesign,
  resolved: ResolvedImportMotors,
  ctx: { launch: LaunchConditions; text: StatedWeightText; units?: UnitSelection; headless?: boolean; hostSetsMaxFlightTime?: boolean; minTimeStepS?: number;
    mountName?: (name: string) => string; boundNumberedMountName?: (name: string) => string },
): ImportPlan {
  const massText = ctx.text.mass;
  // The configuration to show: the reader's, unless it cannot leave the pad
  // and another can (flyablePick). Everything below reads these three — the
  // working set's references, their matches and the reader's notes — so a
  // re-pick opens the design exactly as if the reader had chosen it.
  const pick = flyablePick(imported, resolved);
  const pickedLaunch = pick && ownEntry(imported.configLaunch, pick.cfg.id);
  if (pickedLaunch) imported = { ...imported, launch: pickedLaunch.launch,
    launchSiteRefused: pickedLaunch.launchSiteRefused, longitudeCheck: pickedLaunch.longitudeCheck };
  const openRefs = pick ? pick.cfg.motors : imported.motors;
  const openMatches = pick ? pick.matches : resolved.working;
  const readerNotes = pick
    ? swapConfigNotes(imported.notes, imported.configNotes, imported.chosenConfigId!, pick.cfg.id, pick.skipNote)
    : imported.notes;
  const notes: string[] = [`Loaded “${noteField(imported.name)}”.`, ...readerNotes];
  // The readers' own records (services/importNotes.ts), and the re-pick's
  // lead: the configuration the reader chose cannot leave the pad, so
  // another was opened — a source choice not followed (D7 I12).
  const openedConfigId = pick?.cfg.id ?? imported.chosenConfigId;
  carryFlags(notes, (imported.noteTiers ?? []).filter(line =>
    line.pluggedMotor?.configId === undefined || line.pluggedMotor.configId === openedConfigId));
  if (!pickedLaunch && imported.launchForSite) imported = {
    ...imported, launch: { ...imported.launch, ...imported.launchForSite(ctx.launch.launchAltitudeM, notes) },
  };
  // After launchForSite: a RASAero file without a site altitude gets its pad pressure at the altitude that stays.
  const appliedLaunch = importedLaunch(ctx.launch, imported.launch);
  if (imported.newerFormat) carryFlags(notes, readerNotes.filter(n => n.startsWith(NEWER_ORK_FORMAT_PREFIX))
    .map(text => ({ kind: 'note', tier: 'caution', text })));
  if (pick) carryFlags(notes, [{ kind: 'I12.reader-pick-skipped', tier: 'caution', text: pick.skipNote }]);
  const parsedRkt = imported.sourceFormat === 'rkt' && !!imported.configLaunch;
  const rktSummary = parsedRkt ? tierLines(readerNotes, imported.noteTiers).find(line => line.kind === 'I24.rkt-launch') : undefined;
  let keptLaunch = ctx.headless ? null : retainedLaunchNote(imported.sourceFormat ?? 'ork', ctx.launch,
    imported.launch, imported.launchSiteRefused === true, !!rktSummary);
  if (!ctx.headless && rktSummary && !imported.launch) {
    const index = notes.indexOf(rktSummary.text);
    notes.splice(index, 1);
    cautionNote(notes, 'I24.launch-retained', keptLaunch === null ? rktSummary.text : `${rktSummary.text} ${keptLaunch}`);
    keptLaunch = null;
  }
  if (ctx.headless && parsedRkt && imported.launch?.launchRodLengthM === undefined
    && (rktSummary || tierLines(readerNotes, imported.noteTiers).some(line => line.kind === 'I24.guide-length'))) {
    const rod = rktGuideLengthText(appliedLaunch.launchRodLengthM, ctx.units?.length);
    const setting = appliedLaunch.launchRodLengthM === DEFAULT_CONDITIONS.launchRodLengthM
      ? `The app flies its default Rod length of ${rod}.` : `The app flies with a Rod length of ${rod}.`;
    if (rktSummary) notes.splice(notes.indexOf(rktSummary.text), 1);
    flagNote(notes, { kind: 'I24.rkt-launch', tier: 'information', text: rktSummary ? `${rktSummary.text} ${setting}` : setting });
  }
  // Load EVERY mount's motor (staged/multi-mount files included).
  //
  // Only motor PROBLEMS go in the note. The successful "Motor: C6-5 (matched
  // built-in)." sentences used to go here too, and they were the note's worst
  // habit: nothing in the motor path rewrites this note, so after the user
  // loaded a different motor the box still named the old one — reported from
  // the beta by Big Dog, and true of every motor change, not just his. The
  // vitals strip and the Motors tab both show the loaded motor live, so the
  // note has no business restating it. What it IS still the only source of is
  // a motor that could not be matched or downloaded — and, since the review of
  // audit 2026-09-23, one that loaded without the file confirming it.
  const nextMotors: Record<string, MountMotor> = lookupTable({});
  // The refs nothing resolved, kept whole so Save writes them back verbatim
  // instead of dropping the mount — see SavedConfig.unmatchedRefs.
  const nextUnmatchedRefs: Record<string, OrkMotorRef> = lookupTable({});
  const openNotes: (string | undefined)[] = [];
  const infoNotes: (string | undefined)[] = [];
  for (const [nodeId, ref] of Object.entries(openRefs)) {
    const { motor: mm, note, openNote, infoNote } = ownEntry(openMatches, nodeId) ?? { note: '' };
    // The note rides the motor (MountMotor.openNote), so a switch back to this
    // configuration says it again.
    if (mm) nextMotors[nodeId] = openNote && mm.openNote !== openNote ? { ...mm, openNote } : mm;
    else nextUnmatchedRefs[nodeId] = ref;
    // A motor that did not load: the flight lacks a source input (D7 I12).
    if (!mm) cautionNote(notes, 'I12.motor-not-loaded', note);
    // A motor that loaded is reported only when the file did not confirm it —
    // another maker's than it names, one of several equal matches, an
    // out-of-production guess — in a sentence about the match, not the mount
    // (MotorMatchResult.openNote), so it cannot go stale the way the retired
    // "Motor: … loaded" line did.
    else { openNotes.push(openNote); infoNotes.push(infoNote); }
  }
  // Loaded but not what the file confirmed — substituted (D7 I12).
  const unconfirmed = motorOpenCautions(openNotes);
  for (const line of unconfirmed) flagNote(notes, line);
  // Stage B: every configuration in the file becomes a ready-to-apply
  // preset, matched in the same pass. Only the APPLIED config's notes
  // surface — a preset's failures are reported if/when it is applied.
  const chosenId = pick?.cfg.id ?? imported.chosenConfigId ?? null;
  // Normalised BEFORE the configuration loop (it keeps ids): the pad-mass
  // attach below needs the tree's stage order and cluster counts. A re-pick
  // applies only nozzle and mass state; flight layers remain independent.
  // `let`, because the stated-launch-weight reconcile below may rewrite a
  // stage's overrides once the applied configuration's motors are known.
  const noteCountBeforeRepair = notes.length;
  let importedTree: FlightTree = normalizeTree(imported.tree, notes, { units: ctx.units });
  const treeRepaired = notes.length > noteCountBeforeRepair;
  if (pick) importedTree = configOntoTree(importedTree, pick.cfg);
  const workingIgnitions: NonNullable<FlightOverrides['ignitions']> = lookupTable({});
  if (chosenId === null && (imported.sourceFormat ?? 'ork') === 'ork') {
    for (const [id, ref] of Object.entries(openRefs)) {
      const own = ownEntry(importedTree.ignitionDefaults, id);
      const event = knownIgnitionEvent(ref.ignitionEvent);
      if (!own || !event) continue;
      const captured = sparsify(own, { event, delay: ref.ignitionDelay ?? 0 });
      if (captured) workingIgnitions[id] = captured;
    }
  }
  const nextConfigs: SavedConfig[] = [];
  let selectPrimary: ReturnType<typeof primaryMountSelector> | undefined;
  const countMounts = (tree: RocketTree) => {
    const counts = new Map<string, number>();
    return (id: string) => {
      let count = counts.get(id);
      if (count === undefined) counts.set(id, count = mountMotorCount(tree, id));
      return count;
    };
  };
  const normalizedCount = countMounts(importedTree);
  const sourceCount = countMounts(imported.tree);
  let padMassTrouble = false;
  // A weighing lost from ANY configuration is a Caution the receipt must show
  // as a warning (W2E S7c-b8); only the selected one is motor trouble.
  let padMassDropped = false;
  let stagingTrouble = false;
  for (const cfg of imported.configs ?? []) {
    const cfgMotors: Record<string, MountMotor> = lookupTable({});
    const unmatched: string[] = [];
    const motorLoadNotes: Record<string, string> = lookupTable({});
    const cfgUnmatchedRefs: Record<string, OrkMotorRef> = lookupTable({});
    const padMassKg = cfg.padMassKg;
    // The .ork reader keeps only a finite, positive weighing.
    const validPadMass = typeof padMassKg === 'number' && Number.isFinite(padMassKg) && padMassKg > 0;
    let weighingMismatch: string | undefined;
    for (const [nodeId, ref] of Object.entries(cfg.motors)) {
      // The applied config's motors were matched (and reported) above —
      // reused rather than re-fetching the same thrust curves; the reader's
      // pick, when planImport opened another, from `working`.
      const mm = cfg.id === chosenId ? nextMotors[nodeId]
        : cfg.id === imported.chosenConfigId ? ownEntry(resolved.working, nodeId)?.motor
          : ownEntry(ownEntry(resolved.configs, cfg.id), nodeId);
      const result = cfg.id === chosenId ? ownEntry(openMatches, nodeId)
        : cfg.id === imported.chosenConfigId ? ownEntry(resolved.working, nodeId)
        : ownEntry(ownEntry(resolved.configResults, cfg.id), nodeId);
      if (mm) {
        cfgMotors[nodeId] = mm;
        // The matcher has already settled the designation (spelling variants, a
        // digest) and the case size (a missing dimension), so on Open the weighing
        // asks one more question only: is this the maker (or EX motor) the file
        // named? The old writer's `custom` sentinel and an empty maker name none:
        // such a weighing is kept, as in v0.231.
        const maker = mm.meta.manufacturer;
        // A file EX id must be the loaded one. A file without one can match a motor in
        // the local EX library: such a motor loads with the maker 'EX', and its real maker
        // is in the definition it loaded with (the library record only as a fallback, the
        // order Save uses), compared with the matcher's maker test.
        const exMaker = validPadMass && ref.exMotorId === undefined && mm.meta.exMotorId !== undefined
          ? (mm.spec as RepairedMotorSpec).exDefinition?.realManufacturer
            ?? loadExMotorIdentities().find(ex => ex.motorId === mm.meta.exMotorId)?.realManufacturer
          : undefined;
        const otherMotor = ref.exMotorId !== undefined
          ? !ref.exMotorId.trim() || ref.exMotorId !== mm.meta.exMotorId
          : mm.meta.exMotorId !== undefined
            // The matcher took this library motor on an exact maker name (any script);
            // the looser catalogue test covers abbreviations.
            ? exMaker !== undefined && exMaker.trim().toLowerCase() !== ref.manufacturer?.trim().toLowerCase()
              && !manufacturerMatches(ref.manufacturer, exMaker)
            : !!maker && !sameMotorManufacturer(ref.manufacturer, maker, mm.spec.designation);
        if (validPadMass && weighingMismatch === undefined && namedMotorManufacturer(ref.manufacturer) !== null && otherMotor) {
          const namedMaker = noteField(ref.manufacturer);
          // "Ambiguous maker" only when the maker is the one thing that fails the check.
          weighingMismatch = !ref.exMotorId && !mm.meta.exMotorId && maker
            && manufacturerMatches(ref.manufacturer, maker, mm.spec.designation) && ambiguousMotorManufacturer(ref.manufacturer)
            // A size the file left out cannot conflict: compare with the loaded motor's.
            && adoptsRefPadMass({ ...ref, manufacturer: maker, padMassKg,
              diameter: ref.diameter > 0 ? ref.diameter : mm.spec.diameter,
              length: ref.length > 0 ? ref.length : mm.spec.length }, mm) !== undefined
            ? `the file’s maker name “${namedMaker}” can mean more than one manufacturer`
            : `a different motor loaded for ${namedMaker} ${noteField(ref.designation)}`;
        }
      }
      else {
        unmatched.push(ref.designation); cfgUnmatchedRefs[nodeId] = ref;
        if (result?.note) motorLoadNotes[nodeId] = result.note;
      }
    }
    // The configuration's weighed pad mass (<measuredpadmass configid>)
    // attached to its PRIMARY mount — the topmost-stage mount among ALL of
    // the file's references for it, matched or not, so a configuration whose
    // sustainer could not be loaded keeps the value on that reference (Save
    // writes it back unchanged) rather than applying it under the booster.
    // The key is the configuration's own set, an unmatched reference
    // contributing the `unmatched:<designation>` sentinel and every mount its
    // motor count, so a set the file only half-loaded is never applied
    // against a partial catalogue sum. The v0.116 attribute-less form is
    // keyed 'legacy' and checked by the reconcile effect. Immutable spreads:
    // the chosen configuration shares its records with `nextMotors`, so the
    // object is replaced in both places, never mutated. Any configuration
    // without a primary loses the value and is named in the open receipt.
    if (validPadMass) {
      selectPrimary ??= primaryMountSelector(importedTree);
      const primary = selectPrimary(Object.keys(cfg.motors));
      if (weighingMismatch) {
        if (cfg.id === chosenId) padMassTrouble = true;
        padMassDropped = true;
        cautionNote(notes, 'I16.pad-mass-dropped', `This file's weighed pad mass (${massText(padMassKg)}) was not kept for configuration`
          + ` “${noteField(cfg.name || cfg.id)}” because ${weighingMismatch}. `
          + 'Re-weigh with the loaded motors before relying on launch mass, center of gravity or stability.');
      } else if (!primary) {
        if (cfg.id === chosenId) padMassTrouble = true;
        padMassDropped = true;
        cautionNote(notes, 'I16.pad-mass-dropped', `This file's weighed pad mass (${massText(padMassKg)}) has no motor to attach to in configuration`
          + ` “${noteField(cfg.name || cfg.id)}” and was not kept — re-enter it under the motor you weigh with.`);
      } else {
        // THE key rule (configSync.padMassSetKey) — the one the set on screen
        // is keyed by too, or an imported pad mass would read 'stale-set' the
        // moment it is opened (on any design whose mount sits inside a pod
        // set, before the two copies were made one).
        const key = cfg.padMassLegacy ? LEGACY_PAD_MASS_KEY : padMassSetKey(importedTree, cfgMotors, cfgUnmatchedRefs, normalizedCount);
        if (cfgMotors[primary]) {
          cfgMotors[primary] = { ...cfgMotors[primary], padMassKg, padMassWeighedWith: key };
        } else if (cfgUnmatchedRefs[primary]) {
          const ref = cfgUnmatchedRefs[primary];
          cfgUnmatchedRefs[primary] = { ...ref, padMassKg };
          if (cfg.id === chosenId) {
            padMassTrouble = true;
            const named = namedBatchMounts(motorMounts(importedTree).map(m => ({ id: m.id!, mountName: mountName(m) })),
              ctx.mountName, ctx.boundNumberedMountName)
              .find(m => m.id === primary)?.mountName ?? mountName(findNode(importedTree, primary));
            cautionNote(notes, 'I16.pad-mass-inactive', `The file's weighed pad mass (${massText(padMassKg)}) belongs to the motor on “${noteField(named)}”`
              + ` (${noteField(ref.designation)}), which could not be loaded. It is kept so the file saves unchanged,`
              + ' and nothing is carried until that motor is loaded — or re-weigh with the motors you have in.');
          }
        }
        if (cfg.id === chosenId) {
          if (cfgMotors[primary]) nextMotors[primary] = cfgMotors[primary];
          if (cfgUnmatchedRefs[primary]) nextUnmatchedRefs[primary] = cfgUnmatchedRefs[primary];
        }
      }
    }
    const staged = imported.rktStaging && resolveRktStaging(imported.rktStaging, importedTree, cfg, cfgMotors);
    let ignitions = cfg.ignitions;
    if (staged) {
      ignitions = applyRktIgnitions(importedTree, staged.ignitions, cfgMotors, cfgUnmatchedRefs, ignitions);
      if (cfg.id === chosenId) {
        Object.assign(nextMotors, cfgMotors);
        Object.assign(nextUnmatchedRefs, cfgUnmatchedRefs);
        const index = notes.findIndex(n => staged.previousNotes.includes(n));
        for (const previous of staged.previousNotes) {
          const at = notes.indexOf(previous);
          if (at >= 0) notes.splice(at, 1);
        }
        notes.splice(index < 0 ? notes.length : index, 0, ...staged.notes);
        const flags = noteFlags(staged.notes);
        carryFlags(notes, flags);
        stagingTrouble = flags.some(line => line.tier === 'caution');
      }
    }
    // Launch settings are shared. S1b-8 keeps the guide-record limit with the configuration whose evidence was cut.
    // The staging lines are the ones written for the motors the app found.
    const ownNotes = (ownEntry(imported.configNotes, cfg.id) ?? []).filter(text => !staged?.previousNotes.includes(text));
    const cautions = parsedRkt
      ? tierLines([...ownNotes, ...(staged?.notes ?? [])], [...(imported.noteTiers ?? []), ...noteFlags(staged?.notes ?? [])])
        .filter(line => line.tier === 'caution' && (!line.kind.startsWith('I24.') || line.kind === 'I24.guide-record-limit'))
      : (cfg.stageMassNotes ?? []).map((text, index) => ({ text, kind: cfg.stageMassNoteKinds?.[index] ?? 'I17.override-not-applied' }));
    if (imported.sourceFormat === 'cdx1') {
      // The final matcher can load an EX motor the CDX1 reader could not see.
      const kind = 'I11.staging-unresolved';
      const at = cautions.findIndex(line => line.kind === kind);
      const gap = cdx1StagingGapNote(importedTree.components, cfg, (_ref, id) => !!ownEntry(cfgMotors, id));
      if (cautions[at]?.text !== gap) {
        if (at >= 0) {
          const [obsolete] = cautions.splice(at, 1);
          const shown = cfg.id === chosenId ? notes.indexOf(obsolete!.text) : -1;
          if (shown >= 0) notes.splice(shown, 1);
        }
        if (gap) {
          cautions.push({ text: gap, kind });
          if (cfg.id === chosenId) cautionNote(notes, kind, gap);
        }
      }
    }
    // Once each, also when a folded simulation says the same thing under its own name.
    const distinctCautions = [...new Map(cautions.map(line => [line.text, line])).values()]
      .filter(line => !cautions.some(other => other.text !== line.text && line.text.endsWith(`: ${other.text}`)));
    nextConfigs.push({
      ...(ignitions ? { ignitions } : {}),
      id: cfg.id, name: cfg.name, isDefault: cfg.isDefault, motors: cfgMotors,
      ...(cfg.motorLoadoutRefusal ? { motorLoadoutRefusal: cfg.motorLoadoutRefusal } : {}),
      ...(cfg.statedGuides ? { statedGuides: cfg.statedGuides } : {}),
      ...(cfg.stageMassOverrides ? { stageMassOverrides: cfg.stageMassOverrides } : {}),
      // Keep the warning with the figures it describes (audit 2026-10-11, S1c-3).
      ...(distinctCautions.length ? {
        stageMassNotes: distinctCautions.map(line => line.text), stageMassNoteKinds: distinctCautions.map(line => line.kind),
      } : {}),
      ...(cfg.stageActiveness ? { stageActiveness: cfg.stageActiveness } : {}),
      ...(unmatched.length > 0 ? { unmatched } : {}),
      ...(Object.keys(motorLoadNotes).length > 0 ? { motorLoadNotes } : {}),
      ...(Object.keys(cfgUnmatchedRefs).length > 0 ? { unmatchedRefs: cfgUnmatchedRefs } : {}),
      ...(cfg.deployments && Object.keys(cfg.deployments).length > 0
        ? { deployments: cfg.deployments } : {}),
      ...(cfg.separations && Object.keys(cfg.separations).length > 0
        ? { separations: cfg.separations } : {}),
      ...(cfg.nozzles && Object.keys(cfg.nozzles).length > 0
        ? { nozzles: cfg.nozzles } : {}),
    });
  }
  // Match ConfigPanel and the override banners after motor labels are known.
  // Only explicitly identified notes are rewritten, by configuration id;
  // arbitrary part names/file prose are untouched (audit 2026-10-11, FC-4 fixup).
  for (const entry of imported.configLabelNotes ?? []) {
    const config = nextConfigs.find(c => c.id === entry.configId);
    const index = notes.indexOf(entry.text);
    if (config && index !== -1) {
      // Reworded in place; the line keeps its producer's tier.
      renameNote(notes, index, entry.text.replace(`“${entry.label}”`, () =>
        `“${noteField(savedConfigLabel(config, imported.tree, undefined, sourceCount))}”`));
    }
  }
  // A stage whose stated launch weight still holds an unidentified motor's
  // weight, opened from a .ork saved BEFORE that motor could be loaded and
  // now matching a catalogue row (a weekly motors refresh is enough). The
  // mark rides the file for exactly this case — without it the motor lands
  // on top of its own weight, silently, at open. Same function as the
  // assignment path; returns null for every stage with no mark, which is
  // every design that never came from a RASAero file naming an unknown
  // motor.
  //
  for (const config of nextConfigs) {
    if (config.motorLoadoutRefusal && !notes.includes(noteText(config.motorLoadoutRefusal))) {
      const refusal = loadoutRefusalMessage(config, importedTree, normalizedCount);
      if (refusal) cautionNote(notes, 'I12.loadout-refused', refusal, { configuration: config.id });
    }
  }
  const fitWarnings = motorFitWarnings(importedTree, Object.entries(nextMotors), ctx.units, ctx.mountName,
    { boundNumberedName: ctx.boundNumberedMountName });
  for (const warning of fitWarnings) {
    cautionNote(notes, 'I12.motor-fit', warning.message);
  }
  importedTree = refreshFileMotorIds(importedTree, [nextMotors, ...nextConfigs.map(c => c.motors)]);
  const motorTrouble = pick !== null || Object.keys(nextUnmatchedRefs).length !== 0 || unconfirmed.length !== 0
    || fitWarnings.length !== 0 || padMassTrouble || stagingTrouble || nextConfigs.some(c => !!c.motorLoadoutRefusal);
  // audit 2026-10-11, S7c-1: retained launch settings do not need motor attention.
  // The previous design's conditions stay, off-screen (D7 I24).
  if (keptLaunch) cautionNote(notes, 'I24.launch-retained', keptLaunch);
  for (const line of statedGuideNotes(nextConfigs.find(config => config.id === chosenId), appliedLaunch.launchRodLengthM, ctx.units?.length)) {
    flagNote(notes, line);
  }
  // @atestani TRF #162, Eric 2026-10-06: confirmed EX matches are information,
  // counted like the other open lines but not treated as motor trouble.
  notes.push(...unconfirmedNotes(infoNotes));
  const fileDefinitions = [nextMotors, ...nextConfigs.map(config => config.motors)]
    .flatMap(motors => Object.values(motors).flatMap(({ spec }) => {
      const ex = (spec as RepairedMotorSpec).exDefinition;
      return ex && isDesignFileMotor(ex) ? [{ ex, spec }] : [];
    }));
  const fileNote = fileCurveNote(fileDefinitions, ctx.units ?? INITIAL_UNITS);
  if (fileNote) flagNote(notes, { kind: 'I12.file-curve', tier: 'information', text: fileNote });
  const embedded = [...(imported.embeddedExMotors ?? [])];
  const embeddedIds = new Set(embedded.map(ex => ex.motorId));
  for (const { ex } of fileDefinitions) {
    if (embeddedIds.has(ex.motorId)) continue;
    embeddedIds.add(ex.motorId);
    embedded.push(ex);
  }
  const delayNotes = appliedFileDelayNotes(Object.values(nextMotors));
  for (const line of delayNotes) flagNote(notes, line);
  const spent = reconcileAllIncludedMotors(importedTree, attachedSet(nextMotors), ctx.text);
  importedTree = spent.tree;
  appendNotes(notes, spent.notes);
  // Launch conditions from the file (.ork's first <simulation>) — see
  // importedLaunch for the merge, and why the time step is not merged.
  //
  // Deliberate, but not silent: the importer's notes only speak up when a
  // FILE carries a sub-default step, so a step typed into the panel was
  // being replaced with nothing on screen to say so. Compared as effective
  // values — blank and 0.05 both fly the default, and that non-change is
  // not worth a sentence. This change does not require motor attention.
  //
  // Says what will be FLOWN, never "the file sets" — imported.launch.timeStepS
  // is already past the importer's clamp, so a file asking for 0.005 arrives
  // here as 0.05 and attributing that to the file contradicted the importer's
  // own note directly above it in the same box. What the file asked for, and
  // why it was refused, is that note's job.
  const prevStepS = ctx.launch.timeStepS ?? DEFAULT_TIME_STEP_S;
  const nextStepS = imported.launch?.timeStepS ?? DEFAULT_TIME_STEP_S;
  // When the host raises the step, its receipt describes the effective setting.
  const hostRaisesStep = ctx.minTimeStepS !== undefined && nextStepS < ctx.minTimeStepS;
  if (!hostRaisesStep && !noticeEqual(prevStepS, nextStepS)) {
    // The file's own step is a receipt of a setting it states; a step the
    // panel held, replaced by the default because the file states none, is a
    // replaced flight input (D7 I24).
    if (imported.launch?.timeStepS != null) {
      if (fmtStepS(nextStepS) === fmtStepS(prevStepS)) notes.push(`The simulation time step setting changed slightly (now ${fmtStepS(nextStepS)} s).`);
      else notes.push(`The simulation time step setting is now ${fmtStepS(nextStepS, prevStepS)} s (was ${fmtStepS(prevStepS, nextStepS)} s).`);
    } else {
      if (fmtStepS(DEFAULT_TIME_STEP_S) === fmtStepS(prevStepS)) cautionNote(notes, 'I24.timestep-default', `The simulation time step changed slightly (now ${fmtStepS(DEFAULT_TIME_STEP_S)} s, the default). This file carries none; the previous value belonged to the design it was set for.`);
      else cautionNote(notes, 'I24.timestep-default', `The simulation time step is back to the ${fmtStepS(DEFAULT_TIME_STEP_S, prevStepS)} s default `
        + `— this file carries none, and the ${fmtStepS(prevStepS, DEFAULT_TIME_STEP_S)} s in the Launch panel `
        + 'belonged to the design it was set for.');
    }
  }
  const prevMaxS = flownMaxFlightTimeS(ctx.launch);
  const nextMaxS = flownMaxFlightTimeS(imported.launch ?? {});
  if (!ctx.hostSetsMaxFlightTime && !noticeEqual(prevMaxS, nextMaxS)) {
    if (imported.launch?.maxFlightTimeS != null) {
      if (noticeNumber(nextMaxS, 6) === noticeNumber(prevMaxS, 6)) notes.push(`The Maximum flight time changed slightly (now ${noticeNumber(nextMaxS, 6)} s).`);
      else notes.push(`Flights here now use a ${noticeNumber(nextMaxS, 6)} s Maximum flight time, replacing the ${noticeNumber(prevMaxS, 6)} s they were using.`);
    } else {
      if (noticeNumber(DEFAULT_MAX_FLIGHT_TIME_S, 6) === noticeNumber(prevMaxS, 6)) cautionNote(notes, 'I24.maxtime-default', `The Maximum flight time changed slightly (now ${noticeNumber(DEFAULT_MAX_FLIGHT_TIME_S, 6)} s, the default). This file carries none; the previous value belonged to the design it was set for.`);
      else cautionNote(notes, 'I24.maxtime-default', `The Maximum flight time is back to the ${noticeNumber(DEFAULT_MAX_FLIGHT_TIME_S, 6)} s default `
        + `— this file carries none, and the ${noticeNumber(prevMaxS, 6)} s in the Launch panel `
        + 'belonged to the design it was set for.');
    }
  }
  // What the builder weighed, if the file carried it. Always assigned — a file
  // WITHOUT the numbers must clear the previous rocket's, or the box would
  // report the new design's gap against someone else's scale.
  const measured: MeasuredFigures = imported.measured ?? { massKg: null, cgM: null };
  const said = (text: string) => ctx.headless ? headlessNoteText(text) : text;
  return {
    ...(embedded.length || imported.embeddedExMotors ? { embeddedExMotors: embedded } : {}),
    snapshot: {
      tree: importedTree,
      mountMotors: nextMotors,
      unmatchedRefs: nextUnmatchedRefs,
      launch: appliedLaunch,
      // Imported stages have fresh ids, so the previous design's per-stage
      // motor-length limits do not apply to any of them.
      savedConfigs: nextConfigs,
      activeConfigId: chosenId,
      ...(Object.keys(workingIgnitions).length ? { detachedOverrides: { ignitions: workingIgnitions } } : {}),
      measured,
    },
    unmatchedRefs: nextUnmatchedRefs,
    longitudeCheck: imported.longitudeCheck,
    machAlt: imported.machAlt,
    // A newer format can lose settings on save, so expose its warning even
    // when every motor matched. Extensions also warn: omitting their behavior
    // can change the flight's numbers. Other reader notes retain their severity.
    note: { text: said(notes.join('\n')), severity: imported.newerFormat || hasSimulationExtensions(imported.tree)
      || motorTrouble || delayNotes.some(line => line.tier === 'caution') || padMassDropped || treeRepaired || spent.severity === 'warn' ? 'warn' : 'info',
      ...(imported.expand ? { expand: true } : {}),
      group: { heading: notes[0]!, lines: tierLines(notes.slice(1), noteFlags(notes)).filter((l) => l.text !== '')
        .map(line => {
          const text = said(line.text);
          const { pluggedMotor, ...entry } = line;
          if (ctx.headless || !pluggedMotor) return { ...entry, text };
          const mounts = pluggedMotor.mounts.filter(mount => {
            if (mount.configId === undefined) return true;
            if (openedConfigId != null) return mount.configId === openedConfigId;
            const ref = ownEntry(openRefs, mount.mountId);
            return ref?.designation === pluggedMotor.designation && ref.statedDelay === undefined;
          });
          // Only a loaded motor can settle the question about its delay: a line about a motor that matched nothing
          // stays as it was read, and so does a caution that also names another configuration (v0.258).
          if (mounts.some(({ mountId }) => !ownEntry(nextMotors, mountId))
            || (line.kind === 'I11.delay-plugged' && mounts.length < pluggedMotor.mounts.length)) return { ...entry, text };
          return bindPluggedMotorNote({ ...entry, text, pluggedMotor: { ...pluggedMotor, mounts } }, nextMotors);
        }) } },
    // Hand-rolled shrouds (1-fin freeform sets named like "Camera Shroud")
    // get an offer to become the native fairing component (2026-08-05e).
    shrouds: findShroudCandidates(importedTree),
  };
}

// Dec21:V259-2. Keep the browser's instructions at open and use the setting itself in headless receipts.
const headlessRewording = new Map([
  // S1b-g9: keep the remedy without pointing API callers at an editor field.
  ['type it again under the part’s Drag coefficient', 'set the recovery drag coefficient to 0.75 in the design'],
  ["fine-tune via the set's Rotation field", 'adjust the fin rotation in the design if needed'],
  ['Assign them in Recovery on Motors & Configuration.', 'Assign each charge to a recovery device in the design.'],
  [' under Launch conditions on Motors & Configuration', ''],
  [' s, Launch conditions) stops the simulation', ' s) stops the simulation'],
  [' Switch between them under Motors & Configuration → Flight configurations.', ''],
  ['set it on Motors & Configuration', 'set its ejection delay in the design'],
  ['. The values, reduced to the limits, are filled into Measured mass & CG on the Design tab, which reports the gap against your parts and can add it as ballast — nothing has been applied to the simulation yet.',
    ". The reported values were reduced to the limits. The file's measured mass and CG are reported on their own. Nothing has been applied to the simulation."],
  ['. It is filled into Measured mass & CG on the Design tab, which reports the gap against your parts and can add it as ballast — nothing has been applied to the simulation yet.',
    ". The file's measured mass and CG are reported on their own. Nothing has been applied to the simulation."],
  ['Measured mass & CG on the Design tab covers the whole rocket, so nothing was filled in — enter what you weighed there if you want it applied.',
    'The per-stage measurements are reported separately. Nothing has been applied to the simulation. You can record measured mass and CG for the design. They cover the whole rocket.'],
  ['the Design tab of the copy', 'the copy'],
  ['in the Design tab to fly without it, or select its mount there and pick a motor', 'to fly without it, or assign a motor to its mount'],
  // Whole phrases of the app's own sentences, never a bare name of a page: a part in the file may carry that name without quotes.
  ['> in the Design tab: nozzle exit diameter ', '> in the RASAero design settings: nozzle exit diameter '],
  ['from the Design tab, because ', 'from the RASAero design settings, because '],
  ['from the Design tab (this file carries no simulation)', 'from the RASAero design settings (this file carries no simulation)'],
  ['To choose a finer step, use Time step in the Launch panel. A finer step costs run time.', 'A finer time step costs run time.'],
  ['under Time step in the Launch panel; it will tell you what that costs.', 'in the design. A finer time step costs run time.'],
  [' under Geodetic calculations in the Launch panel', ' as the geodetic model'],
  ['Geodetic calculations, in the Launch panel, changes it.', 'set the geodetic model in the design to change it.'],
  ['use Delete on this part in the component tree', 'remove the part from the design'],
  ['pick it under Drag analysis → Conditions to sweep', 'use the table to sweep'],
  [' — switch under Flight configurations.', '.'],
  ['. Switch under Flight configurations.', '.'],
  ['Other simulations in this file carry their own — switching under Flight configurations applies it.',
    'Other simulations in this file carry their own nozzle exit settings, which apply when those simulations are selected.'],
  ['⌾ Estimate for Max motor length', 'The maximum motor length estimate'],
  ['In Overrides (blank = calculated), clear Mass (all fins combined) and CG from component top', 'Clear the mass and CG overrides'],
  ['In Overrides (blank = calculated), clear Mass (all fins combined)', 'Clear the mass override'],
  ['In Overrides (blank = calculated), enter the measured Mass (all fins combined)', 'Enter the measured total fin mass'],
  ['clear Mass under Overrides', 'clear the mass override'],
  ['clear it under Overrides', 'clear the override'],
  ['type your own under Overrides.', 'set your own overrides in the design.'],
  ['Type your own under Overrides if you have', 'Set your own CG override if you have'],
  ['type your measured CG under Overrides', 'set your measured CG as an override'],
  [' under Overrides if you have it.', ' as an override if you have it.'],
  ['Clear the overrides under Overrides', 'Clear the overrides'],
  ['Your unticked Use instead of everything inside box has been kept unticked.',
    'The mass or CG override still applies to the component alone.'],
  ['Your unticked Use instead of everything inside boxes have been kept unticked.',
    'Those mass or CG overrides still apply to the components alone.'],
  ['redraw it in the fin editor.', 'correct the fin outline in the design.'],
  ['check the outline in the fin editor.', 'check the fin outline in the design.'],
  ['Choose a fixed delay and Launch again.', 'Set a fixed delay in the design and submit it again.'],
  [" The Recovery section on Motors & Configuration shows both; Reset to own setting there returns this configuration to the component's own setting.",
    ' To use the component’s deployment setting, remove the configuration override.'],
  [" The Stages section on Motors & Configuration shows both; Reset to own setting there returns this configuration to the stage's own setting.",
    ' To use the stage’s separation setting, remove the configuration override.'],
  [" The motor card on Motors & Configuration shows both; Reset to own setting there returns this configuration to the mount's own setting.",
    ' To use the mount’s ignition setting, remove the configuration override.'],
  ['in the Flight configuration chooser', 'as the only configuration to export'],
  [` via “${MOTOR_PICKER_LABEL}”`, ''],
  [`Picking the motor again in “${MOTOR_PICKER_LABEL}”`, 'Selecting the catalogue motor again'],
  [`choose “Import .eng/.rse/.txt” in “${MOTOR_PICKER_LABEL}”, then select the imported motor under EX`, 'import its .eng/.rse/.txt curve, then assign that motor'],
  [`${MOTOR_PICKER_LABEL} takes an .eng, .rse or .txt file`, 'you can import an .eng, .rse or .txt curve'],
  [' (Preferences → Aerodynamics)', ''],
  [' Set "Angle around body" to about ', ' Turn it to an angle around the body of about '],
  ['Preferences → Aerodynamics offers the Supersonic model — switching ', 'Use `aero=supersonic` to try the Supersonic model. Switching '],
  [' in the Measured mass & CG box', ''],
  ['type it under the top motor on Motors & Configuration', 'record it as the weighed pad mass for the top motor'],
  ['type it under it on Motors & Configuration', 'record it as the weighed pad mass for that motor'],
  ['type it under that motor on Motors & Configuration', 'record it as the weighed pad mass for that motor'],
  [' on Motors & Configuration, and the line there says what it carries.', '.'],
  ['type the stage’s nozzle exit on Motors & Configuration', 'set the stage’s nozzle exit diameter in the design'],
  ...['again', 'it', 'motor', 'motors', 'mount', 'one', 'setting', 'settings', 'staging', 'them']
    .map((word): [string, string] => [` ${word} on Motors & Configuration`, ` ${word}`]),
]);
// A quoted file value can contain the same words. Match it as a whole before looking inside it.
const headlessPhrases = new RegExp(`“[^”\\n]*(?:”|(?=\\n|$))|"[^"\\n]*(?:"|(?=\\n|$))|${[...headlessRewording.keys()]
  .map(phrase => phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}`, 'g');

export function headlessNoteText(text: string): string {
  return text.replace(headlessPhrases, phrase => headlessRewording.get(phrase) ?? phrase);
}

/** Bind each source mount to the resolved motor, whose designation can differ from the file's. */
export function bindPluggedMotorNote(line: ImportNote, motors: Readonly<Record<string, MountMotor>>): ImportNote {
  if (!line.pluggedMotor) return line;
  const mounts = line.pluggedMotor.mounts.map(({ mountId }) => {
    const motor = ownEntry(motors, mountId);
    return { mountId, identity: motor && motorIdentity(motor.meta, motor.spec.designation) };
  });
  return { ...line, pluggedMotor: { ...line.pluggedMotor, mounts } };
}

/** The mark an open takes: the fingerprint of exactly what the plan writes. */
export function importMark(plan: ImportPlan): string {
  return designFingerprint(plan.snapshot);
}

/** App's writers an open goes through: its state setters, and the tree's history. */
export interface ImportSinks {
  history: Pick<TreeHistory, 'reset'>;
  setMountMotors: (m: Record<string, MountMotor>) => void;
  setUnmatchedRefs: (r: Record<string, OrkMotorRef>) => void;
  setSavedConfigs: (c: SavedConfig[]) => void;
  setDetachedOverrides?: (overrides: import('../model/design.js').FlightOverrides) => void;
  setActiveConfigId: (id: string | null) => void;
  setLaunch: (l: LaunchConditions) => void;
  setLongitudeCheck?: (check: OrkTreeImportResult['longitudeCheck']) => void;
  setMeasured: (m: MeasuredFigures) => void;
  setMachAlt: (t: [number, number][] | undefined) => void;
  /** `group` is the note's tiered lines (ImportPlan['note'].group); a sink may ignore it. */
  setNote: (text: string, severity: NoticeSeverity, expand?: boolean, group?: NoteGroup) => void;
  setShroudPrompt: (s: ShroudCandidate[] | null) => void;
  markSaved: (mark: string) => void;
}

/**
 * An open, written: every field of the plan, and the mark over that same plan.
 *
 * THE HISTORY STARTS OVER (audit 2026-09-22). The undo stack holds the tree
 * alone, so an Open pushed as an ordinary edit let Ctrl+Z put the previous
 * rocket back under this file's launch conditions, measured mass and flight
 * configurations — and Save then wrote that hybrid, and the Measured box sized
 * ballast for one rocket from another's scale reading. The Open prompt already
 * told the user "Ctrl+Z does not reach across a file open"; now it does not.
 */
export function applyImportPlan(plan: ImportPlan, sinks: ImportSinks): void {
  // This synchronous edge is reached only after acceptance and App's final
  // current-open check. Parsers, previews and headless simulations never call it.
  const libraryDefinitions = plan.embeddedExMotors?.filter(ex => !isDesignFileMotor(ex));
  if (libraryDefinitions?.length) {
    const notes: string[] = [];
    const ids = restoreExMotors(libraryDefinitions, notes);
    const remap = (motor: MountMotor): MountMotor => {
      const old = motor.meta.exMotorId;
      const id = old && ids.get(old);
      if (!id) return motor;
      const spec = motor.spec as RepairedMotorSpec;
      return { ...motor, meta: { ...motor.meta, exMotorId: id, motorId: id,
        ...(motor.meta.orkMotorId === old ? { orkMotorId: id } : {}) },
        spec: { ...spec, ...(spec.exDefinition ? { exDefinition: { ...spec.exDefinition, motorId: id } } : {}) } };
    };
    const set = (motors: Record<string, MountMotor>, refs: Record<string, OrkMotorRef> = {}) => {
      const next = Object.fromEntries(Object.entries(motors).map(([mount, motor]) => [mount, remap(motor)]));
      const before = padMassSetKey(plan.snapshot.tree, motors, refs);
      const after = padMassSetKey(plan.snapshot.tree, next, refs);
      for (const [mount, m] of Object.entries(next)) {
        // The curve did not change, only its library id. Preserve a valid
        // weighing; a stale or legacy key must keep its existing meaning.
        if (m.padMassWeighedWith === before) next[mount] = { ...m, padMassWeighedWith: after };
      }
      return next;
    };
    plan.snapshot = { ...plan.snapshot, mountMotors: set(plan.snapshot.mountMotors, plan.unmatchedRefs),
      savedConfigs: plan.snapshot.savedConfigs.map(c => ({ ...c, motors: set(c.motors, c.unmatchedRefs) })) };
    plan.note = { ...plan.note, group: { ...plan.note.group, lines: plan.note.group.lines.map(line => {
      if (!line.pluggedMotor) return line;
      return { ...line, pluggedMotor: { ...line.pluggedMotor, mounts: line.pluggedMotor.mounts.map(mount => ({
        ...mount, identity: mount.identity === undefined ? undefined : ids.get(mount.identity) ?? mount.identity,
      })) } };
    }) } };
    for (const mount of motorMounts(plan.snapshot.tree)) {
      const choices = mount['fileMotorIds'];
      if (Array.isArray(choices)) plan.snapshot.tree = updateNode(plan.snapshot.tree, mount.id!, {
        fileMotorIds: choices.filter((id): id is string => typeof id === 'string').map(id => ids.get(id) ?? id),
      });
    }
    if (notes.length) {
      plan.note = { ...plan.note, text: [plan.note.text, ...notes].filter(Boolean).join('\n'),
        group: { ...plan.note.group, lines: [...plan.note.group.lines, ...tierLines(notes, noteFlags(notes))] } };
    }
  }
  const { snapshot } = plan;
  sinks.history.reset(snapshot.tree);
  sinks.setMountMotors(snapshot.mountMotors);
  sinks.setUnmatchedRefs(plan.unmatchedRefs);
  sinks.setDetachedOverrides?.(snapshot.detachedOverrides ?? {});
  sinks.setSavedConfigs(snapshot.savedConfigs);
  sinks.setActiveConfigId(snapshot.activeConfigId);
  sinks.setMachAlt(plan.machAlt);
  // A VALUE, merged once from the launch as it stood after the open's last
  // await — the same object the mark is taken over, so a wind typed while the
  // file was opening is kept AND the design reads clean (audit 2026-09-22).
  // The mark used to merge the launch captured when the open started, so that
  // edit left the just-opened design reading as unsaved.
  sinks.setLaunch(snapshot.launch);
  sinks.setLongitudeCheck?.(plan.longitudeCheck);
  sinks.setMeasured(snapshot.measured);
  sinks.setNote(plan.note.text, plan.note.severity, plan.note.expand, plan.note.group);
  sinks.setShroudPrompt(plan.shrouds.length ? plan.shrouds : null);
  // The design now IS the file on disk, so the baseline moves with it — taken
  // over the plan, NOT from React state, which has not re-rendered yet: reading
  // state here would mark the PREVIOUS design as saved and leave the imported
  // one looking dirty forever.
  sinks.markSaved(importMark(plan));
}

/** What App writes for a configuration switch. */
export interface ConfigSwitchPlan {
  /** Every configuration, the one being left written back first. */
  savedConfigs: SavedConfig[];
  /** The configuration now live, read from `savedConfigs`. */
  config: SavedConfig;
  mountMotors: Record<string, MountMotor>;
  unmatchedRefs: Record<string, OrkMotorRef>;
  activeConfigId: string;
  /** The defaults tree with Apply-time nozzle and mass state reconciled. */
  tree: RocketTree;
  /**
   * The stages whose nozzle this configuration STATES, under the loadout it
   * brings — for the nozzle-follow record, so the switch is not taken for a
   * motor change there (hooks/useNozzleFollow's `seed`).
   */
  nozzleStated: StageMotors[];
  note: { text: string; severity: NoticeSeverity; group: NoteGroup };
}

/**
 * Loads a flight-configuration preset into the working set (Stage B).
 *
 * The working set is written BACK into the configuration it came from first
 * (configSync.syncActiveConfig — identity when nothing changed), and the
 * target is read from the synced set: a delay, an ignition change or a weighed
 * pad mass made on A survives A→B→A, and pressing Apply on the configuration
 * already on screen KEEPS the edits rather than reverting them to the file's —
 * the three `setSavedConfigs` sites were init / New / import only, unchanged
 * since v0.050, so every in-app motor edit used to live in the working set alone.
 * Nozzle and stage mass/CG edits also sync before switching. Recovery,
 * separation and ignition edits already live in their configuration maps.
 */
export function planConfigSwitch(
  state: {
    savedConfigs: SavedConfig[];
    activeConfigId: string | null;
    mountMotors: Record<string, MountMotor>;
    unmatchedRefs: Record<string, OrkMotorRef>;
    tree: RocketTree;
    launch?: Pick<LaunchConditions, 'launchRodLengthM'>;
  },
  requested: SavedConfig,
  text: StatedWeightText,
  units?: UnitSelection,
): ConfigSwitchPlan {
  const synced = pruneStageMass(syncActiveConfig(state.savedConfigs, state.activeConfigId,
    { motors: state.mountMotors, unmatchedRefs: state.unmatchedRefs, tree: state.tree }), state.tree);
  const selected = synced.find((c) => c.id === requested.id) ?? requested;
  const cfg = restoreConfigLabels(selected);
  const savedConfigs = cfg === selected ? synced : synced.map(c => c === selected ? cfg : c);
  // A stored RASAero override can include the weight of an unresolved motor,
  // or describe a previous back-out. Reconcile it with the loadout being applied.
  const spent = reconcileConfigTree(state.tree, cfg, text);
  const next = spent.tree;
  // Switching working motors cannot create file-origin exceptions. Import and
  // explicit open-motor answers already record the file's choices.
  const fitNotes: ImportNote[] = motorFitWarnings(next, Object.entries(cfg.motors), units)
    .map(w => ({ kind: 'I12.motor-fit', tier: 'caution', text: w.message }));
  // Always rewrite the note, never only on failure. Writing it solely when
  // `unmatched` was non-empty meant a clean switch left the PREVIOUS file's
  // note standing — the staleness Big Dog reported reads as arbitrary
  // precisely because some actions refresh the box and others don't.
  // The reconcile's own sentences ride whichever note is written, rather than
  // a second note that would overwrite the first: the mass that just
  // changed by tens of pounds belongs in the box the switch already writes.
  const fileNotes = configurationImportNotes(cfg);
  const guideNotes = statedGuideNotes(cfg, state.launch?.launchRodLengthM ?? DEFAULT_CONDITIONS.launchRodLengthM, units?.length);
  const stageDisclosure = fileNotes.some(note => note.kind === 'I12.booster-excluded')
    ? '' : inactiveStagesDisclosure(inactiveStageNames(next, cfg));
  const withSpent = (lines: ImportNote[], sev: NoticeSeverity): ConfigSwitchPlan['note'] => {
    // These are the import's decisions, even if the user has since edited a
    // snapshot or resolved its motor (audit 2026-10-11, S1c-3). Preserve the
    // reader's code; older sessions only carried the I17 override notes.
    const delayNotes = appliedFileDelayNotes(appliedMotors);
    const all = [...lines, ...delayNotes,
      ...(stageDisclosure ? [{ kind: 'I06.stage-activeness', tier: 'caution', text: stageDisclosure } as const] : []), ...fitNotes,
      ...fileNotes, ...guideNotes,
      ...tierLines(spent.notes, noteFlags(spent.notes))];
    const group: NoteGroup = { lines: all };
    return { text: groupText(group), group,
      severity: (stageDisclosure || spent.severity === 'warn' || [...fileNotes, ...guideNotes, ...delayNotes].some(note => note.tier === 'caution') || fitNotes.length)
        && sev === 'info' ? 'warn' as const : sev };
  };
  const caution = (kind: string, text: string): ImportNote => ({ kind, tier: 'caution', text });
  // The loadout exactly as App will compute it once this is written: the
  // configuration's motors on the mounts this tree has.
  const mountIds = new Set(motorMounts(next).map((m) => m.id));
  // A motor the file did not confirm is said again when its configuration is
  // applied (second review of audit 2026-09-23): the open says it only for the
  // configuration it shows, so a switch loaded the rest in silence.
  const appliedMotors = Object.entries(cfg.motors).filter(([id]) => mountIds.has(id)).map(([, m]) => m);
  const unconfirmed = motorOpenCautions(appliedMotors.map(m => m.openNote));
  const applied = `Flight configuration “${noteField(savedConfigLabel(cfg, state.tree))}” applied`;
  const receipt: ImportNote = { kind: 'config-applied', tier: 'information', text: `${applied}.` };
  let note: ConfigSwitchPlan['note'];
  if (cfg.motorLoadoutRefusal) {
    note = withSpent([caution('I12.loadout-refused', `${receipt.text} ${loadoutRefusalEvidence(cfg.motorLoadoutRefusal)}`)], 'warn');
  } else if (cfg.unmatched?.length) {
    // Quiet at import time (only the applied config reports) — the debt
    // comes due when the user actually loads this preset.
    const failures = cfg.unmatchedRefs && Object.keys(cfg.unmatchedRefs).length
      ? Object.entries(cfg.unmatchedRefs).map(([id, ref]) => {
        const reason = ownEntry(cfg.motorLoadNotes, id);
        return typeof reason === 'string' ? `At file import: ${noteText(reason)}`
          : `Motor “${noteField(ref.designation)}” could not be loaded when the file was opened — the original reason was not saved. Pick one via “${MOTOR_PICKER_LABEL}”.`;
      })
      : cfg.unmatched.map(d => `Motor “${noteField(d)}” could not be loaded when the file was opened — the original reason was not saved. Pick one via “${MOTOR_PICKER_LABEL}”.`);
    note = withSpent([...failures.map((t, i) => caution('I12.motor-not-loaded', i === 0 ? `${receipt.text} ${t}` : t)),
    ...unconfirmed], 'warn');
  } else {
    // Dec21:S7c-2. Restoring a weighing does not establish that the current
    // motor set still qualifies to use it. The motor card shows that verdict.
    const primary = primaryMountOf(state.tree, Object.keys(cfg.motors));
    const pad = primary ? cfg.motors[primary]?.padMassKg : undefined;
    const hasPad = typeof pad === 'number' && Number.isFinite(pad) && pad > 0;
    note = withSpent([{ ...receipt, text: `${applied} — its motors and recovery settings are now live.`
      + (hasPad ? ' Its stored pad weighing was restored. See Weighed pad mass on the motor card for its status.' : '') }, ...unconfirmed],
    unconfirmed.length > 0 ? 'warn' : 'info');
  }
  return {
    savedConfigs,
    config: cfg,
    mountMotors: cfg.motors,
    // The working set's unresolved references are this configuration's, so
    // they switch with it — otherwise a save would write the PREVIOUS
    // configuration's lost motors onto this one's mounts.
    unmatchedRefs: cfg.unmatchedRefs ?? {},
    activeConfigId: cfg.id,
    tree: next,
    nozzleStated: spent.nozzleStated,
    note,
  };
}

/**
 * Opens a share link (`#d=` in the URL), sequenced like every other open.
 *
 * THE SEQUENCE IS CLAIMED BEFORE THE FIRST AWAIT (audit 2026-09-22). This path
 * used to claim it only inside applyImported, after the decode and the preset
 * catalogue had been awaited, so an Open started while a long link was still
 * decoding (a first visit's chunk loads are the slow case) was overwritten by
 * the link when it landed. A superseded link neither offers, applies nor
 * reports an error about a design nobody is waiting for.
 */
export async function openShareLink(hash: string, deps: {
  openSeq: Sequencer;
  /** Decode and parse the fragment (every await of this path). Throws on a bad link. */
  read: (hash: string, openId: number) => Promise<ImportedDesign>;
  /** Ask first (a restored design the user worked on) rather than apply. */
  shouldOffer: (imported: ImportedDesign) => boolean;
  onOffer: (imported: ImportedDesign) => void;
  apply: (imported: ImportedDesign, openId: number) => Promise<void>;
  onError: (e: unknown) => void;
}): Promise<void> {
  const openId = deps.openSeq.begin();
  try {
    const imported = await deps.read(hash, openId);
    if (!deps.openSeq.isCurrent(openId)) return;
    if (deps.shouldOffer(imported)) deps.onOffer(imported);
    else await deps.apply(imported, openId);
  } catch (e) {
    if (!deps.openSeq.isCurrent(openId)) return;
    deps.onError(e);
  }
}

/**
 * May the starter rocket's C6 land now that its curve has arrived? Only on the
 * mount it was chosen for, while that mount is still in the design on screen
 * and nothing is loaded yet (audit 2026-09-22). The curve is one await (a
 * chunk on a first visit), and the old check — "no motor loaded yet" alone —
 * let it land on a design that had REPLACED the starter: a ✕ New or an Open
 * with no motors in that window got the C6 record under a mount id their tree
 * does not have, which reads the new design as unsaved. Every replacement
 * mints fresh ids, so the mount's presence is the precise test; a share link
 * that fails to decode leaves the starter, and its C6 still lands.
 */
export function starterMotorMayLand(
  live: RocketTree, mountId: string, motors: Record<string, MountMotor>,
): boolean {
  return Object.keys(motors).length === 0 && motorMounts(live).some(mount => mount.id === mountId);
}

/** App's writers a configuration switch goes through. */
export interface ConfigSwitchSinks {
  setDetachedOverrides?: (overrides: import('../model/design.js').FlightOverrides) => void;
  /** The nozzle-follow record's seed (hooks/useNozzleFollow). */
  seedNozzleFollow: (stages: readonly StageMotors[]) => void;
  history: Pick<TreeHistory, 'reset'>;
  setSavedConfigs: (c: SavedConfig[]) => void;
  setMountMotors: (m: Record<string, MountMotor>) => void;
  setUnmatchedRefs: (r: Record<string, OrkMotorRef>) => void;
  setActiveConfigId: (id: string | null) => void;
  setNote: (text: string, severity: NoticeSeverity, expand?: boolean, group?: NoteGroup) => void;
}

/**
 * Apply resets history: nozzle and mass state still change here, so undo must
 * not put another loadout's physical assumptions under these motors (FC-4).
 * Flight overrides remain separate; the detached set is cleared.
 */
export function applyConfigSwitchPlan(
  plan: ConfigSwitchPlan, current: SavedConfig[], sinks: ConfigSwitchSinks,
): void {
  // FIRST, before anything the nozzle-follow effect can see: the stages whose
  // nozzle this configuration states are recorded under their new loadout, so
  // the switch does not read as a motor change there (audit 2026-09-22).
  sinks.seedNozzleFollow(plan.nozzleStated);
  if (plan.savedConfigs !== current) sinks.setSavedConfigs(plan.savedConfigs);
  sinks.setMountMotors(plan.mountMotors);
  sinks.setUnmatchedRefs(plan.unmatchedRefs);
  sinks.setActiveConfigId(plan.activeConfigId);
  sinks.setDetachedOverrides?.({});
  sinks.history.reset(plan.tree);
  sinks.setNote(plan.note.text, plan.note.severity, undefined, plan.note.group);
}

/**
 * A .ork save's configurations and its mark. Everything live is written back
 * into the active configuration FIRST (configSync.syncActiveConfig) and the
 * mark taken over the synced set: the writer swaps the live motors and tree
 * values into the active configuration anyway, so the file already has them —
 * but the stored configuration did not, and a switch away and back after the
 * save read as unsaved work. Identity when nothing changed.
 */
export function planOrkSave(
  snapshot: DesignSnapshot, unmatchedRefs: Record<string, OrkMotorRef>,
): { savedConfigs: SavedConfig[]; mark: string } {
  const savedConfigs = syncActiveConfig(snapshot.savedConfigs, snapshot.activeConfigId,
    { motors: snapshot.mountMotors, unmatchedRefs, tree: snapshot.tree });
  return { savedConfigs, mark: designFingerprint({ ...snapshot, savedConfigs, unmatchedRefs }) };
}

/**
 * ✕ New's design and its mark, from ONE `emptyTree()`. It used to be called
 * twice, and emptyTree() -> makeStage() -> freshId() mints a new `c<N>` id every
 * call while designFingerprint hashes the tree WITH its ids — so the mark
 * described a stage id one greater than the tree in state, and a design with
 * nothing in it was dirty the instant ✕ New was pressed. Launch and measured
 * are deliberately not reset here, so they carry what the caller passes.
 *
 * BUT FOR THE GEODETIC MODEL (GS1). The launch conditions are the user's field
 * and weather, so a new design keeps them — as desktop OpenRocket starts a new
 * simulation from the site, wind and rod it saved as defaults. Desktop starts
 * every new simulation on Spherical Earth, though (SimulationOptions.java:70;
 * the defaults a new simulation copies, DefaultSimulationOptionFactory, never
 * set the model), and a new design here does the same: carried, a Flat Earth
 * opened from one of desktop's examples flew every design built after ✕ New
 * without the Coriolis term. The key is dropped, not set, so the new design
 * flies and keys as every design without one does. App applies the `launch`
 * returned here, which the mark is taken over.
 *
 * NEW SUPERSEDES ANY OPEN IN FLIGHT (audit 2026-09-22). It never claimed the
 * open sequence, so an Open still waiting on a thrustcurve.org fetch landed on
 * top of the new design when it finished — and marked it saved, so the next
 * Open discarded the user's new work without asking. Passing the sequencer
 * claims it; that open then stops at its check.
 */
export function planNewDesign(
  keep: { launch: LaunchConditions; measured: MeasuredFigures },
  openSeq?: Sequencer,
): { snapshot: DesignSnapshot; mark: string } {
  openSeq?.begin();
  let launch = keep.launch;
  if (launch.geodeticMethod !== undefined || launch.timeStepS !== undefined || launch.maxFlightTimeS !== undefined) {
    launch = { ...launch };
    delete launch.geodeticMethod;
    delete launch.timeStepS;
    delete launch.maxFlightTimeS;
  }
  const snapshot: DesignSnapshot = {
    tree: emptyTree(),
    mountMotors: {},
    launch,
    savedConfigs: [],
    activeConfigId: null,
    measured: keep.measured,
  };
  return { snapshot, mark: designFingerprint(snapshot) };
}
