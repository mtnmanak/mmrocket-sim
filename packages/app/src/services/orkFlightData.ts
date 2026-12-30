import { ownEntry } from './ownEntry.js';
import { orkMotorDelay } from './orkExportMotors.js';
import type { RocketTree } from '@online-openrocket/engine';
import { restoredWarnings, storedWarnings } from './storedWarnings.js';
import { delayMountsOf, mountDelayContexts, readDelay, resolutionMatchesPolicy, validDelayResolution, type DelayResolution } from './autoDelaySolver.js';
import { validBatchMounts } from './batchLoadout.js';
import { savedConfigLabel, type MountMotor, type SavedConfig } from '../model/design.js';
import type { OrkImportResult, OrkExportFlightData, OrkMotorRef } from './orkFile.js';
import { ORK_PARTIAL_MOTOR_FLIGHT_NOTE } from './orkFile.js';
import { boundedOrkRunId } from './orkSummaryRunId.js';
import type { NoteType } from './noteTypes.js';
import { delaysAtCurrentMounts, expectedDelayMountsOf, hasScaledCurveEvidence, motorDataKeyOf, motorDataKeysMatch, runCarriesNozzleStamp, runCarriesPhysicsRevision, runComparisonKeys, runMatchesModel, runMatchesSessionDesignKey, sameConditions, sameFlownDesign, type DesignMatchKey, type SimRun } from './simReport.js';
import type { RepairedMotorSpec } from './thrustcurve.js';
import { lookupTable } from './xmlUtil.js';
import { createWarningMergeBudget, mergeImportedWarnings, summaryOf, summaryFingerprint, upgradedLastBurnoutDelay, upgradedOpeningSpeed, verifiesStoredRow, type WarningMergeBudget } from './storedRunIdentity.js';
export { summaryOf } from './storedRunIdentity.js';
import { MAX_RUNS } from './simStore.js';
import { stripDelay } from './designationText.js';
import { sameMotorManufacturer } from './motorDb.js';
import { resolveDbRow } from './motorMatch.js';

/** File-owned evidence, independent of the global history's dedup/cap/Undo.
 * Array position and name identify the source simulation within this document.
 * Keep this snapshot with the opened design, including across edits/reloads;
 * replace it on every Open and clear it on New. Never infer it from history.
 */
export type ImportedSummaryDocument = Required<Pick<OrkImportResult, 'name' | 'storedSimulations'>>
  & Pick<OrkImportResult, 'desktopPredictions'>;

export function summaryDocument(imported: Pick<OrkImportResult, 'name'>
  & Partial<Pick<OrkImportResult, 'storedSimulations' | 'desktopPredictions'>>): ImportedSummaryDocument | undefined {
  return imported.storedSimulations?.length || imported.desktopPredictions?.length
    ? structuredClone({ name: imported.name, storedSimulations: imported.storedSimulations ?? [],
      ...(imported.desktopPredictions?.length ? { desktopPredictions: imported.desktopPredictions } : {}) }) : undefined;
}

/**
 * WHICH stored flight results are allowed into a saved `.ork`, and what they
 * look like when they get there.
 *
 * Extracted from App.tsx on 2026-09-08 (docs/AUDIT.md's highest-value
 * extraction). It is 100 % pure — no React, no DOM, no engine handle — and it
 * had ZERO tests, because the only way the suite could reach it was to read
 * App.tsx as text. That inversion is the one `flightPipeline.ts` already
 * records about itself: moving a line failed CI while changing a value written
 * permanently into every user's saved history passed untouched.
 *
 * WHY THE RULES ARE STRICT. Desktop OpenRocket renders a `<flightdata>` block
 * indistinguishably from a result it computed itself — there is no "this came
 * from a stale run" affordance in that UI. So every refusal below is the same
 * judgement: an ABSENT number is honest and a stale one is not, and refusal is
 * the safe direction whenever a check cannot prove the run still describes the
 * design being written. Imported file summaries are a separate preservation
 * path: the writer marks them OUTDATED, never up-to-date or replayable.
 */

/**
 * Restore only what the file actually knows. No replay/design/kernel stamps:
 * an imported summary cannot prove it matches the rebuilt rocket or motors.
 * NaN numeric placeholders render as unknown and persist as null, like older
 * run-history rows. In particular, the import time is NOT the flight time.
 */
