import type { ComponentNode, OrkRocket, RocketTree, StaticInfo } from '@online-openrocket/engine';
import { noteField, noteText } from './noteField.js';
import { formatWarningText } from './simWarnings.js';
import type { FlightOverrides, FlightTree, SavedConfig } from '../model/design.js';
import type { NoticeSeverity } from '../components/NoticeBar.js';
import { flownDeployEvent, type DeployEvent } from '../tree/deployEvent.js';
import { kernelNum } from '../tree/kernelDefaults.js';
import { motorLengthLimit } from '../tree/motorLength.js';
import { num, numOpt } from '../tree/nodeNum.js';
import { maxResolvedBodyDiameter, mountBore } from '../tree/scaleRocket.js';
import { resolveTransitionRadii } from '../tree/transitionRadii.js';
import { DISPLAY_NAME } from '../tree/schema.js';
import { enclosingCopyCount, findNode, flownInstanceCount, hasParallelStage, launchMountOf, motorMountPaths, motorMounts, mountPlacementAndCount, nameOr, stageIndexOf, stages } from '../tree/treeModel.js';
import { hasAssumedMotorBore } from './assumedBore.js';
import { buildDesign, KERNEL_HANDLES } from './buildDesign.js';
import { CD_REFERENCE_MACH, designCdOf } from './designCd.js';
import { currentSetKeyOf, designBuildInputOf, effectiveSupersonicOf, mountNamesOf, type AeroState } from './designDerivation.js';
import { flightDesignFingerprint } from './designFingerprint.js';
import type { DesignFormat } from './designFile.js';
import { aeroModelFor, rogersKbfFor } from './flightPipeline.js';
import { resolveFlightState } from './flightState.js';
import { deploymentTuple } from './foreignConfigLayers.js';
import type { LaunchConditions } from './launchConditions.js';
import { publishedExitSync } from './nozzleDb.js';
import { MOTOR_DB } from './motorDb.js';
import { exportOrk, ORK_MACH_ALT_LOSS } from './orkFile.js';
import { encodeShareFragment, MAX_FRAGMENT_CHARS, SHARE_TOO_LARGE_ERROR_NAME } from './shareLink.js';
import { motorLinkParams, withDelayHint, type DelayHint } from './motorLink.js';
import { aerodynamicLength, hasAerodynamicForce, SAFETY, shownCp, shownStability } from './simReport.js';
import { APP_DEFAULT_AERO, KernelUnavailableError, refuseIfAborted, inspectDesignIdentity, SimulateDesignError, withKernel } from './simulateDesign.js';
import { openHeadlessDesign, planHeadlessImport } from './simulateFile.js';
import { includedMotorFigures } from './statedLaunchWeight.js';
import type { ImportPlan } from './importApply.js';

/**
 * V1 SERVICE: ONE UPLOAD: ITS DRY STATICS, STAGES, MOUNTS AND A MOTOR-INDEPENDENT
 * SHARE FRAGMENT.
 *
 * The file opens through the SAME door a headless flight uses
 * (simulateFile.openHeadlessDesign + planHeadlessImport): bundled presets,
 * shipped motor rows and curves, the configuration App would open. Nothing is
 * flown, no auto delay is solved and no Mach probe runs.
 *
 * THE ANALYSIS is the Design tab's, with NO motor installed: the configuration
 * the open selected, projected for flight (flightState.resolveFlightState),
 * built once (buildDesign + KERNEL_HANDLES, through designBuildInputOf) with an
 * empty motor set, then StaticInfo's dry mass/CG, the forward CP and its margin
 * (simReport.shownCp/shownStability behind hasAerodynamicForce), and the
 * Design tab's one-point drag sweep at CD_REFERENCE_MACH. The build and every
 * handle read happen inside ONE withKernel turn and are microtask-only, so the
 * API's dead-holder watchdog stays sound; the import before it and the
 * fragment compression after it run outside the lock.
 *
 * THE FRAGMENT is the app's own share link (#d=1., shareLink.ts) of an .ork
 * written by exportOrk from a private, motor-free projection of the opened
 * design (motorFreeProjection below). It names no motor and no mount: a
 * caller appends its own motor reference later.
 */

/** What the Design tab's analysis reports, with no motor installed. */
export const DESCRIBE_BASIS = 'dry; no installed motors';
const DESCRIBE_ATMOSPHERE = 'kernel default; no Mach-altitude table';

export interface DescribeFileOptions {
  /** Aerodynamics for the dry Design-tab analysis. Auto starts on its subsonic model. */
  aero?: AeroState;
  /** Optional inflated XML cap; absent retains the browser default. */
  maxInflatedBytes?: number;
  /** API-only dead-holder detection while waiting for the kernel; see withKernel. */
  kernelDeadHolderMs?: number;
  signal?: AbortSignal;
  /** A host's display rule for the design's name (simulateFile's `designName`). */
  designName?: (name: string) => string;
  /** Host display rule applied before duplicate mount names are numbered. */
  mountName?: (name: string) => string;
  boundNumberedMountName?: (name: string) => string;
  /** Let an API host sanitize entries before rebuilding the displayed import note. */
  includeImportNoteGroup?: boolean;
}

