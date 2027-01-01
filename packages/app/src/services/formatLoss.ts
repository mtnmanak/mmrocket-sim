import { noteField } from './noteField.js';
import { rocketDisplayName } from './fileName.js';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { getCatalogue, matchDbMotor, manufacturerMatches, type MotorDbEntry } from './motorDb.js';
import { asStageNodes, hasStageParts, nameOr, stageDefaultName } from '../tree/treeModel.js';
import { num, numOpt } from '../tree/nodeNum.js';
import { surfaceRoughnessOf } from '../tree/schema.js';
import { flownDeployEvent } from '../tree/deployEvent.js';
import { motorLengthLossNotes } from '../tree/motorLength.js';
import { savedConfigLabel, type SavedConfig, type FlightOverrides } from '../model/design.js';
import { overrideFor, resolveFlightState } from './flightState.js';
import { exportIgnitions } from './foreignConfigLayers.js';
import { DEFAULT_CONDITIONS, DEFAULT_MAX_FLIGHT_TIME_S, DEFAULT_TIME_STEP_S, flownRodAimDeg, type LaunchConditions } from './launchConditions.js';
import { ORK_MACH_ALT_LOSS, type MeasuredFigures, type OrkExportFlightData, type OrkExportMotor } from './orkFile.js';
import { exportRkt, rktPackedChuteSize, rktRecoveryCount, type RktPartInfo } from './rocksimFile.js';
import { cdx1DoubleWedgeLosesTrailingEdge, cdx1ChargeTime, cdx1EngineSlots, cdx1RecoveryDelayNote, cdx1RodAimNote, cdx1WrittenParts, exportCdx1, type Cdx1Separation, type Cdx1LaunchFigures } from './rasaeroFile.js';
import { nozzleExportNotes, STATED_MOTOR_NOZZLE_RKT_LOSS } from './nozzleExport.js';
import { windProfileSaveNotes } from './windProfile.js';
import { designProvenanceLossNotes } from './designProvenance.js';
import { cleanDocumentExpressions } from './documentExpressions.js';
import { cleanDocumentMaterials } from './documentMaterials.js';
import type { FlightTree } from '../model/design.js';
import { knownIgnitionEvent } from './ignitionEvent.js';
import type { RepairedMotorSpec } from './thrustcurve.js';
import { INITIAL_UNITS, noticeNumber, noticeQuantity, type UnitSelection } from '../prefs/units.js';

export type LossyFormat = 'rkt' | 'cdx1';
export interface FormatLossReport {
  format: LossyFormat;
  /** The real exporter's refusal, without translating or duplicating its rules. */
  refused: string | null;
  /** An empty design is also refused by the .ork writer. */
  orkFallback?: false;
  losses: string[];
  compatibilityNotes?: string[];
  hasMachAlt?: true;
}

export function nativeSaveNote(hasMachAlt: boolean, format: LossyFormat, refused = false): string {
  return 'Save as .ork to keep the design in the app’s native format.'
    + (!hasMachAlt ? '' : format === 'cdx1' ? ` Save .ork leaves out the RASAero Mach-Alt table.${refused ? '' : ' Save .CDX1 keeps it.'}`
      : ' Save .ork also leaves out the RASAero Mach-Alt table.');
}
export interface FormatLossInput {
  tree: RocketTree;
  fileMachAlt?: readonly [number, number][];
  /** Stored intent when the CDX1 writer receives a resolved flight tree. */
  storedNozzleTree?: RocketTree;
  /** The same computed component snapshot passed to the real RockSim save. */
  compInfo?: Record<string, RktPartInfo>;
  /** The figures passed to the real RASAero save. null means the build is unavailable. */
  cdx1Figures?: Cdx1LaunchFigures | null;
  /** Active/detached layered tuples, supplied with the component-default tree. */
  overrides?: FlightOverrides;
  motors: Record<string, OrkExportMotor>;
  launch: LaunchConditions;
  configs: SavedConfig[];
  activeConfigId: string | null;
  measured: MeasuredFigures;
  /** Only summaries eligible for the .ork, not the whole Saved runs library. */
  flightData: Record<string, OrkExportFlightData>;
  /** The user's altitude unit, for the writer's refusals (RktExportInput.distanceUnit); metres when absent. */
  distanceUnit?: string;
  units?: UnitSelection;
}
export const formatExtension = (format: LossyFormat): '.rkt' | '.CDX1' => format === 'rkt' ? '.rkt' : '.CDX1';
/** The program a lossy format belongs to, named beside the extension so a reader connects `.rkt` with a file format. */
export const formatProgram = (format: LossyFormat): 'RockSim' | 'RASAero II' => format === 'rkt' ? 'RockSim' : 'RASAero II';
/** "The RockSim file format (.rkt)": the phrase the header badge and its dialog use for a lossy format. */
export const formatPhrase = (format: LossyFormat, start = false): string =>
  `${start ? 'The' : 'the'} ${formatProgram(format)} file format (${formatExtension(format)})`;
/** "1 item" / "N items" for a loss count. */
export const lossItems = (n: number): string => `${n} ${n === 1 ? 'item' : 'items'}`;