export function importedSummaryRuns(imported: Pick<OrkImportResult, 'name'>
  & Partial<Pick<OrkImportResult, 'storedSimulations' | 'configs'>>,
existingRuns: readonly SimRun[] = [], savedConfigs: readonly SavedConfig[] = []): SimRun[] {
  return planSummaryImport(imported, existingRuns, savedConfigs).runs;
}

/**
 * The configuration label a stored simulation was flown in, ONLY when its
 * configuration id names a configuration this file declares (RES-1c). Desktop
 * writes <name> only for a renamed configuration (OrkFlightConfig.name), so an
 * unnamed one gets the label the app shows for it everywhere else —
 * savedConfigLabel's motor-derived "[C6-5]" / "No motors" — from the matched
 * configuration App built (`savedConfigs`), else from the file's own motor
 * designations. Never the simulation's name: that names the flight, not the
 * configuration, and the two were confused before RES-1b.
 *
 * The motor-derived label is a claim about the motors this flight flew, and
 * the configuration's motors are only today's (RES-1d). The exporter keeps an
 * imported summary for a configuration whose motors have since changed and
 * marks it `outdated`; it writes `uptodate` only for an app flight proved to
 * match the configuration's motors (orkFile.ts exportOrk's status line, fed by
 * flightDataForExport's describedMotors). So an unnamed configuration is
 * labelled only from an `uptodate` simulation. A user-given name is not a
 * claim about motors and is recorded whatever the status.
 */
function verifiedConfigLabel(configId: string | null | undefined, status: string | undefined,
  configs: OrkImportResult['configs'] | undefined, savedConfigs: readonly SavedConfig[], tree?: RocketTree): string | undefined {
  if (!configId) return undefined;
  const config = configs?.find((c) => c.id === configId);
  if (!config) return undefined;
  const saved = savedConfigs.find((c) => c.id === configId);
  if (!(saved ? saved.name : config.name) && status !== 'uptodate') return undefined;
  const substituted = saved && !saved.name && Object.entries(config.motors).some(([id, ref]) => {
    const loaded = ownEntry(saved.motors, id);
    if (!loaded?.spec?.designation) return false;
    if (loaded.meta?.orkMotorId && loaded.meta.motorId && loaded.meta.orkMotorId !== loaded.meta.motorId) return true;
    // An exact embedded id names the file's own motor, including custom labels.
    if (ref.exMotorId && ref.exMotorId === loaded.meta?.exMotorId) return false;
    const designation = loaded.spec.designation.trim().toLowerCase();
    const fileDesignation = ref.designation.trim().toLowerCase();
    if (fileDesignation !== designation && stripDelay(fileDesignation).toLowerCase() !== designation) return true;
    // The importer attaches a note to an uncertain match. Recheck those rows
    // for ambiguity even when the chosen catalogue spelling matches the file.
    const match = loaded.openNote && !loaded.meta?.exMotorId && loaded.meta?.motorId ? resolveDbRow(ref).how : null;
    return Boolean(match?.rivals.length)
      || (loaded.meta?.manufacturer && ref.manufacturer !== 'unknown'
        && loaded.meta.manufacturer !== 'EX' && !sameMotorManufacturer(ref.manufacturer, loaded.meta.manufacturer, ref.designation));
  });
  return saved && !substituted ? savedConfigLabel(saved, tree) : savedConfigLabel({ id: config.id, name: config.name,
    isDefault: config.isDefault, motors: {}, unmatchedRefs: config.motors,
    unmatched: Object.values(config.motors).map((ref) => ref.designation) }, tree);
}

interface SummaryImportPlan {
  /** Shared with persistence so one open never restarts partial matching. */
  warningMergeBudget: WarningMergeBudget;
  runs: SimRun[];
  /** Existing rows with additional warning evidence; never consume free slots. */
  updatedRuns: SimRun[];
  /** Local identity for each considered file row, including duplicate rows. */
  summaryIds: string[];
  total: number;
}

export function summaryImportCounts(plan: SummaryImportPlan, saved: readonly SimRun[]) {
  const ids = new Set(saved.map((run) => run.id));
  const added = plan.runs.filter((run) => ids.has(run.id)).length;
  const updated = plan.updatedRuns.filter((run) => saved.some((kept) => kept.id === run.id
    && kept.lastBurnoutOptimalDelayS === run.lastBurnoutOptimalDelayS
    && JSON.stringify(storedWarnings(kept.simWarnings)) === JSON.stringify(storedWarnings(run.simWarnings)))).length;
  const kept = plan.summaryIds.filter((id) => ids.has(id)).length;
  return { added, updated, alreadySaved: kept - added - updated, notKept: plan.total - kept };
}