export interface DescribedMount {
  /** Request-local traversal key ("m1", "m2", … in motorMounts order). Not a placement instruction. */
  key: string;
  mountPath: string;
  name: string;
  stageIndex: number;
  stageName: string;
  /** The model diameter (scaleRocket.mountBore): bore, or outside for a case airframe; 0 for a solid tube. */
  diameterM: number;
  /** True when the bore comes from an assumed wall thickness. */
  boreAssumed: boolean;
  /** The mount's stored maximum motor length; null = unset (0 is a real limit). */
  maxMotorLengthM: number | null;
  /** The mount tube's aft end, metres from the whole rocket's nose tip. Null when unavailable. */
  aftM: number | null;
  /** Stored motor overhang in metres, default 0. Positive is aft. The motor's aft end is aftM + motorOverhangM when aftM is known. */
  motorOverhangM: number;
  /** Motors one motor here becomes in flight: cluster × enclosing pods/strap-ons/inner clusters. */
  count: number;
  placement: ReturnType<typeof mountPlacementAndCount>['placement'];
}

type DescribedRecovery = { name: string; deployEvent: DeployEvent; deployAltitudeM: number | null; deployDelayS: number } & (
  | { kind: 'parachute'; diameterM: number }
  | { kind: 'streamer'; stripLengthM: number; stripWidthM: number }
);

export interface DescribedStage {
  kind: 'stage' | 'strapOn';
  /** The entry's axial stage or the stage carrying the strap-on, numbered as in mounts. */
  stageIndex: number;
  /** Unnamed strap-on sets use "Strap-on booster". */
  name: string;
  /** One for an axial stage; for a strap-on set, every copy that flies, enclosing pods and strap-ons multiplied in,
   *  the copies its dryMassKg covers. */
  count: number;
  /** Forward end, metres from the whole rocket's nose tip. */
  foreM: number;
  /** Length of the entry's body, metres for one instance. */
  lengthM: number;
  /** Largest outside body diameter, metres for one instance, excluding pods and other entries. */
  maxDiameterM: number;
  /** Dry mass in kg, including every instance. Null when merged into another entry or the split fails. */
  dryMassKg: number | null;
  /** Metres from the whole rocket's nose tip. Null when mass is zero or the CG is unavailable. */
  dryCgM: number | null;
  /** True on an axial stage whose dry figures include one or more of its strap-on entries. */
  massIncludesStrapOns: boolean;
  recovery: DescribedRecovery[];
}

export interface DescribeAnalysis {
  basis: typeof DESCRIBE_BASIS;
  aeroModel: string;
  rogersKbf: boolean;
  mach: number;
  angleOfAttackRad: 0;
  lengthM: number;
  /** Kernel aerodynamic span as modeled, falling back to total length when unavailable. */
  aerodynamicLengthM: number | null;
  minStabilityCalibers: number;
  referenceDiameterM: number;
  dryMassKg: number;
  dryCgM: number | null;
  measuredMassKg: number | null;
  measuredCgM: number | null;
  cpM: number | null;
  stabilityCalibers: number | null;
  cdEstimate: {
    value: number | null;
    mach: number;
    angleOfAttackRad: 0;
    powerState: 'off';
    atmosphere: typeof DESCRIBE_ATMOSPHERE;
    referenceAreaM2: number;
  };
}

export interface DescribeFileResult {
  name: string;
  sourceFormat: DesignFormat;
  designFingerprint: string | null;
  analysis: DescribeAnalysis;
  mounts: DescribedMount[];
  stages: DescribedStage[];
  /** The request-local mounts[].key a motor link fills, or null when there is no mount. */
  launchMount: string | null;
  /** Design-relative path of the selected configuration's installed launch mount. */
  mountPath: string | null;
  /** `#d=1.…`, exactly what the app's share link carries after its origin. */
  fragment: string;
  /** Internal provenance: only this leading analysis prefix comes from kernel warnings. */
  analysisWarningCount: number;
  notes: {
    import: { text: string; severity: NoticeSeverity; group?: ImportPlan['note']['group'] };
    analysis: string[];
    export: string[];
  };
}

