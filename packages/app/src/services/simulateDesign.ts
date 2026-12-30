import { normalizeSafetyLimits, type SafetyLimits } from './safetyLimits.js';
import { noteField, noteNameSample, noteText } from './noteField.js';
import { rocketDisplayName } from './fileName.js';
import { configurationMotorLabel, displayMotorManufacturer, flownMotorLabel, type MotorDbEntry } from './motorDb.js';
import { configuredMountMotorLabel, labelCatalogue, mountedDelayEntry, recordedLoadoutMotorNames } from './motorLabels.js';
import { recordedExManufacturer } from './batchLoadout.js';
import { installedMounts } from './flightRunner.js';
import { firingMotors, flownCurveReports, ignitionEvidence } from './flownCurves.js';
import { recordFlightOverrides, type RecordedFlightOverride } from './flightOverrideSummary.js';
import { activeFlightOverrides, inactiveStageNames, resolveFlightState, stageActivenessWith } from './flightState.js';
import type { FlightResult, NozzleTermOptions, OrkRocket, RocketTree } from '@online-openrocket/engine';
import { installedMotorLabel, loadoutRefusalMessage, savedConfigLabel, type MountMotor, type SavedConfig } from '../model/design.js';
import { effectiveAero } from '../prefs/aeroChoice.js';
import { DEFAULT_PREFS } from '../prefs/preferences.js';
import { INITIAL_UNITS, type UnitSelection } from '../prefs/units.js';
import type { OrkMotorRef } from './orkFile.js';
import {
  hasIgnitionSourceStage, ignitionChargeContext, isOnLaunchStage, kernelStageIdByNode, launchMountOf, missingIgnitionCharge,
  motorisedStagesWithNozzle, motorMountPaths, mountMotorCount, stageRecoveryById, stagesWithNozzle, stagesWithRecoveryDevice,
} from '../tree/treeModel.js';
import { APP_VERSION } from '../version.js';
import { LEGACY_PAD_MASS_KEY } from './hardwareMass.js';
import { buildDesign, designSafetyInfo, KERNEL_HANDLES, type BuildHandle, type BuiltDesign, type HandleFactory } from './buildDesign.js';
import {
  deriveLaunchInputs, designBuildInputOf, flightBuildKeyOf, hardwareDeltaKgOf, legacyPadMassStepOf, mountNamesOf, provenanceKeyOf,
  refusedMountIdsOf, type AeroState, type Assigned, type DesignState, type LaunchDerivation,
} from './designDerivation.js';
import { aeroModelFor, rogersKbfFor, stageMotorInfo } from './flightPipeline.js';
import { flyLaunch, type LaunchFlight } from './flightRunner.js';
import type { WindReserveScan } from './windAngleReserve.js';
import { flyFinishComparison, type FinishComparison, type FinishComparisonControl } from './finishComparison.js';
import { DEFAULT_TIME_STEP_S, flownMaxFlightTimeS, kernelSimOptions, type LaunchConditions } from './launchConditions.js';
import { applyLegacyPadMassStep } from './padMassReconcile.js';
import type { HeldNote } from './notices.js';
import { appendRunComment, buildSimRun, flightStoppedEarly, pressureThrustActive, recordedPositionKeys, type DesignMatchKey, type FreshSimRun, type RunMountPath } from './simReport.js';
import { normalizeFlightAdvisories, type FlightAdvisories } from '../prefs/flightAdvisories.js';
import { padMassTextFor } from './unitText.js';
import type { WeatherSnapshot } from './weatherSnapshot.js';
import { nozzleLoadCaution, withFlownNozzles, type PublishedExitLookup } from './flownNozzles.js';
import { stageMotors } from './nozzleFollow.js';
import { knownUnlitIgnition } from './ignitionEvent.js';
import { nozzleForMountedEx, loadNozzleDb, nozzleDbFailed, publishedExitSync, publishedThroatSync } from './nozzleDb.js';

/**
 * THE LAUNCH, WITH NO REACT MOUNTED (2026-10-01; response-2026-10-01b § 3.2).
 *
 * Two entry points, one path:
 *
 *  - `flyBuiltDesign` is what the Launch button runs — onLaunch's flight and
 *    report, moved here as they stood at 78d3015 (App.tsx:1743-1817). App calls
 *    it with its memoised `built`; nothing in it touches React state, so the
 *    caller decides what lands where (App: `stillFlown`).
 *  - `simulateDesign` is the same Launch for a caller with no React: it derives
 *    (designDerivation.ts), builds (buildDesign.ts), settles a legacy pad mass
 *    the way App's reconcile effect does before any Launch can be pressed, and
 *    then calls `flyBuiltDesign`. So a script, a test or a later API flies what
 *    the button flies — and App.simulate.test.tsx holds the two to the same
 *    bytes on every case it has.
 *
 * App NEVER calls `simulateDesign`. It builds with `resetEngine`, which makes
 * every earlier handle throw "stale engine handle" — and App's `built.rocket`
 * is shared by the drag panel, the mass table and both re-fly paths. That is
 * why the shared path starts at the build, and why App keeps its own guarded
 * reset and `flightHoldsHandle` protocol unchanged.
 *
 * WHAT A HEADLESS RUN DOES NOT SEE (stated, not hidden): App's numbers are the
 * same physics PER INPUTS, and on a user's machine some inputs live in that
 * browser — the downloaded-curve cache, a catalogue overlay from a catalogue
 * check, custom presets and the EX motor library. `simulateFile`
 * (simulateFile.ts) defaults to shipped curves, presets and catalogue rows
 * (2026-10-01), because an overlay's dimensions change a bundled motor's CG.
 * Its importers and matcher receive the shipped catalogue; App's Open keeps
 * their live defaults. An already-parsed design keeps its imported state.
 *
 * A HANDLE THAT HAS SERVED THE DESIGN PAGE IS NOT A DIFFERENT HANDLE. App flies
 * a handle the drag sweep, component table and static analysis have already
 * read; `simulateDesign` flies a fresh one. The kernel's memoisation is per
 * component (engine-java/patches/LEDGER.md), so the two must agree, and
 * simulateDesign.test.ts pins it. If they ever disagree, App's numbers depend
 * on which panels the user opened — an App defect to fix in the kernel or the
 * bridge, never something to copy into this path.
 */