export function planSummaryImport(imported: Pick<OrkImportResult, 'name'>
  & Partial<Pick<OrkImportResult, 'storedSimulations' | 'configs' | 'tree'>>,
existingRuns: readonly SimRun[] = [],
/** The matched configurations App built from this same file, for unnamed configurations' labels. */
savedConfigs: readonly SavedConfig[] = []): SummaryImportPlan {
  const warningMergeBudget = createWarningMergeBudget();
  const ids = new Map<string, string>();
  const identities = new Map<string, string>();
  const fingerprints = new Map<string, string>();
  const legacyIdentities = new Map<string, string>();
  const legacyFingerprints = new Map<string, string>();
  const untaggedIdentities = new Map<string, string>();
  const untaggedFingerprints = new Map<string, string>();
  const identity = (id: string, fingerprint: string) => JSON.stringify([id, fingerprint]);
  for (const run of existingRuns) {
    const summary = summaryOf(run);
    const fingerprint = summaryFingerprint(run.flightConfigId, summary);
    const legacy = summaryFingerprint(run.flightConfigId, summary, true);
    legacyIdentities.set(identity(run.importedRunId ?? run.id, legacy), run.id);
    legacyFingerprints.set(legacy, run.id);
    ids.set(run.id, fingerprint);
    identities.set(identity(run.importedRunId ?? run.id, fingerprint), run.id);
    fingerprints.set(fingerprint, run.id);
    if (summary.firstOpeningAirspeed === undefined) {
      untaggedIdentities.set(identity(run.importedRunId ?? run.id, legacy), run.id);
      untaggedFingerprints.set(legacy, run.id);
    }
  }
  const simulations = imported.storedSimulations ?? [];
  const summaryIds: string[] = [];
  const rows = new Map(existingRuns.map((run) => [run.id, run]));
  const updatedRuns = new Map<string, SimRun>();
  // Resolve identities in file order, then choose additions using free slots.
  // Existing history never moves or loses a row to an import.
  const runs = simulations.flatMap((sim): SimRun[] => {
    const fd = sim.data;
    const runId = fd.runId ? boundedOrkRunId(fd.runId) : undefined;
    const fingerprint = summaryFingerprint(sim.configId, fd);
    const flightConfig = verifiedConfigLabel(sim.configId, sim.status, imported.configs, savedConfigs, imported.tree);
    const duplicate = runId ? identities.get(identity(runId, fingerprint))
      ?? (ids.get(runId) === fingerprint ? runId : undefined)
      : fingerprints.get(fingerprint);
    const legacy = summaryFingerprint(sim.configId, fd, true);
    const byLegacyId = fd.firstOpeningAirspeed === undefined ? legacyIdentities : untaggedIdentities;
    const byLegacyFingerprint = fd.firstOpeningAirspeed === undefined ? legacyFingerprints : untaggedFingerprints;
    const matching = duplicate ?? (runId ? byLegacyId.get(identity(runId, legacy)) : byLegacyFingerprint.get(legacy));
    if (matching !== undefined) {
      summaryIds.push(matching);
      const previous = rows.get(matching)!;
      const simWarnings = mergeImportedWarnings(matching, previous.simWarnings, fd.simWarnings, warningMergeBudget);
      // A row stored before its configuration could be verified (RES-1b and
      // earlier, or an unnamed configuration before RES-1c) gains the identity
      // this open proves. Same fingerprint, so the same configuration id.
      const verify = verifiesStoredRow(previous, flightConfig);
      const taggedSpeed = upgradedOpeningSpeed(previous, fd);
      const taggedDelay = upgradedLastBurnoutDelay(previous, fd);
      if (taggedSpeed) {
        const sourceId = previous.importedRunId ?? previous.id;
        untaggedIdentities.delete(identity(sourceId, legacy));
        if (untaggedFingerprints.get(legacy) === matching) untaggedFingerprints.delete(legacy);
        identities.set(identity(sourceId, fingerprint), matching);
        fingerprints.set(fingerprint, matching);
      }
      if (simWarnings !== previous.simWarnings || verify || taggedSpeed || taggedDelay) {
        const enriched = { ...previous, simWarnings, ...verify, ...taggedSpeed, ...taggedDelay };
        rows.set(matching, enriched);
        updatedRuns.set(matching, enriched);
      }
      return [];
    }
    let id = runId ?? boundedOrkRunId(`ork-summary-v1:${fingerprint}`);
    // IDs are file-supplied, not globally unique. Preserve both conflicting
    // reports, and retain the source ID so subsequent opens recognize the pair.
    if (ids.has(id)) {
      const base = boundedOrkRunId(`ork-summary-conflict-v1:${identity(id, fingerprint)}`);
      id = base;
      for (let suffix = 1; ids.has(id); suffix++) id = `${base}:${suffix}`;
    }
    ids.set(id, fingerprint);
    identities.set(identity(runId ?? id, fingerprint), id);
    fingerprints.set(fingerprint, id);
    summaryIds.push(id);
    // A configuration and its conditions describe the design on disk, not
    // necessarily this historical flight. No per-run motor/conditions snapshot
    // is stored in the tag, so leave those fields unknown, including on resave.
    const run: SimRun = {
      id, when: NaN, rocket: imported.name,
      importedSummary: true,
      ...(runId ? { importedRunId: runId } : {}),
      motor: '', manufacturer: '', motorDiameterMm: NaN,
      delayS: NaN,
      ...(flightConfig !== undefined ? { flightConfig, importedConfigVerified: true as const } : {}),
      ...(sim.configId ? { flightConfigId: sim.configId } : {}),
      aeroModel: fd.aeroModel,
      ...(fd.simWarnings !== undefined ? { simWarnings: restoredWarnings(fd.simWarnings, warningMergeBudget.evidence) } : {}),
      ...(fd.rogersKbf !== undefined ? { rogersKbf: fd.rogersKbf } : {}),
      ...(fd.hybridBand ? { hybridBand: fd.hybridBand } : {}),
      maxAltitude: fd.maxAltitude ?? NaN, maxVelocity: fd.maxVelocity ?? NaN,
      maxAcceleration: fd.maxAcceleration ?? NaN, maxMach: fd.maxMach ?? NaN,
      timeToApogee: fd.timeToApogee ?? NaN, totalFlightTime: fd.flightTime ?? NaN,
      groundHitVelocity: fd.groundHitVelocity ?? NaN,
      rodExitVelocity: fd.launchRodVelocity ?? null,
      velocityAtDeployment: (fd.firstOpeningAirspeed === undefined ? fd.storedDeploymentSpeed ?? fd.deploymentVelocity : fd.firstOpeningAirspeed) ?? null,
      ...(fd.desktopDeploymentSpeed ? { storedDeploymentBasis: 'last-ground-speed' as const } : {}),
      ...(fd.firstOpeningAirspeed !== undefined ? { lastDeploymentGroundSpeed: fd.deploymentVelocity ?? null }
        : fd.storedDeploymentSpeed !== undefined ? { storedDeploymentBasis: 'unknown' as const,
          ...(fd.deploymentVelocity === undefined ? {} : { lastDeploymentGroundSpeed: fd.deploymentVelocity }) } : {}),
      optimumDelayS: (fd.primaryMountOptimumDelay === undefined ? fd.optimumDelay : fd.primaryMountOptimumDelay) ?? null,
      lastBurnoutOptimalDelayS: fd.primaryMountOptimumDelay === undefined ? null : fd.optimumDelay ?? null,
      recommendedDelayS: null,
      timeToBurnout: null, timeToRodDeparture: null, thrustToWeightAtRod: null,
      launchMass: null, rodExitAoa: null, launchCG: null, launchCP: null,
      launchStaticMarginCal: null, altitudeAtDeployment: null,
      landingRate: null, safeLandingRate: null, safeLiftoffSpeed: null,
      safeThrustToWeight: null, safeDeployment: null, staticMarginOk: null, weathercockRisk: null,
      windAvg: NaN, execMs: NaN,
      comments: 'Summary imported from .ork; historical motor, delay, launch conditions, flight date, safety assessment and replay evidence are unknown.',
      commentLevels: ['info'],
      commentTypes: ['imported-summary'] satisfies NoteType[],
    };
    rows.set(id, run);
    warningMergeBudget.rowCounts.set(id, run.simWarnings?.length ?? 0);
    return [run];
  });
  for (const run of existingRuns) {
    const update = updatedRuns.get(run.id);
    if (update) warningMergeBudget.preparedUpdates.set(run.id, { before: run.simWarnings, after: update.simWarnings });
  }
  return {
    warningMergeBudget,
    runs: runs.slice(0, Math.max(0, MAX_RUNS - existingRuns.length)).map((run) => rows.get(run.id)!),
    updatedRuns: existingRuns.flatMap((run) => updatedRuns.has(run.id) ? [updatedRuns.get(run.id)!] : []),
    summaryIds, total: simulations.length,
  };
}