/** The panel labels, also used to explain which previous-site settings an open kept. */
export const launchFieldLabels: Partial<Record<keyof LaunchConditions, string>> = {
  launchRodLengthM: 'Rod length', launchRodAngleDeg: 'Rod angle', launchRodAimDeg: 'Rod aim',
  launchGuideAllowance: 'Allow for lug and rail-button positions', windAverage: 'Wind avg', windStdDev: 'Wind gusts σ',
  launchAltitudeM: 'Site altitude', temperatureC: 'Temperature', pressureHPa: 'Station pressure',
  latitudeDeg: 'Latitude', longitudeDeg: 'Longitude', geodeticMethod: 'Geodetic calculations', timeStepS: 'Time step',
  maxFlightTimeS: 'Maximum flight time',
};
function lostLaunchFields(format: LossyFormat, launch: LaunchConditions): string[] {
  const carried = new Set<keyof LaunchConditions>(format === 'cdx1'
    ? ['launchRodLengthM', 'launchRodAngleDeg', 'windAverage', 'launchAltitudeM', 'temperatureC', 'pressureHPa'] : []);
  const defaults: Partial<LaunchConditions> = { ...DEFAULT_CONDITIONS, launchRodAimDeg: 0,
    launchGuideAllowance: true, longitudeDeg: null, geodeticMethod: 'spherical', timeStepS: DEFAULT_TIME_STEP_S,
    maxFlightTimeS: DEFAULT_MAX_FLIGHT_TIME_S };
  return (Object.keys(launchFieldLabels) as (keyof LaunchConditions)[]).filter(key => {
    if (carried.has(key)) return false;
    // Rod aim flies nothing on a vertical rod (flownRodAimDeg), so only an
    // effective aim is a loss. A .CDX1 names that one in cdx1RodAimNote, never here.
    if (key === 'launchRodAimDeg') return format === 'rkt' && flownRodAimDeg(launch) !== null;
    return (launch[key] ?? defaults[key]) !== defaults[key];
  }).map(key => launchFieldLabels[key]!);
}

const planar = (n: ComponentNode) => ['trapezoidfinset', 'freeformfinset', 'ellipticalfinset'].includes(n.type);
const has = (n: ComponentNode, ...keys: string[]) => keys.some(k => n[k] !== undefined && n[k] !== null);
const nonzero = (n: ComponentNode, ...keys: string[]) => keys.some(k => num(n, k, 0) !== 0);
const named = (n: ComponentNode) => `“${noteField(nameOr(n, n.type))}”`;
function losesTrailingEdge(n: ComponentNode): boolean {
  const te = numOpt(n, 'airfoilTeDiamond');
  if (n['airfoilSection'] === 'hexagonal') return false;
  if (n['airfoilSection'] !== 'doublewedge') return (te ?? 0) !== 0;
  return cdx1DoubleWedgeLosesTrailingEdge(n, te);
}
/**
 * WHETHER A READER MATCHING ONLY THE MOTOR'S NAME CAN LAND ON ANOTHER MOTOR —
 * the "Motor identity" line. Two matchDbMotor runs, one over a copy of the
 * whole catalogue, for every motor on every Save preview, which runs 500 ms
 * after each edit: measured at about 2 ms a motor (review of v0.174,
 * 2026-10-10). The verdict depends on the designation, the maker and the
 * catalogue rows alone, so it is kept per catalogue: getCatalogue() hands back
 * a new array whenever the catalogue overlay changes (motorDb
 * setCatalogueOverlay), and a WeakMap on that array drops the old verdicts
 * with it.
 */
const identityVerdicts = new WeakMap<readonly MotorDbEntry[], Map<string, boolean>>();
function motorIdentityLost(m: OrkExportMotor): boolean {
  if (m.exMotorId || m.exMotorSpec || m.exDefinition) return false;
  const catalogue = getCatalogue();
  let verdicts = identityVerdicts.get(catalogue);
  if (!verdicts) { verdicts = new Map(); identityVerdicts.set(catalogue, verdicts); }
  const key = JSON.stringify([m.designation, m.manufacturer ?? null]);
  const known = verdicts.get(key);
  if (known !== undefined) return known;
  const match = matchDbMotor(m.designation, undefined, catalogue, m.manufacturer);
  const other = match && matchDbMotor(m.designation, undefined, catalogue.filter(row => row !== match.motor), m.manufacturer);
  const lost = !match || match.rivals.length > 0 || (Boolean(m.manufacturer)
    && !manufacturerMatches(m.manufacturer!, match.motor.manufacturerAbbrev, match.motor.designation))
    || Boolean(other && other.tier === match.tier && manufacturerMatches(other.motor.manufacturerAbbrev, match.motor.manufacturerAbbrev));
  verdicts.set(key, lost);
  return lost;
}

function nodesOf(tree: RocketTree): ComponentNode[] {
  const out: ComponentNode[] = [];
  const walk = (nodes: ComponentNode[]) => { for (const n of nodes) { out.push(n); walk(n.children ?? []); } };
  walk(asStageNodes(tree));
  return out;
}

