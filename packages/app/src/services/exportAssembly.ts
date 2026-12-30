import type { ComponentNode, OrkRocket } from '@online-openrocket/engine';
import type { LaunchConditions } from '../components/LaunchPanel.js';
import type { FlightOverrides, FlightTree, MountMotor, SavedConfig } from '../model/design.js';
import { withoutWarningAcks } from './warningAck.js';
import { nozzleStages, primaryMountOf, stagesWithNozzle } from '../tree/treeModel.js';
import { boundedNozzleDiameter } from '../tree/nozzles.js';
import { assignedMotorsOf, physicsKeyOf, provenanceKeyOf, currentSetKeyOf, hardwareDeltaKgOf } from './designDerivation.js';
import { resolveFlightState } from './flightState.js';
import { configOntoTree, planOrkSave } from './importApply.js';
import { autoDelaySaveNote, ORK_MACH_ALT_LOSS, orkNozzleInheritance, type OrkExportConfig, type OrkExportMotor, type OrkMotorRef, type OrkTreeExportInput } from './orkFile.js';
import type { FlightDataForExportInput } from './orkFlightData.js';
import { memoizeExLibrary, orkMotorSet, type ExLibrary, type FlownAutoDelays } from './orkExportMotors.js';
import { motorSetKeyOf, type DesignMatchKey } from './simReport.js';
import { buildDesign, KERNEL_HANDLES } from './buildDesign.js';
import { stableJson, type DesignSnapshot } from './dirtyState.js';
import { withFlownNozzles, type PublishedExitLookup } from './flownNozzles.js';
import { stageMotors } from './nozzleFollow.js';
import { nozzleForMountedEx, publishedExitSync } from './nozzleDb.js';
import { rocketDisplayName } from './fileName.js';
import { loadExMotorIdentities } from './exMotors.js';

/** Use the same installed motor id as stageMotors when carrying a typed exit into another configuration. */
function exportMotorSet(input: Parameters<typeof orkMotorSet>[0]): ReturnType<typeof orkMotorSet> {
  const motors = orkMotorSet(input);
  for (const [id, record] of Object.entries(input.records)) {
    if (!Object.hasOwn(motors, id)) continue;
    const identity = record.meta?.motorId ?? record.meta?.exMotorId;
    // The ID guides inheritance inside the writer and stays out of the exported motor payload.
    if (identity) Object.defineProperty(motors[id]!, 'nozzleMotorId', { value: identity });
  }
  return motors;
}

/** One synchronous snapshot for Save, share and the flight-data bundle.
 * Route-specific callbacks and save bookkeeping remain with the caller. */
export function prepareOrkExport(input: {
  snapshot: DesignSnapshot;
  assigned: readonly (readonly [string, MountMotor])[];
  unmatchedRefs: Record<string, OrkMotorRef>;
  exLibrary: ExLibrary;
  flown: FlownAutoDelays;
  flightData: NonNullable<OrkTreeExportInput['flightData']>;
  flightNotes?: readonly string[];
  fileMachAlt?: readonly [number, number][];
  context?: 'share';
}): { design: OrkTreeExportInput; savedConfigs: SavedConfig[]; mark: string } {
  const { snapshot, assigned, unmatchedRefs, exLibrary, flown, flightData, fileMachAlt, context } = input;
  const { tree, activeConfigId, launch, measured, detachedOverrides } = snapshot;
  const plan = planOrkSave(snapshot, unmatchedRefs);
  const lookupExLibrary = memoizeExLibrary(exLibrary);
  const motors = exportMotorsMap({ assigned, unmatchedRefs, tree, activeConfigId, exLibrary: lookupExLibrary }, flown);
  const configs = exportConfigs(plan.savedConfigs, tree, lookupExLibrary, flown);
  const delayNotes = [...Object.values(motors), ...configs.flatMap(c => Object.values(c.motors))]
    .map(m => autoDelaySaveNote(m, '.ork', context)).filter((n): n is string => n !== null);
  const notes = [...new Set([
    ...delayNotes, ...(input.flightNotes ?? []), ...(fileMachAlt?.length ? [ORK_MACH_ALT_LOSS] : []),
  ])];
  return { ...plan, design: { name: rocketDisplayName(tree.name), tree, motors, launch, configs,
    activeConfigId, measured, workingOverrides: detachedOverrides, flightData, notes } };
}