/** App's state as one Launch reads it, with the design already built. */
export interface BuiltLaunchInput<R extends BuildHandle = OrkRocket> {
  measuredDryMassKg?: number | null;
  publishedExit?: PublishedExitLookup;
  mountName?: (name: string) => string;
  boundNumberedMountName?: (name: string) => string;
  /** Frozen onto this run when automatic exit data failed to load. */
  nozzleCaution?: string;
  /** Research switches shared by all probes and the reported flight. */
  nozzleTerms?: NozzleTermOptions;
  compareFinishes?: boolean;
  /** Request inline wind-angle reserve diagnostics for a full report. */
  windReserve?: boolean;
  /** Request the reserve for a full report and return its scan to run after publishing. */
  deferWindReserve?: boolean;
  /** Reported series set; see SimulateDesignOptions.reportSeries. App leaves this absent. */
  reportSeries?: 'full' | 'summary';
  weatherSnapshot?: WeatherSnapshot | null;
  units?: UnitSelection;
  advisoryLimits?: FlightAdvisories;
  safetyLimits?: Partial<SafetyLimits>;
  /** The headless file path supplies the same catalogue that matched its motors. */
  motorCatalogue?: MotorDbEntry[];
  /** App: `built` (this render's). */
  built: BuiltDesign<R>;
  tree: RocketTree;
  mountPaths?: ReadonlyMap<string, RunMountPath>;
  /** What App's memos derived; the caller has already applied the Launch gate. */
  derived: Pick<LaunchDerivation, 'mounts' | 'stageList' | 'effectiveSupersonic'> & {
    assigned: Assigned;
    primaryMountId: string;
  };
  launch: LaunchConditions;
  aero: Pick<AeroState, 'aeroMode' | 'effectiveKbf'>;
  activeConfigId: string | null;
  savedConfigs: SavedConfig[];
  /**
   * The active row is written back on switch or save. Read unresolved
   * references from the working set when it is available.
   */
  working?: { motors: Record<string, MountMotor>; unmatchedRefs: Record<string, OrkMotorRef> };
  /** Captured against the own-settings tree before resolving the flight. */
  flightOverrides?: RecordedFlightOverride[];
  /** App passes its `provenanceKey` memo, the key every comparison uses; never recomputed here. */
  provenance: Pick<DesignMatchKey, 'designKey' | 'motorSetKey' | 'motorDataKey' | 'motorDataKeys' | 'positionKeys' | 'fileKey'>;
  /** App: `() => { if (stillFlown()) setAutoSupersonic(true); }`. Called after the last await. */
  onSupersonicUpgrade: () => void;
  /** App passes none, and that must not change: a Launch has no Stop. */
  signal?: AbortSignal;
  /**
   * The clock the flight's cost is read from (`performance.now` when absent).
   * It does not reach the auto-delay solver's own clock, whose `elapsedMs` is
   * wall time either way — which is why an agreement check strips it.
   */
  now?: () => number;
  /** Absent in App: retain the browser timer yield between auto-delay probes. */
  yieldToUi?: () => Promise<void>;
}

/**
 * Launch, from a built design: fly it (flightRunner.flyLaunch, which owns the
 * Mach probe, the Auto upgrade, the auto delay and the handle protocol) and
 * build the run the report and Saved simulations read. App can defer reserve
 * diagnostics on the flown handle and finish comparisons on separate handles
 * until the main result is visible.
 */
export async function flyBuiltDesign<R extends BuildHandle>(
  input: BuiltLaunchInput<R>,
): Promise<{
  flight: LaunchFlight;
  run: FreshSimRun;
  scanWindReserve?: WindReserveScan;
  compareFinishes?: (control?: FinishComparisonControl) => Promise<FinishComparison | undefined>;
}> {
  const prepared = prepareBuiltLaunch(input);
  const { built, tree, derived, launch, aero, signal, now } = input;
  const { assigned, effectiveSupersonic, primaryMountId } = derived;
  const { aeroMode } = aero;
  const { advisoryLimits, delayEntries, catalogue, mountNames, refusedMountIds } = prepared;
  // The tree supplies ignition sources. Optional host controls are included
  // only when the caller supplies them.
  const flight = await flyLaunch(built.rocket, {
    assigned, tree, candidateDelayEntries: delayEntries, motorCatalogue: catalogue,
    // What the report's delay table and the Auto-delay refusal call each
    // mount: the card heading's own fallback, never the internal id.
    mountNames,
    refusedMountIds,
    hardware: built.hardware,
    primaryMountId,
    simOptions: { ...kernelSimOptions(launch, { ...aero, autoSupersonic: effectiveSupersonic }), ...input.nozzleTerms },
    supersonicSimOptions: { ...kernelSimOptions(launch, { aeroMode: 'supersonic' }), ...input.nozzleTerms },
    aeroMode,
    supersonic: effectiveSupersonic,
    isOnLaunchStage: (id) => isOnLaunchStage(tree, id),
    // Rebuilds the engine handle with the flag on after this callback
    // finishes, so the design's displayed statics follow the flight. The
    // runner calls it after its last await: on a design opened meanwhile it
    // put "M+" on the strip and flew every later flight supersonic.
    onSupersonicUpgrade: input.onSupersonicUpgrade,
    ...(input.reportSeries ? { reportSeries: input.reportSeries === 'summary' && advisoryLimits?.maxAirspeedMs !== undefined
      ? 'full' : input.reportSeries } : {}),
    ...(signal ? { signal } : {}),
    ...(now ? { now } : {}),
    ...(input.yieldToUi ? { yieldToUi: input.yieldToUi } : {}),
  });
  return reportBuiltFlight(input, flight, prepared);
}