export interface FlightDataForExportInput {
  /** Stage structure shared by the configurations being exported. */
  tree?: RocketTree;
  /** FC-4: qualify against this owner's effective inputs, including null/detached. */
  configurationState?: (id: string | null, refusedMountIds?: readonly string[]) => Pick<DesignMatchKey,
    'designKey' | 'positionKeys' | 'fileKey' | 'nozzleShareDesignKeys' | 'mountPaths' | 'hasNozzle' | 'requiresPhysicsRevision' | 'physicsRevisions'> & {
    motors: [string, MountMotor][];
    hardwareDeltaKg?: number;
    /** Deferred until design, conditions, model and revision checks pass. */
    getHardwareDeltaKg?: () => number;
  };
  /** Historical fallback belongs exclusively to this opened document. */
  importedDocument?: ImportedSummaryDocument;
  /** Newest first — the first qualifying run per configuration wins. */
  runs: readonly SimRun[];
  savedConfigs: readonly SavedConfig[];
  activeConfigId: string | null;
  /** The live working set, used for the ACTIVE configuration. */
  assigned: readonly [string, MountMotor][];
  /** Working unresolved references take precedence over the stored active set. */
  unmatchedRefs?: Readonly<Record<string, OrkMotorRef>>;
  /**
   * The build's refusals: mounts of the working set Launch left off the
   * rocket (App's `refusedMountIds`). For the ACTIVE configuration only,
   * because App builds no other; another configuration's come from its run
   * (SimRun.refusedMountIds).
   */
  refusedMountIds?: readonly string[];
  /** Ids of the mounts that exist right now. */
  mountIds: readonly string[];
  /** `shortHash(physicsKey)` — the design as the runs stamped it. */
  designKey: string;
  /** `conditionsKeyOf(launch)`. */
  conditionsKey: string;
  /**
   * The aero model the design is on NOW. Typed as the union rather than
   * `string` so a caller cannot pass a mode `runMatchesModel` has never heard
   * of — the check would then silently refuse every run, which reads as "no
   * results to export" rather than as the bug it is.
   */
  model: { aeroMode: 'classic' | 'supersonic' | 'auto' | 'hybrid'; effectiveKbf: boolean; autoSupersonic: boolean };
  /** Whether ANY stage carries a nozzle exit diameter. */
  hasNozzle: boolean;
  /** Tree-only, so it also covers runs from inactive motor configurations. */
  requiresPhysicsRevision?: boolean;
  physicsRevisions?: readonly string[];
  /**
   * simReport's `motorSetKeyOf` — the SAME function Launch stamps a run with.
   * Passed in rather than imported so a test can hand each configuration a key
   * of its own and exercise one rule at a time.
   */
  motorSetKeyOf: (motors: [string, MountMotor][], hardwareDeltaKg: number) => string;
  hardwareDeltaKg: number;
  /**
   * treeModel's `primaryMountOf` over the tree as it stands: the mount whose
   * motor a run's `delayS` describes. Passed in so this module needs no tree.
   */
  primaryMountOf: (mountIds: readonly string[]) => string | null;
}