/** The finite value, else null — JSON has no NaN or Infinity. */
const finiteOrNull = (v: number | null | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

type DryFigures = Pick<DescribedStage, 'dryMassKg' | 'dryCgM'>;

function dryFigures(info: StaticInfo): DryFigures {
  return { dryMassKg: info.massEmpty, dryCgM: info.massEmpty > 0 ? finiteOrNull(info.cgEmpty) : null };
}

// Allow one part in 10^9 of the mass or first-moment scale for floating-point
// summation. Use absolute moment terms so the bound also works across the nose
// datum, and mass x rocket length so it does not collapse to zero when every CG
// sits at or near the nose tip (a 1e-17 residual there is roundoff, not a split error).
const PARTITION_ROUNDOFF = 1e-9;
/** At most this many separate dry figures (one intact-tree build each) per request: the builds run inside the kernel lock. */
export const MAX_STAGE_PARTITIONS = 12;
export function stagePartitionReconstructs(entries: readonly DryFigures[], expected: DryFigures, lengthScale: number): boolean {
  if (expected.dryMassKg === null || !Number.isFinite(expected.dryMassKg) || expected.dryMassKg < 0) return false;
  let mass = 0;
  let moment = 0;
  let momentScale = 0;
  for (const entry of entries) {
    if (entry.dryMassKg === null) continue;
    const m = entry.dryMassKg;
    if (!Number.isFinite(m) || m < 0) return false;
    mass += m;
    if (m === 0 || expected.dryCgM === null) continue;
    if (entry.dryCgM === null) return false;
    const term = m * entry.dryCgM;
    moment += term;
    momentScale += Math.abs(term);
  }
  if (!Number.isFinite(mass)
    || Math.abs(mass - expected.dryMassKg) > PARTITION_ROUNDOFF * Math.max(mass, expected.dryMassKg)) return false;
  if (expected.dryCgM === null) return true;
  const expectedMoment = expected.dryMassKg * expected.dryCgM;
  return Number.isFinite(momentScale) && Number.isFinite(expectedMoment)
    && Math.abs(moment - expectedMoment)
      <= PARTITION_ROUNDOFF * Math.max(momentScale, Math.abs(expectedMoment), expected.dryMassKg * Math.abs(lengthScale));
}

function axialStageName(node: ComponentNode | undefined, index: number): string {
  return nameOr(node, index === 0 ? 'Sustainer' : `Booster ${index}`);
}

function describeStages(tree: RocketTree, rocket: OrkRocket, info: StaticInfo) {
  const expected = dryFigures(info);
  const lengthScale = Number.isFinite(info.length) ? info.length : 0;
  const owners = new Map<ComponentNode, DescribedStage>();
  const entries: DescribedStage[] = [];
  const missingExtents = new Map<string, DescribedStage>();
  let diameterTree: RocketTree | undefined;
  const groups = stages(tree).map((stage, stageIndex) => {
    const bodyIds = new Map<DescribedStage, Set<string>>();
    const add = (node: ComponentNode, kind: DescribedStage['kind'], name: string, count: number): DescribedStage => {
      const entry: DescribedStage = {
        kind, stageIndex, name, count, foreM: node.id ? rocket.componentInfo(node.id).positionX ?? 0 : 0,
        lengthM: 0, maxDiameterM: 0, dryMassKg: null, dryCgM: null, massIncludesStrapOns: false, recovery: [],
      };
      entries.push(entry);
      bodyIds.set(entry, new Set());
      return entry;
    };
    const core = add(stage, 'stage', axialStageName(stage, stageIndex), 1);
    const strapOns: DescribedStage[] = [];
    const merged = new Set<DescribedStage>();
    const mergeOverrides = new Set<ComponentNode>();
    const visit = (node: ComponentNode, entry: DescribedStage, inPod: boolean,
      override?: { node: ComponentNode; owner: DescribedStage }) => {
      if (node.type === 'parallelstage') {
        entry = add(node, 'strapOn', nameOr(node, 'Strap-on booster'), flownInstanceCount(node) * enclosingCopyCount(tree, node.id));
        strapOns.push(entry);
        inPod = false;
        if (override) {
          merged.add(entry);
          if (override.owner !== core) merged.add(override.owner);
          mergeOverrides.add(override.node);
        }
      }
      owners.set(node, entry);
      if (node.type === 'parachute' || node.type === 'streamer') {
        const deployment = deploymentTuple(node);
        const deployEvent = flownDeployEvent(deployment.deployEvent);
        const recovery = { name: nameOr(node, DISPLAY_NAME[node.type]), deployEvent,
          deployAltitudeM: deployEvent === 'altitude' ? deployment.deployAltitude : null, deployDelayS: deployment.deployDelay };
        entry.recovery.push(node.type === 'parachute'
          ? { ...recovery, kind: 'parachute', diameterM: kernelNum(node, 'diameter') }
          : { ...recovery, kind: 'streamer', stripLengthM: kernelNum(node, 'stripLength'), stripWidthM: kernelNum(node, 'stripWidth') });
      }
      if (!inPod && node.id && (node.type === 'bodytube' || node.type === 'nosecone' || node.type === 'transition')) {
        bodyIds.get(entry)!.add(node.id);
      }
      if (!override && (numOpt(node, 'overrideMass') !== undefined || numOpt(node, 'overrideCGX') !== undefined)) {
        override = { node, owner: entry };
      }
      for (const child of node.children ?? []) visit(child, entry, inPod || node.type === 'podset', override);
    };
    visit(stage, core, false);
    for (const [entry, ids] of bodyIds) {
      if (ids.size === 0) continue;
      let fore = Infinity;
      let aft = -Infinity;
      for (const id of ids) {
        const extent = componentExtent(rocket, id);
        if (extent === null) {
          missingExtents.set(id, entry);
          continue;
        }
        fore = Math.min(fore, extent.fore);
        aft = Math.max(aft, extent.aft);
      }
      if (fore !== Infinity) {
        entry.foreM = fore;
        entry.lengthM = aft - fore;
      }
      diameterTree ??= resolveTransitionRadii(tree);
      entry.maxDiameterM = maxResolvedBodyDiameter(diameterTree, node => !!node.id && ids.has(node.id));
    }
    return { stage, core, strapOns, merged, mergeOverrides };
  });

  const measure = (kept: ReadonlySet<DescribedStage>): DryFigures => {
    const zeroOthers = (nodes: ComponentNode[]): ComponentNode[] => nodes.map(node => ({
      ...node,
      ...(kept.has(owners.get(node)!) ? {} : {
        overrideMass: 0, overrideSubcomponentsMass: false, overrideCGX: undefined, overrideSubcomponentsCG: false,
      }),
      ...(node.children ? { children: zeroOthers(node.children) } : {}),
    }));
    try {
      // Start from the exact tree buildDesign sent to the bridge, including any
      // mass assigned while lowering app-only parts. All geometry stays in place.
      const partition = KERNEL_HANDLES.build({ ...tree, components: zeroOthers(tree.components) });
      try { return dryFigures(partition.staticInfo()); }
      finally { partition.release(); }
    } catch {
      // A failed build invalidates this partition. A whole-stage retry can still succeed.
      return { dryMassKg: NaN, dryCgM: null };
    }
  };
  const partitionCount = entries.length - groups.reduce((count, group) => count + group.merged.size, 0);
  if (partitionCount > MAX_STAGE_PARTITIONS) {
    for (const entry of entries) Object.assign(entry, { dryMassKg: null, dryCgM: null, massIncludesStrapOns: false });
    return { entries, missingExtents, notes: [`This design has ${partitionCount} stages and strap-on sets with separate dry figures. The app splits dry mass by stage for at most ${MAX_STAGE_PARTITIONS}, so no stage has a dry mass or CG of its own here.`] };
  }
  const notes = new Map<DescribedStage, string>();
  const partName = (node: ComponentNode) => noteField(nameOr(node, DISPLAY_NAME[node.type] ?? node.type), 200);
  for (const { stage, core, strapOns, merged, mergeOverrides } of groups) {
    Object.assign(core, partitionCount === 1 ? expected : measure(new Set([core, ...merged])));
    for (const strap of strapOns) if (!merged.has(strap)) Object.assign(strap, measure(new Set([strap])));
    if (mergeOverrides.size > 0) {
      core.massIncludesStrapOns = true;
      const [first] = mergeOverrides;
      const others = mergeOverrides.size - 1;
      const where = first === stage ? '' : ` in “${noteField(core.name, 200)}”`;
      const subject = others === 0 ? `A mass or CG override on “${first === stage ? noteField(core.name, 200) : partName(first!)}”${where} leaves`
        : `Mass or CG overrides on “${first === stage ? noteField(core.name, 200) : partName(first!)}” and ${others} other part${others === 1 ? '' : 's'}${where} leave`;
      notes.set(core, `${subject} the affected strap-ons without separate dry figures. The stage's dry mass and CG include them.`);
    }
  }
  if (!stagePartitionReconstructs(entries, expected, lengthScale)) {
    for (const { core, strapOns, merged } of groups) {
      if (strapOns.length === merged.size) continue;
      const stageEntries = [core, ...strapOns];
      const wholeStage = partitionCount === stageEntries.length - merged.size ? expected : measure(new Set(stageEntries));
      // A rocket-wide mismatch cannot identify a stage on its own. Compare
      // each split with that axial stage's intact, combined measurement.
      if (stagePartitionReconstructs(stageEntries, wholeStage, lengthScale)) continue;
      Object.assign(core, wholeStage, { massIncludesStrapOns: true });
      for (const strap of strapOns) Object.assign(strap, { dryMassKg: null, dryCgM: null });
      notes.set(core, `The split dry figures for “${noteField(core.name, 200)}” did not match its combined figures, so its dry mass and CG include all its strap-ons. The strap-ons have no separate dry figures.`);
    }
    if (!stagePartitionReconstructs(entries, expected, lengthScale)) {
      for (const entry of entries) Object.assign(entry, { dryMassKg: null, dryCgM: null, massIncludesStrapOns: false });
      return { entries, missingExtents, notes: ["The app could not split this design's dry mass by stage, so no stage has a dry mass or CG of its own here."] };
    }
  }
  return { entries, missingExtents, notes: [...notes.values()] };
}

/** The design state an open hands App, as the projection reads it. */
type OpenedDesign = Pick<ImportPlan['snapshot'], 'tree' | 'mountMotors' | 'savedConfigs' | 'activeConfigId' | 'launch' | 'measured' | 'detachedOverrides'>;

/** A saved configuration with no motor selection left in it. */
export type MotorFreeConfig = Omit<SavedConfig, 'motors' | 'unmatched' | 'unmatchedRefs' | 'motorLoadoutRefusal'> & { motors: Record<string, never> };

export interface MotorFreeProjection {
  tree: FlightTree;
  savedConfigs: MotorFreeConfig[];
  activeConfigId: string | null;
  detachedOverrides: FlightOverrides;
  launch: LaunchConditions;
  measured: OpenedDesign['measured'];
  /** What the projection removed, said in notes.export. */
  removed: { configMotors: number; unmatched: number; refusals: number };
}

function remapKeys<T>(map: Readonly<Record<string, T>> | undefined, ids: ReadonlyMap<string, string>): Record<string, T> | undefined {
  if (!map) return undefined;
  const out: Record<string, T> = {};
  for (const [id, value] of Object.entries(map)) {
    const next = ids.get(id);
    // An entry for a part the tree no longer has is never written by the exporter; drop it.
    if (next !== undefined) out[next] = value;
  }
  return out;
}

function remapOverrides(o: FlightOverrides | undefined, ids: ReadonlyMap<string, string>): FlightOverrides {
  return {
    ...(o?.deployments ? { deployments: remapKeys(o.deployments, ids)! } : {}),
    ...(o?.separations ? { separations: remapKeys(o.separations, ids)! } : {}),
    ...(o?.ignitions ? { ignitions: remapKeys(o.ignitions, ids)! } : {}),
  };
}

/** Keys whose string value names a part by its node id. */
const REFERENCE_KEYS = new Set(['mountId', 'loadedMountId', 'nodeId', 'stageId', 'chargeFor']);

/**
 * The opened design with every MOTOR SELECTION removed and every identity made
 * canonical, on a private clone (the input is never written).
 *
 * Removed: the working motor set (the caller exports with `motors: {}`) AND
 * every saved configuration's motors, its unresolved references and their
 * display text, and its motor-loadout refusal. A weighed pad mass travels on
 * the motor record, so it goes with it; there is no motor for an embedded EX
 * snapshot to archive. Kept: the tree (geometry, mount flags, fins, materials,
 * component and stage mass/CG overrides), each mount's ignition default and
 * each configuration's ignition, deployment, separation, stage activeness and
 * stage mass/CG layers, the launch conditions and the Measured mass & CG box.
 *
 * Canonical: node ids `c<n>` come from a module counter (treeModel.freshId), so
 * they depend on what this isolate opened before. Every node is renamed in
 * depth-first order (`n1`, `n2`, …) and every map keyed by node id follows,
 * as do records naming a part. Configuration ids already come from the bytes
 * (an .ork's own configid, `rocksim-sim-N`, `rasaero-sim-N`) and are kept, so
 * a desktop round trip keeps an .ork's; the exporter's own ids come from
 * motorFreeOrk's counter. The global counter is not touched.
 */
export function motorFreeProjection(opened: OpenedDesign): MotorFreeProjection {
  const clone = structuredClone({
    tree: opened.tree as FlightTree, savedConfigs: opened.savedConfigs, activeConfigId: opened.activeConfigId,
    detachedOverrides: opened.detachedOverrides ?? {}, launch: opened.launch, measured: opened.measured,
  });
  const ids = new Map<string, string>();
  const visit = (nodes: ComponentNode[]) => {
    for (const node of nodes) {
      delete node['fileMotorIds'];
      if (node.id) {
        const next = `n${ids.size + 1}`;
        ids.set(node.id, next);
        node.id = next;
      }
      visit(node.children ?? []);
    }
  };
  visit(clone.tree.components);
  // Records inside the design that name a part by id (a RASAero stated-figures
  // record's `mountId`, say) follow the rename too. The clone is private.
  const follow = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(follow); return; }
    if (value === null || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    for (const [key, v] of Object.entries(record)) {
      if (REFERENCE_KEYS.has(key) && typeof v === 'string') {
        const id = ids.get(v);
        if (id !== undefined) record[key] = id;
        // A dangling reference must not start matching a newly generated id.
        else if (key === 'chargeFor') delete record[key];
      } else follow(v);
    }
  };
  follow(clone);
  const tree: FlightTree = { ...clone.tree };
  if (tree.legacyPositionCheck && typeof tree.legacyPositionCheck === 'object') tree.legacyPositionCheck = { ...tree.legacyPositionCheck,
    pending: tree.legacyPositionCheck.pending.map(id => ids.get(id) ?? id) };
  if (tree.ignitionDefaults) tree.ignitionDefaults = remapKeys(tree.ignitionDefaults, ids)!;
  const removed = { configMotors: 0, unmatched: 0, refusals: 0 };
  const savedConfigs = clone.savedConfigs.map((c): MotorFreeConfig => {
    removed.configMotors += Object.keys(c.motors).length;
    removed.unmatched += Object.keys(c.unmatchedRefs ?? {}).length;
    if (c.motorLoadoutRefusal) removed.refusals++;
    const {
      motors: _motors, unmatched: _unmatched, unmatchedRefs: _refs, motorLoadoutRefusal: _refusal,
      ignitions, deployments, separations, stageActiveness, stageMassOverrides, nozzles, ...rest
    } = c;
    return {
      ...rest,
      motors: {},
      ...(ignitions ? { ignitions: remapKeys(ignitions, ids)! } : {}),
      ...(deployments ? { deployments: remapKeys(deployments, ids)! } : {}),
      ...(separations ? { separations: remapKeys(separations, ids)! } : {}),
      ...(stageActiveness ? { stageActiveness: remapKeys(stageActiveness, ids)! } : {}),
      ...(stageMassOverrides ? { stageMassOverrides: remapKeys(stageMassOverrides, ids)! } : {}),
      ...(nozzles ? { nozzles: remapKeys(nozzles, ids)! } : {}),
    };
  });
  return {
    tree, savedConfigs,
    activeConfigId: clone.activeConfigId,
    detachedOverrides: remapOverrides(clone.detachedOverrides, ids),
    launch: clone.launch, measured: clone.measured, removed,
  };
}