export type ExportHardwareCache = Map<string | null, { key: string; delta: number }>;

/**
 * Save/share/loss-check assembly, extracted without changing the writer's
 * ordering or Option C layers (audit 2026-10-11, S2-8). No storage reads:
 * the caller supplies the EX lookup, asked for only by EX motor mapping.
 */
export function exportMotorsMap(input: {
  assigned: readonly (readonly [string, MountMotor])[];
  unmatchedRefs: Record<string, OrkMotorRef>;
  tree: FlightTree;
  activeConfigId: string | null;
  exLibrary: ExLibrary;
  /** CDX1 engine strings must describe only motors included in the built weight. */
  refusedMountIds?: readonly string[];
}, flown: FlownAutoDelays = {}): Record<string, OrkExportMotor> {
  const { assigned, unmatchedRefs, tree, activeConfigId, exLibrary } = input;
  // Loaded motors first: on a tied primary, keep the pad mass shown on its card.
  const motors = exportMotorSet({ records: Object.fromEntries(assigned), refs: unmatchedRefs, tree, flown,
    configKey: activeConfigId ?? '', exLibrary, first: 'records' });
  const loaded = new Set(assigned.map(([id]) => id));
  for (const [id, motor] of Object.entries(motors)) {
    // Preserve the full .ork/.rkt identity. Only the CDX1 writer reads this
    // eligibility marker; its engine names and weight must use one population.
    const cdx1Omission = !loaded.has(id) ? 'unmatched' : input.refusedMountIds?.includes(id) ? 'refused' : null;
    if (cdx1Omission) Object.assign(motor, { cdx1Omission });
  }
  return motors;
}

interface ExportFlightState extends Pick<FlightDataForExportInput,
  'runs' | 'importedDocument' | 'activeConfigId' | 'assigned' | 'unmatchedRefs' | 'refusedMountIds' | 'hardwareDeltaKg'> {
  tree: FlightTree;
  savedConfigs: SavedConfig[];
  mounts: ComponentNode[];
  mountMotors: Record<string, MountMotor>;
  detachedOverrides: FlightOverrides;
  provenanceKey: DesignMatchKey;
  launch: LaunchConditions;
  aeroMode: FlightDataForExportInput['model']['aeroMode'];
  effectiveKbf: boolean;
  autoSupersonic: boolean;
  measuredDryMassKg?: number | null;
  publishedExit?: PublishedExitLookup;
}