/** What a stored run says about the configuration it names. */
interface DescribedMotors {
  /** Every motor of the configuration: what its key covers and the file names. */
  motors: [string, MountMotor][];
  /** Complete evidence checked against the same expected vector as design matching. */
  resolution: DelayResolution;
}

function refusalsAtCurrentMounts(run: SimRun, refused: readonly string[], paths: ReadonlyMap<string, string>,
  sameSessionDesign: boolean): string[] | null {
  const delays = validDelayResolution(run.delayResolution) ? run.delayResolution.mounts : [];
  const loadout = validBatchMounts(run.batchMounts) ? run.batchMounts : [];
  const ids = new Map([...paths].map(([id, path]) => [path, id]));
  const current: string[] = [];
  for (const id of refused) {
    const at = run.refusedMountIds?.indexOf(id) ?? -1;
    const path = run.refusedMountPaths?.[at] ?? loadout.find(mount => mount.mountId === id)?.mountPath
      ?? delays.find(mount => mount.mountId === id)?.mountPath;
    const mapped = path === undefined ? (sameSessionDesign && paths.has(id) ? id : undefined) : ids.get(path);
    if (mapped === undefined) return null;
    current.push(mapped);
  }
  return current;
}

/**
 * The motors a stored run flew, read from the configuration it names — when
 * the run still describes that configuration: this design, these conditions,
 * this model and kernel, these motors and delay policies. null for a run that
 * does not. A run with no configuration id
 * describes the working set of a design that has none (`activeConfigId`
 * null); `flightDataForExport` writes no such run, `flownAutoDelays` reads one.
 */
