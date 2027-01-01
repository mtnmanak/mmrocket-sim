import { NOTE_NAME_LIMIT, noteField, noteFileNames } from './noteField.js';
import { polygonDiameterScale } from './polygonCanopy.js';
import { recordCurrentPlacement } from './legacyPositionCheck.js';
import { appendNotes, carryFlags, cautionNote, flagNote, noteFlags, OMITTED_PARTS_CONSEQUENCE, pluggedMotorText, tierLines, unpoweredStageIgnitionNote, zeroBulkDensityNote, zeroBulkDensityRemainder, type ImportNote } from './importNotes.js';
import { degreesFromRadians, finRotationForFile, validClockDegrees } from './fileAngles.js';
import { KERNEL_DEFAULT_FIN_POINTS, KERNEL_DEFAULT_MATERIALS, kernelNum, kernelRecoveryCd } from '../tree/kernelDefaults.js';
import { displayTransitionEnds, flownTransitionEnds, resolveTransitionRadii } from '../tree/transitionRadii.js';
import { tubeFinRadius, tubeFinWall } from '../tree/tubefins.js';
import { INITIAL_UNITS, noticeEqual, noticeNumber, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import type { ComponentNode, ComponentPosition, RocketTree } from '@online-openrocket/engine';
import { nozzleExportNotes, STATED_MOTOR_NOZZLE_RKT_LOSS } from './nozzleExport.js';
import { filletExportNotes } from './filletExport.js';
import { simulationExtensionLossNotes } from './orkExtensions.js';
import { finCollisionFor, type FinComparisonBudget } from '../tree/finCollision.js';
import { importedFinOutlineBudget, repairImportedFinOutline, savedFinOutlineBudget } from './importFinOutline.js';
import { asStageNodes, EMPTY_DESIGN_SAVE_MESSAGE, findNode, flownInstanceCount, freshId, hasParallelStage,
  ignitionSourceStages, kernelStageIdByNode, mountsIn, nameOr } from '../tree/treeModel.js';
import { isDeploymentCharge } from '../tree/chargeFields.js';
import { chargePlan, deploymentChargeName } from '../tree/deploymentCharges.js';
import {
  CHARGE_ALTIMETER_MARK, CHARGE_DEVICE_MARK, CHARGE_NOTE_MARK, CHARGE_ROLE_MARK, CHARGE_TYPE_MARK, chargeAltimeterForFile,
  readChargeFileMark, restoreChargeFileLinks, type ChargeFileMark,
} from './chargeFileLinks.js';
import { mountBore } from '../tree/scaleRocket.js';
import { CLUSTER_POINTS, clusterCount, clusterOffsets } from '../tree/cluster.js';
import { resolveAssemblyRadius } from '../tree/assembly.js';
import { countParts, MAX_DESIGN_PARTS, refusePartCount, refuseTooManyParts, sanitizeTree, TOO_MANY_PARTS_ERROR_NAME } from '../tree/sanitize.js';
import { num as nnum, numOpt } from '../tree/nodeNum.js';
import { importFlightDelay } from './sessionFlightLayers.js';
import { foldDeployEvent } from '../tree/deployEvent.js';
import { finRootChord, finTabFront } from '../tree/finTab.js';
import { finCountOf, sharedFinPitch } from '../tree/counts.js';
import { airfoilFinMassEstimate } from '../tree/finMassEstimate.js';
import { MAX_FIN_ALIGN_COMPARISONS, spansOverlap } from '../tree/finAlign.js';
import { isFinSet, reducePi } from '../tree/mountAngle.js';
import { absoluteStations, axialLength, positionOf, resolveAbsolutePositions, startFromPosition } from '../tree/position.js';
import { MAX_FIN_POINTS, MAX_NESTING, TOO_DEEP_NESTING, TOO_MANY_FIN_POINTS, decodeXml, escapeXml as esc, inlineXmlCdata, lookupTable, parseDecimal, unreadableFinPoints, xmlRawText, xmlText as text } from './xmlUtil.js';
import { gunzipCapped, unzipMember, MAX_ZIP_MEMBER_BYTES } from './zipMember.js';
import { shapeParamDefault } from '../tree/shapeProfile.js';
import { solidContextFor } from '../tree/solidContext.js';
import { isTailCone, tailConeAsTransition } from '../tree/tailCone.js';
import {
  autoDelaySaveNote, MAX_ORK_CONFIGURATIONS, type MeasuredFigures, type OrkExportMotor, type OrkFlightConfig, type OrkImportResult,
  type OrkMotorRef,
} from './orkFile.js';
import { applyPresetLinks, createPresetLinkResolver, type PendingPresetLink, type Preset } from './presets.js';
import { applyFieldLimit, DISPLAY_NAME, fieldLimit, interleaveRotation, MAX_EVENT_ALTITUDE_M, nearestFinish, presetSurfaceRoughness, surfaceRoughnessOf } from '../tree/schema.js';
import { evidenceGatedMotorId, findDbMotor, type MotorDbEntry } from './motorDb.js';
import { physicalEvidenceFits, type MotorMatchContext } from './motorMatchPolicy.js';
import { resolvedRocksimMotorIndex, rocksimBurnTime, rocksimMotorEvidence, MAX_RKT_SERIAL_CHARACTERS, MAX_RKT_SERIAL_LENGTH, MAX_RKT_SERIAL_RECORDS } from './rocksimMotorEvidence.js';
import { defaultDelay } from './thrustcurve.js';
import { delayOptions, delayPolicy, fixedPluggedOnly, legacyRktDefaultDelay, revisedFixedDefault, rmsShippedDelayNote, type DelayPolicyMotor } from './motorDelayPolicy.js';
import { deployAltitudeText } from '../components/recoveryContext.js';
import { declaresDoctype, parseXml, preflightXml, xmlLocalName, XmlDoctypeRefused, type XmlElement } from './xmlParse.js';
import { importLaunchValue } from './launchConditions.js';
import { SITE_ALTITUDE_M_RANGE } from './atmosphere.js';
import { checkFileLongitude, fileLongitudeNote } from './longitudeCheck.js';
import type { DeploymentTuple, FlightOverrides, FlightTree, IgnitionTuple, MountMotor } from '../model/design.js';
import type { LayeredOrkFlightConfig, LayeredOrkImportResult } from './orkFile.js';
import { overrideFor, sparsify } from './flightState.js';
import { deploymentTuple, exportIgnitions } from './foreignConfigLayers.js';
import { knownIgnitionEvent } from './ignitionEvent.js';
import { refuseOversizedForeignXml, rocksimStageCount, rktSiblingTubePair, type RktTubeSiblings } from './foreignPartPrecount.js';
import { readAuditMasses } from './preflightAudit.js';
import { flownCanopyVent } from '../tree/canopyVent.js';
import { limitStatedGuides, rktGuideLengthText, sameRktGuideLength, usableRktGuideLength } from './statedGuides.js';

export const MAX_RKT_SIMULATION_RECORDS = 4096;
const MAX_RKT_NOTE_NAME = 256;
const MAX_RKT_CONFIG_NOTE_CHARACTERS = 16_777_216;
const MAX_RKT_COMPARISON_CHARACTERS = 16_777_216;

// Dec26:S1b-g2: one allowance for text repeated across the import.
export function rocksimConfigurationNoteBudget(maxInflatedBytes = MAX_RKT_CONFIG_NOTE_CHARACTERS): (length: number) => void {
  const limit = Math.min(MAX_RKT_CONFIG_NOTE_CHARACTERS, maxInflatedBytes);
  let characters = 0;
  return length => {
    characters += length;
    if (characters > limit) {
      throw new Error(`This RockSim file has too much import note text (limit ${limit.toLocaleString('en-US')} characters). Reduce its simulations or attached parts in RockSim and save it again.`);
    }
  };
}

/** Charge each copy, including separators, before materializing the joined text. */
function chargedJoin(parts: readonly string[], separator: string, charge: (length: number) => void): string {
  charge(parts.reduce((length, part) => length + part.length, 0) + Math.max(0, parts.length - 1) * separator.length);
  return parts.join(separator);
}

/**
 * RockSim (.rkt) design import/export — Phase 3 "file imports and exports".
 *
 * The format knowledge comes from the desktop's own RockSim reader/writer
 * (info.openrocket.core.file.rocksim, 24.12) — element names, unit constants
 * and quirks mirror it deliberately. Key facts:
 * - Lengths are MILLIMETERS; OD/ID/BaseDia/etc are DIAMETERS (our model
 *   stores meters and radii — ÷1000 and ÷2000 on import).
 * - Angles are already radians; masses are grams.
 * - RockSim has exactly 3 stage slots, TOP-DOWN: Stage3Parts = sustainer,
 *   Stage2Parts, Stage1Parts. StageCount says how many are real.
 * - <Ring> covers centering ring/bulkhead/engine block/tube coupler via
 *   <UsageCode>; an inner tube is a <BodyTube> with <IsInsideTube>1.
 * - Positions: <Xb> + <LocationMode> (0 = from parent front, 1 = absolute
 *   from nose tip, 2 = from parent rear WITH the sign flipped vs ours).
 *
 * One deliberate improvement over the desktop: RockSim files carry motor
 * designations (<StageNEngines>/<EngineSet>, EngineCode linked to the mount
 * by MountSerialNo). The desktop drops them; we return them so the app can
 * auto-load the motors from the bundled database.
 */

// RockSim → SI conversion divisors (desktop RockSimCommonConstants).
const LEN = 1000; // mm → m
const RAD = 2000; // mm diameter → m radius

const wallFromDiameters = (odMm: number, idMm: number): number => Math.max(0, (odMm - idMm) / RAD);

/** Keep the original bore text if exact, otherwise seek a round-trippable value. */
function boreForWall(outerRadiusM: number, wallM: number): number {
  const odMm = outerRadiusM * RAD;
  const base = Math.max(0, outerRadiusM - wallM) * RAD;
  if (wallFromDiameters(odMm, base) === wallM) return base;
  const fallback = Math.max(0, odMm - wallM * RAD);
  const solidWall = wallFromDiameters(odMm, 0);
  if (wallM === solidWall) return 0;
  if (wallM === 0) return odMm;
  if (!(wallM > 0 && wallM < solidWall && Number.isFinite(odMm))) return fallback;

  // The reader is monotone in the bore. Find the first double whose wall
  // is at or below the target. A rounding step can skip the target entirely.
  let lo = 0;
  let hi = odMm;
  for (;;) {
    const mid = lo + (hi - lo) / 2;
    if (mid === lo || mid === hi) break;
    if (wallFromDiameters(odMm, mid) > wallM) lo = mid;
    else hi = mid;
  }
  if (wallFromDiameters(odMm, hi) !== wallM) return fallback;

  // At each precision, test the decimal nearest the lower boundary and the
  // next one above it. Use integer digits so a 17-digit step stays exact.
  for (let digits = 1; digits <= 17; digits++) {
    const [significand, exponent] = hi.toExponential(digits - 1).split('e');
    const nearest = Number(`${significand!}e${exponent!}`);
    if (wallFromDiameters(odMm, nearest) === wallM) return nearest;
    if (nearest >= hi) continue;
    const next = BigInt(significand!.replace('.', '')) + 1n;
    const above = Number(`${next}e${Number(exponent) - digits + 1}`);
    if (wallFromDiameters(odMm, above) === wallM) return above;
  }
  return hi;
}

/**
 * RockSim's `<MotorDia>` (file units) for a mount node — through `mountBore`,
 * which is the one definition of what a mount's bore IS.
 *
 * These were the last two sites still hand-rolling `or − (thickness ?? 0.0005)`
 * after that arithmetic was centralized. It matters for a sub-minimum
 * `caseAirframe` design, where the motor case IS the airframe and the fit
 * reference is the tube's OUTER diameter: the hand-rolled form exported a
 * 29 mm mount as ~28 mm, understating the very motor the rocket is built
 * around in any tool that reads the file. Each call site keeps its own default
 * radius, which is all the two ever really differed by.
 */
const motorDia = (n: ComponentNode, defaultOuterRadius: number): number => {
  const or = nnum(n, 'outerRadius', defaultOuterRadius);
  return mountBore({ ...n, outerRadius: or }) / 2 * RAD;
};
const MASS = 1000; // g → kg

// RockSim stores one construction flag and wall thickness for the whole part.
const rktShoulderWall = (filled: boolean, bodyWall: number, shoulderRadius: number): number =>
  filled ? shoulderRadius : bodyWall;

/** Retaining the source count also retains diameter-derived packing on reopen. */
export const rktRecoveryCount = (node: ComponentNode): number => {
  const count = nnum(node, 'rktRecoveryCount', 1);
  return Number.isSafeInteger(count) && count > 1 ? count : 1;
};

/** Transient marker: BaseExtensionLen (m) parked on a cone until the chain pass runs. */
const PENDING_BASE_EXT = '__rktBaseExt';

/**
 * `xmlNum`'s shape. Every one-number field in an import is read through the
 * SAME recording reader importRkt builds (see its `num`; a <PointList> counts
 * its own unreadable pairs), so the module-level helpers below take it as a
 * parameter rather than calling xmlNum themselves — a field read there is a
 * field the unreadable-number note has to be able to name.
 */
type NumReader = (el: XmlElement, tag: string, fb: number) => number;

function finiteDecimal(raw: string): number | undefined {
  const value = parseDecimal(raw);
  return Number.isFinite(value) ? value : undefined;
}

function shareFinDirection(a: ComponentNode, b: ComponentNode): boolean {
  const pitch = sharedFinPitch(finCountOf(a), finCountOf(b));
  const delta = reducePi(nnum(a, 'rotation', 0) - nnum(b, 'rotation', 0));
  return Math.abs(delta - Math.round(delta / pitch) * pitch) < 1e-6;
}

const NOSE_SHAPES: Record<string, string> = lookupTable({
  '0': 'conical', '1': 'ogive', '2': 'ellipsoid', '3': 'ellipsoid',
  '4': 'power', '5': 'parabolic', '6': 'haack',
});
const NOSE_SHAPE_TO_CODE: Record<string, number> = lookupTable({
  conical: 0, ogive: 1, ellipsoid: 3, power: 4, parabolic: 5, haack: 6,
});
/**
 * The three shapes whose RockSim `<ShapeParameter>` means the same thing
 * OpenRocket's does. Desktop parity: NoseConeHandler.java:96-107 and
 * TransitionHandler.java:102-107 read it only for these, and
 * AbstractTransitionDTO.java:72-76 writes it only for these. RockSim emits the
 * tag on EVERY cone and transition, but for the other shapes its value is a
 * different quantity on a different scale — 51 corpus nose cones carry an ogive
 * ShapeParameter of 4.2, outside OpenRocket's 0–1 ogive range — so transferring
 * it either way "causes oddities" (the desktop's own words).
 */
const RKT_PARAM_SHAPES = ['power', 'haack', 'parabolic'];

/**
 * RockSim `<ShapeParameter>` → node['shapeParameter'], for a cone OR a
 * transition. The transition branch never called this and the exponent was
 * silently replaced by the kernel default — Exa.rkt's two power transitions
 * carry 0.21 and 0.13 against a default of 0.5, which measured +15.3 % on CD at
 * M0.3 and −6.5 % on stability once the file's own numbers are used.
 *
 * Out-of-range values are NOT clamped here: carved Transition.java:360 clamps to
 * the shape's own min/max, so the haack 0.76 in Glencoe Jupiter C.rkt lands at
 * 1/3 exactly where the desktop lands it.
 *
 * Must be called AFTER node['shape'] is set — the gate reads it.
 */
const readShapeParameter = (num: NumReader, el: XmlElement, node: ComponentNode): void => {
  const sp = num(el, 'ShapeParameter', NaN);
  if (!Number.isNaN(sp) && RKT_PARAM_SHAPES.includes(node['shape'] as string)) {
    node['shapeParameter'] = sp;
  }
};

/**
 * The value to put in `<ShapeParameter>`, exactly as the desktop computes it
 * (AbstractTransitionDTO.java:42 field default 0.0 plus the :72-76 gate): the
 * component's own parameter for power/haack/parabolic, and a literal 0 for every
 * other shape. Writing our 0–1 ogive parameter into RockSim's ogive field would
 * put a foreign quantity there (see RKT_PARAM_SHAPES); 0 is both what the desktop
 * writes and what RockSim itself writes — 90 of 93 ogive transitions and 550 of
 * 613 ogive cones in the corpus carry 0.
 *
 * The fallback for a GATED shape stays the KERNEL default, never 0: a power-law
 * part exported with exponent 0 re-imports as a blunt cylinder. It is also what
 * a NaN or infinite parameter gets (audit row 522): this took the value and
 * tested `typeof value === 'number'`, a reader on a plain variable that neither
 * lint rule could see, and wrote <ShapeParameter>NaN</ShapeParameter>.
 */
const rktShapeParameter = (shape: string, node: ComponentNode): number =>
  RKT_PARAM_SHAPES.includes(shape) ? nnum(node, 'shapeParameter', shapeParamDefault(shape)) : 0;

const CROSS_SECTIONS: Record<string, string> = lookupTable({ '0': 'square', '1': 'rounded', '2': 'airfoil' });
const CROSS_SECTION_TO_CODE: Record<string, number> = lookupTable({ square: 0, rounded: 1, airfoil: 2 });
const FINISH_FROM_CODE: Record<string, string> = lookupTable({
  '0': 'polished', '1': 'smooth', '2': 'normal', '3': 'unfinished',
});
const RKT_FINISHES = Object.values(FINISH_FROM_CODE);

/**
 * THE PACKED SIZE OF A ROCKSIM PARACHUTE, radius and length alike (m). A .rkt
 * has no field for one, so desktop's ParachuteHandler approximates it when
 * <Dia> closes (ParachuteHandler.java:63-76): 0.9 of a parent BODY tube's
 * OUTER radius, 0.9 of a parent INNER tube's INNER radius, else 2.5 % of the
 * canopy's diameter — and sets both MassObject.setRadius and setLength to that
 * one number. Until then the app kept MassObject's own 25 mm x 12.5 mm for
 * every .rkt chute, so it differed from desktop on each one's CG. Also the
 * yardstick the .rkt save's loss list measures a chute against
 * (formatLoss.ts): a re-read gives back exactly this.
 */
export function rktPackedChuteSize(parent: ComponentNode | null | undefined, diameterM: number): number {
  // A blank radius or wall reads as exportRkt WRITES it (its <OD>/<ID> for a
  // body tube and an inner tube), so a save's loss check sees what the re-read
  // will. An imported tube always carries both, so on import these never apply.
  if (parent?.type === 'bodytube') return nnum(parent, 'outerRadius', 0.012) * 0.9;
  if (parent?.type === 'innertube') {
    return Math.max(nnum(parent, 'outerRadius', 0.0095) - nnum(parent, 'thickness', 0.0005), 0) * 0.9;
  }
  return Math.max(diameterM, 0) * 0.025;
}

function massObjectLengthInParent(rawLength: number, parent: ComponentNode | null | undefined): number {
  const parentLength = parent ? axialLength(parent) : 0;
  return parentLength > 0 ? Math.min(rawLength, parentLength) : rawLength;
}

// ============================ IMPORT ============================

const RKT_ABSOLUTE_POD_ANGLES = '<!-- MMRocket Sim: absolute pod angles -->';
export type RktPodAngleFrame = 'local' | 'absolute';

type RktDelayKind = 'plugged' | 'every' | 'every-auto' | 'every-unmatched';
type RktPluggedField = number | 'legacy';
type RktDelaySentinel = { kind: 'plugged'; field: RktPluggedField }
  | { kind: Exclude<RktDelayKind, 'plugged'>; defaultNote?: string };

interface RktStaging {
  legacyDefaults?: true;
  stageOfMount: Record<string, number>;
  sentinels: Record<string, Record<string, RktDelaySentinel>>;
}

export type RktImportResult = LayeredOrkImportResult & { rktStaging?: RktStaging };

function rocksimIgnitionSourceCheck(tree: RocketTree, entries: [string, OrkMotorRef][],
  stageOfMount: Readonly<Record<string, number>>,
  matched?: Readonly<Record<string, MountMotor>>, emptied?: ReadonlySet<string>) {
  if (!hasParallelStage(tree)) return () => false;
  const owners = kernelStageIdByNode(tree);
  const byOwner = new Map<string | undefined, Set<string | undefined>>();
  return (id: string, event: IgnitionTuple['event']) => {
    if (matched && !overrideFor(matched, id)) return false;
    const owner = owners.get(id);
    let sourceIds = byOwner.get(owner);
    if (!sourceIds) {
      sourceIds = new Set(ignitionSourceStages(tree, id, owners).stages.map(stage => stage.id));
      byOwner.set(owner, sourceIds);
    }
    const nominalBelow = (overrideFor(stageOfMount, id) ?? 0) + 1;
    const wrongSource = entries.some(([other]) =>
      overrideFor(stageOfMount, other) === nominalBelow && !sourceIds.has(owners.get(other)));
    return wrongSource && !entries.some(([other, source]) => {
      if (!sourceIds.has(owners.get(other)) || emptied?.has(other)) return false;
      const loaded = overrideFor(matched, other);
      if (matched && !loaded) return false;
      return event === 'burnout' || (loaded
        ? loaded.meta.autoDelay || Number.isFinite(loaded.spec.ejectionDelay)
        : source.autoDelay || Number.isFinite(source.delay));
    });
  };
}

function stageIgnitions(tree: RocketTree, motors: Record<string, OrkMotorRef>, stageOfMount: Readonly<Record<string, number>>,
  sentinelKind: (id: string) => RktDelayKind | undefined, stagingNotes: string[],
  { matched, emptied, charge, sourceMotors = matched }: {
    matched?: Readonly<Record<string, MountMotor>>;
    emptied?: ReadonlySet<string>;
    charge?: (length: number) => void;
    sourceMotors?: Readonly<Record<string, MountMotor>>;
  } = {}): Record<string, IgnitionTuple> {
  // S1b-b6: re-resolving the staging after motor matching uses this same writer.
  const seenCautions = new Set(stagingNotes);
  const stageCaution = (kind: string, text: string) => {
    if (seenCautions.has(text)) return;
    seenCautions.add(text);
    charge?.(text.length + 1);
    cautionNote(stagingNotes, kind, text);
  };
  const entries = Object.entries(motors);
  const lacksSource = rocksimIgnitionSourceCheck(tree, entries, stageOfMount, sourceMotors, emptied);
  const lowest = Math.max(...entries.map(([id]) => overrideFor(stageOfMount, id) ?? 0));
  const ignitions: Record<string, IgnitionTuple> = lookupTable({});
  for (const [id, ref] of entries) {
    const stage = overrideFor(stageOfMount, id) ?? 0;
    if (stage >= lowest || emptied?.has(id)) continue;
    const statedBelow = entries.filter(([other]) => overrideFor(stageOfMount, other) === stage + 1);
    const below = statedBelow.flatMap(([other, m]) => {
      const final = emptied || m.rktEveryDelay ? overrideFor(matched, other) : undefined;
      // Confirmation uses the motors actually loaded below. The stated refs
      // still identify a missing ignition source for the caution.
      if (emptied && (emptied.has(other) || !final)) return [];
      const auto = final ? final.meta.autoDelay : m.autoDelay;
      return [{ delay: auto ? NaN : final ? final.spec.ejectionDelay : m.delay,
        unresolved: auto || (!final && sentinelKind(other) === 'every-unmatched') }];
    });
    const ig = ref.ignitionDelay ?? 0;
    if (!below.length) {
      if (statedBelow.length) {
        ignitions[id] = { event: 'burnout', delay: ig };
        stageCaution('I11.staging-unresolved',
          `“${noteField(ref.designation)}”: no motors are loaded on the stage below, so that stage cannot trigger this motor’s ignition. Check the staging on Motors & Configuration before flying.`);
      } else {
        // S1b-b6: the file itself left the intermediate stage empty.
        stageCaution('I11.staging-unresolved', unpoweredStageIgnitionNote(ref.designation));
      }
      continue;
    }
    const delays = new Set(below.map(m => m.delay));
    const [shared] = delays;
    const event = delays.size === 1 && shared !== undefined && Number.isFinite(shared) ? 'ejectioncharge' : 'burnout';
    ignitions[id] = { event, delay: ig };
    if (lacksSource(id, event)) {
      stageCaution('I11.rocksim-ignition-source',
        `“${noteField(ref.designation)}”: RockSim counts its ${ig} s ignition delay from the separation of the stage below. The app's imported setting waits for ${event === 'burnout' ? 'burnout' : 'an ejection charge'}. The motor named below cannot trigger this motor, and no other loaded motor can. Check staging on Motors & Configuration before flying.`);
      continue;
    }
    if (event === 'burnout') {
      const unresolved = below.some(m => m.unresolved);
      const plugged = below.every(m => !m.unresolved && !Number.isFinite(m.delay));
      if (unresolved) {
        const note = `“${noteField(ref.designation)}”: the app cannot fix the stage below's ejection delay as a number at import. RockSim counts this motor's stated ${ig} s ignition delay from that stage's separation; the app lights it ${ig} s after that stage's burnout. Check the staging on Motors & Configuration before flying.`;
        stageCaution('I11.staging-unresolved', note);
        continue;
      }
      const delayNames = plugged ? [] : [...delays].map(d => Number.isFinite(d) ? `${d} s` : Number.isNaN(d) ? 'Auto' : 'plugged');
      const delayList = charge ? chargedJoin(delayNames, ', ', charge) : delayNames.join(', ');
      const reason = plugged ? `${below.length === 1 ? 'its motor is' : 'its motors are'} plugged, so RockSim would not stage this rocket`
        : `the motors on that stage carry different delays (${delayList})`;
      const separation = plugged ? " With the app's default separation setting, the lower stage stays attached because it has no charge." : '';
      const note = `“${noteField(ref.designation)}”: RockSim counts its ${ig} s ignition delay from the separation of the stage below, which that stage's ejection charge sets off, and ${reason}. The app lights it ${ig} s after that stage's burnout.${separation} Check ${plugged ? 'the staging' : 'the ignition setting'} on Motors & Configuration before flying.`;
      stageCaution(plugged ? 'I11.staging-plugged' : 'I11.staging-delays', note);
    }
  }
  return ignitions;
}

const pluggedFieldText = (value: RktPluggedField) => value === 'legacy' ? 'legacy infinity' : String(value).replace(/^-/, '−');

const recordSample = <T,>(sample: { count: number; entries: T[] }, entry: () => T): void => {
  sample.count++;
  if (sample.entries.length < NOTE_NAME_LIMIT) sample.entries.push(entry());
};
const showSample = (entries: readonly string[], count: number, separator = ', '): string =>
  `${entries.join(separator)}${count > entries.length ? ` and ${count - entries.length} more` : ''}`;

// One note per motor that IS loaded — the opened configuration's, however
// many stored simulations repeat its engine sets — and one per motor and
// meaning, however many mounts carry it: a cluster built as separate mounts
// carries one set each, and PELTZER_Swarm_JR.rkt's twelve E30 mounts gave
// twelve identical lines (seam review of audit 2026-09-22).
function rktDefaultNote(motor: DelayPolicyMotor, delay: number): string | undefined {
  if (delay === Infinity && fixedPluggedOnly(delayPolicy(motor))) {
    return 'It is taken plugged under the verified factory-plugged motor policy.';
  }
  const revised = revisedFixedDefault(motor);
  return revised?.delay === delay ? revised.note : rmsShippedDelayNote(motor);
}

function sentinelNotesFor(c: OrkFlightConfig, sentinelFor: (id: string) => RktDelaySentinel | undefined,
  matched?: Readonly<Record<string, MountMotor>>, legacyDefaults = false, charge?: (length: number) => void): string[] {
  const out: string[] = [];
  const push = (text: string) => {
    charge?.(text.length + 1);
    out.push(text);
  };
  const sentinelNotes = new Map<string, {
    ref: OrkMotorRef; kind: RktDelayKind; delay: number; source: string; field: string; mountIds: string[]; defaultNote?: string;
  }>();
  for (const [id, ref] of Object.entries(c.motors)) {
    const final = ref.rktEveryDelay ? overrideFor(matched, id) : undefined;
    const sentinel = sentinelFor(id);
    const kind = final ? final.meta.autoDelay ? 'every-auto' : 'every' : sentinel?.kind;
    if (!kind) continue;
    const delay = final?.spec.ejectionDelay ?? ref.delay;
    const source = final?.meta.exMotorId ? 'the selected EX motor' : 'the motor database';
    const field = sentinel?.kind === 'plugged' ? pluggedFieldText(sentinel.field) : '';
    const entry = final?.meta.delayPolicyMotor;
    const defaultNote = legacyDefaults ? undefined
      : final ? entry && rktDefaultNote(entry, delay)
        : sentinel?.kind !== 'plugged' ? sentinel?.defaultNote : undefined;
    // S1b-b10: component names and makers may contain separators.
    const key = JSON.stringify([kind, ref.manufacturer, ref.designation, String(delay), source, field, defaultNote]);
    const seen = sentinelNotes.get(key);
    if (seen) seen.mountIds.push(id);
    else sentinelNotes.set(key, { ref, kind, delay, source, field, mountIds: [id], defaultNote });
  }
  for (const { ref, kind, delay, source, field, mountIds, defaultNote } of sentinelNotes.values()) {
    const mounts = mountIds.length;
    const motor = `Motor ${noteField(ref.designation)}${mounts > 1 ? ` (${mounts} mounts)` : ''}`;
    const asks = `${motor}: the file asks for RockSim's “every delay” run (EjectionDelay −1), `;
    if (kind === 'plugged') {
      const evidence = { designation: ref.designation, fileField: field, configId: c.id, mounts: mountIds.map(mountId => ({ mountId })) };
      const text = pluggedMotorText(evidence);
      charge?.(text.length + 1);
      flagNote(out, { kind: 'I11.plugged-motor', tier: 'information', text, pluggedMotor: evidence });
    } else if (kind === 'every') {
      // What the REFERENCE takes, never "loaded": 80 catalogue motors have no
      // thrust curve anywhere, and for those the matcher loads nothing and says
      // so right after this note. The reader cannot tell them apart — the
      // curves are a lazy bundle (review of the seam fixes, 2026-09-22).
      //
      // NOT "the one RockSim's own run reports", which it said until audit
      // 2026-09-23: RockSim flies the delays in ITS motor list and this takes
      // the same setting the browser starts with.
      push(`${asks}which flies each listed delay in turn${defaultNote ? '.' : ';'} `
        + (Number.isFinite(delay)
          ? (defaultNote ? `${defaultNote} ` : `this takes ${delay} s, the motor browser’s own default for it: the longest delay ${source} lists. `)
            + 'RockSim flies the delays in its own list, which can differ, so '
            + 'the delay its run reports may be another.'
          : defaultNote ?? `the only option ${source} lists is plugged, so it is taken plugged.`));
    } else if (kind === 'every-auto') {
      push(`${asks}which flies each listed delay in turn; ${source} lists no numeric delay `
        + 'for it, so it is set to Auto (optimal), the motor browser’s own default for it.'
        + ' Auto targets each mount\'s recovery-free branch apogee, rounded to a whole second; '
        + 'an unresolved Auto delay refuses the flight.');
    } else if (kind === 'every-unmatched') {
      // Not "the database lists no delay": the motor matched nothing in it, so
      // nothing loads on the mount and there is no delay box to send the user
      // to. The reference is kept for Save, plugged, with the flag for a
      // .rkt's −1. "Matched nothing", not "isn't in" (review of audit
      // 2026-09-23): the matcher cannot tell a motor the catalogue lacks from
      // one it has under a name the file does not use.
      push(`${asks}which takes its delays from the motor's own list — and this motor matched nothing in `
        + 'the motor database, so there is no list to take one from. The reference is kept: a .rkt '
        + 'Save hands RockSim its −1 back, and a .ork, which has no “every delay”, gets it plugged.');
    }
  }
  return out;
}

/** Recompute RockSim ignition after an every-delay match or an explicit motor choice. */
export function resolveRktStaging(staging: RktStaging, tree: RocketTree, cfg: OrkFlightConfig, matched: Readonly<Record<string, MountMotor>>,
  previouslyMatched?: Readonly<Record<string, MountMotor>>, emptied?: ReadonlySet<string>) {
  const sentinels = overrideFor(staging.sentinels, cfg.id);
  if (!sentinels) return undefined;
  const sentinelFor = (id: string) => overrideFor(sentinels, id);
  const kindOf = (id: string) => sentinelFor(id)?.kind;
  const changed = (next: typeof matched, baseline?: typeof matched) => Object.entries(cfg.motors).some(([id, ref]) => {
    const motor = overrideFor(next, id);
    if (!ref.rktEveryDelay || !motor) return false;
    const previous = overrideFor(baseline, id);
    return motor.spec.ejectionDelay !== (previous?.spec.ejectionDelay ?? ref.delay)
      || !!motor.meta.autoDelay !== !!(previous ? previous.meta.autoDelay : ref.autoDelay)
      || motor.meta.exMotorId !== previous?.meta.exMotorId
      || (!previous && kindOf(id) === 'every-unmatched');
  });
  const updateIgnitions = !!emptied || changed(matched, previouslyMatched);
  const previous = previouslyMatched && changed(previouslyMatched) ? previouslyMatched : undefined;
  if (!updateIgnitions) {
    if (!hasParallelStage(tree)) return undefined;
    const previousNotes: string[] = [];
    const notes: string[] = [];
    stageIgnitions(tree, cfg.motors, staging.stageOfMount, kindOf, previousNotes, { matched: previous, sourceMotors: previouslyMatched });
    stageIgnitions(tree, cfg.motors, staging.stageOfMount, kindOf, notes, { matched: previous, sourceMotors: matched });
    return previousNotes.join('\n') === notes.join('\n') ? undefined : { ignitions: {}, notes, previousNotes };
  }

  const previousNotes = sentinelNotesFor(cfg, sentinelFor, previous, staging.legacyDefaults);
  stageIgnitions(tree, cfg.motors, staging.stageOfMount, kindOf, previousNotes, { matched: previous, sourceMotors: previouslyMatched });
  const kept = emptied?.size ? { ...cfg, motors: Object.fromEntries(
    Object.entries(cfg.motors).filter(([id]) => !emptied.has(id))) } : cfg;
  const notes = sentinelNotesFor(kept, sentinelFor, matched, staging.legacyDefaults);
  const ignitions = stageIgnitions(tree, cfg.motors, staging.stageOfMount, kindOf, notes, { matched, emptied });
  return { ignitions, notes, previousNotes };
}

/** One tier record per distinct line: the same kind, tier, text and part recorded twice is one record. */
function uniqueNoteRecords(records: ImportNote[]): ImportNote[] {
  const seen = new Set<string>();
  return records.filter(r => {
    const key = JSON.stringify([r.kind, r.tier, r.text, r.part ?? null, r.pluggedMotor?.configId ?? null]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function importRkt(data: ArrayBuffer | Uint8Array | string, opts?: {
  units?: UnitSelection;
  presets?: readonly Preset[];
  /** Every-delay must use the same rows as the later match (2026-10-01); App defaults to live rows. */
  catalogue?: MotorDbEntry[];
  /** /describe preserves its motor-free stage settings from before the default change. */
  legacyRktDefaults?: boolean;
  /**
   * The user's altitude unit (`prefs.units.altitude`), for the recovery line's
   * deployment altitudes and site-altitude clamp readouts. This module holds no
   * unit preference, so App hands it over; without it the line writes metres,
   * the unit the file stores.
   */
  distanceUnit?: string;
  horizontalDistanceUnit?: string;
  /** Optional host cap; browser imports retain the shared 64 MiB default. */
  maxInflatedBytes?: number;
  /** Unmarked files can be opened in the frame used by older app exports. */
  rktPodAngleFrame?: RktPodAngleFrame | (() => RktPodAngleFrame);
  /** Optional audit mapping from raw EngineSet ordinal to the retained configuration and mount. */
  motorAssignments?: Map<number, { configId: string; mountId: string }>;
}): RktImportResult {
  const units = opts?.units ?? { ...INITIAL_UNITS, altitude: opts?.distanceUnit ?? INITIAL_UNITS.altitude };
  let xml: string;
  // Set when the bytes were not valid UTF-8 and named no other encoding (see
  // decodeXml): the first import note, once there are notes.
  let encodingNote: string | undefined;
  if (typeof data === 'string') {
    xml = data;
  } else {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    // A zipped .rkt: take the .rkt MEMBER, bounded, the way the .ork importer
    // does. `Object.values(unzipSync(bytes))[0]!` took whatever sorted first in
    // the central directory and inflated every entry to get there — so a .rkt
    // zipped on macOS, where `__MACOSX/._design.rkt` rides alongside, decoded
    // an AppleDouble resource fork as XML and told the user their perfectly
    // good file was a parse error; and an archive with NO entries made that
    // non-null assertion hand `undefined` to strFromU8, surfacing as "Cannot
    // read properties of undefined". See zipMember.ts for the size cap.
    // A GZIP-compressed one too (magic 1f 8b), under the same cap: desktop's
    // GeneralRocketLoader sniffs gzip before the format, so it opens one, and
    // its bytes reached the XML parser here as "XML parse error". A damaged
    // one is refused as damaged (zipMember.ts gunzipCapped).
    ({ xml, note: encodingNote } = decodeXml(bytes[0] === 0x50 && bytes[1] === 0x4b
      ? unzipMember(bytes, '.rkt', '.rkt', opts?.maxInflatedBytes)
      : bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipCapped(bytes, '.rkt', opts?.maxInflatedBytes) : bytes));
  }
  // Old RockSim (pre-9) wrote a BINARY design format, signature "[[RS001024RS]]"
  // in the first bytes. Neither we nor desktop OpenRocket can read it, but it IS
  // a real RockSim file — a tenth of the vendor .rkt files in circulation are
  // still this dialect (every Public Missiles kit in a 939-file survey,
  // 2026-08-22). Saying "XML parse error" there reads as "your file is corrupt"
  // and leaves the user nowhere, so name it and say what to do instead.
  // A DOCTYPE first (Tier 0 row 59, 2026-10-01): a crafted file with the
  // binary signature in a comment AND a DOCTYPE would otherwise be told it is
  // binary. A real binary file has no prolog, so this never refuses one.
  if (declaresDoctype(xml)) throw new XmlDoctypeRefused();
  if (xml.startsWith('[[RS') || xml.slice(0, 64).includes('[[RS001024RS]]')) {
    throw new Error(
      'This is an older BINARY RockSim file, not the XML .rkt this app reads. '
      + 'Open it in RockSim and re-save (RockSim 9 writes XML), or export it as '
      + '.ork — either opens here.',
    );
  }
  // The prolog/binary sniff above retains no element structure; keep its
  // format-specific refusal before the host's XML gate and lexical pre-passes.
  preflightXml(xml, 'Not a valid RockSim file (XML parse error)');
  // RockSim files may lack an XML declaration and can carry stray BOMs.
  xml = xml.replace(/^\uFEFF?/, '');
  // happy-dom, the test stand-in, refuses CDATA sections (Chrome and the JS
  // parser, xmlParseJs.ts, both read them; measured 2026-10-01). RockSim only
  // uses them for plain text (PartDesc etc.), so inline-escape: harmless under
  // every parser, and what lets the tests read the 6 corpus .rkt files with one.
  // LINEAR, not a global lazy regex (2026-09-08 audit). The pattern
  // `/<!\[CDATA\[([\s\S]*?)\]\]>/g` re-scans to end-of-file once per UNCLOSED
  // opener, which is quadratic: measured 0.1 MB -> 5 ms, 0.5 MB -> 33 ms,
  // 2.0 MB -> 514 ms. A ~200 KB zipped `.rkt` legitimately inflates to the
  // 64 MiB `zipMember` allows, which is ~8 minutes of frozen main thread with
  // no abort and the user's unsaved design behind it — defeating the zip-bomb
  // cap one layer above.
  //
  // Scan opener → first terminator with indexOf, each search starting where
  // the last section ENDED, so every byte is visited once. That is exactly the
  // regex's reading: a section is closed by the first "]]>" after its own
  // opener, and a "<![CDATA[" inside it is just text — legal XML, since only
  // "]]>" ends a section. Splitting on every opener instead (audit 2026-09-22)
  // took that inner opener for a second section, left the real one
  // unterminated, and refused a valid file as "not a valid RockSim file". An
  // opener with no terminator after it is not a section, and neither is
  // anything after it (no later opener can find a "]]>" the first could not),
  // so the rest of the file passes through verbatim, as the regex left it.
  xml = inlineXmlCdata(xml, opts?.maxInflatedBytes ?? MAX_ZIP_MEMBER_BYTES);
  const countedLexically = refuseOversizedForeignXml(xml, 'rkt');
  // Through the parser seam (xmlParse.ts); same message as before it.
  const doc = parseXml(xml, 'Not a valid RockSim file (XML parse error)');
  const root = doc.documentElement;
  const documentDesign = doc.querySelector('RockSimDocument > DesignInformation > RocketDesign');
  const rootFallback = !documentDesign && xmlLocalName(root.tagName) === 'RockSimDocument';
  const design = documentDesign ?? (rootFallback ? root.querySelector(':scope > DesignInformation > RocketDesign') : null);
  if (!design) throw new Error('Not a RockSim design file (missing RocketDesign)');
  // Dec21:S1b-g4 and W1-m. A marker belongs to the selected design or to
  // the document around it. Comments inside other designs belong to them.
  const hasMarker = (marker: string): boolean => {
    if (!xml.includes(marker)) return false;
    const value = marker.slice(4, -3);
    const hasComment = (parent: Pick<XmlElement, 'childNodes'>) =>
      Array.from(parent.childNodes ?? []).some(child => child.nodeType === 8 && child.nodeValue === value);
    if (hasComment(doc)) return true;
    for (let parent = design.parentElement; parent; parent = parent.parentElement) {
      if (hasComment(parent)) return true;
    }
    const pending = [design];
    while (pending.length) {
      const part = pending.pop()!;
      if (hasComment(part)) return true;
      for (const child of Array.from(part.children)) {
        if (xmlLocalName(child.tagName) !== 'RocketDesign') pending.push(child);
      }
    }
    return false;
  };
  const appWritten = hasMarker('<!-- MMRocket Sim: keep fin rotations -->');
  let podAngleFrame: RktPodAngleFrame | undefined = hasMarker(RKT_ABSOLUTE_POD_ANGLES) ? 'absolute' : undefined;
  const ambiguousPodFrame = podAngleFrame === undefined;

  const notes: string[] = encodingNote ? [encodingNote] : [];
  // RKT-12-1. Version 4 is the newest format checked against RockSim 11 files.
  const versionText = text(root, ':scope > FileVersion');
  const fileVersion = versionText === null ? undefined : finiteDecimal(versionText);
  const newerFormat = fileVersion !== undefined && fileVersion > 4;
  if (newerFormat) cautionNote(notes, 'I01.rkt-version',
    `This file is from a newer version of RockSim (file version ${fileVersion}) than the app has been checked with (version 4, RockSim 11). Parts or settings that are new there can be missing here. Compare weight, balance and parts with RockSim before flying.`);
  const rejectedBulkDensities: { node: ComponentNode; density: number }[] = [];
  const designs = rootFallback ? root.querySelectorAll(':scope > DesignInformation > RocketDesign')
    : doc.querySelectorAll('RockSimDocument > DesignInformation > RocketDesign');
  if (designs.length > 1) {
    cautionNote(notes, 'I22.multiple-designs', 'This file contains multiple RockSim designs. The app opened one design; check the parts and flight settings before flying.');
  }
  // Simulations repeat recovery/child data in comparison keys. Bound that
  // amplified work as well as the input record count, before retaining keys.
  const comparisonLimit = Math.min(MAX_RKT_COMPARISON_CHARACTERS, opts?.maxInflatedBytes ?? Infinity);
  let comparisonCharacters = 0;
  const chargeComparison = (length: number): void => {
    comparisonCharacters += length;
    if (comparisonCharacters > comparisonLimit) {
      throw new Error(`This RockSim file exceeds the comparison-data limit (${comparisonLimit.toLocaleString('en-US')} characters). Reduce its simulations or attached parts in RockSim and save it again.`);
    }
  };
  const joinComparison = (parts: readonly string[], separator: string) => chargedJoin(parts, separator, chargeComparison);
  const jsonStringLength = (value: string): number => {
    let length = value.length + 2;
    for (const [ch] of value.matchAll(/["\\\x00-\x1f\ud800-\udfff]/gu)) {
      length += /["\\\b\f\n\r\t]/.test(ch) ? 1 : 5;
    }
    return length;
  };
  const comparisonJson = (value: unknown): string => JSON.stringify(value, (key, item: unknown) => {
    const length = typeof item === 'string' ? jsonStringLength(item) : typeof item === 'number' ? String(item).length : 5;
    chargeComparison(2 + jsonStringLength(key) + length);
    return item;
  });
  const chargeNote = rocksimConfigurationNoteBudget(opts?.maxInflatedBytes);
  const joinNotes = (parts: readonly string[], separator: string) => chargedJoin(parts, separator, chargeNote);
  const chargedNote = (line: string): string => {
    chargeNote(line.length + 1);
    return line;
  };
  const chargeNoteLines = (lines: readonly string[]) => {
    for (const line of lines) chargeNote(line.length + 1);
  };
  const shortNoteNames = new Map<string, string>();
  const shortNoteName = (raw: string): string => {
    let name = shortNoteNames.get(raw);
    if (name === undefined) {
      name = noteField(raw, MAX_RKT_NOTE_NAME);
      shortNoteNames.set(raw, name);
    }
    return name;
  };
  const recoveryNoteName = (node: ComponentNode) => shortNoteName(nameOr(node, node.type));
  const ignored = new Set<string>();
  /**
   * Tag → the first raw text under it that is not a number. One entry per tag,
   * not per part, for the reason the RASAero reader gives: a file whose every
   * number is unreadable should get one sentence, not sixty.
   */
  const unreadable = new Map<string, string>();
  /**
   * `xmlNum` with the substitution made VISIBLE (audit 2026-09-22) — the
   * mechanism importCdx1 has had since the 2026-09-08 audit. xmlNum cannot
   * tell "absent" from "present but unreadable": both take the caller's
   * fallback, and this reader's fallbacks are real-looking parts, not
   * sentinels (a 24 mm tube, a 70 mm nose, a 300 mm chute), so `<OD>2,5</OD>`
   * imported a 24 mm tube and every downstream number was wrong with nothing
   * on screen to say so. ABSENT stays silent — RockSim omits fields routinely
   * — and unreadable is named once per tag in the notes at the end.
   */
  const readNumberField = <T extends number | 'legacy'>(el: XmlElement, tag: string, fb: T, parse: (raw: string) => T | undefined): T => {
    // xmlNum's own three steps (xmlText, parseDecimal, the finite test), with
    // the failure recorded — inlined rather than wrapped, so a field costs one
    // selector query, not two: the import is query-bound on a deep tree.
    let value = fb;
    for (const element of Array.from(el.querySelectorAll(`:scope > ${tag}`))) {
      const raw = element.textContent?.trim() ?? '';
      const parsed = element.children.length ? undefined : parse(raw);
      if (parsed !== undefined) { value = parsed; continue; }
      if (!unreadable.has(tag)) unreadable.set(tag, noteField(raw, 40) || '(blank)');
    }
    return value;
  };
  const num: NumReader = (el, tag, fb) => readNumberField(el, tag, fb, finiteDecimal);
  const radialAngle = (el: XmlElement, fallback = 0) => readNumberField(el, 'RadialAngle', fallback, raw => {
    const angle = parseDecimal(raw);
    return validClockDegrees(degreesFromRadians(angle)) ? angle : undefined;
  });
  const integer = (el: XmlElement, tag: string, fb: number, part: string): number => {
    const value = num(el, tag, fb);
    if (!Number.isFinite(value) || Number.isInteger(value)) return value;
    cautionNote(notes, 'I04.invalid-number', `“${noteField(part)}”: ${tag} ${value} is not an integer; the default is kept. Check the part and flight settings before flying.`);
    return fb;
  };
  /** Parts whose <PartMfg>/<PartNo> may name a catalogue row - resolved after the tree is built. */
  const pendingLinks: PendingPresetLink[] = [];
  const recoveryCounts = new Map<ComponentNode, number>();
  const autoRecoveryIds = new Set<string>();
  const rejectedRecoveryDensities: { node: ComponentNode; density: number; kind: 'surface' | 'line'; shroud?: boolean }[] = [];
  const recoveryStatedMass = new Map<ComponentNode, { originalG: number; addedFabric: boolean }>();
  const readRecoveryCount = (el: XmlElement, node: ComponentNode, tag: string, fabricAreaM2: () => number) => {
    const count = num(el, tag, 1);
    if (Number.isSafeInteger(count) && count > 1) {
      recoveryCounts.set(node, count);
      const calcMassG = num(el, 'CalcMass', 0);
      let totalG = calcMassG;
      let addedFabric = false;
      const densityType = num(el, 'DensityType', NaN);
      const density = num(el, 'Density', NaN);
      if (!(density >= 0) || (densityType !== 0 && densityType !== 1)) totalG = NaN;
      else if (densityType === 1) {
        const fabricArea = fabricAreaM2();
        // Surface-density CalcMass counts device fabric only once.
        totalG = fabricArea >= 0 ? calcMassG + (count - 1) * fabricArea * (density / 0.1) * MASS : NaN;
        addedFabric = true;
      }
      // Set the total before cluster comparison so unlike masses cannot merge.
      if (calcMassG > 0 && Number.isFinite(totalG) && totalG > 0 && numOpt(node, 'overrideMass') === undefined) {
        node['overrideMass'] = totalG / MASS;
        recoveryStatedMass.set(node, { originalG: calcMassG, addedFabric });
      }
    } else if (count !== 1) cautionNote(notes, 'I03.recovery-count',
      `${noteField(nameOr(node, node.type))}: ${tag} ${count} is not a positive whole count; read as 1. Check recovery before flying.`);
  };
  /** Nodes that kept a measured mass or CG desktop OpenRocket would discard. */
  const keptWithoutCGFlag = new Set<ComponentNode>();
  /** Mass objects pinned onto the point the file states, rather than spread over <Len>. */
  const pinnedMassObjects = new Set<ComponentNode>();
  /** Airfoil fin sets pinned to RockSim's own CalcMass/CalcCG (desktop parity). */
  const airfoilPinned = new Set<ComponentNode>();
  /** Bulkheads the file gives a hole, imported as centering rings with that bore (the file's ID, mm). */
  const holedBulkheads: { node: ComponentNode; name: string; idMm: number }[] = [];
  /** RockSim SerialNo → our node id (links EngineSets to mounts). */
  const mountSerialToNode = new Map<string, ComponentNode>();
  const duplicateMountSerials = new Set<string>();
  const recoverySerialToNode = new Map<string, ComponentNode>();
  const duplicateRecoverySerials = new Set<string>();
  const chargeMarks = new Map<string, ChargeFileMark>();
  const chargeRecoveryIds = new Map<XmlElement, string>();
  // Cache each routing field once, across the active, removed and recovery maps.
  // Refusing these files avoids guessing a new mount or silently changing deployment.
  const routingSerials = new WeakMap<XmlElement, string | null>();
  let serialRecords = 0;
  let serialCharacters = 0;
  const routingSerial = (el: XmlElement, tag: string): string | null => {
    if (routingSerials.has(el)) return routingSerials.get(el)!;
    const serial = text(el, `:scope > ${tag}`);
    if (serial !== null) {
      if (serial.length > MAX_RKT_SERIAL_LENGTH) throw new Error(`This RockSim file has a ${tag} serial that is too long (limit ${MAX_RKT_SERIAL_LENGTH} characters). The app cannot assign motors or recovery triggers safely. Save it again in RockSim.`);
      serialCharacters += serial.length;
      if (++serialRecords > MAX_RKT_SERIAL_RECORDS || serialCharacters > MAX_RKT_SERIAL_CHARACTERS) {
        throw new Error('This RockSim file exceeds the serial routing limit. The app cannot assign motors or recovery triggers safely. Reduce the parts or simulations in RockSim and save it again.');
      }
    }
    routingSerials.set(el, serial);
    return serial;
  };
  /** Off-axis inner tubes: node → cross-section offset (m), for cluster
   *  reconstruction (RockSim has no cluster concept — files carry N separate
   *  tubes at RadialLoc/RadialAngle). */
  const radialByNode = new Map<ComponentNode, { y: number; z: number }>();

  const fileRocketName = text(design, ':scope > Name');
  const name = fileRocketName ?? 'Imported RockSim rocket';
  const statedStageCount = num(design, 'StageCount', 1);
  const stageCount = rocksimStageCount(statedStageCount);
  if (!Number.isInteger(statedStageCount)) cautionNote(notes, 'I04.stage-count', `“${noteField(name)}”: StageCount ${statedStageCount} is not an integer; using the default of 1 stage. Check the imported stages before flying.`);
  /** The name the stage built from RockSim's slot `i` (0 = Stage3Parts, the sustainer) takes. */
  const stageName = (i: number): string => (i === 0 ? 'Sustainer' : stageCount === 2 || i === 1 ? 'Booster' : `Booster ${i}`);

  /**
   * The design-level weighed mass and balance point (issues-2026-08-23b #1).
   *
   * RockSim states these on <RocketDesign>, never on a part — it is the whole
   * rocket's measured weight, and 67 files of the owner's readable corpus carry
   * one. We used to drop every one. Note the inconsistent element names: the
   * sustainer's CG is <Stage3CG> but the lower stages' are <StageNCGAlone>.
   *
   * TWO DELIBERATE DIVERGENCES FROM DESKTOP, both the owner's ruling:
   *
   * 1. We gate on <UseKnownMass>. Desktop's reader tests only `stage3Mass > 0`
   *    (RockSimHandler.java:221) and never looks at the flag, while desktop's
   *    own WRITER sets it correctly (StageDTO.java:46-49) — reader and writer
   *    disagree, so this is a bug, not a convention. 19 corpus files carry a
   *    stale non-zero mass with the flag off, and they are template leftovers
   *    repeated verbatim across unrelated designs (28.3495 g = exactly 1 oz;
   *    1814.37 g = 4 lb; 73.7088 g appears in three different rockets).
   *    Applying mcr_hawk_mim23a.rkt's would import a ~678 g rocket as 28 g.
   *
   * 2. We do not pin the stage. Desktop applies it as a stage override with
   *    SUBCOMPONENTS ON, which stops every per-part mass contributing (the
   *    breakdown becomes decoration) and leaves the kernel summing the
   *    children's moments of inertia for a mass that is no longer theirs. The
   *    pair goes to the Design tab's "Measured mass & CG" box instead: the user
   *    sees the discrepancy and adds it as real ballast in one click, or
   *    doesn't. RockSim's stage mass excludes the motor, which is exactly what
   *    that box wants.
   */
  const stageMassFlag = num(design, 'UseKnownMass', 0) === 1;
  const statedMassG = num(design, 'Stage3Mass', 0);
  const statedCgMm = num(design, 'Stage3CG', 0);
  let measured: { massKg: number | null; cgM: number | null } | undefined;
  if (stageMassFlag && stageCount > 1) {
    // A per-stage weight has no single meaning in a whole-rocket box, and
    // two corpus files are multi-stage (USR_Two_The_Limit.rkt and a tester's
    // 2,4-D.rkt). Report it rather than guess — every real stage's, top-down
    // as the slots are: this read only <Stage3Mass>, so a file stating a
    // booster's alone said nothing, and that is a file this app's own writer
    // makes (exportRkt, `stageKnown`).
    const stated = ['Stage3Mass', 'Stage2Mass', 'Stage1Mass'].slice(0, stageCount)
      .map((tag, i) => ({ stage: stageName(i), g: num(design, tag, 0) }))
      .filter((s) => s.g > 0);
    if (stated.length) {
      cautionNote(notes, 'I18.stage-masses-not-applied',
        `This ${stageCount}-stage file states a measured mass per stage `
        + `(${stated.map((s) => `“${s.stage}” ${noticeQuantity('mass', s.g / MASS, units, { parenthesized: true })}`).join(', ')}). Measured mass & CG on the Design tab `
        + 'covers the whole rocket, so nothing was filled in — enter what you '
        + 'weighed there if you want it applied.');
    }
  } else if (stageMassFlag && statedMassG > 0) {
    const repairs: string[] = [];
    const figures = sanitizeTree({ components: [{ type: 'stage', name: 'Measured mass & CG',
      overrideMass: statedMassG / MASS,
      ...(statedCgMm > 0 ? { overrideCGX: statedCgMm / LEN } : {}),
    }] }, repairs, units).components[0]!;
    for (const repair of repairs) cautionNote(notes, 'I04.limits', repair
      .replace('“Measured mass & CG”: mass override', "the file's stated Stage3Mass")
      .replace('“Measured mass & CG”: CG override', "the file's stated Stage3CG"));
    const massKg = numOpt(figures, 'overrideMass')!;
    const cgM = numOpt(figures, 'overrideCGX') ?? null;
    measured = { massKg, cgM };
    cautionNote(notes, 'I18.measured-not-applied',
      `This file states a measured mass of ${noticeQuantity('mass', statedMassG / MASS, units)}`
      + (statedCgMm > 0 ? ` balancing ${noticeQuantity('length', statedCgMm / LEN, units)} from the nose tip` : '')
      + (repairs.length ? '. The values, reduced to the limits, are filled into Measured mass & CG on the Design tab, which '
        : '. It is filled into Measured mass & CG on the Design tab, which ')
      + 'reports the gap against your parts and can add it as ballast — '
      + 'nothing has been applied to the simulation yet. (Desktop OpenRocket '
      + 'pins the whole stage to it instead, which stops the individual part '
      + 'masses counting.)');
  }

  const importedPartElements = new Set<XmlElement>();
  const elementByNode = new Map<ComponentNode, XmlElement>();
  const readCommon = (el: XmlElement, node: ComponentNode) => {
    importedPartElements.add(el);
    elementByNode.set(node, el);
    const nm = text(el, ':scope > Name');
    if (nm) node.name = nm;
    // RockSim names the catalogue part on every component - <PartMfg> is
    // "Custom" when it was not picked from one. Recorded here and resolved once
    // the whole tree is read (applyPresetLinks), so "the file left it unset" is
    // judged against everything the file said about the part. Desktop
    // OpenRocket's RockSim loader ignores both tags; the owner's own Wildman
    // .rkt carries <PartMfg>Fruity Chutes</PartMfg><PartNo>29185</PartNo> on a
    // chute whose <DragCoefficient> is RockSim's 0.75 "auto" - exactly the
    // case this closes (ruled 2026-09-03).
    const mfg = text(el, ':scope > PartMfg');
    const partNo = text(el, ':scope > PartNo');
    if (mfg && partNo && mfg.trim().toLowerCase() !== 'custom' && partNo.trim()) {
      pendingLinks.push({ node, manufacturer: mfg.trim(), partNo: partNo.trim() });
    }
    if (node.type === 'parachute' || node.type === 'streamer') {
      chargeRecoveryIds.set(el, node.id!);
      const serial = routingSerial(el, 'SerialNo');
      if (serial) {
        if (recoverySerialToNode.has(serial)) duplicateRecoverySerials.add(serial);
        recoverySerialToNode.set(serial, node);
      }
    }
    const densityType = num(el, 'DensityType', 0);
    const density = num(el, 'Density', NaN);
    if (densityType === 0 && density > 0) node.density = density;
    if (densityType !== 0 && BULK_MATERIAL_TYPES.has(node.type)) {
      // RockSimCommonConstants: surface g/cm2 / 0.1 = kg/m2;
      // line kg/m needs no unit conversion. Use only stated geometry, never
      // a guessed wall or a catalogue dimension that may describe another part.
      const od = num(el, 'OD', NaN) / LEN;
      const id = num(el, 'ID', NaN) / LEN;
      // Engine blocks, sleeves and couplers use radial wall thickness and
      // need a stated bore. Centering rings and bulkheads use axial plate
      // thickness, including when the file states a hole through the plate.
      const ringTube = el.tagName === 'Ring' && [2, 3, 4].includes(num(el, 'UsageCode', 0));
      const tube = ['BodyTube', 'LaunchLug', 'TubeFinSet'].includes(el.tagName) || ringTube;
      const plate = el.tagName === 'Ring' && !ringTube;
      // Centering rings with ID 0 use an automatic bore in the kernel.
      const fixedBore = id > 0 || (id === 0 && node.type !== 'centeringring');
      const annulus = (tube || plate) && od > id && fixedBore ? Math.PI * (od ** 2 - id ** 2) / 4 : NaN;
      const fin = ['FinSet', 'CustomFinSet'].includes(el.tagName);
      const shell = ['NoseCone', 'Transition'].includes(el.tagName) && num(el, 'ConstructionType', 1) !== 0;
      const thickness = fin ? num(el, 'Thickness', NaN) / LEN
        : shell ? num(el, 'WallThickness', NaN) / LEN
          : plate ? num(el, 'Len', NaN) / LEN : tube && annulus > 0 && id > 0 ? (od - id) / 2 : NaN;
      const bulk = densityType === 1 && thickness > 0 ? density / 0.1 / thickness
        : densityType === 2 && annulus > 0 ? density / annulus : NaN;
      if (Number.isFinite(bulk) && bulk > 0) {
        node.density = bulk;
        cautionNote(notes, 'I03.nonbulk-material', `“${noteField(nameOr(node, node.type))}”: the app converted the file's ${densityType === 1 ? 'surface density using ' + (fin ? 'its stated fin thickness' : plate ? 'its stated plate thickness' : shell ? 'its stated wall thickness' : 'the wall thickness from its stated outside and inside diameters') : 'line density using its stated cross-section area'} to bulk density. `
          + 'Desktop OpenRocket does not make this conversion, so part mass and CG can differ between the programs. Any active mass override is kept. Check the part\'s mass and CG before flying.');
      } else {
        cautionNote(notes, 'I03.nonbulk-material', `“${noteField(nameOr(node, node.type))}”: the file's ${densityType === 1 ? 'surface' : densityType === 2 ? 'line' : 'unrecognized'} density cannot be converted reliably to this part's bulk density. `
          + 'The app uses a catalogue bulk density when available, otherwise its default Cardboard density; any active mass override is kept. Check the part\'s mass and CG before flying.');
      }
    }
    const mat = text(el, ':scope > Material');
    if (mat) node['materialName'] = mat;
    const finish = FINISH_FROM_CODE[String(num(el, 'FinishCode', NaN))];
    if (finish && finish !== 'normal') node['finish'] = finish;
    // Measured mass and measured CG are read INDEPENDENTLY (issue 2026-08-23a):
    // "I think the correct behavior is that UseKnownMass and UseKnownCG are
    //  treated independently. If either has a value entered, we use the entered
    //  value, if there is no value, we use the computed value. I am not sure
    //  why we would throw out a value just because the other one is set or not
    //  set."
    // Desktop couples them (BaseHandler.java:94-98 → setOverride: UseKnownCG=1
    // sets BOTH overrides, 0 discards both), which loses the weight of a part
    // the builder weighed but never balanced. Nothing here touches the physics
    // — only which numbers the file is believed to be stating.
    //
    // The catch is that RockSim's format is lopsided. <UseKnownMass> is a
    // DESIGN-level element: in a 939-file survey of real designs (2026-08-23)
    // it appears at most ONCE per file, inside <RocketDesign> beside
    // <Stage3Mass>, never inside a part. So a part states a known mass in one
    // of two dialects:
    //   1. a part-level <UseKnownMass> — what a writer that distinguishes the
    //      two would write. Read strictly. (exportRkt writes it for an explicit
    //      zero mass override, or to keep a multi-device recovery part unpinned
    //      when only its CG is known. For every override it writes UseKnownCG=1
    //      beside the mass, dialect 2, because RockSim and desktop couple the
    //      flags — "EXPORT IS DELIBERATELY UNCHANGED" in exportRkt.)
    //   2. no such element — RockSim's own dialect, where UseKnownCG=1 has to
    //      keep meaning "both are known": reading it as CG-only would discard
    //      5,626 weighed masses in that same survey.
    // Dialect 2 is left EXACTLY as it was. It is tempting to also believe a
    // value whose flag is off when RockSim's own <CalcMass> sits beside it and
    // disagrees, but that is a heuristic: in the same survey 201 parts look
    // genuinely weighed that way while 303 hold a stale copy of the computed
    // number that must NOT become an override, and no rule in the file
    // separates them with certainty. Silently pinning a mass nobody measured
    // changes simulated apogee with nothing on screen, so that call is the
    // owner's to make, not ours.
    const flagCG = num(el, 'UseKnownCG', 0) === 1;
    const massFlag = num(el, 'UseKnownMass', NaN);
    const flagMass = Number.isFinite(massFlag) ? massFlag === 1 : flagCG;
    const km = num(el, 'KnownMass', NaN);
    const kcg = num(el, 'KnownCG', 0);
    // A bare RockSim zero can mean unspecified; only an explicit mass flag pins it.
    const useMass = flagMass && (km > 0 || (km === 0 && massFlag === 1));
    const useCG = kcg > 0 && flagCG;
    if (useMass) node['overrideMass'] = km / MASS;
    // S1b-b7: negative and zero bulk densities both use the material fallback.
    if (densityType === 0 && density <= 0 && !useMass && BULK_MATERIAL_TYPES.has(node.type)) {
      rejectedBulkDensities.push({ node, density });
    }
    if (useCG) node['overrideCGX'] = kcg / LEN;
    // Desktop applies neither unless UseKnownCG is 1, so anything kept with
    // that flag off is a value it would have silently discarded. Say so.
    if (!flagCG && (useMass || useCG)) keptWithoutCGFlag.add(node);
  };

  /**
   * Recovery-device material, converted the way the desktop's
   * RecoveryDeviceHandler.computeDensity does. RockSim stores a chute as a BULK
   * density plus a <Thickness>; this app (and the kernel) want a SURFACE
   * density in kg/m². Without the conversion every imported chute silently fell
   * back to the built-in ripstop-nylon default: TubeFins2.rkt's 6.87 g chute
   * was billed at 19.6 g, and the error scales with canopy area.
   *
   * DensityType (RockSimCommonConstants): 0 = bulk (kg/m³, × thickness),
   * 1 = surface (÷ 0.1); 2 = line (× 1 for cords), treated as surface for fabric.
   */
  const readRecoveryMaterial = (el: XmlElement, node: ComponentNode, kind: 'surface' | 'line') => {
    const rawDensityType = num(el, 'DensityType', 0);
    const densityType = rawDensityType;
    const density = num(el, 'Density', NaN);
    if (density < 0) rejectedRecoveryDensities.push({ node, density, kind });
    if (!(Number.isFinite(density) && density >= 0)) return;
    if (kind === 'line' && rawDensityType === 0) {
      cautionNote(notes, 'I04.cord-density', `“${noteField(nameOr(node, node.type))}”: the app's conversion of this cord's bulk-typed density uses thickness (or keeps the default material if thickness is unusable); desktop OpenRocket reads the density as kg/m without thickness. ${node['overrideMass'] !== undefined ? 'The active mass override is preserved; density conversion does not change that mass unless the override is removed.' : 'The cord mass can differ between the programs.'} Check cord material, mass, CG and stability before flying.`);
    }
    if (rawDensityType !== 0 && rawDensityType !== 1 && rawDensityType !== 2
      && (kind === 'line' || densityType !== 0)) {
      const interpretation = densityType === 0 ? 'bulk density with thickness'
        : densityType === 2 && kind === 'line' ? 'line density' : 'surface density';
      const desktop = kind === 'line' ? 'the bulk conversion without thickness for cords' : 'bulk density with thickness';
      cautionNote(notes, 'I04.enum', `“${noteField(nameOr(node, node.type))}”: the unrecognized recovery density type is treated as ${interpretation} here; desktop OpenRocket uses ${desktop} instead. Check material, mass and descent speed before flying.`);
    }
    let si: number;
    if (densityType === 0) {
      // Bulk kg/m³ × thickness (mm → m) = kg/m².
      const thickness = num(el, 'Thickness', 0) / LEN;
      if (!(thickness > 0)) {
        if (kind === 'surface') cautionNote(notes, 'I04.fabric-density', `“${noteField(nameOr(node, node.type))}”: the bulk density needs a positive fabric thickness. The app uses its default recovery material unless a catalogue link supplies one. Canopy or streamer mass and descent speed can differ. Check recovery material and mass before flying.`);
        return;
      }
      si = density * thickness;
    } else if (densityType === 2 && kind === 'line') {
      // LINE density: RockSim's kg/m IS OpenRocket's kg/m -
      // ROCKSIM_TO_OPENROCKET_LINE_DENSITY = 1 (RockSimCommonConstants.java:116;
      // BaseHandler.computeDensity divides by it). Until v0.097 this branch took
      // the surface divisor too, so every imported shock cord weighed exactly
      // 10x the file: 2,4-D.rkt's 136.08 g cord landed as 1360.78 g - 24.5 % of
      // that rocket's dry mass, sitting in the sustainer.
      si = density;
    } else {
      si = density / 0.1;
    }
    if (!Number.isFinite(si)) {
      // S1b-10: report the failed conversion after catalogue linking.
      rejectedRecoveryDensities.push({ node, density, kind });
      return;
    }
    const mat = text(el, ':scope > Material');
    if (kind === 'line') {
      node['lineDensity'] = si;
      if (mat) node['lineMaterialName'] = mat;
    } else {
      node['surfaceDensity'] = si;
      if (mat) node['surfaceMaterialName'] = mat;
    }
    // A bulk density stamped by readCommon is dead weight on these components —
    // nothing reads node.density for a recovery device, and leaving it invites
    // the next reader to think it means something.
    delete node['density'];
  };

  const readPosition = (el: XmlElement, node: ComponentNode) => {
    const mode = num(el, 'LocationMode', 0);
    const xb = num(el, 'Xb', 0) / LEN;
    const method: ComponentPosition['method'] =
      mode === 1 ? 'absolute' : mode === 2 ? 'bottom' : 'top';
    // RockSim's rear-referenced Xb points INTO the parent; ours points aft.
    node.position = { method, offset: mode === 2 ? -xb : xb };
  };

  const tubeThickness = (el: XmlElement): number | undefined => {
    const id = num(el, 'ID', NaN);
    return Number.isFinite(id) && id >= 0 ? wallFromDiameters(num(el, 'OD', 24), id) : undefined;
  };

  /**
   * Flatten a <SubAssembly> (any depth): its attached parts join the chain
   * that `add` appends to. RockSim allows sub-assemblies both at stage level
   * and inside AttachedParts.
   *
   * A sub-assembly flattens into its parent's level, so the nesting cap below
   * never sees a chain of them: `chain` counts them, and past MAX_NESTING the
   * rest is left out with the same note. Uncapped, it recursed once per link,
   * however long the chain.
   */
  const flattenedAssemblies = { count: 0, entries: [] as string[] };
  const flattenSubAssembly = (
    el: XmlElement, parent: ComponentNode | null, add: (n: ComponentNode) => void, chain = 1, chainOwner?: ComponentNode,
  ) => {
    if (chain > MAX_NESTING) {
      tooDeep = true;
      return;
    }
    // S1b-g3: keep a single bounded receipt for these flattened containers.
    recordSample(flattenedAssemblies, () => `“${shortNoteName(text(el, ':scope > Name') ?? 'unnamed')}”`);
    for (const sub of attachedParts(el)) {
      if (sub.tagName === 'SubAssembly') {
        flattenSubAssembly(sub, parent, add, chain + 1, chainOwner);
        continue;
      }
      if (!attachable(sub, parent, chainOwner)) continue;
      const node = convertPart(sub, parent);
      if (node) add(node);
    }
  };

  // Parts nest at most MAX_NESTING levels below their stage, as in the .ork
  // importer; deeper ones are left out with a note (see MAX_NESTING). Uncapped
  // until the review of audit 2026-09-22: a .rkt 500 levels deep imported
  // whole in 1.2 s and saved as an 8.9 MB .ork, and 1,500 overflowed the
  // stack. `level` is the level convertPart is building at; a sub-assembly
  // flattens into its parent's level, so only real children go one deeper.
  let level = 1;
  let tooDeep = false;
  const oneLevelDown = (hasParts: boolean, convert: () => void): void => {
    if (level >= MAX_NESTING) {
      if (hasParts) tooDeep = true;
      return;
    }
    level++;
    try {
      convert();
    } finally {
      level--;
    }
  };

  // PARTS ATTACHED WHERE NOTHING CAN BUILD THEM (batch 6). RockSim lets a part
  // hang off almost anything; the kernel, like desktop OR 24.12, does not. Its
  // isCompatible rules, for the parents this reader converts children under: a
  // stage takes nose cones, body tubes and transitions (AxialStage); a body
  // tube takes anything else (BodyTube); a nose cone or transition takes
  // internal parts and freeform fins (Transition — this reader converts any fin
  // set there to freeform); an inner tube takes internal parts (InnerTube).
  // Kept, such a part made the build throw ("Transition not currently
  // compatible with BodyTube") and six corpus files opened with no mass, CG,
  // CP or flight. Desktop's reader drops each one with a warning
  // (BaseHandler.isCompatible, FinSetHandler.java:297-313) and opens the rest;
  // so does this one, before converting it, so a part left out records nothing
  // else (no pod note, no pinned mass), and names it in one note.
  // A <BodyTube> directly in a stage is a body tube whatever its IsInsideTube
  // says (placeChainInnerTubes below decides where it goes).
  const PART_KIND = lookupTable<{ cls: 'body' | 'internal' | 'fin' | 'external' | 'assembly'; word: string }>({
    NoseCone: { cls: 'body', word: 'nose cone' }, Transition: { cls: 'body', word: 'transition' },
    BodyTube: { cls: 'internal', word: 'tube' }, Ring: { cls: 'internal', word: 'ring' },
    MassObject: { cls: 'internal', word: 'mass object' }, Parachute: { cls: 'internal', word: 'parachute' },
    Streamer: { cls: 'internal', word: 'streamer' }, FinSet: { cls: 'fin', word: 'fin set' },
    CustomFinSet: { cls: 'fin', word: 'fin set' }, TubeFinSet: { cls: 'external', word: 'tube fin set' },
    LaunchLug: { cls: 'external', word: 'launch lug' }, ExternalPod: { cls: 'assembly', word: 'pod' },
  });
  // PodHandler/BasePartDTO and native RockSim appearance/metric fields are
  // not children. Share this list between conversion and loss summaries.
  const POD_FIELDS = new Set(['Name', 'PartMfg', 'PartNo', 'SerialNo', 'KnownMass', 'KnownCG',
    'UseKnownMass', 'UseKnownCG', 'CalcMass', 'CalcCG', 'Density', 'DensityType', 'Material',
    'FinishCode', 'Xb', 'LocationMode', 'Len', 'RadialLoc', 'RadialAngle',
    'AutoCalcRadialDistance', 'AutoCalcRadialAngle', 'AutoCalcRadialPosition', 'Detachable', 'Removed', 'AttachedParts',
    'PartDesc', 'WettedSurface', 'PaintedSurface', 'GlueJointLength', 'Texture', 'Opacity',
    'Specular', 'SpecularPower', 'Ambient', 'Diffuse', 'AbientColor', 'AmbientColor', 'DiffuseColor', 'SpecularColor',
    'UseSingleColor', 'DisplayFlags', 'MetricsFlags', 'Color', 'BarrowmanCNa', 'BarrowmanXN',
    'RockSimCNa', 'RockSimXN', 'SimpleColorModel', 'ProduceTemplate', 'TemplateUnits', 'Station', 'Group']);
  // S1b-b3: wrappers are direct children and their contents keep document order.
  const attachedParts = (el: XmlElement) => Array.from(el.querySelectorAll(':scope > AttachedParts'))
    .flatMap(wrap => Array.from(wrap.children));
  const podChain = (el: XmlElement): XmlElement[] => Array.from(el.children).flatMap(sub =>
    sub.tagName === 'AttachedParts' ? Array.from(sub.children) : POD_FIELDS.has(sub.tagName) ? [] : [sub]);
  const PARENT_HOLDS = lookupTable<(cls: string) => boolean>({
    bodytube: (cls) => cls !== 'body',
    nosecone: (cls) => cls === 'internal' || cls === 'fin',
    transition: (cls) => cls === 'internal' || cls === 'fin',
    innertube: (cls) => cls === 'internal',
  });
  type LeftOutSample = { count: number; entries: { order: number; part: string; text: string }[] };
  const ordinaryLeftOut: LeftOutSample = { count: 0, entries: [] };
  const chainLeftOut = new Map<ComponentNode, LeftOutSample>();
  let leftOutOrder = 0;
  const ringAttachments = { count: 0, entries: [] as { ring: ComponentNode; part: string }[] };
  /** <BodyTube>s marked <IsInsideTube> that sit in a stage's (or a pod's) own chain — see placeChainInnerTubes. */
  const chainInside = new Set<ComponentNode>();
  /** The stage being read, for a part left out of the stage itself. */
  let stageBeingRead = '';
  const removedPods = new Set<XmlElement>();
  const removedPodNames = { count: 0, entries: [] as string[] };
  const removedMountPods = new Map<string, string>();
  const isRemovedPod = (el: XmlElement): boolean => el.tagName === 'ExternalPod' && num(el, 'Removed', 0) === 1;
  // Shared by the attachment checks and the fin pre-scan: a removed subtree
  // has no attachment, fin or motor semantics in the flown design.
  const omitRemovedPod = (el: XmlElement): boolean => {
    if (!isRemovedPod(el)) return false;
    if (!removedPods.has(el)) {
      removedPods.add(el);
      const name = text(el, ':scope > Name') ?? 'Pod';
      // S1b-g4: retain samples for the receipt and still scan every removed pod's mounts.
      recordSample(removedPodNames, () => `“${shortNoteName(name)}”`);
      for (const mount of Array.from(el.querySelectorAll('BodyTube'))) {
        if (num(mount, 'IsMotorMount', 0) !== 1) continue;
        const serial = routingSerial(mount, 'SerialNo');
        if (serial) removedMountPods.set(serial, name);
      }
    }
    return true;
  };
  // A part with no name is "an unnamed transition", not a transition called “unnamed”.
  const named = (word: string, n: string | null | undefined, clean = noteField): string => (n ? `the ${word} “${clean(n)}”` : `an unnamed ${word}`);
  const holdsPart = (el: XmlElement, parentType: string | null): boolean => {
    const kind = PART_KIND[el.tagName];
    if (!kind) return true;
    return parentType === null ? kind.cls === 'body' || el.tagName === 'BodyTube'
      : (PARENT_HOLDS[parentType]?.(kind.cls) ?? true);
  };
  /** Whether `parent` (null: the stage itself) can carry what `el` becomes; records the part left out if not. */
  const attachable = (el: XmlElement, parent: ComponentNode | null, chainOwner?: ComponentNode): boolean => {
    if (omitRemovedPod(el)) return false;
    if (holdsPart(el, parent?.type ?? null)) return true;
    const kind = PART_KIND[el.tagName]!;
    const owner = chainOwner ?? parent;
    let sample = ordinaryLeftOut;
    if (owner && chainInside.has(owner)) {
      sample = chainLeftOut.get(owner) ?? { count: 0, entries: [] };
      chainLeftOut.set(owner, sample);
    }
    const order = leftOutOrder++;
    recordSample(sample, () => {
      const on = owner === null ? (stageBeingRead ? `the stage “${stageBeingRead}”` : 'the stage')
        : named((DISPLAY_NAME[owner.type] ?? owner.type).toLowerCase(), owner.name, shortNoteName);
      const carries = el.tagName === 'ExternalPod' ? podChain(el).length > 0 : attachedParts(el).length > 0;
      const part = named(kind.word, text(el, ':scope > Name'), shortNoteName);
      const attached = carries ? ', with the parts attached to it' : '';
      return { order, part: part + attached, text: `${part} on ${on}${attached}` };
    });
    return false;
  };

  // Appended IN PLACE, as the stage slots below are. A spread here copied every
  // sibling at each append, N²/2 for N parts under one parent (audit
  // 2026-09-30: 20,000 took 2.1 s); the tree is this import's own until it
  // returns, so nothing else holds these arrays.
  const convertAttached = (el: XmlElement, parentNode: ComponentNode) => {
    const parts = attachedParts(el);
    if (parts.length === 0) return;
    oneLevelDown(true, () => {
      for (const child of parts) {
        if (child.tagName === 'SubAssembly') {
          flattenSubAssembly(child, parentNode, (n) => {
            (parentNode.children ??= []).push(n);
          });
          continue;
        }
        if (!attachable(child, parentNode)) continue;
        const node = convertPart(child, parentNode);
        if (node) {
          (parentNode.children ??= []).push(node);
        }
      }
    });
  };

  const solidShouldersWithoutRadius: { node: ComponentNode; key: string }[] = [];
  const readShoulder = (el: XmlElement, node: ComponentNode, key: string, lengthTag: string, diameterTag: string): void => {
    // Read independently: a stated zero length/radius means no shoulder, whereas
    // an omitted dimension can be supplied by the catalogue.
    const length = num(el, lengthTag, NaN) / LEN;
    const radius = num(el, diameterTag, NaN) / RAD;
    if (Number.isFinite(length)) node[`${key}Length`] = length;
    if (Number.isFinite(radius)) node[`${key}Radius`] = radius;
    const filled = node['filled'] === true;
    if (filled && !Number.isFinite(radius)) {
      solidShouldersWithoutRadius.push({ node, key });
    } else {
      node[`${key}Thickness`] = rktShoulderWall(filled, nnum(node, 'thickness', 0.002), radius);
    }
  };

  // RockSim pod descendants use absolute angles (desktop PodHandler).
  // InnerTube is not AnglePositionable: its radialDirection stays in its
  // own frame. A nested assembly converts its descendants before this walk,
  // so adjust that assembly itself, then stop at its boundary.
  const hasPodAngles = (nodes: ComponentNode[]): boolean => nodes.some(node =>
    node.type === 'podset' || node.type === 'parallelstage' || node.type === 'launchlug'
    || node.type.endsWith('finset') || hasPodAngles(node.children ?? []));
  const relativePodAngles = (nodes: ComponentNode[], angle: number): void => {
    for (const node of nodes) {
      if (node.type === 'podset' || node.type === 'parallelstage') {
        node['angleOffset'] = reducePi(nnum(node, 'angleOffset', 0) - angle);
        continue;
      }
      if (node.type.endsWith('finset')) {
        node['rotation'] = reducePi(nnum(node, 'rotation', 0) - angle);
      } else if (node.type === 'launchlug') {
        const local = reducePi(nnum(node, 'angleOffset', 0) - angle);
        node['angleOffset'] = local === -Math.PI ? Math.PI : local;
      }
      relativePodAngles(node.children ?? [], angle);
    }
  };

  const validateFinOutline = importedFinOutlineBudget();
  const convertPart = (el: XmlElement, parent: ComponentNode | null): ComponentNode | null => {
    const tag = el.tagName;
    if (omitRemovedPod(el)) return null;
    const mk = (type: ComponentNode['type']): ComponentNode => {
      const node: ComponentNode = { type, id: freshId() };
      readCommon(el, node);
      if (['parachute', 'streamer', 'shockcord'].includes(type)) {
        for (const [field, packedTag] of [['packedLength', 'mmrsim-packed-length'], ['packedRadius', 'mmrsim-packed-radius']] as const) {
          const value = num(el, packedTag, NaN) / LEN;
          if (Number.isFinite(value) && value >= 0) node[field] = value;
        }
      }
      readPosition(el, node);
      return node;
    };
    const cautionSolidCore = (n: ComponentNode): void => {
      if (n['filled'] === true && numOpt(n, 'overrideMass') === undefined && num(el, 'CoreDia', 0) > 0) {
        cautionNote(notes, 'I17.rocksim-solid-core',
          `The app weighs “${noteField(nameOr(n, 'Solid part'))}” as solid. RockSim gives it a bore. Check the part's mass and the rocket's balance before flying.`);
      }
    };
    switch (tag) {
      case 'NoseCone': {
        const n = mk('nosecone');
        n['length'] = num(el, 'Len', 70) / LEN;
        n['aftRadius'] = num(el, 'BaseDia', 24) / RAD;
        n['thickness'] = num(el, 'WallThickness', 2) / LEN;
        const shapeCode = num(el, 'ShapeCode', 1);
        n['shape'] = NOSE_SHAPES[String(shapeCode)] ?? 'ellipsoid';
        if (!NOSE_SHAPES[String(shapeCode)]) cautionNote(notes, 'I04.enum', `Unknown RockSim nose shape code ${shapeCode}; imported as Ellipsoid. Substituted geometry changes mass and aerodynamics; check the shape before flying.`);
        readShapeParameter(num, el, n);
        // Written EITHER WAY, not only when solid (audit 2026-09-22): <ConstructionType>
        // is the file saying solid (0) or hollow (1), and a catalogue link
        // (applyPresetLinks) fills only what a file left unset — so a hollow part left
        // unset took the catalogue's `filled: true`, 19.6 g → 107.8 g on a Rocketarium
        // HIPS nose.
        n['filled'] = num(el, 'ConstructionType', 1) === 0;
        cautionSolidCore(n);
        readShoulder(el, n, 'shoulder', 'ShoulderLen', 'ShoulderOD');
        // RockSim's <BaseExtensionLen>: a cylinder at BaseDia, aft of the cone.
        // The file's own <Station> chain proves it — 4in WM Extreme.rkt has
        // Len 495 + BaseExt 14.0005 and the next part's Station is 509;
        // rocksimTestRocket1.rkt has 396.875 + 66.675 = 463.55, exact to the digit —
        // and so does its own <CalcMass>, which only reconciles with the extension
        // billed. Desktop OpenRocket 24.12 has NO constant for the element anywhere
        // in its source, so it imports these rockets short; diverging from it here is
        // deliberate and is stated in the import note below.
        // Parked on the node and turned into a real body tube by the chain pass,
        // which is the only place that knows which chain this cone belongs to.
        const baseExt = num(el, 'BaseExtensionLen', 0) / LEN;
        if (baseExt > 1e-6) n[PENDING_BASE_EXT] = baseExt;
        convertAttached(el, n);
        return n;
      }
      case 'Transition': {
        const n = mk('transition');
        n['length'] = num(el, 'Len', 40) / LEN;
        n['foreRadius'] = num(el, 'FrontDia', 24) / RAD;
        n['aftRadius'] = num(el, 'RearDia', 24) / RAD;
        n['thickness'] = num(el, 'WallThickness', 2) / LEN;
        const shapeCode = num(el, 'ShapeCode', 0);
        n['shape'] = NOSE_SHAPES[String(shapeCode)] ?? 'conical';
        if (!NOSE_SHAPES[String(shapeCode)]) cautionNote(notes, 'I04.enum', `Unknown RockSim transition shape code ${shapeCode}; imported as Conical. Substituted geometry changes mass and aerodynamics; check the shape before flying.`);
        // Desktop reads it for transitions too (TransitionHandler.java:102-107,
        // the exact mirror of NoseConeHandler.java:96-107); this branch never did.
        readShapeParameter(num, el, n);
        // Either way, for the reason on the NoseCone branch above.
        n['filled'] = num(el, 'ConstructionType', 1) === 0;
        cautionSolidCore(n);
        readShoulder(el, n, 'foreShoulder', 'FrontShoulderLen', 'FrontShoulderDia');
        readShoulder(el, n, 'aftShoulder', 'RearShoulderLen', 'RearShoulderDia');
        convertAttached(el, n);
        return n;
      }
      case 'BodyTube': {
        // Inside AttachedParts a <BodyTube> is an inner tube (desktop rule).
        const inside = parent !== null || num(el, 'IsInsideTube', 0) === 1;
        const n = mk(inside ? 'innertube' : 'bodytube');
        if (inside && parent === null) chainInside.add(n);
        n['length'] = num(el, 'Len', 100) / LEN;
        n['outerRadius'] = num(el, 'OD', 24) / RAD;
        const wall = tubeThickness(el);
        if (wall !== undefined) n['thickness'] = wall;
        const boreAssumed = text(el, ':scope > mmrsim-bore-assumed');
        if (boreAssumed === 'true' || boreAssumed === 'false') n['boreAssumed'] = boreAssumed === 'true';
        const rasaeroPart = text(el, ':scope > mmrsim-rasaero-part');
        if (rasaeroPart === (inside ? 'fincanliner' : 'fincan')) n['rasaeroPart'] = rasaeroPart;
        if (!inside && text(el, ':scope > mmrsim-filled') === 'true') {
          n['filled'] = true;
          const hollowWall = num(el, 'mmrsim-hollow-wall-mm', NaN) / LEN;
          if (hollowWall >= 0) n['thickness'] = hollowWall;
        }
        // Inner tube OR a min-diameter body tube — both are real mounts now
        // (kernel BodyTube implements MotorMount, same as the desktop).
        if (num(el, 'IsMotorMount', 0) === 1) {
          n['motorMount'] = true;
          const overhang = num(el, 'EngineOverhang', 0) / LEN;
          if (overhang !== 0) n['motorOverhang'] = overhang;
        }
        // Radial placement (RadialAngle is radians): remembered so identical
        // sibling tubes can be regrouped into one tagged cluster below.
        const radialLoc = num(el, 'RadialLoc', 0) / LEN;
        if (inside && radialLoc > 0) {
          const ra = radialAngle(el);
          radialByNode.set(n, { y: radialLoc * Math.cos(ra), z: radialLoc * Math.sin(ra) });
        }
        convertAttached(el, n);
        return n;
      }
      case 'Ring': {
        const usage = num(el, 'UsageCode', 0);
        const id = num(el, 'ID', 0);
        // A BULKHEAD WITH A HOLE is a centering ring with that bore (format
        // audit row 26). RockSim weighs a <UsageCode>1 ring with the <ID> the
        // file gives it — Level 3 Rocket's "Bulkplate Nose cone", 136.525 mm
        // across with a 50.8 mm hole, states a <CalcMass> of 152.587 g, the
        // annulus — while the kernel's Bulkhead has no inner radius
        // (Bulkhead.setInnerRadius is a no-op), so the ID was dropped and the
        // part flew solid: 177.1 g. Desktop does the same; correctness over
        // desktop parity outside the physics models (owner, 2026-08-23).
        // It is still a wall, so it says so (`holedBulkhead`): the motor-room
        // estimate stops at it unless the hole fits the motor (motorRoom.ts),
        // and a .rkt or .ork save keeps it one.
        const holed = usage === 1 && id > 0;
        const type = usage === 1 && !holed ? 'bulkhead' : usage === 2 ? 'engineblock'
          : usage === 4 ? 'tubecoupler' : 'centeringring';
        const n = mk(type);
        if (holed) {
          n['holedBulkhead'] = true;
          holedBulkheads.push({ node: n, name: nameOr(n, 'Bulkhead'), idMm: id });
        }
        n['length'] = num(el, 'Len', 2) / LEN;
        const od = num(el, 'OD', 0);
        // Every ring kind takes the OD the FILE states, not the kernel's automatic
        // radius. Desktop's RingHandler sets OD on all four (bulkhead, engine block,
        // coupler, centering ring); we set it on two, so an engine block reached the
        // kernel automatic and sized itself to the parent's bore. Measured on
        // TubeFins2.rkt: the file says OD 17.78 mm (r 8.890) while the automatic
        // radius from its parent inner tube (OR 9.3472 / wall 0.3302) is 9.017 mm —
        // 1.4 % in radius, ~1.6 % in mass, and unbounded if the block is hung on a
        // body tube instead of a mount. Harmless until the walls became real (the
        // post-attach ordering fix); now it is the size.
        if (od > 0) {
          n['outerRadius'] = od / RAD;
        }
        // Desktop OR 24.12 keeps ID 0 automatic: CenteringRing() enables it,
        // and RadiusRingComponent.setInnerRadius:90-91 returns for unchanged 0.
        // Preserve that convention for existing files; only a positive,
        // readable ID fixes the hole size. Solid rings need an export notice.
        if (type === 'centeringring' && id > 0) n['innerRadius'] = id / RAD;
        if ((type === 'engineblock' || type === 'tubecoupler') && od > 0) {
          n['thickness'] = tubeThickness(el) ?? 0.001;
        }
        // S1b-3: desktop also leaves these children out. Report the loss without converting them.
        for (const part of attachedParts(el)) {
          // Claude D4: the part pre-scan already reports removed pods.
          if (isRemovedPod(part)) continue;
          recordSample(ringAttachments, () => ({ ring: n, part: `“${shortNoteName(text(part, ':scope > Name') ?? part.tagName)}”` }));
        }
        return n;
      }
      case 'FinSet':
      case 'CustomFinSet': {
        const shapeCode = tag === 'CustomFinSet' ? 2 : num(el, 'ShapeCode', 0);
        if (![0, 1, 2].includes(shapeCode)) cautionNote(notes, 'I04.enum', `Unknown RockSim fin shape code ${shapeCode}; imported as a trapezoid. Substituted geometry changes mass and aerodynamics; check the fin outline before flying.`);
        // RockSim allows a FinSet inside a Transition's AttachedParts, but the
        // kernel (like desktop OpenRocket) accepts ONLY freeform fins there —
        // a trapezoid/elliptical set makes buildTree throw and the whole
        // imported design loses its mass, CG, CP and Simulate. The desktop
        // converts the planform instead (FreeformFinSet.convertFinSet); so do
        // we, exactly as the RASAero importer already does (rasaeroFile.ts:87).
        // A nose cone too: the kernel's NoseCone is a Transition (desktop
        // converts a trapezoid set on either, FinSetHandler.java:290).
        const onTransition = parent?.type === 'transition' || parent?.type === 'nosecone';
        const type = onTransition || shapeCode === 2 ? 'freeformfinset'
          : shapeCode === 1 ? 'ellipticalfinset' : 'trapezoidfinset';
        const n = mk(type);
        n['finCount'] = integer(el, 'FinCount', 3, nameOr(n, n.type));
        n['thickness'] = num(el, 'Thickness', 3) / LEN;
        const tipShapeCode = num(el, 'TipShapeCode', 0);
        const cs = CROSS_SECTIONS[String(tipShapeCode)];
        if (!cs) cautionNote(notes, 'I04.fin-section', `Unknown RockSim fin section code ${tipShapeCode} — imported as Square, as in desktop OR; this changes fin drag and mass, so check the fin cross-section.`);
        if (cs && cs !== 'square') n['crossSection'] = cs;
        if (type === 'trapezoidfinset') {
          n['rootChord'] = num(el, 'RootChord', 50) / LEN;
          n['tipChord'] = num(el, 'TipChord', 30) / LEN;
          n['sweep'] = num(el, 'SweepDistance', 0) / LEN;
          n['height'] = num(el, 'SemiSpan', 30) / LEN;
        } else if (type === 'ellipticalfinset') {
          n['rootChord'] = num(el, 'RootChord', 50) / LEN;
          n['height'] = num(el, 'SemiSpan', 30) / LEN;
        } else if (onTransition && shapeCode !== 2) {
          // Converted from a trapezoid/elliptical set: synthesize the same
          // planform as an explicit outline so nothing about the shape changes.
          const rootChord = num(el, 'RootChord', 50) / LEN;
          const height = num(el, 'SemiSpan', 30) / LEN;
          let usablePlanform = height > 0;
          if (height <= 0) cautionNote(notes, 'I04.limits',
            `“${noteField(nameOr(n, 'Fins'))}”: SemiSpan is ${noticeQuantity('length', height, units)}, which gives no usable fin. Check the fin shape before flying.`);
          if (shapeCode === 1) {
            // Quarter-ellipse sampled as a polyline, matching the desktop's
            // conversion of an elliptical set.
            const STEPS = 16;
            const pts: [number, number][] = [[0, 0]];
            for (let i = 1; i <= STEPS; i++) {
              const t = (i / STEPS) * (Math.PI / 2);
              pts.push([rootChord / 2 - (rootChord / 2) * Math.cos(t), height * Math.sin(t)]);
            }
            for (let i = STEPS - 1; i >= 1; i--) {
              const t = (i / STEPS) * (Math.PI / 2);
              pts.push([rootChord / 2 + (rootChord / 2) * Math.cos(t), height * Math.sin(t)]);
            }
            pts.push([rootChord, 0]);
            n['points'] = pts;
          } else {
            const tipChord = num(el, 'TipChord', 30) / LEN;
            const sweep = num(el, 'SweepDistance', 0) / LEN;
            if (tipChord < 0) {
              usablePlanform = false;
              cautionNote(notes, 'I04.limits',
                `“${noteField(nameOr(n, 'Fins'))}”: TipChord is ${noticeQuantity('length', tipChord, units)}. The fin opens as a triangle. Check fin geometry before flying.`);
            }
            // A zero tip chord (a triangular fin) must collapse to ONE tip
            // point: repeating it makes a zero-length edge that the kernel
            // refuses as a self-intersection,
            // which aborts the whole build. Same guard as rasaeroFile.ts.
            n['points'] = tipChord > 1e-9
              ? [[0, 0], [sweep, height], [sweep + tipChord, height], [rootChord, 0]]
              : [[0, 0], [sweep, height], [rootChord, 0]];
          }
          const problem = repairImportedFinOutline(n, notes, units);
          const note = parent?.type === 'nosecone'
            ? 'Fins on a nose cone were converted to a freeform outline (same planform) — OpenRocket only allows '
              + 'freeform fins on a nose cone.'
            : 'Fins on a transition were converted to a freeform outline (same '
              + 'planform) — desktop OR only allows freeform fins on a transition.';
          if (usablePlanform && !problem && !notes.includes(note)) notes.push(note);
        } else {
          // The same test the fin editor applies before it commits an outline:
          // at least three points, none repeated, no edge crossing another. A
          // crossing outline reaches the kernel's FreeformFinSet, which refuses
          // it, so the design blanks (with "Unknown format conversion: g" until
          // the kernel's %g log line was patched on 2026-09-22; by name since).
          // The v0.105 changelog said the importers already checked this; they
          // did not (only a synthesised zero-tip-chord case was caught). Now they do.
          const parsed = parsePointList(text(el, ':scope > PointList') ?? '');
          if (parsed.unreadable > 0) {
            const note = `Fin set “${noteField(nameOr(n, 'freeform'))}”: ${unreadableFinPoints(parsed.unreadable)}`;
            if (!notes.includes(note)) cautionNote(notes, 'I05.fin-points', note);
          }
          const outlineProblem = parsed.problem ?? validateFinOutline(parsed.pts, units);
          if (!outlineProblem) {
            n['points'] = parsed.pts;
          } else {
            // The default outline is WRITTEN, not implied (audit 2026-09-22).
            // Left with no points the node reached the kernel as a
            // FreeformFinSet with its own constructor outline — a 50 mm fin —
            // while the side view, the fin editor and every export drew
            // nothing, so the stability came from a fin the user could neither
            // see nor edit. The same outline, stated, flies the same numbers
            // and makes this note's "keeps a default outline" true on screen.
            n['points'] = KERNEL_DEFAULT_FIN_POINTS.map(([x, y]) => [x, y]);
            const note = `Fin set “${noteField(nameOr(n, 'freeform'))}”: its outline was not used — ${outlineProblem} The set keeps a default outline; redraw it in the fin editor.`;
            if (!notes.includes(note)) cautionNote(notes, 'I05.fin-outline', note);
          }
        }
        const tabLen = num(el, 'TabLength', 0);
        const tabDepth = num(el, 'TabDepth', 0);
        if (tabLen > 0 && tabDepth > 0) {
          n['tabLength'] = tabLen / LEN;
          n['tabHeight'] = tabDepth / LEN;
          n['tabOffset'] = num(el, 'TabOffset', 0) / LEN;
          n['tabOffsetMethod'] = 'top';
        }
        // Fin cant (radians — same convention the desktop exporter writes;
        // its importer drops this, so we're a step ahead of desktop parity).
        const cant = num(el, 'CantAngle', 0);
        if (cant !== 0) n['cant'] = cant;
        // Set rotation about the body axis (RockSim RadialAngle, radians).
        const finRot = radialAngle(el);
        if (finRot !== 0) n['rotation'] = finRot;
        // Desktop pins an AIRFOIL set's mass AND balance point to RockSim's own
        // computed numbers (FinSetHandler.java:299-309, via BaseHandler.setOverride
        // :186-195). RockSim's older dialect ignores the fin cross-section when it
        // weighs a fin while the kernel scales an airfoil's volume by 0.85
        // (FinSet.java:54, applied at :1722), so those sets import exactly 15 %
        // light: Mach2.rkt reads 19.905 g against the file's own 23.417 g. Newer
        // files carrying <UseConstThickness> model the section themselves and go the
        // other way — 2,4-D.rkt's two sets state 138.211 g and 519.951 g where this
        // app computes 277.390 g and 1060.069 g, 679 g of phantom fin mass on one
        // rocket. Either way the file's number is the one RockSim and desktop agree
        // on. Ruled ADOPT by Eric 2026-09-04; 271 sets across 195 of 939 designs.
        //
        // Desktop keys the skip on <UseKnownCG> alone; this keys it on whether
        // readCommon already set EITHER override, which is the same thing in
        // RockSim's own dialect and leaves the 2026-08-23a independent-flag ruling
        // intact. (0 of the 271 affected sets state a mass with the CG flag off.)
        //
        // TWO DELIBERATE DIVERGENCES, both refusals to copy a desktop bug: a
        // CalcMass of 0 is NOT pinned (desktop's field defaults to 0.0d and it
        // silently zeroes the set — 1 of the 271 would hit that), and a CalcCG of 0
        // leaves the CG computed rather than pinning it to the fin root.
        const calcMassG = num(el, 'CalcMass', 0);
        const calcCgMm = num(el, 'CalcCG', 0);
        if (n['crossSection'] === 'airfoil'
          && n['overrideMass'] === undefined && n['overrideCGX'] === undefined
          && calcMassG > 0) {
          n['overrideMass'] = calcMassG / MASS;
          if (calcCgMm > 0) n['overrideCGX'] = calcCgMm / LEN;
          airfoilPinned.add(n);
        }
        return n;
      }
      case 'LaunchLug': {
        const n = mk('launchlug');
        n['length'] = num(el, 'Len', 50) / LEN;
        const od = num(el, 'OD', 5);
        const id = num(el, 'ID', NaN);
        n['outerRadius'] = od / RAD;
        n['thickness'] = Number.isFinite(id) && id >= 0 ? wallFromDiameters(od, id) : 0.0004;
        // Where the lug sits around the body (RockSim RadialAngle, RADIANS —
        // same convention this file already reads for tube fins and pods).
        // Dropped until v0.103, which is why Level 3 Rocket's two lugs, stored
        // at -1.0472 rad (-60 deg), came in with no angle at all and were flown
        // at the kernel's default of 180 — 120 degrees from where the builder
        // put them, on the one line the rail needs clear. Desktop reads it:
        // rocksim/importt/LaunchLugHandler.java:76-78 calls
        // lug.setAngleOffset(Double.parseDouble(content)) with no conversion.
        // Written unconditionally, zero included: after v0.103 an absent key
        // and an explicit 0 mean the same thing everywhere (drawings, .ork
        // writer, kernel bridge), so there is nothing to protect by skipping it.
        const lugAngle = radialAngle(el, NaN);
        if (Number.isFinite(lugAngle)) n['angleOffset'] = lugAngle;
        return n;
      }
      case 'TubeFinSet': {
        const n = mk('tubefinset');
        n['finCount'] = integer(el, 'TubeCount', 6, nameOr(n, n.type));
        n['length'] = num(el, 'Len', 100) / LEN;
        n['outerRadius'] = num(el, 'OD', 24) / RAD;
        // Desktop sets the wall ONLY when <ID> is actually present
        // (TubeFinSetHandler.java:89-92); with no ID it leaves the kernel's
        // BodyTube.addChild inherit standing. We used to write OD/2 — a SOLID tube —
        // which was harmless only while the bridge threw the value away. Now that the
        // wall really reaches the kernel, an absent <ID> would fly a solid rod.
        // <ID>0</ID> IS meaningful and stays: RockSim writes a solid tube that way.
        const wall = tubeThickness(el);
        if (wall !== undefined) n['thickness'] = wall;
        const tubeRot = radialAngle(el);
        if (tubeRot !== 0) n['rotation'] = tubeRot;
        return n;
      }
      case 'Parachute': {
        const n = mk('parachute');
        // RKT-POLY-1: Dia spans the polygon's corners. Store the diameter of a
        // circle with the same area before comparing children or linking presets.
        const statedDiameter = num(el, 'Dia', NaN) / LEN;
        const sides = integer(el, 'SideCount', NaN, nameOr(n, 'Parachute'));
        const polygon = Number.isSafeInteger(sides) && sides >= 3;
        const diameter = Number.isFinite(statedDiameter) ? statedDiameter * polygonDiameterScale(sides) : 0.3;
        n['diameter'] = diameter;
        const hole = num(el, 'SpillHoleDia', 0) / LEN;
        if (hole > 0) n['spillHoleDiameter'] = hole;
        readRecoveryCount(el, n, 'ChuteCount', () =>
          (polygon || sides === 0) && statedDiameter > 0 && hole >= 0
            ? Math.PI * (diameter ** 2 - hole ** 2) / 4 : NaN);
        if (polygon && statedDiameter > 0) flagNote(notes, { kind: 'I03.polygon-canopy', tier: 'information',
          text: `“${noteField(nameOr(n, 'Parachute'))}”: the file gives this canopy ${sides} sides across ${noticeQuantity('length', statedDiameter, units)}. `
            + `RockSim uses the area of the polygon, so the app flies a round canopy of ${noticeQuantity('length', diameter, units)} with the same area.`,
        });
        // RockSim stores no packed size; desktop makes one up the moment <Dia>
        // is read (rktPackedChuteSize), and so does this — the kernel's own
        // 25 mm x 12.5 mm stays only where the file gives no diameter.
        if (Number.isFinite(statedDiameter)) {
          const packed = rktPackedChuteSize(parent, statedDiameter);
          n['packedRadius'] ??= packed;
          n['packedLength'] ??= packed;
        }
        const cd = num(el, 'DragCoefficient', NaN);
        if (cd === 0.75) autoRecoveryIds.add(n.id!);
        else if (Number.isFinite(cd) && cd >= 0) n['cd'] = cd;
        // Zero explicitly means no lines, not the kernel's six-line default
        // (audit 2026-10-11, S1b-5); absent/unreadable counts keep that default.
        const lines = integer(el, 'ShroudLineCount', NaN, nameOr(n, 'Parachute'));
        if (lines >= 0) n['lineCount'] = lines;
        const lineLength = num(el, 'ShroudLineLen', lines >= 0 ? 300 : NaN);
        if (Number.isFinite(lineLength)) n['lineLength'] = lineLength / LEN;
        readRecoveryMaterial(el, n, 'surface');
        // SHROUD LINES — their own material, in their own pair of tags, and
        // separate from the canopy's <Density>/<DensityType> that
        // readRecoveryMaterial just handled. Dropped until v0.113, so a chute
        // stating its line material was billed the kernel's DEFAULT line
        // density instead: rocksimTestRocket2.rkt's 16 lines × 1.35 m at
        // 0.00032972 are 7.1 g of line, and the default made them ~39 g —
        // +31.8 g of mass that is in no real rocket, on 15 of the 16 chutes in
        // the corpus.
        //
        // DESPITE THE TAG NAME, the value is kg/m, not kg/mm:
        // ROCKSIM_TO_OPENROCKET_LINE_DENSITY = 1 and desktop divides by it
        // (RockSimCommonConstants.java:116, ParachuteHandler.java:100-103).
        // The arithmetic agrees — kg/mm would make those 16 lines 7.1 kg.
        const lineDensity = num(el, 'ShroudLineMassPerMM', NaN);
        if (lineDensity < 0) rejectedRecoveryDensities.push({ node: n, density: lineDensity, kind: 'line', shroud: true });
        if (Number.isFinite(lineDensity) && lineDensity >= 0) {
          n['lineDensity'] = lineDensity;
          const lineMat = text(el, ':scope > ShroudLineMaterial');
          if (lineMat) n['lineMaterialName'] = lineMat;
        }
        return n;
      }
      case 'Streamer': {
        const n = mk('streamer');
        readRecoveryCount(el, n, 'StreamerCount', () => {
          const length = num(el, 'Len', NaN) / LEN;
          const width = num(el, 'Width', NaN) / LEN;
          return length > 0 && width > 0 ? length * width : NaN;
        });
        n['stripLength'] = num(el, 'Len', 500) / LEN;
        n['stripWidth'] = num(el, 'Width', 50) / LEN;
        // 0.75 is RockSim's "auto" default — keep our auto instead of pinning it.
        const cd = num(el, 'DragCoefficient', NaN);
        if (cd === 0.75) autoRecoveryIds.add(n.id!);
        else if (Number.isFinite(cd) && cd >= 0) n['cd'] = cd;
        readRecoveryMaterial(el, n, 'surface');
        return n;
      }
      case 'MassObject': {
        const isCord = num(el, 'TypeCode', 0) === 1;
        const n = mk(isCord ? 'shockcord' : 'masscomponent');
        if (!isCord) {
          const mark = readChargeFileMark(key => {
            const leaf = el.querySelector(`:scope > ${key}`);
            return leaf ? (leaf.children.length ? '' : leaf.textContent ?? '') : null;
          }, xmlRawText(el, `:scope > ${CHARGE_NOTE_MARK}`, undefined, true) ?? undefined,
          text(el, `:scope > ${CHARGE_TYPE_MARK}`) === 'deploymentcharge');
          if (mark) chargeMarks.set(n.id!, mark);
        }
        if (isCord) {
          n['cordLength'] = num(el, 'Len', 300) / LEN;
          readRecoveryMaterial(el, n, 'line');
          const statedCG = numOpt(n, 'overrideCGX');
          if (statedCG !== undefined) {
            cautionNote(notes, 'I18.cord-cg', `“${noteField(nameOr(n, n.type))}”: the file's CG override of ${noticeQuantity('length', statedCG, units)} from the front of the cord was dropped. The app uses the middle of the packed length, which can move the rocket's balance point. Check CG and stability before flying.`);
            delete n['overrideCGX'];
          }
          // THE WEIGHED MASS STAYS. The `delete n['overrideMass']` below used to
          // run for BOTH branches, under a comment claiming the file's
          // <KnownMass> had become the component's real mass — true only of the
          // non-cord branch, which assigns n['mass'] from it. This branch reads
          // no KnownMass at all: it takes a LINE DENSITY, and
          // readRecoveryMaterial returns with NONE when <Density> is missing, or when a
          // DensityType-0 cord states no <Thickness>. So a cord the builder
          // weighed (<UseKnownCG>1</UseKnownCG><KnownMass>25</KnownMass> beside
          // <Density>0</Density>) imported with its 25 g thrown away and nothing
          // in its place — it flew at the kernel's default line density, a real
          // CG shift in the recovery bay of a small model, and the unconditional
          // keptWithoutCGFlag.delete() below meant it was not even named in the
          // "kept without the CG flag" note. A node that no longer carries any
          // kept value still leaves that set.
          if (numOpt(n, 'overrideMass') === undefined) keptWithoutCGFlag.delete(n);
          return n;
        }
        n['mass'] = num(el, 'KnownMass', 0) / MASS;
        // RockSim's <Len> on a mass object is NOT geometry. RockSim treats a
        // mass object as a POINT at <Xb> and does not show a length in its own
        // UI — desktop says so at MassObjectHandler.java:29-39 — and all 28
        // TypeCode-0 objects across our 14-file corpus write <KnownCG> == <Xb>,
        // i.e. the point, whatever <Len> says. Taken at face value it breaks two
        // things: our kernel puts a MassObject's CG at length/2
        // (MassObject.java:230-231), and a Len can exceed the whole rocket
        // (Mach 3.rkt states 7620 mm inside a 1652 mm rocket), which then drives
        // the Length stat tile and the pitch inertia ((3r^2+L^2)/12).
        // Keep the raw value for export fidelity; simulate a body that fits
        // inside its parent; pin the CG on the point.
        const rawLen = num(el, 'Len', 20) / LEN;
        n['rocksimLen'] = rawLen;
        const length = massObjectLengthInParent(rawLen, parent);
        n['length'] = length;
        // The tree sanitizer applies this limit before the user sees the length.
        n['rocksimImportedLength'] = applyFieldLimit(fieldLimit('masscomponent', 'length')!, length);
        // Its KnownMass became this component's real mass one line above, so the
        // override readCommon set from the SAME element is a duplicate and would
        // count the mass twice. Nothing diverges from desktop here.
        delete n['overrideMass'];
        // overrideCGX is measured from the component's FORE end
        // (MassCalculation.java:463-464). LocationMode 0/1 map to TOP/ABSOLUTE,
        // whose fore end sits on the point, so the pin is 0 — which is exactly
        // what desktop does (MassObjectHandler.java:107). LocationMode 2 maps to
        // BOTTOM, which anchors the AFT end on the point, so the pin is the
        // component's own length. Desktop pins 0 there too and lands a full
        // length forward of the file's own <Station>; we deliberately do not
        // copy that. Measured on Mach 3.rkt, this reproduces all four of its
        // <Station> values (225.425 / 422.275 / 665.48 / 814.705 mm) to 0.01 mm.
        n['overrideCGX'] = n.position?.method === 'bottom' ? (n['length'] as number) : 0;
        pinnedMassObjects.add(n);
        keptWithoutCGFlag.delete(n);
        return n;
      }
      case 'ExternalPod': {
        // Desktop PodHandler semantics: single instance, FREE radius from
        // the parent centerline, RadialAngle in radians; a Detachable pod is
        // a strap-on booster (ParallelStage).
        const detachable = num(el, 'Detachable', 0) === 1;
        const n = mk(detachable ? 'parallelstage' : 'podset');
        n['instanceCount'] = 1;
        n['radiusMethod'] = 'free';
        n['radiusOffset'] = num(el, 'RadialLoc', 0) / LEN;
        const ra = radialAngle(el);
        if (ra !== 0) n['angleOffset'] = reducePi(ra);
        if (detachable) {
          n['angleMethod'] = 'relative';
          n['separationEvent'] = 'ejection';
          n['separationDelay'] = 0;
        }
        // RockSim allows the pod's chain both directly under the pod and
        // inside AttachedParts (desktop handles both) — collect from both, in
        // document order, then convert them ONE LEVEL DOWN: the pod's chain is
        // its children, so it counts against MAX_NESTING like attached parts.
        const chainEls = podChain(el);
        const chain: ComponentNode[] = [];
        oneLevelDown(chainEls.length > 0, () => {
          for (const sub of chainEls) {
            if (sub.tagName === 'SubAssembly') {
              flattenSubAssembly(sub, null, kid => chain.push(kid), 1, n);
              continue;
            }
            if (!attachable(sub, null, n)) continue;
            const kid = convertPart(sub, null);
            if (kid) chain.push(kid);
          }
        });
        n.children = chain;
        const podName = noteField(nameOr(n, 'Pod'));
        if (ambiguousPodFrame && reducePi(ra) !== 0 && hasPodAngles(chain)) {
          const choice = opts?.rktPodAngleFrame;
          podAngleFrame ??= typeof choice === 'function' ? choice() : choice ?? 'absolute';
          cautionNote(notes, 'I03.pod-angle-frame', `External pod “${podName}” has no recorded angle frame. `
            + (podAngleFrame === 'local'
              ? 'The app kept angles relative to the pod, as in older app exports.'
              : 'The app treated angles as relative to the rocket, as in standard RockSim files. Older app exports used angles relative to the pod.')
            + ' Check the fin and launch lug directions before flying.');
        }
        if (podAngleFrame !== 'local') relativePodAngles(chain, ra);
        notes.push(`External pod “${podName}” imported as ${detachable ? 'a strap-on booster (parallel stage)' : 'a pod set'}.`);
        return n;
      }
      default:
        // Includes RingTail: the desktop importer has no handler for it
        // either — parity.
        ignored.add(tag);
        return null;
    }
  };

  // Stage slots are TOP-DOWN: Stage3Parts is the sustainer.
  const slotNames = ['Stage3Parts', 'Stage2Parts', 'Stage1Parts'].slice(0, stageCount);
  const slots = slotNames.map(slot => Array.from(design.querySelector(`:scope > ${slot}`)?.children ?? []));
  const finTags = ['FinSet', 'CustomFinSet', 'TubeFinSet'];
  let preCount = stageCount;
  if (!countedLexically) {
    // Count retained parts and base extensions before making nodes. The XML
    // walk below also bounds fins that the converter will leave out.
    let retainedFins = 0;
    let extensions = 0;
    let canRegroup = false;
    const countPartsIn = (els: XmlElement[], parentType: string | null, depth: number,
      siblings: RktTubeSiblings = {}, chain = 1): void => {
      for (const el of els) {
        const tag = el.tagName;
        if (tag === 'SubAssembly') {
          if (chain <= MAX_NESTING) countPartsIn(attachedParts(el), parentType, depth, siblings, chain + 1);
          continue;
        }
        if (!PART_KIND[tag] || isRemovedPod(el) || !holdsPart(el, parentType)) continue;
        if (finTags.includes(tag)) { retainedFins++; continue; }
        preCount++;
        if (parentType === null && tag === 'NoseCone' && num(el, 'BaseExtensionLen', 0) / LEN > 1e-6) extensions++;
        if (tag === 'BodyTube') {
          const inside = parentType !== null || num(el, 'IsInsideTube', 0) === 1;
          const attached: RktTubeSiblings = {};
          const group = parentType === null ? siblings.host : siblings;
          if (inside && group) {
            if (rktSiblingTubePair(group, num(el, 'RadialLoc', 0) / LEN > 0)) canRegroup = true;
          } else if (parentType === null) {
            siblings.host = attached;
          }
          if (depth < MAX_NESTING) countPartsIn(attachedParts(el), inside ? 'innertube' : 'bodytube', depth + 1, attached);
          continue;
        }
        if (depth >= MAX_NESTING) continue;
        if (tag === 'ExternalPod') countPartsIn(podChain(el), null, depth + 1);
        else if (tag === 'NoseCone' || tag === 'Transition') countPartsIn(attachedParts(el), tag.toLowerCase(), depth + 1);
      }
    };
    slots.forEach(els => countPartsIn(els, null, 1));
    // Regrouping can reduce the part count before extensions are inserted.
    refusePartCount(preCount + retainedFins + (canRegroup ? 0 : extensions));
  }
  let fileFins = 0;
  const attachedFinDetails = { count: 0, entries: [] as string[] };
  for (const slotParts of slots) {
    // Tier 2 fin-attached pod note: disclose even under a fin/host that is
    // itself left out. Keep desktop-parity trees; moving a pod is Eric's row 92.
    const fins = new Map(finTags.map(tag => [tag, [] as XmlElement[]]));
    const pending = slotParts.slice().reverse().map(el => ({ el, inFin: false }));
    while (pending.length) {
      const { el, inFin } = pending.pop()!;
      if (omitRemovedPod(el)) continue;
      const group = fins.get(el.tagName);
      if (group) {
        refusePartCount(preCount + ++fileFins);
        if (!inFin) group.push(el);
      }
      for (const child of Array.from(el.children).reverse()) pending.push({ el: child, inFin: inFin || !!group });
    }
    for (const group of fins.values()) {
      for (const fin of group) {
        const parts = Array.from(fin.children).filter(c => c.tagName === 'AttachedParts')
          .flatMap(wrap => Array.from(wrap.children)).filter(part => !omitRemovedPod(part));
        if (!parts.length) continue;
        // Claude D5: retain examples for at most five fin sets, but still
        // scan descendants for removed pods and their mount serials.
        const sampleFin = attachedFinDetails.entries.length < NOTE_NAME_LIMIT;
        const names: string[] = [];
        let truncated = false;
        for (let at = 0; at < parts.length; at++) {
          if (at >= 256) { truncated = true; break; }
          const part = parts[at]!;
          if (sampleFin && names.length < NOTE_NAME_LIMIT) {
            const word = PART_KIND[part.tagName]?.word ?? (part.tagName === 'SubAssembly' ? 'sub-assembly' : noteField(part.tagName, 80));
            const partName = text(part, ':scope > Name');
            names.push(named(word, partName));
          }
          for (const c of Array.from(part.children)) {
            if (c.tagName === 'AttachedParts') for (const attached of Array.from(c.children)) {
              if (!omitRemovedPod(attached)) parts.push(attached);
            }
            else if (part.tagName === 'ExternalPod' && !POD_FIELDS.has(c.tagName) && !omitRemovedPod(c)) parts.push(c);
          }
        }
        recordSample(attachedFinDetails, () => `${named(PART_KIND[fin.tagName]?.word ?? 'fin set', text(fin, ':scope > Name'))}: ${names.join('; ')}`
          + (parts.length > names.length ? `; and ${truncated ? 'at least ' : ''}${parts.length - names.length} more parts` : ''));
      }
    }
  }
  const components: ComponentNode[] = slots.map((slotParts, i) => {
    const stage: ComponentNode = { type: 'stage', id: freshId(), name: stageName(i), children: [] };
    stageBeingRead = stage.name ?? '';
    for (const el of slotParts) {
      if (el.tagName === 'SubAssembly') {
        flattenSubAssembly(el, null, (n) => stage.children!.push(n));
        continue;
      }
      if (!attachable(el, null)) continue;
      const node = convertPart(el, null);
      if (node) stage.children!.push(node);
    }
    return stage;
  });
  if (attachedFinDetails.count) {
    const { count, entries } = attachedFinDetails;
    const omitted = count - entries.length;
    const more = omitted > 0 ? ` and ${omitted} more fin set${omitted === 1 ? '' : 's'}` : '';
    cautionNote(notes, 'I03.fin-attached', `Left out the parts attached to ${count === 1 ? '' : `${count} fin sets: `}`
      + entries.join('; ') + more
      + '. The app, like desktop OR, leaves out every part attached to a fin set.');
  }

  let retainedFins = 0;
  const retained = [...components];
  while (retained.length) {
    const node = retained.pop()!;
    if (['trapezoidfinset', 'ellipticalfinset', 'freeformfinset', 'tubefinset'].includes(node.type)) retainedFins++;
    for (const child of node.children ?? []) retained.push(child);
  }
  refusePartCount(countParts(components) + fileFins - retainedFins);

  // Refuse before tube grouping and fin de-collision can do quadratic work
  // (audit 2026-10-11, S1b-3). Count the file's parts, even if merging could
  // shrink them; the final check also covers synthesised base extensions.
  refuseTooManyParts(components);

  // A TUBE MARKED INSIDE, LISTED IN A STAGE (batch 6). A <BodyTube> with
  // <IsInsideTube>1 directly in a stage, or in a stage-level sub-assembly, was
  // read as an inner tube and left in the stage, which cannot hold one, so the
  // build threw (semroc_sls_lil_hustler.rkt: its motor mount, at an absolute
  // station inside the aft body tube). Desktop's reader ignores the flag there
  // and adds the tube to the outside of the rocket as one more body tube, which
  // makes the rocket longer than it is; this one puts it inside the nearest
  // body tube in front of it, keeping its source station, and says so. With no body tube
  // in front of it, it is a body tube, as desktop reads it (its attached parts
  // were already held to an inner tube's rules, so a fin there was left out).
  const placeChainInnerTubes = (chain: ComponentNode[]): void => {
    // Resolve no-host fallbacks first: they become real outer chain members.
    // Hosted inner tubes contribute no length to the source stage/pod frame.
    let priorBody = false;
    for (const n of chain) {
      if (chainInside.has(n) && !priorBody) {
        n.type = 'bodytube';
        radialByNode.delete(n);
      }
      if (n.type === 'bodytube') priorBody = true;
    }
    const starts = new Map<ComponentNode, number>();
    let chainLength = 0;
    for (const n of chain) {
      starts.set(n, chainLength);
      if (['nosecone', 'bodytube', 'transition'].includes(n.type)) {
        chainLength += axialLength(n);
        // The later chain pass inserts this cylinder ahead of the next host.
        // Shoulders overlap the next part; they do not advance the chain.
        if (n.type === 'nosecone') chainLength += nnum(n, PENDING_BASE_EXT, 0);
      }
    }
    for (let i = 0; i < chain.length; i++) {
      const n = chain[i]!;
      if (!chainInside.has(n) || n.type === 'bodytube') continue;
      const host = chain.slice(0, i).reverse().find((c) => c.type === 'bodytube');
      if (!host) continue;
      const pos = positionOf(n);
      const hostStart = starts.get(host)!;
      // Mode 0 is relative to the source parent's front; mode 2 to its aft.
      // Absolute positions already use the whole rocket frame and stay intact.
      if (pos.method === 'top') n.position = { ...pos, offset: pos.offset - hostStart };
      else if (pos.method === 'bottom') n.position = { ...pos, offset: pos.offset + chainLength - hostStart - axialLength(host) };
      chain.splice(i--, 1);
      (host.children ??= []).push(n);
      notes.push(chargedNote(`The file marks the tube “${noteField(nameOr(n, 'unnamed'))}” as inside the rocket but lists it among the `
        + `stage’s outer parts, which cannot hold it; the app put it inside the body tube in front of it, `
        + `“${shortNoteName(nameOr(host, 'unnamed'))}”, at the position the file gives it. Desktop OR adds it to the outside of the `
        + 'rocket as another body tube.'));
    }
  };
  const placeInPods = (nodes: ComponentNode[] | undefined): void => {
    for (const n of nodes ?? []) {
      if (n.type === 'podset' || n.type === 'parallelstage') placeChainInnerTubes(n.children ??= []);
      placeInPods(n.children);
    }
  };
  for (const stage of components) { placeChainInnerTubes(stage.children!); placeInPods(stage.children); }

  if (components.every((s) => (s.children ?? []).length === 0)) {
    throw new Error('No supported components found in this RockSim design.');
  }

  // ---- Cluster reconstruction ----
  // RockSim files carry a cluster as N separate inner tubes at radial
  // positions. Regroup identical siblings whose offsets fit one of the
  // kernel's cluster patterns into ONE tagged cluster tube (motor serials of
  // the dropped twins re-point at the kept tube). Tubes that fit no pattern,
  // or carry different motors, stay separate — and every tube that stays on
  // its own keeps its place off the axis (radialPosition / radialDirection,
  // below the reconstruction).
  //
  // THE PATTERN IS FITTED ABOUT THE TUBES' OWN CENTRE, not the rocket's axis
  // (seam review of audit 2026-09-22). Every kernel pattern is centred on the
  // tube's axis, and the kernel then sets the whole cluster off the rocket's
  // by the tube's radialPosition along its radialDirection
  // (InnerTube.getClusterPoints), which the .rkt writer has written since the
  // same audit. Fitted about the rocket's axis, such a cluster matched nothing
  // and came back as N separate tubes: a 3-ring 6 mm off the axis reopened as
  // three mounts carrying one motor between them. The offset found is handed
  // back as the tube's own radialPosition / radialDirection; one under 10 µm is
  // RockSim's rounding of a centred cluster, not a placement, and is dropped.
  const matchCluster = (
    pts: { y: number; z: number }[], tubeR: number,
  ): { pattern: string; scale: number; rotation: number; offset: { y: number; z: number } } | null => {
    if (!(tubeR > 0)) return null;
    const eps = 1e-6;
    const cy = pts.reduce((a, q) => a + q.y, 0) / pts.length;
    const cz = pts.reduce((a, q) => a + q.z, 0) / pts.length;
    const centred = Math.hypot(cy, cz) < 1e-5;
    const offset = centred ? { y: 0, z: 0 } : { y: cy, z: cz };
    const p = pts.map((q) => ({ x: q.y - offset.y, y: q.z - offset.z }));
    for (const [pattern, flat] of Object.entries(CLUSTER_POINTS)) {
      if (pattern === 'single' || flat.length / 2 !== p.length) continue;
      const u: { x: number; y: number }[] = [];
      for (let i = 0; i < flat.length; i += 2) u.push({ x: flat[i]!, y: flat[i + 1]! });
      const uNZ = u.filter((q) => Math.hypot(q.x, q.y) > eps);
      const pNZ = p.filter((q) => Math.hypot(q.x, q.y) > eps);
      if (uNZ.length !== pNZ.length || uNZ.length === 0) continue;
      const su = uNZ.reduce((s, q) => s + Math.hypot(q.x, q.y), 0) / uNZ.length;
      const sp = pNZ.reduce((s, q) => s + Math.hypot(q.x, q.y), 0) / pNZ.length;
      const sep = sp / su;
      if (!(sep > 0)) continue;
      const tol = Math.max(0.15 * sep, 1e-4);
      const u0 = uNZ[0]!;
      for (const cand of pNZ) {
        if (Math.abs(Math.hypot(cand.x, cand.y) - Math.hypot(u0.x, u0.y) * sep) > tol) continue;
        const phi = Math.atan2(cand.y, cand.x) - Math.atan2(u0.y, u0.x);
        const cos = Math.cos(phi);
        const sin = Math.sin(phi);
        const used = new Set<number>();
        let ok = true;
        for (const q of u) {
          const tx = (q.x * cos - q.y * sin) * sep;
          const ty = (q.x * sin + q.y * cos) * sep;
          const idx = p.findIndex((pp, i) => !used.has(i) && Math.hypot(pp.x - tx, pp.y - ty) <= tol);
          if (idx < 0) { ok = false; break; }
          used.add(idx);
        }
        if (ok) {
          // The tubes sit at the unit pattern turned by +phi; the kernel turns
          // a pattern by MINUS its clusterRotation (cluster.ts clusterOffsets,
          // audit 2026-09-22), so the rotation that puts them back where the
          // file has them is −phi. +phi matched the old +rotation drawing and
          // round-tripped our own exports, but gave a real RockSim cluster a
          // rotation the kernel and desktop turn the other way.
          const rot = Math.atan2(Math.sin(-phi), Math.cos(-phi)); // normalize (−π, π]
          const scale = sep / (2 * tubeR);
          return scale <= fieldLimit('innertube', 'clusterScale')!.hmax!
            ? { pattern, scale, rotation: rot, offset } : null;
        }
      }
    }
    return null;
  };
  // The file's stored simulations — read here for the tubes' loadouts, and
  // again below, once the tubes are regrouped, for the configurations.
  const rawSimEls = Array.from(doc.querySelectorAll('SimulationResults'));
  // Bound raw work before identical simulations fold into configurations.
  if (rawSimEls.length > MAX_RKT_SIMULATION_RECORDS) {
    throw new Error(`This file contains ${rawSimEls.length.toLocaleString('en-US')} simulations, past the ${MAX_RKT_SIMULATION_RECORDS.toLocaleString('en-US')} the app will open. Remove simulations in RockSim and save it again. Desktop OR has no such limit.`);
  }
  const rawEngineSets = Array.from(doc.querySelectorAll('EngineSet'));
  if (rawEngineSets.length > MAX_RKT_SIMULATION_RECORDS) {
    throw new Error(`This file's simulations list ${rawEngineSets.length.toLocaleString('en-US')} motor loadouts, past the ${MAX_RKT_SIMULATION_RECORDS.toLocaleString('en-US')} the app will open. Remove simulations in RockSim and save it again. Desktop OR has no such limit.`);
  }
  const motorAssignments = opts?.motorAssignments;
  const engineOrdinals = motorAssignments && new Map(rawEngineSets.map((el, ordinal) => [el, ordinal]));
  // Nested records overlap their subtree scans even below the raw count caps.
  // Refuse them before any per-simulation or per-loadout queries.
  if (rawSimEls.some(s => s.parentElement?.closest('SimulationResults'))) {
    throw new Error('This RockSim file contains nested simulations, which the app cannot open. Open it in RockSim and save it again.');
  }
  if (rawEngineSets.some(e => e.parentElement?.closest('EngineSet'))) {
    throw new Error('This RockSim file contains nested motor loadouts, which the app cannot open. Open it in RockSim and save it again.');
  }
  // Keep direct-root, design-level and legacy records, but ignore unknown wrappers.
  // The raw caps above also count loose/ignored records before any subtree reads.
  const recordRoots = new Set([doc.documentElement, design]);
  const recordOwner = (el: XmlElement | null): boolean => !!el && (recordRoots.has(el)
    || (el.tagName === 'SimulationResultsList' && recordRoots.has(el.parentElement!)));
  const simEls = rawSimEls.filter(s => recordOwner(s.parentElement));
  const simulations = new Set(simEls);
  // readCommon runs before motorMount is set. Index only eligible mounts once
  // conversion is complete, so a ring sharing a serial cannot hide a mount.
  for (const node of mountsIn(components)) {
    const el = elementByNode.get(node);
    if (!el) continue;
    const serial = routingSerial(el, 'SerialNo');
    if (!serial) continue;
    if (mountSerialToNode.has(serial)) duplicateMountSerials.add(serial);
    mountSerialToNode.set(serial, node);
  }
  const eligibleEngineSets = rawEngineSets.filter(e => {
    const parent = e.parentElement;
    if (!parent) return false;
    if (recordOwner(parent) || simulations.has(parent)) return true;
    return /^Stage[123]Engines$/.test(parent.tagName)
      && (recordOwner(parent.parentElement) || simulations.has(parent.parentElement!));
  });
  // Stored totals describe the original run, including motors on pods removed
  // since it flew. Keep those sets as evidence, even though they cannot be loaded.
  const eligibleSets = new Set(eligibleEngineSets);
  const rawSimulationSets = new Map(simEls.map(s => [s, Array.from(s.querySelectorAll('EngineSet')).filter(e => eligibleSets.has(e))]));
  const removedMotorNotes = new Set<string>();
  const allEngineSets = eligibleEngineSets.filter(e => {
    const serial = routingSerial(e, 'MountSerialNo');
    // A serial also used by a surviving mount remains subject to the usual
    // mount/duplicate checks; it cannot identify an omitted assignment.
    if (!serial || mountSerialToNode.has(serial) || !removedMountPods.has(serial)) return true;
    const code = text(e, ':scope > EngineCode');
    if (code) {
      const note = chargedNote(`Motor “${noteField(code)}” assigned to mount serial “${noteField(serial)}” in removed pod “${shortNoteName(removedMountPods.get(serial)!)}” is omitted; it is not loaded onto a surviving mount.`);
      if (!removedMotorNotes.has(note)) {
        removedMotorNotes.add(note);
        // Claude D5: only the first five distinct assignments are shown.
        if (removedMotorNotes.size <= NOTE_NAME_LIMIT) notes.push(note);
      }
    }
    return false;
  });
  const moreRemovedMotors = removedMotorNotes.size - NOTE_NAME_LIMIT;
  if (moreRemovedMotors > 0) notes.push(chargedNote(`${moreRemovedMotors} more ${moreRemovedMotors === 1 ? 'motor on a removed pod was' : 'motors on removed pods were'} left out.`));
  const acceptedSets = new Set(allEngineSets);
  const simulationSets = new Map([...rawSimulationSets].map(([s, sets]) => [s, sets.filter(e => acceptedSets.has(e))]));
  const motorIndex = resolvedRocksimMotorIndex(doc, design, rawSimulationSets);
  const designRecoveryNotes: string[] = [];
  const designRecoveryDiagnostics = newDeploymentNotes();
  const recoverySerial = (el: XmlElement) => routingSerial(el, 'PartSerialNo');
  const designRecovery = readDeploymentEvents(design, recoverySerialToNode, designRecoveryNotes, num, units, recoverySerial, 'The rocket design', duplicateRecoverySerials, recoveryNoteName, chargeNote, designRecoveryDiagnostics);
  const simulationRecoveryNotes = simEls.map(() => [] as string[]);
  const simulationDevices: Pick<RktDeploymentNotes, 'pro' | 'unknown'>[] = [];
  const simulationRecovery = simEls.map((el, i) => {
    const diagnostics = newDeploymentNotes();
    simulationDevices.push({ pro: diagnostics.pro, unknown: diagnostics.unknown });
    return readDeploymentEvents(el, recoverySerialToNode, simulationRecoveryNotes[i]!, num, units, recoverySerial,
      `Simulation ${i + 1}`, duplicateRecoverySerials, recoveryNoteName, chargeNote, diagnostics);
  });
  const originalSerial = new Map([...recoverySerialToNode].map(([serial, node]) => [node, serial]));
  const deploymentFor = (node: ComponentNode, simulation?: Map<string, RktTrigger>): DeploymentTuple => {
    const serial = originalSerial.get(node) ?? '';
    const trigger = simulation?.get(serial) ?? designRecovery.get(serial);
    return { deployEvent: trigger?.deployEvent ?? 'ejection',
      deployAltitude: trigger?.deployAltitude ?? 200, deployDelay: trigger?.deployDelay ?? 0 };
  };
  // Dec26:S1b-g1: a simulation only contributes entries that differ from the design.
  const recoveryByNode = new Map<ComponentNode, [number, DeploymentTuple][]>();
  const recoveryChanges = simulationRecovery.map((triggers, i) => {
    const changes = new Map<ComponentNode, DeploymentTuple>();
    for (const serial of triggers.keys()) {
      const node = recoverySerialToNode.get(serial)!;
      if (originalSerial.get(node) !== serial) continue;
      const changed = sparsify(deploymentFor(node), deploymentFor(node, triggers));
      if (!changed) continue;
      changes.set(node, changed);
      const rows = recoveryByNode.get(node);
      if (rows) rows.push([i, changed]);
      else recoveryByNode.set(node, [[i, changed]]);
    }
    return changes;
  });
  /** An engine set's stage in `components`: Stage3Engines → 0 (the sustainer), Stage2Engines → 1, Stage1Engines → 2. */
  const stageOfSet = (engineSet: XmlElement): number => {
    const slotMatch = engineSet.parentElement?.tagName.match(/^Stage(\d)Engines$/);
    return slotMatch ? 3 - Number(slotMatch[1]) : 0;
  };
  /** The motor mount an engine set's MountSerialNo names, when it names one. */
  const namedMount = (engineSet: XmlElement): ComponentNode | undefined => {
    const serial = routingSerial(engineSet, 'MountSerialNo');
    const node = serial && !duplicateMountSerials.has(serial) ? mountSerialToNode.get(serial) : undefined;
    return node?.['motorMount'] === true ? node : undefined;
  };
  /** The first mount of an engine set's stage: where readEngineSet sends a set nothing else places. */
  const stageFallbackMount = (engineSet: XmlElement): ComponentNode | undefined =>
    mountsIn(components[stageOfSet(engineSet)]?.children ?? [])[0];
  // Count BEFORE regrouping real tubes into clusters. Refuse a configuration
  // iff, in any stage, at least one motor-bearing EngineSet names no surviving
  // mount AND its motor-bearing sets outnumber that stage's real mounts. Each
  // set declares one motor (not one cluster); the old fallback would overwrite
  // a motor or drop it altogether. One stale set and one mount stays valid,
  // as do the existing repairs that distribute sets across enough real tubes.
  // This records only counts; session-local component ids never leave the parse.
  const missingMotorCounts = new Map<XmlElement, number>();
  const looseSets = allEngineSets.filter(e => !e.closest('SimulationResults'));
  for (const sets of [looseSets, ...simulationSets.values()]) {
    const bearing = sets.filter(e => !!text(e, ':scope > EngineCode'));
    const bearingByStage = new Map<number, number>();
    for (const e of bearing) {
      const stage = stageOfSet(e);
      bearingByStage.set(stage, (bearingByStage.get(stage) ?? 0) + 1);
    }
    const overflow = bearing.some(e => {
      const stage = stageOfSet(e);
      return !namedMount(e) && (bearingByStage.get(stage) ?? 0)
        > mountsIn(components[stage]?.children ?? []).length;
    });
    if (overflow) {
      const missing = bearing.filter(e => !namedMount(e)).length;
      for (const e of sets) missingMotorCounts.set(e, missing);
    }
  }
  /**
   * Engine sets that fly on another mount than their MountSerialNo names, for
   * readEngineSet: a set whose serial names no motor mount (placeEngineSets),
   * and the stale-serial repair in `groupLoadouts`.
   */
  const movedSets = new Map<XmlElement, ComponentNode>();
  const unmatchedPlacements: { mounts: ComponentNode[]; occupied: Set<ComponentNode>; sets: XmlElement[] }[] = [];
  const mountsByStage = components.map(stage => mountsIn(stage.children ?? []));
  /**
   * Per loadout, its engine sets and the tube each flies on, before
   * any regrouping. RockSim flies EVERY engine set as a motor, and real files
   * name mounts that do not exist — older ones write −1, others keep a deleted
   * tube's serial. Such a set takes the first mount of its stage that no set of
   * the same simulation names, in document order (the first mount when all are
   * named). EclipseB_38mmMAC-8.rkt: two H73Js on −1 in each of 13 simulations,
   * two tubes that stay apart (different overhangs) — RockSim flew both
   * (403 m); counted nowhere, both landed on the first tube and the rocket flew
   * on one (129 m). LOC Saturn V 5x54.rkt: ONE J motor per simulation on serial
   * 255, five tubes — RockSim flew one (557 m); merged into a cluster, v0.143
   * flew five (1,562 m). Found by the v0.144 corpus.
   */
  const placeEngineSets = (group: readonly XmlElement[]) => {
    const sets = group.filter(el => !!text(el, ':scope > EngineCode'));
    // Refused assignments cannot establish different loadouts on real tubes.
    if (sets.some(el => duplicateMountSerials.has(routingSerial(el, 'MountSerialNo') ?? ''))) return [];
    const occupied = new Set(sets.map(namedMount).filter((n): n is ComponentNode => n !== undefined));
    const taken = new Set(occupied);
    const unmatchedByStage = new Map<number, XmlElement[]>();
    const assignments = sets.flatMap((el) => {
      const named = namedMount(el);
      if (named) return [{ el, node: named }];
      const stage = stageOfSet(el);
      const mounts = mountsByStage[stage] ?? [];
      const node = mounts.find((m) => !taken.has(m)) ?? mounts[0];
      if (!node) return [];
      taken.add(node);
      const unmatched = unmatchedByStage.get(stage) ?? [];
      unmatched.push(el);
      unmatchedByStage.set(stage, unmatched);
      movedSets.set(el, node);
      return [{ el, node }];
    });
    for (const [stage, unmatched] of unmatchedByStage) {
      unmatchedPlacements.push({ mounts: mountsByStage[stage]!, occupied, sets: unmatched });
    }
    return assignments;
  };
  const simSets = simEls.map(sim => placeEngineSets(simulationSets.get(sim)!));
  // Keep the effective loadout indexed by node. Cluster repair changes the
  // destination, while groupLoadouts still needs each set's original node.
  const simulationBySet = new Map<XmlElement, { simulation: number; order: number; assignment: { node: ComponentNode } }>();
  const loadsByNode = new Map<ComponentNode, Map<number, Set<XmlElement>>>();
  const loadsOn = (node: ComponentNode, simulation: number) => {
    let bySimulation = loadsByNode.get(node);
    if (!bySimulation) loadsByNode.set(node, bySimulation = new Map());
    let loads = bySimulation.get(simulation);
    if (!loads) bySimulation.set(simulation, loads = new Set());
    return loads;
  };
  simSets.forEach((sets, i) => {
    for (const [order, assignment] of sets.entries()) {
      const { el, node } = assignment;
      simulationBySet.set(el, { simulation: i, order, assignment });
      loadsOn(movedSets.get(el) ?? node, i).add(el);
    }
  });
  const moveIndexedSet = (el: XmlElement, from: ComponentNode, to: ComponentNode) => {
    const simulation = simulationBySet.get(el)?.simulation;
    if (simulation === undefined || from === to) return;
    loadsOn(from, simulation).delete(el);
    loadsOn(to, simulation).add(el);
  };
  const repairSet = (el: XmlElement, to: ComponentNode) => {
    const from = movedSets.get(el) ?? simulationBySet.get(el)?.assignment.node;
    if (from) moveIndexedSet(el, from, to);
    movedSets.set(el, to);
  };
  const looseByMount = new Map<ComponentNode, XmlElement[]>();
  // Each surviving node accounts for this many source copies after regrouping.
  const mountCopiesRead = new Map<ComponentNode, number>();
  for (const { el, node } of placeEngineSets(looseSets)) {
    const sets = looseByMount.get(node) ?? [];
    sets.push(el);
    looseByMount.set(node, sets);
  }
  const delaysBySet = new WeakMap<XmlElement, { ejection: number | 'legacy'; ignition: number }>();
  const engineDelays = (el: XmlElement) => {
    let delays = delaysBySet.get(el);
    if (!delays) {
      const ejection = readNumberField<number | 'legacy'>(el, 'EjectionDelay', NaN, rktEjectionDelay);
      delays = { ejection, ignition: num(el, 'IgnitionDelay', NaN) };
      delaysBySet.set(el, delays);
    }
    return delays;
  };
  /** Keep absent ignition distinct from a stated zero when comparing assignments. */
  const engineLoadout = (el: XmlElement) => {
    const { ejection, ignition } = engineDelays(el);
    const ignitionKey = Number.isFinite(ignition) ? ignition : (text(el, ':scope > IgnitionDelay') ?? '').trim().toLowerCase();
    // S1b-2: keep field boundaries when a name contains a pipe.
    return [text(el, ':scope > EngineCode') ?? '', text(el, ':scope > EngineMfg') ?? '', String(ejection), String(ignitionKey)];
  };
  const setKey = (el: XmlElement): string => comparisonJson(engineLoadout(el));
  /**
   * How every simulation loads a group of identical tubes, and whether any two
   * of them differ. Tubes are merged into one cluster only when EVERY
   * simulation loads them alike.
   *
   * IDENTICAL TUBES ARE NOT IDENTICAL MOUNTS (seam review of audit 2026-09-22).
   * The regrouping looked at size and place alone, and the merged tube then
   * took ONE engine set per simulation, the last: 8 in Goblin 4 x 75mm.rkt's
   * simulation 90 (M2050X on two tubes, L1170FJ on the other two) opened as
   * L1170FJ × 4; Cluster Duck.rkt's alternating C6 and C6Q as C6Q × 6. Engine
   * sets outside any simulation — this app's own export before that audit,
   * which wrote one set for a whole cluster — can still merge. Preserve
   * distinct loose motor assignments when a stale serial was placed here.
   *
   * A tube holds one motor, so a simulation that names ONE tube in two of its
   * engine sets has a stale serial — 65 simulations in 13 corpus files, most
   * of them Public Missiles', do (EclipseB_38mmRedlineEllis.rkt: H148R at 30 s
   * and at 0 s, both on serial 22, with its twin tube carrying none). Within
   * a group the extra sets go, in file order, to the group's tubes that carry
   * none in that simulation: merged, the pair used to fly as two of the last;
   * apart, un-repaired, it would fly one.
   */
  const looseOccupancyDiffers = (g: ComponentNode[]): boolean => {
    const loose = g.flatMap(node => looseByMount.get(node) ?? []);
    if (loose.length < 2) return false; // The old writer used one record for a full cluster.
    // Mixed named records on a mergeable cluster still reach the usual refusal.
    if (new Set(loose.map(setKey)).size > 1) return loose.some(el => movedSets.has(el));
    // Identical records can fill every copy even if their serials repeat.
    // A partial group stays separate. The duplicate check still refuses excess sets.
    const copies = g.reduce((sum, node) => sum + (mountCopiesRead.get(node) ?? 1), 0);
    return loose.length < copies;
  };
  // Called only after the candidate subtrees have been found structurally equal.
  const looseDescendantsDiffer = (g: ComponentNode[]): boolean => g[0]!.children?.some((_, i) => {
    const children = g.map(node => node.children![i]!);
    return looseOccupancyDiffers(children) || looseDescendantsDiffer(children);
  }) ?? false;
  const groupLoadouts = (g: ComponentNode[]): { differ: boolean; moves: Map<XmlElement, ComponentNode> } => {
    const moves = new Map<XmlElement, ComponentNode>();
    const members = new Set(g);
    let differ = looseOccupancyDiffers(g);
    for (const sets of simSets) {
      const on = new Map<ComponentNode, XmlElement[]>();
      for (const { el, node } of sets) {
        if (!members.has(node)) continue;
        const list = on.get(node);
        if (list) list.push(el);
        else on.set(node, [el]);
      }
      if (on.size === 0) continue;
      const empty = g.filter((t) => !on.has(t));
      for (const t of g) {
        const list = on.get(t);
        if (!list) continue;
        while (list.length > 1 && empty.length > 0) {
          const el = list.splice(1, 1)[0]!;
          const to = empty.shift()!;
          on.set(to, [el]);
          moves.set(el, to);
        }
      }
      if (new Set(g.map((t) => joinComparison(on.get(t)?.map(setKey).sort() ?? [], '\n'))).size > 1) differ = true;
    }
    return { differ, moves };
  };
  // Child order defines the descendant-reference pairing; generated IDs and
  // names do not affect physical equivalence.
  const presetByNode = new Map(pendingLinks.map(link => [link.node, link]));
  const presetKey = (node: ComponentNode) => {
    const link = presetByNode.get(node);
    return link ? [link.manufacturer, link.partNo] : null;
  };
  let resolveTubePreset: ReturnType<typeof createPresetLinkResolver> | undefined;
  const tubePresetKey = (node: ComponentNode) => {
    const link = presetByNode.get(node);
    if (!link) return null;
    if (opts?.presets?.length) {
      resolveTubePreset ??= createPresetLinkResolver(opts.presets);
      const preset = resolveTubePreset(link)?.preset;
      if (preset) return preset;
    }
    return comparisonJson([link.manufacturer, link.partNo]);
  };
  const referencedSerials = new Set(Array.from(chargeMarks.values(), mark => mark.device));
  const markedRecoverySerials = new Map([...recoverySerialToNode]
    .filter(([serial]) => referencedSerials.has(serial)).map(([serial, node]) => [node, serial]));
  // Dec26:S1b-g1: charge one node at a time before visiting its descendants.
  // Preorder plus the child count preserves child order and tree boundaries.
  const appendSubtreeKey = (node: ComponentNode, lines: string[]): void => {
    chargeComparison(1);
    const fields = Object.fromEntries(Object.entries(node)
      .filter(([key]) => !['id', 'name', 'children'].includes(key))
      .sort(([a], [b]) => a.localeCompare(b)));
    const recovery = node.type === 'parachute' || node.type === 'streamer'
      ? [deploymentFor(node), recoveryByNode.get(node) ?? []] : [];
    const loads: [number, string[]][] = [];
    for (const [i, sets] of loadsByNode.get(node) ?? []) {
      if (sets.size === 0) continue;
      chargeComparison(1 + sets.size);
      loads.push([i, [...sets].sort((a, b) => simulationBySet.get(a)!.order - simulationBySet.get(b)!.order).map(setKey).sort()]);
    }
    loads.sort(([a], [b]) => a - b);
    const children = node.children ?? [];
    lines.push(comparisonJson([fields, radialByNode.get(node) ?? null, recovery, recoveryCounts.get(node) ?? 1,
      loads, presetKey(node), children.length,
      ...(chargeMarks.size ? [chargeMarks.get(node.id ?? ''), markedRecoverySerials.get(node)] : [])]));
    for (const child of children) appendSubtreeKey(child, lines);
  };
  const mergedParts = new Map<ComponentNode, ComponentNode>();
  const remapSubtree = (from: ComponentNode, to: ComponentNode): void => {
    // S1b-b8 and S1b-g10: these file facts are independent of the fields the device flies.
    if (from.id && to.id && autoRecoveryIds.has(from.id)) autoRecoveryIds.add(to.id);
    mergedParts.set(from, to);
    mountCopiesRead.set(to, (mountCopiesRead.get(to) ?? 1) + (mountCopiesRead.get(from) ?? 1));
    for (const [serial, node] of mountSerialToNode) if (node === from) mountSerialToNode.set(serial, to);
    for (const sets of simSets) for (const set of sets) if (set.node === from) {
      if (!movedSets.has(set.el)) moveIndexedSet(set.el, from, to);
      set.node = to;
    }
    for (const [el, node] of movedSets) if (node === from) repairSet(el, to);
    const loose = looseByMount.get(from);
    if (loose) {
      looseByMount.set(to, [...looseByMount.get(to) ?? [], ...loose]);
      looseByMount.delete(from);
    }
    (from.children ?? []).forEach((child, i) => remapSubtree(child, to.children![i]!));
  };
  /** The kept tube of each merged cluster: its own RadialLoc is one copy's, not the cluster's place. */
  const mergedKeep = new Set<ComponentNode>();
  const reconstructClusters = (nodes: ComponentNode[]) => {
    for (const parentNode of nodes) {
      // Resolve descendants first: duplicated stale child-mount references must
      // be repaired within each physical parent before equivalent parents fold.
      reconstructClusters(parentNode.children ?? []);
      const kids = parentNode.children ?? [];
      // TOLERANT grouping: RockSim rounds the same physical tube differently
      // between copies (the owner's Darkstar cluster: OD 79.38 on tube 1 vs 79.375
      // on tubes 2–6), so an exact-key match split the ring and killed the
      // reconstruction. Tubes group when length/radius agree within 1% and
      // axial position within 1 mm.
      const groups: ComponentNode[][] = [];
      const near = (a: number, b: number, rel: number, abs: number) =>
        Math.abs(a - b) <= Math.max(abs, rel * Math.max(Math.abs(a), Math.abs(b)));
      const nnum2 = (n: ComponentNode, key: string): number => nnum(n, key, 0);
      for (const kid of kids) {
        if (kid.type !== 'innertube') continue;
        const g = groups.find((grp) => {
          const ref = grp[0]!;
          return (ref.position?.method ?? '') === (kid.position?.method ?? '')
            && near(nnum2(ref, 'length'), nnum2(kid, 'length'), 0.01, 1e-4)
            && near(nnum2(ref, 'outerRadius'), nnum2(kid, 'outerRadius'), 0.01, 5e-5)
            && near(ref.position?.offset ?? 0, kid.position?.offset ?? 0, 0, 0.001);
        });
        if (g) g.push(kid);
        else groups.push([kid]);
      }
      for (const g of groups.values()) {
        if (g.length < 2 || !g.some((t) => radialByNode.has(t))) continue;
        const where = shortNoteName(nameOr(parentNode, parentNode.type));
        // "Motor tubes" only when they are: LEM-M2B.ork's two nose-cone tubes,
        // written out and read back, were called that with no mount among them.
        const kind = g.some((t) => t['motorMount'] === true) ? 'motor tubes' : 'tubes';
        // A plain tube must not inherit a mount flag or receive a repaired motor
        // from its twin (audit 2026-10-11, S1b-1).
        if (g.some((t) => (t['motorMount'] === true) !== (g[0]!['motorMount'] === true))) {
          notes.push(chargedNote(`${g.length} similar ${kind} in “${where}” have different mount settings; `
            + 'each stays a separate tube with its own parts and settings.'));
          continue;
        }
        const loads = groupLoadouts(g);
        if (loads.differ) {
          for (const [el, to] of loads.moves) repairSet(el, to);
          notes.push(chargedNote(`${g.length} identical ${kind} in “${where}” carry different motors in the file's simulations, `
            + 'so each stays a mount of its own, where the file puts it — merged into one cluster, a '
            + 'simulation would fly one of those motors in every tube.'));
          continue;
        }
        // Repair candidates are deliberately broader than merge candidates.
        for (const [el, to] of loads.moves) repairSet(el, to);
        const differentOverhang = g.some((t) =>
          Math.abs(nnum2(t, 'motorOverhang') - nnum2(g[0]!, 'motorOverhang')) > 1e-9);
        const childrenKey = (t: ComponentNode): string => {
          const lines: string[] = [];
          for (const child of t.children ?? []) appendSubtreeKey(child, lines);
          return joinComparison(lines, '\n');
        };
        const differentChildren = new Set(g.map(childrenKey)).size > 1
          || (looseSets.length > 1 && looseDescendantsDiffer(g));
        const differentLinks = new Set(g.map(tubePresetKey)).size > 1;
        const differentConstruction = g.some((t) =>
          !near(nnum2(t, 'thickness'), nnum2(g[0]!, 'thickness'), 0.01, 5e-5)
          || t['materialName'] !== g[0]!['materialName']
          || numOpt(t, 'density') !== numOpt(g[0]!, 'density'));
        if (differentOverhang || differentChildren || differentConstruction || differentLinks) {
          notes.push(chargedNote(`${g.length} similar ${kind} in “${where}” have different `
            + `${differentConstruction ? 'wall thicknesses or materials'
              : differentLinks ? 'catalogue links' : differentOverhang ? 'motor overhangs' : 'child parts or child motor/recovery settings'}; `
            + 'each stays a separate tube with its own parts and settings.'));
          continue;
        }
        // ONE TUBE'S MASS IS NOT THE CLUSTER'S (review of the seam fixes). A
        // RockSim <KnownMass> is its own tube's — desktop, which reads a
        // cluster as N separate tubes, counts every one, as RockSim does — but
        // the kernel's override on a cluster tube is the WHOLE cluster's
        // (MassCalculation.calculateStructure weighs it at getOverrideMass(),
        // where a computed mass is multiplied by the instance count). The kept
        // tube took one copy's, so every merged cluster the file weighs flew
        // (N − 1) tubes light — the owner's 12in Darkstar six 892 g tubes as
        // one, 4.46 kg — and once tubes that carry different motors stayed
        // apart, 8 in Goblin 4 x 75mm.rkt weighed 1,325 g more or less by how
        // its simulations loaded them. A merged cluster carries the tubes'
        // masses added together; tubes the file weighs differently — one
        // weighed and another computed, or balanced at different points — have
        // no single cluster mass or balance point, and stay apart, each with
        // its own. (0 of the 20 weighed ring groups in the corpus do.)
        const weighedTubes = g.filter((t) => numOpt(t, 'overrideMass') !== undefined);
        const balance = new Set(g.map((t) => {
          const cg = numOpt(t, 'overrideCGX');
          return cg === undefined ? null : Math.round(cg * 1e4); // to 0.1 mm
        }));
        if ((weighedTubes.length > 0 && weighedTubes.length < g.length) || balance.size > 1) {
          notes.push(chargedNote(`${g.length} identical ${kind} in “${where}” are weighed differently in the file, so each `
            + 'stays a part of its own, where the file puts it — a cluster carries one mass and one balance '
            + 'point for all its tubes.'));
          continue;
        }
        const tubeR = nnum(g[0]!, 'outerRadius', 0.0095);
        const m = g.some(t => nnum(t, 'outerRadius', 0.0095) <= 0) ? null
          : matchCluster(g.map((t) => radialByNode.get(t) ?? { y: 0, z: 0 }), tubeR);
        if (!m) {
          notes.push(chargedNote(`${g.length} identical off-axis ${kind} in “${where}” don't fit a known cluster pattern — imported as separate tubes, each where the file puts it.`));
          continue;
        }
        const keep = g[0]!;
        keep['cluster'] = m.pattern;
        keep['clusterScale'] = Number(m.scale.toFixed(4));
        let rotation = m.rotation;
        const off = Math.hypot(m.offset.y, m.offset.z);
        if (off > 0) {
          const dir = Math.atan2(m.offset.z, m.offset.y);
          keep['radialPosition'] = off;
          keep['radialDirection'] = dir;
          // The kernel turns the pattern by radialDirection − clusterRotation
          // (cluster.ts clusterOffsets), so the tube's own direction goes into
          // the rotation too, leaving each tube where the file has it.
          rotation = Math.atan2(Math.sin(rotation + dir), Math.cos(rotation + dir));
        }
        if (Math.abs(rotation) > 1e-4) keep['clusterRotation'] = rotation;
        keep.name = keep.name?.replace(/ \(\d+\)$/, '');
        // Summed in grams, as the file states them, so 4 × 441.75 reads "1767".
        const clusterG = weighedTubes.length > 0
          ? Number(g.reduce((a, t) => a + (t['overrideMass'] as number) * MASS, 0).toFixed(6)) : null;
        if (clusterG !== null) keep['overrideMass'] = clusterG / MASS;
        mergedKeep.add(keep);
        const dropped = new Set(g.filter((t) => t !== keep));
        for (const node of dropped) remapSubtree(node, keep);
        parentNode.children = (parentNode.children ?? []).filter((k) => !dropped.has(k));
        notes.push(chargedNote(`Cluster: ${g.length} identical ${kind} in “${where}” imported as one ${m.pattern} cluster`
          + `${off > 0 ? `, ${noticeQuantity('length', off, units)} off the centerline` : ''}.`
          + (clusterG !== null ? ` Its mass is the ${g.length} tube masses the file states, added together: ${noticeQuantity('mass', clusterG / MASS, units)}.` : '')));
      }
    }
  };
  reconstructClusters(components);
  // Cluster twins and their identical subtrees no longer exist. Receipts and
  // catalogue links must describe only the surviving physical components.
  const liveNodes = new Set<ComponentNode>();
  const collectLive = (nodes: ComponentNode[]) => {
    for (const node of nodes) { liveNodes.add(node); collectLive(node.children ?? []); }
  };
  collectLive(components);
  for (let i = pendingLinks.length - 1; i >= 0; i--) if (!liveNodes.has(pendingLinks[i]!.node)) pendingLinks.splice(i, 1);
  for (const node of keptWithoutCGFlag) if (!liveNodes.has(node)) keptWithoutCGFlag.delete(node);
  for (const node of pinnedMassObjects) if (!liveNodes.has(node)) pinnedMassObjects.delete(node);
  for (let i = holedBulkheads.length - 1; i >= 0; i--) if (!liveNodes.has(holedBulkheads[i]!.node)) holedBulkheads.splice(i, 1);
  // A TUBE ON ITS OWN OFF THE AXIS STAYS THERE (seam review of audit
  // 2026-09-22). The schema has carried an inner tube's radialPosition and
  // radialDirection all along (the Design tab's "Distance off centerline"),
  // and the .rkt writer has written them since that audit, but this reader put
  // every such tube back on the axis — a 12 mm / 50° tube reopened at 0 / 0
  // with no note. RockSim's RadialLoc is millimetres from the axis and its
  // RadialAngle the direction, in radians: the pair the kernel takes.
  for (const [node, c] of radialByNode) {
    if (mergedKeep.has(node)) continue;
    node['radialPosition'] = Math.hypot(c.y, c.z);
    node['radialDirection'] = Math.atan2(c.z, c.y);
  }

  // ---- Fin de-collision (2026-08-05d) ----
  // RockSim renders interleaved fin sets without storing an angle, so tube
  // fins + straight fins routinely arrive at the SAME rotation — physically
  // impossible when their planforms meet. A later same-angle set is rotated
  // using sound single-lobe outlines on body tubes (FA1), otherwise the held
  // axial span. Swept tips can pass above a rear fin without touching it.
  const finBudget: FinComparisonBudget = { comparisons: 0, limit: MAX_FIN_ALIGN_COMPARISONS };
  let finBudgetLimited = false;
  let finStations: ReturnType<typeof absoluteStations> | undefined;
  const deCollideFins = (nodes: ComponentNode[]) => {
    for (const parentNode of nodes) {
      const kids = parentNode.children ?? [];
      const fins = kids.filter(k => k.type.endsWith('finset')).flatMap(node => {
        const pos = positionOf(node);
        let local = node;
        if (pos.method === 'absolute') {
          finStations ??= absoluteStations({ components });
          const parentStart = finStations.get(parentNode.id!)?.start ?? 0;
          local = { ...node, position: { method: 'top', offset: pos.offset - parentStart } };
        }
        return isFinSet(local, parentNode, { nominalMountEnds: true }) ? [{ node, local }] : [];
      });
      if (fins.length >= 2) {
        const finSets = fins.map(({ node }) => node);
        const localFins = fins.map(({ local }) => local);
        const pLen = axialLength(parentNode);
        // v0.145's span, HELD (2026-10-01): from the kernel station to the
        // root chord's end, or a freeform set's furthest point. Align fins
        // (finAlign.finSetSpan) now takes a swept tip and a forward reach too,
        // but here that turned 41 of 852 RockSim files' sets away from the
        // angle the file gives them — the Spaceman's lower arm onto its leg,
        // the Darkstars' lower fins and the PML Endeavour's upper fins by 60° —
        // and a RockSim file states no interleave to guess from. Widen this only
        // after checking against RockSim's own rendering (board, Tier 2).
        const range = (k: ComponentNode): [number, number] => {
          const start = startFromPosition(positionOf(k), axialLength(k), pLen);
          const pts = k.type === 'freeformfinset' ? (k['points'] as [number, number][] | undefined) ?? [] : null;
          const extent = pts ? (pts.length ? Math.max(...pts.map((p) => p[0])) : 0.05) : axialLength(k);
          return [start, start + extent];
        };
        const rotOf = (k: ComponentNode) => nnum(k, 'rotation', 0);
        const ranges = localFins.map(range);
        const outlinesMeet = finCollisionFor({ components }, parentNode);
        // Keep the held v0.145 span as a necessary condition: this narrows
        // import repairs and does not turn the Spaceman's overhanging arm.
        const meet = (j: number, i: number): 'outline' | 'span' | undefined => {
          if (!spansOverlap(ranges[j]!, ranges[i]!)) return undefined;
          if (finBudgetLimited) return 'span';
          const result = outlinesMeet(localFins[j]!, localFins[i]!, finBudget);
          if (result !== undefined) return result ? 'outline' : undefined;
          if (finBudget.comparisons > finBudget.limit) finBudgetLimited = true;
          return 'span';
        };
        for (let i = 1; i < finSets.length; i++) {
          const me = finSets[i]!;
          const previous = finSets.slice(0, i);
          const directions = previous.flatMap((clash, j) => {
            const sameStart = Math.abs(reducePi(rotOf(clash) - rotOf(me))) < 1e-6;
            return sameStart || shareFinDirection(clash, me) ? [{ j, clash, sameStart }] : [];
          });
          // Unmarked files may come from the old writer. Keep its equal-start
          // repair even if an earlier set shares a blade at a different start.
          const candidates = appWritten ? directions
            : [...directions.filter(d => d.sameStart), ...directions.filter(d => !d.sameStart)];
          for (const { j, clash, sameStart } of candidates) {
            const overlapMode = meet(j, i);
            if (!overlapMode) continue;
            const placement = sameStart ? 'at the same angle as' : 'with at least one fin at the same angle as';
            if (appWritten || !sameStart) {
              const overlap = overlapMode === 'outline' ? 'overlaps it in the fin-clearance check'
                : finBudgetLimited ? 'has an overlapping axial span; the outline check was skipped to bound the work'
                  : 'has an overlapping axial span; the fin outlines could not be compared';
              cautionNote(notes, 'I21.fin-rotated', chargedNote(`“${noteField(nameOr(me, me.type))}” sits ${placement} “${shortNoteName(nameOr(clash, clash.type))}” and ${overlap}. The saved angles are kept; both sets count in flight and may double the fins at that angle. Check the sets and stability before flying.`));
              break;
            }
            // The count that is DRAWN AND FLOWN (finCountOf, 1..8): this pass
            // runs before sanitizeTree clamps the stored one, and the raw count
            // turned a set beside a 12-tube TubeCount 15° where the 8 tubes
            // that fly need 22.5° (seam review of audit 2026-09-22; finAlign.ts
            // made the same change for the one-click pass).
            const matches = previous.flatMap((fin, j) => {
              const mode = meet(j, i);
              return mode ? [{ fin, mode }] : [];
            });
            const halfPitch = rotOf(me) + Math.PI / finCountOf(clash);
            const rotation = matches.length > 1 ? interleaveRotation(matches[0]!.fin, me, matches.slice(1).map(({ fin }) => fin))
              : shareFinDirection(clash, { ...me, rotation: halfPitch }) ? interleaveRotation(clash, me) : halfPitch;
            const turn = 2 * Math.PI;
            const turned = ((rotation - rotOf(me)) % turn + turn) % turn;
            me['rotation'] = rotation;
            const modes = new Set(matches.length > 1 ? matches.map(({ mode }) => mode) : [overlapMode]);
            const basis = modes.size > 1 ? ' using fin outline overlap for some sets and axial span overlap for others'
              : modes.has('span') ? ' based on overlapping axial spans alone' : '';
            cautionNote(notes, 'I21.fin-rotated', chargedNote(`“${noteField(nameOr(me, me.type))}” sat ${placement} “${shortNoteName(nameOr(clash, clash.type))}” — rotated ${noticeQuantity('angle', turned, units)} to interleave${basis} (fine-tune via the set's Rotation field).`));
            break;
          }
        }
      }
      deCollideFins(kids);
    }
  };
  const recoveryIn = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap((node) => [
    ...(node.type === 'parachute' || node.type === 'streamer' ? [node] : []),
    ...recoveryIn(node.children ?? []),
  ]);
  // Even a device without a source serial inherits its own complete default.
  const recoveryNodes = recoveryIn(components);
  const recoveryOrder = new Map(recoveryNodes.map((node, i) => [node, i]));
  for (const node of recoveryNodes) Object.assign(node, deploymentFor(node));
  // The mass already covers N devices; expose that fact before catalogue
  // comparison. Missing per-device fields are still filled before combining.
  for (const [node, count] of recoveryCounts) node['rktRecoveryCount'] = count;
  applyPresetLinks(pendingLinks, opts?.presets, notes, { perDeviceRecovery: true });
  const survivingPart = (source: ComponentNode): ComponentNode => {
    let node = source;
    while (mergedParts.has(node)) node = mergedParts.get(node)!;
    return node;
  };
  // S1b-b4: every unmatched assignment on this stage shared the initial choice.
  // Reconstructed twins count as one destination when their loadout fills the cluster.
  const choseFromSeveralMounts = new Set<XmlElement>();
  for (const { mounts, occupied, sets } of unmatchedPlacements) {
    const free = new Set(mounts.filter(mount => !occupied.has(mount)).map(survivingPart));
    if (free.size <= 1) continue;
    const filled = new Set(sets.map(set => survivingPart(movedSets.get(set)!)));
    if ([...free].every(mount => filled.has(mount))) {
      const loadout = JSON.stringify(engineLoadout(sets[0]!));
      if (sets.every(set => JSON.stringify(engineLoadout(set)) === loadout)) continue;
    }
    for (const set of sets) choseFromSeveralMounts.add(set);
  }
  const rejectedDensityNotes = new Map<string, Set<string>>();
  for (const { node: source, density, kind, shroud } of rejectedRecoveryDensities) {
    const node = survivingPart(source);
    if (!liveNodes.has(node)) continue;
    const quantity = kind === 'surface' ? 'surfaceDensity' : 'lineDensity';
    const materialName = node[kind === 'surface' ? 'surfaceMaterialName' : 'lineMaterialName'];
    const suppliedDensity = numOpt(node, quantity);
    const fallback = KERNEL_DEFAULT_MATERIALS[kind];
    const material = suppliedDensity === undefined ? `the default recovery material “${fallback.name}”`
      : typeof materialName === 'string' && materialName ? `the catalogue material “${noteField(materialName)}”`
        : 'the catalogue material';
    const perCanopy = shroud && (recoveryCounts.get(node) ?? 1) > 1 ? ' per canopy' : '';
    const reason = density < 0 ? 'is negative' : 'is too large to convert';
    const explanation = `the file's ${shroud ? 'shroud-line mass' : 'Density'} ${density} ${reason}. The app uses ${material} (${noticeQuantity(quantity, suppliedDensity ?? fallback.density, units)}${perCanopy}). Check material, mass and recovery before flying.`;
    const names = rejectedDensityNotes.get(explanation) ?? new Set<string>();
    names.add(`“${noteField(nameOr(node, node.type))}”`);
    rejectedDensityNotes.set(explanation, names);
  }
  for (const [explanation, names] of rejectedDensityNotes) {
    cautionNote(notes, 'I04.recovery-density', `${showSample([...names].slice(0, NOTE_NAME_LIMIT), names.size)}: ${explanation}`);
  }
  const bulkDensities = new Map<ComponentNode, Set<number>>();
  for (const { node: source, density } of rejectedBulkDensities) {
    const node = survivingPart(source);
    if (!liveNodes.has(node)) continue;
    const densities = bulkDensities.get(node) ?? new Set<number>();
    densities.add(density);
    bulkDensities.set(node, densities);
  }
  // Claude D8: a merged part may have several rejected values from its copies.
  // Keep each named part's values with it and count unnamed parts by reason.
  let shownBulkParts = 0;
  let moreZeroBulk = 0;
  let moreNegativeBulk = 0;
  for (const [node, densities] of bulkDensities) {
    const zero = densities.has(0);
    const negatives = [...densities].filter(density => density < 0);
    if (++shownBulkParts > NOTE_NAME_LIMIT) {
      if (zero) moreZeroBulk++;
      if (negatives.length) moreNegativeBulk++;
      continue;
    }
    const name = nameOr(node, node.type);
    if (zero) zeroBulkDensityNote(notes, name, units, node.density);
    if (negatives.length) {
      const values = negatives.slice(0, NOTE_NAME_LIMIT).map(density => noticeQuantity('density', density, units));
      const stated = negatives.length === 1 ? `a negative bulk density of ${values[0]!}`
        : `negative bulk densities of ${showSample(values, negatives.length, '; ')}`;
      cautionNote(notes, 'I21.negative-bulk-density', `“${noteField(name)}”: the file states ${stated}. The app uses ${noticeQuantity('density', node.density ?? KERNEL_DEFAULT_MATERIALS.bulk.density, units)} instead. Check the part’s material, mass and balance before flying.`);
    }
  }
  if (moreZeroBulk) zeroBulkDensityRemainder(notes, moreZeroBulk);
  if (moreNegativeBulk) cautionNote(notes, 'I21.negative-bulk-density', `${moreNegativeBulk} more part${moreNegativeBulk === 1 ? '' : 's'} with negative bulk density also use${moreNegativeBulk === 1 ? 's' : ''} a replacement. Check material, mass and balance before flying.`);
  for (const node of recoveryNodes) {
    const count = recoveryCounts.get(node);
    if (count === undefined) continue;
    // Bound the individual device before combining its geometry and materials.
    Object.assign(node, sanitizeTree({ components: [node] }, notes, units).components[0]);
    const diameter = nnum(node, 'diameter', 0.3);
    const length = kernelNum(node, 'stripLength');
    const width = kernelNum(node, 'stripWidth');
    const statedMass = recoveryStatedMass.get(node);
    const massNote = statedMass
      ? `Cd and packed size are kept; mass override set to ${statedMass.addedFabric ? '' : "RockSim's stated "}${noticeQuantity('mass', nnum(node, 'overrideMass', 0), units)} for all ${count} ${node.type === 'parachute' ? 'canopies' : 'streamers'}`
        + (statedMass.addedFabric ? ` (RockSim's own figure of ${noticeQuantity('mass', statedMass.originalG / MASS, units)} counts the ${node.type === 'parachute' ? 'canopy' : 'streamer'} fabric once). ` : '. ')
      : `Cd, packed size and any active known mass are kept; otherwise material ${node.type === 'parachute' ? 'and line mass covers all canopies' : 'mass covers all streamers'}. `;
    if (node.type === 'parachute') {
      node['diameter'] = diameter * Math.sqrt(count);
      // Combined area weighs all fabric. An effective line density weighs all
      // N sets of lines without exceeding the per-canopy line-count limit.
      node['lineDensity'] = (numOpt(node, 'lineDensity') ?? KERNEL_DEFAULT_MATERIALS.line.density) * count;
      if (numOpt(node, 'spillHoleDiameter') !== undefined) {
        node['spillHoleDiameter'] = nnum(node, 'spillHoleDiameter', 0) * Math.sqrt(count);
      }
      cautionNote(notes, 'I03.recovery-count', `${noteField(nameOr(node, 'Parachute'))}: the file's canopies are read as ${count} × ${noticeQuantity('length', diameter, units)} circles `
        + `and combined into one equivalent ${noticeQuantity('length', diameter * Math.sqrt(count), units)} circular canopy with the same total canopy area. `
        + massNote
        + 'Separate-canopy inflation and interaction are not simulated.');
    } else {
      node['stripWidth'] = width * count;
      cautionNote(notes, 'I03.recovery-count', `${noteField(nameOr(node, 'Streamer'))}: the file's ${count} streamers are read as one equivalent strip `
        + `${noticeQuantity('length', length, units)} × ${noticeQuantity('length', width * count, units)} of equal total area. `
        + massNote
        + 'Interaction between separate streamers is not simulated.');
    }
  }
  // ConstructionType also governs a radius the file omitted and the catalogue
  // supplied. Even a hollow catalogue row cannot undo the file's solid flag.
  for (const { node, key } of solidShouldersWithoutRadius) {
    const radius = numOpt(node, `${key}Radius`);
    if (radius !== undefined) node[`${key}Thickness`] = rktShoulderWall(true, nnum(node, 'thickness', 0.002), radius);
  }

  // A nose cone's <BaseExtensionLen> becomes a real body tube directly behind it.
  // Runs AFTER applyPresetLinks so a catalogue row has already filled the cone's
  // density and material, which the extension inherits.
  let extCount = 0;
  /** Insert the parked extension after every nose cone in ONE chain. Deliberately not recursive. */
  const insertBaseExtensions = (chain: ComponentNode[] | undefined) => {
    if (!chain) return;
    for (let i = 0; i < chain.length; i++) {
      const n = chain[i]!;
      if (n.type !== 'nosecone') continue;
      const len = nnum(n, PENDING_BASE_EXT, 0);
      // Deleted on read, so a node reached twice by the pod walk is harmless.
      delete n[PENDING_BASE_EXT];
      if (!(len > 1e-6)) continue;
      const or = nnum(n, 'aftRadius', 0);
      const tube = {
        type: 'bodytube',
        id: freshId(),
        name: `${nameOr(n, 'Nose cone')} base extension`,
        length: len,
        outerRadius: or, // BaseDia/2 — the extension has no diameter of its own
        // A SOLID cone (ConstructionType 0 → filled) has a SOLID extension,
        // expressed as thickness = outerRadius, which carved BodyTube.java:248-252
        // turns into innerRadius 0. (A body tube has had its own `filled` since
        // v0.147, which ComponentFactory passes to BodyTube.setFilled; this form
        // predates it and flies the same.) Copying the cone's WallThickness
        // instead gives a ZERO-MASS tube: 8 of the 9 solid corpus cones state
        // WallThickness 0, and PELTZER-Warp-7.rkt then reads 32.97 g against
        // RockSim's own CalcMass of 38.63 g, where the solid form gives 38.631 g.
        thickness: n['filled'] === true ? or : nnum(n, 'thickness', 0),
        position: { method: 'top', offset: 0 },
        // Durable marker so the .rkt exporter can fold it back into
        // <BaseExtensionLen>. NOT shape-matched the way the RASAero importer
        // recognises its synthesised parts: "a body tube right behind the nose cone
        // at the cone's base diameter" is the commonest real airframe there is, and
        // folding a user's payload bay into this element would orphan its children.
        // The marker is not a schema field, so a .ork round trip drops it and a later
        // .rkt export writes an honest <BodyTube> — same geometry, different
        // decomposition. Do not "fix" that.
        rktBaseExtension: true,
      } as unknown as ComponentNode;
      const density = numOpt(n, 'density');
      if (density !== undefined) (tube as Record<string, unknown>)['density'] = density;
      if (n['materialName']) (tube as Record<string, unknown>)['materialName'] = n['materialName'];
      if (n['finish']) (tube as Record<string, unknown>)['finish'] = n['finish'];
      // RockSim's <KnownMass> is the mass of the WHOLE part, extension included, so a
      // pinned cone must not gain mass here. ComponentFactory gates the override on
      // NaN rather than truthiness, so a literal 0 is a real override.
      if (numOpt(n, 'overrideMass') !== undefined) (tube as Record<string, unknown>)['overrideMass'] = 0;
      chain.splice(i + 1, 0, tube);
      i++; extCount++;
    }
  };
  /**
   * Every CHAIN in the tree: each stage's, and each pod / parallel stage's AT ANY
   * DEPTH. A RockSim <ExternalPod> normally sits in a <BodyTube>'s <AttachedParts>,
   * so its chain hangs off a body tube, not off the stage. Deliberately NOT
   * descending into a plain AttachedParts chain: an external cylinder has no meaning
   * as an internal sibling.
   */
  const insertInPods = (nodes: ComponentNode[] | undefined) => {
    for (const n of nodes ?? []) {
      if (n.type === 'podset' || n.type === 'parallelstage') insertBaseExtensions(n.children);
      insertInPods(n.children);
    }
  };
  for (const stage of components) { insertBaseExtensions(stage.children); insertInPods(stage.children); }
  refuseTooManyParts(components);
  deCollideFins(components);
  if (finBudgetLimited) cautionNote(notes, 'I21.fin-rotated',
    'Too much fin-outline work to finish checking this import. Remaining fin sets were checked by axial span only and may have been rotated even where their outlines are apart. Saved angles in app-written files are kept. Check fin rotations and physical clearance before flying.');

  if (ignored.size) {
    cautionNote(notes, 'I03.ignored-components', `Ignored unsupported RockSim components: ${noteFileNames(ignored)}. ${OMITTED_PARTS_CONSEQUENCE}`);
  }
  if (flattenedAssemblies.count) {
    const { count, entries } = flattenedAssemblies;
    flagNote(notes, { kind: 'I03.flattened-subassemblies', tier: 'information', text: count === 1
      ? `The parts of sub-assembly ${entries[0]!} were added directly to the part that holds it.`
      : `The parts of sub-assemblies ${showSample(entries, count)} were added directly to the parts that hold them.` });
  }
  if (removedPodNames.count) {
    const { count, entries } = removedPodNames;
    flagNote(notes, { kind: 'I06.rkt-removed-pods', tier: 'information', text: count === 1
      ? `RockSim marks ${entries[0]!} as removed, so the app left it out with everything attached to it. Its mass, drag and motors do not count in the flight.`
      : `RockSim marks ${showSample(entries, count)} as removed, so the app left them out with everything attached to them. Their mass, drag and motors do not count in the flight.` });
  }
  if (ringAttachments.count) {
    const byRing = new Map<ComponentNode, string[]>();
    for (const { ring, part } of ringAttachments.entries) {
      const parts = byRing.get(ring) ?? [];
      parts.push(part);
      byRing.set(ring, parts);
    }
    const examples = [...byRing].map(([ring, parts]) => {
      const labels = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)!}`;
      return `${labels} on “${shortNoteName(nameOr(ring, 'Ring'))}”`;
    });
    const omitted = ringAttachments.count - ringAttachments.entries.length;
    const more = omitted > 0 ? ` and ${omitted} more` : '';
    cautionNote(notes, 'I03.ring-attachments', `The app left out parts that the file attaches to a ring: ${examples.join('; ')}${more}. `
      + 'Their mass is not counted, and a parachute or streamer among them will not open. Add them to the body tube if the rocket has them.');
  }
  // Tier 2 import loss notes: a hostless IsInsideTube becomes a body tube
  // after its attachments were filtered; desktop does not share that loss.
  for (const [parent, sample] of chainLeftOut) {
    if (parent.type === 'bodytube') {
      cautionNote(notes, 'I03.left-out', chargedNote(`Left out ${showSample(sample.entries.map(entry => entry.part), sample.count, '; ')}: `
        + `the file marks ${named('tube', parent.name, shortNoteName)} as IsInsideTube among the outer parts. `
        + 'The app checked its attachments using inner-tube rules before importing it as a body tube.'));
    } else {
      ordinaryLeftOut.count += sample.count;
      ordinaryLeftOut.entries = ordinaryLeftOut.entries.concat(sample.entries).sort((a, b) => a.order - b.order).slice(0, NOTE_NAME_LIMIT);
    }
  }
  const [onlyLeftOut] = ordinaryLeftOut.entries;
  if (ordinaryLeftOut.count === 1 && onlyLeftOut) {
    cautionNote(notes, 'I03.left-out', chargedNote(`Left out ${onlyLeftOut.text}: the app, like desktop OR, cannot attach that kind of part there, so the `
      + 'design could not be built with it.'));
  } else if (ordinaryLeftOut.count > 1) {
    cautionNote(notes, 'I03.left-out', chargedNote(`Left out ${ordinaryLeftOut.count} parts the file attaches where the app, like desktop OR, cannot attach `
      + `that kind of part, so the design could not be built with them: ${showSample(ordinaryLeftOut.entries.map(entry => entry.text), ordinaryLeftOut.count, '; ')}.`));
  }
  if (tooDeep) cautionNote(notes, 'I03.too-deep', TOO_DEEP_NESTING);
  if (keptWithoutCGFlag.size) {
    const n = keptWithoutCGFlag.size;
    cautionNote(notes, 'I18.cg-flag-ignored', `${n} part${n === 1 ? ' states' : 's state'} a measured mass or balance point that the `
      + `file's “known CG” flag says to ignore — applied ${n === 1 ? 'it' : 'them'}. Desktop `
      + 'OpenRocket discards a measured mass unless the CG is measured too.');
  }
  if (extCount) {
    notes.push(`${extCount} nose cone${extCount === 1 ? ' has' : 's have'} a cylindrical base `
      + "extension (RockSim's BaseExtensionLen) — added as a body tube of the same diameter "
      + 'directly behind the cone, so the rocket is its true length and everything aft of the cone '
      + "sits where the file's own station numbers put it. Desktop OpenRocket drops this and "
      + 'imports the rocket short. Where the cone states a measured mass, that mass already covers '
      + 'the extension, so the added tube carries none of its own.');
  }
  if (holedBulkheads.length) {
    // What RockSim does with the hole. US Rockets 2.25 V2.rkt's baffle has a
    // 25.4 mm hole, the size of the mount tube ending at its face, and flew
    // 5.569 g against RockSim's 4.402 g until v0.147:
    // RadiusRingComponent.setInnerRadius returns early on a value equal to the
    // automatic one the ring holds, so the bore stayed automatic. The engine
    // bridge now sets a stated bore through setStatedInnerRadius
    // (ComponentFactory), and the baffle flies 4.402 g. motorRoom.ts checks
    // the aperture of a `holedBulkhead` when it is ahead of or overlaps the mount.
    const n = holedBulkheads.length;
    const one = holedBulkheads[0]!;
    notes.push((n === 1
      ? `Bulkhead “${noteField(one.name)}” has a ${noticeQuantity('length', one.idMm / LEN, units)} hole through it. RockSim weighs the part with that hole, and a `
        + 'bulkhead here is a solid disc, so it was imported as a centering ring with that bore; desktop OpenRocket '
        + 'imports it solid.'
      : `${n} bulkheads have a hole through them (${holedBulkheads.map((b) => `“${noteField(b.name)}” ${noticeQuantity('length', b.idMm / LEN, units, { parenthesized: true })}`).join(', ')}). `
        + 'RockSim weighs each part with its hole, and a bulkhead here is a solid disc, so they were imported as '
        + 'centering rings with those bores; desktop OpenRocket imports them solid.')
      + ' ⌾ Estimate for Max motor length skips open bulkheads wholly behind the mount. A holed bulkhead ahead of '
      + 'or overlapping the mount can still stop the estimate if its hole is too small for the motor.');
  }
  if (airfoilPinned.size) {
    const both = [...airfoilPinned].filter(n => numOpt(n, 'overrideCGX') !== undefined).length;
    const massOnly = airfoilPinned.size - both;
    const explain = 'RockSim and OpenRocket weigh an airfoil fin differently.';
    if (both) cautionNote(notes, 'I18.airfoil-mass-pinned', `${both} airfoil fin set${both === 1 ? '' : 's'} took the mass and balance point RockSim recorded. ${explain} In Overrides (blank = calculated), clear Mass (all fins combined) and CG from component top on each set to recalculate both after edits.`);
    if (massOnly) cautionNote(notes, 'I18.airfoil-mass-pinned', `${massOnly} airfoil fin set${massOnly === 1 ? '' : 's'} took the mass RockSim recorded. The balance point is calculated by the app. ${explain} In Overrides (blank = calculated), clear Mass (all fins combined) on each set to recalculate the mass after edits.`);
  }
  const airfoilTree = airfoilPinned.size ? resolveAbsolutePositions(sanitizeTree({ components })) : null;
  for (const n of airfoilPinned) {
    // Only recovery nodes were sanitized above; fins are sanitized at return.
    // Read a repaired copy without changing the pin or duplicating repair notes.
    const flown = findNode(airfoilTree!, n.id!)!;
    const seat = solidContextFor(airfoilTree!, flown, 'file');
    const est = airfoilFinMassEstimate(flown, seat.finMount, seat.finFront);
    const pinned = numOpt(flown, 'overrideMass');
    if (est === undefined || pinned === undefined || pinned >= 0.1 * est || noticeEqual(pinned, 0.1 * est)) continue;
    const material = flownMaterial(flown, 'density', 'materialName', KERNEL_DEFAULT_MATERIALS.bulk);
    const overrides = numOpt(flown, 'overrideCGX') === undefined ? 'Mass (all fins combined)' : 'Mass (all fins combined) and CG from component top';
    const note = `Fin set “${noteField(nameOr(n, 'fins'))}”: RockSim recorded ${noticeQuantity('mass', pinned, units, { against: 0.1 * est })} for it, less than a tenth of the ${noticeQuantity('mass', est, units)} the app estimates from its outline, thickness and ${noteField(material.name)} density, tabs left out. That may be a RockSim weighing error. The app still uses the file's number, as desktop OR does. A fin mass that far off puts the CG in the wrong place, so the stability margin the app shows can be wrong. In Overrides (blank = calculated), enter the measured Mass (all fins combined) or clear ${overrides} to use the app's calculation. Check mass, CG and stability before flying.`;
    if (!notes.includes(note)) cautionNote(notes, 'I18.airfoil-mass-implausible', note);
  }
  if (pinnedMassObjects.size) {
    const n = pinnedMassObjects.size;
    notes.push(`${n} mass object${n === 1 ? '' : 's'} placed at the exact point the file states. `
      + 'RockSim stores a length for a mass object but treats it as a point, so '
      + `${n === 1 ? 'its balance point is' : 'their balance points are'} pinned there and shown `
      + 'as a CG override.');
  }

  // Motors: the desktop DROPS these; we read EngineCode + MountSerialNo so
  // the app can auto-load them from the bundled motor database. Real RockSim
  // files often carry STALE serial links (renumbered after edits) — fall
  // back to the first motor mount of the EngineSet's stage.
  /** Refs whose <EjectionDelay> was a RockSim sentinel, for the import note below. */
  const sentinelRefs = new Map<OrkMotorRef, RktDelaySentinel>();
  const statedIgnition = new Map<OrkMotorRef, number>();
  /** Stage index (0 = sustainer) of each mount, for the launch keying below. */
  const stageOfMount = new Map<string, number>();
  components.forEach((s, i) => {
    for (const m of mountsIn(s.children ?? [])) if (m.id) stageOfMount.set(m.id, i);
  });
  /** One <EngineSet> as a motor reference on its mount, or null when it names none. */
  const readEngineSet = (engineSet: XmlElement): OrkMotorRef | null => {
    const code = text(engineSet, ':scope > EngineCode');
    if (!code) return null;
    const mountSerial = routingSerial(engineSet, 'MountSerialNo');
    // A set the regrouping moved off a tube that already carried one (see
    // groupLoadouts) goes to the twin it was given.
    let mount = movedSets.get(engineSet) ?? (mountSerial ? mountSerialToNode.get(mountSerial) : undefined);
    if (!mount || mount['motorMount'] !== true) mount = stageFallbackMount(engineSet);
    if (!mount?.id) return null;
    // RockSim's <IgnitionDelay> starts at the stage below's separation,
    // triggered by its ejection charge. Fold its shared delay in below.
    // Aerobee-Hi simulations 1 and 2 change only the booster delay by 3 s;
    // their stored final burnouts differ by 2.99875 s (one RockSim step).
    // Keep the bottom motor automatic (launch), unless it states an air start.
    // Above an unpowered bottom stage, the per-configuration pass uses launch.
    const { ejection: statedDelay, ignition } = engineDelays(engineSet);
    const isBottomStage = components.length <= 1
      || mountsIn(components[components.length - 1]?.children ?? []).some((m) => m.id === mount!.id);
    // A negative timer is reported with the configuration whose simulation states it (below, where the staging is settled).
    const ignitionDelay = Number.isFinite(ignition) ? Math.max(0, ignition) : 0;
    const manufacturer = text(engineSet, ':scope > EngineMfg') ?? 'unknown';
    // RockSim's two negative <EjectionDelay> codes are sentinels, not delays —
    // See rktEjectionDelay. Resolved here, so no negative delay leaves the reader.
    const read = rktDelayValue(statedDelay);
    const matchContext = rocksimMotorEvidence(engineSet, motorIndex, elementByNode.get(mount) ?? null);
    const every = read === 'every' ? rktEveryDelay(code, manufacturer, matchContext, opts?.catalogue, opts?.legacyRktDefaults) : null;
    const ref: OrkMotorRef = {
      designation: code,
      matchContext,
      rktBurnTimeS: rocksimBurnTime(engineSet, motorIndex),
      manufacturer,
      diameter: 0, // unknown in the file — match by designation alone
      length: 0,
      // A motor the catalogue does not know has no list to take a delay from,
      // so it is kept PLUGGED: a .ork Save writes "none", which reopens with the
      // plugged warning, where the 0 s it held until the review of the seam
      // fixes (2026-09-22) reopened as an ordinary delay and would fire at
      // burnout the day the motor became loadable. The flag gives a .rkt its −1.
      delay: read === 'plugged' ? Infinity : read === 'every' ? (every?.delay ?? Infinity) : read,
      ...(statedDelay === RKT_PLUGGED_DELAY ? { statedDelay: 'plugged' as const }
        : statedDelay !== 'legacy' && Number.isFinite(statedDelay) && statedDelay >= 0 ? { statedDelay } : {}),
      mountId: mount.id,
      ...(!isBottomStage ? { ignitionEvent: 'burnout' as const, ignitionDelay }
        : ignitionDelay > 0 ? { ignitionEvent: 'launch' as const, ignitionDelay } : {}),
      ...(every?.autoDelay ? { autoDelay: true as const } : {}),
      ...(read === 'every' ? { rktEveryDelay: true as const } : {}),
    };
    if (read === 'plugged') {
      sentinelRefs.set(ref, { kind: 'plugged', field: statedDelay });
    } else if (read === 'every') {
      sentinelRefs.set(ref, { kind: every === null ? 'every-unmatched' : every.autoDelay ? 'every-auto' : 'every' });
    }
    statedIgnition.set(ref, Number.isFinite(ignition) ? ignition : 0);
    return ref;
  };

  /*
   * ONE CONFIGURATION PER STORED SIMULATION (audit 2026-09-22), the way
   * importCdx1 reads a .CDX1's <Simulation>s. A .rkt keeps its motors inside
   * each <SimulationResults>, and a file's simulations disagree: 581 of the 600
   * corpus files with more than one engine-bearing simulation name different
   * motors in at least two. Every <EngineSet> in the file used to go into ONE
   * map, the last simulation to name a mount winning, so Estes/Loadstar.rkt (11
   * simulations) opened as a B6 booster under a B4 sustainer — a pairing none
   * of its simulations flies — and nothing said which simulation was used.
   *
   * Three departures from importCdx1, all for RockSim's shape. Simulations
   * with the SAME motor set fold into one configuration (RockSim files repeat
   * a simulation freely — Loadstar's [B6-6] six times, and one corpus file has
   * 186 engine-bearing simulations), keeping the first one's number and name.
   * Engine sets outside any <SimulationResults> — where this app's own .rkt
   * export wrote them until the same audit — read as one more set, first. And
   * a stage lit at launch over an unpowered one keeps its IgnitionDelay (below).
   */
  const simGroups: { number: number | null; name: string | null; sets: XmlElement[] }[] = [];
  const launchField = (el: XmlElement, tag: string) => {
    const readings: { value: number; raw: string }[] = [];
    let raw: string | undefined;
    let unreadable: string | undefined;
    for (const field of Array.from(el.querySelectorAll(`:scope > ${tag}`))) {
      const text = field.textContent?.trim() ?? '';
      if (!text && !field.children.length) continue;
      raw = text;
      const parsed = field.children.length ? undefined : finiteDecimal(text);
      if (parsed === undefined) unreadable ??= noteField(text, 40) || '(blank)';
      else readings.push({ value: parsed, raw: text });
    }
    return { value: readings.at(-1)?.value ?? NaN, raw, unreadable, readings };
  };
  const inRange = (v: number, max: number): boolean => Number.isFinite(v) && v !== 0 && Math.abs(v) <= max;
  const radianLatitude = (v: number): boolean => Math.abs(v - Math.PI / 2) < 0.001;
  const poleLatitude = (v: number): boolean => Math.abs(v - 90) < 0.001;
  const usableSite = (s: { latitudeDeg: number; longitudeDeg: number }): boolean => inRange(s.latitudeDeg, 90)
    && !radianLatitude(s.latitudeDeg) && !poleLatitude(s.latitudeDeg) && inRange(s.longitudeDeg, 180);
  if (looseSets.length) simGroups.push({ number: null, name: null, sets: looseSets });
  simEls.forEach((s, i) => {
    const sets = simulationSets.get(s)!;
    if (!sets.some(e => !!text(e, ':scope > EngineCode'))) {
      const diagnostics = noteFlags(simulationRecoveryNotes[i]!);
      // The return already gathers these tier records from simulationRecoveryNotes.
      for (const entry of diagnostics) if (entry.kind === 'I11.unmatched-recovery') notes.push(entry.text);
      if (simulationRecovery[i]!.size > 0 || diagnostics.some(n => n.kind !== 'I11.unmatched-recovery')) {
        cautionNote(notes, 'I11.motorless-recovery', `Simulation ${i + 1} recovery settings are not imported because it has no motors. The devices keep their design or default triggers; loading a motor later will use those triggers. Check recovery before flying.`);
      }
    }
    if (sets.length) {
      simGroups.push({ number: i + 1, name: text(s, ':scope > SimulationName'), sets });
    }
  });
  const configs: LayeredOrkFlightConfig[] = [];
  const ignitionDefaults: Record<string, IgnitionTuple> = {};
  for (const [id, stage] of stageOfMount) ignitionDefaults[id] = {
    event: stage === components.length - 1 ? 'automatic' : 'burnout', delay: 0,
  };
  /** Per configuration: the simulation it came from (file order, 1-based; null = outside any). */
  const cfgSim = new Map<OrkFlightConfig, { number: number | null; name: string | null; label: string }>();
  const refusedBottom = new Set<OrkFlightConfig>();
  const foldedSources = new Map<OrkFlightConfig, { label: string; number: number }[]>();
  const foldedDiagnostics = new Map<OrkFlightConfig, string[]>();
  type OverhangGroup = { source: string; stated: number; tube: number; mounts: Set<ComponentNode> };
  const foldedOverhangs = new Map<OrkFlightConfig, Map<string, OverhangGroup>>();
  const seenSets = new Map<string, OrkFlightConfig[]>();
  const recordAssignments = (configId: string, assignments?: Map<number, string>): void => {
    if (assignments) for (const [ordinal, mountId] of assignments) motorAssignments!.set(ordinal, { configId, mountId });
  };
  let engineSims = 0;
  for (const g of simGroups) {
    const missing = g.sets.map(e => missingMotorCounts.get(e)).find(n => n !== undefined);
    const name = g.name?.trim() || null;
    const quoted = name ? ` (“${noteField(name)}”)` : '';
    const source = `Simulation ${g.number ?? '(outside simulations)'}${quoted}`;
    chargeNote(source.length + 1);
    const refusalSource = name ? source.replace(/\)$/, ', name in the file)') : source;
    // Check after the cluster repair moves, including body-tube and lone mounts
    // it cannot repair (audit 2026-10-11, S1b-2). Merged copies can share a
    // motor only when its code, maker and delays agree.
    const setsPerMount = new Map<ComponentNode, XmlElement[]>();
    for (const es of g.sets) {
      if (!text(es, ':scope > EngineCode')) continue;
      const mount = movedSets.get(es) ?? namedMount(es) ?? stageFallbackMount(es);
      if (mount) {
        const sets = setsPerMount.get(mount) ?? [];
        sets.push(es);
        setsPerMount.set(mount, sets);
      }
    }
    const duplicate = [...setsPerMount].some(([mount, sets]) =>
      sets.length > (mountCopiesRead.get(mount) ?? 1) || new Set(sets.map(setKey)).size > 1);
    const unsupportedCount = g.sets.filter(es => text(es, ':scope > EngineCode'))
      .map(es => num(es, 'EngineCount', 1)).find(count => count !== 1);
    const ambiguous = g.sets.some(es => !!text(es, ':scope > EngineCode') && duplicateMountSerials.has(routingSerial(es, 'MountSerialNo') ?? ''));
    const motorLoadoutRefusal = ambiguous
      ? `Launch refused for ${refusalSource}: duplicate component serial numbers make the motor assignments ambiguous. No motors from this configuration were loaded. Assign motors to separate mounts before flying.`
      : unsupportedCount !== undefined
      ? `Launch refused for ${refusalSource}: EngineCount ${unsupportedCount} cannot be assigned safely to one mount. `
        + 'Assign each motor to a separate mount on Motors & Configuration. No motors from this configuration were loaded.'
      : missing === undefined ? (duplicate
      ? `Launch refused for ${refusalSource}: the file assigns more than one motor to the same mount. `
        + 'Assign motors on Motors & Configuration to separate mounts. No motors from this configuration were loaded.'
      : undefined)
      : `Launch refused for ${refusalSource}: the file names ${missing} motor${missing === 1 ? '' : 's'} for mounts that no longer exist in the design. `
        + 'The app will not guess which tube each motor belongs in. Assign motors on Motors & Configuration to real mounts, '
        + 'or add the missing mounts and assign their motors. No motors from this configuration were loaded.';
    if (motorLoadoutRefusal) {
      chargeNote(motorLoadoutRefusal.length + 1);
      cautionNote(notes, 'I12.loadout-refused', motorLoadoutRefusal);
    }
    const cfgMotors: Record<string, OrkMotorRef> = {};
    const mountNotes: string[] = [];
    const overhangs = new Map<string, OverhangGroup>();
    const assignments = engineOrdinals && new Map<number, string>();
    for (const es of motorLoadoutRefusal ? [] : g.sets) {
      const ref = readEngineSet(es);
      if (ref?.mountId) {
        cfgMotors[ref.mountId] = ref;
        if (engineOrdinals) assignments!.set(engineOrdinals.get(es)!, ref.mountId);
        const mount = namedMount(es);
        const statedMm = num(es, 'EngineOverhang', NaN);
        if (mount && mount.id === ref.mountId && Number.isFinite(statedMm) && statedMm !== 0.5 && statedMm !== 0.50038) {
          const statedOverhang = statedMm / LEN;
          const tubeOverhang = nnum(mount, 'motorOverhang', 0);
          // Allow for rounding of the subtraction at the 10 mm boundary.
          if (Math.abs(tubeOverhang - statedOverhang) + 1e-12 >= 10 / LEN) {
            const pair = `${statedOverhang}:${tubeOverhang}`;
            const group = overhangs.get(pair) ?? { source, stated: statedOverhang, tube: tubeOverhang, mounts: new Set<ComponentNode>() };
            group.mounts.add(mount);
            overhangs.set(pair, group);
          }
        }
        if (choseFromSeveralMounts.has(es)) {
          const serial = routingSerial(es, 'MountSerialNo');
          const mount = movedSets.get(es)!;
          const number = serial ? ` (number “${noteField(serial)}” is not a motor mount in this file)` : '';
          cautionNote(mountNotes, 'I12.mount-chosen', chargedNote(`Motor “${noteField(ref.designation)}”: the file does not say which motor mount it belongs in${number}. `
            + `The app put it in “${noteField(nameOr(mount, 'Motor mount'))}”, but other mounts were free. Check that this is the right mount before flying.`));
        }
      }
    }
    const entries = Object.entries(cfgMotors);
    if (entries.length === 0 && !motorLoadoutRefusal) continue;
    engineSims++;
    const stageOf = (mountId: string): number => stageOfMount.get(mountId) ?? 0;
    // Which motor lights at launch — importCdx1's rule. Keyed per mount on the
    // TREE's bottom stage above, a simulation that motors only the sustainer
    // of a two-stage file (Loadstar's [B6-6]) left it on 'burnout' of a
    // booster that never burns, and the kernel aborted "no motors ignited".
    // Its lowest motorized stage lights at launch instead, and each motor's
    // IgnitionDelay is KEPT, counted from launch: with no motor below it, that
    // is what RockSim flies. Its own stored result says so for the one corpus
    // simulation in this shape with a delay (audit 2026-09-22 review):
    // Scratch Builds/Blackhawk_2-stage.rkt, an empty booster slot under two
    // O5500X, one with IgnitionDelay 15 — TimeToBurnout 18.9975 s, i.e. lit
    // 15 s after launch plus its ~4 s burn. Zeroing it lit both at liftoff.
    // (importCdx1 zeroes it, rightly for RASAero, which ignores the delay when
    // the stage below never flies.)
    const lowest = Math.max(...entries.map(([id]) => stageOf(id)));
    if (lowest !== components.length - 1) {
      for (const [id, r] of entries) {
        if (stageOf(id) === lowest) r.ignitionEvent = 'launch';
      }
    }
    // Keep the every-delay sentinel distinct from explicit 0 s or plugged −2.
    // Its derived delay/Auto flags are recalculated after gathering evidence.
    // Every configuration inherits the same design defaults. Compare and keep
    // only the overrides of devices that survived cluster reconstruction.
    const changes = g.number === null ? undefined : recoveryChanges[g.number - 1];
    const deployments = Object.fromEntries([...changes ?? []]
      .filter(([node]) => node.id && recoveryOrder.has(node))
      .sort(([a], [b]) => recoveryOrder.get(a)! - recoveryOrder.get(b)!)
      .map(([node, deployment]) => [node.id!, deployment]));
    // Launch conditions are document-wide after opening. Site-only differences
    // do not create flight configurations; keep the first representative's site.
    // S1b-1: motor names and makers can contain separators.
    const motorKeys = entries.map(([id, r]) => comparisonJson([id, r.designation, r.manufacturer, r.rktEveryDelay ? 'every' : String(r.delay),
      r.ignitionEvent ?? '', statedIgnition.get(r) ?? '', !r.rktEveryDelay && r.autoDelay ? 'auto' : '',
      r.rktEveryDelay ? 'every' : ''])).sort();
    const key = joinComparison([joinComparison([motorLoadoutRefusal ?? '', comparisonJson(deployments)], ''), ...motorKeys], '\n');
    // Absence of burn evidence is not a conflicting duration. Keep any evidence
    // when folding; RockSim time-step noise within 0.02 s or 2% agrees.
    const same = seenSets.get(key)?.find(cfg => entries.every(([id, ref]) => {
      const kept = cfg.motors[id]?.matchContext;
      const incoming = ref.matchContext?.physical;
      if (kept?.physical && incoming && evidenceGatedMotorId(ref.designation, ref.manufacturer)) {
        // Every retained record already selected the same identity. A single
        // representative avoids revalidating all retained pairs in matchDbMotor.
        const context = { ...kept, foldedPhysical: undefined, mountBoreMm: kept.mountBoreMm ?? ref.matchContext?.mountBoreMm };
        const incomingContext = { ...context, physical: incoming, foldedPhysical: undefined };
        // Retained records already agree. Compare only the new record against
        // each of them, in both directions, using the existing tolerances.
        // Even nearby masses can straddle a historical identity's fit boundary.
        const agree = [kept.physical, ...(kept.foldedPhysical ?? [])].every(physical =>
          physicalEvidenceFits(incomingContext, { totalWeightG: physical.motorMassG, burnTimeS: physical.burnTimeS })
          && physicalEvidenceFits({ ...context, physical, foldedPhysical: undefined },
            { totalWeightG: incoming.motorMassG, burnTimeS: incoming.burnTimeS }));
        if (!agree || findDbMotor(ref.designation, undefined, opts?.catalogue, ref.manufacturer, context, opts?.legacyRktDefaults)?.motorId
          !== findDbMotor(ref.designation, undefined, opts?.catalogue, ref.manufacturer,
            incomingContext, opts?.legacyRktDefaults)?.motorId) return false;
      }
      const burn = cfg.motors[id]?.rktBurnTimeS;
      return burn === undefined || ref.rktBurnTimeS === undefined
        || Math.abs(burn - ref.rktBurnTimeS) <= Math.max(0.02, 0.02 * Math.max(burn, ref.rktBurnTimeS));
    }));
    if (same) {
      recordAssignments(same.id, assignments);
      // The loose sets come first, so only a numbered simulation folds here.
      const label = source;
      const pluggedNotes = new Set<string>();
      for (const [id, ref] of entries) {
        const motor = same.motors[id];
        if (!motor) continue;
        const sourceSentinel = sentinelRefs.get(ref);
        const keptSentinel = sentinelRefs.get(motor);
        if (sourceSentinel?.kind === 'plugged'
          && (keptSentinel?.kind !== 'plugged' || sourceSentinel.field !== keptSentinel.field)) {
          pluggedNotes.add(joinNotes([label, `: motor “${noteField(ref.designation)}” stated EjectionDelay ${pluggedFieldText(sourceSentinel.field)} and is also plugged (no ejection charge).`], ''));
        }
        if (motor.statedDelay === undefined && ref.statedDelay !== undefined) motor.statedDelay = ref.statedDelay;
        const kept = motor.matchContext;
        if (kept && kept.mountBoreMm === undefined) kept.mountBoreMm = ref.matchContext?.mountBoreMm;
        const physical = ref.matchContext?.physical;
        if (kept && physical) {
          if (!kept.physical) kept.physical = physical;
          else if (![kept.physical, ...(kept.foldedPhysical ?? [])].some(p =>
            p.provenance === physical.provenance && p.loadedMassG === physical.loadedMassG
            && p.dryMassG === physical.dryMassG && p.motorMassG === physical.motorMassG && p.burnTimeS === physical.burnTimeS)) {
            (kept.foldedPhysical ??= []).push(physical);
          }
        }
        if (motor.rktBurnTimeS === undefined && ref.rktBurnTimeS !== undefined) {
          motor.rktBurnTimeS = ref.rktBurnTimeS;
        }
      }
      foldedSources.get(same)!.push({ label, number: g.number! });
      const diagnostics = foldedDiagnostics.get(same)!;
      appendNotes(diagnostics, mountNotes);
      const keptOverhangs = foldedOverhangs.get(same)!;
      for (const [pair, group] of overhangs) {
        const kept = keptOverhangs.get(pair);
        if (kept) {
          for (const mount of group.mounts) {
            if (!kept.mounts.has(mount)) kept.source = 'The file';
            kept.mounts.add(mount);
          }
        } else {
          keptOverhangs.set(pair, group);
        }
      }
      diagnostics.push(...pluggedNotes);
      if (g.number !== null) {
        const own = simulationRecoveryNotes[g.number - 1]!;
        // A simulation that shares this configuration repeats a device caution only when it adds a device to it.
        const keptNumber = cfgSim.get(same)?.number;
        const addsDevice = (kind: string): boolean => {
          if (kind !== 'I11.pro-conditions' && kind !== 'I11.unknown-trigger') return true;
          const kept = keptNumber == null ? undefined : simulationDevices[keptNumber - 1];
          const overridden = keptNumber == null ? undefined : simulationRecovery[keptNumber - 1];
          return cautionDevices(simulationDevices[g.number! - 1]!, kind).some(([serial, code]) => !cautionNames(kept, serial, code)
            && !(cautionNames(designRecoveryDiagnostics, serial, code) && !overridden?.has(serial)));
        };
        for (const e of tierLines(own, noteFlags(own))) {
          if (!addsDevice(e.kind)) continue;
          // Unmatched event text already names its simulation and carries its original tier record.
          if (e.kind === 'I11.unmatched-recovery' || e.kind === 'I11.conflicting-recovery') flagNote(diagnostics, e);
          else flagNote(diagnostics, { ...e, text: joinNotes([label, e.text], ': ') });
        }
      }
      continue;
    }
    const ignitions: Record<string, IgnitionTuple> = {};
    for (const [id, ref] of entries) {
      const ignition = { event: knownIgnitionEvent(ref.ignitionEvent) ?? 'automatic', delay: ref.ignitionDelay ?? 0 } satisfies IgnitionTuple;
      if (sparsify(ignitionDefaults[id]!, ignition)) ignitions[id] = ignition;
    }
    const cfg: LayeredOrkFlightConfig = {
      id: g.number === null ? 'rocksim-design' : `rocksim-sim-${g.number}`,
      // RockSim names a simulation the user never named after its motors,
      // "[A8-0] [A8-5] ", and that would go stale here the moment a motor is
      // changed. Such a name is not kept, so configLabel names the
      // configuration from its motors, live, as desktop does an unnamed one;
      // the note below still quotes it. A name typed in RockSim is kept.
      name: motorLoadoutRefusal ? source : name && !/^(\[[^\]]*\]\s*)+$/.test(name) ? name : null,
      isDefault: configs.length === 0,
      motors: cfgMotors, deployments, separations: {},
      ...(Object.keys(ignitions).length ? { ignitions } : {}),
      ...(motorLoadoutRefusal ? { motorLoadoutRefusal } : {}),
    };
    recordAssignments(cfg.id, assignments);
    seenSets.set(key, [...(seenSets.get(key) ?? []), cfg]);
    foldedSources.set(cfg, []);
    foldedDiagnostics.set(cfg, mountNotes);
    foldedOverhangs.set(cfg, overhangs);
    cfgSim.set(cfg, { number: g.number, name, label: g.number === null ? `The motors listed outside the file's simulations${quoted}` : source });
    if (motorLoadoutRefusal && (g.sets.some(es => text(es, ':scope > EngineCode')
      && stageOfSet(es) === components.length - 1)
      || [...setsPerMount.keys()].some(mount => mount.id && stageOfMount.get(mount.id) === components.length - 1))) {
      refusedBottom.add(cfg);
    }
    configs.push(cfg);
    if (configs.length > MAX_ORK_CONFIGURATIONS) {
      throw new Error(`This file would open as more than ${MAX_ORK_CONFIGURATIONS} flight configurations, past the ${MAX_ORK_CONFIGURATIONS} the app will open. Reduce the simulations in RockSim and save it again.`);
    }
  }
  // Every-delay matching also needs the evidence gathered by folding.
  for (const cfg of configs) for (const ref of Object.values(cfg.motors)) {
    if (!ref.rktEveryDelay) continue;
    const every = rktEveryDelay(ref.designation, ref.manufacturer, ref.matchContext, opts?.catalogue, opts?.legacyRktDefaults);
    ref.delay = every?.delay ?? Infinity;
    if (every?.autoDelay) ref.autoDelay = true;
    else delete ref.autoDelay;
    sentinelRefs.set(ref, { kind: every === null ? 'every-unmatched' : every.autoDelay ? 'every-auto' : 'every',
      ...(every?.defaultNote ? { defaultNote: every.defaultNote } : {}) });
  }
  const stageIndex = Object.fromEntries(stageOfMount);
  const simLabel = (c: OrkFlightConfig): string => cfgSim.get(c)!.label;
  const stagingNotes = new Map<OrkFlightConfig, string[]>();
  for (const cfg of configs) {
    for (const { source, stated, tube, mounts } of foldedOverhangs.get(cfg)!.values()) {
      const names = [...mounts].slice(0, 2).map(mount => `“${noteField(nameOr(mount, 'Motor mount'))}”`);
      cautionNote(foldedDiagnostics.get(cfg)!, 'I12.rocksim-overhang', chargedNote(
        `${source} gives ${showSample(names, mounts.size)} a motor overhang of `
        + `${noticeQuantity('length', stated, units, { against: tube })}. The app uses the tube value of `
        + `${noticeQuantity('length', tube, units, { against: stated })} in every configuration. Check where the motor sits before flying.`));
    }
    const own: string[] = [];
    for (const [id, ignition] of Object.entries(stageIgnitions({ components }, cfg.motors, stageIndex,
      id => sentinelRefs.get(cfg.motors[id]!)?.kind, own, { charge: chargeNote }))) {
      cfg.motors[id]!.ignitionEvent = ignition.event;
      cfg.motors[id]!.ignitionDelay = ignition.delay;
    }
    for (const [id, ref] of Object.entries(cfg.motors)) {
      const noteCount = own.length;
      const ignition = { event: knownIgnitionEvent(ref.ignitionEvent) ?? 'automatic', delay: ref.ignitionDelay ?? 0 } satisfies IgnitionTuple;
      const stated = statedIgnition.get(ref) ?? 0;
      if (stated < 0 && ignition.event !== 'automatic') {
        const stage = components[stageOfMount.get(id) ?? -1];
        const number = cfgSim.get(cfg)?.number ?? null;
        importFlightDelay(stated, 'ignition', nameOr(stage, 'Stage'), own, `${stage?.id ?? ''}:${stated}`, number === null ? undefined : `simulation ${number}`);
      }
      if (stated < 0 && ignition.event === 'automatic') {
        const mount = findNode({ components }, id);
        cautionNote(own, 'I11.pad-ignition-delay', `${simLabel(cfg)}: mount “${noteField(mount ? nameOr(mount, 'Motor mount') : 'Motor mount')}” states an ignition delay of ${stated} s. The app uses Automatic ignition at 0 s. Check when the motor should light before flying.`);
      }
      chargeNoteLines(own.slice(noteCount));
      if (sparsify(ignitionDefaults[id]!, ignition)) (cfg.ignitions ??= {})[id] = ignition;
      else if (cfg.ignitions) delete cfg.ignitions[id];
    }
    stagingNotes.set(cfg, own);
  }
  // Which configuration to open: the first that puts a motor on the launch
  // stage, which is the one that has to light first — importCdx1's choice.
  // The reader cannot see the motor catalogue, so this is a first pick:
  // importApply.planImport opens another when this one's motors cannot load
  // and another's can (seam review of audit 2026-09-22 — 31 real designs,
  // seven of them the owner's, opened on a simulation that could not fly).
  const bottomIdx = components.length - 1;
  const motorsBottom = (c: OrkFlightConfig): boolean =>
    Object.keys(c.motors).some((id) => stageOfMount.get(id) === bottomIdx);
  // Refused rows retain their diagnostics but have no motors. Every other
  // retained row has motors (empty unrefused groups are skipped above).
  // Prefer one of those even when none motors the bottom stage; only open a
  // refused row when all configurations are refused.
  const available = configs.filter((c) => !c.motorLoadoutRefusal && Object.keys(c.motors).length > 0);
  const flyable = available.find(motorsBottom);
  const chosen = flyable ?? available[0] ?? configs[0];
  const bottomName = noteField(nameOr(components[bottomIdx], 'the bottom stage'));
  /**
   * The sentence saying which simulation was opened, as it reads when `c` is
   * the one. For the reader's own pick it is exactly the three cases this
   * wrote before planImport could re-pick; the fourth (`c` motors no bottom
   * stage while another simulation does) is reachable only through that re-pick.
   *
   * AND ONLY WHEN NOTHING THAT MOTORS THE BOTTOM STAGE FLIES (review of the
   * seam fixes). importApply's flyablePick prefers a configuration that motors
   * the bottom stage whenever one can leave the pad, so it lands on one that
   * does not only when every one that does has no loadable motor there. This
   * sentence used to end "switch under Flight configurations to fly one that
   * motors it" — to the configurations just passed over because they cannot
   * fly. It gives the same way out the no-booster case below does instead.
   */
  const openedNoteFor = (c: OrkFlightConfig): string | null => {
    if (Object.keys(c.motors).length === 0) {
      return `${simLabel(c)} was opened with no motors loaded.`;
    }
    if (components.length > 1 && !motorsBottom(c)) {
      const opening = flyable
        ? `${simLabel(c)} puts no motor on ${bottomName}, and no simulation in this file that motors `
          + `${bottomName} has a motor there the app can load. It was opened`
        : refusedBottom.size
          ? `${joinNotes([...refusedBottom].map(simLabel), '; ')} names a motor for ${bottomName}, but its loadout was refused. ${simLabel(c)} was opened`
          : `No simulation in this file puts a motor on ${bottomName}. ${simLabel(c)} was opened`;
      return opening + ` with its lowest stage's motors timed from launch, so ${bottomName} flies along unpowered. `
        + 'Delete that stage in the Design tab to fly without it, or select its mount there and pick a motor.';
    }
    if (configs[0] && !motorsBottom(configs[0]) && c !== configs[0]) {
      const reason = configs[0].motorLoadoutRefusal
        ? 'could not be loaded because its motor assignments were refused'
        : 'in this file puts no motor on the launch stage';
      return `${simLabel(configs[0])} ${reason}. `
        + `${simLabel(c)} was opened instead because it motors the launch stage. Switch under Flight configurations.`;
    }
    if (configs.length > 1) {
      return `This file stores ${engineSims} RockSim simulations with motors, in ${configs.length} `
        + `different motor and recovery settings; each combination is a flight configuration here. ${simLabel(c)} was opened `
        + '— switch under Flight configurations.';
    }
    return null;
  };
  // In the user's unit, as Flight configurations quotes it: this printed the
  // stored metres with a hard-coded "m", so a 500 ft main read "152.4 m".
  const distanceUnit = units?.altitude ?? opts?.distanceUnit ?? INITIAL_UNITS.altitude;
  const diagnosticSerials = new Set([...designRecoveryDiagnostics.cautions.keys(), ...designRecoveryDiagnostics.pro.keys()]);
  for (const serial of designRecoveryDiagnostics.unknownNames.keys()) diagnosticSerials.add(serial);
  const inheritedRecoveryCache = new Map<string, string[]>([['[]', designRecoveryNotes]]);
  // Rebuilt inherited receipts keep their tier flags: a filtered line ("for Drogue" when Main is overridden) has text the
  // design receipt does not, and the tier lookup matches exact text. Exact duplicate records are dropped below.
  const inheritedRecoveryNotes: string[][] = [];
  const recoveryNames = recoveryNodes.map(recoveryNoteName);
  const recoveryNotesFor = (c: OrkFlightConfig): string[] => {
    const number = cfgSim.get(c)?.number;
    const overridden = number == null ? undefined : simulationRecovery[number - 1];
    // Trigger values do not affect inherited diagnostics, only which serials they replace.
    const key = JSON.stringify([...overridden?.keys() ?? []].filter(serial => diagnosticSerials.has(serial)).sort());
    const cachedNotes = inheritedRecoveryCache.get(key);
    let inheritedNotes: string[];
    if (cachedNotes) inheritedNotes = cachedNotes;
    else {
      inheritedNotes = [];
      writeDeploymentNotes(designRecoveryDiagnostics, inheritedNotes, chargeNote, overridden);
      inheritedRecoveryCache.set(key, inheritedNotes);
      inheritedRecoveryNotes.push(inheritedNotes);
    }
    let ownNotes = number == null ? [] : simulationRecoveryNotes[number - 1]!;
    const diagnostics = number == null ? undefined : simulationDevices[number - 1];
    const keepDistinctDevices = (kind: DeviceCaution) => {
      const field = kind === 'I11.pro-conditions' ? 'pro' : 'unknown';
      if (!diagnostics?.[field].size || !designRecoveryDiagnostics[field].size) return;
      const own = cautionDevices(diagnostics, kind);
      const inherited = cautionDevices(designRecoveryDiagnostics, kind).filter(([serial]) => !overridden?.has(serial));
      const withoutCovered = (lines: string[]) => {
        const covered = noteFlags(lines).find(line => line.kind === kind);
        // The copy keeps its records: the next kind is found by them.
        return covered ? carryFlags(lines.filter(line => line !== covered.text), noteFlags(lines).filter(line => line !== covered)) : lines;
      };
      if (inherited.every(([serial, code]) => cautionNames(diagnostics, serial, code))) inheritedNotes = withoutCovered(inheritedNotes);
      else if (own.every(([serial, code]) => cautionNames(designRecoveryDiagnostics, serial, code) && !overridden?.has(serial))) {
        ownNotes = withoutCovered(ownNotes);
      }
    };
    keepDistinctDevices('I11.pro-conditions');
    keepDistinctDevices('I11.unknown-trigger');
    const summary = recoveryNodes.map((n, i) => {
      const d = c.deployments[n.id!] ?? deploymentFor(n);
      const trigger = (d.deployEvent === 'altitude'
        ? 'at ' + deployAltitudeText(d.deployAltitude!, distanceUnit) + ' descending' : d.deployEvent === 'apogee'
          ? 'at apogee' : 'at the ejection charge') + (d.deployDelay ? ' + ' + d.deployDelay + ' s' : '');
      return joinNotes([recoveryNames[i]!, trigger], ' ');
    });
    return [...new Set([...inheritedNotes, ...ownNotes,
      ...(summary.length ? [joinNotes([simLabel(c), ' recovery: ', joinNotes(summary, '; '), '.'], '')] : [])])];
  };
  if (!chosen) {
    notes.push(...designRecoveryNotes);
    if (designRecovery.size) notes.push('Recovery deployment read from the file design defaults.');
  }
  const motors: Record<string, OrkMotorRef> = { ...(chosen?.motors ?? {}) };
  const chosenConfigId = chosen?.id ?? null;

  // Every configuration's own notes, the opened one's in `notes` — in the
  // order they always came: which simulation, its recovery, its sentinels.
  const configNotes: Record<string, string[]> = {};
  const configSources: Record<string, string> = {};
  const delayNoteGroups: string[][] = [];
  for (const c of configs) {
    const folded = foldedSources.get(c)!.map(s => s.label);
    const delayNotes = sentinelNotesFor(c, id => sentinelRefs.get(c.motors[id]!), undefined, false, chargeNote);
    delayNoteGroups.push(delayNotes);
    const own = [openedNoteFor(c), ...recoveryNotesFor(c), ...delayNotes, ...stagingNotes.get(c)!, ...foldedDiagnostics.get(c)!,
      ...(folded.length ? [`Also represents ${joinNotes(folded, '; ')}: the motors, ignition and recovery settings agree.`] : [])]
      .filter((n): n is string => n !== null);
    chargeNoteLines(own);
    configNotes[c.id] = own;
    configSources[c.id] = joinNotes([simLabel(c), ...folded], '; ');
  }

  // THE LAUNCH SITE (board Tier 0 row 80, ruled by Eric 2026-10-11). Each
  // RockSim simulation states <LaunchLatitude>, <LaunchLongitude> and
  // <LaunchAltitude> (degrees, degrees, metres); desktop's RockSim reader
  // reads none of them. Taken from the simulation the reader opens, as the
  // .ork reader takes its site from the opened configuration's simulation
  // (falling back to the first), and handed over in `launch`, so the open
  // merges it, the weather dialog's "This design's site" offers it and the
  // flipped-longitude check runs on it exactly as for a .ork. Only when
  // latitude and longitude are BOTH non-zero and in range: 9 of the 10 .rkt
  // files under docs/ that state a site give longitude 0 (latitudes 37, 44,
  // 45, one 0/0) — a pad on the prime meridian, which the weather fetch would
  // then look up. Such a site is not used, never clamped onto a pole, and the
  // note quotes it. The altitude is the site's elevation, so it comes with the
  // coordinates or not at all, held to the panel's range as a .ork's is.
  // A latitude within 0.001 of π/2 counts as unset, exactly like a 0 (board
  // row 82, Eric 2026-10-11): 1.571 is 90° written in radians, and 1,041
  // simulations in 89 corpus files carry it, all but three of them (one file,
  // estes_alpha.rkt, longitude −101.593) with no longitude or a longitude of 0.
  // So does a latitude within 0.001 of 90, the same figure in degrees: 1,486
  // simulations in 155 corpus files carry 89.999980470084, 90.0000016695222 or
  // 90. — none beside a non-zero longitude today, but the first and the last
  // are in range and would put the pad at the pole. No corpus file carries a
  // negative latitude of either form, so the South Pole is read as written.
  // Read past `num`, whose unreadable-number note would say the import "used
  // its own default" — the note below says what happened instead.
  const siteNoteGroups: string[][] = [];
  // Candidate coordinates are document evidence, shared by every loadout.
  const sites = new Map(simEls.map(sim => {
    const latitude = launchField(sim, 'LaunchLatitude');
    const longitude = launchField(sim, 'LaunchLongitude');
    const elevation = launchField(sim, 'LaunchAltitude');
    return [sim, { site: { latitudeDeg: latitude.value, longitudeDeg: longitude.value },
      altitude: elevation.value, latitude, longitude, elevation }] as const;
  }));
  const candidateSites = [...sites.values()].map(({ site }) => site).filter(usableSite);
  const designGuide = launchField(design, 'LaunchGuideLength');
  const guides = simEls.map(sim => {
    const field = launchField(sim, 'LaunchGuideLen');
    const last = field.readings.at(-1);
    // Dec21:BX-22. Corroborate metres before assuming millimetres. A
    // matching copy in this simulation takes precedence over the design.
    const mmCopy = last && field.readings.find(reading =>
      reading !== last && Math.abs(reading.value - last.value * LEN) <= 0.01);
    const metreCopy = last && field.readings.some(reading =>
      reading !== last && Math.abs(reading.value * LEN - last.value) <= 0.01);
    const corroborated = !metreCopy && Math.abs(field.value * LEN - designGuide.value) <= 0.01;
    const metres = mmCopy ? mmCopy.value / LEN : corroborated ? field.value : field.value / LEN;
    return { ...field, stated: last?.raw ?? field.raw, metres: usableRktGuideLength(metres) ? metres : undefined };
  });
  const hasGuideFields = designGuide.raw !== undefined || guides.some(guide => guide.raw !== undefined);
  const hasUsableGuide = guides.some(guide => guide.metres !== undefined);
  // Recognize the minimal export shape already shipped, without changing its bytes.
  const exportDesignFields = new Set(['Name', 'StageCount', 'Stage3Mass', 'Stage2Mass', 'Stage1Mass',
    'Stage3CG', 'Stage2CGAlone', 'Stage1CGAlone', 'UseKnownMass', 'Stage3Parts', 'Stage2Parts', 'Stage1Parts', 'SimulationEventList']);
  const exportSimFields = new Set(['SimulationName', 'Stage1Engines', 'Stage2Engines', 'Stage3Engines', 'SimulationEvents']);
  const ownLaunchShape = !hasGuideFields && text(root, ':scope > FileVersion') === '4'
    && design.querySelector(':scope > Stage1Parts') !== null && simEls.length <= 1
    && Array.from(design.children).every(el => exportDesignFields.has(el.tagName))
    && simEls.every(sim => sim.querySelector(':scope > Stage1Engines') !== null
      && Array.from(sim.children).every(el => exportSimFields.has(el.tagName)));
  const readSite = (chosen: OrkFlightConfig | undefined) => {
    const notes: string[] = [];
    siteNoteGroups.push(notes);
    const openedSim = (chosen ? cfgSim.get(chosen)?.number : null) ?? null;
    const siteSim = openedSim !== null ? simEls[openedSim - 1] : simEls[0];
    let launch: OrkImportResult['launch'];
    let launchSiteRefused = false;
    let longitudeCheck: OrkImportResult['longitudeCheck'];
    const location = 'under Launch conditions on Motors & Configuration';
    const otherConditions = 'The app reads no other launch condition from a .rkt.';
    const launchSummary = (text: string) => flagNote(notes, { kind: 'I24.rkt-launch', tier: 'information', text });
    if (siteSim) {
      const { site, altitude: alt, latitude, longitude, elevation } = sites.get(siteSim)!;
      const source = openedSim !== null && chosen ? simLabel(chosen) : 'Simulation 1';
      if (usableSite(site)) {
        launch = { latitudeDeg: site.latitudeDeg, longitudeDeg: site.longitudeDeg };
        if (Number.isFinite(alt)) {
          launch.launchAltitudeM = importLaunchValue(alt, SITE_ALTITUDE_M_RANGE,
            { what: 'site altitude', field: 'Site altitude', show: (x, against) => noticeQuantity('altitude', x, units, { against }),
              showField: opts?.distanceUnit === undefined ? undefined : (x) => deployAltitudeText(x, distanceUnit) }, notes);
        }
        // Row 44 A: the same offline check a .ork open runs on its simulations.
        // The opened site cannot be its own opposite-sign sibling.
        longitudeCheck = checkFileLongitude(site, candidateSites);
        if (longitudeCheck) notes.push(fileLongitudeNote(longitudeCheck,
          chosen ? cfgSim.get(chosen)?.name || `Simulation ${cfgSim.get(chosen)?.number ?? 1}` : 'Simulation 1',
          opts?.horizontalDistanceUnit ?? units.distance));
      } else {
        const latRaw = latitude.raw;
        const lonRaw = longitude.raw;
        if (latRaw !== undefined || lonRaw !== undefined) {
          // What the file carried, as it carried it: a number as a number, an
          // unreadable one quoted, a missing one named.
          const said = (raw: string | undefined, v: number, what: string): string => raw === undefined ? `no ${what}`
            : Number.isFinite(v) ? `${what} ${String(v)}°` : `${what} “${noteField(raw.trim(), 40)}”`;
          // The reader names the refused site; the browser separately explains
          // the conditions it retains (retainedLaunchNote).
          cautionNote(notes, 'I24.site-retained', `${source} states its launch site as `
            + `${said(latRaw, site.latitudeDeg, 'latitude')}, ${said(lonRaw, site.longitudeDeg, 'longitude')}`
            + `${Number.isFinite(alt) ? `, site altitude ${noticeQuantity('altitude', alt, units)}` : ''}; `
            + (radianLatitude(site.latitudeDeg) || poleLatitude(site.latitudeDeg)
              ? `that latitude looks unset — it is ${radianLatitude(site.latitudeDeg)
                ? 'π/2, 90° written in radians' : '90°, the North Pole'}, a figure many RockSim files carry in `
                + 'place of a site. The app takes a site only when its latitude and longitude are both non-zero and in '
                + 'range and the latitude is not 90° (or π/2).'
              : 'the app takes a site only when its latitude and longitude are both non-zero and in range.')
            + ' No launch site was taken from this record. Check the launch conditions before flying.');
          launchSiteRefused = true;
        }
      }
      for (const [field, label, setting] of [[latitude, 'latitude', 'Latitude'], [longitude, 'longitude', 'Longitude'],
        [elevation, 'site altitude', 'Site altitude']] as const) {
        if (field.unreadable === undefined || (field !== elevation && launchSiteRefused && !Number.isFinite(field.value))) continue;
        const kept = launch && Number.isFinite(field.value)
          ? `uses the last readable ${label} in this record`
          : `keeps the ${setting} that Launch conditions already have`;
        cautionNote(notes, 'I24.site-retained', `${source} has an unreadable ${label} (“${field.unreadable}”). The app ${kept}. Check the launch site before flying.`);
      }
      const representative = `Simulation ${openedSim ?? 1}`;
      const retainedAltitude = launch?.launchAltitudeM ?? alt;
      for (const folded of chosen ? foldedSources.get(chosen)! : []) {
        const incoming = sites.get(simEls[folded.number - 1]!)!;
        for (const [field, label, used] of [
          [incoming.latitude, 'latitude', launch?.latitudeDeg],
          [incoming.longitude, 'longitude', launch?.longitudeDeg],
          [incoming.elevation, 'site altitude', launch?.launchAltitudeM],
        ] as const) {
          if (field.unreadable === undefined) continue;
          const display = used == null ? undefined : label === 'site altitude' ? noticeQuantity('altitude', used, units) : `${noticeNumber(used, 6)}°`;
          const kept = display === undefined ? `keeps the ${label} setting`
            : `uses ${representative}’s ${label} of ${display}`;
          cautionNote(notes, 'I24.folded-site', joinNotes([folded.label, ` has an unreadable ${label} (“${field.unreadable}”). The shared configuration ${kept}.`], ''));
        }
        const coordinatesDiffer = String(incoming.site.latitudeDeg) !== String(site.latitudeDeg)
          || String(incoming.site.longitudeDeg) !== String(site.longitudeDeg);
        const altitudeDiffers = incoming.altitude !== alt && !Object.is(incoming.altitude, alt)
          && incoming.altitude !== retainedAltitude && !Object.is(incoming.altitude, retainedAltitude);
        if (!coordinatesDiffer && !altitudeDiffers) continue;
        const describe = (coordinates: typeof site, other: typeof site, altitude: string) => {
          const coordinate = (degrees: number, otherDegrees: number) => {
            if (!Number.isFinite(degrees)) return 'unset';
            const display = noticeNumber(degrees, 6);
            return `${degrees !== otherDegrees && display === noticeNumber(otherDegrees, 6) ? String(degrees) : display}°`;
          };
          return [coordinatesDiffer ? `latitude ${coordinate(coordinates.latitudeDeg, other.latitudeDeg)}, longitude ${coordinate(coordinates.longitudeDeg, other.longitudeDeg)}` : '',
            altitudeDiffers ? altitude : ''].filter(Boolean).join(', ');
        };
        const describeAltitude = (height: number | undefined) => height === undefined || !Number.isFinite(height)
          ? 'unset' : noticeQuantity('altitude', height, units);
        const retainedDisplay = describeAltitude(retainedAltitude);
        const incomingDisplay = describeAltitude(incoming.altitude);
        const altitudeDifference = retainedAltitude !== undefined && incoming.altitude !== retainedAltitude && incomingDisplay !== 'unset'
          && (incomingDisplay === retainedDisplay
            || noticeQuantity('altitude', incoming.altitude, units, { against: retainedAltitude }).startsWith('just '))
          ? `a slightly ${incoming.altitude > retainedAltitude ? 'higher' : 'lower'} site altitude`
          : `site altitude ${incomingDisplay}`;
        const difference = describe(incoming.site, site, altitudeDifference);
        const representativeSite = describe(site, incoming.site, `site altitude ${retainedDisplay}`);
        const kept = launch ? `kept ${representative}’s ${representativeSite}`
          : `took no launch site from ${representative}, which stated ${representativeSite}`;
        cautionNote(notes, 'I24.folded-site', joinNotes([folded.label, ` stated ${difference}. The shared configuration ${kept}. Check the launch site before flying.`], ''));
      }
      const guide = chosen && openedSim === null ? undefined : guides[(openedSim ?? 1) - 1];
      const guideM = guide?.metres;
      if (guideM !== undefined) {
        launch = { ...launch, launchRodLengthM: guideM };
        const different = guides.filter(other => other.metres !== undefined && !sameRktGuideLength(other.metres, guideM)).length;
        const fieldsRead = launch.latitudeDeg === undefined ? otherConditions
          : `The app reads no other launch condition from a .rkt than the guide length and the launch site's ${launch.launchAltitudeM === undefined
            ? 'latitude and longitude' : 'latitude, longitude and site altitude'}.`;
        notes.push(`${source} states a guide length of ${rktGuideLengthText(guideM, opts?.units?.length)}. The app set Rod length to that value ${location}.`
          + (different ? ` ${different} other simulation${different === 1 ? ' states' : 's state'} a different guide length.` : '')
          + ` ${fieldsRead} Check wind and Rod angle before flying.`);
        if (guide?.unreadable !== undefined) cautionNote(notes, 'I24.guide-length', `${source} has an unreadable guide length (“${guide.unreadable}”). The app uses the readable length in this record for Rod length ${location}.`);
      } else if (hasGuideFields && guide && (guide.stated !== undefined || !hasUsableGuide)) {
        const stated = guide.stated === undefined ? 'does not state a guide length'
          : `states an unusable guide length (“${noteField(guide.stated, 40)}”)`;
        cautionNote(notes, 'I24.guide-length', `${source} ${stated}. Check Rod length ${location} before flying.`);
      } else if (hasGuideFields && !guide) {
        cautionNote(notes, 'I24.guide-length', `The motors listed outside the file’s simulations have no guide length of their own. Check Rod length ${location} before flying.`);
      }
      for (const folded of chosen ? foldedSources.get(chosen)! : []) {
        const incoming = guides[folded.number - 1]!;
        if (incoming.metres === undefined && incoming.stated !== undefined) {
          cautionNote(notes, 'I24.folded-guide', joinNotes([folded.label, ` states an unusable guide length (“${noteField(incoming.stated, 40)}”). Check Rod length ${location} before flying.`], ''));
        } else if (incoming.unreadable !== undefined) {
          cautionNote(notes, 'I24.folded-guide', joinNotes([folded.label, ` has an unreadable guide length (“${incoming.unreadable}”). Check Rod length ${location} before flying.`], ''));
        }
      }
      if (guideM === undefined && launch?.latitudeDeg !== undefined) {
        // S1b-g5: loose motors can borrow Simulation 1's site without borrowing its guide.
        const guideUse = !guide && guides[0]?.metres !== undefined
          ? '. Its guide length was not applied to these motors.' : ', but no usable guide length.';
        launchSummary(`${source} supplied the launch site${guideUse} ${otherConditions} Check Rod length, wind and Rod angle ${location} before flying.`);
      } else if (guideM === undefined && !ownLaunchShape) {
        launchSummary(hasUsableGuide || candidateSites.length
          ? 'The app reads only the launch site and the guide length from a .rkt. Neither was usable for the opened configuration.'
          : 'The app reads only the launch site and the guide length from a .rkt, and this file states neither usable.');
      }
    } else if (designGuide.raw !== undefined) {
      flagNote(notes, { kind: 'I24.guide-length', tier: 'information', text: 'The design states a guide length. The app uses a simulation’s guide length only, and this file has no simulation.' });
    } else if (!ownLaunchShape) {
      launchSummary('The app reads only the launch site and the guide length from a .rkt, and this file states neither usable.');
    }
    return { data: { launch, ...(launchSiteRefused ? { launchSiteRefused: true as const } : {}), longitudeCheck }, notes };
  };
  const configLaunch: NonNullable<OrkImportResult['configLaunch']> = {};
  for (const config of configs) {
    const site = readSite(config);
    configLaunch[config.id] = site.data;
    const simulation = cfgSim.get(config)!.number;
    if (hasUsableGuide && simulation !== null) {
      const folded = foldedSources.get(config)!;
      const sources = [simulation, ...folded.map(source => source.number)];
      const limited = limitStatedGuides(sources.map(number => ({ simulation: number, lengthM: guides[number - 1]!.metres ?? null })));
      config.statedGuides = limited.guides;
      if (limited.note) flagNote(site.notes, limited.note);
    }
    chargeNoteLines(site.notes);
    configNotes[config.id] = [...new Set([...configNotes[config.id]!, ...site.notes])];
  }
  const fallbackSite = chosen ? undefined : readSite(undefined);
  const { launch, launchSiteRefused, longitudeCheck } = chosen ? configLaunch[chosen.id]! : fallbackSite!.data;
  if (chosen) notes.push(...configNotes[chosen.id]!);
  else notes.push(...fallbackSite!.notes);

  // Last, because the engine-set and deployment readers above record into the
  // same map. No cause is claimed: none of the 843 readable corpus files carries
  // a non-decimal number, so there is no evidence of what writes one.
  if (unreadable.size > 0) {
    cautionNote(notes, 'I04.unreadable-numbers', `Could not read ${unreadable.size} number${unreadable.size === 1 ? '' : 's'} in this file. `
      + `Check these fields before trusting any result. ${[...unreadable].map(([tag, raw]) => `<${tag}> “${noteField(raw)}”`).join(', ')}. `
      + 'The importer keeps a readable value for the same field when available and uses its usual fallback otherwise. '
      + 'Use a plain decimal with a period, such as 2.5.');
  }

  // The part limit (board row 84): refused here, before a motor is matched or the kernel builds anything.
  refuseTooManyParts(components);
  const placedTree = recordCurrentPlacement(sanitizeTree({ name, components }, notes, units));
  const linkedTree = chargeMarks.size ? restoreChargeFileLinks(placedTree, chargeMarks,
    importedPartElements, 'SerialNo', chargeRecoveryIds, notes) : placedTree;
  const tree: FlightTree = { ...linkedTree,
    ...(Object.keys(ignitionDefaults).length ? { ignitionDefaults } : {}) };
  const autoDevices = new Map<'information' | 'caution', Map<string, string[]>>();
  for (const node of recoveryIn(tree.components)) {
    if (!node.id || !autoRecoveryIds.has(node.id)) continue;
    const nominal = kernelRecoveryCd(node);
    const hole = nnum(node, 'spillHoleDiameter', 0);
    const vent = node.type === 'parachute' && hole > 0 ? flownCanopyVent(node, hole) : null;
    const cd = nominal * (vent?.areaFraction ?? 1);
    const tier = Math.abs(cd - 0.75) > 0.75 * 0.2 + Number.EPSILON ? 'caution' : 'information';
    const choice = `${noticeNumber(nominal, 4)}${vent ? ` (${noticeNumber(cd, 2)} with its spill hole)` : ''}, `
      + (numOpt(node, 'cd') === undefined ? 'the app’s automatic value' : 'the catalogue value');
    const byValue = autoDevices.get(tier) ?? new Map<string, string[]>();
    const names = byValue.get(choice) ?? [];
    names.push(`“${noteField(nameOr(node, node.type))}”`);
    byValue.set(choice, names);
    autoDevices.set(tier, byValue);
  }
  for (const [tier, byValue] of autoDevices) {
    const devices = [...byValue].map(([choice, names]) => {
      const shown = [...new Set(names)];
      const count = names.length === shown.length ? '' : ` (${names.length} devices)`;
      return `${showSample(shown.slice(0, NOTE_NAME_LIMIT), shown.length, ' and ')}${count} ${names.length > 1 ? 'fly' : 'flies'} at ${choice}.`;
    }).join(' ');
    flagNote(notes, { kind: 'I04.auto-recovery-cd', tier, text: 'RockSim writes 0.75 when no drag coefficient was entered. '
      + devices + (tier === 'caution' ? ' If you entered 0.75 yourself, type it again under the part’s Drag coefficient.' : '') });
  }
  const recoveryPinIds = new Set(recoveryNodes.filter(node => recoveryStatedMass.has(node)).map(node => node.id));
  const pinnedRecovery = recoveryIn(tree.components).filter(node => recoveryPinIds.has(node.id));
  if (pinnedRecovery.length) {
    // Compare each sanitized equivalent device's own mass, independently of
    // ancestor overrides or cluster multiplicity. The existing diagnostic
    // reader clears overrides on a copy and uses the mass panel's kernel API;
    // it never resets or alters an existing flown handle.
    const estimates = readAuditMasses({ components: [{ type: 'stage', children: [{ type: 'bodytube',
      children: pinnedRecovery.map(node => ({ ...node, children: undefined })),
    }] }] });
    const light = pinnedRecovery.flatMap(node => {
      const estimate = estimates[node.id!];
      const pinned = numOpt(node, 'overrideMass');
      if (estimate == null || pinned === undefined || pinned >= 0.1 * estimate || noticeEqual(pinned, 0.1 * estimate)) return [];
      return [{ node, estimate, pinned }];
    });
    if (light.length) {
      // Which way the CG moves depends on where each device sits against the
      // LOADED rocket's CG, and the motor (which can move the CG past the
      // device) is not known while the file is read (closure review r2: an
      // unloaded CG named the wrong direction). Say both cases plainly.
      const lines = light.map(({ node, estimate, pinned }) => `“${noteField(nameOr(node, node.type))}”: the mass pinned from RockSim's CalcMass for ${nnum(node, 'rktRecoveryCount', 1)} ${node.type === 'parachute' ? 'canopies' : 'streamers'} is ${noticeQuantity('mass', pinned, units, { against: 0.1 * estimate })}, `
        + `less than a tenth of the ${noticeQuantity('mass', estimate, units)} the app calculates from its dimensions and materials`);
      cautionNote(notes, 'I18.recovery-mass-pinned', `${lines.join('; ')}. `
        + 'Too little recovery mass puts the CG in the wrong place: for a device ahead of the CG with the motor loaded, the CG sits too far aft and the shown stability margin is smaller than the rocket really has; for a device behind it, the CG sits too far forward and the margin shown is larger than the rocket really has. '
        + 'The app still uses the pinned mass. Enter the measured total recovery mass, or clear Mass under Overrides on each named device to use the app’s own calculation. Check mass, CG and stability before flying.');
    }
  }
  return {
    sourceFormat: 'rkt',
    ...(newerFormat ? { newerFormat } : {}),
    name,
    hasRocketName: !!fileRocketName?.trim(),
    // The limits table (audit 2026-09-22), applied where its notes still reach
    // the import banner: a <FinCount> of 70000 made the side view throw and took
    // the whole app down, a <TubeCount> of 100000 held the 3D view for 19 s, and
    // a <ShroudLineCount> of 1000000 made a 540 kg parachute. Each repair is
    // named in one note.
    tree,
    motors,
    ignored: [...ignored],
    notes,
    // Every producer's record: the opened configuration's lines and every
    // other configuration's (configNotes), which planImport may swap in.
    noteTiers: uniqueNoteRecords([notes, designRecoveryNotes, ...inheritedRecoveryNotes, ...simulationRecoveryNotes, ...siteNoteGroups, ...delayNoteGroups, ...stagingNotes.values(), ...foldedDiagnostics.values()].flatMap(noteFlags)),
    ...(measured ? { measured } : {}),
    ...(launch ? { launch } : {}),
    ...(launchSiteRefused ? { launchSiteRefused: true as const } : {}),
    ...(longitudeCheck ? { longitudeCheck } : {}),
    configs,
    chosenConfigId,
    configSources,
    configNotes,
    configLaunch,
    ...(configs.some(cfg => Object.values(cfg.motors).some(ref => ref.rktEveryDelay)
      || new Set(Object.keys(cfg.motors).map(id => stageOfMount.get(id))).size > 1) ? {
      rktStaging: { ...(opts?.legacyRktDefaults ? { legacyDefaults: true as const } : {}),
        stageOfMount: stageIndex, sentinels: Object.fromEntries(configs.map(cfg => [
        cfg.id, Object.fromEntries(Object.entries(cfg.motors).flatMap(([id, ref]) => {
          const sentinel = sentinelRefs.get(ref);
          return sentinel ? [[id, sentinel] as const] : [];
        })),
      ])) },
    } : {}),
  };
}

/**
 * RockSim's plugged sentinel for <EjectionDelay> — what RockSim itself writes,
 * and what the exporter below writes for a plugged motor.
 */
const RKT_PLUGGED_DELAY = -2;
/** RockSim's "every delay" sentinel — see rktEjectionDelay. */
const RKT_EVERY_DELAY = -1;

/**
 * An engine set's <EjectionDelay>: a delay in seconds, or one of RockSim's two
 * SENTINELS (audit 2026-09-22), which until then were passed through as delays.
 *
 * Neither is documented; both are pinned from the 939-file corpus
 * (G:/Documents/Dropbox/Rocksim Designs) by the NAME RockSim gives the stored
 * simulation that carries each:
 *   −2 → "[A8-P]", "[A8-None]", "[A8-Plugged]": no ejection charge. 3,250 sets.
 *   −1 → "[H128W-*]": RockSim's multi-delay run, which flies EVERY listed delay
 *        (<MultiDelayCount>3, <DelayTime>6.,10.,14.) and reports the longest as
 *        its <TimeToEject>. 1,113 sets.
 * As delays, both scheduled the charge before burnout, so the kernel fired it AT
 * burnout: 159 of the 939 files load a motor with one, 64 of them with a
 * recovery device on the ejection charge (Apogee_Avion/Avion.rkt,
 * Wildman/darkstar4.rkt), and the reference C6 rocket's apogee fell from 331.8
 * to 168.1 m. Any other negative is read as plugged too: a delay cannot be one.
 *
 * The literal "Infinity" is plugged as well. This app's own .rkt export wrote
 * it for a plugged motor through v0.137, and Number() of it is not finite, so
 * xmlNum read it back as 0 s — every chute on ejection then deployed at burnout.
 */
export function rktEjectionDelay(raw: string): number | 'legacy' | undefined {
  return /^\+?inf/i.test(raw) ? 'legacy' : finiteDecimal(raw);
}

export function rktDelayValue(statedDelay: number | 'legacy'): number | 'every' | 'plugged' {
  return statedDelay === RKT_EVERY_DELAY ? 'every'
    : statedDelay === 'legacy' || statedDelay < 0 ? 'plugged' : Number.isFinite(statedDelay) ? statedDelay : 0;
}

/**
 * What RockSim's "every delay" (−1) loads as: the motor browser's default pick
 * for the catalogue motor, so an imported motor starts where a picked one
 * would. That is its longest prescribed delay in the CATALOGUE, which need not
 * be the delay RockSim's own multi-delay run reports: that run flies the list
 * in RockSim's motor data (an H128W: 6, 10 and 14 s there, 4–10 s at
 * thrustcurve.org, so RockSim reports 14 and this takes 10). For a motor that
 * lists NO numeric delay
 * (KBA's letter-coded "M" / "S,M,L" since the row-363 fix), it is "Auto (optimal)":
 * the flag, plus the browser's provisional first flight. `defaultDelay` is null
 * only when `delayOptions` is empty, so that flight — the browser's
 * `finite[finite.length - 1] ?? 0` — is 0 s; App then re-flies at the optimum.
 * This read recorded 0 s as the DELAY until the seam review of audit
 * 2026-09-22, so the charge fired at burnout (the Cheetah with a G135R
 * deployed at 250.9 m/s, against 0.87 m/s on Auto).
 *
 * Matched the way motorMatch will match the same reference (designation and
 * maker, no diameter: a .rkt carries none). null when the catalogue has no
 * such motor, which the reader keeps plugged. Exported for the test that pins
 * it to the browser.
 */
export function rktEveryDelay(
  designation: string, manufacturer: string,
  context?: MotorMatchContext,
  catalogue?: MotorDbEntry[], legacyDefault = false,
): { delay: number; autoDelay?: true; defaultNote?: string } | null {
  const m = findDbMotor(designation, undefined, catalogue, manufacturer, context, legacyDefault);
  if (!m) return null;
  const dflt = legacyDefault ? legacyRktDefaultDelay(m) : defaultDelay(m);
  const defaultNote = legacyDefault || dflt === null ? undefined : rktDefaultNote(m, dflt);
  return dflt !== null ? { delay: dflt, ...(defaultNote ? { defaultNote } : {}) } : { delay: 0, autoDelay: true };
}

/**
 * RockSim `<SimulationEventList>` → each recovery device's deployment trigger.
 *
 * WHY THIS EXISTS. Until v0.098 nothing read this list, so EVERY device fell to
 * the kernel default and a dual-deploy design flew with drogue and main opening
 * together at ejection. On Eric's own `4in WM Extreme.rkt` that is not his
 * rocket: the file says the main opens at 152.4 m (500 ft) and the drogue at
 * apogee, and simulating both from apogee gives a descent that never happens.
 * Three of the ten corpus files are dual-deploy (mains at 152.4 / 213.36 /
 * 237.744 m). Found by the 2026-09-03 format audit.
 *
 * THE TYPE CODES ARE NOT DOCUMENTED AND OPENROCKET NEVER READ THEM, so they are
 * pinned from the corpus rather than guessed — 13 `.rkt` files, 2026-09-03:
 *   1  → ejection charge      (TubeFins2's only chute; 2,4-D's 1st-stage streamer)
 *   2  → ejection + `DeplyTime` seconds  (2,4-D's 1st-stage main, DeplyTime 2)
 *   4  → apogee               (every drogue, and every single-chute sport model)
 *   5  → altitude, descending, at `DeployAltitude`  (every main: 152.4, 213.36,
 *        228.6, 237.744, 457.2 m — all plausible real main-deployment heights)
 *   0  → an EMPTY SLOT: RockSim writes a fixed-size array and pads it with
 *        `PartSerialNo` 0. Skipped, not mapped.
 *   28 → seen on four chutes of one file with no altitude or time. Meaning
 *        unknown, so it is LEFT ALONE (kernel default) and named in a note
 *        rather than guessed — a wrong deployment event is worse than none.
 *
 * Lists are scoped to the design or ONE simulation. Missing entries inherit
 * the design, then kernel defaults; never another simulation.
 */
interface RktDeploymentNotes {
  unmatched?: ImportNote;
  cautions: Map<string, string[]>;
  pro: Map<string, string>;
  unknown: Map<number, Set<string>>;
  unknownNames: Map<string, string>;
}
const newDeploymentNotes = (): RktDeploymentNotes => ({
  cautions: new Map(), pro: new Map(), unknown: new Map(), unknownNames: new Map(),
});

type DeviceCaution = 'I11.pro-conditions' | 'I11.unknown-trigger';
/** What a device caution is about: the device, and for an unknown code also the code. */
const cautionDevices = (notes: Pick<RktDeploymentNotes, 'pro' | 'unknown'>, kind: DeviceCaution): [serial: string, code?: number][] =>
  kind === 'I11.pro-conditions' ? [...notes.pro.keys()].map(serial => [serial])
    : [...notes.unknown].flatMap(([code, serials]) => [...serials].map((serial): [string, number] => [serial, code]));
const cautionNames = (notes: Pick<RktDeploymentNotes, 'pro' | 'unknown'> | undefined, serial: string, code?: number): boolean =>
  !!notes && (code === undefined ? notes.pro.has(serial) : !!notes.unknown.get(code)?.has(serial));

/** Filter parsed diagnostics by overridden serial, without querying the XML again. */
const writeDeploymentNotes = (
  diagnostics: RktDeploymentNotes, notes: string[], charge: (length: number) => void, overridden?: ReadonlyMap<string, RktTrigger>,
): void => {
  if (diagnostics.unmatched) {
    charge(diagnostics.unmatched.text.length + 1);
    flagNote(notes, diagnostics.unmatched);
  }
  for (const [serial, own] of diagnostics.cautions) {
    if (overridden?.has(serial)) continue;
    for (const line of own) charge(line.length + 1);
    appendNotes(notes, own);
  }
  const pro = new Set([...diagnostics.pro].filter(([serial]) => !overridden?.has(serial)).map(([, name]) => name));
  const unknown: number[] = [];
  const affected = new Set<string>();
  for (const [code, serials] of diagnostics.unknown) {
    let applies = false;
    for (const serial of serials) {
      if (overridden?.has(serial)) continue;
      affected.add(serial);
      applies = true;
    }
    if (applies) unknown.push(code);
  }
  if (pro.size) cautionNote(notes, 'I11.pro-conditions', chargedJoin([
    'RockSim Pro conditions for ', chargedJoin([...pro].slice(0, NOTE_NAME_LIMIT).map(name => `“${name}”`), ', ', charge),
    pro.size > NOTE_NAME_LIMIT ? ` and ${pro.size - NOTE_NAME_LIMIT} more` : '', ' are not supported; '
    + 'only the simple deployment trigger is read. Check the deployment settings before flying.',
  ], '', charge));
  if (unknown.length) {
    const listed = unknown.slice(0, 5).sort((a, b) => a - b);
    const remaining = unknown.length - listed.length;
    const names = showSample([...affected].slice(0, NOTE_NAME_LIMIT)
      .map(serial => `\u201c${diagnostics.unknownNames.get(serial)!}\u201d`), affected.size);
    const devices = affected.size === 1 ? `One recovery device (${names}) uses` : `${affected.size} recovery devices (${names}) use`;
    const codes = unknown.length === 1 ? 'a RockSim deployment code' : 'RockSim deployment codes';
    cautionNote(notes, 'I11.unknown-trigger', chargedJoin([
      `${devices} ${codes} this app does not recognise (${listed.join(', ')}${remaining ? ` and ${remaining} more code${remaining === 1 ? '' : 's'}` : ''}). `,
      'The app skips those triggers. Check the deployment settings before flying.',
    ], '', charge));
  }
};

const readDeploymentEvents = (
  scope: XmlElement,
  serialToNode: Map<string, ComponentNode>,
  notes: string[],
  num: NumReader,
  units: UnitSelection,
  serialOf: (el: XmlElement) => string | null,
  source: string,
  ambiguousSerials: ReadonlySet<string>,
  deviceName: (node: ComponentNode) => string,
  charge: (length: number) => void,
  diagnostics: RktDeploymentNotes,
): Map<string, RktTrigger> => {
  const seen = new Map<string, RktTrigger>();
  const statedTriggers = new Map<string, string>();
  const ambiguous = new Set<string>();
  const conflicts = new Map<string, Set<string>>();
  const unmatched = { count: 0, entries: [] as (string | null)[] };
  const unmatchedSerials = new Set<string | null>();
  let unmatchedEvents = 0;
  const recordUnmatched = (serial: string | null) => {
    unmatchedEvents++;
    if (unmatchedSerials.has(serial)) return;
    unmatchedSerials.add(serial);
    recordSample(unmatched, () => serial === null ? null : `“${noteField(serial)}”`);
  };
  const describe = (t: RktTrigger) => t.deployEvent === 'altitude'
    ? `at ${noticeQuantity('altitude', t.deployAltitude!, units)} descending`
    : t.deployEvent === 'apogee' ? 'at apogee'
      : `at the ejection charge${t.deployDelay ? ` + ${t.deployDelay} s` : ''}`;
  const statedTrigger = (t: RktTrigger | number) => {
    if (typeof t === 'number') return `unknown event type ${t}`;
    if (t.altitudeFallback === 'missing') return 'at an unstated altitude';
    if (t.altitudeFallback) return `at ${noticeQuantity('altitude', t.altitudeFallback.value, units)} descending`;
    if (t.rejectedDelay !== undefined) return `at the ejection charge with a stated delay of ${t.rejectedDelay} s`;
    return describe(t);
  };
  const triggerKey = (t: RktTrigger | number) => JSON.stringify(t);
  const ownNotes = (serial: string): string[] => {
    let own = diagnostics.cautions.get(serial);
    if (!own) { own = []; diagnostics.cautions.set(serial, own); }
    return own;
  };
  for (const ev of Array.from(scope.querySelectorAll(':scope > SimulationEventList > SimulationEvent, :scope > SimulationEvents > SimulationEvent'))) {
    if (num(ev, 'Type', 0) === 0) continue;
    const serial = serialOf(ev);
    if (!serial || serial === '0') {
      recordUnmatched(null);
      continue;
    }
    if (ambiguous.has(serial)) continue;
    const node = serialToNode.get(serial);
    if (!node) {
      recordUnmatched(serial);
      continue;
    }
    if (ambiguousSerials.has(serial)) {
      cautionNote(ownNotes(serial), 'I11.ambiguous-recovery', `Duplicate component serial “${noteField(serial)}” makes this recovery assignment ambiguous; its trigger was ignored. The affected devices keep their design or default deployment, which can open at a different time. Set recovery on each device before flying.`);
      ambiguous.add(serial);
      continue;
    }
    // S1b-b9 and S1b-9: inspect every active event, even duplicates, and ignore unreadable tokens.
    const hasProCondition = Array.from(ev.children).some((field) =>
      /^Test(?:Type|Condition|Value)/.test(field.tagName)
      && (field.textContent ?? '').split(',').some((raw) => {
        const value = parseDecimal(raw);
        return Number.isFinite(value) && value !== 0 && !(field.tagName === 'TestType' && value === 28);
      }));
    if (num(ev, 'ProEvent', 0) !== 0 || hasProCondition) diagnostics.pro.set(serial, deviceName(node));
    const previous = seen.get(serial);
    const t = rktTrigger(ev, num);
    if (previous) {
      const sameFallback = (previous.altitudeFallback || previous.rejectedDelay !== undefined)
        && t && typeof t !== 'number' && !t.altitudeFallback && t.rejectedDelay === undefined && describe(t) === describe(previous);
      if (t !== null && !sameFallback && statedTriggers.get(serial) !== triggerKey(t)) {
        const discarded = conflicts.get(serial) ?? new Set<string>();
        discarded.add(statedTrigger(t));
        conflicts.set(serial, discarded);
      }
      continue;
    }
    if (t === null) continue;
    if (typeof t === 'number') {
      const serials = diagnostics.unknown.get(t) ?? new Set<string>();
      serials.add(serial);
      diagnostics.unknown.set(t, serials);
      if (!diagnostics.unknownNames.has(serial)) diagnostics.unknownNames.set(serial, deviceName(node));
      continue;
    }
    statedTriggers.set(serial, triggerKey(t));
    if (t.deployAltitude !== undefined && t.deployAltitude > MAX_EVENT_ALTITUDE_M) {
      cautionNote(ownNotes(serial), 'I04.limits', `${deviceName(node)}: deployment altitude ${noticeQuantity('altitude', t.deployAltitude, units)} exceeds the displayable range; set to ${noticeQuantity('altitude', MAX_EVENT_ALTITUDE_M, units)}. Check the deployment before flying.`);
      t.deployAltitude = MAX_EVENT_ALTITUDE_M;
    }
    seen.set(serial, t);
    if (t.altitudeFallback) {
      const device = deviceName(node);
      const fallback = t.altitudeFallback === 'missing'
        ? `${device} at apogee (the file asks for an altitude but names none).`
        : `${device}: the file states ${noticeQuantity('altitude', t.altitudeFallback.value, units)} and needs a positive altitude. The app deploys at apogee.`;
      cautionNote(ownNotes(serial), 'I11.altitude-trigger', `${fallback} Check deployment before flying.`);
    }
    if (t.rejectedDelay !== undefined) {
      cautionNote(ownNotes(serial), 'I11.deploy-delay', `${deviceName(node)}: the file states a deployment delay of ${t.rejectedDelay} s. The app deploys at the ejection charge with no added delay. Check deployment before flying.`);
    }
  }
  for (const [serial, discarded] of conflicts) {
    const node = serialToNode.get(serial)!;
    const examples = [...discarded].slice(0, 5);
    const more = discarded.size > examples.length ? ` and ${discarded.size - examples.length} more` : '';
    cautionNote(ownNotes(serial), 'I11.conflicting-recovery', `${source}: “${deviceName(node)}” has conflicting recovery events. The app deploys ${describe(seen.get(serial)!)} and skips the later events (${examples.join(', ')}${more}). Check deployment before flying.`);
  }
  // Claude D5: keep one bounded caution per design or simulation, including folded simulations.
  if (unmatchedEvents) {
    const { entries, count } = unmatched;
    const detail = unmatchedEvents > 1
      ? `${unmatchedEvents} active recovery events could not be matched to a recovery device (${showSample(entries.map(serial =>
        serial === null ? 'no usable device serial' : `serial ${serial}`), count)}), so the triggers were ignored`
      : entries[0]
        ? `recovery event serial ${entries[0]} names no recovery device, so the trigger was ignored`
        : 'an active recovery event has no usable device serial, so the trigger was ignored';
    diagnostics.unmatched = { kind: 'I11.unmatched-recovery', tier: 'caution',
      text: `${source}: ${detail}. Check the intended deployment before flying.` };
  }
  writeDeploymentNotes(diagnostics, notes, charge);
  return seen;
};

/** One <SimulationEvent>'s trigger, as readDeploymentEvents applies it. */
interface RktTrigger {
  deployEvent: 'ejection' | 'apogee' | 'altitude';
  deployDelay?: number;
  deployAltitude?: number;
  altitudeFallback?: 'missing' | { value: number };
  rejectedDelay?: number;
}

/**
 * The type codes readDeploymentEvents documents, for ONE event: null for the
 * empty slot (type 0), the code itself when it is not one of them. Split out
 * (audit 2026-09-22 review) so the opened simulation's own list can be read
 * the same way and compared.
 */
function rktTrigger(ev: XmlElement, num: NumReader): RktTrigger | number | null {
  const type = num(ev, 'Type', 0);
  switch (type) {
    case 0:
      return null;
    case 1:
      return { deployEvent: 'ejection' };
    case 2: {
      const delay = num(ev, 'DeplyTime', 0);
      return delay > 0
        ? { deployEvent: 'ejection', deployDelay: delay }
        : { deployEvent: 'ejection', ...(delay < 0 ? { rejectedDelay: delay } : {}) };
    }
    case 4:
      return { deployEvent: 'apogee' };
    case 5: {
      const alt = num(ev, 'DeployAltitude', NaN);
      // Altitude trigger with no altitude: apogee is the only honest reading.
      return alt > 0
        ? { deployEvent: 'altitude', deployAltitude: alt }
        : { deployEvent: 'apogee', altitudeFallback: Number.isFinite(alt) ? { value: alt } : 'missing' };
    }
    default:
      return type;
  }
}

/**
 * RockSim PointList: "x,y|x,y|…" in mm; reversed when RockSim-ordered.
 *
 * Returns the outline, or `problem` when the list is too long to read — then
 * with NO points, because the caller must not fly the first 5,000 of a longer
 * outline (see MAX_FIN_POINTS). `unreadable` counts the pairs left out because
 * they were not two decimals, for the caller's note.
 */
function parsePointList(raw: string): { pts: [number, number][]; problem?: string; unreadable: number } {
  const pts: [number, number][] = [];
  let unreadable = 0;
  // The cap counts every PAIR the file wrote, skipped ones included, and the
  // list is walked with indexOf rather than split. Audit 2026-09-22: the cap
  // was tested only before a push, and each duplicate `0,0` ran `pts.some`
  // over every kept point WITHOUT growing `pts` — so a 4,998-point outline
  // followed by `0,0` pairs never met the cap, at ~20 µs a pair: 3.5 s for
  // 0.85 MB, minutes for the 64 MiB a zipped .rkt may inflate to. And past the
  // cap the list was truncated, so the partial outline flew with no note
  // (leading-to-trailing order) or drew a misleading "last point must be aft"
  // (RockSim's reversed order). `.ork` refused it; now both do. The `+ 1`
  // leaves room for the duplicate closing 0,0 RockSim writes.
  let pairs = 0;
  let sawOrigin = false;
  for (let at = 0; at <= raw.length;) {
    let bar = raw.indexOf('|', at);
    if (bar < 0) bar = raw.length;
    const pair = raw.slice(at, bar);
    at = bar + 1;
    if (!pair.trim()) continue;
    if (++pairs > MAX_FIN_POINTS + 1) return { pts: [], problem: TOO_MANY_FIN_POINTS, unreadable: 0 };
    const fields = pair.split(',', 3);
    // BOTH fields must be present and non-blank — parseDecimal reads a blank
    // as NaN. `Number('')` was 0, so a malformed pair like "1,1|,,|2,2" used
    // to yield a real [0, 0] vertex in the middle of the outline, which
    // usually then made it self-intersect, and the note blamed the outline
    // rather than the field (2026-09-08 audit). Decimal only, like xmlNum.
    // Such a pair is left out and COUNTED, and the caller says so — the
    // desktop warns and skips it too ("Invalid fin point pair." / "Fin point
    // not in numeric format."); skipped silently, as it was until audit
    // 2026-09-22, the fin flew with a vertex missing and nothing said.
    const x = fields.length < 2 ? NaN : parseDecimal(fields[0]);
    const y = fields.length < 2 ? NaN : parseDecimal(fields[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      unreadable++;
      continue;
    }
    // RockSim writes duplicate 0,0 points — drop them. A flag, not a scan of
    // the kept points: that scan was the quadratic above.
    if (x === 0 && y === 0) {
      if (sawOrigin) continue;
      sawOrigin = true;
    }
    pts.push([x / LEN, y / LEN]);
  }
  if (pts.length > MAX_FIN_POINTS) return { pts: [], problem: TOO_MANY_FIN_POINTS, unreadable: 0 };
  // Our order is leading-root → trailing-root; RockSim's is usually reversed.
  if (pts.length > 1 && pts[pts.length - 1]![0] === 0 && pts[pts.length - 1]![1] === 0) {
    pts.reverse();
  }
  return { pts, unreadable };
}

// ============================ EXPORT ============================

/** One part's figures from the engine's componentInfo, as exportRkt reads them (SI). */
export interface RktPartInfo {
  /** Its own mass (kg), override-aware, every instance of it (a fin set's every fin). */
  mass: number;
  /** Its CG from its own front (m). An assembly's is the kernel's zero: it has no mass of its own. */
  cgX: number;
  /** Its front's distance from the nose tip (m), first instance. */
  positionX?: number;
}

export interface RktExportInput {
  name: string;
  tree: FlightTree;
  /** Active configuration (or detached working set); all other configurations are omitted. */
  overrides?: FlightOverrides;
  motors?: Record<string, OrkExportMotor>;
  /**
   * Per-component computed mass (kg, override-aware) and CG-from-front (m),
   * keyed by node id — from the engine's componentInfo. RockSim keeps both
   * numbers in one part whatever the flags say, so a partial override (mass
   * without CG, or CG without mass) needs the calculated other value for the
   * coupled flags. If that value is unavailable, the writer discloses the lost
   * override. App builds this map with rktComponentInfo.
   */
  compInfo?: Record<string, RktPartInfo>;
  /**
   * The Design tab's Measured mass & CG — the airframe weighed, motor out.
   * RockSim's known mass for a one-stage rocket is the same quantity, and the
   * one importRkt fills that box from, so it goes out there when no stage
   * override already holds it (exportRkt, `stageKnown`).
   */
  measured?: MeasuredFigures;
  /**
   * Filled with what the file cannot say — one sentence each, for the Save
   * note. A .rkt is lossy by design (App's onSaveRkt never marks the design
   * saved), but a loss that changes how the rocket FLIES when the file is
   * opened again is said out loud rather than left to be found at the field.
   */
  notes?: string[];
  /** Notes about desktop OR opening fields that RockSim stores. */
  compatibilityNotes?: string[];
  /**
   * Raise every refusal and push every note exactly as a real save does, but
   * build no XML (the result is ''). For checkFormatLoss, which runs after
   * every edit and wants only those two; nothing in the writer reads its own
   * output back, so the notes and the refusal cannot tell the difference.
   */
  dryRun?: boolean;
  /** Original parts emitted with the app's charge type leaf, also collected in dry runs. */
  writtenChargeTypes?: Set<ComponentNode>;
  /**
   * The user's altitude unit (`prefs.units.altitude`), for a refused altitude
   * deployment's altitude. This module holds no unit preference, so App hands
   * it over, as it does to importRkt; without it the refusal writes metres.
   */
  distanceUnit?: string;
}

/**
 * Computed mass, CG and position for EVERY part, keyed by node id — the
 * `compInfo` App's Save .rkt hands exportRkt, from the kernel's componentInfo.
 * Three readers need it.
 * (1) RockSim couples mass and CG under one flag, so a partially overridden
 *     part must export its CALCULATED other value (issue 2026-08-05b #11).
 * (2) <CalcMass>/<CalcCG> — desktop's importer pins any AIRFOIL fin set with
 *     UseKnownCG=0 to them (FinSetHandler.java:299-309) from a field that
 *     defaults to 0.0d, so a fin set with no CalcMass opens over there
 *     weighing zero grams. That fin set has NO override, which is exactly why
 *     this can no longer be gated on one: measured, the old XOR gate collected
 *     0 entries for kitchensink.ork and auto-radius-15.03.ork. Cost of the
 *     unconditional walk, measured: 4 ms for 14 nodes.
 * (3) A pod set's or strap-on's mass override sits at its parts' centre of
 *     mass, which only their positions can find (exportRkt, `massAt`).
 * A part the kernel does not know is left out.
 */
export function rktComponentInfo(
  tree: RocketTree,
  componentInfo: (id: string) => { mass: number; cgX: number; positionX: number },
): Record<string, RktPartInfo> {
  const out: Record<string, RktPartInfo> = lookupTable({});
  const collect = (nodes: ComponentNode[]) => {
    for (const n of nodes) {
      if (n.id) {
        try {
          const info = componentInfo(n.id);
          out[n.id] = { mass: info.mass, cgX: info.cgX, positionX: info.positionX };
        } catch { /* component not in the engine tree — skip */ }
      }
      collect(n.children ?? []);
    }
  };
  collect(tree.components);
  return out;
}

/**
 * "OVERRIDE FOR ALL SUBCOMPONENTS" HAS NO .rkt FORM (review of the audit fixes,
 * 2026-10-01). A RockSim part's <KnownMass> and <KnownCG> are its OWN, and
 * every part inside it goes out with its own mass; desktop's reader says the
 * same ("Rocksim does not support this type of override",
 * BaseHandler.setOverride, which clears both subtree flags). So a part weighed
 * for everything inside it re-opens — in RockSim, desktop OpenRocket and this
 * app — with those parts weighed again on top, and one balanced for
 * everything inside it leaves them at their own CG. Measured through the
 * kernel, a fin can weighed at 200 g with its motor tube and four fins
 * re-opened at 227.1 g, its rocket's dry CG 20.7 mm further aft
 * (rocksimFile.test.ts). No encoding keeps it, so the save says so: one sentence
 * per part, and only where there is something inside to count again. A
 * STAGE's own override has one — RockSim's design-level known mass, which
 * stands in for the whole stage — and goes out there (exportRkt, `stageKnown`).
 */
/** The parts the kernel gives a BULK material (ExternalComponent and StructuralComponent). */
const BULK_MATERIAL_TYPES = new Set(['nosecone', 'transition', 'bodytube', 'innertube', 'tubecoupler', 'centeringring',
  'bulkhead', 'engineblock', 'trapezoidfinset', 'ellipticalfinset', 'freeformfinset', 'tubefinset', 'launchlug']);

// The kernel weighs a shoulder longer than Transition.MINFEATURE. If one shoulder of
// a part has that length, it also counts the cap of a shorter one, even of length 0.
const SHOULDER_MIN_FEATURE_M = 0.001;
/**
 * Does the shoulder come back with another wall, or without its cap? This compares the
 * construction and not the mass: the kernel limits a shoulder to the end of its part, and
 * an automatic end is another radius after the save. A wall and a cap can also trade the
 * same mass and still move the balance point.
 */
function rktShoulderRebuilt(node: ComponentNode, key: string, bodyWall: number, hasSleeve: boolean): boolean {
  const radius = nnum(node, `${key}Radius`, 0);
  if (radius <= 0 || !hasSleeve) return false;
  const wall = Math.min(nnum(node, `${key}Thickness`, 0), radius);
  const reopened = Math.min(rktShoulderWall(node['filled'] === true, bodyWall, radius), radius);
  // A cap without a wall has no thickness, and a solid shoulder has no bore to close.
  const capped = node[`${key}Capped`] === true && wall > 0 && wall < radius;
  return capped || (nnum(node, `${key}Length`, 0) > SHOULDER_MIN_FEATURE_M && Math.abs(wall - reopened) > 1e-9);
}

/**
 * The material `node` flies for one density key (ComponentFactory): the
 * engine's default material when it states none — or, for a bulk density,
 * none above 0 — else its own density under its own name, or "custom".
 */
function flownMaterial(node: ComponentNode, densityKey: string, nameKey: string,
  fallback: { readonly name: string; readonly density: number }): { name: string; density: number } {
  const density = numOpt(node, densityKey);
  if (density === undefined || (densityKey === 'density' && !(density > 0))) return { ...fallback };
  return { name: typeof node[nameKey] === 'string' ? (node[nameKey] as string) : 'custom', density };
}

function subtreeOverrideNotes(stages: readonly ComponentNode[]): string[] {
  const out: string[] = [];
  const walk = (nodes: readonly ComponentNode[] | undefined) => {
    for (const n of nodes ?? []) {
      const mass = n['overrideSubcomponentsMass'] === true && numOpt(n, 'overrideMass') !== undefined;
      const cg = n['overrideSubcomponentsCG'] === true && numOpt(n, 'overrideCGX') !== undefined;
      if ((mass || cg) && (n.children ?? []).length > 0) {
        const both = mass && cg;
        out.push(`“${noteField(nameOr(n, n.type))}”: its ${both ? 'mass and CG overrides cover' : `${mass ? 'mass' : 'CG'} override covers`}`
          + ' the parts inside it, which a .rkt cannot say. RockSim, desktop OpenRocket and this app '
          + (mass ? `add those parts' own mass on top${cg ? ', at their own CG' : ''}` : 'leave those parts at their own CG')
          + ` when the file is opened. Save a .ork file to keep ${both ? 'them' : 'it'}.`);
      }
      walk(n.children);
    }
  };
  for (const s of stages) walk(s.children);
  return out;
}

export function exportRkt(input: RktExportInput): string {
  const { name, tree, overrides = {}, compInfo, measured, notes, compatibilityNotes, dryRun, distanceUnit = 'm' } = input;
  const checkSavedOutline = notes && savedFinOutlineBudget(notes);
  let { motors } = input;
  motors = exportIgnitions(tree, motors, overrides);
  notes?.push(...nozzleExportNotes(tree, '.rkt'));
  if (notes && Object.values(motors ?? {}).some(m => m.statedNozzleExitM !== undefined)) notes.push(STATED_MOTOR_NOZZLE_RKT_LOSS);
  notes?.push(...filletExportNotes(tree, '.rkt'));
  notes?.push(...simulationExtensionLossNotes(tree, '.rkt'));
  const noteHoles = (nodes: ComponentNode[]) => {
    for (const n of nodes) {
      if ((n.type as string) === 'tubehole') notes?.push(`Tube hole “${noteField(nameOr(n, 'Hole'))}” (fabrication only) is omitted; save .ork to keep it.`);
      noteHoles(n.children ?? []);
    }
  };
  noteHoles(tree.components);
  const lines: string[] = [];
  const emit = dryRun ? (): void => undefined : (s: string): void => { lines.push(s); };
  /** A transition's ends as the kernel flies them, automatic ones resolved. */
  const transitionEnds = flownTransitionEnds(tree);
  // Context for automatic ring bores must see an inner tube's kernel radius
  // even when the design leaves that dimension blank.
  const ringNodes = (nodes: ComponentNode[]): ComponentNode[] => nodes.map(n => ({
    ...n, ...(n.type === 'innertube' ? { outerRadius: kernelNum(n, 'outerRadius') } : {}),
    ...(n.children ? { children: ringNodes(n.children) } : {}),
  }));
  const ringTree = { ...tree, components: ringNodes(tree.components) };
  let resolvedRings: RocketTree | undefined;
  let serial = 0;
  let baseExtensions = 0;
  /** node id → RockSim SerialNo (links motors back to mounts). */
  const nodeSerial = new Map<string, number>();
  /** Mount node id → the SerialNo of every copy written (cluster tubes, pod instances). */
  const mountCopies = new Map<string, number[]>();
  const recoveryCopies: { node: ComponentNode; serial: number }[] = [];
  const chargeLinks = chargePlan(tree).links;
  const chargeOutputs = new Map<ComponentNode, number | null>();
  const emitRecovery = (wrapper: 'SimulationEventList' | 'SimulationEvents', resolved = false) => {
    emit(`<${wrapper}>`);
    // Preserve canonical no-override text; when layers differ only differing
    // devices need a simulation event (audit 2026-10-11, FC-3).
    const differs = (node: ComponentNode) => {
      const override = node.id ? overrideFor(overrides.deployments, node.id) : undefined;
      return override ? sparsify(deploymentTuple(node), override) : undefined;
    };
    const sparse = resolved && recoveryCopies.some(({ node }) => differs(node));
    for (const { node, serial } of recoveryCopies) {
      const override = differs(node);
      if (sparse && !override) continue;
      const settings = resolved && override ? override : deploymentTuple(node);
      // Case folded as the kernel folds it (RECOV-CASE): "Altitude" flies as
      // altitude and is saved as one. A value the kernel does not name stays
      // as written, so the refusal below still names it.
      const event = foldDeployEvent(settings.deployEvent);
      const delay = settings.deployDelay;
      const altitude = settings.deployAltitude;
      const type = event === 'ejection' ? (delay > 0 ? 2 : 1)
        : event === 'apogee' ? 4 : event === 'altitude' ? 5 : null;
      if (type === null || delay < 0 || (event !== 'ejection' && delay !== 0)
        || (event === 'altitude' && altitude <= 0)) {
        throw new Error(`Recovery device “${noteField(nameOr(node, node.type))}”: .rkt cannot faithfully save `
          // In the user's unit, as the import's recovery line quotes it: this
          // printed the stored metres with a hard-coded "m".
          + `${event} deployment${event === 'altitude' ? ` at ${deployAltitudeText(altitude, distanceUnit)}` : ''}`
          + ` with ${delay} s delay. Save as .ork to keep these settings.`);
      }
      emit(`<SimulationEvent><PartSerialNo>${serial}</PartSerialNo><Type>${type}</Type>`
        + `<DeployAltitude>${event === 'altitude' ? altitude : 0}</DeployAltitude>`
        + `<DeplyTime>${delay}</DeplyTime></SimulationEvent>`);
    }
    emit(`</${wrapper}>`);
  };

  const stagesIn = asStageNodes(tree);
  if (stagesIn.length > 3) {
    // The FORMAT is the limit, not the application: every .rkt seen here
    // writes three fixed Stage1/2/3 element families rather than a repeating
    // stage element, so there is nowhere for a fourth to go.
    throw new Error('A .rkt file holds at most 3 stages.');
  }
  notes?.push(...subtreeOverrideNotes(stagesIn));
  // The reader accepts only these tags directly under a stage. An inner tube
  // also writes a BodyTube and reopens on the stage when there is no host.
  if (!stagesIn.some(stage => stage.children?.some(part =>
    part.type === 'nosecone' || part.type === 'transition' || part.type === 'bodytube' || part.type === 'innertube'))) {
    throw new Error(EMPTY_DESIGN_SAVE_MESSAGE);
  }
  const podLabels = new Map<ComponentNode, { name: string; index: number }>();
  const podCounts = new Map<string, number>();
  if (notes) {
    const radialParts: string[] = [];
    const collectRadialParts = (nodes: readonly ComponentNode[]) => {
      for (const n of nodes) {
        if (n.type === 'podset' || n.type === 'parallelstage') {
          const name = noteField(nameOr(n, n.type === 'parallelstage' ? 'Booster' : 'Pod'));
          const index = (podCounts.get(name) ?? 0) + 1;
          podCounts.set(name, index);
          podLabels.set(n, { name, index });
        }
        if (['parachute', 'streamer', 'shockcord', 'masscomponent'].includes(n.type)
          && nnum(n, 'radialPosition', 0) !== 0) radialParts.push(`“${noteField(nameOr(n, n.type))}”`);
        collectRadialParts(n.children ?? []);
      }
    };
    collectRadialParts(stagesIn);
    if (radialParts.length) notes.push(`Radial offsets on ${radialParts.join(', ')} are not saved in .rkt;`
      + ' these parts reopen on their parent’s centerline, which can change the flight. Save a .ork file to keep the offsets.');
  }

  const missingRktOverrideCounterpart = (mass: number | undefined, cg: number | undefined,
    computedMass: number | undefined, computedCG: number | undefined) =>
    mass !== undefined && cg === undefined && !Number.isFinite(computedCG)
    || cg !== undefined && mass === undefined && !Number.isFinite(computedMass);

  // Fold a synthesised base extension back into its cone's <BaseExtensionLen>.
  // Keep the original representation when the extension still shares its cone's
  // construction. An edited tube travels separately, including its zero override.
  const baseExtOf = new Map<string, number>();
  const folded = new Set<ComponentNode>();
  const foldChain = (chain: ComponentNode[] | undefined) => {
    for (let i = 0; chain && i < chain.length; i++) {
      const a = chain[i]!;
      const b = chain[i + 1];
      if (a.type !== 'nosecone' || !a.id) continue; // no id = no map key; leave the tube alone
      // A tail cone goes out as a <Transition>, which has no <BaseExtensionLen>
      // to fold the tube into — and its base faces the OTHER way anyway.
      if (isTailCone(a)) continue;
      if (!b || b.type !== 'bodytube' || b['rktBaseExtension'] !== true) continue;
      // BaseExtensionLen cannot carry a motor mount or its serial link
      // (audit 2026-10-11, S1b-g3).
      if (b['motorMount'] === true) continue;
      // Fold only a tube the user has not turned into something else — the element
      // carries a LENGTH and nothing more, so any other edit would die in the fold.
      const or = nnum(a, 'aftRadius', -1);
      if (Math.abs(nnum(b, 'outerRadius', -2) - or) > 1e-9) continue;
      const wantThickness = a['filled'] === true ? or : nnum(a, 'thickness', -2);
      if (Math.abs(nnum(b, 'thickness', -3) - wantThickness) > 1e-9) continue;
      // The folded length cannot retain the tube's editable Solid (filled) flag.
      if (b['filled'] === true) continue;
      if (numOpt(b, 'density') !== numOpt(a, 'density')
        || b['materialName'] !== a['materialName']
        || (b['finish'] ?? 'normal') !== (a['finish'] ?? 'normal')
        || surfaceRoughnessOf(b) !== surfaceRoughnessOf(a)) continue;
      if ((b.children ?? []).length) continue;
      // Finite overrides only, as common() reads them (audit row 522): a NaN or
      // infinite one overrides nothing in the kernel, and it kept the fold from
      // happening — the extension went out as a second <BodyTube> with
      // <BaseExtensionLen>0</BaseExtensionLen>, unlike the same tube without it.
      const massOv = numOpt(b, 'overrideMass');
      if (massOv !== undefined && massOv !== 0) continue;
      // Reopening derives the extension's zero mass from the cone's emitted
      // mass override. Keep a separate tube when its pin would be lost.
      const coneMass = numOpt(a, 'overrideMass');
      const coneCG = numOpt(a, 'overrideCGX');
      if ((massOv === 0) !== (coneMass !== undefined || coneCG !== undefined)) continue;
      if (massOv === 0) {
        const info = overrideFor(compInfo, a.id);
        if (coneMass === undefined || (coneMass !== 0 && missingRktOverrideCounterpart(coneMass, coneCG, info?.mass, info?.cgX))) continue;
      }
      if (numOpt(b, 'overrideCGX') !== undefined || numOpt(b, 'overrideCD') !== undefined) continue;
      baseExtOf.set(a.id, axialLength(b));
      folded.add(b);
    }
  };
  const foldInPods = (nodes: ComponentNode[] | undefined) => {
    for (const n of nodes ?? []) {
      if (n.type === 'podset' || n.type === 'parallelstage') foldChain(n.children);
      foldInPods(n.children);
    }
  };
  for (const s of stagesIn) { foldChain(s.children); foldInPods(s.children); }

  /**
   * Positions for a tube coupler's own parts, which go out BESIDE it in its
   * parent (the Ring case): measured from that parent's front, or absolute
   * where either part is placed absolutely.
   */
  const liftedXb = new Map<ComponentNode, { mode: number; xb: number }>();

  /**
   * RockSim `<LocationMode>` + `<Xb>` for a node's FORE end (aft end in mode 2,
   * which measures forward from the parent's rear).
   *
   * The parent is PASSED, never remembered (audit 2026-09-22). A module-level
   * `curParent`, set on each emitPart dispatch, was stale by the time a cluster
   * wrote copies 2..N or a pod set wrote instances 2..N: the first copy's
   * children had re-set it on their way through. "Middle of parent" then
   * resolved against the last child's parent — a cluster's copy 2 went out at
   * Xb 0 while copy 1 sat centred, and on re-open the copies no longer grouped
   * and became separate centreline tubes, with no note.
   */
  const rocksimXb = (node: ComponentNode, parent: ComponentNode | null): { mode: number; xb: number } => {
    const lifted = liftedXb.get(node);
    if (lifted) return lifted;
    // Where the part flies: one with no position is not at the front of its
    // parent (a coupler or ring flies flush with the rear) — `positionOf`.
    const pos = positionOf(node);
    const mode = pos.method === 'absolute' ? 1 : pos.method === 'bottom' ? 2 : 0;
    let xb = pos.method === 'bottom' ? -pos.offset : pos.offset;
    // RockSim has no "middle" mode — convert to front-referenced, mirroring
    // the desktop's BasePartDTO: xb = offset + (parentLen - componentLen)/2,
    // both the kernel's lengths (getLength(); `axialLength`). The part's read
    // `length`, else `rootChord`, else 0, so a freeform fin — which carries
    // neither — went out half its root chord aft of where it flies, and a pod
    // set (its length is its chain's) half its chain; a cleared tube length
    // read as 0 (audit 2026-09-30).
    if (pos.method === 'middle' && parent) {
      xb = pos.offset + (axialLength(parent) - axialLength(node)) / 2;
    }
    return { mode, xb };
  };

  /**
   * The kernel's structure mass for `node` and everything under it, and that
   * mass's moment about the nose tip: MassCalculation.calculateStructure's
   * axial half, read off componentInfo (each part's own mass at its own CG)
   * and the override flags. Children are weighed once per instance of their
   * parent — a pod set's pods, a cluster's tubes, all at one station.
   * Undefined when compInfo does not carry the positions, or when an
   * assembly's override has no parts to sit at.
   */
  const structureOf = (node: ComponentNode): { m: number; mx: number } | undefined => {
    // The engine removes these fabrication annotations before building.
    if ((node.type as string) === 'tubehole') return { m: 0, mx: 0 };
    let m = 0;
    let mx = 0;
    for (const kid of node.children ?? []) {
      const s = structureOf(kid);
      if (!s) return undefined;
      m += s.m;
      mx += s.mx;
    }
    const per = node.type === 'podset' || node.type === 'parallelstage'
      ? flownInstanceCount(node)
      : node.type === 'innertube' ? clusterCount(typeof node['cluster'] === 'string' ? (node['cluster'] as string) : undefined)
        : 1;
    m *= per;
    mx *= per;
    const info = node.id ? overrideFor(compInfo, node.id) : undefined;
    // A stage total or assembly balance point needs figures from every part.
    if (!info) return undefined;
    if (!Number.isFinite(info.positionX) || !Number.isFinite(info.mass) || !Number.isFinite(info.cgX)) return undefined;
    const massOv = numOpt(node, 'overrideMass') !== undefined;
    const cgOv = numOpt(node, 'overrideCGX') !== undefined;
    // An assembly has no mass of its own: its override goes to its parts' centre.
    const atParts = massOv && !cgOv && (node.type === 'podset' || node.type === 'parallelstage');
    if (atParts && !(m > 0)) return undefined;
    const x = atParts ? mx / m : info.positionX! + info.cgX;
    if (massOv && node['overrideSubcomponentsMass'] === true) { m = 0; mx = 0; }
    if (cgOv && node['overrideSubcomponentsCG'] === true) mx = m * x;
    return { m: m + info.mass, mx: mx + info.mass * x };
  };

  /**
   * WHERE A POD SET'S MASS OVERRIDE SITS, from its own front, when no CG
   * override places it (review of the audit fixes, 2026-10-01). An assembly has
   * no mass of its own, so componentInfo's CG for it is the kernel's zero
   * (ComponentAssembly.getComponentCG), while the kernel puts the override at
   * its parts' centre of mass (calculateStructure: `if (!isMassive()) compCM =
   * children.getCM()`). That zero went out as every pod's <KnownCG> beside
   * <UseKnownCG>1, and desktop (BaseHandler.setOverride, which pins both)
   * then puts each pod's share at the pod's nose; RockSim couples the same two
   * flags, and what it does with the 0 is unverified. Measured through the
   * kernel on a 0.4 m rocket with two 0.15 m pods weighed at 400 g, that
   * reading has the dry CG 65.5 mm forward of where this app has it, the
   * direction that overstates the stability margin. This app's reader skips a
   * 0, which is why its own round trip never showed it.
   */
  /** 'weightless' when every part has its figures and they add up to no mass: the override then sits at the assembly's own zero, as before. */
  const massAt = (node: ComponentNode): number | 'weightless' | undefined => {
    if (numOpt(node, 'overrideMass') === undefined || numOpt(node, 'overrideCGX') !== undefined) return undefined;
    const front = node.id ? overrideFor(compInfo, node.id)?.positionX : undefined;
    if (!Number.isFinite(front)) return undefined;
    let m = 0;
    let mx = 0;
    for (const kid of node.children ?? []) {
      const s = structureOf(kid);
      if (!s) return undefined;
      m += s.m;
      mx += s.mx;
    }
    return m > 0 ? mx / m - front! : 'weightless';
  };

  /**
   * A STAGE'S KNOWN MASS, as RockSim keeps it (format audit row 21): grams for
   * <StageNMass> and the balance point beside it in mm, from the stage's own
   * front (the nose tip, for the sustainer) — or undefined when the stage's own
   * override changes nothing the kernel flies. RockSim flies that mass for the
   * stage in place of its parts', and desktop OpenRocket's reader pins the
   * stage to it (RockSimHandler.java:219-265) from what its writer puts there
   * (StageDTO.java:42-75). This wrote none of it, so a stage pinned to a
   * weighed mass — App's Pin stage to measured, every RASAero import — reached
   * RockSim as the sum of its parts.
   *
   * The figures are the ones the kernel flies for the stage (structureOf), not
   * the override as typed: an override that does not cover the parts sits on
   * top of them, and desktop's StageDTO, writing it alone, leaves every part
   * out. The balance point goes out only where the override moves it — the
   * one case structureOf's moment is read, and there the CG override places
   * the stage's mass — else 0, RockSim's own "none stated" (4 of the 67 corpus
   * files that state a mass), which leaves RockSim, desktop and this app's
   * reader computing it. Without kernel figures only a mass override that
   * covers the parts can supply the whole stage's known mass.
   */
  const stageKnown = (stage: ComponentNode): { massG: number; cgMm: number } | undefined => {
    const massOv = numOpt(stage, 'overrideMass');
    const cgOv = numOpt(stage, 'overrideCGX');
    // A stage has no mass of its own, so its CG override moves only its mass
    // override and, when it covers them, its parts (calculateStructure).
    const cgMoves = cgOv !== undefined && (massOv !== undefined || stage['overrideSubcomponentsCG'] === true);
    if (massOv === undefined && !cgMoves) return undefined;
    const s = structureOf(stage);
    const front = stage.id ? overrideFor(compInfo, stage.id)?.positionX : undefined;
    if (s && front !== undefined && s.m > 0) {
      return { massG: s.m * MASS, cgMm: cgMoves ? (s.mx / s.m - front) * LEN : 0 };
    }
    if (massOv === undefined || !(massOv > 0) || stage['overrideSubcomponentsMass'] !== true) return undefined;
    return { massG: massOv * MASS, cgMm: cgMoves && cgOv !== undefined ? cgOv * LEN : 0 };
  };

  const common = (
    node: ComponentNode,
    parent: ComponentNode | null,
    dfltName: string,
    opts?: {
      knownMass?: number;
      useKnownCG?: boolean;
      /**
       * Where, from the part's own front, its mass override sits when that is
       * not componentInfo's CG — a pod set's (see massAt). Read only when no CG
       * override places it.
       */
      massAt?: number | 'weightless';
      /**
       * Write the part as RockSim's POINT mass: `<Xb>` on its CG and
       * `<KnownCG>` equal to that `<Xb>`. `cg` is measured from the part's own
       * front (m), `length` is its body length (m). See the MassObject branches.
       */
      point?: { cg: number; length: number };
      /**
       * How many RockSim parts this node goes out as — a cluster's tubes, a pod
       * set's pods. Its override and computed mass are the whole set's; each
       * part's <KnownMass> and <CalcMass> is its own share. <KnownCG> is a
       * position and goes out whole on every part.
       */
      copies?: number;
    },
  ) => {
    const { mode, xb: xbEnd } = rocksimXb(node, parent);
    if (['parachute', 'streamer', 'shockcord'].includes(node.type)) {
      // RockSim has no packing fields. Keep these app-only dimensions before
      // changing the parent, including subsequent saves after lifting a part;
      // other readers still reconstruct their own size.
      const length = nnum(node, 'packedLength', 0.025);
      const radius = nnum(node, 'packedRadius', 0.0125);
      const fallback = node.type === 'parachute'
        ? rktPackedChuteSize(parent, nnum(node, 'diameter', 0.3) / Math.sqrt(rktRecoveryCount(node))) : null;
      if (liftedXb.has(node) || length !== (fallback ?? 0.025) || radius !== (fallback ?? 0.0125)) {
        emit(`<mmrsim-packed-length>${length * LEN}</mmrsim-packed-length>`);
        emit(`<mmrsim-packed-radius>${radius * LEN}</mmrsim-packed-radius>`);
      }
    }
    if ((node.type === 'bodytube' || node.type === 'innertube')
      && (node['boreAssumed'] === true || node['boreAssumed'] === false)) {
      emit(`<mmrsim-bore-assumed>${String(node['boreAssumed'])}</mmrsim-bore-assumed>`);
    }
    if (node.type === 'bodytube' && node['rasaeroPart'] === 'fincan') {
      emit('<mmrsim-rasaero-part>fincan</mmrsim-rasaero-part>');
    } else if (node.type === 'innertube' && node['rasaeroPart'] === 'fincanliner') {
      emit('<mmrsim-rasaero-part>fincanliner</mmrsim-rasaero-part>');
    }
    // A point mass sits at its CG (audit 2026-09-22). RockSim reads a
    // <MassObject> as a point at <Xb>, and so does this app's importer (it pins
    // overrideCGX on that point), so the point must BE the CG. It was the fore
    // end: a 150 mm av bay reached RockSim, and this app on re-open, 75 mm
    // forward of where it sits. In mode 2 Xb counts forward from the parent's
    // rear to the part's AFT end, and the CG is (length − cg) further forward.
    // A RockSim-imported mass object is pinned at its fore end (mode 0/1) or aft
    // end (mode 2), so its Xb comes back out unchanged. A deliberate divergence
    // from desktop, whose MassObjectDTO writes the fore end exactly as this
    // did (BasePartDTO.java:95-105, then setKnownCG(getXb())) and so hands
    // RockSim the same misplaced point. Summed in millimetres,
    // so 200 + 10 writes "210" rather than the metre sum's 210.00000000000003.
    const pt = opts?.point;
    const shift = !pt ? 0 : mode === 2 ? pt.length - pt.cg : pt.cg;
    const xbMm = xbEnd * LEN + shift * LEN;
    serial += 1;
    // The first serial remains the fallback for motor references; copy maps
    // below record every physical mount and recovery device that is emitted.
    if (node.id && !nodeSerial.has(node.id)) nodeSerial.set(node.id, serial);
    // And EVERY copy of a mount, for its engine sets: a cluster's tubes and a
    // pod set's instances each carry a motor, and RockSim wants one set each.
    if (node.id && node['motorMount'] === true) {
      const copies = mountCopies.get(node.id);
      if (copies) copies.push(serial);
      else mountCopies.set(node.id, [serial]);
    }
    if (node.type === 'parachute' || node.type === 'streamer') recoveryCopies.push({ node, serial });
    // Finite overrides only (audit row 522). These two flags were a typeof
    // test, which the writer block's lint rule did not see (it matched the test
    // of a conditional or an `if`), so a NaN override still wrote
    // <KnownMass>NaN</KnownMass> and <KnownCG>NaN</KnownCG> with UseKnownCG 1.
    const massOv = numOpt(node, 'overrideMass');
    const cgOv = numOpt(node, 'overrideCGX');
    const unpinnedRecovery = massOv === undefined && (node.type === 'parachute' || node.type === 'streamer')
      && rktRecoveryCount(node) > 1;
    const override = massOv !== undefined || cgOv !== undefined;
    const info = node.id ? overrideFor(compInfo, node.id) : undefined;
    const useKnown = opts?.useKnownCG ?? override;
    // The assembly's own CG is zero. Only its parts can place a mass-only override.
    const needsAssemblyCG = opts !== undefined && 'massAt' in opts && massOv !== undefined && cgOv === undefined;
    const computedCG = needsAssemblyCG && opts.massAt !== 'weightless' ? opts.massAt : info?.cgX;
    const missingCounterpart = useKnown && !pt
      && missingRktOverrideCounterpart(massOv, cgOv, opts?.knownMass ?? info?.mass, computedCG);
    if (node.type !== 'tubefinset' && node.type.endsWith('finset') && node['crossSection'] === 'airfoil'
      && (missingCounterpart || (!useKnown && (!Number.isFinite(info?.mass) || !Number.isFinite(info?.cgX))))) {
      // Without UseKnownCG, desktop pins an airfoil to CalcMass and CalcCG.
      throw new Error(`Airfoil fin set “${noteField(nameOr(node, dfltName))}”: .rkt could not calculate both mass and CG. Desktop OpenRocket would use zero for missing values, which can overstate stability. Fix the design before saving as .rkt, or save as .ork.`);
    }
    if (missingCounterpart && massOv === 0) {
      notes?.push(`“${noteField(nameOr(node, dfltName))}”: the zero mass is saved under its own flag because the CG could not be calculated. A reader that couples mass and CG can use its computed mass instead. Check mass, CG and stability before flying.`);
    } else if (missingCounterpart) {
      notes?.push(`“${noteField(nameOr(node, dfltName))}”: the ${massOv !== undefined ? 'mass-only' : 'CG-only'} override is omitted because its ${massOv !== undefined ? 'CG' : 'mass'} could not be calculated. The receiving program will calculate both. Save as .ork to keep the override and check mass, CG and stability before flying.`);
    }
    //
    // ONE COPY'S SHARE (review of the seam fixes). A cluster goes out as one
    // <BodyTube> per tube, each re-emitting the same node, and the kernel's
    // override and computed mass on a cluster tube are the whole cluster's
    // (componentInfo's getMass) where RockSim's <KnownMass> and <CalcMass> are
    // the one tube's. Written whole on every copy, a 300 g 3-ring reached
    // RockSim and desktop — which read the tubes as three parts — at 900 g,
    // and this app's reader, adding the tubes back together, would say so too.
    const share = opts?.copies ?? 1;
    const knownMass = missingCounterpart ? 0 : opts?.knownMass
      ?? ((massOv !== undefined ? massOv
        : override ? info?.mass ?? 0 : 0) * MASS) / share;
    emit(`<KnownMass>${knownMass}</KnownMass>`);
    if (massOv === 0) emit('<UseKnownMass>1</UseKnownMass>');
    // Keep the app's mass editable beside a known CG; desktop still receives
    // the current computed mass through its coupled UseKnownCG flag.
    else if (unpinnedRecovery && cgOv !== undefined && !missingCounterpart) emit('<UseKnownMass>0</UseKnownMass>');
    // Density is KIND-specific, mirroring the desktop's BasePartDTO. Soft goods
    // never carry node.density — orkFile stores them as surfaceDensity (chute /
    // streamer) or lineDensity (shock cord) — so emitting the bulk key made
    // every recovery device export at Density 0, i.e. weightless in RockSim.
    // DensityType: 0 bulk, 1 surface, 2 line (RockSimCommonConstants). Surface is
    // x0.1 here and /0.1 on import; LINE IS x1 BOTH WAYS
    // (ROCKSIM_TO_OPENROCKET_LINE_DENSITY = 1). Until v0.097 it took the surface
    // factor too, so a shock cord left here 10x lighter than the design.
    //
    // Each is the material the part FLIES (flownMaterial): a part stating no
    // density flies the engine's default material under that material's name,
    // and a bulk density of 0 or less is no density to the bridge. This wrote
    // a blank bulk density as 0 — a part RockSim weighs at nothing where the
    // app flies 680 kg/m³ Cardboard — and a blank shock cord as "Elastic cord".
    if (node.type === 'parachute' || node.type === 'streamer') {
      const m = flownMaterial(node, 'surfaceDensity', 'surfaceMaterialName', KERNEL_DEFAULT_MATERIALS.surface);
      emit(`<Density>${m.density * 0.1}</Density>`);
      emit('<DensityType>1</DensityType>');
      emit(`<Material>${esc(m.name)}</Material>`);
    } else if (node.type === 'shockcord') {
      const m = flownMaterial(node, 'lineDensity', 'lineMaterialName', KERNEL_DEFAULT_MATERIALS.line);
      emit(`<Density>${m.density}</Density>`);
      emit('<DensityType>2</DensityType>');
      emit(`<Material>${esc(m.name)}</Material>`);
    } else if (BULK_MATERIAL_TYPES.has(node.type)) {
      const m = flownMaterial(node, 'density', 'materialName', KERNEL_DEFAULT_MATERIALS.bulk);
      emit(`<Density>${m.density}</Density>`);
      emit('<DensityType>0</DensityType>');
      emit(`<Material>${esc(m.name)}</Material>`);
    } else {
      // A pod set, strap-on, mass object or shroud carries no material in the
      // kernel (a mass object and a shroud fly their mass), so there is no
      // flown density to write: the format's own 0.
      emit(`<Density>${nnum(node, 'density', 0)}</Density>`);
      emit('<DensityType>0</DensityType>');
      emit(`<Material>${esc(typeof node['materialName'] === 'string' ? (node['materialName'] as string) : 'custom')}</Material>`);
    }
    const chargeLink = chargeLinks.get(node);
    const label = chargeLink ? deploymentChargeName(chargeLink.device, chargeLink.role) : nameOr(node, dfltName);
    emit(`<Name>${esc(label)}</Name>`);
    // The catalogue row this part came from, when it came from one - RockSim's
    // own convention (it writes "Custom" otherwise), and what our importer reads
    // back into a catalogue link.
    if (typeof node['presetManufacturer'] === 'string' && typeof node['presetPartNo'] === 'string') {
      emit(`<PartMfg>${esc(node['presetManufacturer'] as string)}</PartMfg>`);
      emit(`<PartNo>${esc(node['presetPartNo'] as string)}</PartNo>`);
    }
    // EXPORT IS DELIBERATELY UNCHANGED (issue 2026-08-23a). Splitting the flags
    // here — UseKnownCG=0 on a mass-only override, with the measured mass in
    // <KnownMass> — states the truth more precisely, and it is what our own
    // importer would prefer. It also loses data: RockSim and desktop
    // OpenRocket both couple the flags, so a 0 there makes them discard the
    // measured mass entirely. Today's UseKnownCG=1 gives desktop the right
    // mass AND a CG equal to the one it would have computed itself, so nothing
    // is wrong over there. Precision in our dialect is not worth a real user
    // losing a weight when they open the file somewhere else.
    // A MassObject's KnownCG is its Xb, always. Desktop MassObjectDTO.java:38-39
    // overrides BasePartDTO with `setKnownCG(getXb()); setUseKnownCG(1)` for EVERY
    // MassObject, and RockSim's own files do the same (28 of 28 in the corpus).
    // Without this an app-authored mass component exported
    // `<KnownCG>0</KnownCG><UseKnownCG>1</UseKnownCG>` — telling RockSim its CG sits
    // at the component's own front — because App.tsx only fills compInfo for nodes
    // carrying exactly ONE of the two overrides, so `info?.cgX ?? 0` yielded 0.
    const knownCG = missingCounterpart ? 0 : pt ? xbMm
      : cgOv !== undefined ? cgOv * LEN
        : useKnown ? (computedCG ?? 0) * LEN : 0;
    if (massOv !== undefined && massOv > 0 && cgOv === undefined && !pt
      && node.type !== 'shockcord' && useKnown && knownCG > 0) {
      notes?.push(`“${noteField(nameOr(node, dfltName))}”: saving a mass-only override also pins the current computed CG on reopening. `
        + 'Later size edits will not move that balance point until you clear the CG override. Save as .ork to keep CG computed; check mass, CG and stability before flying.');
    }
    if (massOv === undefined && cgOv !== undefined && !unpinnedRecovery && !pt
      && useKnown && knownMass > 0) {
      notes?.push(`“${noteField(nameOr(node, dfltName))}”: saving a CG-only override also pins the current computed mass on reopening. `
        + 'Later size or material edits will not change that mass until you clear the mass override. Save as .ork to keep mass computed; check mass, CG and stability before flying.');
    }
    if (!needsAssemblyCG || !missingCounterpart) emit(`<KnownCG>${knownCG}</KnownCG>`);
    emit(`<UseKnownCG>${useKnown && !missingCounterpart ? 1 : 0}</UseKnownCG>`);
    const roughness = surfaceRoughnessOf(node, parent ?? undefined);
    const finish = nearestFinish(roughness ?? presetSurfaceRoughness(String(node['finish'])), RKT_FINISHES);
    if (roughness !== undefined) {
      notes?.push(`“${noteField(nameOr(node, dfltName))}”: .rkt saves the nearest RockSim surface finish preset in place of custom roughness. Save as .ork to keep the typed value.`);
    }
    emit(`<FinishCode>${RKT_FINISHES.indexOf(finish)}</FinishCode>`);
    emit(`<SerialNo>${serial}</SerialNo>`);
    emit(`<LocationMode>${mode}</LocationMode>`);
    emit(`<Xb>${xbMm}</Xb>`);
    // RockSim's computed mass/CG. Desktop writes both (BasePartDTO.java:84-85) and
    // — the load-bearing part — its IMPORTER pins any AIRFOIL fin set with
    // UseKnownCG=0 to them (FinSetHandler.java:299-309) from a field that defaults
    // to 0.0d. A .rkt from this app that omits <CalcMass> therefore opens in desktop
    // OpenRocket with EVERY airfoil fin set weighing zero grams: measured on the
    // committed fixture auto-radius-15.03.ork, an 829 g fin set — 10.7 % of that
    // rocket's dry mass — disappears and its stability is over-reported by 0.91 cal.
    // RockSim itself recomputes these and is unaffected. Desktop also uses <CalcMass>
    // as the zero-density fallback for a recovery device
    // (RecoveryDeviceHandler.java:79-101), which this can only improve.
    // `info.mass` is override-aware where desktop's getComponentMass() is not; that
    // makes desktop reproduce the number this app shows, and it is immaterial for fin
    // sets — an overridden set exports UseKnownCG=1, where desktop's airfoil branch
    // never runs. Real RockSim files put these right here, after <Xb>.
    if (info) {
      // Our computed recovery total is not RockSim's source CalcMass. Omitting
      // it for an unpinned multi-device part keeps that part editable on reopen.
      if (!unpinnedRecovery) {
        emit(`<CalcMass>${(info.mass * MASS) / share}</CalcMass>`);
      }
      emit(`<CalcCG>${info.cgX * LEN}</CalcCG>`);
    }
  };

  const attached = (node: ComponentNode) => {
    emit('<AttachedParts>');
    for (const kid of node.children ?? []) emitPart(kid, node);
    emit('</AttachedParts>');
  };

  const emitInnerTube = (
    node: ComponentNode, parent: ComponentNode | null, radialLocM = 0, radialAngle = 0, suffix = '', copies = 1,
  ) => {
    emit('<BodyTube>');
    common(node, parent, `Inner Tube${suffix}`, { copies });
    // The reader subtracts the two diameters before converting the wall to SI.
    const outerRadius = nnum(node, 'outerRadius', 0.0095);
    emit(`<OD>${outerRadius * RAD}</OD>`);
    emit(`<ID>${boreForWall(outerRadius, nnum(node, 'thickness', 0.0005))}</ID>`);
    emit(`<Len>${nnum(node, 'length', 0.07) * LEN}</Len>`);
    emit(`<IsMotorMount>${node['motorMount'] === true ? 1 : 0}</IsMotorMount>`);
    emit(`<MotorDia>${motorDia(node, 0.0095)}</MotorDia>`);
    emit(`<EngineOverhang>${nnum(node, 'motorOverhang', 0) * LEN}</EngineOverhang>`);
    emit('<IsInsideTube>1</IsInsideTube>');
    emit(`<RadialLoc>${radialLocM * LEN}</RadialLoc>`);
    emit(`<RadialAngle>${radialAngle}</RadialAngle>`);
    emit('<AttachedParts>');
    for (const kid of node.children ?? []) emitPart(kid, node);
    emit('</AttachedParts>');
    emit('</BodyTube>');
  };

  // Inherited by ordinary descendants; each pod instance replaces it with
  // its absolute angle, then restores the enclosing frame for siblings.
  let podAngle: number | null = null;
  let wroteFinCant = false;
  const writtenFinRotation = (node: ComponentNode): number => {
    const rotation = finRotationForFile(nnum(node, 'rotation', 0));
    return podAngle === null ? rotation : reducePi(rotation + podAngle);
  };
  let stampedPodAngles = false;
  const noteShoulderLoss = (node: ComponentNode, label: string, shoulders: string[], bodyWall: number) => {
    if (!notes) return;
    const hasSleeve = shoulders.some(key => nnum(node, `${key}Length`, 0) > SHOULDER_MIN_FEATURE_M);
    const changed = shoulders.filter(key => rktShoulderRebuilt(node, key, bodyWall, hasSleeve));
    if (!changed.length) return;
    const key = changed[0];
    const shoulder = changed.length > 1 ? 'Both shoulders' : key === 'foreShoulder' ? 'The front shoulder'
      : key === 'aftShoulder' ? 'The rear shoulder' : 'The shoulder';
    const construction = node['filled'] === true ? 'solid' : `with the ${label.toLowerCase()}'s wall thickness`;
    const cap = changed.some(side => node[`${side}Capped`] === true) ? ' The file leaves out shoulder end caps.' : '';
    const massOverride = numOpt(node, 'overrideMass') !== undefined;
    const cgOverride = numOpt(node, 'overrideCGX') !== undefined;
    const effect = massOverride && !cgOverride
      ? ' The mass override can keep the mass fixed. The balance point can still change if recalculated.'
      : massOverride || cgOverride ? ' This can change the mass and balance point when they are recalculated.'
        : ' This can change the mass and balance point.';
    notes.push(`${shoulder} on “${noteField(nameOr(node, label))}” will reopen ${construction} in .rkt.${cap}${effect} Save as .ork to keep the shoulder as designed.`);
  };

  const emitPart = (node: ComponentNode, parent: ComponentNode | null, shoulderLabel?: string) => {
    // common() takes `parent` for the middle-position conversion — passed on
    // every call, never held in a variable the children re-set (see rocksimXb).
    switch (node.type) {
      case 'nosecone': {
        // A TAIL CONE has no RockSim form of its own: it goes out as the
        // transition it is (base forward, point aft, shoulder at the front),
        // exactly as desktop's exporter writes it (StageDTO.toNoseConeDTO).
        if (isTailCone(node)) {
          emitPart(tailConeAsTransition(node), parent, 'Tail cone');
          break;
        }
        emit('<NoseCone>');
        const baseRadius = nnum(node, 'aftRadius', 0.012);
        const bodyWall = nnum(node, 'thickness', 0.002);
        noteShoulderLoss(node, 'Nose cone', ['shoulder'], bodyWall);
        common(node, parent, 'Nose cone');
        emit(`<Len>${axialLength(node) * LEN}</Len>`);
        emit(`<BaseDia>${baseRadius * RAD}</BaseDia>`);
        emit(`<WallThickness>${bodyWall * LEN}</WallThickness>`);
        emit(`<ShapeCode>${NOSE_SHAPE_TO_CODE[String(node['shape'] ?? 'ogive')] ?? 1}</ShapeCode>`);
        emit(`<ShapeParameter>${rktShapeParameter(String(node['shape'] ?? 'ogive'), node)}</ShapeParameter>`);
        emit(`<ConstructionType>${node['filled'] === true ? 0 : 1}</ConstructionType>`);
        emit(`<ShoulderLen>${nnum(node, 'shoulderLength', 0) * LEN}</ShoulderLen>`);
        emit(`<ShoulderOD>${nnum(node, 'shoulderRadius', 0) * RAD}</ShoulderOD>`);
        // Emitted unconditionally (0 for a normal cone) — that is what RockSim
        // writes, and desktop parses it fine: its own test fixture
        // rocksimTestRocket1.rkt carries <BaseExtensionLen>66.675</BaseExtensionLen>.
        // Placed where RockSim's own files put it, after <ShoulderOD>.
        const baseExtension = baseExtOf.get(node.id ?? '') ?? 0;
        if (baseExtension > 1e-6) baseExtensions++;
        emit(`<BaseExtensionLen>${baseExtension * LEN}</BaseExtensionLen>`);
        attached(node);
        emit('</NoseCone>');
        break;
      }
      case 'transition': {
        emit('<Transition>');
        // An automatic end goes out at the radius the kernel takes from the
        // neighbour (resolveTransitionRadii). Two automatic ends facing each
        // other use the same disclosed display/fabrication placeholder.
        const ends = transitionEnds(node);
        const displayed = displayTransitionEnds({ ...node, foreRadius: ends.fore, aftRadius: ends.aft });
        const bodyWall = nnum(node, 'thickness', 0.002);
        noteShoulderLoss(node, shoulderLabel ?? 'Transition', ['foreShoulder', 'aftShoulder'], bodyWall);
        common(node, parent, 'Transition');
        emit(`<Len>${axialLength(node) * LEN}</Len>`);
        emit(`<FrontDia>${displayed.fore * RAD}</FrontDia>`);
        emit(`<RearDia>${displayed.aft * RAD}</RearDia>`);
        emit(`<WallThickness>${bodyWall * LEN}</WallThickness>`);
        emit(`<ShapeCode>${NOSE_SHAPE_TO_CODE[String(node['shape'] ?? 'conical')] ?? 0}</ShapeCode>`);
        // MUST follow <ShapeCode>: desktop's reader is SAX and its ShapeParameter
        // branch tests the shape type set when <ShapeCode> closed
        // (TransitionHandler.java:102-107). Emitted before it, desktop OpenRocket
        // silently drops the value. Our own reader is DOM-based and order-free,
        // so only the ordering test catches a mistake here.
        emit(`<ShapeParameter>${rktShapeParameter(String(node['shape'] ?? 'conical'), node)}</ShapeParameter>`);
        emit(`<ConstructionType>${node['filled'] === true ? 0 : 1}</ConstructionType>`);
        emit(`<FrontShoulderLen>${nnum(node, 'foreShoulderLength', 0) * LEN}</FrontShoulderLen>`);
        emit(`<FrontShoulderDia>${nnum(node, 'foreShoulderRadius', 0) * RAD}</FrontShoulderDia>`);
        emit(`<RearShoulderLen>${nnum(node, 'aftShoulderLength', 0) * LEN}</RearShoulderLen>`);
        emit(`<RearShoulderDia>${nnum(node, 'aftShoulderRadius', 0) * RAD}</RearShoulderDia>`);
        attached(node);
        emit('</Transition>');
        break;
      }
      case 'bodytube': {
        emit('<BodyTube>');
        common(node, parent, 'Body tube');
        const outerRadius = nnum(node, 'outerRadius', 0.012);
        emit(`<OD>${outerRadius * RAD}</OD>`);
        // RockSim sees a solid rod. Keep the flag and hollow wall for app round trips.
        emit(`<ID>${node['filled'] === true ? 0
          : boreForWall(outerRadius, kernelNum(node, 'thickness'))}</ID>`);
        if (node['filled'] === true) {
          emit('<mmrsim-filled>true</mmrsim-filled>');
          emit(`<mmrsim-hollow-wall-mm>${kernelNum(node, 'thickness') * LEN}</mmrsim-hollow-wall-mm>`);
        }
        emit(`<Len>${axialLength(node) * LEN}</Len>`);
        // Min-diameter: RockSim's BodyTube carries the same mount flag.
        emit(`<IsMotorMount>${node['motorMount'] === true ? 1 : 0}</IsMotorMount>`);
        if (node['motorMount'] === true) {
          emit(`<MotorDia>${motorDia(node, 0.012)}</MotorDia>`);
          emit(`<EngineOverhang>${nnum(node, 'motorOverhang', 0) * LEN}</EngineOverhang>`);
        }
        emit('<IsInsideTube>0</IsInsideTube>');
        attached(node);
        emit('</BodyTube>');
        break;
      }
      case 'innertube': {
        // Clusters: RockSim has no cluster concept — split into individual
        // tubes at the real cluster positions (the desktop does the same).
        const cluster = typeof node['cluster'] === 'string' ? (node['cluster'] as string) : undefined;
        // Each tube where the KERNEL puts it (InnerTube.getClusterPoints): the
        // pattern turned by clusterRotation − radialDirection, plus the tube's
        // own offset of radialPosition along radialDirection. This used to pass
        // neither angle nor offset (audit 2026-09-22, row 358, from review), so
        // a clustered tube with its own direction was written unturned, and any
        // tube set off the axis — clustered or single — was written ON it.
        const rp = nnum(node, 'radialPosition', 0);
        const rd = nnum(node, 'radialDirection', 0);
        const centres = clusterOffsets(cluster, nnum(node, 'outerRadius', 0.0095),
          nnum(node, 'clusterScale', 1), nnum(node, 'clusterRotation', 0), { radialDirection: rd })
          .map((off) => ({ y: off.y + rp * Math.cos(rd), z: off.z + rp * Math.sin(rd) }));
        // RockSim's RadialLoc/RadialAngle; an on-axis centre is written 0/0.
        const polar = (c: { y: number; z: number }): [number, number] => {
          const r = Math.hypot(c.y, c.z);
          return r > 0 ? [r, Math.atan2(c.z, c.y)] : [0, 0];
        };
        if (centres.length === 1) {
          emitInnerTube(node, parent, ...polar(centres[0]!));
        } else {
          centres.forEach((c, i) => emitInnerTube(node, parent, ...polar(c), i === 0 ? '' : ` (${i + 1})`, centres.length));
        }
        break;
      }
      case 'centeringring': case 'bulkhead': case 'engineblock': case 'tubecoupler': {
        // A bulkhead with a hole (importRkt, `holedBulkhead`) goes back as
        // RockSim's own bulkhead with that <ID>, which RockSim weighs with the
        // hole and this reader turns into the same ring, still a wall.
        const usage = node.type === 'bulkhead' || (node.type === 'centeringring' && node['holedBulkhead'] === true) ? 1
          : node.type === 'engineblock' ? 2 : node.type === 'tubecoupler' ? 4 : 0;
        emit('<Ring>');
        common(node, parent, 'Ring');
        // A radius the node leaves AUTOMATIC goes out at the size the kernel
        // flies, resolved by solidContextFor in file mode: the
        // OD is the bore the ring sits in (a nose cone's or transition's
        // profile included), and a centering ring's ID is the widest inner tube
        // overlapping it, at most its OD, or 0 (a solid disc) when none does
        // (CenteringRing.getInnerRadius; desktop's CenteringRingDTO writes the
        // same value). This took a centering ring's ID as OD − 2 mm, a 2 mm
        // annulus on every ring the Add menu makes, and the OD from the
        // parent's own stated outerRadius, 20 mm on any nose cone (2026-09-30
        // review). The old reading stays only where the context cannot resolve one.
        // A SOLID body tube is not one of those: it has a bore, of 0
        // (BodyTube.getInnerRadius when filled), which the kernel sizes an
        // automatic ring to and desktop's CenteringRingDTO writes (BulkheadDTO
        // and EngineBlockDTO extend it; OD from getOuterRadius). The context
        // gives no bore there, and the fallback read the tube's stated wall
        // instead.
        // Filled tapered hosts still return radius minus wall in the kernel;
        // fabrication refuses them, but that refusal must not zero file OD.
        resolvedRings ??= resolveTransitionRadii(ringTree);
        const ctx = solidContextFor(ringTree, node, 'file', resolvedRings);
        const solidHost = parent?.type === 'bodytube' && parent['filled'] === true;
        // A tube that states no radius or wall flies the kernel's (a body
        // tube's 12 mm with its 0.3 mm wall), which the context leaves
        // unresolved; any other host it cannot resolve keeps the placeholder.
        const kernelHost = parent?.type === 'bodytube' || parent?.type === 'innertube';
        const parentInner = Math.max(0, ctx.parentInnerRadius ?? (solidHost ? 0 : parent
          ? kernelHost ? kernelNum(parent, 'outerRadius') - kernelNum(parent, 'thickness')
            : nnum(parent, 'outerRadius', 0.012) - nnum(parent, 'thickness', 0.0005)
          : 0.012));
        const od = nnum(node, 'outerRadius', parentInner);
        const odMm = od * RAD;
        emit(`<OD>${odMm}</OD>`);
        const explicitInnerRadius = numOpt(node, 'innerRadius');
        const idMm = node.type === 'bulkhead' ? 0
          : explicitInnerRadius !== undefined ? explicitInnerRadius * RAD
          : node.type === 'centeringring' ? Math.min(ctx.mountOuterRadius ?? 0, od) * RAD
          : boreForWall(od, kernelNum(node, 'thickness'));
        if (node.type === 'centeringring' && usage === 0 && numOpt(node, 'innerRadius') === 0) {
          notes?.push(`“${noteField(nameOr(node, 'Centering ring'))}”: a solid centering ring is saved with inside diameter 0, `
            + 'which RockSim files use for an automatic hole. '
            + (ctx.mountOuterRadius === undefined ? 'It stays solid until a tube passes through it. '
              : 'It reopens with an automatic hole sized by the widest overlapping inner tube, up to the ring’s outside diameter. ')
            + 'Save as .ork to keep it solid.');
        }
        emit(`<ID>${idMm}</ID>`);
        emit(`<Len>${kernelNum(node, 'length') * LEN}</Len>`);
        emit(`<UsageCode>${usage}</UsageCode>`);
        emit('</Ring>');
        // A <Ring> has no <AttachedParts> any reader keeps (RockSim's schema
        // allows them; desktop's RingHandler, and this reader, ignore them), so
        // a coupler's own parts — an e-bay's bulkheads, sled, altimeter — were
        // simply not written. Desktop's TubeCouplerDTO writes them BESIDE the
        // coupler instead, each at an absolute station; these go out the same
        // way, from the parent's front where both are placed relatively.
        const kids = node.type === 'tubecoupler' ? node.children ?? [] : [];
        if (kids.length) {
          // Where this coupler's front lands in the file — itself lifted out of an
          // outer coupler, its own station is the one that coupler gave it.
          const cpPos = positionOf(node);
          const cpLen = axialLength(node);
          const own = liftedXb.get(node);
          const cpAbsolute = own ? own.mode === 1 : cpPos.method === 'absolute';
          const cpFront = own ? own.xb
            : parent && !cpAbsolute ? startFromPosition(cpPos, cpLen, axialLength(parent)) : cpPos.offset;
          for (const kid of kids) {
            const pos = positionOf(kid);
            const inCp = startFromPosition(pos, axialLength(kid), cpLen);
            liftedXb.set(kid, pos.method === 'absolute' ? { mode: 1, xb: pos.offset }
              : { mode: cpAbsolute ? 1 : 0, xb: cpFront + inCp });
            // The coupler stays its context (a ring's fallback bore is the
            // coupler's); the station is the lifted one above.
            emitPart(kid, node);
          }
          notes?.push(`“${noteField(nameOr(node, 'Tube coupler'))}”: its ${kids.length === 1 ? 'part goes' : `${kids.length} parts go`}`
            + ' into the tube around it at the same front positions — RockSim keeps no parts inside a coupler. The app keeps their packed dimensions in extra fields; other readers ignore those fields and can change recovery dimensions and CG. Check the save losses before flying in another program.');
        }
        break;
      }
      case 'trapezoidfinset': case 'ellipticalfinset': case 'freeformfinset': {
        const isCustom = node.type === 'freeformfinset';
        emit(isCustom ? '<CustomFinSet>' : '<FinSet>');
        common(node, parent, 'Fin set');
        emit(`<FinCount>${Math.round(nnum(node, 'finCount', 3))}</FinCount>`);
        emit(`<ShapeCode>${isCustom ? 2 : node.type === 'ellipticalfinset' ? 1 : 0}</ShapeCode>`);
        emit(`<Thickness>${nnum(node, 'thickness', 0.003) * LEN}</Thickness>`);
        emit(`<TipShapeCode>${CROSS_SECTION_TO_CODE[String(node['crossSection'] ?? 'square')] ?? 0}</TipShapeCode>`);
        if (node.type === 'trapezoidfinset') {
          emit(`<RootChord>${nnum(node, 'rootChord', 0.05) * LEN}</RootChord>`);
          emit(`<TipChord>${nnum(node, 'tipChord', 0.03) * LEN}</TipChord>`);
          emit(`<SweepDistance>${kernelNum(node, 'sweep') * LEN}</SweepDistance>`);
          emit(`<SemiSpan>${nnum(node, 'height', 0.03) * LEN}</SemiSpan>`);
        } else if (node.type === 'ellipticalfinset') {
          emit(`<RootChord>${nnum(node, 'rootChord', 0.05) * LEN}</RootChord>`);
          emit(`<SemiSpan>${nnum(node, 'height', 0.03) * LEN}</SemiSpan>`);
        } else {
          // No outline flies FreeformFinSet's own (KERNEL_DEFAULT_FIN_POINTS);
          // this wrote an empty <PointList>.
          const pts = Array.isArray(node['points']) ? node['points'] as [number, number][] : KERNEL_DEFAULT_FIN_POINTS;
          // RockSim point order is the REVERSE of ours.
          const s = [...pts].reverse().map(([x, y]) => `${x * LEN},${y * LEN}`).join('|');
          if (checkSavedOutline) checkSavedOutline(parsePointList(s).pts);
          emit(`<PointList>${s}${s ? '|' : ''}</PointList>`);
        }
        if (nnum(node, 'tabHeight', 0) > 0 && nnum(node, 'tabLength', 0) > 0) {
          emit(`<TabLength>${nnum(node, 'tabLength', 0) * LEN}</TabLength>`);
          emit(`<TabDepth>${nnum(node, 'tabHeight', 0) * LEN}</TabDepth>`);
          const outlined = isCustom && !Array.isArray(node['points'])
            ? { ...node, points: KERNEL_DEFAULT_FIN_POINTS.map(([x, y]) => [x, y]) } : node;
          emit(`<TabOffset>${finTabFront(outlined, finRootChord(outlined)) * LEN}</TabOffset>`);
        }
        // Radians — matching the desktop's RockSim exporter (FinSetDTO).
        const cant = nnum(node, 'cant', 0);
        if (cant !== 0) {
          emit(`<CantAngle>${cant}</CantAngle>`);
          wroteFinCant = true;
        }
        const rotation = writtenFinRotation(node);
        if (rotation !== 0) {
          emit(`<RadialAngle>${rotation}</RadialAngle>`);
        }
        emit(isCustom ? '</CustomFinSet>' : '</FinSet>');
        break;
      }
      case 'podset': case 'parallelstage': {
        if (!stampedPodAngles) {
          emit(RKT_ABSOLUTE_POD_ANGLES);
          stampedPodAngles = true;
        }
        // RockSim pods are single-instance — split N instances into N
        // <ExternalPod>s around the ring (the desktop does the same);
        // parallel stages export as Detachable pods.
        // The count the kernel flies: two when none is stated (flownInstanceCount).
        const count = flownInstanceCount(node);
        const parentR = parent?.type === 'bodytube' ? nnum(parent, 'outerRadius', 0.012) : 0;
        // Its transitions' automatic ends as flown, for the bounding radius.
        const centerR = resolveAssemblyRadius({ ...node, children: (node.children ?? []).map((c) => {
          if (c.type !== 'transition') return c;
          const ends = transitionEnds(c);
          return { ...c, ...(ends.fore !== undefined ? { foreRadius: ends.fore } : {}),
            ...(ends.aft !== undefined ? { aftRadius: ends.aft } : {}) };
        }) }, parentR);
        const enclosingPodAngle = podAngle;
        const angle0 = nnum(node, 'angleOffset', 0) + (enclosingPodAngle ?? 0);
        const lugAngles: number[] = [];
        const collectLugAngles = (part: ComponentNode) => {
          // Nested assemblies choose their own frame. Of the children this
          // writer carries, only launch lugs have a clamping desktop setter.
          if (part.type === 'podset' || part.type === 'parallelstage') return;
          if (part.type === 'launchlug') lugAngles.push(reducePi(nnum(part, 'angleOffset', 0)));
          for (const child of part.children ?? []) collectLugAngles(child);
        };
        for (const child of node.children ?? []) collectLugAngles(child);
        const at = massAt(node);
        let losesLugAngles = false;
        for (let i = 0; i < count; i++) {
          emit('<ExternalPod>');
          // Each pod its share, as desktop's own split writes it
          // (RocketComponent.splitInstances: getOverrideMass() / count). The
          // kernel weighs a set's override ONCE, for the whole assembly
          // (MassCalculation.calculateStructure, after the instance loop), so
          // written whole on every pod, a pair weighed at 400 g reached RockSim,
          // desktop and this app's own re-open at 800 g. And at its parts'
          // centre, which every pod shares (massAt).
          common(node, parent, node.type === 'podset' ? 'Pod' : 'Booster', { copies: count, massAt: at });
          emit('<AutoCalcRadialDistance>0</AutoCalcRadialDistance>');
          emit('<AutoCalcRadialAngle>0</AutoCalcRadialAngle>');
          emit(`<Detachable>${node.type === 'parallelstage' ? 1 : 0}</Detachable>`);
          emit('<Removed>0</Removed>');
          emit(`<RadialLoc>${centerR * LEN}</RadialLoc>`);
          // Desktop clamps a lug both before and after subtracting the pod
          // angle. Prefer the wrapped pod angle, then an equivalent full turn
          // that keeps every lug's absolute angle within the clamp bounds. A lug
          // at +/-pi fits a frame with either sign (the same direction; reducePi
          // turns the app's default +pi into -pi), tried only when no frame fits
          // the lugs as stored, so the app's own round trip keeps their sign.
          const wrapped = reducePi(angle0 + (2 * Math.PI * i) / count);
          const candidates = [wrapped, wrapped - 2 * Math.PI, wrapped + 2 * Math.PI];
          const inBounds = (angle: number) => angle >= -Math.PI - 1e-9 && angle <= Math.PI + 1e-9;
          const frame = candidates.find(candidate => lugAngles.every(local => inBounds(candidate + local)))
            ?? candidates.find(candidate => lugAngles.every(local => inBounds(candidate + local)
              || (Math.abs(Math.abs(local) - Math.PI) <= 1e-9 && inBounds(candidate - local))));
          losesLugAngles ||= frame === undefined;
          podAngle = frame ?? wrapped;
          emit(`<RadialAngle>${podAngle}</RadialAngle>`);
          emit('<AttachedParts>');
          // `folded` tubes went out inside their cone's <BaseExtensionLen>.
          for (const kid of node.children ?? []) { if (folded.has(kid)) continue; emitPart(kid, node); }
          emit('</AttachedParts>');
          emit('</ExternalPod>');
        }
        const label = podLabels.get(node);
        if (losesLugAngles && label) {
          const occurrence = podCounts.get(label.name)! > 1 ? ` (pod ${noticeNumber(label.index)})` : '';
          notes?.push(`Pod “${label.name}”${occurrence}: `
            + 'this .rkt can change launch lug angles when opened in desktop OpenRocket. '
            + 'Use .ork to keep the lug directions and check that they line up with the launch guide.');
        }
        podAngle = enclosingPodAngle;
        break;
      }
      case 'launchlug': {
        emit('<LaunchLug>');
        common(node, parent, 'Launch lug');
        const outerRadius = nnum(node, 'outerRadius', 0.0022);
        emit(`<OD>${outerRadius * RAD}</OD>`);
        emit(`<ID>${boreForWall(outerRadius, nnum(node, 'thickness', 0.0003))}</ID>`);
        emit(`<Len>${nnum(node, 'length', 0.05) * LEN}</Len>`);
        // The clock angle around the body, in RADIANS — desktop's own mapping
        // (rocksim/export/LaunchLugDTO.java:39 setRadialAngle(getAngleOffset()),
        // read straight back by importt/LaunchLugHandler.java:76). Omitted
        // until v0.103, so a lug the user had angled came back out at RockSim's
        // 0 and every .rkt this app wrote lost that half of the placement.
        const angle = podAngle === null ? nnum(node, 'angleOffset', 0) : reducePi(nnum(node, 'angleOffset', 0)) + podAngle;
        // Desktop clamps the lug setter; write the equivalent angle the app flies.
        // Match the pod frame's tolerance: a rounding overshoot at pi must
        // clamp to that boundary, rather than wrap to the opposite side.
        const writtenAngle = podAngle !== null && Math.abs(angle) <= Math.PI + 1e-9
          ? Math.max(-Math.PI, Math.min(Math.PI, angle))
          : Math.abs(angle) > Math.PI ? reducePi(angle) : angle;
        emit(`<RadialAngle>${writtenAngle}</RadialAngle>`);
        emit('</LaunchLug>');
        break;
      }
      case 'tubefinset': {
        emit('<TubeFinSet>');
        common(node, parent, 'Tube fins');
        emit(`<TubeCount>${Math.round(nnum(node, 'finCount', 6))}</TubeCount>`);
        emit(`<MaxTubesAllowed>${Math.round(nnum(node, 'finCount', 6))}</MaxTubesAllowed>`);
        // On a body tube an automatic radius is the touching one around it
        // (tubeFinRadius) and an absent wall the tube's own (tubeFinWall;
        // BodyTube.addChild), as the kernel flies them; they were written as
        // 12 mm and 0.5 mm. On another parent the kernel's body radius is a
        // profile this does not resolve, and the placeholders stay.
        const host = parent?.type === 'bodytube' ? parent : undefined;
        const tubeR = host && numOpt(node, 'outerRadius') === undefined
          ? tubeFinRadius(node, kernelNum(host, 'outerRadius')) : nnum(node, 'outerRadius', 0.012);
        const wall = host
          ? tubeFinWall(node, tubeR, host['filled'] === true ? kernelNum(host, 'outerRadius') : kernelNum(host, 'thickness'))
          : nnum(node, 'thickness', 0.0005);
        emit(`<OD>${tubeR * RAD}</OD>`);
        emit(`<ID>${boreForWall(tubeR, wall)}</ID>`);
        emit(`<Len>${nnum(node, 'length', 0.1) * LEN}</Len>`);
        const rotation = writtenFinRotation(node);
        if (rotation !== 0) {
          emit(`<RadialAngle>${rotation}</RadialAngle>`);
        }
        emit('</TubeFinSet>');
        break;
      }
      case 'parachute': {
        emit('<Parachute>');
        common(node, parent, 'Parachute');
        const count = rktRecoveryCount(node);
        emit(`<Dia>${nnum(node, 'diameter', 0.3) / Math.sqrt(count) * LEN}</Dia>`);
        // RKT-POLY-1: RockSim assumes six sides when SideCount is absent.
        emit('<SideCount>0</SideCount>');
        // The Cd it flies, as desktop's ParachuteDTO writes getCD(): a blank
        // one is the kernel's automatic 0.8 (kernelRecoveryCd). This wrote
        // RockSim's 0.75, which RockSim flies and this app's reader turns back
        // into Auto.
        emit(`<DragCoefficient>${kernelRecoveryCd(node)}</DragCoefficient>`);
        emit(`<ShroudLineCount>${Math.round(nnum(node, 'lineCount', 6))}</ShroudLineCount>`);
        emit(`<ShroudLineLen>${nnum(node, 'lineLength', 0.3) * LEN}</ShroudLineLen>`);
        // The other half of the same defect: desktop writes both
        // (ParachuteDTO.java:56-63, density × 1) and we wrote neither, so a
        // chute exported from here reached RockSim with weightless lines.
        // A chute that states no line density flies the engine's default line
        // material (Parachute's constructor; KERNEL_DEFAULT_MATERIALS.line), so
        // that goes out, named, as desktop writes every chute's. A stated 0
        // flies weightless lines and is preserved as an explicit zero.
        const shroud = flownMaterial(node, 'lineDensity', 'lineMaterialName', KERNEL_DEFAULT_MATERIALS.line);
        if (shroud.density >= 0) {
          emit(`<ShroudLineMassPerMM>${shroud.density / count}</ShroudLineMassPerMM>`);
          // Desktop applies the density when it reads the material name.
          emit(`<ShroudLineMaterial>${esc(shroud.name.trim() ? shroud.name : 'custom')}</ShroudLineMaterial>`);
        }
        emit(`<ChuteCount>${count}</ChuteCount>`);
        const hole = nnum(node, 'spillHoleDiameter', 0) / Math.sqrt(count) * LEN;
        emit(`<SpillHoleDia>${hole}</SpillHoleDia>`);
        emit('</Parachute>');
        break;
      }
      case 'streamer': {
        emit('<Streamer>');
        common(node, parent, 'Streamer');
        emit(`<Len>${nnum(node, 'stripLength', 0.5) * LEN}</Len>`);
        const count = rktRecoveryCount(node);
        emit(`<Width>${nnum(node, 'stripWidth', 0.05) / count * LEN}</Width>`);
        if (count > 1) emit(`<StreamerCount>${count}</StreamerCount>`);
        // A blank Cd goes out as the automatic one the kernel computes for this
        // strip (kernelRecoveryCd), not RockSim's 0.75.
        emit(`<DragCoefficient>${kernelRecoveryCd(node)}</DragCoefficient>`);
        emit('</Streamer>');
        break;
      }
      case 'shockcord': {
        emit('<MassObject>');
        common(node, parent, 'Shock cord');
        emit('<TypeCode>1</TypeCode>');
        emit(`<Len>${nnum(node, 'cordLength', 0.3) * LEN}</Len>`);
        emit('</MassObject>');
        break;
      }
      case 'fairing': {
        // RockSim has no external-protuberance component — keep at least the
        // MASS so CG survives the export (aero effect is lost, documented).
        emit('<MassObject>');
        // A point at the shroud's CG. The kernel flies it as a strake fin
        // (treeModel engineTree), whose CG sits off the middle when one end is
        // streamlined and the other is not, so the kernel's own CG leads; half
        // the length is the symmetric case, for a caller with no compInfo.
        const shroudLen = nnum(node, 'length', 0.08);
        common(node, parent, `${nameOr(node, 'Camera shroud')} (mass only)`, {
          knownMass: nnum(node, 'mass', 0.03) * MASS, useKnownCG: true,
          point: { cg: (node.id ? overrideFor(compInfo, node.id)?.cgX : undefined) ?? shroudLen / 2, length: shroudLen },
        });
        emit('<TypeCode>0</TypeCode>');
        emit(`<Len>${shroudLen * LEN}</Len>`);
        emit('</MassObject>');
        break;
      }
      case 'masscomponent': {
        emit('<MassObject>');
        // KnownMass/UseKnownCG must be emitted ONCE (readers take the first
        // match) — pass the real mass through common() instead of duplicating.
        // An override, when set, IS the component's real mass — passing the
        // `mass` param unconditionally shipped the 10 g default for every
        // override-edited mass component (big CG error in RockSim).
        // A blank mass flies MassComponent's 10 g (kernelNum); this wrote 0.
        const massKg = numOpt(node, 'overrideMass') ?? kernelNum(node, 'mass');
        // A point at the component's CG, measured from its own front: the
        // stated override (a RockSim import pins one on the file's point),
        // else the kernel's, else the body's middle — where the kernel puts a
        // MassObject's CG (MassObject.java:230-231) and where App's compInfo
        // would say it is.
        const bodyLen = nnum(node, 'length', 0.02);
        const cg = numOpt(node, 'overrideCGX')
          ?? (node.id ? overrideFor(compInfo, node.id)?.cgX : undefined) ?? bodyLen / 2;
        common(node, parent, 'Mass', {
          knownMass: massKg * MASS, useKnownCG: true, point: { cg, length: bodyLen },
        });
        emit('<TypeCode>0</TypeCode>');
        // Keep the source Len for an untouched import, including a clamped one.
        const rawLength = numOpt(node, 'rocksimLen');
        const importedLength = numOpt(node, 'rocksimImportedLength') ?? bodyLen;
        const writtenLength = bodyLen === importedLength ? rawLength ?? bodyLen : bodyLen;
        emit(`<Len>${writtenLength * LEN}</Len>`);
        if (chargeLinks.has(node)) chargeOutputs.set(node, chargeOutputs.has(node) ? null : lines.length);
        // RECOVERY-CHARGES-1: every Deployment charge keeps its type and note, so a second save loses nothing.
        if (isDeploymentCharge(node)) {
          emit(`<${CHARGE_TYPE_MARK}>deploymentcharge</${CHARGE_TYPE_MARK}>`);
          input.writtenChargeTypes?.add(node);
          const altimeter = chargeAltimeterForFile(node);
          if (altimeter) emit(`<${CHARGE_ALTIMETER_MARK}>${esc(altimeter)}</${CHARGE_ALTIMETER_MARK}>`);
          const comment = node['comment'];
          if (typeof comment === 'string' && comment) emit(`<${CHARGE_NOTE_MARK}>${esc(comment)}</${CHARGE_NOTE_MARK}>`);
        }
        emit('</MassObject>');
        break;
      }
      default:
        // stage handled by the caller; unknown types dropped (like the desktop)
        break;
    }
  };

  emit('<RockSimDocument>');
  emit('<FileVersion>4</FileVersion>');
  emit('<DesignInformation>');
  emit('<RocketDesign>');
  // XML comments carry no RockSim fields. Only mark designs with sibling sets
  // sharing a blade direction; ordinary exports retain their existing text.
  const repeatedFinAngles = (nodes: ComponentNode[]): boolean => {
    const fins = nodes.filter(n => n.type.endsWith('finset'));
    return fins.some((n, i) => fins.slice(0, i).some(p => shareFinDirection(n, p)))
      || nodes.some(n => repeatedFinAngles(n.children ?? []));
  };
  if (repeatedFinAngles(stagesIn)) emit('<!-- MMRocket Sim: keep fin rotations -->');
  emit(`<Name>${esc(name)}</Name>`);
  emit(`<StageCount>${stagesIn.length}</StageCount>`);
  // Each stage's known mass, top-down like the parts: index 0, the sustainer,
  // is <Stage3Mass>. A one-stage rocket's Measured mass & CG box is the same
  // quantity, and the one importRkt fills from it, so it goes out there when
  // no stage override holds the slot; RockSim's is a mass, so a balance point
  // alone has nowhere to go. More stages than one and the box, which is the
  // whole rocket's, has no slot either.
  const fromStage = stagesIn.map(stageKnown);
  const known = [...fromStage];
  const boxMass = measured?.massKg;
  const boxCg = measured?.cgM;
  if ((boxMass != null || boxCg != null) && (stagesIn.length !== 1 || fromStage[0] !== undefined
      || !(Number.isFinite(boxMass) && boxMass! > 0) || (boxCg != null && boxCg <= 0))) {
    notes?.push('Measured mass & CG have no separate fields in .rkt: only a positive one-stage known mass and positive CG can reopen, and a stage override takes that slot when it supplies a known mass.');
  }
  if (stagesIn.length === 1 && !known[0] && typeof boxMass === 'number' && Number.isFinite(boxMass) && boxMass > 0) {
    known[0] = {
      massG: boxMass * MASS,
      cgMm: typeof boxCg === 'number' && Number.isFinite(boxCg) && boxCg > 0 ? boxCg * LEN : 0,
    };
    notes?.push(`Measured mass & CG figures are saved as RockSim's known stage mass${known[0]!.cgMm > 0 ? ' and balance point' : ''}. `
      + 'RockSim and desktop OpenRocket fly these instead of the stage\'s parts. '
      + 'The app still flies the parts until you apply the measured figures as ballast. Check mass, CG and stability in the receiving program before flying.');
  }
  if (known.some((k) => k !== undefined)) {
    // RockSim's own order, and BEFORE <Stage3Parts>: desktop's reader is SAX
    // and builds each stage, override and all, when its parts open.
    for (const i of [0, 1, 2]) emit(`<Stage${3 - i}Mass>${known[i]?.massG ?? 0}</Stage${3 - i}Mass>`);
    emit(`<Stage3CG>${known[0]?.cgMm ?? 0}</Stage3CG>`);
    emit(`<Stage2CGAlone>${known[1]?.cgMm ?? 0}</Stage2CGAlone>`);
    emit(`<Stage1CGAlone>${known[2]?.cgMm ?? 0}</Stage1CGAlone>`);
    emit('<UseKnownMass>1</UseKnownMass>');
  }
  // What a stage override becomes on the way back in here: importRkt reads
  // a known mass into Measured mass & CG, or for more stages than one into
  // a note, and never pins the stage (ruling 2026-08-23), so the design it
  // re-opens flies the parts. An override that moves nothing can also be
  // lost, even when the measured box holds the slot instead; say that too.
  stagesIn.forEach((s, i) => {
    // Loss notes must also work in the engine-free Save preview. A CG-only
    // or zero-mass override may acquire a known mass from compInfo, but that
    // cannot preserve the editable override either way. Only this wording
    // changes: stageKnown above still owns exactly what goes into the XML.
    if (numOpt(s, 'overrideMass') === undefined && numOpt(s, 'overrideCGX') === undefined) return;
    const cg = numOpt(s, 'overrideCGX');
    const stageCg = fromStage[i]?.cgMm;
    const cgSkipped = cg !== undefined && stageCg !== undefined && stageCg <= 0;
    const skippedText = cgSkipped
      ? ' The written stage balance point is at or ahead of the stage front. Desktop OpenRocket uses the CG it calculates from the parts instead. Check balance and stability before flying.'
      : '';
    const positiveMassOverride = nnum(s, 'overrideMass', 0) > 0;
    if (!known[i] && numOpt(s, 'overrideMass') === 0 && s['overrideSubcomponentsMass'] === true) {
      const balanceLoss = cg !== undefined && s['overrideSubcomponentsCG'] === true;
      notes?.push(`“${noteField(nameOr(s, `Stage ${i + 1}`))}”: the zero mass override${balanceLoss ? ' and CG override are' : ' is'} omitted. `
        + `The receiving program will fly the parts’ weight${balanceLoss ? ' and calculate their balance point' : ''}. `
        + 'Save as .ork to keep the override and check mass, CG and stability before flying.');
      return;
    }
    if (!fromStage[i] && positiveMassOverride) {
      notes?.push(`“${noteField(nameOr(s, `Stage ${i + 1}`))}”: with “Use instead of everything inside” off, the stage mass${cg === undefined ? ' override is' : ' and CG overrides are'} omitted because the stage’s full mass and CG could not be calculated. `
        + 'This can change mass, balance and stability in the receiving program. Save as .ork to keep the overrides and check those figures before flying.');
      return;
    }
    if (!fromStage[i] && cg !== undefined && s['overrideSubcomponentsCG'] === true) {
      notes?.push(`“${noteField(nameOr(s, `Stage ${i + 1}`))}”: the stage CG override is omitted because the stage’s CG could not be calculated. `
        + 'This can change balance and stability in the receiving program. Save as .ork to keep the override and check those figures before flying.');
      return;
    }
    if (!positiveMassOverride) {
      notes?.push(`“${noteField(nameOr(s, `Stage ${i + 1}`))}”: Stage mass/CG overrides are not preserved as editable stage settings.`
        + ' Any computed stage weight reopens here as Measured mass & CG (multi-stage weights as a note only),'
        + ' so the reopened design flies its parts until you apply it. Save a .ork file to keep the overrides.'
        + skippedText);
      return;
    }
    const both = cg !== undefined && !cgSkipped;
    notes?.push(`“${noteField(nameOr(s, `Stage ${i + 1}`))}”: its ${both ? 'mass and CG overrides go' : 'mass override goes'}`
      + " out as RockSim's known mass for the stage, which RockSim and desktop OpenRocket fly in place of its parts. "
      + (stagesIn.length === 1
        ? 'This app opens that into Measured mass & CG on the Design tab instead of pinning the stage, so the design '
          + 're-opened here flies its parts until you apply it there.'
        : "This app opens a multi-stage rocket's stage masses as a note only, so the design re-opened here flies its parts.")
      + skippedText
      + ` Save a .ork file to keep ${both ? 'them' : cgSkipped ? 'the overrides' : 'it'}.`);
  });
  // Slots are top-down: our stage 0 (sustainer) = Stage3Parts.
  const slots = ['Stage3Parts', 'Stage2Parts', 'Stage1Parts'];
  for (const [i, slot] of slots.entries()) {
    emit(`<${slot}>`);
    if (i < stagesIn.length) {
      // `folded` tubes went out inside their cone's <BaseExtensionLen>.
      for (const node of stagesIn[i]!.children ?? []) { if (folded.has(node)) continue; emitPart(node, null); }
    }
    emit(`</${slot}>`);
  }
  if (wroteFinCant) compatibilityNotes?.push('When reopening this .rkt, desktop OR drops fin cant, which can change how the rocket rolls.');
  emitRecovery('SimulationEventList');
  emit('</RocketDesign>');
  emit('</DesignInformation>');
  // Motors: the desktop exporter omits these; we write EngineSets so RockSim
  // (and our own re-import) sees the loaded motors — WHERE RockSim keeps them
  // (audit 2026-09-22). This used to write the <StageNEngines> blocks directly
  // under <RocketDesign>, a place no RockSim-written file uses: in the 939-file
  // corpus, all 676 files that carry a motor keep their engine sets in
  // RockSimDocument > SimulationResultsList > SimulationResults, after
  // </DesignInformation>, with all three <StageNEngines> present even when a
  // slot is empty, and every engine set in the field order below. So one
  // simulation, the loaded motors, in that shape. NOT verified in RockSim
  // itself: a RockSim-written simulation has about 140 children (results,
  // launch conditions, events; 141 in Estes/Loadstar.rkt) where this writes
  // five, and whether RockSim reads the motors of a block without the rest is
  // unknown here. It is RockSim's own placement, which
  // the old one was not. No motor, no block, as before.
  const stageMotors = [0, 1, 2].map((i) => (i >= stagesIn.length ? [] : Object.entries(motors ?? {}).filter(([id]) =>
    (function inStage(nodes: ComponentNode[]): boolean {
      return nodes.some((n) => n.id === id || inStage(n.children ?? []));
    })(stagesIn[i]!.children ?? []))));
  const hasMotors = stageMotors.some((s) => s.length > 0);
  if (recoveryCopies.some(({ node }) => {
    const own = deploymentTuple(node);
    const active = hasMotors && node.id ? overrideFor(overrides.deployments, node.id) : undefined;
    return foldDeployEvent(own.deployEvent) !== 'ejection' || own.deployDelay !== 0
      || (active !== undefined && (foldDeployEvent(active.deployEvent) !== 'ejection' || active.deployDelay !== 0));
  })) notes?.push('Desktop OpenRocket 24.12 does not read .rkt deployment settings: it will open every recovery device at the motor\'s ejection charge, with no added delay, once a motor is assigned. RockSim and OpenRocket 26.11 read the saved deployment settings. Check deployment in the receiving program before flying; save .ork to keep it in desktop OpenRocket.');
  // S1b-b2: the same writer supplies the save preview and the export receipt.
  if (notes) {
    const examples: string[] = [];
    let combined = 0;
    for (const node of new Set(recoveryCopies.map(copy => copy.node))) {
      const count = rktRecoveryCount(node);
      if (count <= 1) continue;
      if (++combined > NOTE_NAME_LIMIT) continue;
      const kind = node.type === 'parachute' ? 'canopies' : 'streamers';
      examples.push(`“${noteField(nameOr(node, node.type), 80)}” is saved as ${count} ${kind}. Desktop OpenRocket 24.12 opens only one of them, so the rocket comes down faster there. Check recovery there before flying.`);
    }
    for (const [index, line] of examples.entries()) {
      // Separate devices can share a name. Keep their lines distinct in the save preview.
      const matching = examples.filter(example => example === line).length;
      const ordinal = examples.slice(0, index + 1).filter(example => example === line).length;
      notes.push(matching === 1 ? line : `${line} Device ${ordinal} of ${matching} shown with this name and count.`);
    }
    const more = combined - NOTE_NAME_LIMIT;
    if (more > 0) notes.push(`${more} more ${more === 1 ? 'device with several canopies or streamers has' : 'devices with several canopies or streamers have'} the same problem.`);
  }
  if (!hasMotors && recoveryCopies.some(({ node }) => {
    const override = node.id ? overrideFor(overrides.deployments, node.id) : undefined;
    return override && sparsify(deploymentTuple(node), override);
  })) {
    // A recovery-only SimulationResults block is not verified with RockSim.
    // The shared dry-run writer also supplies this loss to the pre-save preview.
    notes?.push('Recovery overrides are not saved in a motorless .rkt; it reopens with the recovery devices\' own settings. Save as .ork to keep the overrides.');
  }
  if (hasMotors) {
    emit('<SimulationResultsList>');
    emit('<SimulationResults>');
    // Staging timer, so a .rkt written here round-trips through our own
    // importer (and through RockSim) with its staging intact. RockSim
    // measures IgnitionDelay from the stage below's separation (ejection).
    // Subtract its shared ejection delay from a burnout timer. On the LOWEST
    // stage carrying a motor nothing below it burns, and RockSim counts the
    // delay from launch — its stored results show it above an empty booster
    // slot (Blackhawk_2-stage.rkt) and on single-stage air-start clusters
    // (8 in Goblin 4 x 75mm.rkt: K828FJ at 3.2 s, TimeToBurnout 5.70 s) — so
    // a 'launch' motor there writes its delay too (audit 2026-09-22 review),
    // and the importer reads it back as 'launch' on the bottom stage and above
    // an empty one alike.
    //
    // EVERY EVENT ROCKSIM CAN SAY, SAID (seam review of the same audit). The
    // writer took only 'burnout', and 'launch' on the lowest stage, so the
    // kernel's default — 'automatic' — lost its delay everywhere: fx 38-54
    // 2-stage.CDX1's M1350W on automatic/12 s flew IGNITION@12.00 and reopened
    // from a .rkt at 0.00. 'automatic' is the kernel's LAUNCH on the bottom
    // stage and on a strap-on (AxialStage / ParallelStage.isLaunchStage), and
    // there it is written as a launch. Above it, 'automatic' is the EJECTION
    // CHARGE of the stage directly below (IgnitionEvent.EJECTION_CHARGE), which
    // RockSim names directly: write the timer after that charge unchanged.
    // A burnout timer needs a shared finite delay to invert the import. What is left —
    // launch above the pad stage, burnout or a charge on the pad stage (where
    // nothing burns below: the kernel never lights it), a charge below whose
    // motors disagree or are plugged, and 'never' — RockSim has no words for,
    // and each is named in `notes` with what the file says instead.
    const lowestSlot = Math.max(...[0, 1, 2].filter((i) => stageMotors[i]!.length > 0));
    const bottomSlot = stagesIn.length - 1;
    const strapOn = (id: string): boolean => {
      const walk = (nodes: ComponentNode[], inStrap: boolean): boolean | null => {
        for (const n of nodes) {
          const here = inStrap || n.type === 'parallelstage';
          if (n.id === id) return here;
          const found = walk(n.children ?? [], here);
          if (found !== null) return found;
        }
        return null;
      };
      return walk(stagesIn.flatMap((s) => s.children ?? []), false) === true;
    };
    // Use the same value for timing arithmetic and the emitted EjectionDelay.
    // A resolved Auto may write a number; an unresolved every-delay writes -1.
    const everyDelay = (m: OrkExportMotor): boolean => m.rktEveryDelay === true
      || (m.autoDelay === true
        && !(m.exMotorId && delayOptions({ delays: m.exDelays ?? m.exDefinition?.delays ?? '' }).length)
        && rktEveryDelay(m.designation, m.manufacturer ?? 'unknown')?.autoDelay === true);
    const writtenEjectionDelay = (m: OrkExportMotor): number => everyDelay(m) ? RKT_EVERY_DELAY
      : Number.isFinite(m.delay) ? m.delay : RKT_PLUGGED_DELAY;
    /** The one finite, non-sentinel delay actually written on slot `i + 1`, else null. */
    const sharedDelayBelow = (i: number): number | null => {
      const below = stageMotors[i + 1] ?? [];
      const delays = new Set(below.map(([, m]) => writtenEjectionDelay(m)));
      const [d] = delays;
      return below.length > 0 && delays.size === 1 && d !== undefined && Number.isFinite(d) && d >= 0 ? d : null;
    };
    /** Every motor below writes plugged: no charge triggers RockSim separation. */
    const pluggedBelow = (i: number): number => {
      const below = stageMotors[i + 1] ?? [];
      return below.every(([, m]) => writtenEjectionDelay(m) === RKT_PLUGGED_DELAY) ? below.length : 0;
    };
    const writtenIgnition = new Map<string, number>();
    const lostIgnition = new Set<string>();
    for (const i of [0, 1, 2]) {
      for (const [id, m] of stageMotors[i]!) {
        const delay = m.ignitionDelay ?? 0;
        const raw = knownIgnitionEvent(m.ignitionEvent) ?? 'automatic';
        const event = raw !== 'automatic' ? raw
          : i === bottomSlot || strapOn(id) ? 'launch' : 'ejectioncharge';
        const shared = i !== lowestSlot ? sharedDelayBelow(i) : null;
        const said = i === lowestSlot ? event === 'launch'
          : event === 'burnout' ? shared !== null : event === 'ejectioncharge' && shared !== null;
        // Whole microseconds avoid decimal round-trip drift.
        const written = event === 'burnout' && shared !== null ? Math.max(0, Math.round((delay - shared) * 1e6) / 1e6) : delay;
        if (!Number.isFinite(written)) throw new Error(`Motor “${noteField(m.designation)}”: .rkt cannot represent its ignition delay. Save as .ork to keep the timer or check the ignition settings on Motors & Configuration before flying.`);
        writtenIgnition.set(id, written);
        if (event === 'burnout' && shared !== null && delay < shared) {
          lostIgnition.add(`“${noteField(m.designation)}” lights ${delay} s after the burnout of the stage below, before that stage separates in RockSim (${shared} s after its burnout), so the .rkt lights it at separation (ignition delay 0).`);
        }
        if (said) continue;
        if (event === 'burnout' && i !== lowestSlot) {
          const below = stageMotors[i + 1] ?? [];
          const plugged = pluggedBelow(i);
          const why = plugged > 0 ? `, whose motor${plugged === 1 ? ' is' : 's are all'} plugged`
            : below.length === 0 ? ', which has no motor'
              : below.some(([, m]) => writtenEjectionDelay(m) === RKT_EVERY_DELAY)
                ? ', whose ejection delay is unresolved' : ', whose motors do not share one ejection delay';
          const consequence = plugged > 0 || below.length === 0
            ? 'with no ejection charge, that stage never triggers separation, so the upper motor does not light in RockSim'
            : 'its separation time is not one shared numeric ejection delay, so the ignition timing can change';
          lostIgnition.add(`“${noteField(m.designation)}” lights ${delay} s after the burnout of the stage below${why}. The .rkt writes IgnitionDelay ${written} s, which RockSim counts from that stage's separation; ${consequence}. Check the staging on Motors & Configuration before flying.`);
          continue;
        }
        const after = i === lowestSlot ? 'after launch' : 'after the separation of the stage below';
        const what = event === 'never' ? 'is set never to light'
          : event === 'launch' ? 'lights at launch, above the stage that leaves the pad'
            : event === 'burnout' ? 'lights on the burnout of the stage below'
              : 'lights on the ejection charge of the stage below';
        const plugged = event === 'ejectioncharge' && i !== lowestSlot ? pluggedBelow(i) : 0;
        const why = i === lowestSlot && (event === 'burnout' || event === 'ejectioncharge')
          ? ' — which never comes on the stage that leaves the pad, so it does not light here either'
          : plugged > 0 ? `, whose motor${plugged === 1 ? ' is' : 's are all'} plugged — with no charge to fire, it does not light here either`
            : event === 'ejectioncharge' ? ', whose motors do not share one ejection delay' : '';
        lostIgnition.add(`“${noteField(m.designation)}” ${what}${why}. RockSim times the stage that leaves the pad from `
          + `launch and every other stage from the separation of the one below, so the .rkt lights it ${delay} s ${after}.`);
      }
    }
    notes?.push(...lostIgnition);
    const rktIgnitionDelay = (id: string): number => writtenIgnition.get(id) ?? 0;
    // AUTO DELAY BACK AS RockSim's "EVERY DELAY" (seam review of audit
    // 2026-09-22). A motor whose listing gives no numeric delay (KBA's letter
    // codes) is loaded on Auto from RockSim's −1 (rktEveryDelay), and a Save
    // wrote its provisional 0 s, which reopened as a charge at burnout. −1
    // reads back as Auto; a motor that lists delays would read −1 back as its
    // longest instead, so it keeps the delay App hands over and the Save says
    // so (autoDelaySaveNote).
    for (const i of [0, 1, 2]) {
      for (const [, m] of stageMotors[i]!) {
        const said = everyDelay(m) ? null : autoDelaySaveNote(m, '.rkt');
        if (said) notes?.push(said);
      }
    }
    // RockSim names a simulation by its motors, the stage that leaves the pad
    // first: one bracket per stage, a cluster's motors comma-separated inside
    // it, "-P" for plugged ("-*" for a kept "every delay" −1, as RockSim names
    // that run — see rktEjectionDelay), a non-zero IgnitionDelay after the
    // ejection delay, and a trailing space after each bracket — "[B6-0] [A8-5] "
    // is Loadstar's B6 booster under its A8 sustainer, "[O5500X-0-15, O5500X-0] "
    // Blackhawk's pair with one lit 15 s late. Of the corpus names this spells
    // exactly for two or more stages, all 129 put the bottom stage first and
    // none the sustainer (audit 2026-09-22 review: it was sustainer first, one
    // bracket per motor). One entry per MOTOR, as RockSim writes it — a
    // 3-tube cluster of A8-3 is Semroc-Defender.rkt's "[A8-3, A8-3, A8-3] " —
    // so a cluster or a pod set names each of its copies.
    const copiesOf = (id: string): number[] => mountCopies.get(id) ?? [nodeSerial.get(id) ?? -1];
    const simName = [2, 1, 0].filter((i) => stageMotors[i]!.length > 0).map((i) => `[${stageMotors[i]!.flatMap(([id, m]) => {
      const ign = rktIgnitionDelay(id);
      const entry = `${m.designation}-${everyDelay(m) ? '*' : Number.isFinite(m.delay) ? m.delay : 'P'}${ign ? `-${ign}` : ''}`;
      return copiesOf(id).map(() => entry);
    }).join(', ')}] `).join('');
    emit(`<SimulationName>${esc(simName)}</SimulationName>`);
    // Bottom slot first, as RockSim writes them: Stage1Engines is the stage
    // that leaves the pad, Stage3Engines the sustainer (our stage 0).
    for (const slot of [1, 2, 3]) {
      emit(`<Stage${slot}Engines>`);
      // ONE ENGINE SET PER TUBE (seam review of audit 2026-09-22). A cluster
      // went out as N IsMotorMount tubes and ONE set on the first copy, so
      // RockSim, which lists a set per tube — every one of the 14,434 sets in
      // the 939-file corpus says <EngineCount>1</EngineCount>, and a cluster's
      // tubes each carry one (Quest_Quad_Runner.rkt: four B4-4, serials 3, 13,
      // 15, 17) — flew one motor where the design flies N. This app's own
      // importer hid it for an on-axis cluster by merging the tubes back, and
      // could not once the tubes were written at their true off-axis place:
      // three came back as three mounts carrying one motor between them.
      for (const [id, m] of stageMotors[3 - slot]!) {
        for (const copySerial of copiesOf(id)) {
          emit('<EngineSet>');
          emit('<EngineCount>1</EngineCount>');
          emit(`<EngineCode>${esc(m.designation)}</EngineCode>`);
          emit(`<IgnitionDelay>${rktIgnitionDelay(id)}</IgnitionDelay>`);
          emit(`<EngineMfg>${esc(m.manufacturer ?? 'unknown')}</EngineMfg>`);
          emit(`<MountSerialNo>${copySerial}</MountSerialNo>`);
          // Never "Infinity" (audit 2026-09-22): a plugged motor is RockSim's own −2,
          // which RockSim reads as plugged and so does our importer (rktEjectionDelay).
          // A reference nothing loaded that the file gave RockSim's "every delay"
          // goes back as the −1 it came in as (OrkMotorRef.rktEveryDelay), and
          // so does an Auto motor with no numeric delay (everyDelay above).
          emit(`<EjectionDelay>${writtenEjectionDelay(m)}</EjectionDelay>`);
          emit('</EngineSet>');
        }
      }
      emit(`</Stage${slot}Engines>`);
    }
    emitRecovery('SimulationEvents', true);
    emit('</SimulationResults>');
    emit('</SimulationResultsList>');
  }
  emit('</RockSimDocument>');
  // RECOVERY-CHARGES-1. Both parts must have exactly one emitted record for
  // a link. Type, altimeter text and notes can be written on every emitted copy.
  if (chargeLinks.size) {
    const uniqueRecovery = new Map<ComponentNode, number | null>();
    for (const { node, serial: deviceSerial } of recoveryCopies) {
      uniqueRecovery.set(node, uniqueRecovery.has(node) ? null : deviceSerial);
    }
    const lost: string[] = [];
    for (const [part, { device, role }] of chargeLinks) {
      const at = chargeOutputs.get(part);
      const target = uniqueRecovery.get(device);
      if (at == null || target == null) {
        if (notes) lost.push(`“${noteField(deploymentChargeName(device, role))}”`);
        continue;
      }
      if (!dryRun) {
        lines[at] = `<${CHARGE_ROLE_MARK}>${role}</${CHARGE_ROLE_MARK}>\n`
          + `<${CHARGE_DEVICE_MARK}>${target}</${CHARGE_DEVICE_MARK}>\n`
          + lines[at];
      }
    }
    if (lost.length) notes?.push(`This .rkt save loses the recovery assignments for ${lost.join(', ')}.`);
  }
  // Each folded extension reopens as a separate tube, including every pod copy.
  const fileParts = serial + stagesIn.length;
  let emittedParts = fileParts > MAX_DESIGN_PARTS ? fileParts : fileParts + baseExtensions;
  let exactCount = true;
  // The reader first checks file parts, then reconstructs clusters before
  // inserting extensions. Only this boundary case needs its logical count:
  // sibling geometry and loadouts can prevent an apparent cluster merging.
  if (notes && fileParts <= MAX_DESIGN_PARTS && emittedParts > MAX_DESIGN_PARTS) {
    try {
      const xml = dryRun ? exportRkt({ ...input, notes: undefined, compatibilityNotes: undefined, dryRun: false }) : lines.join('\n');
      emittedParts = countParts(importRkt(xml).tree.components);
    } catch (error) {
      if (!(error instanceof Error) || error.name !== TOO_MANY_PARTS_ERROR_NAME) throw error;
      // A failed read may already have merged clusters. Use its refusal count,
      // never the pre-merge estimate; future refusal wording can omit the count.
      const count = /^This design has ([0-9,]+) parts, past the /.exec(error.message)?.[1];
      if (count) emittedParts = Number(count.replaceAll(',', ''));
      else exactCount = false;
    }
  }
  if (notes && emittedParts > MAX_DESIGN_PARTS) {
    const designParts = countParts(stagesIn);
    cautionNote(notes, 'I03.part-limit', designParts > MAX_DESIGN_PARTS
      ? `This design has ${designParts.toLocaleString('en-US')} parts, above the app's opening limit of `
        + `${MAX_DESIGN_PARTS.toLocaleString('en-US')} parts. Neither .rkt nor .ork will reopen in the app `
        + 'until you remove parts to reach that limit.'
      : `This .rkt expands to ${exactCount ? emittedParts.toLocaleString('en-US') : `more than ${MAX_DESIGN_PARTS.toLocaleString('en-US')}`} parts, which the app cannot reopen because its limit is `
        + `${MAX_DESIGN_PARTS.toLocaleString('en-US')} parts. Save as .ork to keep a file the app can reopen.`);
  }
  return dryRun ? '' : lines.join('\n');
}