/** The projection as an .ork, with every written id from a counter: the same input writes the same bytes. */
export function motorFreeOrk(p: MotorFreeProjection, notes: string[] = []): string {
  let n = 0;
  return exportOrk({
    name: p.tree.name ?? 'My Rocket', tree: p.tree, motors: {}, launch: p.launch,
    configs: p.savedConfigs, activeConfigId: p.activeConfigId, measured: p.measured,
    workingOverrides: p.detachedOverrides, notes, legacyAngleText: true,
    // No flightData: every <simulation> is written notsimulated, with its conditions.
    newId: () => `00000000-0000-4000-9000-${String(++n).padStart(12, '0')}`,
  });
}

function exportNotes(p: MotorFreeProjection, opened: OpenedDesign, workingUnmatched: number, writerNotes: string[], hint: DelayHint | null): string[] {
  const out: string[] = [];
  const working = Object.keys(opened.mountMotors).length;
  const configs = p.savedConfigs.length;
  if (working || workingUnmatched || p.removed.configMotors || p.removed.unmatched) {
    out.push(`Motor selections were removed from the link: ${working + workingUnmatched} on the opened motor set`
      + ` and ${p.removed.configMotors + p.removed.unmatched} across ${configs} saved configuration${configs === 1 ? '' : 's'}`
      + ' (unmatched references included). Selected motor delays were removed from the design payload. '
      + (hint === 'plugged' ? 'This link carries a plugged delay hint (no ejection charge).'
        : hint === null ? 'This link carries no delay hint.' : `This link carries a delay hint of ${hint} s.`)
      + ' Mount ignition settings are kept.');
  }
  if (p.removed.refusals) out.push(`${p.removed.refusals} motor-loadout refusal${p.removed.refusals === 1 ? ' was' : 's were'} removed with the motors.`);
  return [...out, ...writerNotes];
}