function describedMotors(r: SimRun, input: FlightDataForExportInput, evidence: 'delay' | 'summary'): DescribedMotors | null {
  // Batch loadouts are independent flights, including legacy rows stamped
  // with the design configuration's id. Never reuse them as that flight.
  if (r.batch === true) return null;
  const {
    savedConfigs, activeConfigId, assigned, mountIds, conditionsKey, model, hasNozzle,
    motorSetKeyOf, hardwareDeltaKg,
  } = input;
  const cfg = r.flightConfigId ? savedConfigs.find((c) => c.id === r.flightConfigId) : undefined;
  if (r.flightConfigId ? !cfg : activeConfigId !== null) return null;
  const active = !cfg || cfg.id === activeConfigId;
  // Another owner's refusals come from its saved run. Resolve them before
  // checking the effective nozzle shares and revision flags for that owner.
  let refused = active ? input.refusedMountIds : r.refusedMountIds;
  let effective = input.configurationState?.(cfg?.id ?? null, refused);
  const { positioned } = runComparisonKeys(r, effective ?? input);
  const paths = positioned ? effective?.mountPaths : undefined;
  if (positioned && !paths) return null;
  if (!active && paths && refused?.length) {
    const mapped = refusalsAtCurrentMounts(r, refused, paths, runMatchesSessionDesignKey(r, effective ?? input));
    if (!mapped) return null;
    refused = mapped;
    effective = input.configurationState?.(cfg.id, refused);
  }
  // Dec26:BX26-1: the same evidence as the Current mark, so that a flight of this design opened from its file keeps its result and delay.
  const { saved } = runComparisonKeys(r, effective ?? input);
  if (!sameFlownDesign(r, effective ?? input)) return null;
  if (!r.conditionsKey || !sameConditions(r.conditionsKey, conditionsKey)) return null;
  // The model too. Without this a run the app itself marks "flown on a
  // different model" would be written into the file as that configuration's
  // up-to-date result — the exact authoritative-looking wrong number this
  // guard exists to prevent. UNKNOWN (a run predating the field) is a refusal
  // here, as everywhere the numbers travel.
  if (runMatchesModel(r, model) !== true) return null;
  // And the kernel's own physics: the v0.119 nozzle stamp and the K9/K15
  // revision. None of the three input keys can see a kernel change. Both
  // result export and Auto-delay reuse require tree and nozzle revisions.
  // Atmosphere-only revisions refuse flight-data export, but keep the flown
  // Auto delay rather than replacing a saved flight input with a provisional one.
  // Both write recorded evidence without replaying the flight series.
  if (!runCarriesNozzleStamp(r, { hasNozzle: effective?.hasNozzle ?? hasNozzle, ...model })) return null;
  if (!runCarriesPhysicsRevision(r, { ...(effective ?? input), ...model },
    { includeModelRevisions: evidence === 'summary', includeSeriesRevisions: false })) return null;
  // The motor set is compared against the CONFIGURATION's own motors, not the
  // live working set: a user who has since switched configurations must still
  // be able to export the results of the others.
  //
  // Filtered by the current mounts, the same predicate as `assigned`: since
  // the write-back (configSync) a configuration's `motors` is the working set
  // verbatim and can hold a stale id that the run's key — stamped from
  // `assigned` — never had. Refusal is the safe direction, but a needless one
  // loses that configuration's stored result from the file.
  const cfgMotors: [string, MountMotor][] = effective ? effective.motors.filter(([id]) => mountIds.includes(id)) : active
    ? [...assigned]
    : Object.entries(cfg.motors).filter(([id]) => mountIds.includes(id));
  // A weighing can legitimately contribute zero (including refused weights).
  // Match the owner's current calculation, never the presence of the field.
  const primary = input.primaryMountOf(cfgMotors.map(([id]) => id));
  const padMassKg = cfgMotors.find(([id]) => id === primary)?.[1].padMassKg;
  const ownerDelta = active ? hardwareDeltaKg : effective?.getHardwareDeltaKg?.() ?? effective?.hardwareDeltaKg;
  if (!active && ownerDelta === undefined && typeof padMassKg === 'number' && padMassKg > 0) return null;
  const delta = ownerDelta ?? 0;
  if (paths && cfgMotors.some(([id]) => !paths.has(id))) return null;
  const keyedMotors: [string, MountMotor][] = paths ? cfgMotors.map(([id, motor]) => [paths.get(id)!, motor]) : cfgMotors;
  if (!Number.isFinite(delta) || saved.motorSetKey !== motorSetKeyOf(keyedMotors, delta)) return null;
  const scaledMounts = cfgMotors.filter(([, motor]) => (motor.spec as RepairedMotorSpec).curveScale).map(([id]) => id);
  if (!hasScaledCurveEvidence(saved.motorDataKey, r.motorDataKeys, scaledMounts)) return null;
  if (saved.motorDataKey !== undefined && saved.motorDataKey !== motorDataKeyOf(keyedMotors)) return null;
  if (!positioned && !motorDataKeysMatch(r.motorDataKeys,
    Object.fromEntries(cfgMotors.map(m => [m[0], motorDataKeyOf([m])])))) return null;
  const resolution = delaysAtCurrentMounts(r, paths);
  // Unknown ignition events are refused in every configuration by the shared
  // expected-vector rule.
  // A restored Auto selection can still export the charge it verifiably flew.
  if (!resolutionMatchesPolicy(resolution, expectedDelayMountsOf(cfgMotors, refused, input.tree),
    { allowLegacyAuto: true })) return null;
  return { motors: cfgMotors, resolution };
}

