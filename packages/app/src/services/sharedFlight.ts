import type { FlightResult } from '@online-openrocket/engine';
import { hasParallelStage } from '../tree/treeModel.js';
import type { DelayResolution } from './autoDelaySolver.js';
import { throwIfAborted } from './abortSignal.js';
import { recordedPrimaryMountId } from './batchLoadout.js';
import { refusedMountIdsOf } from './designDerivation.js';
import { effectiveSafetyLimits } from './safetyLimits.js';
import { installedMounts, reflyRun, type AeroFlags } from './flightRunner.js';
import { kernelSimOptions } from './launchConditions.js';
import { validRunExportContext } from './runExportContext.js';
import { PHYSICS_REVISION, replayMountsForRun, runMatchesReplayDesign, type DesignMatchKey, type SimRun } from './simReport.js';
import { reportBuiltFlight, type BuiltLaunchInput } from './simulateDesign.js';

export interface SharedFlight {
  run: SimRun & { sharedAtLatitudeDeg: 45 };
  result: FlightResult;
  singleStage: boolean;
}

type ReplayBuild = BuiltLaunchInput & { provenance: DesignMatchKey };
export interface BundleReplay {
  input: ReplayBuild | null;
  restore: AeroFlags;
  nozzlePending: boolean;
  nozzleCautionFor: (aero: Pick<DesignMatchKey, 'aeroMode' | 'effectiveKbf'>) => string | undefined;
  flightHoldsHandle: { current: boolean };
  hold: () => () => void;
  afterPaint: () => Promise<void>;
  stillMatches: () => boolean;
}

const changed = 'The design, motors or launch settings no longer match this run.';
export const replayAdvice = 'Press Launch and export the new run, or include the coordinates.';
export const batchReplayAdvice = 'This is a Batch run. Press Launch and export that run, or include the coordinates.';

export class BundleReplayBusy extends Error {}

/** Validate the original receipt for replay only. No probe results go to the report. */
function flownSettings(resolution: DelayResolution): DelayResolution {
  return {
    policy: resolution.policy, probes: 0, elapsedMs: 0,
    mounts: resolution.mounts.map(({ mountId, mountName, motorIdentity, mode, flownDelay, constraint,
      group, customDelay, pluggedOnly, exception }) => ({
      mountId, mountName, motorIdentity, mode, flownDelay, constraint, group, customDelay, pluggedOnly, exception,
      status: mode === 'auto' ? 'resolved' : 'fixed', rawOptimum: null, recommendedDelay: null,
      burnoutTime: null, apogeeTime: null, branchId: null, branchName: null,
    })),
  };
}