/** Dec21:S3a-b3: an unresolved motor can remain in just one of the two figures. */
function includesMotorOverride(nodes: readonly ComponentNode[], figure: 'massKg' | 'cgM'): boolean {
  return nodes.some(n => includedMotorFigures(n)?.[figure] !== undefined
    || includesMotorOverride(n.children ?? [], figure));
}

async function describeIdentity(data: ArrayBuffer | Uint8Array, fileName: string, opts: DescribeFileOptions): Promise<Pick<DescribeFileResult, 'designFingerprint' | 'mountPath'>> {
  try {
    // Keep the legacy import for the public link and statics. Identity follows App Open.
    const options = { network: 'forbid', maxInflatedBytes: opts.maxInflatedBytes, signal: opts.signal,
      designName: opts.designName, mountName: opts.mountName, boundNumberedMountName: opts.boundNumberedMountName } as const;
    const plan = await planHeadlessImport(await openHeadlessDesign(data, fileName, options), options, true);
    const { design, mountPath } = await inspectDesignIdentity(plan.snapshot, {
      signal: opts.signal, kernelDeadHolderMs: opts.kernelDeadHolderMs,
      publishedExit: id => id.startsWith('ex:')
        ? plan.embeddedExMotors?.find(m => m.motorId === id)?.exitDiameterM ?? null : publishedExitSync(id, MOTOR_DB),
    });
    const fingerprint = await flightDesignFingerprint(design, plan.embeddedExMotors);
    refuseIfAborted(opts.signal);
    return { designFingerprint: fingerprint ?? null, mountPath };
  } catch (error) {
    refuseIfAborted(opts.signal);
    if (error instanceof KernelUnavailableError || (error instanceof Error && error.name === 'AbortError')) throw error;
    return { designFingerprint: null, mountPath: null };
  }
}