function prepareBuiltLaunch<R extends BuildHandle>(input: BuiltLaunchInput<R>) {
  const { built, tree, derived, launch, activeConfigId, savedConfigs } = input;
  const advisoryLimits = normalizeFlightAdvisories(input.advisoryLimits);
  const safetyLimits = normalizeSafetyLimits(input.safetyLimits);
  const weatherSnapshot = structuredClone(input.weatherSnapshot ?? null);
  const launchForReport = structuredClone(launch);
  const units = { ...(input.units ?? INITIAL_UNITS) };
  const refusal = loadoutRefusalMessage(savedConfigs.find(c => c.id === activeConfigId), tree);
  if (refusal) throw new Error(refusal);
  const { mounts, assigned } = derived;
  const mountPaths = input.mountPaths ?? new Map([...motorMountPaths(tree)].map(([id, mountPath]) => [id, { mountPath }]));
  const catalogue = input.motorCatalogue ?? labelCatalogue();
  const delayEntries = new Map(assigned.map(([id, motor]) => [id, mountedDelayEntry(motor, catalogue)]));
  const flightOverrides = input.flightOverrides === undefined ? undefined : structuredClone(input.flightOverrides);
  const activeConfig = activeConfigId === null ? undefined : savedConfigs.find(c => c.id === activeConfigId);
  const inactiveStagesFlown = inactiveStageNames(tree, activeConfig
    && { stageActiveness: stageActivenessWith(tree, activeConfig, Object.fromEntries(assigned)) });
  const configName = activeConfig?.name ? noteText(activeConfig.name) : activeConfig ? '' : undefined;
  const refs = input.working?.unmatchedRefs ?? activeConfig?.unmatchedRefs;
  const unresolvedMotors = (refs && Object.keys(refs).length ? Object.entries(refs)
    .filter(([id]) => mounts.some(m => m.id === id)).map(([, ref]) => ref.designation)
    : input.working ? [] : activeConfig?.unmatched ?? []).map(label => noteField(label, 256));
  const refusedMountIds = refusedMountIdsOf(built.motorFailures);
  const mountNames = mountNamesOf(mounts, input.mountName, input.boundNumberedMountName);
  return { advisoryLimits, safetyLimits, weatherSnapshot, launchForReport, units, mountPaths, catalogue, delayEntries,
    flightOverrides, activeConfig, inactiveStagesFlown, configName, unresolvedMotors, refusedMountIds, mountNames };
}