/** One complete qualifying run supplies every Auto delay in a configuration. */
export function flownAutoDelays(input: FlightDataForExportInput): Record<string, Record<string, number>> {
  const out = lookupTable<Record<string, number>>({});
  const matched = new Set<string>();
  for (const r of input.runs) {
    // Create/Delete can change ownership without changing the working set.
    // Reuse only Auto evidence, through all the same match guards; never
    // reassign historical results or revive a deleted configuration's result.
    const keys = [r.flightConfigId ?? ''];
    if (input.activeConfigId !== null && input.activeConfigId !== keys[0]) keys.push(input.activeConfigId);
    else if (r.flightConfigId && input.activeConfigId === null
        && !input.savedConfigs.some(c => c.id === r.flightConfigId)) keys.push('');
    for (const key of keys) {
      if (matched.has(key)) continue;
      const described = describedMotors({ ...r, flightConfigId: key || undefined }, input, 'delay');
      if (!described) continue;
      // A newer verified plugged flight supersedes a historical Auto charge.
      matched.add(key);
      const autos = described.resolution.mounts.filter((m) => m.mode === 'auto');
      if (autos.length) out[key] = lookupTable(Object.fromEntries(autos.map((m) => [m.mountId, readDelay(m.flownDelay)])));
    }
  }
  return out;
}

function hasUnmatchedRefs(refs: FlightDataForExportInput['unmatchedRefs'], mountIds: readonly string[], assigned: (id: string) => boolean): boolean {
  return Object.keys(refs ?? {}).some(id => mountIds.includes(id) && !assigned(id));
}