/** Shared assembly for preview, header and post-save notice; never reads the engine or storage. */
export function checkFormatLoss(format: LossyFormat, input: FormatLossInput): FormatLossReport {
  const losses: string[] = [];
  const compatibilityNotes: string[] = [];
  const active = input.configs.find(c => c.id === input.activeConfigId);
  losses.push(...designProvenanceLossNotes(input.tree, format));
  if (Object.values(input.motors).some(motor => motor.curveAsFiled && !motor.unresolvedReference)
    || input.configs.some(config => Object.values(config.motors).some(motor => (motor.spec as RepairedMotorSpec).curveAsFiled))) {
    losses.push('“Fly the file as it is” is not saved for motors in this format. Save .ork to keep the choice.');
  }
  // Part materials in RockSim do not preserve the reusable document list.
  const count = cleanDocumentMaterials((input.tree as FlightTree).documentMaterials).length;
  if (count) losses.push(count === 1
    ? '1 document material is not saved; use .ork to keep it.'
    : `${count} document materials are not saved; use .ork to keep them.`);
  const expressions = cleanDocumentExpressions((input.tree as FlightTree).documentExpressions).length;
  if (expressions) losses.push(expressions === 1
    ? '1 custom expression for desktop OpenRocket plots is not saved; use .ork to keep it.'
    : `${expressions} custom expressions for desktop OpenRocket plots are not saved; use .ork to keep them.`);
  let refused: string | null = null;
  /** Each stage's separation as the .CDX1 writer states it. */
  const staging: Cdx1Separation[] = [];
  const writtenChargeTypes = new Set<ComponentNode>();
  const originalTree = input.tree;
  try {
    // Geometry/motor refusals and the writer's existing notes stay owned by the
    // writer, which runs dry: every refusal and note, no XML.
    if (format === 'rkt') exportRkt({ name: rocketDisplayName(input.tree.name), tree: input.tree,
      motors: input.motors, overrides: input.overrides, measured: input.measured, compInfo: input.compInfo ?? {},
      notes: losses, compatibilityNotes, dryRun: true, writtenChargeTypes,
      ...(input.distanceUnit !== undefined ? { distanceUnit: input.distanceUnit } : {}) });
    else exportCdx1({ name: rocketDisplayName(input.tree.name), tree: input.tree,
      motors: input.motors, overrides: input.overrides, launch: input.launch, ...input.cdx1Figures,
      stageActiveness: active?.stageActiveness, notes: losses, units: input.units, dryRun: true, staging });
  } catch (e) { refused = e instanceof Error ? e.message : String(e); }
  if (!refused && format === 'cdx1' && asStageNodes(input.tree).length > 1 && input.cdx1Figures === null) {
    refused = 'The app could not calculate the stage weights and CGs. Fix the design before saving .CDX1.';
  }
  // Remaining loss predicates must inspect the same effective settings as the writer.
  input = { ...input,
    motors: exportIgnitions(input.tree, input.motors, input.overrides ?? {})!,
    tree: resolveFlightState(input.tree, [], null, input.overrides ?? {}, {}).tree };
  const ext = formatExtension(format);
  const engineSlots = format === 'cdx1' ? cdx1EngineSlots({ ...input, stageActiveness: active?.stageActiveness }) : [];
  const exportedEngines = engineSlots.map(s => s.engine);
  losses.push(...windProfileSaveNotes(input.launch, ext), ...motorLengthLossNotes(input.tree, ext));
  if (format === 'cdx1') {
    losses.push(...nozzleExportNotes(input.storedNozzleTree ?? input.tree, ext, exportedEngines,
      engineSlots.map(slot => Boolean(slot.excludedMotors?.length))));
    for (const note of [cdx1RodAimNote(input.launch), cdx1RecoveryDelayNote(input.tree, input.units)]) if (note) losses.push(note);
  }
  const nodes = nodesOf(input.tree);
  const originalNodes = input.tree === originalTree ? nodes : nodesOf(originalTree);
  const stages = asStageNodes(input.tree);
  const excludedMotors = new Set(stages.flatMap((stage, i) => engineSlots[i]?.switchedOff
    ? nodesOf({ components: [stage] }).map(n => overrideFor(input.motors, n.id ?? '')) : []));
  const add = (condition: boolean, text: string) => { if (condition) losses.push(text); };
  const parts = (predicate: (n: ComponentNode) => boolean, text: string, source = nodes) => {
    const found = source.filter(predicate);
    if (found.length) losses.push(`${text}: ${found.map(named).join(', ')}.`);
  };
  // RECOVERY-CHARGES-1: only mass objects emitted with the charge type leaf can keep their comments.
  parts(n => !writtenChargeTypes.has(n) && typeof n['comment'] === 'string' && n['comment'].length > 0,
    'Part comments are not saved; use .ork to keep them', originalNodes);
  const launchFields = lostLaunchFields(format, input.launch);
  add(launchFields.length > 0, `Launch settings (${launchFields.join(', ')}) are not saved; another reader opens with its own defaults.`);
  const otherConfigs = input.configs.filter(c => c.id !== input.activeConfigId);
  add(otherConfigs.length > 0, `Flight configurations: only ${active ? `“${noteField(savedConfigLabel(active, input.tree))}”` : 'the current working setup'} is written. Other configurations' motors, deployment, ignition, separation, stage on/off and stage mass settings are not kept.`);
  // audit 2026-10-11, S1d-1: all-true desktop OR maps lose no disabled stages.
  // CDX1 can switch off boosters in the written simulation. Other configurations have their own loss line above.
  const lostMark = input.configs.some(c => Object.entries(c.stageActiveness ?? {}).some(([id, on]) => !on
    && (format !== 'cdx1' || (c === active && stages[0]?.id === id))));
  const loadoutRefusal = input.configs.some(c => c.motorLoadoutRefusal);
  add(lostMark || loadoutRefusal, lostMark && loadoutRefusal
    ? 'Which stages each flight configuration switches off, and the record of configuration motors that could not be loaded, are not kept.'
    : lostMark ? 'Which stages each flight configuration switches off is not kept.'
      : 'The record of configuration motors that could not be loaded is not kept.');
  add(Object.keys(input.flightData).length > 0, 'Flight summaries, their warnings and simulation provenance are not kept.');
  const motors = Object.values(input.motors).filter(motor => !excludedMotors.has(motor));
  for (const m of motors) {
    add(Boolean(m.exMotorId || m.exMotorSpec || m.exDefinition), `EX motor “${noteField(m.designation)}”: its curve, definition and available delays are not embedded; only a motor reference can travel.`);
  }
  add(motors.some(m => m.padMassKg != null), 'Weighed pad mass is not kept as an editable measurement tied to its motor loadout.');
  add(motors.some(motorIdentityLost),
    'Motor identity: exact motor dimensions, type and digest are not kept; the reader must match the motor name in its own database.');
  parts(n => numOpt(n, 'overrideCD') !== undefined || n['overrideSubcomponentsCD'] === true || n['mmrBaseDragDeclaration'] === true,
    'Drag overrides and base-drag declarations are not kept');
  parts(n => planar(n) && typeof n['filletMaterialGroup'] === 'string', 'Fillet material group is not kept');
  parts(n => ['bodytube', 'innertube'].includes(n.type) && n['motorMount'] !== true
    && numOpt(n, 'maxMotorLength') !== undefined && num(n, 'maxMotorLength', -1) >= 0,
  'Dormant maximum motor length settings are not kept');

  if (format === 'rkt') {
    if (input.fileMachAlt?.length) losses.push(ORK_MACH_ALT_LOSS);
    add(input.configs.some(c => Object.values(c.motors).some(m => m.meta.statedNozzleExitM !== undefined)
        || Object.values(c.unmatchedRefs ?? {}).some(ref => ref.statedNozzleExitM !== undefined)),
      STATED_MOTOR_NOZZLE_RKT_LOSS);
    parts(n => n.type === 'stage' && Boolean(n.name) && n.name !== stageDefaultName(stages.indexOf(n)),
      'Axial stage names are not kept');
    // A blank dimension, density, instance count or automatic radius goes out
    // as the value the kernel flies (exportRkt; review of v0.174), so there is
    // no line for one here.
    parts(n => n.type === 'railbutton', 'Rail buttons, including their mass and drag, are omitted');
    parts(n => (n.type as string) === 'protuberance', 'Protuberances, including their mass and drag, are omitted');
    parts(n => n.type === 'fairing', 'Camera shrouds become mass objects; shape, aerodynamics and any separate mass override are not kept');
    parts(n => ['nosecone', 'transition'].includes(n.type) && String(n['shape'] ?? (n.type === 'nosecone' ? 'ogive' : 'conical')) === 'ogive'
      && has(n, 'shapeParameter'), 'Ogive shape parameters are not kept');
    parts(n => n.type === 'transition' && (has(n, 'clipped') || ['fore', 'aft'].some(side =>
      num(n, `${side}ShoulderLength`, 0) === 0 && has(n, `${side}ShoulderThickness`, `${side}ShoulderCapped`))),
    'Transition clipping and stored zero-length shoulder construction are not kept');
    parts(n => planar(n) && (Boolean(n['airfoilSection']) || nonzero(n, 'airfoilLeDiamond', 'airfoilTeDiamond', 'finLeRadius')),
      'Supersonic fin sections and edge dimensions are not kept; the basic rounded/airfoil cross-section is kept');
    parts(n => n.type === 'bodytube' && n['caseAirframe'] === true, 'Motor case-as-airframe settings are not kept');
    parts(n => ['centeringring', 'bulkhead'].includes(n.type) && (num(n, 'instanceCount', 1) > 1 || nonzero(n, 'instanceSeparation')),
      'Multiple ring or bulkhead instances and spacing are not kept; only one is written');
    parts(n => ['centeringring', 'bulkhead', 'engineblock', 'tubecoupler'].includes(n.type) && nonzero(n, 'radialPosition'),
      'Ring radial offsets are not kept; these parts reopen on the centerline');
    parts(n => n.type === 'launchlug' && (num(n, 'instanceCount', 1) > 1 || nonzero(n, 'instanceSeparation')),
      'Multiple launch lug instances and spacing are not kept; only one is written');
    // A .rkt has no packed size. A streamer or shock cord reopens on the
    // kernel's own, so only a stated one is lost; a parachute reopens on the
    // size desktop's RockSim reader makes up from its parent and diameter
    // (rktPackedChuteSize), so it is lost whenever what it flies differs from
    // that — a blank one included, which flew the kernel's 25 mm x 12.5 mm.
    const parentOf = new Map<ComponentNode, ComponentNode>();
    for (const p of nodes) for (const c of p.children ?? []) parentOf.set(c, p);
    const repacks = (n: ComponentNode): boolean => {
      let emittedParent = parentOf.get(n);
      while (emittedParent?.type === 'tubecoupler') emittedParent = parentOf.get(emittedParent);
      const packed = rktPackedChuteSize(emittedParent, num(n, 'diameter', 0.3) / Math.sqrt(rktRecoveryCount(n)));
      return Math.abs(num(n, 'packedLength', 0.025) - packed) > 1e-6
        || Math.abs(num(n, 'packedRadius', 0.0125) - packed) > 1e-6;
    };
    parts(n => n.type === 'parachute' ? repacks(n)
      : ['streamer', 'shockcord'].includes(n.type) && has(n, 'packedLength', 'packedRadius'),
    'Packed recovery dimensions are not kept by other readers; the app preserves them in extra fields');
    // The writer reports lost assignments separately from the mass objects' type and radius.
    parts(n => writtenChargeTypes.has(n) && has(n, 'radius'), 'Deployment-charge radius is not kept', originalNodes);
    parts(n => n.type === 'masscomponent' && !writtenChargeTypes.has(n) && (has(n, 'radius') || Boolean(n['massComponentType'])),
      'Mass-object size and type (such as electronics) are not kept', originalNodes);
    // RockSim has one mass per object. The writer states the one that flies.
    parts(n => n.type === 'masscomponent' && numOpt(n, 'overrideMass') !== undefined
      && numOpt(n, 'overrideMass') !== num(n, 'mass', 0.01),
      'A mass override becomes the mass object’s own mass; the mass it replaces is not kept', originalNodes);
    parts(n => ['parachute', 'streamer'].includes(n.type) && numOpt(n, 'cd') === 0.75,
      'Fixed recovery Cd of 0.75 reopens on Auto');
    // exportRkt writes a blank Cd as the one the kernel flies (kernelRecoveryCd),
    // and importRkt keeps any Cd but 0.75 as a typed one, so an Auto Cd reopens
    // fixed. A parachute flies the same number either way; a streamer's
    // automatic Cd follows its strip, and stops following it.
    parts(n => (n.type === 'parachute' || n.type === 'streamer') && numOpt(n, 'cd') === undefined,
      'Automatic recovery Cd is saved as the number it flies now and reopens as a fixed Cd; a streamer’s no longer follows the strip’s size or material');
    parts(n => n.type === 'shockcord' && numOpt(n, 'overrideCGX') !== undefined, 'Shock-cord CG overrides are discarded when reopened here');
    parts(n => ['nosecone', 'transition', 'bodytube', 'innertube', 'centeringring', 'bulkhead', 'engineblock',
      'tubecoupler', 'trapezoidfinset', 'ellipticalfinset', 'freeformfinset', 'podset', 'parallelstage',
      'launchlug', 'tubefinset', 'parachute', 'streamer'].includes(n.type) && num(n, 'overrideCGX', 1) <= 0,
    'CG overrides at or ahead of the part’s front reopen here on the computed CG');
    parts(n => surfaceRoughnessOf(n, parentOf.get(n)) === undefined
      && ['rough', 'finishpolished', 'roughunfinished', 'optimum', 'mirror'].includes(String(n['finish'])),
      'Surface finish is reduced to RockSim’s nearest finish choice');
    parts(n => ['stage', 'parallelstage'].includes(n.type) && has(n, 'separationEvent', 'separationDelay', 'separationAltitude'),
      'Separation settings are not kept; the reader supplies its own separation defaults');
    parts(n => ['stage', 'parallelstage'].includes(n.type) && typeof n['overrideIncludesMotor'] === 'string' && n['overrideIncludesMotor'] !== '',
      'Stage mass includes-motor bookkeeping is not kept; the reader cannot recover the original weighing');
  } else {
    add(Boolean(input.tree.name?.includes('\n')), 'Rocket name text after the first line is not restored when this file is reopened.');
    // What the writer writes is the writer's own selection (cdx1WrittenParts),
    // never a copy of it here. This includes the stepped fin-can pattern
    // and the liner the reader recreates from its exported geometry.
    const written = cdx1WrittenParts(input.tree);
    for (const shoulder of written.canShoulders) {
      add((shoulder.children ?? []).some(n => n.type.endsWith('finset')), `fins on ${named(shoulder)}: not in the file.`);
      add(String(shoulder['shape'] ?? 'conical') !== 'conical', `${named(shoulder)}'s ${noteField(String(shoulder['shape']))} shape is written as conical.`);
    }
    // A booster's nose cone is named by the booster geometry line below.
    const boosterNose = (n: ComponentNode) => n.type === 'nosecone' && stages.slice(1).some(s => s.children?.includes(n));
    parts(n => (['nosecone', 'bodytube', 'transition'].includes(n.type) && !written.exterior.has(n) && !boosterNose(n))
      || (n.type.endsWith('finset') && !written.fins.has(n)),
    'Exterior parts outside the written body/fin-can chain lose their geometry and drag. Their weight and balance count only in the figures the file writes for included stages. A booster with no engine is excluded');
    const innerKinds: Record<string, string> = { innertube: 'inner tubes', tubecoupler: 'couplers', centeringring: 'centering rings',
      bulkhead: 'bulkheads', engineblock: 'engine blocks', shockcord: 'shock cords', masscomponent: 'mass objects', fairing: 'camera shrouds' };
    // Unknown restored types must not read Object.prototype (audit 2026-10-11, S1d-6).
    const kinds = [...new Set(nodes.filter(n => !written.canLiners.has(n))
      .map(n => Object.hasOwn(innerKinds, n.type) ? innerKinds[n.type] : undefined).filter(Boolean))];
    add(kinds.length > 0, `Inner parts (${kinds.join(', ')}) lose their geometry, placement and individual settings. Their weight and balance count only in the cumulative stage weights and CGs written for included stages. A booster with no engine is excluded. If no stage weights can be written, this save also loses the weight of those parts.`);
    add(input.measured.massKg != null || input.measured.cgM != null, 'Measured mass & CG entries are not kept as editable measurements.');
    parts(n => has(n, 'overrideMass', 'overrideCGX'),
      'Individual mass and CG overrides affect only the figures the file writes for included stages. A booster with no engine is excluded. The overrides and included-motor settings are lost as editable settings');
    // The names importCdx1 gives the parts it rebuilds (formatLoss.test.ts
    // reads them back through it), keyed by the part each one is written from.
    const recreatedNames = new Map<ComponentNode, string>();
    for (const [i, stage] of written.stages.entries()) {
      const stageName = stageDefaultName(i);
      recreatedNames.set(stage, stageName);
      for (const n of stage.children ?? []) {
        if (n.type === 'bodytube') recreatedNames.set(n, i === 0 ? 'Body tube' : `${stageName} body tube`);
        if (n.type === 'nosecone' && i === 0) recreatedNames.set(n, 'Nose cone');
        if (n.type === 'transition' && i === 0) recreatedNames.set(n, 'Transition');
      }
      const shoulder = written.boosterShoulders.get(stage);
      if (shoulder) recreatedNames.set(shoulder, `${stageName} shoulder`);
      const boatTail = written.boosterBoatTails.get(stage);
      if (boatTail) recreatedNames.set(boatTail, `${stageName} boat tail`);
    }
    for (const n of written.fins) if (planar(n)) recreatedNames.set(n, 'Fins');
    for (const lug of written.lugs) recreatedNames.set(lug, 'Launch lug');
    for (const hardware of written.hardware) recreatedNames.set(hardware,
      hardware['rasaeroHardware'] === 'railguide' ? 'RASAero rail guides' : 'RASAero launch shoes');
    for (const n of written.steppedCans) recreatedNames.set(n, 'Fin can tube');
    for (const n of written.canLiners) recreatedNames.set(n, 'Fin can liner');
    for (const n of written.canShoulders) recreatedNames.set(n, 'Fin can shoulder');
    for (const [pod, part] of written.pods) {
      if (part.kind === 'finCan') {
        recreatedNames.set(pod, 'Fin can');
        recreatedNames.set(part.can, 'Fin can tube');
      } else {
        if (written.stages.length > 1) recreatedNames.set(pod, 'Boat tail pod');
        recreatedNames.set(part.boatTail, 'Boat tail');
      }
    }
    written.recovery.forEach((slot, i) => {
      if (slot.eventType !== 'None') recreatedNames.set(slot.chute, i === 0 ? 'Drogue' : 'Main');
    });
    parts(n => Boolean(n.name) && n.name !== recreatedNames.get(n), 'Component and stage names are replaced with the reader’s names');
    parts(n => !written.canLiners.has(n)
      && (has(n, 'materialName', 'density', 'surfaceMaterialName', 'surfaceDensity', 'lineMaterialName', 'lineDensity', 'filled')
        || (!planar(n) && has(n, 'thickness'))),
      'Materials and walls (except fin thickness) are not kept; the reader supplies its own construction defaults');
    parts(n => ['nosecone', 'transition'].includes(n.type) && has(n, 'shoulderRadius', 'shoulderLength', 'shoulderThickness', 'shoulderCapped',
      'foreShoulderRadius', 'foreShoulderLength', 'foreShoulderThickness', 'foreShoulderCapped', 'aftShoulderRadius', 'aftShoulderLength', 'aftShoulderThickness', 'aftShoulderCapped', 'clipped'),
    'Nose and transition shoulders and clipping are not kept');
    parts(n => n.type === 'nosecone' && numOpt(n, 'shapeParameter') !== undefined
      && ((String(n['shape'] ?? 'ogive') === 'ogive' && n['shapeParameter'] !== 1)
        || (n['shape'] === 'haack' && n['shapeParameter'] !== 0 && ![1 / 3, 0.33].some(lv => Math.abs(Number(n['shapeParameter']) - lv) < 5e-4))), // 0.33: LV-Haack as opened up to v0.271
      'Nose shape parameter detail is reduced to RASAero’s tangent-ogive or Haack choices');
    for (const stage of stages.slice(1)) {
      const kids = stage.children ?? [];
      add(kids.some(n => n.type === 'nosecone') || kids.filter(n => n.type === 'bodytube').length > 1
        || kids.some(n => n.type === 'transition' && String(n['shape'] ?? 'conical') !== 'conical'),
      `Booster geometry ${named(stage)}: forward noses are omitted, tube boundaries and radii collapse to one tube, and shoulder/boat-tail shapes become conical.`);
      // A blank (automatic) booster gets its one note from nozzleExportNotes.
      const index = stages.indexOf(stage);
      const storedExit = asStageNodes(input.storedNozzleTree ?? input.tree)[index]?.['nozzleExitDiameter'];
      const reason = engineSlots[index]?.excludedMotors?.length ? 'this booster is switched off' : 'this stage has no exported engine';
      add(storedExit != null && num(stage, 'nozzleExitDiameter', 0) > 0 && !exportedEngines[index],
        `Booster nozzle ${named(stage)} is not kept because ${reason}.`);
    }
    parts(n => planar(n) && nonzero(n, 'cant', 'rotation'), 'Fin cant and rotation are not kept');
    parts(n => planar(n) && has(n, 'tabHeight', 'tabLength', 'tabOffset'), 'Fin tabs and their positions are not kept');
    const writtenPlanarFin = (n: ComponentNode) => planar(n) && written.fins.has(n);
    parts(n => (writtenPlanarFin(n) || n.type === 'podset') && (n['position'] as { method?: string } | undefined)?.method === 'absolute',
      'Absolute fin or pod positions are not kept; their exported offset becomes zero');
    parts(n => written.fins.has(n) && !written.transitionFins.has(n) && n.type === 'freeformfinset', 'Freeform fins reopen as trapezoids; the editable outline and its root origin are not kept');
    const losesWrittenTrailingEdge = (n: ComponentNode) => writtenPlanarFin(n) && losesTrailingEdge(n);
    parts(n => writtenPlanarFin(n) && ((!n['airfoilSection'] && nonzero(n, 'airfoilLeDiamond', 'airfoilTeDiamond', 'finLeRadius'))
      || (Boolean(n['airfoilSection']) && n['crossSection'] !== undefined && n['crossSection'] !== 'airfoil')
      || losesTrailingEdge(n)),
    'Fin section detail is not all kept: unselected edge dimensions and independent classic cross-sections are lost');
    parts(n => losesWrittenTrailingEdge(n) && n['airfoilSection'] === 'doublewedge', 'Doublewedge trailing edge is derived by the reader');
    parts(n => losesWrittenTrailingEdge(n) && n['airfoilSection'] !== 'doublewedge', 'Fin trailing edge is not kept');
    parts(n => n['motorMount'] === true || n['caseAirframe'] === true || nonzero(n, 'motorOverhang'),
      'Motor mounts lose their identity, location, overhang and case-as-airframe setting');
    const launchDelayNoted = (m: Pick<OrkExportMotor, 'ignitionEvent' | 'ignitionDelay'>) =>
      (knownIgnitionEvent(m.ignitionEvent ?? null) ?? 'automatic') === 'automatic' && (m.ignitionDelay ?? 0) !== 0
      && nodesOf({ components: stages.slice(-1) }).some(n => overrideFor(input.motors, n.id ?? '') === m);
    const stageMotors = stages.map(s => nodesOf({ components: [s] }).flatMap(n => {
      const motor = overrideFor(input.motors, n.id ?? '');
      return motor && !('cdx1Omission' in motor && motor.cdx1Omission) && !excludedMotors.has(motor) ? [motor] : [];
    }));
    const launchEngineIndex = exportedEngines.reduce((lowest, engine, index) => engine ? index : lowest, -1);
    for (const [stageIndex, slot] of engineSlots.entries()) {
      const m = slot.motor;
      if (!slot.engine || !m) continue;
      add((m.delay !== undefined || Boolean(m.autoDelay)) && !slot.delayLossNoted,
        `Motor “${noteField(m.designation)}”: selected ejection delay (including plugged/Auto) is not kept; the reader chooses its own delay.`);
      const ignition = knownIgnitionEvent(m.ignitionEvent ?? null) ?? 'automatic';
      if (ignition === 'never' || (ignition === 'launch' && stageIndex === launchEngineIndex && (m.ignitionDelay ?? 0) === 0)) continue;
      const chargeHandledByWriter = ignition === 'ejectioncharge' || (ignition === 'automatic' && cdx1ChargeTime(engineSlots[stageIndex + 1]) !== undefined);
      const coveredByExcludedBooster = Boolean(engineSlots[stageIndex + 1]?.excludedLoadedMotor);
      add(!coveredByExcludedBooster && !launchDelayNoted(m) && !chargeHandledByWriter && (!['automatic', 'burnout'].includes(ignition) || (ignition !== 'burnout' && (m.ignitionDelay ?? 0) !== 0)),
        `Motor “${noteField(m.designation)}”: ignition trigger/timing is not kept; only burnout-relative delays can be written for the upper two stages.`);
    }
    // Automatic is launch only on the bottom active core stage (AxialStage).
    const launchStage = stages.length - 1;
    for (let i = 0; i < launchStage; i++) {
      const { engine, motor: m } = engineSlots[i]!;
      if (!engine || !m || (knownIgnitionEvent(m.ignitionEvent ?? null) ?? 'automatic') !== 'automatic') continue;
      if (engineSlots[i + 1]?.excludedLoadedMotor || cdx1ChargeTime(engineSlots[i + 1]) !== undefined) continue; // written as the charge's time
      const below = stageMotors[i + 1] ?? [];
      if (!exportedEngines.slice(i + 1).some(Boolean)) {
        losses.push(`Motor “${noteField(m.designation)}” reopens at launch because there is no exported lower engine; its automatic ejection-charge trigger in the app is not kept.`);
        continue;
      }
      const timing = exportedEngines[i + 1]
        ? 'lights as the stage below separates in the .CDX1, not on its ejection charge.'
        : 'waits for burnout of the stage immediately below. That stage has no exported engine, so this motor would stay unlit on reopening.';
      losses.push(`Motor “${noteField(m.designation)}” ${timing}`
        + (below.length > 0 && below.every(lower => lower.delay === Infinity && !lower.autoDelay)
          ? ` The lower motor is plugged, so “${noteField(m.designation)}” would stay unlit in the app.` : ''));
    }
    const bottom = engineSlots[2];
    add(Boolean(bottom?.engine && bottom.motor && knownIgnitionEvent(bottom.motor.ignitionEvent) !== 'never'
      && !launchDelayNoted(bottom.motor) && (bottom.motor.ignitionDelay ?? 0) !== 0),
      'Bottom-stage ignition delay is not kept; Booster2 has no ignition-delay field.');
    parts(n => n.type === 'launchlug', 'Launch lugs lose placement, spacing and wall thickness. Only the first lug’s size on each supported sustainer tube or fin can is kept, and booster lugs are omitted');
    parts(n => n.type === 'railbutton', 'Rail buttons, including their geometry and drag, are omitted');
    parts(n => (n.type as string) === 'protuberance' && !written.omittedCanProtuberances.has(n), 'Protuberances lose placement, mass and custom Cd settings; grouped frontal areas on sustainer body tubes outside fin cans and two plate angles are kept, subject to rounding. Imported rail guides and launch shoes return to their hardware fields only as 90-degree flat plates with default Cd (unset or nonpositive), count 2 and positive dimensions and field values after formatting, on a written sustainer tube, fin-can tube or booster body. Each hardware field set holds one guide pair; shoe-pair areas combine');
    parts(n => written.omittedCanProtuberances.has(n), 'Protuberance drag on fin-can tubes is omitted. Save .ork to keep these parts and their drag');
    parts(n => n.type === 'streamer', 'Streamers and their deployment settings are omitted');
    const chutes = nodes.filter(n => n.type === 'parachute');
    const slotted = new Set(written.recovery.map(slot => slot.chute));
    for (const { chute, groundTrigger } of written.recovery) add(chute['deployEvent'] == null,
      `${named(chute)}: ejection deployment becomes apogee with no delay${groundTrigger ? ' when reopened in the app. RASAero and desktop OpenRocket use the ground-level altitude trigger for this slot.' : ' in the .CDX1.'}`);
    const omitted = chutes.filter(c => !slotted.has(c));
    add(omitted.length > 0, `Additional parachutes are omitted, including their delays: ${omitted.map(named).join(', ')}. Only the first two in the component tree are written.`);
    parts(n => n.type === 'parachute' && has(n, 'deployEvent') && !['apogee', 'altitude'].includes(flownDeployEvent(n['deployEvent'])),
      'Unsupported parachute events and their delays become disabled; these parachutes do not reopen');
    add(chutes.length > 0, 'Parachute construction, names, attachment, packing, lines and materials are not kept. Spill holes are folded into Cd, Auto Cd becomes a number, and the reader recreates recovery on the sustainer.');
    for (const [i, stage] of stages.entries()) {
      if (i === 0 || engineSlots[i]?.excludedMotors?.length) continue;
      const event = String(stage['separationEvent'] ?? 'ejection');
      const delay = num(stage, 'separationDelay', 0);
      const engine = Boolean(exportedEngines[i]);
      // A refused save writes no file, so it states no separation.
      if (refused === null && staging[i] && (event !== (engine ? 'burnout' : 'ejection') || (!engine && delay !== 0)))
        losses.push(`Separation ${named(stage)}: ${engine ? `${event} separation becomes burnout with ${noticeNumber(staging[i].seconds)} s delay`
          : 'reopens on ejection with 0 s delay because this stage has no exported engine'}.`
          + (delay !== 0 && (!staging[i].stated || !engine) ? ` The ${delay} s delay is not kept.` : ''));
      if (num(stage, 'separationAltitude', 200) !== 200) {
        losses.push(`Separation altitude ${named(stage)} resets to ${noticeQuantity('altitude', 200, input.units ?? INITIAL_UNITS)} on reopen. Save .ork to keep the setting.`);
      }
    }
  }
  // Editing dependencies and provenance are a single footnote, never a forest
  // of XML-field warnings. Show it only alongside a substantive loss.
  if (losses.length) losses.push('Some editing settings (how positions and automatic sizes were set, grouping and preset provenance) are saved as plain numbers or are not kept.');
  return { format, refused, ...(refused && !hasStageParts(input.tree) ? { orkFallback: false as const } : {}),
    losses: [...new Set(losses)], ...(!refused && compatibilityNotes.length ? { compatibilityNotes } : {}),
    ...(input.fileMachAlt?.length ? { hasMachAlt: true as const } : {}) };
}