/** Report a completed Launch or a replay with the same motor, recovery and advisory rules. */
export function reportBuiltFlight<R extends BuildHandle>(
  input: BuiltLaunchInput<R>, flight: LaunchFlight, prepared = prepareBuiltLaunch(input),
) {
  const { built, tree, derived, launch, aero, activeConfigId, provenance } = input;
  const { mounts, stageList, assigned, primaryMountId } = derived;
  const { aeroMode, effectiveKbf } = aero;
  const { advisoryLimits, safetyLimits, weatherSnapshot, launchForReport, units, mountPaths, catalogue, delayEntries,
    flightOverrides, activeConfig, inactiveStagesFlown, configName, unresolvedMotors, refusedMountIds, mountNames } = prepared;
  const { result: res, flownDelayS: flownDelay, usedSupersonic, execMs, delayResolution } = flight;
  for (const record of delayResolution.mounts) {
    const soldDelays = assigned.find(([id]) => id === record.mountId)?.[1].meta.availableDelays;
    if (record.mode === 'auto' && Number.isFinite(record.flownDelay)
        && soldDelays?.length && soldDelays.every(d => !Number.isFinite(d))) record.exception = 'plugged-on-charge';
  }
  // The primary's record is the one `assigned` carries (filtered from the
  // working set, so the same object App's `mountMotors[primaryMountId]` was):
  // ONE source for the motor the report names and the motor that flew. Read
  // after the flight, which has already refused a design with no motor there.
  const installed = installedMounts(assigned, refusedMountIds);
  const ignition = ignitionEvidence(res);
  const firing = firingMotors(res, tree, installed, ignition);
  const firingIds = new Set(firing.map(([id]) => id));
  // Retain the recorded metric scope even when an ignition was on the ground.
  const metricMotors = ignition.ignited.size > 0 ? installed.filter(([id]) => ignition.ignited.has(id)) : firing;
  const reportedId = metricMotors.some(([id]) => id === primaryMountId) ? primaryMountId : metricMotors[0]?.[0] ?? primaryMountId;
  const primary: MountMotor = installed.find(([id]) => id === reportedId)![1];
  const reportedDelay = delayResolution.mounts.find(m => m.mountId === reportedId)?.flownDelay;
  const mountDelays = new Map(delayResolution.mounts.map(record => [record.mountId, record.flownDelay]));
  const purchasedEntries = installed.map(([id, mm]) => {
    const delay = mountDelays.get(id);
    return { ...(delayEntries.get(id) ?? mountedDelayEntry(mm, catalogue)), flownDelay: delay === 'plugged' ? Infinity : delay ?? NaN };
  });
  const installedNames = recordedLoadoutMotorNames(purchasedEntries, catalogue);
  const fitMotorNames = new Map(installed.map(([id, mm], i) => {
    const entry = purchasedEntries[i]!;
    return [id, flownMotorLabel(entry, entry.flownDelay, catalogue) ?? mm.label] as const;
  }));
  // Use the flown setting for display. The purchase name is evidence for fit advisories.
  const configNames = new Map(installed.map(([id], i) => {
    const entry = purchasedEntries[i]!;
    return [id, configurationMotorLabel(entry, entry.flownDelay, catalogue)] as const;
  }));
  const motorDisplayName = configNames.get(reportedId);
  const displayMaker = displayMotorManufacturer(delayEntries.get(reportedId) ?? {});
  const motorDisplayManufacturer = primary.meta.manufacturer === 'EX' && displayMaker !== 'EX' && displayMaker !== ''
    ? displayMaker : undefined;
  const stoppedEarly = flightStoppedEarly(res);
  const charges = stoppedEarly ? ignitionChargeContext(tree, installed) : undefined;
  const cannotIgnite = (id: string, event: string) => knownUnlitIgnition(event, !hasIgnitionSourceStage(tree, id))
    || missingIgnitionCharge(tree, id, event, installed, undefined, charges) !== undefined;
  const frozenMounts = installedNames ? installed.map(([id, motor], i) => {
    const entry = purchasedEntries[i]!;
    const maker = recordedExManufacturer(entry.manufacturerAbbrev, displayMotorManufacturer(entry));
    return {
      mountId: id, mountName: mountNames[id]!, role: id === reportedId ? 'candidate' as const : 'kept' as const,
      motor: installedNames[i]!, count: mountMotorCount(tree, id),
      ...(maker === undefined ? {} : { motorDisplayManufacturer: maker }),
      ...(!firingIds.has(id) ? { ignition: ignition.afterLanding.has(id) ? 'after-landing' as const
        : stoppedEarly && !cannotIgnite(id, motor.ignition.event)
          ? 'flight-stopped' as const : 'never' as const } : {}),
    };
  }) : undefined;
  // Per-stage motor info so booster branches can be safety-checked
  // (a chuteless booster above the high-power line must warn). The branch
  // naming rule, and the reason it is not simply the stage's name, lives
  // with the function in services/flightPipeline.ts.
  const named = ([id, mm]: readonly [string, MountMotor]) => {
    const label = configNames.get(id);
    return [id, label === undefined ? mm : { ...mm, label }] as const;
  };
  const flownFiring = firing.map(named);
  const branchMotors = stageMotorInfo(tree, flownFiring, stageList);
  const partlyLit = firing.length > 0 && firing.length < installed.length;
  const configLabel = () => noteText(savedConfigLabel({ ...activeConfig!, name: null, motors: Object.fromEntries(installed),
    unmatched: undefined, unmatchedRefs: undefined }, tree,
    // The chooser's wording, read from the catalogue this flight used, never from a newer one.
    (motor, id) => partlyLit ? configuredMountMotorLabel(motor, catalogue) : configNames.get(id) ?? motor.label));
  const ignitionDisclosure = !firing.length && installed.length
    ? ignition.afterLanding.size ? ' · no ignition in flight' : ' · did not ignite'
    : '';
  const flightConfig = configName === undefined ? (assigned.length ? 'working settings' : 'none')
    : configName || configLabel() + ignitionDisclosure;
  const flownModel = { aeroModel: aeroModelFor(aeroMode, usedSupersonic), rogersKbf: rogersKbfFor(effectiveKbf, usedSupersonic) };
  const stageOf = kernelStageIdByNode(tree);
  const installedStages = new Set(installed.map(([id]) => stageOf.get(id)));
  const firingStages = new Set(firing.map(([id]) => stageOf.get(id)));
  const configuredExits = stagesWithNozzle(tree).filter(stage => installedStages.has(stage.id));
  const unlitExits = configuredExits.filter(stage => !firingStages.has(stage.id));
  // The configuration identity and override tuples were captured before flight.
  let scanWindReserve: WindReserveScan | undefined;
  const includeWindReserve = input.reportSeries !== 'summary' && (input.windReserve || input.deferWindReserve);
  const run = buildSimRun({
    flownCurves: flownCurveReports(flownFiring, mountNames, catalogue,
      pressureThrustActive(flownModel) ? input.publishedExit : undefined),
    ...(input.measuredDryMassKg === null ? { unweighed: built.hardware.state === 'ok' ? 'airframe' : 'pad' } : {}),
    maxFlightTimeS: flownMaxFlightTimeS(launch),
    weatherSnapshot,
    ...(input.units ? { units } : {}),
    advisoryLimits,
    ...(safetyLimits ? { safetyLimits } : {}),
    advisoryTree: tree,
    advisoryMotors: installed.map(named),
    fitMotorNames,
    motorCatalogue: catalogue,
    ...(input.mountName ? { displayMountName: input.mountName, advisoryMountNames: mountNames } : {}),
    result: res,
    ...(includeWindReserve ? {
      windReserveRocket: built.rocket,
      ...(input.deferWindReserve ? { deferWindReserve: (scan: WindReserveScan) => { scanWindReserve = scan; } } : {}),
    } : {}),
    delayResolution, primaryMountId: reportedId,
    launchMountId: installedLaunchMountOf(tree, mounts, installed) ?? undefined,
    mountPaths,
    batchMounts: frozenMounts,
    completeMotorCount: true,
    ...(metricMotors.length === 0 ? { launchAllUnlit: true } : {}),
    inactiveStagesFlown,
    ...(unresolvedMotors.length ? { unresolvedMotors } : {}),
    // Which of the configuration's motors did not fly: once another
    // configuration is active, nothing else can say (orkFlightData).
    refusedMountIds,
    info: designSafetyInfo(built, safetyLimits),
    motorDisplayName,
    ...(motorDisplayManufacturer !== undefined ? { motorDisplayManufacturer } : {}),
    motor: { ...primary.spec, ejectionDelay: reportedDelay === 'plugged' ? Infinity : reportedDelay ?? flownDelay },
    meta: {
      ...primary.meta,
      // Installed copies across all stages and mounts, including unlit motors and pod copies.
      motorCount: installed.reduce((sum, [id]) => sum + mountMotorCount(tree, id), 0),
    },
    launch: launchForReport,
    rocketName: rocketDisplayName(tree.name),
    execMs,
    stageMotorInfo: branchMotors,
    boosterMotors: flownFiring
      .filter(([id]) => id !== reportedId)
      .map(([id, mm]) => installedMotorLabel(mm.label, mountMotorCount(tree, id))),
    // Both stamps are permanent on the stored run, so both live in
    // services/flightPipeline.ts with their reasoning and their tests —
    // including why `effectiveKbf` and never the raw preference.
    ...flownModel,
    flightConfig,
    ...(flightOverrides !== undefined ? { flightOverrides } : {}),
    // Provenance for the .ork <flightdata> guard: what this flight was
    // computed FROM, so a later export can prove the design, motors and
    // conditions have not moved since — and refuse to write the numbers
    // when they have. Stamped from the SAME key every comparison uses
    // (App's `provenanceKey`), so the two cannot be assembled apart.
    ...(activeConfigId !== null ? { flightConfigId: activeConfigId } : {}),
    designKey: provenance.designKey,
    motorSetKey: provenance.motorSetKey,
    motorDataKey: provenance.motorDataKey,
    motorDataKeys: provenance.motorDataKeys,
    positionKeys: recordedPositionKeys(provenance),
    // What the kernel was handed for each chute — so the report can state
    // the coefficient the verdict rests on, not just the device's name.
    flownRecovery: built.flownRecovery,
    // Matching keeps the nozzle stamp. The report uses the in-flight receipt.
    nozzleStages: motorisedStagesWithNozzle(tree, metricMotors).map((s) => s.name),
    ...(unlitExits.length ? { nozzleReport: {
      applied: configuredExits.filter(stage => firingStages.has(stage.id)).map(stage => stage.name),
      unlit: unlitExits.map(stage => stage.name),
    } } : {}),
    ...(input.nozzleTerms ? { nozzleTerms: input.nozzleTerms } : {}),
    recoveryStages: stagesWithRecoveryDevice(tree),
    recoveryByStage: stageRecoveryById(tree),
  });
  if (built.motorFailures.length) {
    const failed = noteNameSample(built.motorFailures, ({ mountId, text }) =>
      `\u201c${noteField(mountNames[mountId] ?? mountId)}\u201d (${noteField(text).replace(/\.$/, '')})`).replaceAll('|', '/');
    appendRunComment('build-refused-mounts', run,
      `This flight left out the motors on ${failed}. Check these mounts and motor assignments.`, 'info');
  }
  for (const record of delayResolution.mounts.filter(m => m.exception === 'plugged-on-charge')) {
    const note = `${noteText(record.mountName).replace(/\|/g, '/')}: motor sold plugged (no ejection charge). `
      + `Auto flew a hypothetical charge at ${record.flownDelay} s. Recovery follows the design's deployment settings; `
      + 'other motors may also supply charges. Select Plugged on this mount to fly without its charge; '
      + 'recovery that depends on it will not deploy unless you provide another charge or use apogee or altitude electronics.';
    appendRunComment('hypothetical-charge', run, note, 'info');
  }
  if (input.nozzleCaution && pressureThrustActive(flownModel)) {
    appendRunComment('nozzle-data-unavailable', run, input.nozzleCaution, 'caution');
  }
  const compareFinishes = input.compareFinishes === true ? (control?: FinishComparisonControl) => flyFinishComparison(tree, flight, {
    assigned, refusedMountIds, hardware: built.hardware, primaryMountId,
    simOptions: { ...kernelSimOptions(launchForReport, {
      aeroMode: flownModel.aeroModel, effectiveKbf: flownModel.rogersKbf,
    }), ...input.nozzleTerms },
    fly: { hybrid: aeroMode === 'hybrid', supersonic: usedSupersonic, kbf: flownModel.rogersKbf },
  }, control) : undefined;
  return { flight, run, ...(scanWindReserve ? { scanWindReserve } : {}), ...(compareFinishes ? { compareFinishes } : {}) };
}