export function flightDataForExport(
  input: FlightDataForExportInput, autoDelays = flownAutoDelays(input), notes?: string[], includeWorkingNote = true,
): Record<string, OrkExportFlightData> {
  const out = lookupTable<OrkExportFlightData>({});
  let workingFlightOmitted = false;
  for (const r of input.runs) {
    if (!r.flightConfigId) {
      if (notes && includeWorkingNote && !workingFlightOmitted && !input.refusedMountIds?.length && !r.refusedMountIds?.length
        && !hasUnmatchedRefs(input.unmatchedRefs, input.mountIds, id => input.assigned.some(([mount]) => mount === id))
        && describedMotors(r, input, 'summary')) {
        notes.push('This copy leaves out the flight result from Working settings. The result stays in Saved simulations. Save a flight configuration and launch it to include its result.');
        workingFlightOmitted = true;
      }
      continue;
    }
    if (out[r.flightConfigId]) continue;
    const described = describedMotors(r, input, 'summary');
    if (!described) continue;
    const { motors, resolution } = described;
    // Against EVERY motor, not the ones that flew: the file names a refused
    // motor too, and desktop OpenRocket would show a flight without it as the
    // result of a configuration with it. So for a configuration with a
    // refused motor the file names the delays its Auto flew (flownAutoDelays)
    // and carries no flight data.
    if (!resolutionMatchesPolicy(resolution, delayMountsOf(motors, undefined, input.tree), { allowLegacyAuto: true })) continue;
    const contextOf = mountDelayContexts(input.tree, motors);
    if (!motors.every(([id, mm]) => {
      const { delay: named } = orkMotorDelay(mm, ownEntry(ownEntry(autoDelays, r.flightConfigId!), id), contextOf(id, mm));
      return readDelay(resolution.mounts.find((m) => m.mountId === id)!.flownDelay) === named;
    })) continue;
    const active = r.flightConfigId === input.activeConfigId;
    const cfg = input.savedConfigs.find(c => c.id === r.flightConfigId);
    const refs = active ? input.unmatchedRefs : cfg?.unmatchedRefs;
    if (hasUnmatchedRefs(refs, input.mountIds,
      id => active ? input.assigned.some(([mount]) => mount === id) : Object.hasOwn(cfg?.motors ?? {}, id))) {
      if (notes && !notes.includes(ORK_PARTIAL_MOTOR_FLIGHT_NOTE)) notes.push(ORK_PARTIAL_MOTOR_FLIGHT_NOTE);
      continue;
    }
    out[r.flightConfigId] = summaryOf(r);
  }
  return preserveImportedFlightSummaries(input.importedDocument, input.savedConfigs, out, notes);
}

/** Surviving file-owned summaries are historical, and any qualifying app flight takes precedence. */
export function preserveImportedFlightSummaries(
  document: ImportedSummaryDocument | undefined, configs: readonly { id: string }[],
  out = lookupTable<OrkExportFlightData>({}),
  notes?: string[],
): Record<string, OrkExportFlightData> {
  const configIds = new Set(configs.map(c => c.id));
  let displaced = 0;
  for (const sim of document?.storedSimulations ?? []) {
    if (!sim.configId || !configIds.has(sim.configId)) continue;
    if (out[sim.configId]) {
      if (out[sim.configId]!.importedSummary) displaced++;
      continue;
    }
    const data = { ...sim.data, importedSummary: true };
    if (data.primaryMountOptimumDelay === undefined && Number.isFinite(data.optimumDelay)) {
      data.primaryMountOptimumDelay = data.optimumDelay;
      delete data.optimumDelay;
    }
    // A browser session may already hold an older imported app summary.
    if (data.firstOpeningAirspeed === undefined && data.storedDeploymentSpeed === undefined && !data.desktopDeploymentSpeed && data.deploymentVelocity != null) {
      data.storedDeploymentSpeed ??= data.deploymentVelocity;
      delete data.deploymentVelocity;
    }
    out[sim.configId] = data;
  }
  const desktop = document?.desktopPredictions?.length ?? 0;
  if (notes && (desktop || displaced)) {
    const desktopNote = desktop ? `The file you opened held ${desktop} stored ${desktop === 1 ? 'prediction' : 'predictions'} of desktop OpenRocket. This copy does not; run the simulations again in desktop OR if you need them, or keep the original file if you still have it.` : '';
    const appNote = displaced ? `This copy leaves out ${displaced} additional app flight ${displaced === 1 ? 'summary' : 'summaries'}. Keep the original .ork, if you still have it, to retain ${displaced === 1 ? 'it' : 'them'}.` : '';
    notes.push([desktopNote, appNote].filter(Boolean).join(' '));
  }
  return out;
}