/** The same owner-specific effective inputs Launch stamps onto a stored flight. */
export function flightExportInput(input: ExportFlightState, hardwareCache: ExportHardwareCache = new Map()): FlightDataForExportInput {
  const { runs, importedDocument, savedConfigs, activeConfigId, assigned, refusedMountIds, mounts, provenanceKey,
    aeroMode, effectiveKbf, autoSupersonic, hardwareDeltaKg, tree, detachedOverrides, mountMotors, launch } = input;
  const states = new Map<string, ReturnType<NonNullable<FlightDataForExportInput['configurationState']>>>();
  const ownedNozzles = new Set(savedConfigs.flatMap(c => Object.keys(c.nozzles ?? {})));
  const sharedNozzles = nozzleStages(tree).filter(stage => stage.id && ownedNozzles.has(stage.id)
    && (boundedNozzleDiameter(stage['nozzleExitDiameter']) ?? 0) > 0);
  const exLibrary = memoizeExLibrary(loadExMotorIdentities);
  const written = sharedNozzles.length ? exportMotorSet({
    records: Object.fromEntries(assigned), refs: input.unmatchedRefs, tree, flown: {},
    configKey: activeConfigId ?? '', exLibrary, first: 'records',
  }) : {};
  const fromSavedConfig = savedConfigs.some(config => config.id === activeConfigId);
  const inherited = sharedNozzles.map(stage => ({ id: stage.id!,
    from: orkNozzleInheritance(stage, boundedNozzleDiameter(stage['nozzleExitDiameter']), written, fromSavedConfig) }));
  const ownerTrees = new Map<string, FlightTree>();
  const ownerTree = (cfg: SavedConfig): FlightTree => {
    const cached = ownerTrees.get(cfg.id);
    if (cached) return cached;
    const missing = inherited.filter(stage => !Object.hasOwn(cfg.nozzles ?? {}, stage.id));
    let projected = cfg;
    if (missing.length) {
      const ownerMotors = exportMotorSet({ records: cfg.motors, refs: cfg.unmatchedRefs, tree, flown: {},
        configKey: cfg.id, exLibrary, first: 'refs', ignitions: { ...tree.ignitionDefaults, ...cfg.ignitions } });
      const automatic = missing.filter(stage => stage.from(ownerMotors) === null).map(stage => [stage.id, null]);
      projected = { ...cfg, nozzles: { ...cfg.nozzles, ...Object.fromEntries(automatic) } };
    }
    const result = configOntoTree(tree, projected);
    ownerTrees.set(cfg.id, result);
    return result;
  };
  const ownerLookup = (motors: Record<string, MountMotor>): PublishedExitLookup => {
    return id => id.startsWith('ex:')
      ? nozzleForMountedEx(id, Object.values(motors))?.exitDiameterM ?? null
      : (input.publishedExit ?? publishedExitSync)(id);
  };
  for (const id of hardwareCache.keys()) if (!savedConfigs.some(c => c.id === id)) hardwareCache.delete(id);
  return {
    runs, importedDocument, savedConfigs, activeConfigId, assigned, unmatchedRefs: input.unmatchedRefs, refusedMountIds, tree,
    mountIds: mounts.map((m) => m.id).filter((id): id is string => typeof id === 'string'),
    designKey: provenanceKey.designKey,
    configurationState: (id, ownerRefusals) => {
      const working = id === activeConfigId;
      const refusals = working ? refusedMountIds : ownerRefusals;
      const stateKey = stableJson([id, [...(refusals ?? [])].sort()]);
      const cached = states.get(stateKey);
      if (cached) return cached;
      const cfg = savedConfigs.find(c => c.id === id);
      const resolved = resolveFlightState(!working && cfg ? ownerTree(cfg) : tree,
        savedConfigs, id, detachedOverrides, working ? mountMotors : cfg?.motors ?? mountMotors);
      const motors = assignedMotorsOf(resolved.mountMotors, mounts);
      resolved.tree = withFlownNozzles(resolved.tree,
        stageMotors(resolved.tree, motors, refusals), ownerLookup(resolved.mountMotors)).tree;
      let hardwareDelta: number | undefined;
      const calculateHardwareDeltaKg = () => {
        if (working) return hardwareDeltaKg;
        const primary = primaryMountOf(resolved.tree, motors.map(([mount]) => mount));
        if (!((motors.find(([mount]) => mount === primary)?.[1].padMassKg ?? 0) > 0)) return 0;
        // Never reset the design page's live handle while checking another owner.
        const buildInput = { tree: resolved.tree, assigned: motors, kbf: effectiveKbf,
          supersonic: aeroMode === 'supersonic' || autoSupersonic, hybrid: aeroMode === 'hybrid',
          measuredDryMassKg: input.measuredDryMassKg ?? null, primaryMountId: primary,
          currentSetKey: currentSetKeyOf(resolved.tree, motors) };
        // Keyed like designKey: part names, colours and comments do not change the build, so a rename must not rebuild.
        const { components: _components, name: _name, legacyPositionCheck: _check, ...treeRest } =
          withoutWarningAcks(resolved.tree as FlightTree);
        const key = stableJson({ ...buildInput, tree: { ...treeRest, physics: physicsKeyOf(resolved.tree.components) } });
        const cachedHardware = hardwareCache.get(id);
        if (cachedHardware?.key === key) return cachedHardware.delta;
        const temporary: OrkRocket[] = [];
        try {
          const built = buildDesign(buildInput, {
            ...KERNEL_HANDLES,
            reset: () => {},
            build: engine => {
              const rocket = KERNEL_HANDLES.build(engine);
              temporary.push(rocket);
              return rocket;
            },
          });
          const delta = 'error' in built ? NaN : hardwareDeltaKgOf(built);
          hardwareCache.set(id, { key, delta });
          return delta;
        } finally {
          for (const rocket of temporary) rocket.release();
        }
      };
      const getHardwareDeltaKg = () => {
        hardwareDelta ??= calculateHardwareDeltaKg();
        return hardwareDelta;
      };
      // The design hashes, mount paths and revision flags do not depend on hardware delta.
      const state = { ...provenanceKeyOf({ tree: resolved.tree, physicsKey: physicsKeyOf(resolved.tree.components),
        assigned: motors, refusedMountIds: refusals, hardwareDeltaKg: 0, launch,
        aero: { aeroMode, effectiveKbf, autoSupersonic } }), motors, getHardwareDeltaKg };
      states.set(stateKey, state);
      return state;
    },
    conditionsKey: provenanceKey.conditionsKey,
    model: { aeroMode, effectiveKbf, autoSupersonic },
    // Each owner flies its own motor's automatic exit, even while inactive.
    hasNozzle: [activeConfigId, ...savedConfigs.map(c => c.id)].some(id => {
      const cfg = savedConfigs.find(c => c.id === id);
      const working = id === activeConfigId;
      const resolved = resolveFlightState(!working && cfg ? ownerTree(cfg) : tree,
        savedConfigs, id, detachedOverrides, working ? mountMotors : cfg?.motors ?? mountMotors);
      return stagesWithNozzle(withFlownNozzles(resolved.tree,
        stageMotors(resolved.tree, assignedMotorsOf(resolved.mountMotors, mounts), working ? refusedMountIds
          : runs.find(run => run.flightConfigId === id)?.refusedMountIds),
        ownerLookup(resolved.mountMotors)).tree).length > 0;
    }),
    requiresPhysicsRevision: provenanceKey.requiresPhysicsRevision,
    physicsRevisions: provenanceKey.physicsRevisions,
    motorSetKeyOf,
    hardwareDeltaKg,
    primaryMountOf: (ids) => primaryMountOf(tree, ids),
  };
}