// ---------------------------------------------------------------------------
// The headless Launch.
// ---------------------------------------------------------------------------

/**
 * The aero model a first visit flies: the stored-preference defaults through
 * the same `effectiveAero` the app reads them with (Rogers Kbf on the classic
 * model), with no Auto upgrade yet. simulateDesign.test.ts pins it to
 * `effectiveAero(DEFAULT_PREFS, null)`.
 */
export const APP_DEFAULT_AERO: AeroState = { ...effectiveAero(DEFAULT_PREFS, null), autoSupersonic: false };

export interface SimulateDesignOptions {
  compareFinishes?: boolean;
  /** Request inline wind-angle reserve diagnostics for a full report. */
  windReserve?: boolean;
  /** Independently disable either nozzle term for a research flight. */
  nozzleTerms?: NozzleTermOptions;
  motorCatalogue?: MotorDbEntry[];
  /** Host display rules for fit warnings and numbered names in flight reports. */
  mountName?: BuiltLaunchInput['mountName'];
  boundNumberedMountName?: BuiltLaunchInput['boundNumberedMountName'];
  /** File-owned EX snapshots on the headless path; no browser library required. */
  publishedExit?: PublishedExitLookup;
  /**
   * C25: the published throat per catalogue motor, for the tail-off research switch
   * (`nozzleTerms.pressureThrustTailoff`). Default: the nozzle database; imported motors have none.
   */
  publishedThroat?: PublishedExitLookup;
  /** API-only dead-holder detection; unsafe with browser macrotask yields. Absent: wait indefinitely. */
  kernelDeadHolderMs?: number;
  /** Optional floor shared by the reported flight, auto-delay probes and Mach probe. */
  minTimeStepS?: number;
  /**
   * Reported flight's series set, default 'full'. 'summary' keeps friendly keys,
   * activeLength, Pl/θl/Px/Py, dΦ, Vz and Vs; it omits ρ,
   * g and all other full-only symbols (atmosphere, forces, coefficients, etc.).
   * The run's load peaks are then null. Mach times Vs supplies airspeed for
   * opening advice and any recorded airspeed peak. A finite positive
   * advisoryLimits.maxAirspeedMs activates the airspeed check and overrides
   * 'summary' with 'full'; that existing host policy remains in place.
   * Rod-exit thrust-to-weight uses the same WGS84 model evaluated at the pad
   * latitude and interpolated height rather than reading the kernel's per-step
   * g (which also follows the rocket's drifting latitude); the difference is
   * at rounding level. The API returns a low
   * thrust-to-weight warning in notes.flight; 129/129 corpus API responses
   * were identical. It returns neither load peaks (maxQ/max q-alpha) nor
   * an airspeed check, and requests summary without advisory limits.
   */
  reportSeries?: 'full' | 'summary';
  /** Optional host yield; the headless barrel supplies a microtask-only default. */
  yieldToUi?: () => Promise<void>;
  advisoryLimits?: FlightAdvisories;
  safetyLimits?: Partial<SafetyLimits>;
  /** The aero model to fly; default APP_DEFAULT_AERO (what a first visit flies). */
  aero?: AeroState;
  /** Where the build gets its handle; default the kernel's own (`resetEngine` + buildTree). */
  handles?: HandleFactory<OrkRocket>;
  /** Cancels the run: rejects at once while it waits its turn for the kernel, else at the flight's next check. */
  signal?: AbortSignal;
  /** The clock the flight's cost is read from (`performance.now` when absent). */
  now?: () => number;
  /** Display units for pad-mass notes and frozen report advice: default INITIAL_UNITS. */
  units?: UnitSelection;
}

