import type { FlightResult, RocketTree } from '@online-openrocket/engine';
import { boosterBranches } from '@online-openrocket/engine';
import { mountedNozzleExit } from './nozzleFollow.js';
import { nozzleForMountedEx } from './nozzleDb.js';
import type { MountMotor } from '../model/design.js';
import { hasIgnitionSourceStage } from '../tree/treeModel.js';
import type { PublishedExitLookup } from './flownNozzles.js';
import { branchLandings } from './flightAdvisories.js';
import { hasNoMotorsFiredAbort, knownUnlitIgnition } from './ignitionEvent.js';
import type { MotorDbEntry } from './motorDb.js';
import { noteField } from './noteField.js';
import { fileImpulseNs, validCurveScale, type CurveScale, type RepairedMotorSpec } from './thrustcurve.js';
import { isDesignFileMotor } from './exMotors.js';

export interface FlownCurveReport {
  mount: string;
  motor: string;
  impulseNs: number;
  catalogueImpulseNs: number | null;
  catalogueRatio: number | null;
  source: string;
  curveScale?: CurveScale;
  missingPublishedExit?: true;
}

export function validFlownCurveReport(raw: unknown): raw is FlownCurveReport {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const curve = raw as Partial<FlownCurveReport>;
  const positive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0;
  return typeof curve.mount === 'string' && typeof curve.motor === 'string' && typeof curve.source === 'string'
    && typeof curve.impulseNs === 'number' && Number.isFinite(curve.impulseNs) && curve.impulseNs >= 0
    && ((curve.catalogueImpulseNs === null && curve.catalogueRatio === null)
      || (positive(curve.catalogueImpulseNs) && positive(curve.catalogueRatio)))
    && (curve.curveScale === undefined || validCurveScale(curve.curveScale))
    && (curve.missingPublishedExit === undefined || curve.missingPublishedExit === true);
}

type MountedMotors = readonly (readonly [string, MountMotor])[];

export function ignitionEvidence(result: FlightResult | undefined) {
  const branches = result ? [result, ...boosterBranches(result)] : [];
  const landings = branchLandings(branches);
  const ignited = new Set<string>();
  const inFlight = new Set<string>();
  for (const branch of branches) {
    const landing = landings.get(branch)?.time;
    for (const event of branch.events ?? []) {
      if (event.type !== 'IGNITION' || !event.motorMountId) continue;
      ignited.add(event.motorMountId);
      if (landing === undefined || !(event.time > landing)) inFlight.add(event.motorMountId);
    }
  }
  return { ignited, inFlight, afterLanding: new Set([...ignited].filter(id => !inFlight.has(id))) };
}

export function firingMotors(result: FlightResult, tree: RocketTree, installed: MountedMotors,
  evidence = ignitionEvidence(result),
): MountedMotors {
  if (evidence.ignited.size > 0) return installed.filter(([id]) => evidence.inFlight.has(id));
  if (hasNoMotorsFiredAbort(result.events)) return [];
  return installed.filter(([id, mm]) => !knownUnlitIgnition(mm.ignition.event, !hasIgnitionSourceStage(tree, id)));
}

const SOURCE_LABELS: Record<NonNullable<RepairedMotorSpec['curveSource']>['origin'], string> = {
  bundle: 'App’s ThrustCurve bundle',
  snapshot: 'Curated catalogue',
  cache: 'Browser curve cache',
  download: 'ThrustCurve download',
};

function sourceLabel(spec: RepairedMotorSpec, isEx: boolean): string {
  if (isDesignFileMotor(spec.exDefinition)) return 'Thrust curve stored in the design file';
  if (spec.exDefinition?.flightSnapshot || spec.exDefinition?.source === 'snapshot') return 'Recorded motor curve from a design file';
  if (spec.exDefinition?.source === 'eng') return 'Imported .eng curve';
  if (spec.exDefinition?.source === 'rse') return 'Imported .rse curve';
  if (!spec.curveSource || !Object.hasOwn(SOURCE_LABELS, spec.curveSource.origin)) {
    return isEx ? 'Imported motor curve' : 'Stored curve (source unavailable)';
  }
  const { origin, file, cachedFrom } = spec.curveSource;
  return [
    SOURCE_LABELS[origin],
    cachedFrom && Object.hasOwn(SOURCE_LABELS, cachedFrom) ? SOURCE_LABELS[cachedFrom] : undefined,
    file?.source,
    file?.format,
    typeof file?.simfileId === 'string' && file.simfileId.length > 0 ? `file ${file.simfileId}` : undefined,
  ].filter((part): part is string => typeof part === 'string' && part.length > 0).map(part => noteField(part, 120)).join(' · ');
}

export function flownCurveReports(
  firing: MountedMotors, mountNames: Readonly<Record<string, string>>, catalogue: readonly MotorDbEntry[],
  publishedExit?: PublishedExitLookup,
): FlownCurveReport[] {
  return firing.map(([id, mm]) => {
    const spec = mm.spec as RepairedMotorSpec;
    const motorId = mm.meta.exMotorId ?? mm.meta.motorId;
    const isEx = motorId?.startsWith('ex:') === true || spec.exDefinition !== undefined;
    const catalogueNs = isEx ? undefined : spec.catalogueImpulseNs
      ?? (motorId ? catalogue.find(row => row.motorId === motorId)?.totImpulseNs : undefined);
    const impulseNs = fileImpulseNs({ samples: spec.times.map((time, i) => ({ time, thrust: spec.thrusts[i]! })) });
    const ratio = typeof catalogueNs === 'number' && catalogueNs > 0 ? impulseNs / catalogueNs : NaN;
    const hasRatio = Number.isFinite(ratio) && ratio > 0;
    return {
      mount: mountNames[id] ?? id,
      motor: mm.label,
      impulseNs,
      catalogueImpulseNs: hasRatio ? catalogueNs! : null,
      catalogueRatio: hasRatio ? ratio : null,
      source: sourceLabel(spec, isEx),
      ...(spec.curveScale ? { curveScale: spec.curveScale } : {}),
      ...(motorId && mountedNozzleExit(mm.meta, () => publishedExit && (motorId.startsWith('ex:')
        ? nozzleForMountedEx(motorId, spec)?.exitDiameterM ?? null : publishedExit(motorId))) === null ? { missingPublishedExit: true } : {}),
    };
  });
}