/** A checkFormatLossSafely report. `incomplete` marks the one-line report of a check that did not finish: its list is not a count. */
export interface CheckedFormatLossReport extends FormatLossReport { incomplete?: true }

function unfinishedCheck(format: LossyFormat, e: unknown, hasMachAlt = false): CheckedFormatLossReport {
  const reason = e instanceof Error ? e.message : String(e);
  return { format, refused: null, incomplete: true, losses: [`The app could not finish checking what this ${formatExtension(format)} file `
    + `does not keep (${reason}), so it may lose parts of the design this check could not list. ${nativeSaveNote(hasMachAlt, format)}`],
    ...(hasMachAlt ? { hasMachAlt: true as const } : {}) };
}

/**
 * checkFormatLoss for the app’s callers (the Save .rkt / Save .CDX1 gate, the
 * header preview and the Open/New/share reminder). The writer’s own dry run is
 * already caught there and becomes `refused`; a detector that throws after it
 * (a malformed freeform fin, a motor the matcher cannot read) would otherwise
 * make the click do nothing at all. The user still gets the dialog, told the
 * check did not finish, and still chooses.
 */
export function checkFormatLossSafely(format: LossyFormat, input: FormatLossInput): CheckedFormatLossReport {
  try {
    return checkFormatLoss(format, input);
  } catch (e) {
    return unfinishedCheck(format, e, Boolean(input.fileMachAlt?.length));
  }
}

/**
 * checkFormatLossSafely with the input built inside the guard as well, for the
 * header preview and the Open/New/share reminder: a throw while assembling the
 * input (the motor set, the flight data) still says the check did not finish,
 * rather than dropping the warning. Save builds its input itself, because what
 * cannot be assembled cannot be written.
 */
export function checkFormatLossOf(format: LossyFormat, build: () => FormatLossInput, hasMachAlt = false): CheckedFormatLossReport {
  let input: FormatLossInput;
  try {
    input = build();
  } catch (e) {
    return unfinishedCheck(format, e, hasMachAlt);
  }
  return checkFormatLossSafely(format, input);
}