function componentExtent(rocket: OrkRocket, id: string | undefined): { fore: number; aft: number } | null {
  if (!id) return null;
  try {
    // The first kernel instance gives the axial station of every copy.
    const { positionX, length } = rocket.componentInfo(id);
    if (!Number.isFinite(positionX) || !Number.isFinite(length)) return null;
    const aft = finiteOrNull(positionX + length);
    return aft === null ? null : { fore: positionX, aft };
  } catch {
    return null;
  }
}

/** A file's bytes → its dry statics, mounts and motor-independent fragment. Never flies. */
export async function describeFile(
  data: ArrayBuffer | Uint8Array, fileName: string, opts: DescribeFileOptions = {},
): Promise<DescribeFileResult> {
  const aero = opts.aero ?? APP_DEFAULT_AERO;
  const imported = await openHeadlessDesign(data, fileName, {
    network: 'forbid', maxInflatedBytes: opts.maxInflatedBytes, signal: opts.signal, aero, designName: opts.designName,
    legacyRktDefaults: true,
  });
  const plan = await planHeadlessImport(imported, { network: 'forbid', signal: opts.signal,
    mountName: opts.mountName, boundNumberedMountName: opts.boundNumberedMountName, legacyRktDefaults: true }, true);
  const opened = plan.snapshot;
  // The configuration the open selected, projected as a flight would read it,
  // with NO motor set: the same deployments/separations/ignitions, the same mass.
  const state = resolveFlightState(opened.tree, opened.savedConfigs, opened.activeConfigId,
    opened.detachedOverrides ?? {}, {});
  const tree = state.tree;
  const mountNodes = motorMounts(tree);
  const effectiveSupersonic = effectiveSupersonicOf(aero.aeroMode, aero.autoSupersonic);
  const analysis = await withKernel(() => {
    let kernelTree: RocketTree = tree;
    const built = buildDesign(designBuildInputOf({
      tree, assigned: [], effectiveKbf: aero.effectiveKbf, effectiveSupersonic,
      hybrid: aero.aeroMode === 'hybrid', measuredDryMassKg: opened.measured.massKg,
      primaryMountId: null, currentSetKey: currentSetKeyOf(tree, []),
    }), { ...KERNEL_HANDLES, build: engine => {
      kernelTree = engine;
      return KERNEL_HANDLES.build(engine);
    } }, { purpose: 'describe' });
    if ('error' in built) throw new SimulateDesignError('build', built.error);
    // The Design tab's own figure (App's designCd memo), and its fallback: drag is a nicety.
    let cd: number | null = null;
    let cdError: string | null = null;
    try {
      cd = designCdOf(built.rocket);
    } catch (e) {
      cdError = e instanceof Error ? e.message : String(e);
    }
    try {
      const mountAfts = new Map(mountNodes.map(mount => [mount.id, componentExtent(built.rocket, mount.id)?.aft ?? null]));
      return { info: built.info, cd, cdError, stageReport: describeStages(kernelTree, built.rocket, built.info), mountAfts };
    } finally {
      built.rocket.release();
    }
  }, opts.signal, { deadHolderMs: opts.kernelDeadHolderMs }).catch((e: unknown) => {
    // As a flight's refusal does, carry the import note: it often says why.
    if (e instanceof SimulateDesignError) throw new SimulateDesignError(e.kind, e.message, { cause: e.cause, importNote: plan.note });
    throw e;
  });
  const { info, cd, cdError, stageReport, mountAfts } = analysis;
  const essential = (v: number, what: string) => {
    if (!Number.isFinite(v)) {
      throw new SimulateDesignError('build', `The design built, but its ${what} is not a finite number.`, { importNote: plan.note });
    }
    return v;
  };
  const lengthM = essential(info.length, 'length');
  const referenceDiameterM = essential(info.refDiameter, 'reference diameter');
  const dryMassKg = essential(info.massEmpty, 'dry mass');
  const notes: string[] = info.warningTexts.map(text => noteText(formatWarningText(text)));
  const force = hasAerodynamicForce(info);
  if (!force) notes.push('No part of the design produces aerodynamic normal force, so it has no centre of pressure and no stability margin to report.');
  const cpM = force ? finiteOrNull(shownCp(info)) : null;
  const { dryCgM } = dryFigures(info);
  const stabilityCalibers = dryCgM !== null && cpM !== null ? finiteOrNull(shownStability(info)) : null;
  if (force && cpM === null) notes.push('The kernel returned no finite centre of pressure.');
  if (dryCgM !== null && cpM !== null && stabilityCalibers === null) notes.push('The kernel returned no finite stability margin.');
  if (dryMassKg === 0) notes.push('The design has zero dry mass, so its dry centre of gravity and stability margin are unavailable.');
  else if (dryCgM === null) notes.push('The kernel returned no finite dry CG.');
  const cdValue = finiteOrNull(cd);
  if (cdError !== null) notes.push(`The drag estimate is unavailable: ${cdError}`);
  else if (cdValue === null) notes.push('The kernel returned no finite drag coefficient.');
  // Dec21:S8b-12. The .ork writer carries only positive finite measurements.
  const { massKg, cgM } = opened.measured;
  if ((Number.isFinite(massKg) && (massKg ?? 0) > 0) || (Number.isFinite(cgM) && (cgM ?? 0) > 0)) {
    notes.push(imported.sourceFormat === 'ork'
      ? 'The file states a measured mass or CG. The analysis reports the computed airframe; the measured values travel in the link.'
      : 'The analysis reports the computed airframe. Positive measured values from the file travel in the link.');
  }
  const massIncludesMotor = includesMotorOverride(tree.components, 'massKg');
  const cgIncludesMotor = includesMotorOverride(tree.components, 'cgM');
  if (massIncludesMotor || cgIncludesMotor) {
    // One stage too heavy also moves the balance point of a rocket with several.
    const cgMoves = cgIncludesMotor || stages(tree).length > 1 || hasParallelStage(tree);
    const figures = massIncludesMotor && cgMoves ? 'dry mass and center of gravity'
      : massIncludesMotor ? 'dry mass' : 'dry center of gravity';
    notes.push(`A motor the import could not back out still affects the reported ${figures} through a stage override.`);
  }
  notes.push(...stageReport.notes);
  const stageList = stages(tree);
  const names = mountNamesOf(mountNodes, opts.mountName, opts.boundNumberedMountName);
  const mountPaths = motorMountPaths(opened.tree);
  const mounts = mountNodes.map((m, i): DescribedMount => {
    const stageIndex = stageIndexOf(tree, m.id!);
    const node = m.id ? findNode(tree, m.id) ?? m : m;
    const name = names[m.id!]!;
    const aftM = mountAfts.get(m.id) ?? null;
    if (aftM === null) {
      const partialStage = m.id ? stageReport.missingExtents.get(m.id) : undefined;
      const extent = partialStage ? `, so the reported extent of “${noteField(partialStage.name, 200)}” is partial` : '';
      notes.push(`The kernel could not locate the aft end of motor mount “${noteField(name, 200)}”${extent}.`);
      if (partialStage) stageReport.missingExtents.delete(m.id!);
    }
    return {
      key: `m${i + 1}`,
      mountPath: mountPaths.get(m.id!)!,
      name,
      stageIndex,
      stageName: axialStageName(stageList[stageIndex], stageIndex),
      diameterM: mountBore(node),
      boreAssumed: hasAssumedMotorBore(node),
      maxMotorLengthM: motorLengthLimit(node),
      aftM,
      motorOverhangM: num(node, 'motorOverhang', 0),
      ...mountPlacementAndCount(tree, m.id!),
    };
  });
  for (const stage of new Set(stageReport.missingExtents.values())) {
    notes.push(`The reported extent of “${noteField(stage.name, 200)}” is partial because the kernel could not locate all its airframe components.`);
  }
  if (mounts.length === 0) notes.push('This design has no motor mount, so no motor can be placed in it.');
  const launchMountId = launchMountOf(tree, mountNodes.map(m => m.id!));
  const launchMount = launchMountId === null ? null : mounts[mountNodes.findIndex(m => m.id === launchMountId)]!.key;
  // A catalogue match may replace every-delay or synthesize a flight delay.
  // Only the file's statement in the configuration selected by open is evidence.
  const sourceRefs = imported.configs?.find(c => c.id === opened.activeConfigId)?.motors ?? imported.motors;
  const ref = launchMountId === null ? undefined : sourceRefs[launchMountId];
  const delay = ref?.autoDelay || ref?.rktEveryDelay ? undefined
    : ref?.statedDelay;
  const hint: DelayHint | null = delay ?? null;
  // Outside the lock: compression awaits a stream.
  const projection = motorFreeProjection(opened);
  const writerNotes = imported.machAlt?.length ? [ORK_MACH_ALT_LOSS] : [];
  const fragment = withDelayHint(await encodeShareFragment(motorFreeOrk(projection, writerNotes)), hint);
  // ThrustCurve appends one 24-hex motor ID; App checks the complete hash before decoding.
  if (fragment.length + '&motor='.length + 24 > MAX_FRAGMENT_CHARS) {
    const err = new Error('This design is too large for a share link — send the .ork file instead.');
    err.name = SHARE_TOO_LARGE_ERROR_NAME;
    throw err;
  }
  return {
    name: opened.tree.name ?? imported.name ?? 'Rocket',
    sourceFormat: imported.sourceFormat ?? 'ork',
    ...await describeIdentity(data, fileName, opts),
    analysis: {
      basis: DESCRIBE_BASIS,
      aeroModel: aeroModelFor(aero.aeroMode, effectiveSupersonic)!,
      rogersKbf: rogersKbfFor(aero.effectiveKbf, effectiveSupersonic),
      mach: CD_REFERENCE_MACH,
      angleOfAttackRad: 0,
      lengthM,
      aerodynamicLengthM: aerodynamicLength(info),
      minStabilityCalibers: info.stabilityFloorCal ?? SAFETY.minStaticMargin,
      referenceDiameterM, dryMassKg, dryCgM, cpM, stabilityCalibers,
      measuredMassKg: opened.measured.massKg,
      measuredCgM: opened.measured.cgM,
      cdEstimate: {
        value: cdValue, mach: CD_REFERENCE_MACH, angleOfAttackRad: 0, powerState: 'off',
        atmosphere: DESCRIBE_ATMOSPHERE, referenceAreaM2: Math.PI * referenceDiameterM ** 2 / 4,
      },
    },
    mounts,
    stages: stageReport.entries,
    launchMount,
    fragment,
    analysisWarningCount: info.warningTexts.length,
    notes: {
      import: { text: plan.note.text, severity: plan.note.severity,
        ...(opts.includeImportNoteGroup ? { group: plan.note.group } : {}) },
      analysis: notes,
      export: exportNotes(projection, opened, Object.keys(plan.unmatchedRefs).length, writerNotes, motorLinkParams(fragment).delayHint),
    },
  };
}