/** One synchronous kernel call after paint. The caller owns only the returned copy. */
export async function prepareSharedFlight(source: SimRun, readReplay: () => BundleReplay, signal: AbortSignal): Promise<SharedFlight> {
  if (source.batch) throw new Error(batchReplayAdvice);
  if (source.importedSummary) throw new Error('An imported summary has no flight to replay.');
  if (source.physicsRevision !== PHYSICS_REVISION) throw new Error('This run used a different version of the simulation physics.');
  throwIfAborted(signal);
  const initial = readReplay();
  if (!initial.nozzlePending && !initial.flightHoldsHandle.current && (!initial.input || !initial.stillMatches())) {
    throw new Error(changed);
  }
  await initial.afterPaint();
  throwIfAborted(signal);
  // Render may have replaced the build while this request yielded. Read and
  // check the committed build before taking the hold for the synchronous flight.
  const replay = readReplay();
  const { input, flightHoldsHandle, restore } = replay;
  if (replay.nozzlePending) throw new BundleReplayBusy('The nozzle data is still loading.');
  if (flightHoldsHandle.current) throw new BundleReplayBusy('A flight is running.');
  if (!input || !replay.stillMatches()) throw new Error(changed);
  const { built, tree, derived, provenance } = input;
  const { assigned } = derived;
  const refusedMountIds = refusedMountIdsOf(built.motorFailures);
  const installed = installedMounts(assigned, refusedMountIds);
  const ids = new Set(installed.map(([id]) => id));
  const primary = recordedPrimaryMountId(source, derived.primaryMountId);
  const supersonic = source.aeroModel === 'supersonic' || source.aeroModel === 'auto-supersonic';
  const hybrid = source.aeroModel === 'hybrid';
  const effectiveKbf = source.rogersKbf ?? restore.kbf;
  const model = { aeroMode: hybrid ? 'hybrid' : supersonic ? 'supersonic' : 'classic', effectiveKbf } as const;
  if (!runMatchesReplayDesign(source, { ...provenance, ...model, autoSupersonic: false },
    installed, primary, tree, provenance.delayMounts.filter(m => ids.has(m.mountId)))) throw new Error(changed);
  const { primaryMountId, delayResolution } = replayMountsForRun(source, tree, primary);
  if (!delayResolution) throw new Error(changed);
  const context = validRunExportContext(source.exportContext) ? source.exportContext : null;
  const recorded = context?.launch ?? input.launch;
  const launch = { ...recorded, temperatureC: recorded.temperatureC ?? null, pressureHPa: recorded.pressureHPa ?? null,
    maxFlightTimeS: source.maxFlightTimeS, latitudeDeg: 45, longitudeDeg: 0 };
  const release = replay.hold();
  flightHoldsHandle.current = true;
  try {
    let report: SimRun | undefined;
    const result = reflyRun(built.rocket, {
      assigned, tree, hardware: built.hardware, refusedMountIds, primaryMountId, delayResolution,
      delayS: source.delayS, motorIdentityVerified: true, simOptions: kernelSimOptions(launch, model),
      fly: { supersonic, hybrid, kbf: effectiveKbf }, restore,
      onResult: result => {
        // The build's warnings also include the app's airframe and motor checks.
        const { warningTexts: _warningTexts, ...statics } = built.rocket.staticInfo();
        report = reportBuiltFlight({
          ...input, launch, aero: { ...model, aeroMode: source.aeroModel === 'auto-supersonic' ? 'auto' : model.aeroMode },
          // The editor's build carries the limits set in Preferences now; the verdicts belong to the run's own.
          built: { ...built, info: { ...built.info, ...statics, safetyLimits: source.safetyLimits,
            stabilityFloorCal: built.stabilityFloorFor?.(effectiveSafetyLimits(source.safetyLimits).minStaticMargin) ?? built.info.stabilityFloorCal } },
          nozzleCaution: replay.nozzleCautionFor(model),
          derived: { ...derived, primaryMountId }, weatherSnapshot: context?.weather,
          safetyLimits: source.safetyLimits, advisoryLimits: source.advisoryLimits,
          flightOverrides: source.flightOverrides, compareFinishes: false, deferWindReserve: false, windReserve: true,
        }, { result, usedSupersonic: supersonic, execMs: NaN, flownDelayS: source.delayS,
          delayResolution: flownSettings(delayResolution) }).run;
      },
    });
    if (!report) throw new Error('The app could not build the flight report.');
    // Only identity and launch inputs survive. Never spread the selected run into the new one.
    const { id, when, rocket, motor, motorId, motorDesignation, motorDisplayName, motorDisplayManufacturer,
      manufacturer, motorDiameterMm, flightConfig, flightConfigId, appVersion, designFingerprint } = source;
    return {
      result, singleStage: derived.stageList.length === 1 && !hasParallelStage(tree),
      run: { ...report, id, when, rocket, motor, motorId, motorDesignation, motorDisplayName, motorDisplayManufacturer,
        manufacturer, motorDiameterMm, flightConfig, flightConfigId, appVersion, designFingerprint,
        exportContext: context && report.exportContext ? { ...report.exportContext, appVersion: context.appVersion } : undefined,
        sharedAtLatitudeDeg: 45 },
    };
  } finally {
    flightHoldsHandle.current = false;
    release();
  }
}