export interface SimulateDesignResult {
  /** Display-only comparison. The two additional flights have no saved runs. */
  finishComparison?: FinishComparison;
  /** The ONE flight the report is built from. */
  result: FlightResult;
  /** The run Saved simulations would store (not stored: nothing is persisted). */
  run: FreshSimRun;
  /** What else the flight said: the delay flown, the model, its cost, the delay solve. */
  flight: Omit<LaunchFlight, 'result'>;
  /**
   * App's `autoSupersonic` after this Launch: true once Auto has crossed
   * Mach 0.9 on this design (the next Launch flies supersonic statics, which
   * this function reproduces only when passed `aero.autoSupersonic: true`).
   */
  autoSupersonic: boolean;
  /** What the build said: statics, refusals, the weighed hardware, the chutes as flown. */
  build: Pick<BuiltDesign, 'info' | 'motorFailures' | 'hardware' | 'flownRecovery'>;
  /** The state flown — after the legacy pad-mass settle. */
  state: DesignState;
  /** The full provenance key App would stamp and compare on. */
  provenance: DesignMatchKey;
  /** The build that flew it (APP_VERSION): every answer says which. */
  appVersion: string;
  /**
   * What the legacy pad-mass settle did and why — the notice App shows for it
   * (padMassReconcile's own sentence) — or null when there was nothing to
   * settle. A dropped value moves the apogee, and this is the only place a
   * headless caller is told why (verify-step1 finding 6, 2026-10-01).
   */
  padMassNote: HeldNote | null;
}

/** Why a headless Launch did not fly, by kind, with the app's own words. */
export type SimulateFailureKind =
  /** The design file is refused before it is read (designFile.designFileTooLarge's sentence). */
  | 'file'
  /** The importer refused the file (designFile.designFileOpenFailure's sentence). */
  | 'parse'
  /** The kernel would not build the design: what App shows as its build error, verbatim. */
  | 'build'
  /** No motor on any mount: App's Launch button is disabled. */
  | 'no-motor'
  /** The flight threw: what App shows as its simulation error, verbatim. */
  | 'flight';

export class SimulateDesignError extends Error {
  readonly kind: SimulateFailureKind;
  /** A file's import note, when the refusal came after the open (simulateFile): often the reason. */
  readonly importNote?: { text: string; severity: 'info' | 'warn' | 'error' };
  constructor(
    kind: SimulateFailureKind, message: string,
    options?: { cause?: unknown; importNote?: SimulateDesignError['importNote'] },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'SimulateDesignError';
    this.kind = kind;
    if (options?.importNote) this.importNote = options.importNote;
  }
}

export class KernelUnavailableError extends Error {
  constructor() {
    super('A previous flight on this server instance was stopped part-way; please retry.');
    this.name = 'KernelUnavailableError';
  }
}

/**
 * ONE HEADLESS LAUNCH AT A TIME. A build resets the kernel, which makes every
 * earlier handle throw "stale engine handle" (packages/engine orkEngine.ts),
 * and a flight awaits (the auto-delay solver yields), so two concurrent runs
 * would interleave one's reset into the other's flight. Each run holds the
 * kernel from its build to its return.
 *
 * The chain swallows each run's outcome before the next one waits on it, so a
 * run that rejects (a build error, no motor) never poisons the runs queued
 * behind it. A caller whose signal is already aborted is refused without
 * joining the queue; one aborted while it waits is refused at once, and its
 * turn, when it comes, does nothing.
 *
 * App does not take this lock: it never calls `simulateDesign` (see the header).
 */
let tail: Promise<void> | undefined;
let poisoned = false;

/** A poisoned isolate cannot run another kernel job until it is replaced. */
export function kernelPoisoned(): boolean { return poisoned; }

/** @internal Only tests may discard the queue and poisoned state; production must replace the isolate. */
export function resetKernelForTests(): void {
  tail = undefined;
  poisoned = false;
}

export function withKernel<T>(
  fn: () => Promise<T> | T, signal?: AbortSignal, opts?: { deadHolderMs?: number },
): Promise<T> {
  if (poisoned) return Promise.reject(new KernelUnavailableError());
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  const waiting = tail !== undefined;
  let started = false;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clearTimer = () => { if (timer !== undefined) { clearTimeout(timer); timer = undefined; } };
  const run = (tail ?? Promise.resolve()).then(() => {
    // A timed-out waiter must never touch the static kernel, even if the old
    // holder eventually settles. Poison also refuses already-queued callers.
    if (expired || poisoned) throw new KernelUnavailableError();
    refuseIfAborted(signal);
    started = true;
    clearTimer();
    return fn();
  });
  const next = run.then(() => undefined, () => undefined);
  tail = next;
  void next.then(() => { if (tail === next) tail = undefined; });
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      if (!started) { clearTimer(); reject(abortReason(signal!)); }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (waiting && opts?.deadHolderMs !== undefined) {
      // API-only: a timer can fire only when the event loop is idle. All work
      // inside that lock is microtask-only: yieldToUi returns Promise.resolve(),
      // bypassing autoDelaySolver's setTimeout fallback. A fired timer means
      // no holder is running. Browser yields are macrotasks, so this argument
      // is NOT sound there; the browser must leave this option off.
      timer = setTimeout(() => {
        if (!started) {
          expired = true;
          poisoned = true;
          signal?.removeEventListener('abort', onAbort);
          clearTimer();
          reject(new KernelUnavailableError());
        }
      }, opts.deadHolderMs);
    }
    void run.then(resolve, reject).then(() => {
      clearTimer();
      signal?.removeEventListener('abort', onAbort);
    });
  });
}