/** Stable ids and sparse layers ride through; references retain the stored tie order. */
export function exportConfigs(
  configs: readonly SavedConfig[], tree: FlightTree, exLibrary: ExLibrary, flown: FlownAutoDelays = {},
): OrkExportConfig[] {
  const lookupExLibrary = memoizeExLibrary(exLibrary);
  return configs.map((c) => ({
    id: c.id, name: c.name, isDefault: c.isDefault,
    ...(c.stageActiveness ? { stageActiveness: c.stageActiveness } : {}),
    ...(c.motorLoadoutRefusal ? { motorLoadoutRefusal: c.motorLoadoutRefusal } : {}),
    ...(c.statedGuides ? { statedGuides: c.statedGuides } : {}),
    motors: exportMotorSet({ records: c.motors, refs: c.unmatchedRefs, tree, flown, configKey: c.id, exLibrary: lookupExLibrary, first: 'refs',
      ignitions: { ...tree.ignitionDefaults, ...c.ignitions } }),
    ...(c.ignitions ? { ignitions: c.ignitions } : {}),
    ...(c.deployments ? { deployments: c.deployments } : {}),
    ...(c.separations ? { separations: c.separations } : {}),
    ...(c.nozzles ? { nozzles: c.nozzles } : {}),
    ...(c.stageMassOverrides ? { stageMassOverrides: c.stageMassOverrides } : {}),
  }));
}