/**
 * A cancel, thrown the ONE way every step of a headless run reports it: the
 * caller's abort reason when it is an Error, else an AbortError naming it.
 * `signal.throwIfAborted()` throws a string reason raw, and the flight's own
 * check does exactly that — so a cancel landing mid-flight and one landing in
 * the queue came back as two different things (verify-step1 finding 7).
 */
export function refuseIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortReason(signal);
}

/** The caller's abort reason when it is an Error (what `throwIfAborted` throws), else an AbortError naming it. */
function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  return new DOMException(reason === undefined ? 'The operation was aborted.' : String(reason), 'AbortError');
}

/**
 * Fly a design state the way the Launch button flies it, from the build on.
 * Nothing is persisted: `addRun` and every other write stay with App.
 */
export async function simulateDesign(state: DesignState, opts: SimulateDesignOptions = {}): Promise<SimulateDesignResult> {
  refuseIfAborted(opts.signal);
  await loadNozzleDb();
  // The dead-holder watchdog requires microtask-only yields inside the lock.
  if (opts.kernelDeadHolderMs !== undefined && opts.yieldToUi === undefined) {
    opts = { ...opts, yieldToUi: () => Promise.resolve() };
  }
  return withKernel(async () => {
    const handles = opts.handles ?? KERNEL_HANDLES;
    let rocket: OrkRocket | undefined;
    try {
      return await simulateDesignNow(state, opts, {
        reset: () => handles.reset(),
        setLengthUnit: handles.setLengthUnit?.bind(handles),
        build(tree) {
          rocket = handles.build(tree);
          return rocket;
        },
      });
    } finally {
      // Release while this launch still owns the lock, even if a build or flight threw.
      rocket?.release();
    }
  }, opts.signal, { deadHolderMs: opts.kernelDeadHolderMs });
}

function buildOrThrow(
  state: DesignState, aero: AeroState, handles: HandleFactory<OrkRocket>, opts: SimulateDesignOptions,
): { derived: LaunchDerivation; built: BuiltDesign } {
  const derived = deriveLaunchInputs(state, aero);
  const buildInput = designBuildInputOf({
    tree: state.tree,
    assigned: derived.assigned,
    effectiveKbf: aero.effectiveKbf,
    effectiveSupersonic: derived.effectiveSupersonic,
    hybrid: aero.aeroMode === 'hybrid',
    measuredDryMassKg: state.measured.massKg,
    primaryMountId: derived.primaryMountId,
    currentSetKey: derived.currentSetKey,
    units: opts.units,
  });
  const built = buildDesign({ ...buildInput, displayMountName: opts.mountName,
    boundNumberedMountName: opts.boundNumberedMountName }, handles);
  if ('error' in built) throw new SimulateDesignError('build', built.error);
  return { derived, built };
}

function prepareFlight(input: DesignState, aero: AeroState, handles: HandleFactory<OrkRocket>, opts: SimulateDesignOptions) {
  // audit 2026-10-11, FC-4: every build and re-flight shares this projection.
  const resolved = resolveFlightState(input.tree, input.savedConfigs, input.activeConfigId, input.detachedOverrides ?? {}, input.mountMotors);
  let state = resolved.tree === input.tree && resolved.mountMotors === input.mountMotors ? input : { ...input, ...resolved };
  const storedTree = state.tree;
  const lookup = opts.publishedExit ?? (id => id.startsWith('ex:')
    ? nozzleForMountedEx(id, Object.values(state.mountMotors))?.exitDiameterM ?? null : publishedExitSync(id, opts.motorCatalogue));
  const throatLookup = opts.publishedThroat ?? (id => publishedThroatSync(id, opts.motorCatalogue));
  state = { ...state, tree: withFlownNozzles(storedTree,
    stageMotors(storedTree, deriveLaunchInputs(state, aero).assigned), lookup, throatLookup).tree };
  let { derived, built } = buildOrThrow(state, aero, handles, opts);
  if (built.motorFailures.length) {
    const accepted = withFlownNozzles(storedTree,
      stageMotors(storedTree, derived.assigned, refusedMountIdsOf(built.motorFailures)), lookup, throatLookup).tree;
    if (flightBuildKeyOf(accepted.components) !== flightBuildKeyOf(state.tree.components)) {
      state = { ...state, tree: accepted };
      built.rocket.release();
      ({ derived, built } = buildOrThrow(state, aero, handles, opts));
    }
  }
  // THE LEGACY PAD-MASS SETTLE. App's reconcile effect runs after the first
  // build, before anyone can press Launch: a value keyed 'legacy' (a
  // v0.116/v0.117 session, a bare-form .ork) is re-keyed to the set now loaded
  // or dropped, and App rebuilds because the motors changed. The same decision
  // and the same writes, then the same rebuild. At most one step: after it the
  // record carries no legacy key.
  const step = legacyPadMassStepOf({
    state, derived, hardware: built.hardware, text: padMassTextFor(opts.units ?? INITIAL_UNITS, opts.motorCatalogue),
  });
  return { state, derived, built, step, storedTree, lookup };
}

/** Choose in design order among motors the build actually installed. */
function installedLaunchMountOf(tree: RocketTree, mounts: LaunchDerivation['mounts'], installed: ReturnType<typeof installedMounts>): string | null {
  const ids = new Set(installed.map(([id]) => id));
  return launchMountOf(tree, mounts.flatMap(({ id }) => id && ids.has(id) ? [id] : []));
}

/** Resolve the selected configuration's installed mount and any legacy weighing without flying. */
export async function inspectDesignIdentity(input: DesignState, opts: SimulateDesignOptions): Promise<{
  design: DesignState; mountPath: string | null;
}> {
  const unloaded = { design: input, mountPath: null };
  refuseIfAborted(opts.signal);
  if (!Object.keys(input.mountMotors).length) return unloaded;
  const legacy = Object.values(input.mountMotors).some(m => m.padMassWeighedWith === LEGACY_PAD_MASS_KEY);
  await loadNozzleDb();
  return withKernel(() => {
    try {
      let { state, derived, built, step } = prepareFlight(input, APP_DEFAULT_AERO, KERNEL_HANDLES, opts);
      const design = step ? applyLegacyPadMassStep(input, step) : input;
      if (step) {
        built.rocket.release();
        state = applyLegacyPadMassStep(state, step);
        ({ derived, built } = buildOrThrow(state, APP_DEFAULT_AERO, KERNEL_HANDLES, opts));
      }
      try {
        const refused = input.savedConfigs.find(c => c.id === input.activeConfigId)?.motorLoadoutRefusal;
        const installed = installedMounts(derived.assigned, refusedMountIdsOf(built.motorFailures));
        const id = refused ? null : installedLaunchMountOf(state.tree, derived.mounts, installed);
        return { design, mountPath: id === null ? null : motorMountPaths(input.tree).get(id) ?? null };
      } finally {
        built.rocket.release();
      }
    } catch (error) {
      if (!legacy && error instanceof SimulateDesignError && error.kind === 'build') return unloaded;
      throw error;
    }
  }, opts.signal, { deadHolderMs: opts.kernelDeadHolderMs });
}

async function simulateDesignNow(
  input: DesignState, opts: SimulateDesignOptions, handles: HandleFactory<OrkRocket>,
): Promise<SimulateDesignResult> {
  if (opts.minTimeStepS !== undefined && (input.launch.timeStepS ?? DEFAULT_TIME_STEP_S) < opts.minTimeStepS) {
    input = { ...input, launch: { ...input.launch, timeStepS: opts.minTimeStepS } };
  }
  const refusal = loadoutRefusalMessage(input.savedConfigs.find(c => c.id === input.activeConfigId), input.tree);
  if (refusal) throw new SimulateDesignError('flight', refusal);
  const aero = opts.aero ?? APP_DEFAULT_AERO;
  const prepared = prepareFlight(input, aero, handles, opts);
  const { step, storedTree, lookup } = prepared;
  let { state, derived, built } = prepared;
  if (step) {
    state = applyLegacyPadMassStep(state, step);
    ({ derived, built } = buildOrThrow(state, aero, handles, opts));
  }
  // The Launch gate (App: the button is disabled with no primary mount).
  const { primaryMountId } = derived;
  if (!primaryMountId) throw new SimulateDesignError('no-motor', 'no motor on the primary mount — assign one first');
  const refusedMountIds = refusedMountIdsOf(built.motorFailures);
  const provenance = provenanceKeyOf({
    refusedMountIds,
    physicsKey: derived.physicsKey, tree: state.tree, assigned: derived.assigned,
    hardwareDeltaKg: hardwareDeltaKgOf(built), launch: state.launch, aero,
  });
  const settledDesign = step ? applyLegacyPadMassStep(input, step) : input;
  // Retain the editor design before the solver changes any flight inputs.
  let upgraded = false;
  let flown: Awaited<ReturnType<typeof flyBuiltDesign>>;
  let finishComparison: FinishComparison | undefined;
  try {
    flown = await flyBuiltDesign({
      measuredDryMassKg: state.measured.massKg,
      publishedExit: id => !id.startsWith('ex:') && !opts.publishedExit && nozzleDbFailed() ? undefined : lookup(id),
      mountName: opts.mountName,
      ...(opts.nozzleTerms ? { nozzleTerms: opts.nozzleTerms } : {}),
      boundNumberedMountName: opts.boundNumberedMountName,
      ...(opts.reportSeries ? { reportSeries: opts.reportSeries } : {}),
      windReserve: opts.windReserve,
      units: opts.units,
      advisoryLimits: opts.advisoryLimits,
      safetyLimits: opts.safetyLimits,
      compareFinishes: opts.compareFinishes,
      motorCatalogue: opts.motorCatalogue,
      built,
      tree: state.tree,
      nozzleCaution: nozzleLoadCaution(storedTree,
        stageMotors(storedTree, derived.assigned, refusedMountIds), lookup, aero, nozzleDbFailed()),
      derived: { ...derived, primaryMountId },
      launch: state.launch,
      aero,
      activeConfigId: state.activeConfigId,
      savedConfigs: state.savedConfigs,
      // The working set as App holds it, for the run's configuration label.
      working: { motors: input.mountMotors, unmatchedRefs: input.unmatchedRefs ?? {} },
      flightOverrides: recordFlightOverrides(input.tree,
        activeFlightOverrides(input.savedConfigs, input.activeConfigId, input.detachedOverrides ?? {}),
        input.mountMotors, undefined, [], refusedMountIds),
      provenance,
      onSupersonicUpgrade: () => { upgraded = true; },
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.now ? { now: opts.now } : {}),
      ...(opts.yieldToUi ? { yieldToUi: opts.yieldToUi } : {}),
    });
    if (flown.compareFinishes) {
      finishComparison = await flown.compareFinishes({ signal: opts.signal, yieldToUi: opts.yieldToUi });
    }
  } catch (e) {
    // A cancel is the caller's, not a failed flight: the flight's own abort
    // check threw it, and it is reported as withKernel reports a queued one.
    refuseIfAborted(opts.signal);
    throw new SimulateDesignError('flight', e instanceof Error ? e.message : String(e), { cause: e });
  }
  const { result, ...flight } = flown.flight;
  return {
    result,
    run: flown.run,
    ...(finishComparison ? { finishComparison } : {}),
    flight,
    autoSupersonic: aero.autoSupersonic || upgraded,
    build: { info: built.info, motorFailures: built.motorFailures, hardware: built.hardware, flownRecovery: built.flownRecovery },
    state: settledDesign,
    provenance,
    appVersion: APP_VERSION,
    padMassNote: step?.note ?? null,
  };
}
