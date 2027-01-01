import { canonicalEnum, DISPLAY_NAME, ENUM_LIMITS, FIELDS, MAX_DIMENSION_M, MAX_STATED_MASS_KG, nearestFinish, supportsCustomSurfaceRoughness, surfaceFinishPresetLabel, surfaceRoughnessOf } from '../tree/schema.js';
import { tooWideExitNote } from './exitWidth.js';
import { recoverAssumedBores } from './assumedBore.js';
import { NOTE_NAME_LIMIT, noteField, noteFileNames } from './noteField.js';
import { importFlightDelay } from './sessionFlightLayers.js';
import { boundedWarningEvidence, compactStoredWarnings, documentWarningLimitNote, hasStopKey, MAX_DOCUMENT_WARNING_CHARACTERS,
  readableWarning, restoredWarnings, stopWithoutDetails, storedWarnings, storedWarningLimitNote, validStoredWarnings, warningDocumentRoom } from './storedWarnings.js';
import { finRootChord } from '../tree/finTab.js';
import { readDesignProvenance, writeDesignProvenance } from './designProvenance.js';
import { importedEjectionDelay } from './ejectionDelay.js';
import { cleanDocumentExpressions, readDocumentExpressions } from './documentExpressions.js';
import { cleanDocumentMaterials, readDocumentMaterials } from './documentMaterials.js';
import { extensionXmlBySimulation, hasSimulationExtensions, preserveSimulationExtensions, preservedSimulationExtensions, simulationConfigId } from './orkExtensions.js';
import { tubeHoleMarks } from '../tree/tubeHoles.js';
import { captureStageMass, completeStageMass, replaceStageMass } from './stageMassOverrides.js';
import { boundedNozzleDiameter } from '../tree/nozzles.js';
import { configUuid, hasMaskedWorkingNozzle, MAX_CONFIG_ID_LENGTH, MAX_ORK_CONFIGURATIONS, snapshotLoadedConfig, validConfigId } from './configSnapshot.js';
import { isLoneEmptyConfig } from './emptyConfig.js';
import { limitStatedGuides, MAX_STATED_GUIDES_ATTRIBUTE, sameRktGuideLength, statedGuideName, validStatedGuides } from './statedGuides.js';
import { INITIAL_UNITS, noticeEqual, noticeNumber, noticeComparison, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import type { StageMassOverride } from './stageMassOverrides.js';
import { KERNEL_DEFAULT_FIN_POINTS, KERNEL_DEFAULT_MATERIALS, kernelDefault, kernelNum } from '../tree/kernelDefaults.js';
import { BASE_DRAG_DECLARATION, BASE_DRAG_DECLARATION_TAG } from './baseDragImportNotes.js';
import { isAeroModel, validHybridBand, type AeroProvenance } from './aeroProvenance.js';
import { boundedOrkRunId } from './orkSummaryRunId.js';
import type { ComponentNode, ComponentPosition, ComponentType, EngineWarning, MotorSpec, RocketTree } from '@online-openrocket/engine';
import {
  canonicalRodAimDeg, DEFAULT_TIME_STEP_S, flownGeodeticMethod, importLaunchValue, KERNEL_DEFAULT_LONGITUDE_DEG,
  flownMaxFlightTimeS, DEFAULT_MAX_FLIGHT_TIME_S, MAX_FLIGHT_TIME_S_RANGE, LATITUDE_DEG_RANGE, LONGITUDE_DEG_RANGE,
  DEFAULT_CONDITIONS, PANEL_TIME_STEP_CEILING_S, PANEL_TIME_STEP_FLOOR_S, ROD_ANGLE_DEG_RANGE, ROD_LENGTH_M_RANGE, WIND_MS_RANGE,
  type LaunchConditions,
} from './launchConditions.js';
import {
  applyStageNozzles, asStageNodes, EMPTY_DESIGN_SAVE_MESSAGE, freshId, hasIgnitionSourceStage, hasStageParts, nameOr, stageDefaultName,
} from '../tree/treeModel.js';
import { isDeploymentCharge, isRecoveryDevice } from '../tree/chargeFields.js';
import { chargePlan, deploymentChargeName } from '../tree/deploymentCharges.js';
import {
  CHARGE_ALTIMETER_MARK, CHARGE_DEVICE_MARK, CHARGE_ROLE_MARK, chargeAltimeterForFile,
  readChargeFileMark, restoreChargeFileLinks, type ChargeFileMark,
} from './chargeFileLinks.js';
import { tubeFinRadius, tubeFinWall } from '../tree/tubefins.js';
import { shapeIsClippable, shapeParamDefault } from '../tree/shapeProfile.js';
import { importedFinOutlineBudget, savedFinOutlineBudget } from './importFinOutline.js';
import { clockAngleForFile, degreesFromRadians, finRotationForFile, radiansFromDegrees, validClockDegrees } from './fileAngles.js';
import { applyFieldLimit, fieldLimit } from '../tree/schema.js';
import {
  refuseTooManyParts, countParts, sanitizeTree, separationEventOf, MAX_DESIGN_PARTS, TOO_MANY_PARTS_ERROR_NAME,
} from '../tree/sanitize.js';
import { CLUSTER_POINTS } from '../tree/cluster.js';
import { isConformal, shroudEnds } from '../tree/shroud.js';
import { isTailCone } from '../tree/tailCone.js';
import { num as nodeNum, numOpt } from '../tree/nodeNum.js';
import { reducePi } from '../tree/mountAngle.js';
import { foldDeployEvent } from '../tree/deployEvent.js';
import { axialLength, positionOf, startFromPosition } from '../tree/position.js';
import { inlineAssemblyRadius } from '../tree/assembly.js';
import { rocketLength } from '../tree/scaleRocket.js';
import { MAX_FIN_POINTS, MAX_NESTING, TOO_DEEP_NESTING, TOO_MANY_FIN_POINTS, decodeXml, escapeXml, escapeXmlAttr, hasXmlText, lookupTable, parseDecimal, replayXml, unreadableFinPoints, xmlRawText } from './xmlUtil.js';
import { oversizedFlightDataMessage, unpackDesignXml } from './orkLargeFile.js';
import { applyPresetLinks, ORK_PRESET_KEYS, type PendingPresetLink, type Preset } from './presets.js';
import { ORK_PRESET_IMPORT_STATE, ORK_PRESET_KEPT_ATTRIBUTE, presetImportState, presetOverrideFields } from './orkPresetState.js';
import { includedMotorFigures, OVERRIDE_INCLUDES_MOTOR, STATED_STAGE_FIGURES, statedFiguresOf } from './statedLaunchWeight.js';
import {
  isaPressurePa, isaTemperatureK, PAD_PRESSURE_HPA_RANGE, PAD_TEMP_C_RANGE, padAir, SITE_ALTITUDE_M_RANGE,
} from './atmosphere.js';
import { knownIgnitionEvent, knownUnlitIgnition } from './ignitionEvent.js';
import { namedMotorManufacturer } from './motorManufacturer.js';
import type { DeploymentTuple, FlightOverrides, FlightTree, IgnitionTuple, SeparationTuple, StatedGuide } from '../model/design.js';
import { sparsify } from './flightState.js';
import { automaticIgnitionAtLaunch, flownSeparation, ignitionOverrideFliesDifferently } from './flightOverrideSummary.js';
import { appendNotes, cautionNote, flagNote, noteFlags, OMITTED_PARTS_CONSEQUENCE, pluggedMotorText, renameNote, zeroBulkDensityNote, zeroBulkDensityRemainder, zeroDensityStandIn, type ImportNote, type PluggedMotorEvidence } from './importNotes.js';
import type { NoteTier } from '../components/Note.js';
import type { MotorMatchContext } from './motorMatchPolicy.js';
import { matchDbMotor } from './motorDb.js';
import { isPadLevel, isCalmWind, profileSurface, relativeWindDirection, validWindLevels, validWindProfileSource } from './windProfile.js';
import { parseXml, preflightXml, type XmlElement, type XmlDocument } from './xmlParse.js';
import { checkFileLongitude, fileLongitudeNote, type FileLongitudeCheck } from './longitudeCheck.js';
import { deployAltitudeText } from '../components/recoveryContext.js';
import { deployOverrideNote, flightParameterOverrideNote, sameDeployment, type DeployOverride, type DeploySetting } from './deployOverrideNote.js';
import { archiveExMotors, embeddedMotorUseBudget, EX_MOTOR_ID_TAG, EX_MOTOR_NOTES_TAG, EX_MOTORS_TAG, readArchivedExMotors } from './exMotorArchive.js';
import { MAX_EX_MOTOR_ID_LENGTH, type ExMotor } from './exMotors.js';
import { CDX1_STAGING_STAMP, cdx1StagingNotes, fromCdx1 } from './cdx1StagingCheck.js';
import { checkLegacyPositions, currentPlacementStamp, legacyPositionCandidates, recordCurrentPlacement } from './legacyPositionCheck.js';

const ORK_FILLET_FALLBACK_ATTRIBUTE = 'mmrsim-fillet-fallback';
const STATED_GUIDES_ATTRIBUTE = 'mmrsim-stated-guides';
const STATED_STAGE_ATTRIBUTE = 'mmrsim-stated-stage-figures';

/** The writer gives a configuration without a name an empty <name> to carry its stated guides: nothing is wrong with it. */
const namelessGuideCarrier = (config: XmlElement): boolean => {
  const name = config.querySelector(':scope > name');
  return name !== null && name.getAttribute(STATED_GUIDES_ATTRIBUTE) !== null && !(name.textContent ?? '').trim();
};

function readStatedGuides(config: XmlElement): { statedGuides?: StatedGuide[] } {
  const raw = config.querySelector(':scope > name')?.getAttribute(STATED_GUIDES_ATTRIBUTE);
  if (!raw || raw.length > MAX_STATED_GUIDES_ATTRIBUTE) return {};
  try {
    const statedGuides: unknown = JSON.parse(raw);
    return validStatedGuides(statedGuides) && statedGuides.length
      ? { statedGuides: statedGuides.map(guide => ({ ...guide, originalFile: true })) } : {};
  } catch {
    return {};
  }
}

/**
 * .ork import/export for full component trees (P2.5 — all 17 editor types).
 *
 * XML structure/element names are taken from GOLDEN files produced by the
 * real OpenRocket 24.12 GeneralRocketSaver (engine-java/tools/GenerateOrk
 * `generate` + `kitchensink`), and exports are validated against the real
 * GeneralRocketLoader. A .ork is either a ZIP containing rocket.ork or bare
 * XML — both are accepted; export writes bare XML.
 */

export function validCdx1SourceEngine(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512;
}

export const NEWER_ORK_FORMAT_PREFIX = 'This file uses format ';

export interface OrkMotorRef {
  curveAsFiled?: true;
  /** Original engine text from a RASAero-written CDX1. */
  cdx1SourceEngine?: string;
  statedNozzleExitM?: number;
  /** Stored RockSim burnout minus ignition, only for one stage and one motor. Diagnostic, never identity evidence. */
  rktBurnTimeS?: number;
  /** Explicit app-library identity; never fall back to a same-name catalogue motor. */
  exMotorId?: string;
  /** Validated document-local definition; parsing never changes the library. */
  exDefinition?: ExMotor;
  exMotorMissing?: true;
  /** Original import evidence; never derived from a selected catalogue row. */
  matchContext?: MotorMatchContext;
  designation: string;
  manufacturer: string;
  diameter: number;
  length: number;
  delay: number;
  /** File statement only; absent for synthesized, unreadable or automatic delays. */
  statedDelay?: number | 'plugged';
  /**
   * Desktop motor identity, carried verbatim for write-back: a matching
   * <digest> is the desktop matcher's silent-success tier, rescuing even a
   * wrong manufacturer/type (ThrustCurveMotorSetDatabase.findMotors).
   */
  digest?: string;
  /** Desktop <type> (single|reload|hybrid), verbatim from the file. */
  motorType?: string;
  /** Editor node id of the mount it was attached to. */
  mountId?: string;
  /** Kernel ignition-event name (automatic|launch|ejectioncharge|burnout|never). */
  ignitionEvent?: string;
  ignitionDelay?: number;
  /**
   * The weighed pad mass (kg) a configuration left on THIS reference when its
   * primary motor could not be matched (v0.118). Set by App at import, never by
   * the reader; carried so a Save writes the file's value back unchanged
   * (`refToExportMotor` copies it) instead of losing a number the user weighed.
   */
  padMassKg?: number;
  /**
   * Load this motor on "Auto (optimal)" delay — the motor browser's default for
   * a catalogue motor that lists no numeric delay. Set only by the RockSim
   * reader for its "every delay" sentinel on such a motor (`rktEveryDelay`);
   * `delay` then holds the browser's provisional first flight, and
   * `matchImportedMotor` turns the flag into `meta.autoDelay`.
   */
  autoDelay?: true;
  /**
   * Read from RockSim's "every delay" sentinel (<EjectionDelay> −1), which no
   * `delay` can hold. Set only by the RockSim reader; `refToExportMotor` carries
   * it so a .rkt Save of a reference NOTHING loaded gives RockSim its −1 back,
   * where the delay it was resolved to reopened as an ordinary one (review of
   * the seam fixes, 2026-09-22). A loaded motor has a real delay and drops it.
   */
  rktEveryDelay?: true;
}

export interface OrkTreeImportResult {
  /** Informational file note that opens on arrival (FC-2); severity is independent. */
  expand?: boolean;
  embeddedExMotors?: ExMotor[];
  name: string;
  /** File supplied a nonblank rocket name, before the file door applies its filename fallback. */
  hasRocketName?: boolean;
  tree: RocketTree;
  /**
   * EVERY mount's motor, keyed by the mount's editor node id. A `motor` field
   * holding the first one found was read by tests alone and went (audit
   * 2026-09-22, Dead code row 575): read the mount's entry here, as App does.
   */
  motors: Record<string, OrkMotorRef>;
  ignored: string[];
  notes: string[];
  /**
   * The producer's tier for each flagged line of `notes` (services/importNotes.ts);
   * a line with no record here is Information.
   */
  noteTiers?: ImportNote[];
  /**
   * Launch conditions from the selected simulation's <conditions> —
   * only the fields the file actually carried (temperature/pressure are set
   * to null when the file declares the ISA standard atmosphere, and one of
   * the two is when <atmosphere blank="…"> names it and it is exactly the
   * site-altitude standard: a blank this app's writer had to state, see
   * readLaunchConditions). A .rkt can supply rod length independently of
   * its site fields, which require both coordinates to be usable (importRkt).
   */
  launch?: Partial<LaunchConditions>;
  /**
   * A .rkt that states a launch site the app did not take (importRkt): its own
   * note already quotes the refused site. The browser adds the conditions it
   * retains (retainedLaunchNote); headless callers supply their own conditions.
   */
  launchSiteRefused?: true;
  /** Transient evidence from this open; never written to the file or session. */
  longitudeCheck?: FileLongitudeCheck;
  /**
   * What the builder weighed (SI, airframe only — motor out), for the Design
   * tab's "Measured mass & CG" box. Absent when the file carries neither
   * number. The weighed PAD mass (motor in) is not here: it belongs to the
   * motor it was weighed with, so it rides on `OrkFlightConfig.padMassKg`,
   * one per configuration. See the export side for why either lives in the
   * file.
   */
  measured?: MeasuredFigures;
}

/**
 * The Measured mass & CG box's figures, SI. THE one definition of the shape:
 * the .ork reader and writer, the session, App's state and the box itself all
 * import it from here, the format boundary, so the fields cannot drift apart
 * across five copies. Two fields, and meant to survive a motor change: the
 * weighed pad mass v0.116 kept here as a third (2026-09-07) cannot — it is one
 * rocket with one motor set in — so from v0.118 it lives on the primary
 * mount's MountMotor record and in the file per configuration.
 */
export interface MeasuredFigures {
  /** The airframe on the scale, motor out (kg). */
  massKg: number | null;
  /** Its balance point from the nose tip, motor out (m). */
  cgM: number | null;
}

/** One rocket-level <motorconfiguration> declaration. */
export interface OrkFlightConfig {
  ignitions?: FlightOverrides['ignitions'];
  /** Imported ambiguous motor loadout; id-free reason, retained until explicitly repaired. */
  motorLoadoutRefusal?: string;
  statedGuides?: StatedGuide[];
  /** Per-stage mass/CG snapshots derived from each RASAero simulation. */
  stageMassOverrides?: Record<string, StageMassOverride>;
  /** Import-time refusals and unresolved-motor cautions for these stage figures. */
  stageMassNotes?: string[];
  /** Producer codes parallel to stageMassNotes. */
  stageMassNoteKinds?: string[];
  id: string;
  /** File stage activeness keyed by editor node id; preserved, not simulated. */
  stageActiveness?: Record<string, boolean>;
  /** Desktop writes <name> only when the user renamed the configuration. */
  name: string | null;
  isDefault: boolean;
  /**
   * THIS configuration's per-mount motors (Stage B presets), keyed by the
   * mount's editor node id from the same parse, resolved with the same
   * default/override semantics as the chosen config. A mount with no motor
   * for this configuration simply has no entry.
   */
  motors: Record<string, OrkMotorRef>;
  /**
   * THIS configuration's <deploymentconfiguration> overrides, keyed by the
   * recovery device's editor node id. Carried so a save can write every
   * configuration's recovery settings back — without it, the configuration the
   * user opened became the file's new default for ALL of them, which could
   * leave another configuration's chute set to deploy at the wrong time.
   */
  deployments: Record<string, OrkDeployOverride>;
  /**
   * THIS configuration's <separationconfiguration> per booster stage / pod set,
   * keyed by the stage's editor node id. Separation is per-configuration just
   * like motors and deployment: a real posted design sets "never" on all seven
   * of its named configurations while the bare tags under <stage> still carry
   * desktop's default "ejection", and its DEFAULT configuration declares no
   * block at all. Capturing only the opened configuration meant switching to
   * another one kept the old separation, so an M motor with a 0 s delay tore
   * the stages apart at burnout and lost two thirds of the altitude.
   */
  separations: Record<string, OrkSeparationOverride>;
  /**
   * THIS configuration's nozzle exit diameter per stage (metres), keyed by the
   * stage's editor node id; 0 = explicit OFF, null = automatic. Only the
   * RASAero importer fills it — a `.CDX1` carries the nozzle INSIDE each
   * `<Simulation>` (RASAero flies with that one, not the Design tab's:
   * docs/research/rasaero-nozzle-diameters-2026-09-07.md), so a file with six
   * simulations and three different nozzles has to switch the stage's
   * `nozzleExitDiameter` with the configuration, the way the motor already
   * does. An `.ork` has one nozzle per stage and leaves this absent.
   */
  nozzles?: Record<string, number | null>;
  /**
   * THIS configuration's weighed pad mass (kg): the rocket ready to fly with
   * this configuration's motor set in, from a rocket-level
   * `<measuredpadmass configid="…">` (v0.118). App attaches it on open to the
   * configuration's primary mount — the mount is implied, because no
   * component id survives a round trip (the reader mints ids, the writer
   * mints UUIDs), and the app only ever carries the delta on the primary.
   */
  padMassKg?: number;
  /**
   * Set when `padMassKg` came from the attribute-less v0.116/v0.117 form,
   * which named no configuration: the reader lands it on the file's default,
   * and App keys it `legacy` so the arithmetic checks it against the motor
   * actually loaded before applying it (services/hardwareMass.ts).
   */
  padMassLegacy?: true;
}

/** One configuration's separation settings for one stage. */
export interface OrkSeparationOverride {
  separationEvent?: string;
  separationDelay?: number;
  separationAltitude?: number;
}

/**
 * A human label for a flight configuration. Desktop writes `<name>` only when
 * the user renamed one, so most configurations have none — and the picker was
 * rendering the raw GUID, which is what a first-time user saw as their very
 * first screen after choosing a file. (CT-Concep98-External-Fincan.ork, posted
 * to the beta thread, carries TEN.) Desktop substitutes the motor set for a
 * nameless configuration; so do we.
 */
function configLabel(c: { name: string | null; motors: Record<string, { designation: string }> }): string {
  if (c.name) return noteField(c.name);
  const designations = Object.values(c.motors).map((m) => noteField(m.designation)).filter(Boolean);
  return designations.length ? `[${designations.join(', ')}]` : 'No motors';
}

/** One <deploymentconfiguration> block's fields (all optional, as in the file). */
export interface OrkDeployOverride {
  deployEvent?: string;
  deployAltitude?: number;
  deployDelay?: number;
}

/**
 * importOrk's result: OrkTreeImportResult (the shape importRkt/importCdx1
 * also produce) plus the .ork flight-configuration table, so a caller can
 * offer a picker and re-import with `{ configId }`.
 */
export interface OrkImportResult extends OrkTreeImportResult {
  /** Rebase only the settings that depend on a retained site altitude. */
  launchForSite?: (altitudeM: number, notes?: string[]) => Partial<LaunchConditions> | undefined;
  /** Reader site and diagnostics for each simulation, used when motor matching re-picks it. */
  configLaunch?: Record<string, Pick<OrkTreeImportResult, 'launch' | 'launchSiteRefused' | 'longitudeCheck'>>;
  /** Set by lossy readers too, so pre-parsed/headless imports use the same notices. */
  sourceFormat?: 'ork' | 'rkt' | 'cdx1';
  /** Transient import warning: the file format is newer than the app understands. */
  newerFormat?: boolean;
  /** Only simulations carrying a recognised app provenance tag and summary. */
  storedSimulations?: OrkStoredSimulation[];
  /** Desktop summaries are comparison data only, never app replay/export evidence. */
  desktopPredictions?: DesktopStoredPrediction[];
  /** Declared flight configurations in file order (empty when none). */
  configs: OrkFlightConfig[];
  /**
   * The configuration whose motors/ignition/deployment/separation were
   * applied — opts.configId when it names a declared config, else the
   * default="true" one, else the first declared; null when the file
   * declares none (legacy first-element reads).
   */
  chosenConfigId: string | null;
  /**
   * Where each configuration came from, for a sentence about it: "Simulation 8
   * (“[J315R-8]”)". PRESENT ONLY WHERE THE READER CHOSE THE CONFIGURATION TO
   * OPEN BY A RULE of its own — the .rkt reader, whose configurations are the
   * file's stored simulations — and that is what lets importApply.planImport
   * open a different one once the catalogue has been asked which motors load.
   * A .ork names its own default, which is its author's choice, and is kept.
   */
  configSources?: Record<string, string>;
  /**
   * The reader's notes that describe ONE configuration as the opened one —
   * which simulation was opened, its sentinel delays, its recovery triggers —
   * keyed by configuration id, for every configuration. `notes` carries the
   * chosen one's; planImport swaps them when it opens another, so the box never
   * describes a simulation that is not on screen.
   */
  configNotes?: Record<string, string[]>;
  /** Notes whose configuration label is finalized after motor matching. */
  configLabelNotes?: { text: string; configId: string; label: string }[];
}

/**
 * Desktop's ComponentPreset.Type for every part it can link to its catalogue —
 * each component's getPresetType() in 24.12, which is what its saver writes as
 * <preset type>. An inner tube and a tube-fin set take BODY_TUBE presets. A
 * part type absent here has no preset in desktop, so no <preset> is read onto
 * it or written for it. A lookupTable: the type comes off a node a file or a
 * restored session wrote.
 */
const DESKTOP_PRESET_TYPE: Partial<Record<ComponentType, string>> = lookupTable<string>({
  bodytube: 'BODY_TUBE', innertube: 'BODY_TUBE', tubefinset: 'BODY_TUBE',
  nosecone: 'NOSE_CONE', transition: 'TRANSITION', tubecoupler: 'TUBE_COUPLER',
  bulkhead: 'BULK_HEAD', centeringring: 'CENTERING_RING', engineblock: 'ENGINE_BLOCK',
  launchlug: 'LAUNCH_LUG', railbutton: 'RAIL_BUTTON', parachute: 'PARACHUTE', streamer: 'STREAMER',
});

// Bound retained predictions, summaries, extensions and per-simulation diagnostics.
const MAX_ORK_SIMULATIONS = 1000;

// Bound the dense configuration-by-component recovery and separation tables.
export { MAX_ORK_CONFIGURATIONS } from './configSnapshot.js';

// ============================ IMPORT ============================

/** File motor references with FC-1's complete, sparse parameter tuples. */
export type LayeredOrkFlightConfig = Omit<OrkFlightConfig, 'deployments' | 'separations'> & {
  deployments: Record<string, DeploymentTuple>;
  separations: Record<string, SeparationTuple>;
};
export interface LayeredOrkImportResult extends OrkImportResult {
  tree: FlightTree;
  configs: LayeredOrkFlightConfig[];
}

export function importOrk(data: ArrayBuffer | Uint8Array | string, opts?: {
  units?: UnitSelection;
  configId?: string; presets?: readonly Preset[];
  /** N032: the caller's Altitude selection, for newly composed height notes. */
  distanceUnit?: string;
  horizontalDistanceUnit?: string;
  /** Optional host cap; browser imports retain the shared 64 MiB default. */
  maxInflatedBytes?: number;
}): LayeredOrkImportResult {
  const units = opts?.units ?? { ...INITIAL_UNITS, altitude: opts?.distanceUnit ?? INITIAL_UNITS.altitude };
  // num()'s fallback notes print in the user's units (fallbacks are the app's own, not file tokens).
  const LENGTH: NumDefault = ['length', units];
  const MOTOR_DIMENSIONS: NumDefault = ['motorDimensions', units];
  const ALTITUDE: NumDefault = ['altitude', units];
  const MASS: NumDefault = ['mass', units];
  let xml: string;
  // Set when the bytes were not valid UTF-8 and named no other encoding (see
  // decodeXml): the first import note, once there are notes.
  let encodingNote: string | undefined;
  let oversizedSimulations: number | undefined;
  if (typeof data === 'string') {
    xml = data;
  } else {
    const { bytes, affected } = unpackDesignXml(data instanceof Uint8Array ? data : new Uint8Array(data),
      '.ork', '.ork', opts?.maxInflatedBytes);
    oversizedSimulations = affected;
    ({ xml, note: encodingNote } = decodeXml(bytes));
  }

  // OpenRocket writes a single-quoted XML declaration. Of the parsers measured
  // (2026-10-01) only happy-dom, the test stand-in, refuses it — Chrome and the
  // JS parser (xmlParseJs.ts) both accept it — so this strip is for the tests;
  // it is harmless under every parser, and kept.
  xml = xml.replace(/^\uFEFF?\s*<\?xml[^?]*\?>/, '');
  preflightXml(xml, 'Not a valid .ork file (XML parse error)');
  // Through the parser seam (xmlParse.ts): the browser's own DOMParser, as
  // before, or the JS parser a Node/Workers entry installs. Same message.
  const rawExtensions = extensionXmlBySimulation(xml);
  const doc = parseXml(xml, 'Not a valid .ork file (XML parse error)');
  // The lexical extension scan and version read require this root (audit 2026-10-11, S1a-5).
  if (doc.documentElement.tagName !== 'openrocket') throw new Error('Not a .ork file (root must be <openrocket>)');
  const rocketEl = Array.from(doc.documentElement.children).find(el => el.tagName === 'rocket');
  if (!rocketEl) throw new Error('Not a .ork file (missing <rocket>)');
  // Refuse before conversion and its per-part diagnostics (audit 2026-10-11, S1a-7).
  // Only component wrappers count: configuration <stage> flags and extension
  // payloads are not design parts. Keep the existing named refusal.
  const convertedTags = new Set(['nosecone', 'transition', 'bodytube', 'trapezoidfinset', 'freeformfinset',
    'ellipticalfinset', 'tubefinset', 'innertube', 'tubecoupler', 'centeringring', 'bulkhead', 'engineblock',
    'launchlug', 'railbutton', 'fairing', 'protuberance', 'parachute', 'streamer', 'shockcord', 'masscomponent',
    'podset', 'parallelstage', 'boosterset']);
  let partCount = 0;
  const configurationMounts: XmlElement[] = [];
  const mountIdCounts = new Map<string, number>();
  const refusePartCount = () => {
    if (partCount <= MAX_DESIGN_PARTS) return;
    const error = new Error(`This design has more than ${MAX_DESIGN_PARTS.toLocaleString('en-US')} parts, `
      + 'the most the app will open. Desktop OR has no such limit.');
    error.name = TOO_MANY_PARTS_ERROR_NAME;
    throw error;
  };
  const countPart = (el: XmlElement, depth: number): void => {
    partCount++;
    refusePartCount();
    if (el.tagName === 'bodytube' || el.tagName === 'innertube') {
      const mount = el.querySelector(':scope > motormount');
      if (mount) {
        configurationMounts.push(mount);
        const id = scalarText(el, ':scope > id');
        if (id) mountIdCounts.set(id, (mountIdCounts.get(id) ?? 0) + 1);
      }
    }
    if (el.tagName === 'bodytube') {
      for (const child of el.children) {
        if (child.tagName !== 'mmrsim-tube-holes') continue;
        for (const hole of child.children) if (hole.tagName === 'hole') {
          partCount++;
          refusePartCount();
        }
      }
    }
    if (depth >= MAX_NESTING) return;
    const children = el.querySelector(':scope > subcomponents')?.children;
    if (children) for (const child of children) {
      if (convertedTags.has(child.tagName)) countPart(child, depth + 1);
    }
  };
  for (const stage of rocketEl.querySelectorAll(':scope > subcomponents > stage')) countPart(stage, 0);

  const { simEls: boundedSimulations } = simulationForConfig(doc);
  const configEls = Array.from(rocketEl.querySelectorAll(':scope > motorconfiguration'));
  if (configEls.length > MAX_ORK_CONFIGURATIONS) {
    throw new Error(`This .ork file declares ${configEls.length} flight configurations, past the ${MAX_ORK_CONFIGURATIONS} the app will open. Reduce the configurations in OpenRocket and save it again.`);
  }
  // Dec26:S1a-2: validate once before indexing, resolving or copying any IDs.
  const checkConfigId = (id: string | null | undefined) => {
    if (id != null && !validConfigId(id)) {
      throw new Error(`This .ork file has a flight configuration ID longer than ${MAX_CONFIG_ID_LENGTH.toLocaleString('en-US')} characters. Reduce the ID length and save it again.`);
    }
  };
  checkConfigId(opts?.configId);
  const pending = [rocketEl.children[Symbol.iterator]()];
  while (pending.length) {
    const next = pending.at(-1)!.next();
    if (next.done) { pending.pop(); continue; }
    checkConfigId(next.value.getAttribute('configid'));
    const children = next.value.children;
    if (children.length) pending.push(children[Symbol.iterator]());
  }
  for (const sim of boundedSimulations) {
    for (const field of sim.querySelectorAll(':scope > conditions > configid')) {
      if (!field.children.length) checkConfigId(field.textContent);
    }
  }

  // File-format version as major*100+minor (NEVER Number("1.10") — that is
  // 1.1, which would order 1.10 BELOW 1.4). The desktop only honours motor
  // <digest>s from format 1.4 on: the digest algorithm changed at 1.4, so a
  // 1.2/1.3 file carries old-algorithm digests the desktop itself ignores.
  // Re-emitting one inside our version="1.10" wrapper would make the desktop
  // trust it and raise a spurious "differing thrust curve" warning.
  const versionMatch = /^(\d+)\.(\d+)/.exec(
    doc.documentElement.getAttribute('version') ?? '');
  const fileVersion = versionMatch
    ? Number(versionMatch[1]) * 100 + Number(versionMatch[2])
    : 0;
  const digestsTrusted = fileVersion >= 104;

  const ignored = new Set<string>();
  const notes: string[] = encodingNote ? [encodingNote] : [];
  numberOwners.set(notes, { names: new WeakMap(), owners: new WeakMap() });
  // Most note producers append directly. Index new entries when a scalar
  // setter needs membership, and account for the one in-place rename below.
  const noteCounts = new Map<string, number>();
  let indexedNotes = 0;
  const addNoteCount = (note: string, change: number) => {
    const count = (noteCounts.get(note) ?? 0) + change;
    if (count === 0) noteCounts.delete(note);
    else noteCounts.set(note, count);
  };
  const hasNote = (note: string) => {
    while (indexedNotes < notes.length) addNoteCount(notes[indexedNotes++]!, 1);
    return noteCounts.has(note);
  };
  if (oversizedSimulations) cautionNote(notes, 'I03.stored-flight-size', oversizedFlightDataMessage(oversizedSimulations));
  const text = (el: XmlElement, selector: string): string | null => scalarText(el, selector, notes, null, undefined, hasNote);
  // Format 1.10 is the newest the app understands (and the format we write).
  const newerFormat = fileVersion > 110;
  if (newerFormat) {
    notes.push(`${NEWER_ORK_FORMAT_PREFIX}${versionMatch![0]} from a newer OpenRocket than the app understands. `
      + 'Some settings may be ignored or lost if you save it again.');
  }
  /**
   * Enum strings the kernel refuses, met OUTSIDE the tree — a configuration's
   * separation, a motor's ignition — where the sanitize pass at the end never
   * looks (audit 2026-09-22). Keyed by part and value, so a bad string that
   * every configuration inherits from the bare tags is one note, not one per
   * configuration.
   */
  const outsideTreeEnums = new Map<string, string>();
  /** Parts whose <preset> names a catalogue row - resolved after the tree is built. */
  const pendingLinks: PendingPresetLink[] = [];
  const keptPresetLinks = new WeakSet<ComponentNode>();
  const zeroDensityParts: ComponentNode[] = [];
  const zeroDensityFillets: string[] = [];
  const motors: Record<string, OrkMotorRef> = {};

  const fileRocketName = text(rocketEl, ':scope > name');
  const name = fileRocketName ?? 'Imported rocket';
  const referenceType = text(rocketEl, ':scope > referencetype');
  if (referenceType && referenceType !== 'maximum') {
    cautionNote(notes, 'I06.reference', `The file's reference type “${noteField(referenceType)}” is not supported. The app uses the maximum body diameter for stability calibers and drag normalization. Saving .ork writes maximum and loses the file's reference setting; forces from Cd overrides can differ. Keep the original file for desktop OpenRocket.`);
  }

  // The builder's weighed mass and balance point (our extension; see export).
  // A nonsense value is dropped rather than imported: this drives a "your
  // build is 60 g heavy" readout, and a negative or unparseable number would
  // make that readout lie.
  const measuredNum = (tag: string): number | null => {
    return replayXml<number | null>(rocketEl, `:scope > ${tag}`, null, raw => {
      const v = parseDecimal(raw);
      if (!(Number.isFinite(v) && v > 0)) return undefined;
      if (tag === 'measuredmass' && v > MAX_STATED_MASS_KG) {
        invalidNumberNote(rocketEl, tag, notes, 'over the limit; set to the mass limit; check the measurement before flying');
        return MAX_STATED_MASS_KG;
      } else if (tag === 'measuredcg' && v > MAX_DIMENSION_M) {
        invalidNumberNote(rocketEl, tag, notes, 'over the limit; set to the length limit; check the measurement before flying');
        return MAX_DIMENSION_M;
      }
      return v;
    }, () => invalidNumberNote(rocketEl, tag, notes));
  };
  const measuredMassKg = measuredNum('measuredmass');
  const measuredCgM = measuredNum('measuredcg');
  const measured: MeasuredFigures | undefined =
    measuredMassKg !== null || measuredCgM !== null
      ? { massKg: measuredMassKg, cgM: measuredCgM }
      : undefined;

  const stages = Array.from(rocketEl.querySelectorAll(':scope > subcomponents > stage'));
  if (stages.length === 0) throw new Error('No stage found');

  // ---- automatic dimensions (see makeAutoRadii) -------------------------
  // The 22.02 savers stored the manual setting after `auto` (OpenRocket #871).
  // The format version describes the XML, so only the creator identifies these files.
  const legacyAutoRadius = /^OpenRocket\s+22\.02(?:\.\d+)*(?:\.(?:alpha|beta|rc)(?:\.\d+)?)?$/i
    .test(doc.documentElement.getAttribute('creator')?.trim() ?? '');
  const autoRadii = makeAutoRadii(rocketEl, legacyAutoRadius);
  // Lines resolve here; cords resolve after the stages are known, before preset checks.
  const autoRecoveryLengths = new Map<string, 'lineLength' | 'cordLength'>();
  const recoveryLength = (el: XmlElement, node: ComponentNode, tag: string, key: 'lineLength' | 'cordLength'): number | undefined => {
    const value = specialNum(el, tag, 0.3, 'auto', notes, LENGTH);
    if (value === 'auto') {
      autoRecoveryLengths.set(node.id!, key);
      if (key === 'cordLength') return undefined; // No numeric placeholder reaches a consumer.
      const diameter = applyFieldLimit(fieldLimit('parachute', 'diameter')!, nodeNum(node, 'diameter', 0.3));
      return applyFieldLimit(fieldLimit('parachute', 'lineLength')!, diameter * 1.5);
    }
    return value;
  };
  const inferredDiameter = (radius: number): string => noticeQuantity('length', 2 * radius, units);
  const autoInferred: { name: string; radius: number }[] = [];
  const autoReplaced = new Map<string, string[]>();
  const storedAssemblyRadii = new Map<string, string[]>();
  const resizedPacking: string[] = [];
  const limitedPacking: string[] = [];
  // Carries the radius each name ACTUALLY got, not just the name: the fallback
  // is 25 mm for a centreline component and 5 mm for a mass object (see
  // autoDim below), and the note has to state the number this reader used.
  const autoUnresolved: { el: XmlElement; name: string; radius: number }[] = [];
  /** Automatic radii inside a part with no cavity (resolver answered 0): they keep their own size. */
  const autoNoCavity: { el: XmlElement; name: string; radius: number }[] = [];
  /**
   * Bare `auto` resolves here because `ComponentFactory` takes a number for
   * these fields. A 22.02 `auto <number>` resolves the same way, with the
   * stored manual setting as its fallback. Newer savers store the resolved size.
   *
   * A resolved value is always a NUMBER on the node, never an omission: the 2D
   * schematic, the 3D mesh and the aft view all fall back to hard 12 mm/9 mm
   * defaults for a missing radius, so a 4-inch airframe would draw as a stub
   * (docs/testing/findings-2026-08-22-import-fidelity.md item 6).
   */
  const autoDim = (el: XmlElement, tag: keyof typeof AUTO_RADIUS_FIELDS, fallback: number,
      resolve: (el: XmlElement) => number,
      // What an UNRESOLVABLE automatic radius becomes. Centreline components
      // take the desktop's own 25 mm SymmetricComponent.DEFAULT_RADIUS; a mass
      // object keeps this reader's existing fallback, so nothing moves for a
      // file we cannot do better on.
      autoFallback = DEFAULT_AUTO_RADIUS,
      // What it becomes where `resolve` finds a cavity of NONE (0, a solid
      // tube's), not one it cannot find (< 0): MassObject.getAutoRadius takes
      // the 0 as no answer and keeps the part's own radius, MassObject()'s
      // 12.5 mm — which a mass component's 5 mm fallback above is not.
      noCavity = autoFallback, resize?: (stored: number, used: number, field: XmlElement) => void): number => {
    // Empty elements are invalid values, not missing dimensions (audit 2026-10-11, S1a-4).
    const fields = Array.from(el.querySelectorAll(`:scope > ${tag}`));
    if (!fields.length) return fallback;
    const selected = replayXml<{ raw: string; field: XmlElement } | null>(el, fields, null, (raw, field) =>
      Number.isFinite(automaticDimensionNumber(raw)) || raw.trim().toLowerCase() === 'auto' ? { raw, field } : undefined,
    (_field, previous) => invalidNumberNote(el, tag, notes, previous ? 'keeping the previous radius'
      : tag === 'packedradius' ? fallbackAction(fallback, LENGTH) : 'using an automatic radius'));
    if (!selected && tag === 'packedradius') return fallback;
    const raw = selected?.raw ?? 'auto';
    const last = automaticDimensionNumber(raw);
    const hasStoredRadius = Number.isFinite(last);
    if (hasStoredRadius && !(legacyAutoRadius && hasAutoRadiusPrefix(raw))) return last;
    const label = text(el, ':scope > name') ?? el.tagName;
    const r = resolve(el);
    if (r > 0) {
      if (!hasStoredRadius) autoInferred.push({ name: label, radius: r });
      else {
        const key = tag === 'packedradius' && el.tagName === 'masscomponent' ? 'radius' : AUTO_RADIUS_FIELDS[tag];
        const used = boundedDimension(el, key, r);
        const stored = boundedDimension(el, key, last);
        // A bore worked out as radius minus wall can differ from the stored one in the last digits only.
        if (!noticeEqual(used, stored)) {
          if (selected && stored > 0 && used > 0) resize?.(stored, used, selected.field);
          const side = el.tagName === 'transition' ? (tag === 'foreradius' ? ' (front)' : ' (rear)') : '';
          const diameter = inferredDiameter(used);
          const names = autoReplaced.get(diameter) ?? [];
          names.push(`${label}${side}`);
          autoReplaced.set(diameter, names);
        }
      }
      return r;
    }
    if (hasStoredRadius) {
      if ((tag === 'radius' || resolve === autoRadii.fore) && autoRadii.lostAssemblyAnchor(el, last)) {
        const diameter = inferredDiameter(boundedDimension(el, AUTO_RADIUS_FIELDS[tag], last));
        const names = storedAssemblyRadii.get(diameter) ?? [];
        names.push(label);
        storedAssemblyRadii.set(diameter, names);
      }
      return last;
    }
    if (r === 0) {
      autoNoCavity.push({ el, name: label, radius: noCavity });
      return noCavity;
    }
    autoUnresolved.push({ el, name: label, radius: autoFallback });
    return autoFallback;
  };
  /**
   * A parachute's, streamer's or shock cord's PACKED size (MassObject
   * :packedlength / :packedradius): the cylinder the kernel puts its mass in,
   * its CG half the packed length behind its front. Never read until KB1
   * (2026-10-01), and written back as a literal 0.025 / 0.0125, so a 254 mm
   * packed main flew and saved as 25 mm. An ABSENT tag stays absent — the
   * kernel's own 25 mm x 12.5 mm, as before. Automatic values follow the same
   * rules as a mass component, using the cavity when the value needs resolving.
   */
  const readPackedSize = (el: XmlElement, n: ComponentNode): void => {
    const mass = n.type === 'masscomponent';
    const lengthKey = mass ? 'length' : 'packedLength';
    const radiusKey = mass ? 'radius' : 'packedRadius';
    const defaultLength = mass ? 0.02 : 0.025;
    const defaultRadius = mass ? 0.005 : MASS_OBJECT_RADIUS;
    if (mass || el.querySelector(':scope > packedlength')) n[lengthKey] = num(el, 'packedlength', defaultLength, notes, LENGTH);
    if (!mass && !el.querySelector(':scope > packedradius')) return;
    n[radiusKey] = autoDim(el, 'packedradius', defaultRadius, autoRadii.packed, defaultRadius, MASS_OBJECT_RADIUS,
      (stored, used, radiusField) => {
        // Desktop's length setter uses the cavity radius once auto is on.
        // A later valid length therefore replaces the volume set by this radius.
        const fields = Array.from(el.children);
        if (fields.slice(fields.indexOf(radiusField) + 1).some(field => field.tagName === 'packedlength'
          && !field.children.length && Number.isFinite(parseDecimal(field.textContent)))) return;
        const original = boundedDimension(el, lengthKey, nodeNum(n, lengthKey, defaultLength));
        const scaled = original * (stored / used) ** 2;
        const length = boundedDimension(el, lengthKey, scaled);
        if (length !== original) {
          n[lengthKey] = length;
        }
        if (scaled > original && length === fieldLimit(n.type, lengthKey)?.hmax) limitedPacking.push(nameOr(n, 'Packed part'));
        else if (length !== original) resizedPacking.push(nameOr(n, 'Packed part'));
      });
  };

  // Flight-configuration table: rocket-level <motorconfiguration> blocks
  // (optional <name>, optional default="true" — desktop 24.12
  // MotorConfigurationHandler).
  const stageIds = new Map<XmlElement, string>();
  const configById = new Map<string, LayeredOrkFlightConfig>();
  const ignitionDefaults: Record<string, IgnitionTuple> = {};
  // Desktop reuses the same configuration and applies later fields (audit 2026-10-11, S1a-8).
  for (const c of configEls
    .map((c) => ({
      id: c.getAttribute('configid') ?? '',
      name: namelessGuideCarrier(c) ? null : text(c, ':scope > name'),
      isDefault: c.getAttribute('default') === 'true',
      ...(text(c, ':scope > motorloadoutrefusal')
        ? { motorLoadoutRefusal: text(c, ':scope > motorloadoutrefusal')! } : {}),
      ...readStatedGuides(c),
      motors: {},
      deployments: {},
      separations: {},
    }))
    .filter((c) => c.id !== '')) {
    const previous = configById.get(c.id);
    if (previous) {
      if (c.name !== null) previous.name = c.name;
      if (c.isDefault) previous.isDefault = true;
      if (c.motorLoadoutRefusal) previous.motorLoadoutRefusal = c.motorLoadoutRefusal;
      if (c.statedGuides) previous.statedGuides = c.statedGuides;
      cautionNote(notes, 'I08.duplicate-config', `Duplicate flight configuration “${noteField(c.id)}” was merged; later fields replace earlier fields.`);
    } else configById.set(c.id, c);
  }
  const configs = [...configById.values()];
  // The app's own files, including those written before the 2026-08 rename (same test as `appFile` below).
  const ownFile = isAppCreator(doc.documentElement?.getAttribute('creator'));
  // Desktop creates configurations when a motor references an undeclared id.
  let excessConfigs = false;
  let inferredConfigs = 0;
  for (const mount of configurationMounts) for (const el of mount.children) {
    const id = el.getAttribute('configid');
    if (!id || el.tagName !== 'motor' || configById.has(id)) continue;
    if (configs.length >= MAX_ORK_CONFIGURATIONS) { excessConfigs = true; continue; }
    const c: LayeredOrkFlightConfig = { id, name: null, isDefault: false, motors: {}, deployments: {}, separations: {} };
    configById.set(id, c);
    configs.push(c);
    inferredConfigs++;
  }
  if (inferredConfigs || excessConfigs) cautionNote(notes, 'I08.undeclared-config',
    (inferredConfigs ? `${inferredConfigs} undeclared flight configuration${inferredConfigs === 1 ? ' was inferred; its motors and flight settings were' : 's were inferred; their motors and flight settings were'} retained.` : '')
    + (excessConfigs ? `${inferredConfigs ? ' ' : ''}The excess undeclared motor configurations were ignored. Check the retained motors and configurations before flying.` : ''));
  const defaultId = configEls.filter(c => c.getAttribute('default') === 'true' && configById.has(c.getAttribute('configid') ?? '')).at(-1)?.getAttribute('configid');
  for (const c of configs) c.isDefault = c.id === defaultId;
  const requested = opts?.configId;
  const chosenConfigId =
    (requested != null && configs.some((c) => c.id === requested) ? requested : null)
    ?? configs.find((c) => c.isDefault)?.id
    ?? configs[0]?.id
    ?? null;

  // The weighed pad mass, per configuration (our extension; see export). EVERY
  // rocket-level <measuredpadmass> is read, not just the first: v0.118 writes
  // one per configuration that carries a value, keyed by configid. The same
  // gate as the two airframe figures — a zero, negative or unparseable pad
  // mass is nonsense and the hardware it would derive would be too — so it is
  // dropped, not imported. A configid the file does not declare has nothing
  // to attach to and is dropped with a note. The attribute-less form is the
  // one v0.116/v0.117 wrote beside the airframe figures; it named no
  // configuration, so it lands on the file's default (every file those
  // versions wrote declares at least one, because that writer always minted
  // one) flagged legacy, for App to check against the loaded motor before it
  // is applied. Never written again, only read.
  for (const el of Array.from(rocketEl.querySelectorAll(':scope > measuredpadmass'))) {
    const v = replayXml(el, [el], NaN, raw => {
      const value = parseDecimal(raw);
      return Number.isFinite(value) && value > 0 ? value : undefined;
    }, () => invalidNumberNote(rocketEl, 'measuredpadmass', notes));
    if (!Number.isFinite(v)) continue;
    const id = el.getAttribute('configid');
    const target = id === null
      ? (configs.find((c) => c.isDefault) ?? configs[0])
      : configs.find((c) => c.id === id);
    if (!target) {
      cautionNote(notes, 'I16.pad-mass-dropped', id === null
        ? `The file's weighed pad mass (${noticeQuantity('mass', v, units, { parenthesized: true })}) belongs to no flight configuration — the file declares none — so it was not kept.`
        : `The file's weighed pad mass (${noticeQuantity('mass', v, units, { parenthesized: true })}) names a flight configuration this file does not declare, so it was not kept.`);
      continue;
    }
    if (v > MAX_STATED_MASS_KG) invalidNumberNote(rocketEl, 'measuredpadmass', notes,
      'over the limit; set to the mass limit; check the measurement before flying');
    target.padMassKg = Math.min(v, MAX_STATED_MASS_KG); // last one wins for a duplicated configid
    if (id === null) target.padMassLegacy = true;
    else delete target.padMassLegacy;
  }
  for (const target of configs) {
    if (!target.padMassLegacy || target.padMassKg === undefined) continue;
    notes.push(`This file's weighed pad mass (${noticeQuantity('mass', target.padMassKg, units, { parenthesized: true })}) was saved by an earlier version beside the airframe figures. It now belongs to the motor it was weighed with, in configuration “${noteField(target.name ?? target.id)}”, and is checked against that motor the first time the design is built — the notice will say whether it was kept.`);
  }

  // Null matches any configuration, and an empty id matches unkeyed blocks.
  const duplicateBlocks = new WeakMap<XmlElement, Set<string>>();
  const blocksByElement = new WeakMap<XmlElement, Map<string, Map<string | null, XmlElement[]>>>();
  let notedOversizedExId = false;
  const configBlocks = (el: XmlElement, tag: string, id: string | null): XmlElement[] => {
    let byTag = blocksByElement.get(el);
    if (!byTag) {
      byTag = new Map();
      for (const child of Array.from(el.children)) {
        let byId = byTag.get(child.tagName);
        if (!byId) byTag.set(child.tagName, byId = new Map());
        for (const key of [null, child.getAttribute('configid') ?? '']) {
          let list = byId.get(key);
          if (!list) byId.set(key, list = []);
          list.push(child);
        }
      }
      blocksByElement.set(el, byTag);
    }
    const blocks = byTag.get(tag)?.get(id) ?? [];
    if (blocks.length < 2) return blocks;
    const key = JSON.stringify([tag, id]);
    const seen = duplicateBlocks.get(el) ?? new Set<string>();
    if (!seen.has(key)) {
      seen.add(key);
      duplicateBlocks.set(el, seen);
      cautionNote(notes, 'I08.duplicate-config', `Duplicate <${noteField(tag)}> blocks for configuration “${noteField(id || '(legacy)')}” were read in file order, as desktop OpenRocket reads them. Later motor, deployment and stage-mass blocks replace earlier blocks; ignition and separation fields update the preceding settings. Check these settings before flying.`);
    }
    return blocks;
  };
  const configScoped = (el: XmlElement, tag: string): XmlElement | null =>
    configBlocks(el, tag, chosenConfigId).at(-1) ?? null;

  /**
   * Record EVERY configuration's <deploymentconfiguration> for this recovery
   * device, not just the chosen one. Export replays them so opening config A
   * and saving cannot rewrite config B's recovery settings (see
   * OrkFlightConfig.deployments).
   */
  const noteLowerStageDeployment = (node: ComponentNode, event: string): void => {
    if (!ownFile && event.toLowerCase() === 'lowerstageseparation') {
      outsideTreeEnums.set(`${String(node.id)}\u0000deployment\u0000lowerstageseparation`,
        `“${noteField(nameOr(node, 'Recovery device'))}”: deployment event lowerstageseparation is not supported; the app uses the motor ejection charge instead of lower-stage separation. Recovery can open at a different time from desktop OR. Check deployment before flying.`);
    }
  };
  const captureDeployments = (el: XmlElement, node: ComponentNode): void => {
    noteLowerStageDeployment(node, String(node['deployEvent'] ?? 'ejection'));
    for (const c of configs) {
      const block = configBlocks(el, 'deploymentconfiguration', c.id).at(-1);
      // Defaults stay on the component; only a differing whole tuple is owned
      // by a configuration (audit 2026-10-11, FC-2).
      if (!block) continue;
      const o: DeploymentTuple = { deployEvent: 'ejection', deployAltitude: 200, deployDelay: 0 };
      for (const src of block ? [el, block] : [el]) {
        const event = text(src, ':scope > deployevent');
        if (event) o.deployEvent = event;
        if (src.querySelector(':scope > deployaltitude')) o.deployAltitude = num(src, 'deployaltitude', o.deployAltitude, notes, ALTITUDE, { inherited: true });
        if (src.querySelector(':scope > deploydelay')) o.deployDelay = num(src, 'deploydelay', o.deployDelay, notes, undefined, { inherited: true });
      }
      o.deployDelay = importFlightDelay(o.deployDelay, 'deployment', nameOr(node, 'Recovery device'), notes, node.id);
      const own: DeploymentTuple = { deployEvent: String(node['deployEvent'] ?? 'ejection'),
        deployAltitude: nodeNum(node, 'deployAltitude', 200), deployDelay: nodeNum(node, 'deployDelay', 0) };
      noteLowerStageDeployment(node, o.deployEvent);
      if (node.id && sparsify(own, o)) c.deployments[node.id] = o;
    }
  };

  /**
   * Devices whose chosen configuration flies a different deployment from the
   * component's own setting — the one desktop OR's dialog shows. Collected
   * here, said once after the walk (deployOverrideNote.ts has the why).
   * Resolved like the import itself, into a scratch note list so a bad
   * number is not reported twice.
   */
  const deployOverrides: DeployOverride[] = [];
  const noteDeployOverride = (el: XmlElement, node: ComponentNode, kind: string): void => {
    const block = chosenConfigId === null ? null : configScoped(el, 'deploymentconfiguration');
    if (!block) return;
    const scratch: string[] = [];
    const resolve = (srcs: XmlElement[]): DeploySetting => {
      const d: DeploySetting = { deployEvent: 'ejection', deployAltitude: 200, deployDelay: 0 };
      for (const src of srcs) {
        const event = text(src, ':scope > deployevent');
        if (event) d.deployEvent = event;
        if (src.querySelector(':scope > deployaltitude')) d.deployAltitude = num(src, 'deployaltitude', d.deployAltitude, scratch, undefined, { inherited: true });
        if (src.querySelector(':scope > deploydelay')) d.deployDelay = num(src, 'deploydelay', d.deployDelay, scratch, undefined, { inherited: true });
      }
      d.deployDelay = importFlightDelay(d.deployDelay!, 'deployment', nameOr(node, kind), scratch, node.id);
      return d;
    };
    const own = resolve([el]);
    const flown = resolve([el, block]);
    if (!sameDeployment(own, flown)) {
      deployOverrides.push({ name: nameOr(node, kind), kind, own, flown });
    }
  };

  /**
   * Record EVERY configuration's <separationconfiguration> for this stage, the
   * way captureDeployments does for recovery devices — resolved against the
   * bare tags, so a configuration that declares no block of its own carries the
   * value it actually flies with rather than "nothing".
   */
  const captureSeparations = (el: XmlElement, node: ComponentNode): void => {
    for (const c of configs) {
      const blocks = configBlocks(el, 'separationconfiguration', c.id);
      if (!blocks.length) continue;
      const o: SeparationTuple = { separationEvent: 'ejection', separationDelay: 0, separationAltitude: 200 };
      // Like deployment, a partial block inherits each bare field (audit 2026-10-11, S1a-1).
      for (const src of [el, ...blocks]) {
        o.separationEvent = scalarText(src, ':scope > separationevent', notes, o.separationEvent, undefined, hasNote)!;
        if (src.querySelector(':scope > separationdelay')) {
          o.separationDelay = num(src, 'separationdelay', o.separationDelay, notes, undefined, { inherited: true });
        }
        if (src.querySelector(':scope > separationaltitude')) {
          o.separationAltitude = num(src, 'separationaltitude', o.separationAltitude, notes, ALTITUDE, { inherited: true });
        }
      }
      o.separationDelay = importFlightDelay(o.separationDelay, 'separation', nameOr(node, 'Stage'), notes, node.id);
      const own: SeparationTuple = { separationEvent: separationEventOf(String(node['separationEvent'] ?? 'ejection')) ?? 'ejection',
        separationDelay: nodeNum(node, 'separationDelay', 0), separationAltitude: nodeNum(node, 'separationAltitude', 200) };
      if (node.id && sparsify(own, o)) c.separations[node.id] = o;
    }
  };

  /** `designation|value` pairs already named in a note (resolveRef below). */
  const unknownIgnitions = new Set<string>();
  /** `designation|text` pairs whose missing or unreadable delay is already named (resolveRef). */
  const unreadDelays = new Set<string>();
  const malformedDelayEvidence = new Map<string, PluggedMotorEvidence>();
  const recordedDelayMounts = new Map<PluggedMotorEvidence, Set<string>>();
  const unreadDimensions = new Set<string>();
  const nozzleExitsByMount = new Map<string, number>();
  const statedExitKeys = new Set<string>();
  const ambiguousExitMounts = new Set<string>();
  const invalidExitAction = 'the exit is left out and the published one is used when available';
  for (const entry of Array.from(rocketEl.querySelectorAll(':scope > mmrmotornozzles > exit'))) {
    const mount = entry.getAttribute('mountid');
    const config = entry.getAttribute('configid');
    const diameter = entry.children.length ? NaN : parseDecimal(entry.textContent);
    const key = JSON.stringify([mount, config]);
    if (mount && config) statedExitKeys.add(key);
    if (mount && config && Number.isFinite(diameter) && diameter > 0 && diameter <= MAX_DIMENSION_M) {
      if ((mountIdCounts.get(mount) ?? 0) > 1) ambiguousExitMounts.add(mount);
      else nozzleExitsByMount.set(key, diameter);
    } else {
      invalidNumberNote(rocketEl, 'mmrmotornozzles', notes, invalidExitAction);
    }
  }
  for (const id of ambiguousExitMounts) cautionNote(notes, 'I04.nozzle-dimension',
    `Stored motor nozzle exits for shared mount ID “${noteField(id)}” were ignored. Check the nozzle exits before flying.`);
  const motorExitEvidence = new Map<XmlElement, { designation: string; exit?: number; stated: boolean; readable: boolean }>();
  const tooWideNoted = new Set<string>();
  /** Each plugged motor's note: where it sits in `notes`, and how many mounts carry it. */
  const pluggedNotes = new Map<string, { at: number; evidence: PluggedMotorEvidence }>();
  const importedMountIds = new Map<string, string>();
  const readMotor = (el: XmlElement, node: ComponentNode) => {
    const mountEl = el.querySelector(':scope > motormount');
    if (!mountEl) return;
    // Any tube with a <motormount> IS a mount — an inner tube, or a body tube
    // on a minimum-diameter rocket (kernel BodyTube implements MotorMount,
    // same as the desktop). The flag survives even with no motor loaded.
    node['motorMount'] = true;
    const fileId = text(el, ':scope > id');
    if (fileId && node.id) importedMountIds.set(fileId, importedMountIds.has(fileId) ? '' : node.id);
    const appIgnitions = new Map<string, IgnitionTuple>();
    let hasInvalidIgnitions = false;
    const invalidIgnitions = () => { hasInvalidIgnitions = true; };
    try {
      const rows: unknown = JSON.parse(mountEl.getAttribute('mmrignitions') ?? '[]');
      if (!Array.isArray(rows)) invalidIgnitions();
      if (Array.isArray(rows)) for (const row of rows) {
        if (!Array.isArray(row) || typeof row[0] !== 'string') { invalidIgnitions(); continue; }
        if (typeof row[1] !== 'string'
            || typeof row[2] !== 'number' || !Number.isFinite(row[2])) { invalidIgnitions(); continue; }
        const event = knownIgnitionEvent(row[1]);
        if (!event) invalidIgnitions();
        else if (configById.has(row[0])) appIgnitions.set(row[0], { event, delay: row[2] });
      }
    } catch { invalidIgnitions(); }
    if (hasInvalidIgnitions) cautionNote(notes, 'I11.ignition-event', `“${noteField(nameOr(node, 'Mount'))}”: invalid mmrignitions data was ignored; the affected configuration keeps the mount's ignition setting. A motor loaded later can light at a different time. Check ignition before flying.`);
    // Motor overhang (m): aft protrusion past the mount — min-diameter practice.
    const overhang = num(mountEl, 'overhang', 0, notes);
    if (overhang !== 0) node['motorOverhang'] = overhang;
    const ignitionDelay = (delay: number) => importFlightDelay(delay, 'ignition', nameOr(node, 'Motor mount'), notes, node.id);
    const readIgnition = (src: XmlElement, base: IgnitionTuple, designation: string, bare?: XmlElement): IgnitionTuple => {
      const events = bare ? bare.tagName === 'ignitionevent' ? [bare] : [] : ':scope > ignitionevent';
      const event = replayXml(src, events, base.event, raw => knownIgnitionEvent(raw) ?? undefined,
        (field, previous) => {
          const rawEvent = field.textContent?.trim() ?? '';
          // S1b-b10: both fields are free text in an imported receipt key.
          const key = JSON.stringify([designation, rawEvent]);
          if (unknownIgnitions.has(key)) return;
          unknownIgnitions.add(key);
          cautionNote(notes, 'I11.ignition-event', `Motor ${noteField(designation)}: the file's ignition event “${noteField(rawEvent)}” is not one OpenRocket`
            + ` knows, so it ${previous === 'automatic' ? 'lights on Automatic' : 'keeps its previous ignition event'}. Desktop OpenRocket ignores it too, with a warning.`);
        });
      return { event,
        delay: bare?.tagName === 'ignitionevent' ? base.delay
          : ignitionDelay(num(src, 'ignitiondelay', base.delay, notes, undefined, { inherited: true, fields: bare ? [bare] : undefined })) };
    };
    let ownIgnition: IgnitionTuple = { event: 'automatic', delay: 0 };
    const mountDesignation = text(configScoped(mountEl, 'motor') ?? mountEl, ':scope > designation') ?? nameOr(node, 'mount');
    const motorIgnitions = new Map<string, IgnitionTuple>();
    const ignitionAtMotor = new WeakMap<XmlElement, IgnitionTuple>();
    // getMotorConfig returns the mount default when this mount has no motor for the id.
    for (const block of Array.from(mountEl.children)) {
      const id = block.getAttribute('configid');
      if (block.tagName === 'ignitionevent' || block.tagName === 'ignitiondelay') {
        ownIgnition = readIgnition(mountEl, ownIgnition, mountDesignation, block);
      }
      if (block.tagName === 'motor') {
        ignitionAtMotor.set(block, ownIgnition);
        if (id && configById.has(id)) motorIgnitions.set(id, ownIgnition);
      }
      if (block.tagName !== 'ignitionconfiguration') continue;
      if (!id) continue;
      if (excessConfigs && !configById.has(id)) continue;
      const previous = motorIgnitions.get(id);
      if (previous || ownFile) {
        if (configById.has(id)) motorIgnitions.set(id, readIgnition(block, previous ?? ownIgnition, nameOr(node, 'mount')));
      }
      else ownIgnition = readIgnition(block, ownIgnition, nameOr(node, 'mount'));
    }
    if (node.id) ignitionDefaults[node.id] = ownIgnition;
    // ONE configuration's motor+ignition off this mount. Plugged motors (no
    // ejection charge): the desktop writes the literal string "none"
    // (Motor.PLUGGED_DELAY). Represent as Infinity — the kernel treats a
    // +Inf ejection delay as "never fires", matching the desktop.
    const resolveRef = (motorEl: XmlElement, ignition: IgnitionTuple): OrkMotorRef => {
      // A present but unreadable EX id must stay an explicitly missing EX
      // reference, never fall through to matching a catalogue motor by name.
      let exMotorId = scalarText(motorEl, `:scope > ${EX_MOTOR_ID_TAG}`, notes,
        motorEl.querySelector(`:scope > ${EX_MOTOR_ID_TAG}`) ? '' : null);
      if (exMotorId !== null && exMotorId.length > MAX_EX_MOTOR_ID_LENGTH) {
        exMotorId = '';
        if (!notedOversizedExId) cautionNote(notes, 'I15.embedded-ex-refused',
          `An embedded EX motor ID is longer than ${MAX_EX_MOTOR_ID_LENGTH.toLocaleString('en-US')} characters. Its mounts stay empty. Check the motor assignments before flying.`);
        notedOversizedExId = true;
      }
      // Pre-1.4 digests use the old algorithm — never carry them (see
      // digestsTrusted above). <type>/<manufacturer> are version-independent.
      const digest = digestsTrusted ? text(motorEl, ':scope > digest') : null;
      const motorType = text(motorEl, ':scope > type');
      const designation = text(motorEl, ':scope > designation') ?? 'unknown';
      const missingDimensions = ['diameter', 'length'].filter(tag => text(motorEl, `:scope > ${tag}`) === null);
      const dimensionsKey = JSON.stringify([designation, missingDimensions]);
      if (!ownFile && missingDimensions.length && !unreadDimensions.has(dimensionsKey)) {
        unreadDimensions.add(dimensionsKey);
        cautionNote(notes, 'I11.motor-dimensions', `Motor ${noteField(designation)}: the file gives no ${missingDimensions.join(' or ')}; missing dimensions do not restrict the motor match. Check the matched motor before flying.`);
      }
      // One of the five events the kernel knows, or AUTOMATIC. Desktop
      // OpenRocket's reader ignores any other value with a warning ("Unknown
      // ignition event type … ignoring"), which leaves a mount's default on
      // AUTOMATIC. Carried verbatim, it reached the build, which put the motor
      // on and then refused it, so the handle flew a motor that recovery
      // weight and the pad-mass arithmetic left out (audit 2026-09-22). Named
      // once per value in the notes, whichever configuration carries it:
      // nothing later would say it was replaced.
      // The delay as desktop's MotorHandler reads it: `none` is plugged, a
      // number is that many seconds, and ANYTHING ELSE — no <delay>, a blank
      // one, or text Double.parseDouble refuses — is plugged as well, with
      // "Motor delay not specified, assuming no ejection charge." This read 0 s
      // until the 2026-09-30 audit: the charge fired at burnout, near peak
      // velocity, on a flight desktop flies with no charge at all, and nothing
      // said so. Named once per motor and text, whichever configuration carries
      // it, for the reason the ignition note above is: no later step says it.
      // The plugged note for the opened configuration follows as for `none`.
      const delayFields = Array.from(motorEl.querySelectorAll(':scope > delay'));
      const malformedDelays = new Set<PluggedMotorEvidence>();
      const invalidDelay = (field: XmlElement | null, previous: { text: string | null; value: number }) => {
        const raw = field?.textContent?.trim() || null;
        const delayKey = JSON.stringify([designation, raw]); // Keep missing delay distinct from the text "null".
        if (!unreadDelays.has(delayKey)) {
          unreadDelays.add(delayKey);
          if (!Number.isNaN(previous.value)) invalidNumberNote(motorEl, 'delay', notes, 'keeping the previous ejection delay; check recovery before flying');
          else {
            const evidence: PluggedMotorEvidence = { designation, mounts: [] };
            malformedDelayEvidence.set(delayKey, evidence);
            flagNote(notes, { kind: 'I11.delay-plugged', tier: 'caution', pluggedMotor: evidence,
              text: `Motor ${noteField(designation)}: ${raw === null ? 'the file gives no ejection delay'
                : `the file's ejection delay “${noteField(raw)}” is not a number`}, so it is read as plugged (no`
                + ' ejection charge), as desktop OpenRocket reads it. If the motor has a delay, set it on Motors & Configuration.' });
          }
        }
        const evidence = malformedDelayEvidence.get(delayKey);
        if (evidence && Number.isNaN(previous.value)) malformedDelays.add(evidence);
      };
      const delay = replayXml(motorEl, delayFields, { text: null as string | null, value: NaN }, raw => {
        const text = raw.trim();
        const value = text === 'none' ? Infinity : parseDecimal(text);
        return Number.isNaN(value) ? undefined : { text, value };
      }, invalidDelay);
      if (!delayFields.length) invalidDelay(null, delay);
      const { text: delayText, value: delayValue } = delay;
      if (node.id && Number.isNaN(delayValue)) {
        const configId = motorEl.getAttribute('configid') || null;
        const key = JSON.stringify([node.id, configId]);
        for (const evidence of malformedDelays) {
          let seen = recordedDelayMounts.get(evidence);
          if (!seen) recordedDelayMounts.set(evidence, seen = new Set());
          if (seen.has(key)) continue;
          seen.add(key);
          evidence.mounts.push({ mountId: node.id, configId });
        }
      }
      const caseDiameter = num(motorEl, 'diameter', 0, notes, MOTOR_DIMENSIONS, { valid: positive });
      if (!motorExitEvidence.has(motorEl) && (fileVersion >= 111 || statedExitKeys.size)) {
        const config = motorEl.getAttribute('configid');
        const mount = text(el, ':scope > id');
        const key = JSON.stringify([mount, config]);
        const storedExit = nozzleExitsByMount.get(key);
        const nativeFields = fileVersion >= 111 ? Array.from(motorEl.querySelectorAll(':scope > nozzleexitdiameter')) : [];
        const nativeExit = fileVersion < 111 ? undefined : replayXml<number | undefined>(
          motorEl, nativeFields, undefined, raw => {
            const diameter = parseDecimal(raw);
            return Number.isFinite(diameter) && diameter >= 0 && diameter <= MAX_DIMENSION_M ? diameter : undefined;
          }, () => invalidNumberNote(motorEl, 'nozzleexitdiameter', notes, invalidExitAction),
        );
        let exit = storedExit ?? (nativeExit || undefined);
        const wide = tooWideExitNote(designation, exit, caseDiameter);
        if (wide) {
          // Once per motor, however many configurations use it.
          if (!tooWideNoted.has(wide)) cautionNote(notes, 'I11.motor-nozzle-exit-too-wide', wide);
          tooWideNoted.add(wide);
          exit = undefined;
        }
        const readable = storedExit !== undefined || !!nativeExit;
        const stated = statedExitKeys.has(key) || (nativeFields.length > 0 && nativeExit !== 0);
        motorExitEvidence.set(motorEl, { designation, exit, stated, readable });
      }
      const statedNozzleExitM = motorExitEvidence.get(motorEl)?.exit;
      return {
        designation,
        ...(motorEl.querySelector(':scope > delay')?.getAttribute('mmrsim-curve-as-filed') === '1' ? { curveAsFiled: true } : {}),
        ...(statedNozzleExitM === undefined ? {} : { statedNozzleExitM }),
        ...(exMotorId !== null ? { exMotorId } : {}),
        matchContext: { source: 'ork' },
        manufacturer: text(motorEl, ':scope > manufacturer') ?? 'unknown',
        diameter: caseDiameter,
        length: num(motorEl, 'length', 0, notes, MOTOR_DIMENSIONS, { valid: positive }),
        // A decimal that overflows (1e999) is Infinity: plugged, as desktop's
        // parseDouble makes it.
        delay: importedEjectionDelay(Number.isNaN(delayValue) ? Infinity : delayValue, notes, designation, delayText ?? ''),
        ...(delayText === 'none' ? { statedDelay: 'plugged' as const }
          : Number.isFinite(delayValue) ? { statedDelay: delayValue } : {}),
        ...(digest ? { digest } : {}),
        ...(motorType ? { motorType } : {}),
        mountId: node.id,
        ignitionEvent: ignition.event,
        ignitionDelay: ignition.delay,
      };
    };
    // Stage B: EVERY declared configuration's motor rides along as a preset
    // (its own ignition override winning over the bare defaults, same as the
    // chosen read below). Quiet — only the chosen config's notes surface,
    // except resolveRef's unknown-ignition note, which names any
    // configuration's (audit 2026-09-22).
    if (node.id) {
      for (const cfg of configs) {
        const byId = (tag: string) => configBlocks(mountEl, tag, cfg.id).at(-1);
        const cfgMotorEl = byId('motor');
        // N4: the app's own per-config ignition attribute first;
        // N3: a native block counts only with a motor in this configuration, or in the app's own files (desktop's
        // getMotorConfig reading), over the ignition captured when that motor was read.
        byId('ignitionconfiguration'); // report duplicates; their setters were replayed above
        const base = motorIgnitions.get(cfg.id) ?? ownIgnition;
        const appIgnition = appIgnitions.get(cfg.id);
        const ignition = appIgnition ? { ...appIgnition, delay: ignitionDelay(appIgnition.delay) } : base;
        // An unloaded mount can still own ignition parameters (audit 2026-10-11, FC-2).
        if (sparsify(ownIgnition, ignition)) (cfg.ignitions ??= {})[node.id] = ignition;
        if (!cfgMotorEl) continue; // no motor for this config here — empty
        cfg.motors[node.id] = resolveRef(cfgMotorEl, ignition);
      }
    }
    // A mount with no motor for the chosen configuration imports empty.
    const motorEl = configScoped(mountEl, 'motor');
    if (!motorEl) return;
    // Ignition: the chosen config's block wins over the bare default
    // (desktop writes defaults bare, overrides in <ignitionconfiguration>).
    const selectedIgnition = node.id && configs.find(c => c.id === chosenConfigId)?.ignitions?.[node.id];
    let motorIgnition = ownIgnition;
    if (chosenConfigId === null) {
      motorIgnition = ignitionAtMotor.get(motorEl) ?? ownIgnition;
      const designation = text(motorEl, ':scope > designation') ?? 'unknown';
      for (const block of configBlocks(mountEl, 'ignitionconfiguration', '')) {
        motorIgnition = readIgnition(block, motorIgnition, designation);
      }
    }
    const ref = resolveRef(motorEl, selectedIgnition || motorIgnition);
    if (!Number.isFinite(ref.delay) && node.id) {
      // One note per motor, however many mounts carry it — the RockSim
      // reader's rule. A cluster built as separate mounts (PELTZER_Swarm_JR.rkt's
      // twelve E30s) opened once as .rkt gave one line, and saved as .ork and
      // reopened gave twelve identical ones (review of the seam fixes,
      // 2026-09-22). Rewritten in place, so the note keeps its position.
      const seen = pluggedNotes.get(ref.designation);
      if (seen) {
        seen.evidence.mounts.push({ mountId: node.id });
        const updated = pluggedMotorText(seen.evidence);
        if (seen.at < indexedNotes) {
          addNoteCount(notes[seen.at]!, -1);
          addNoteCount(updated, 1);
        }
        renameNote(notes, seen.at, updated);
      } else {
        const evidence = { designation: ref.designation, mounts: [{ mountId: node.id }] };
        pluggedNotes.set(ref.designation, { at: notes.length, evidence });
        flagNote(notes, { kind: 'I11.plugged-motor', tier: 'information', text: pluggedMotorText(evidence), pluggedMotor: evidence });
      }
    }
    if (node.id) {
      motors[node.id] = ref;
    }
  };

  const validateFinOutline = importedFinOutlineBudget();
  const chargeMarks = new Map<string, ChargeFileMark>();
  const componentElements: XmlElement[] = [];
  const chargeRecoveryIds = new Map<XmlElement, string>();
  const convertElement = (el: XmlElement): ComponentNode | null => {
    const tag = el.tagName;
    const base = (type: ComponentType, withPosition: boolean): ComponentNode => {
      const node: ComponentNode = { type, id: freshId() };
      if (text(el, `:scope > ${BASE_DRAG_DECLARATION_TAG}`)?.toLowerCase() === 'true') {
        node[BASE_DRAG_DECLARATION] = true;
      }
      const nm = text(el, ':scope > name');
      if (nm) node.name = nm;
      // C-B8: desktop RocketComponent comments preserve whitespace and line breaks.
      const comment = rawText(el, ':scope > comment', notes);
      if (comment) node['comment'] = comment;
      // <preset type manufacturer partno digest/> - desktop's RocketComponentSaver
      // writes it on any part picked from its catalogue, and writes every
      // explicit value AFTER it, so on load the explicit values win. We keep
      // that order: resolved after the tree is built (applyPresetLinks), the
      // catalogue fills only what the file left unset — and nothing at all in
      // a file this app wrote, whose blanks are the user's.
      const presetEl = replayXml<XmlElement | null>(el, ':scope > preset', null, (_raw, field) =>
        field.getAttribute('manufacturer')?.trim() && field.getAttribute('partno')?.trim() ? field : undefined,
      () => invalidNumberNote(el, 'preset', notes), true);
      const pMfr = presetEl?.getAttribute('manufacturer');
      const pNo = presetEl?.getAttribute('partno');
      if (pMfr && pNo) {
        pendingLinks.push({ node, manufacturer: pMfr, partNo: pNo });
        // And desktop's link itself, verbatim, for the next save (the writer's
        // `presetLink`) — whether or not this catalogue has the part.
        if (DESKTOP_PRESET_TYPE[type]) {
          node[ORK_PRESET_KEYS.manufacturer] = pMfr;
          node[ORK_PRESET_KEYS.partNo] = pNo;
          const digest = presetEl?.getAttribute('digest');
          if (digest) {
            node[ORK_PRESET_KEYS.digest] = digest;
            if (ownFile && presetEl?.getAttribute(ORK_PRESET_KEPT_ATTRIBUTE) === '1') keptPresetLinks.add(node);
          }
        }
      }
      const material = ['parachute', 'streamer', 'shockcord'].includes(el.tagName) ? null : readMaterial(el, 'bulk', notes);
      if (material && material.density > 0) node.density = material.density;
      if (zeroBulkMaterial(el)) zeroDensityParts.push(node);
      if (material?.name) node['materialName'] = material.name;
      let finishElement: XmlElement | undefined;
      const fin = scalarText(el, ':scope > finish', notes, null, field => { finishElement = field; });
      if (fin && fin !== 'normal') node['finish'] = fin;
      const rawRoughness = finishElement?.getAttribute('mmr-roughness-m');
      if (rawRoughness != null) {
        // The tree sanitizer checks the range after reading the part's dimensions.
        const roughness = parseDecimal(rawRoughness);
        if (supportsCustomSurfaceRoughness(type) && Number.isFinite(roughness)) node.surfaceRoughness = roughness;
        else cautionNote(notes, 'I04.enum', `“${noteField(nameOr(node, node.type))}”: invalid custom surface roughness “${noteField(rawRoughness)}” m — using the ${surfaceFinishPresetLabel(node)} preset instead.`);
      }
      readOverrides(el, node, notes);
      if (withPosition) {
        const pos = readPosition(el, notes);
        if (pos) node.position = pos;
      }
      return node;
    };

    switch (tag) {
      case 'nosecone': {
        const n = base('nosecone', false);
        n['length'] = num(el, 'length', 0.07, notes, LENGTH);
        // A TAIL CONE: desktop's "Flip to tail cone" (format audit row 30). It
        // still writes the BASE radius and the base's shoulder as <aftradius>
        // and <aftshoulder*> (NoseConeSaver), so they are read as for any nose
        // cone; the kernel and every reader turn the cone round (tailCone.ts).
        const flipped = text(el, ':scope > isflipped')?.toLowerCase() === 'true';
        if (flipped) n['flipped'] = true;
        // A nose cone's <aftradius> is its BASE radius, and OpenRocket 15.03
        // could write it as a bare `auto` (Wildman Mach 2 this one.ork) — taken
        // from the part behind it, or, on a tail cone, from the part ahead.
        n['aftRadius'] = autoDim(el, 'aftradius', 0.012, flipped ? autoRadii.fore : autoRadii.aft);
        // Desktop writes <thickness>filled</thickness> for solid components.
        readThickness(el, n, notes, LENGTH);
        n['shape'] = text(el, ':scope > shape') ?? 'ogive';
        n['shapeParameter'] = num(el, 'shapeparameter', shapeParamDefault(String(n['shape'])), notes);
        // Zero is stated geometry, not a gap for catalogue enrichment.
        for (const field of ['Radius', 'Length', 'Thickness'] as const) {
          const value = num(el, `aftshoulder${field.toLowerCase()}`, NaN, notes);
          if (Number.isFinite(value)) n[`shoulder${field}`] = value;
        }
        if (text(el, ':scope > aftshouldercapped')?.toLowerCase() === 'true') n['shoulderCapped'] = true;
        return n;
      }
      case 'transition': {
        const n = base('transition', false);
        n['length'] = num(el, 'length', 0.04, notes, LENGTH);
        // An ABSENT radius stays absent: ComponentFactory turns that into
        // setFore/AftRadiusAutomatic(true) and the kernel resolves it against
        // the built tree, which is right. A PRESENT bare `auto` is resolved
        // here instead — the kernel would agree, but the schematic, the 3D
        // mesh and the property panel all need a number to show.
        if (el.querySelector(':scope > foreradius')) {
          n['foreRadius'] = autoDim(el, 'foreradius', 0.012, autoRadii.fore);
        }
        if (el.querySelector(':scope > aftradius')) {
          n['aftRadius'] = autoDim(el, 'aftradius', 0.009, autoRadii.aft);
        }
        readThickness(el, n, notes, LENGTH);
        n['shape'] = text(el, ':scope > shape') ?? 'conical';
        n['shapeParameter'] = num(el, 'shapeparameter', shapeParamDefault(String(n['shape'])), notes);
        // <shapeclipped>: clipped vs full profile (ellipsoid/power/haack).
        // Forwarded to the kernel bridge as 'clipped'; absent keeps the
        // kernel default (clipped, matching the desktop).
        const clip = text(el, ':scope > shapeclipped')?.toLowerCase() ?? null;
        if (clip === 'true' || clip === 'false') n['clipped'] = clip === 'true';
        for (const [side, key] of [['fore', 'foreShoulder'], ['aft', 'aftShoulder']] as const) {
          for (const field of ['Radius', 'Length', 'Thickness'] as const) {
            const value = num(el, `${side}shoulder${field.toLowerCase()}`, NaN, notes);
            if (Number.isFinite(value)) n[`${key}${field}`] = value;
          }
          // The disc closing the far end of the shoulder — real material the
          // desktop weighs. The nose-cone branch above has always read it, and
          // the exporter has always written it back; this branch did
          // NEITHER, and the exporter emitted a literal `false` for both ends,
          // so `two stage L2.ork`'s aft cap (36.9 mm radius, 1.22 mm wall —
          // ~5.2e-6 m3, several grams) was dropped on open and DELETED from the
          // builder's own file on the next save. Same key shape
          // solidMesh.ts's shoulderOf() already reads (`foreShoulderCapped` /
          // `aftShoulderCapped`), so the 3D view honours it the moment it lands.
          if (text(el, `:scope > ${side}shouldercapped`)?.toLowerCase() === 'true') n[`${key}Capped`] = true;
        }
        return n;
      }
      case 'bodytube': {
        const n = base('bodytube', false);
        n['length'] = num(el, 'length', 0.2, notes, LENGTH);
        // THE auto-radius bug: OpenRocket 15.03 writes a bare `auto` here and
        // num()'s trailing-token parse made that the 12 mm fallback, so a
        // 6-inch airframe imported as a pencil and carried ~3x the drag.
        n['outerRadius'] = autoDim(el, 'radius', 0.012, autoRadii.bodyTube);
        // A SOLID tube is <thickness>filled</thickness>, as a nose cone or
        // transition is (format audit row 27). num() read that word as NaN and
        // kept the 0.5 mm fallback: a dowel flew, and saved, as a thin shell.
        readThickness(el, n, notes, LENGTH);
        readMotor(el, n);
        const boreAssumed = text(el, ':scope > mmrsim-bore-assumed');
        if (boreAssumed === 'true' || boreAssumed === 'false') n['boreAssumed'] = boreAssumed === 'true';
        if (text(el, ':scope > rasaeropart') === 'fincan') n['rasaeroPart'] = 'fincan';
        const mml = num(el, 'maxmotorlength', NaN, notes, LENGTH, { valid: nonnegative });
        if (mml >= 0) n['maxMotorLength'] = mml;
        // Extension tag: sub-minimum flag (motor case is the airframe).
        if (text(el, ':scope > caseairframe')?.toLowerCase() === 'true') n['caseAirframe'] = true;
        return n;
      }
      case 'trapezoidfinset': {
        const n = base('trapezoidfinset', true);
        n['finCount'] = finCount(el, 3, notes);
        n['rootChord'] = num(el, 'rootchord', 0.05, notes, LENGTH);
        n['tipChord'] = num(el, 'tipchord', 0.03, notes, LENGTH);
        n['sweep'] = num(el, 'sweeplength', 0.02, notes, LENGTH);
        n['height'] = num(el, 'height', 0.03, notes, LENGTH);
        n['thickness'] = num(el, 'thickness', 0.003, notes, LENGTH);
        readAngularSetters(el, n, notes, ['cant'], 'cant');
        const cs = text(el, ':scope > crosssection');
        if (cs && cs !== 'square') n['crossSection'] = cs;
        readAirfoil(el, n, notes, units, zeroDensityFillets);
        readFinTabs(el, n, notes, units);
        readFinRotation(el, n, notes);
        return n;
      }
      case 'freeformfinset': {
        const n = base('freeformfinset', true);
        n['finCount'] = finCount(el, 3, notes);
        n['thickness'] = num(el, 'thickness', 0.003, notes, LENGTH);
        readAngularSetters(el, n, notes, ['cant'], 'cant');
        const csF = text(el, ':scope > crosssection');
        if (csF && csF !== 'square') n['crossSection'] = csF;
        readAirfoil(el, n, notes, units, zeroDensityFillets);
        readFinRotation(el, n, notes);
        // CAPPED before validation, not after: `finOutlineProblem` is O(n^2)
        // with no early exit on a non-crossing outline, so an uncapped list is
        // the cost (see MAX_FIN_POINTS). Refused rather than truncated — half
        // an outline is a different fin, and silently flying one is worse than
        // declining to read it. The cap counts the <point> ELEMENTS the file
        // wrote, not the ones that parsed: counted after a filter, 5,501
        // points with one malformed were kept as 5,000 and flown with no note
        // (audit 2026-09-22).
        const ptEls = el.querySelectorAll(':scope > finpoints > point');
        // A point whose x or y is missing, blank or not a decimal is LEFT OUT,
        // and a note says how many: what the desktop does with the same file
        // (FinSetPointHandler: "Illegal fin points specification, ignoring."),
        // so both fly the same fin. Before, such a point was dropped with no
        // note at all, and `Number('')` is 0, so `x=""` KEPT the vertex, on
        // x = 0 — a different, valid-looking fin (audit 2026-09-22). The .rkt
        // importer does the same (parsePointList).
        const pts: [number, number][] = [];
        let unreadable = 0;
        if (ptEls.length <= MAX_FIN_POINTS) {
          for (const pt of Array.from(ptEls)) {
            const x = parseDecimal(pt.getAttribute('x'));
            const y = parseDecimal(pt.getAttribute('y'));
            if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x, y]);
            else unreadable++;
          }
        }
        if (unreadable > 0) cautionNote(notes, 'I05.fin-points', `Fin set “${noteField(n.name ?? 'freeform')}”: ${unreadableFinPoints(unreadable)}`);
        // The same test the fin editor applies before it commits an outline:
        // at least three points, none repeated, no edge crossing another. A
        // crossing outline reaches the kernel's FreeformFinSet, which refuses it,
        // and the whole design blanks (with "Unknown format conversion: g" until
        // the kernel's %g log line was patched on 2026-09-22; by name since).
        // The v0.105 changelog said the importers already checked this; they did
        // not. A file-supplied outline that fails keeps the default outline and
        // says so, rather than taking the whole rocket down with it.
        const outlineProblem = ptEls.length > MAX_FIN_POINTS
          ? TOO_MANY_FIN_POINTS
          : validateFinOutline(pts, units);
        if (!outlineProblem) {
          n['points'] = pts;
        } else {
          n['points'] = KERNEL_DEFAULT_FIN_POINTS.map(([x, y]) => [x, y]);
          if (ptEls.length > 0) cautionNote(notes, 'I05.fin-outline', `Fin set “${noteField(n.name ?? 'freeform')}”: its outline was not used — ${outlineProblem} `
            + 'The set keeps a default outline; redraw it in the fin editor.');
        }
        readFinTabs(el, n, notes, units);
        return n;
      }
      case 'ellipticalfinset': {
        const n = base('ellipticalfinset', true);
        n['finCount'] = finCount(el, 3, notes);
        n['rootChord'] = num(el, 'rootchord', 0.05, notes, LENGTH);
        n['height'] = num(el, 'height', 0.03, notes, LENGTH);
        n['thickness'] = num(el, 'thickness', 0.003, notes, LENGTH);
        readAngularSetters(el, n, notes, ['cant'], 'cant');
        const csE = text(el, ':scope > crosssection');
        if (csE && csE !== 'square') n['crossSection'] = csE;
        readAirfoil(el, n, notes, units, zeroDensityFillets);
        readFinTabs(el, n, notes, units);
        readFinRotation(el, n, notes);
        return n;
      }
      case 'tubefinset': {
        const n = base('tubefinset', true);
        n['finCount'] = finCount(el, 6, notes);
        n['length'] = num(el, 'length', 0.1, notes, LENGTH);
        const r = num(el, 'radius', NaN, notes);
        if (!Number.isNaN(r)) n['outerRadius'] = r;
        const th = num(el, 'thickness', NaN, notes);
        if (!Number.isNaN(th)) n['thickness'] = th;
        readFinRotation(el, n, notes);
        return n;
      }
      case 'innertube': {
        const n = base('innertube', true);
        const boreAssumed = text(el, ':scope > mmrsim-bore-assumed');
        if (boreAssumed === 'true' || boreAssumed === 'false') n['boreAssumed'] = boreAssumed === 'true';
        if (text(el, ':scope > rasaeropart') === 'fincanliner') n['rasaeroPart'] = 'fincanliner';
        n['length'] = num(el, 'length', 0.07, notes, LENGTH);
        n['outerRadius'] = num(el, 'outerradius', 0.0095, notes, LENGTH);
        n['thickness'] = num(el, 'thickness', 0.0005, notes, LENGTH);
        // Cluster (desktop stores rotation in DEGREES; we keep radians).
        const cluster = text(el, ':scope > clusterconfiguration');
        if (cluster && cluster !== 'single') {
          n['cluster'] = cluster;
          n['clusterScale'] = num(el, 'clusterscale', 1, notes);
          n['clusterRotation'] = 0;
          readAngularSetters(el, n, notes, ['clusterrotation'], 'clusterRotation');
        }
        // Our extension tag: the mount's physical motor-length limit.
        const mml = num(el, 'maxmotorlength', NaN, notes, LENGTH, { valid: nonnegative });
        if (mml >= 0) n['maxMotorLength'] = mml;
        readRadialPlacement(el, n, notes);
        readMotor(el, n);
        return n;
      }
      case 'tubecoupler': {
        const n = base('tubecoupler', true);
        readRadialPlacement(el, n, notes);
        n['length'] = num(el, 'length', 0.06, notes, LENGTH);
        n['thickness'] = num(el, 'thickness', 0, notes);
        readRingRadii(el, n, notes, units);
        return n;
      }
      case 'centeringring': {
        const n = base('centeringring', true);
        readRadialPlacement(el, n, notes);
        n['length'] = num(el, 'length', 0.002, notes, LENGTH);
        readRingRadii(el, n, notes, units);
        readInstances(el, n, notes);
        // Extension tag: a bulkhead with a hole, which stops a motor (motorRoom.ts).
        if (text(el, ':scope > holedbulkhead')?.toLowerCase() === 'true') n['holedBulkhead'] = true;
        return n;
      }
      case 'bulkhead': {
        const n = base('bulkhead', true);
        readRadialPlacement(el, n, notes);
        n['length'] = num(el, 'length', 0.003, notes, LENGTH);
        readRingRadii(el, n, notes, units);
        readInstances(el, n, notes);
        return n;
      }
      case 'engineblock': {
        const n = base('engineblock', true);
        readRadialPlacement(el, n, notes);
        n['length'] = num(el, 'length', 0.005, notes, LENGTH);
        n['thickness'] = num(el, 'thickness', 0, notes);
        readRingRadii(el, n, notes, units);
        return n;
      }
      case 'launchlug': {
        const n = base('launchlug', true);
        n['length'] = num(el, 'length', 0.03, notes, LENGTH);
        n['outerRadius'] = num(el, 'radius', 0.005, notes, LENGTH);
        n['thickness'] = num(el, 'thickness', 0.001, notes, LENGTH);
        readMountAngle(el, n, notes);
        readInstances(el, n, notes);
        return n;
      }
      case 'railbutton': {
        const n = base('railbutton', true);
        n['outerDiameter'] = num(el, 'outerdiameter', 0.0097, notes, LENGTH);
        // The other FIVE dimensions, dropped until v0.103 — so every desktop
        // button, whatever the file said, was simulated as the kernel
        // constructor's generic 9.7 mm part. Read in desktop's own saver order
        // (RailButtonSaver emits outerdiameter, innerdiameter, height,
        // baseheight, flangeheight, screwheight) because the kernel setters
        // clamp against each other and the bridge replays that order.
        // Fallbacks are the kernel constructor's own values
        // (RailButton.java:58-64), so a file that omits an element lands
        // exactly where it did before this read existed.
        n['innerDiameter'] = num(el, 'innerdiameter', 0.008, notes, LENGTH);
        n['totalHeight'] = num(el, 'height', 0.0097, notes, LENGTH);
        n['baseHeight'] = num(el, 'baseheight', 0.002, notes, LENGTH);
        n['flangeHeight'] = num(el, 'flangeheight', 0.002, notes, LENGTH);
        n['screwHeight'] = num(el, 'screwheight', 0, notes);
        readMountAngle(el, n, notes);
        readInstances(el, n, notes);
        return n;
      }
      // Our extension component (2026-08-05b #18) — the desktop warns about
      // the unknown element and skips it.
      case 'fairing': {
        const n = base('fairing', true);
        n['length'] = num(el, 'length', 0.08, notes, LENGTH);
        n['width'] = num(el, 'width', 0.025, notes, LENGTH);
        n['height'] = num(el, 'height', 0.02, notes, LENGTH);
        // `<fairingshape>` is the pre-v0.088 single shape. It is still READ,
        // and `shroud.shroudEnds` migrates it onto both ends — dropping the
        // read is precisely the v0.087 data-loss shape (a value written by an
        // older build, ignored on import, overwritten on the next save).
        const fs = text(el, ':scope > fairingshape');
        if (fs) n['fairingShape'] = fs;
        const fore = text(el, ':scope > fairingforeshape');
        if (fore) n['fairingForeShape'] = fore;
        const aft = text(el, ':scope > fairingaftshape');
        if (aft) n['fairingAftShape'] = aft;
        // Absent means CONFORMAL (schema.CONFORMAL) — so only an explicit
        // "false" turns it off, and files that predate the tag get the
        // seating a real shroud has.
        const conf = text(el, ':scope > conformal');
        if (conf) n['conformal'] = conf.trim().toLowerCase() === 'true';
        n['mass'] = num(el, 'mass', 0.03, notes, MASS);
        readMountAngle(el, n, notes);
        return n;
      }
      /**
       * Our extension component (RASAero protuberance, §7.5e) — same contract
       * as <fairing> above: our reader round-trips it, desktop OpenRocket
       * warns about the unknown element and skips it.
       *
       * Read DEFENSIVELY. Everything is optional and every number is checked
       * finite and in range before it lands, because these values feed a drag
       * coefficient: a NaN width or a negative count would poison the whole
       * design's CD, not just this component's.
       */
      case 'protuberance': {
        const n = base('protuberance' as ComponentType, true);
        const pos = (key: string, fb: number, shown?: NumDefault): number => num(el, key, fb, notes, shown, { valid: nonnegative });
        n['width'] = pos('width', 0.02, LENGTH);
        n['height'] = pos('height', 0.01, LENGTH);
        n['length'] = pos('length', 0.06, LENGTH);
        n['mass'] = pos('mass', 0, MASS);
        n['count'] = int(el, 'count', 1, notes, boundedCount);
        const cls = text(el, ':scope > dragclass');
        n['dragClass'] = cls === 'streamlined' || cls === 'plate' ? cls : 'streamlinedbase';
        const hardware = text(el, ':scope > rasaerohardware');
        if (hardware === 'railguide' || hardware === 'launchshoe') n['rasaeroHardware'] = hardware;
        // Radians on this side of the file boundary; clamped to 0..90°.
        readMountAngle(el, n, notes);
        // Older saves wrote zero even for a proxy with no measured clock angle.
        if (n['rasaeroHardware'] && n['angleOffset'] === 0
          && el.querySelector(':scope > rasaerohardware')?.getAttribute('angleset') !== 'true') delete n['angleOffset'];
        n['plateAngle'] = num(el, 'plateangle', Math.PI / 4, notes, 'radians',
          { valid: value => value >= 0 && value <= Math.PI / 2 });
        const cd = num(el, 'cdfrontal', NaN, notes, undefined, { valid: nonnegative });
        if (Number.isFinite(cd) && cd >= 0) n['cdFrontal'] = cd;
        return n;
      }
      case 'parachute': {
        const n = base('parachute', true);
        readRadialPlacement(el, n, notes);
        readPackedSize(el, n);
        n['diameter'] = num(el, 'diameter', 0.3, notes, LENGTH);
        // <cd>auto</cd> stays automatic (the kernel's own CD_AUTOMATIC path).
        // Anything unparseable is dropped rather than stored as NaN — a NaN Cd
        // reaches the descent solver and poisons the whole trajectory.
        readAutoCd(el, n, notes);
        n['lineCount'] = int(el, 'linecount', 6, notes);
        n['lineLength'] = recoveryLength(el, n, 'linelength', 'lineLength');
        readSoftMaterial(el, n, 'surface', 'surfaceDensity', 'surfaceMaterialName', notes);
        readSoftMaterial(el, n, 'line', 'lineDensity', 'lineMaterialName', notes, ':scope > linematerial');
        // <deploymentconfiguration> only overrides when a config was chosen —
        // with no declarations the bare tags stay the whole story (a stray
        // block in an undeclared file was never read, keep it that way).
        readDeployment(el, n, null, notes, units);
        captureDeployments(el, n);
        noteDeployOverride(el, n, 'parachute');
        // Our extension tag (desktop warns-and-ignores) — spill hole diameter.
        const spill = num(el, 'spillholediameter', 0, notes, LENGTH, { valid: nonnegative });
        if (spill > 0) n['spillHoleDiameter'] = spill;
        return n;
      }
      case 'streamer': {
        const n = base('streamer', true);
        readRadialPlacement(el, n, notes);
        readPackedSize(el, n);
        n['stripLength'] = num(el, 'striplength', 0.5, notes, LENGTH);
        n['stripWidth'] = num(el, 'stripwidth', 0.05, notes, LENGTH);
        readAutoCd(el, n, notes);
        readSoftMaterial(el, n, 'surface', 'surfaceDensity', 'surfaceMaterialName', notes);
        readDeployment(el, n, null, notes, units);
        captureDeployments(el, n);
        noteDeployOverride(el, n, 'streamer');
        return n;
      }
      case 'shockcord': {
        const n = base('shockcord', true);
        readRadialPlacement(el, n, notes);
        readPackedSize(el, n);
        n['cordLength'] = recoveryLength(el, n, 'cordlength', 'cordLength');
        readSoftMaterial(el, n, 'line', 'lineDensity', 'lineMaterialName', notes);
        return n;
      }
      case 'masscomponent': {
        const n = base('masscomponent', true);
        n['mass'] = num(el, 'mass', 0.01, notes, MASS);
        readPackedSize(el, n);
        // Preserve-through: what KIND of mass this is (altimeter, payload…).
        // No mass/CG effect, but the desktop shows it and users set it there.
        const mct = text(el, ':scope > masscomponenttype');
        if (mct && mct !== 'masscomponent') n['massComponentType'] = mct;
        if (isDeploymentCharge(n)) {
          const leaf = el.querySelector(':scope > name');
          const mark = leaf && !leaf.children.length && readChargeFileMark(key => leaf.getAttribute(key));
          if (mark) chargeMarks.set(n.id!, mark);
        }
        readRadialPlacement(el, n, notes);
        return n;
      }
      case 'podset':
      case 'parallelstage':
      case 'boosterset': {
        // <boosterset> is the legacy alias for <parallelstage>. The nested
        // nose/body/fin chain imports via convertChildren (the caller recurses).
        const asmType: ComponentType = tag === 'podset' ? 'podset' : 'parallelstage';
        const n = base(asmType, true); // name + overrides + axialoffset/position
        n['instanceCount'] = int(el, 'instancecount', 2, notes);
        const radius = readAssemblyRadius(el, notes);
        if (radius) { n['radiusOffset'] = radius.value; n['radiusMethod'] = radius.method; }
        const angle = replayXml<{ value: number; method: string } | null>(el, ':scope > angleoffset', null, (raw, field) => {
          const value = parseDecimal(raw);
          return validClockDegrees(value) ? { value: angularRadians(value, field),
            method: (field.getAttribute('method') ?? 'relative').toLowerCase() === 'fixed' ? 'fixed' : 'relative' } : undefined;
        }, () => invalidNumberNote(el, 'angleoffset', notes, 'keeping the previous or default angle'));
        if (angle) {
          n['angleOffset'] = angle.value;
          if (asmType === 'parallelstage') n['angleMethod'] = angle.method;
        }
        if (asmType === 'parallelstage') {
          stageIds.set(el, n.id!);
          const nozzle = num(el, 'nozzleexitdiameter', NaN, notes, LENGTH, { valid: nonnegative });
          if (Number.isFinite(nozzle) && nozzle >= 0) n['nozzleExitDiameter'] = nozzle;
          // Same separation read as a booster <stage> — the chosen config's
          // block wins over the bare defaults.
          readSeparation(el, n, null, notes, units);
          captureSeparations(el, n);
        }
        return n;
      }
      default:
        return null;
    }
  };

  // Components nest at most MAX_NESTING levels below their stage; deeper
  // ones are left out, with a note (see MAX_NESTING; the .rkt importer caps
  // the same way).
  let tooDeep = false;
  const convertChildren = (parentEl: XmlElement, depth = 1): ComponentNode[] => {
    const out: ComponentNode[] = [];
    // N045: metadata lives on the tube, never in desktop's component list.
    if (parentEl.tagName === 'bodytube') {
      for (const child of parentEl.children) {
        if (child.tagName !== 'mmrsim-tube-holes') continue;
        for (const el of child.children) {
          if (el.tagName !== 'hole') continue;
          const comment = rawText(el, ':scope > comment', notes);
          const color = text(el, ':scope > color');
          out.push({ type: 'tubehole' as ComponentType, id: freshId(),
            name: text(el, ':scope > name') ?? 'Vent / marking hole',
            holeDiameter: num(el, 'diameter', 0.003, notes, LENGTH),
            holePosition: num(el, 'axialposition', 0.025, notes, LENGTH),
            angleOffset: radiansFromDegrees(num(el, 'angle', 0, notes, 'degrees', { valid: validClockDegrees })),
            holeCount: int(el, 'count', 1, notes),
            ...(comment ? { comment } : {}),
            ...(color ? { color } : {}),
          } as ComponentNode);
        }
      }
    }
    const wrap = parentEl.querySelector(':scope > subcomponents');
    if (!wrap) return out;
    if (depth > MAX_NESTING) {
      if (wrap.children.length > 0) tooDeep = true;
      return out;
    }
    for (const el of Array.from(wrap.children)) {
      const node = convertElement(el);
      if (node === null) {
        ignored.add(el.tagName);
        continue;
      }
      componentElements.push(el);
      if (isRecoveryDevice(node)) chargeRecoveryIds.set(el, node.id!);
      const kids = convertChildren(el, depth + 1);
      if (kids.length > 0) node.children = kids;
      out.push(node);
    }
    return out;
  };

  // EVERY stage imports (Release C) — each becomes a stage node carrying its
  // separation config (desktop writes defaults bare under <stage>).
  const components: ComponentNode[] = stages.map((stageEl, i) => {
    componentElements.push(stageEl);
    const stage: ComponentNode = {
      type: 'stage',
      id: freshId(),
      name: text(stageEl, ':scope > name') ?? (i === 0 ? 'Sustainer' : `Booster ${i}`),
    };
    stageIds.set(stageEl, stage.id!);
    const comment = rawText(stageEl, ':scope > comment', notes);
    if (comment) stage['comment'] = comment;
    // A stage carries mass/CG/Cd overrides like any other component. NOT via
    // base(), which would clobber the Sustainer/Booster name fallback above and
    // pull <material>/<finish> onto a stage that has neither.
    readOverrides(stageEl, stage, notes);
    // RASAero power-on base-drag input (metres) — every stage, incl. sustainer.
    const nozzle = num(stageEl, 'nozzleexitdiameter', NaN, notes, LENGTH, { valid: nonnegative });
    if (Number.isFinite(nozzle) && nozzle >= 0) stage['nozzleExitDiameter'] = nozzle;
    // Our own mark: this stage's mass/CG overrides still contain the weight of
    // the named motor (services/statedLaunchWeight.ts). Only meaningful beside
    // an override it can correct, so it is dropped when the stage carries
    // NEITHER — a bare mark corrects nothing and would only fire a notice.
    //
    // EITHER override, not the mass alone (2026-09-08, from review). The
    // importer marks a CG-only stage too, and the writer emits the element
    // whenever the mark is set, so gating the READ on `overrideMass` made the
    // reader discard what the writer had just written: a CG-only marked stage
    // round-tripped to a motor-inclusive LAUNCH CG with no mark, the next
    // motor's moment landed on top of one already in it, and the stability
    // margin counted the motor twice — silently, while the same tree in
    // session clears that CG with a note. Reader and writer now agree.
    // (readOverrides sets finite values only — `num` falls back on anything
    // else — so numOpt reads these exactly as the typeof test did.)
    readIncludedMotor(stageEl, stage, notes);
    const kids = convertChildren(stageEl);
    const readFigures = (el: XmlElement, target: ComponentNode) => {
      const raw = el.getAttribute(STATED_STAGE_ATTRIBUTE);
      if (!raw || raw.length > 4096) return;
      try {
        const data = JSON.parse(raw) as Record<string, unknown>;
        const figures = statedFiguresOf({ ...target, [STATED_STAGE_FIGURES]: data });
        if (!figures || figures.includesMotor || target[OVERRIDE_INCLUDES_MOTOR]
          || (['launchKg', 'massKg', 'launchCgM', 'cgM', 'mountId', 'loadedMountId'] as const)
            .some(key => Object.hasOwn(data, key) && figures[key] === undefined)
          || [figures.launchKg, figures.massKg].some(v => v !== undefined && (v < 0 || v > MAX_STATED_MASS_KG))
          || [figures.launchCgM, figures.cgM].some(v => v !== undefined && Math.abs(v) > MAX_DIMENSION_M)) return;
        for (const key of ['mountId', 'loadedMountId'] as const) {
          if (!figures[key]) continue;
          const id = importedMountIds.get(figures[key]);
          if (!id || !kids.some(kid => kid.id === id)) return;
          figures[key] = id;
        }
        const snapshot = captureStageMass({ ...target, [STATED_STAGE_FIGURES]: figures });
        if (snapshot.statedStageFigures) target[STATED_STAGE_FIGURES] = snapshot.statedStageFigures;
      } catch { /* Optional metadata cannot prevent the design from opening. */ }
    };
    const stageNameEl = stageEl.querySelector(':scope > name');
    if (stageNameEl) readFigures(stageNameEl, stage);
    // App extension: a COMPLETE snapshot per stage/configuration, so an
    // empty block clears bare overrides. Desktop keeps the bare active values.
    for (const c of configs) {
      const block = configBlocks(stageEl, 'stagemassconfiguration', c.id).at(-1);
      if (!block) continue;
      const value: ComponentNode = { type: 'stage' };
      readOverrides(block, value, notes);
      readIncludedMotor(block, value, notes);
      readFigures(block, value);
      const snapshot = captureStageMass(value, notes, units);
      (c.stageMassOverrides ??= {})[stage.id!] = snapshot;
      if (c.id === chosenConfigId) {
        const next = replaceStageMass(stage, snapshot);
        for (const key of Object.keys(stage)) delete stage[key];
        Object.assign(stage, next);
      }
    }
    if (i > 0) {
      // Keep bare defaults on the stage, separately from configuration blocks.
      readSeparation(stageEl, stage, null, notes, units);
      captureSeparations(stageEl, stage);
    }
    if (kids.length > 0) stage.children = kids;
    return stage;
  });
  if (components.every((s) => (s.children ?? []).length === 0)) {
    throw new Error('No supported components found in this design.');
  }
  if (ignored.size) {
    cautionNote(notes, 'I03.ignored-components', `Ignored unsupported components: ${noteFileNames(ignored)}. ${OMITTED_PARTS_CONSEQUENCE}`);
  }
  if (tooDeep) cautionNote(notes, 'I03.too-deep', TOO_DEEP_NESTING);
  const noteConfig = configs.find(cf => cf.id === chosenConfigId);
  const noteName = noteConfig ? configLabel(noteConfig) : null;
  const overrideNotes = [deployOverrideNote(deployOverrides, noteName, units?.altitude ?? opts?.distanceUnit)].filter((s): s is string => s !== null);
  // The deployment note lists only devices whose flown setting differs
  // (sameDeployment), so it is Caution whenever it exists (D7 I10). A stored
  // separation/ignition tuple that differs only in dormant fields needs no note
  // when neither setting deploys, separates or ignites.
  const overrideTiers = new Map<string, NoteTier>(overrideNotes.map(t => [t, 'caution']));
  const noteParameters = (nodes: ComponentNode[]) => {
    for (const node of nodes) {
      const separation = node.id ? noteConfig?.separations[node.id] : undefined;
      if (separation) {
        const own: SeparationTuple = {
          separationEvent: separationEventOf(String(node['separationEvent'] ?? 'ejection')) ?? 'ejection',
          separationDelay: nodeNum(node, 'separationDelay', 0), separationAltitude: nodeNum(node, 'separationAltitude', 200),
        };
        const differs = sparsify(flownSeparation(own), flownSeparation(separation)) !== undefined;
        if (differs || own.separationEvent !== 'never') {
          const t = flightParameterOverrideNote('separation', nameOr(node, 'Stage'), own, separation, noteName, units?.altitude ?? opts?.distanceUnit);
          overrideNotes.push(t);
          overrideTiers.set(t, differs ? 'caution' : 'information');
        }
      }
      const ignition = node.id ? noteConfig?.ignitions?.[node.id] : undefined;
      if (ignition) {
        const own = ignitionDefaults[node.id!]!;
        const withoutSourceStage = !hasIgnitionSourceStage({ components }, node.id!);
        if (!(knownUnlitIgnition(own.event, withoutSourceStage) && knownUnlitIgnition(ignition.event, withoutSourceStage))) {
          const t = flightParameterOverrideNote('ignition', nameOr(node, 'Motor mount'), own, ignition, noteName);
          overrideNotes.push(t);
          overrideTiers.set(t, ignitionOverrideFliesDifferently(own, ignition, withoutSourceStage,
            automaticIgnitionAtLaunch({ components }, node.id!)) ? 'caution' : 'information');
        }
      }
      noteParameters(node.children ?? []);
    }
  };
  noteParameters(components);
  for (const t of overrideNotes) flagNote(notes, { kind: 'I10.config-override', tier: overrideTiers.get(t) ?? 'caution', text: t });
  // Keep identity beside the prose: a resolved motor label can include a delay
  // or a disambiguated name (audit 2026-10-11, FC-4 fixup).
  const configLabelNotes = noteConfig && noteName
    ? overrideNotes.map(text => ({ text, configId: noteConfig.id, label: noteName })) : [];

  // Say when a dimension was INFERRED. The user opened an archived file and got
  // a number nobody typed; without this note the only clue that anything was
  // reconstructed is that the rocket happens to look right.
  const nameList = (names: string[]): string => {
    const uniq = [...new Set(names)].map(n => noteField(n));
    return uniq.length > 4
      ? `${uniq.slice(0, 4).join(', ')} and ${uniq.length - 4} more`
      : uniq.join(', ');
  };
  if (autoInferred.length > 0) {
    const k = autoInferred.length;
    const dias = [...new Set(autoInferred.map((a) => inferredDiameter(a.radius)))].join(' / ');
    notes.push(
      `${k} component${k === 1 ? '' : 's'} (${nameList(autoInferred.map((a) => a.name))}) `
      + 'had an automatic diameter with no value stored — how OpenRocket 15.03 and earlier '
      + `wrote one. ${k === 1 ? 'It was' : 'They were'} sized from the neighbouring component `
      + `the way OpenRocket does (${dias}); saving writes that number rather than “auto”. `
      + 'Worth a check against your build.');
  }
  if (autoReplaced.size > 0) {
    const sizes = [...autoReplaced].map(([diameter, names]) => {
      const counts = new Map<string, number>();
      for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
      const parts = [...counts].map(([name, count]) => `${noteField(name)}${count > 1 ? ` (${count} parts)` : ''}`);
      return `${diameter} for ${parts.join(', ')}`;
    });
    notes.push(`This OpenRocket 22.02 file stored manual diameters for some automatic parts. `
      + `The app used the neighbouring part or cavity to set ${sizes.join(' and ')}.`);
  }
  if (storedAssemblyRadii.size > 0) {
    const parts = [...storedAssemblyRadii].map(([diameter, names]) => `${diameter} for ${nameList(names)}`);
    flagNote(notes, { kind: 'I21.legacy-assembly-radius', tier: 'information',
      text: `The app kept the stored automatic diameters in assemblies with no in-line part to size them from (${parts.join(' and ')}).` });
  }
  if (resizedPacking.length > 0) {
    flagNote(notes, { kind: 'I21.legacy-packed-length', tier: 'information',
      text: `The packed length was adjusted for ${nameList(resizedPacking)} after its automatic diameter changed. Check the packing and balance before flying.` });
  }
  if (limitedPacking.length > 0) {
    flagNote(notes, { kind: 'I21.legacy-packed-length', tier: 'information',
      text: `The packing for ${nameList(limitedPacking)} reached the app's length limit after the automatic diameter changed. Check the packing and balance before flying.` });
  }
  if (autoUnresolved.length > 0) {
    // Group by the fallback each name ACTUALLY got. A centreline component
    // takes the desktop's own 25 mm SymmetricComponent.DEFAULT_RADIUS; a mass
    // object whose cavity cannot be found takes this reader's 5 mm (autoDim's
    // autoFallback; one in a cavity of NONE has its own note, below). Printing
    // one diameter for the whole list named a number the mass never got.
    const byFallback = new Map<number, string[]>();
    for (const a of autoUnresolved) {
      const names = byFallback.get(a.radius);
      if (names) names.push(a.name);
      else byFallback.set(a.radius, [a.name]);
    }
    // Only 25 mm is OpenRocket's own number. Crediting the 5 mm one to the
    // desktop too would just move the false claim to the other clause.
    const clauses = [...byFallback].map(([radius, names]) => {
      const mm = noticeQuantity('length', radius * 2, units);
      const verb = new Set(names).size === 1 ? 'uses' : 'use';
      return radius === DEFAULT_AUTO_RADIUS
        ? `${nameList(names)} ${verb} OpenRocket’s own ${mm} default`
        : `${nameList(names)} ${verb} a ${mm} default`;
    });
    // Count COMPONENTS, not entries: a transition with both radii automatic
    // and unresolvable pushes twice for the one component — while two tubes
    // that share OpenRocket's default "Body tube" name are still two, which
    // keying on the NAME collapsed into one (the common case: the desktop
    // default-names every tube "Body tube").
    const k = new Set(autoUnresolved.map((a) => a.el)).size;
    cautionNote(notes, 'I07.auto-diameter-default',
      `${k} component${k === 1 ? '' : 's'} had an automatic diameter and no neighbour to `
      + `take one from, so ${clauses.join('; ')}. `
      + `Set the diameter${k === 1 ? '' : 's'} before simulating.`);
  }
  if (autoNoCavity.length > 0) {
    // NOT "no neighbour to take one from" (board Tier 2, v0.148): these HAVE a
    // parent to size to, and it has no cavity — a solid tube, or a wall as
    // thick as its radius. MassObject.getAutoRadius takes the 0 as no answer
    // and keeps the device's own size, MassObject()'s 12.5 mm, as autoDim's
    // `noCavity` does.
    const byKept = new Map<number, string[]>();
    for (const a of autoNoCavity) {
      const names = byKept.get(a.radius);
      if (names) names.push(a.name);
      else byKept.set(a.radius, [a.name]);
    }
    const clauses = [...byKept].map(([radius, names]) =>
      `${nameList(names)} ${new Set(names).size === 1 ? 'keeps' : 'keep'} OpenRocket’s own ${noticeQuantity('length', radius * 2, units)}`);
    const k = new Set(autoNoCavity.map((a) => a.el)).size;
    cautionNote(notes, 'I07.auto-diameter-no-cavity',
      `${k} component${k === 1 ? '' : 's'} had an automatic diameter inside a part with no cavity to size `
      + `${k === 1 ? 'it' : 'them'} to (a solid part, or a wall as thick as the part’s radius), so, as desktop OR does, `
      + `${clauses.join('; ')}. Set the diameter${k === 1 ? '' : 's'} if that is not the size packed there.`);
  }

  // Honesty note for what this reader PRESERVES but the simulation does not
  // yet act on. Saying so beats a silent discrepancy — it changes mass, and
  // mass changes the stability the user is designing to. (There were two such
  // notes; the fillet one went when fillets were bridged, below.)
  const allNodes: ComponentNode[] = [];
  // Fin fillets used to be preserved but not bridged to the kernel, and this
  // reader said so in a note. As of the fillet bridge the epoxy is counted in
  // mass and CG like desktop's, so the note is gone rather than reworded — it
  // would now be false, and a false claim about mass costs more than silence.
  const collect = (ns: ComponentNode[]) => {
    for (const nd of ns) { allNodes.push(nd); collect(nd.children ?? []); }
  };
  collect(components);
  // Rail buttons and launch lugs stopped belonging in this note in v0.089:
  // their line instances are drawn, weighed and flown now. Anything else
  // instanced is still pass-through-only, and saying so is the difference
  // between a note and a lie.
  const instanced = allNodes.filter(
    (nd) => typeof nd['instanceCount'] === 'number' && (nd['instanceCount'] as number) > 1
      && nd.type !== 'parallelstage' && nd.type !== 'podset'
      && nd.type !== 'railbutton' && nd.type !== 'launchlug');
  if (instanced.length > 0) {
    cautionNote(notes, 'I06.instances',
      `${instanced.length} component${instanced.length === 1 ? '' : 's'} in this design `
        + `(${noteField([...new Set(instanced.map((nd) => nd.name ?? nd.type))].join(', '))}) `
        + (instanced.every(nd => nd.type === 'centeringring' || nd.type === 'bulkhead')
          ? 'repeat as multiple instances. The simulation uses every copy and its spacing; the drawing shows one. Check the physical placement before flying.'
          : 'repeat as multiple instances. The file keeps every instance, but the drawing and the simulation currently show one.'),
    );
  }

  // Desktop numbers axial stages and parallel boosters in tree preorder.
  // Keep node ids so deleting or reordering stages cannot move a flag to another stage.
  const numberedStages = [...stageIds.values()];
  for (const c of configs) {
    const flags: Record<string, boolean> = {};
    // Later duplicate declarations override only their stated stage flags (audit 2026-10-11, S1a-8).
    for (const configEl of configEls.filter((el) => el.getAttribute('configid') === c.id)) {
      for (const el of Array.from(configEl.querySelectorAll(':scope > stage'))) {
        const number = el.getAttribute('number') ?? '';
        if (!/^\d+$/.test(number)) continue;
        const id = numberedStages[Number(number)];
        if (id) flags[id] = /^true$/i.test(el.getAttribute('active') ?? '');
      }
    }
    if (Object.keys(flags).length > 0) c.stageActiveness = flags;
  }

  // Stage activeness (<stage active="false">) is not applied (Stage C) —
  // warn when the chosen configuration would actually ground a stage.
  const chosen = configs.find((c) => c.id === chosenConfigId);
  // Dec21:BX-7. A configuration can own a positive exit, explicit OFF or
  // automatic sizing. Absent blocks retain the legacy shared-stage behaviour.
  for (const [el, stageId] of stageIds) for (const c of configs) {
    const block = configBlocks(el, 'nozzleconfiguration', c.id).at(-1);
    if (!block) continue;
    const raw = block.children.length ? undefined : block.textContent?.trim();
    const value = raw === 'auto' || raw === 'automatic' ? null : boundedNozzleDiameter(parseDecimal(raw));
    if (raw !== 'auto' && raw !== 'automatic' && value === null) {
      invalidNumberNote(el, 'nozzleconfiguration', notes, 'keeping the stage nozzle setting');
      continue;
    }
    (c.nozzles ??= lookupTable({}))[stageId] = value;
  }
  if (chosen && Object.values(chosen.stageActiveness ?? {}).some(active => !active)) {
    cautionNote(notes, 'I06.stage-activeness',
      'This configuration deactivates one or more stages — stage activeness isn’t applied here, so all stages fly in the simulation.');
  }

  // Multi-config notes: the chosen configuration's values were applied by
  // the config-scoped reads above — say which one, and how to get another.
  if (configs.length > 1) {
    if (!configs.some(c => Object.keys(c.motors).length > 0)) {
      // Declared configs but no <motor> in any mount: the pick changed no
      // motors — claiming one was opened would send the user hunting for a
      // motor that isn't loaded (the mounts are all empty).
      notes.push(
        `File declares ${configs.length} flight configurations but carried no motors to import.`);
    } else {
      const chosen = configs.find((c) => c.id === chosenConfigId)!;
      // Names the configuration that actually loaded and where to change it.
      // This replaced a modal that asked the user to choose before showing
      // them anything — see App.tsx onOpenOrk. Says "the file's default"
      // explicitly, because that is the fact a desktop OpenRocket user is
      // checking for.
      // (This whole block is already inside `configs.length > 1`, so there is
      // no single-configuration case to branch on here.)
      const openedNote = `Opened “${configLabel(chosen)}”${chosen.isDefault ? ', the file’s default' : ''} `
        + `flight configuration (${configs.length} in the file). Switch between them `
        + `under Motors & Configuration → Flight configurations.`;
      notes.push(openedNote);
      configLabelNotes.push({ text: openedNote, configId: chosen.id, label: configLabel(chosen) });
    }
  }

  if (Array.from(autoRecoveryLengths.values()).includes('cordLength')) {
    // Read the sanitized core geometry without changing the existing preset/sanitize order.
    // No mass calculation or catalogue comparison has consumed an unresolved cord.
    const geometry = sanitizeTree({ name, components });
    const coreLength = rocketLength({ ...geometry, components: geometry.components.filter(stage =>
      !stage.id || chosen?.stageActiveness?.[stage.id] !== false) });
    const resolveCords = (nodes: ComponentNode[]): void => {
      for (const node of nodes) {
        if (autoRecoveryLengths.get(node.id ?? '') === 'cordLength') {
          node['cordLength'] = applyFieldLimit(fieldLimit('shockcord', 'cordLength')!, coreLength * 3);
        }
        resolveCords(node.children ?? []);
      }
    };
    resolveCords(components);
  }

  // In a file this app wrote, the links come back and the catalogue fills
  // nothing: a blank there is the user's own choice, not a gap, so a save and
  // reopen never changes a design (applyPresetLinks, `ownFile`). Our creator
  // stamp, read as the time-step clamp reads it (readLaunchConditions).
  for (const { node } of pendingLinks) {
    const fields = presetOverrideFields(node.type);
    if (fields.length) node[ORK_PRESET_IMPORT_STATE] = {
      ...Object.fromEntries(fields.map(key => [key, numOpt(node, key) !== undefined])),
      // Only this part's marked digest can carry desktop-blank proof across an app save.
      trustedBlanks: !ownFile || keptPresetLinks.has(node),
    };
  }
  applyPresetLinks(pendingLinks, opts?.presets, notes, {
    ownFile,
    orkRecovery: true,
  });
  // Clearing a catalogue-filled value must retire identity just like a file-carried one.
  for (const { node } of pendingLinks) {
    const imported = presetImportState(node);
    if (!imported) continue;
    for (const key of presetOverrideFields(node.type)) {
      imported[key] ||= numOpt(node, key) !== undefined;
    }
  }
  // Claude D8: parts and fillets share the receipt's five zero-density examples.
  for (const node of zeroDensityParts.slice(0, NOTE_NAME_LIMIT)) zeroBulkDensityNote(notes, nameOr(node, node.type), units, node.density);
  for (const name of zeroDensityFillets.slice(0, Math.max(0, NOTE_NAME_LIMIT - zeroDensityParts.length))) zeroBulkDensityNote(notes, name, units);
  const moreZeroDensity = zeroDensityParts.length + zeroDensityFillets.length - NOTE_NAME_LIMIT;
  if (moreZeroDensity > 0) zeroBulkDensityRemainder(notes, moreZeroDensity);
  const { simEls, simEl } = simulationForConfig(doc, chosenConfigId, notes);
  const simConfigId = simEl && simulationConfigId(simEl);
  const settingsConfig = simConfigId?.trim() ? simConfigId : undefined;
  if (simEl && chosenConfigId && (settingsConfig ? settingsConfig !== chosenConfigId : configById.size > 1)
      && simEl.querySelector(':scope > conditions')) {
    const simName = noteField(text(simEl, ':scope > name') || 'Unnamed simulation');
    const config = settingsConfig ? configById.get(settingsConfig) : undefined;
    const source = settingsConfig
      ? config ? ` for configuration “${configLabel(config)}”` : ' for a configuration the file no longer has'
      : ', which names no configuration';
    cautionNote(notes, 'I25.launch-source', `Launch settings came from simulation “${simName}”${source}. Check the site, weather and guide under Launch conditions on Motors & Configuration before flying this configuration.`);
  }
  const readLaunch = (sim: XmlElement | undefined, messages: string[]) => readLaunchConditions(
    sim, ownFile, messages, opts?.distanceUnit, units,
  );
  const chosenLaunch = readLaunch(simEl, notes);
  const launch = chosenLaunch?.launch;
  const chosenLaunchKey = launchKey(chosenLaunch, ownFile, simEl);
  const distinctOrkLaunch = simEls.some(sim => sim !== simEl && launchKey(readLaunch(sim, []), ownFile, sim) !== chosenLaunchKey);
  const launchForSite = chosenLaunch?.launchForSite;
  const siteOf = (sim: XmlElement) => {
    const conditions = sim.querySelector(':scope > conditions');
    return {
      latitudeDeg: conditions ? num(conditions, 'launchlatitude', NaN, notes) : NaN,
      longitudeDeg: conditions ? num(conditions, 'launchlongitude', NaN, notes) : NaN,
    };
  };
  const longitudeCheck = simEl ? checkFileLongitude(siteOf(simEl), simEls.filter((s) => s !== simEl).map(siteOf)) : undefined;
  if (longitudeCheck) notes.push(fileLongitudeNote(longitudeCheck, text(simEl!, ':scope > name') || 'Unnamed simulation', opts?.horizontalDistanceUnit ?? units.distance));

  // THE LIMITS TABLE, applied here where its notes still reach the import
  // banner (audit 2026-09-22): every count, dimension and enum string outside
  // schema.ts's limits is repaired and named, one note each — a <fincount> of
  // 70000, a lug <instancecount> of 20000, a negative fin height, an unknown
  // <airfoilsection>. normalizeTree runs the same pass again at every load
  // boundary (this path included, with nothing left to do).
  for (const t of outsideTreeEnums.values()) cautionNote(notes, 'I04.enum', t);
  const root = doc.documentElement;
  // Historical writers stamped only their name; .ork's version="1.10" is
  // the OpenRocket format, not the app version. Share links carry this XML too.
  const appFile = isAppCreator(root?.getAttribute('creator'));
  // The part limit (board row 84): refused here, before a motor is matched or the kernel builds anything.
  refuseTooManyParts(components);
  const provenance = readDesignProvenance(rocketEl, notes);
  const documentMaterials = readDocumentMaterials(root!, notes);
  const documentExpressions = readDocumentExpressions(root!, notes);
  let importedTree = recoverAssumedBores(sanitizeTree({ name, components, ...(provenance ? { provenance } : {}),
    ...(documentMaterials.length ? { documentMaterials } : {}),
    ...(documentExpressions.length ? { documentExpressions } : {}) }, notes, units),
  fromCdx1(configs));
  // With the mounts' own ignition settings, which the finished tree carries: a delay equal to them is in no configuration.
  if (appFile) for (const old of cdx1StagingNotes({ ...importedTree, ignitionDefaults }, configs, rocketEl.querySelector(':scope > name')?.getAttribute('mmrsim-staging') === 'separation')) {
    cautionNote(notes, 'I11.rasaero-staging', old);
  }
  const motorsInFile = [...motorExitEvidence.values()];
  const missing = motorsInFile.filter(m => !m.readable);
  // A file that states none needs no line: its motors fly with their published exits, as always.
  if (motorsInFile.some(m => m.stated)) {
    const readable = motorsInFile.length - missing.length;
    const all = [...new Set(missing.map(m => noteField(m.designation)))];
    const names = all.length > 6 ? `${all.slice(0, 5).join(', ')} and ${all.length - 5} other motors` : all.join(', ');
    flagNote(notes, { kind: 'I11.motor-nozzle-exits', tier: 'information',
      text: `${missing.length ? 'The app can read' : 'The design file states'} a nozzle exit for ${readable} of ${motorsInFile.length} motor entries across flight configurations.`
        + (names ? ` No readable exit for ${names}. The app tries their published exits. A firing motor without either exit leaves the stage total unknown, so the app uses no automatic exit for that stage until you enter one.` : '') });
  }
  if (chosen?.nozzles) importedTree = applyStageNozzles(importedTree, chosen.nozzles);
  // Desktop/current imports retain their placement origin through autosave.
  // A clean unknown file needs no XML stamp, but its checked state must follow
  // future edits. Legacy writer versions never establish a clean origin.
  const currentPlacement = !appFile || root?.getAttribute('mmrsim-placement') === 'current';
  const placedTree = currentPlacement || !legacyPositionCandidates(importedTree).length
    ? recordCurrentPlacement(importedTree)
    : checkLegacyPositions(importedTree, appFile, notes);

  // Lifting parts from a mass holder preserves their ids and preorder.
  // Leave that repair to the normal import step so it can report its caution.
  const linkedTree = chargeMarks.size ? restoreChargeFileLinks(placedTree, chargeMarks,
    componentElements, 'id', chargeRecoveryIds, notes) : placedTree;
  const tree: FlightTree = { ...preserveSimulationExtensions(linkedTree, rawExtensions, simEls, chosenConfigId, configs.length > 0, notes),
    ...(distinctOrkLaunch ? { distinctOrkLaunch: true } : {}),
    ...(Object.keys(ignitionDefaults).length ? { ignitionDefaults } : {}) };
  if (autoRecoveryLengths.size) {
    const resolved: string[] = [];
    const resolve = (nodes: ComponentNode[]): void => {
      for (const node of nodes) {
        const key = autoRecoveryLengths.get(node.id ?? '');
        if (key) {
          const length = nodeNum(node, key, 0.3);
          resolved.push(`“${noteField(nameOr(node, node.type))}”: ${key === 'lineLength' ? 'shroud-line' : 'shock-cord'} length ${noticeQuantity('length', length, units)}`);
        }
        resolve(node.children ?? []);
      }
    };
    resolve(tree.components);
    flagNote(notes, { kind: 'I07.auto-recovery-length', tier: 'information',
      text: `The file sets automatic recovery lengths (OpenRocket 26.11). The app uses fixed lengths now: ${resolved.join('; ')}. `
        + 'They will not follow later changes to the canopy or rocket. Saving .ork writes these numbers. '
        + (Array.from(autoRecoveryLengths.values()).includes('cordLength')
          ? "The cord uses three times the rocket's length (measured along the main body: side pods and parts that stick out past it are not counted). Its length and mass can differ from OpenRocket 26.11. Check it against your hardware."
          : '') });
  }
  const storedSimulations = readStoredSimulations(simEls, notes, appFile);
  const desktopPredictions = readDesktopPredictions(simEls, root?.getAttribute('creator'), notes);
  // Dry saves need a simulation to carry launch conditions, not a panel row.
  // Keep configurations owning extensions too, including the untagged fallback.
  const emptyDefault = isLoneEmptyConfig(configs, id => {
    const c = configs.find(c => c.id === id)!;
    return Object.keys(c.deployments).length > 0 || Object.keys(c.separations).length > 0
      || Object.keys(c.ignitions ?? {}).length > 0 || hasSimulationExtensions(tree, id)
      || storedSimulations.some(sim => sim.configId === id)
      || simEls.some(sim => simulationConfigId(sim, notes) === id && sim.querySelector(':scope > flightdata'));
  });
  // Keep the source lengths as note evidence after deciding which configurations to show.
  if (!emptyDefault && simEls.length > 1) {
    const simulationGuides = simEls.flatMap((sim, index) => {
      const conditions = sim.querySelector(':scope > conditions');
      const lengthM = conditions ? num(conditions, 'launchrodlength', NaN, []) : NaN;
      if (!Number.isFinite(lengthM) || lengthM < 0) return [];
      const name = statedGuideName(text(sim, ':scope > name') ?? '');
      return [{ configId: simulationConfigId(sim), guide: { simulation: index + 1, lengthM, ...(name ? { name } : {}) } }];
    });
    const firstGuide = simulationGuides[0]?.guide;
    if (firstGuide && simulationGuides.some(({ guide }) => !sameRktGuideLength(guide.lengthM, firstGuide.lengthM))) {
      const guidesByConfig = new Map<string, StatedGuide[]>();
      for (const { configId, guide } of simulationGuides) {
        if (!configId) continue;
        const guides = guidesByConfig.get(configId);
        if (!guides) guidesByConfig.set(configId, [guide]);
        else guides.push(guide);
      }
      for (const config of configs) {
        const guides = guidesByConfig.get(config.id);
        if (!guides || config.statedGuides) continue;
        const limited = limitStatedGuides(guides);
        config.statedGuides = limited.guides;
        if (limited.note) {
          (config.stageMassNotes ??= []).push(limited.note.text);
          (config.stageMassNoteKinds ??= []).push(limited.note.kind);
          if (config.id === chosenConfigId) flagNote(notes, limited.note);
        }
      }
    }
  }
  // Definitions stay document-local. Only an accepted, current open persists them.
  const exIds = readArchivedExMotors(rocketEl, notes);
  const savedExNotes = rawText(rocketEl, `:scope > ${EX_MOTOR_NOTES_TAG}`, notes);
  if (savedExNotes) {
    const lines = savedExNotes.split('\n');
    let size = 0;
    let shown = 0;
    for (const line of lines) {
      if (shown >= 64 || line.length > 65536) break;
      const safe = noteField(line);
      if (size + safe.length > 65536) break;
      notes.push(safe);
      size += safe.length;
      shown++;
    }
    if (shown < lines.length) notes.push(`…${lines.length - shown} more notes not shown`);
  }
  const remapped = new Set<OrkMotorRef>();
  const chargeEmbeddedMotor = embeddedMotorUseBudget(opts?.maxInflatedBytes);
  for (const [i, refs] of [motors, ...configs.map(c => c.motors)].entries()) {
    for (const ref of Object.values(refs)) {
      if (ref.exMotorId === undefined) continue;
      const definition = exIds.get(ref.exMotorId);
      // The working motors repeat one configuration, so they count only in a file without any: archiveExMotors counts the same uses.
      if (definition && (i > 0 || !configs.length)) chargeEmbeddedMotor(definition);
      if (remapped.has(ref)) continue;
      remapped.add(ref);
      if (definition) ref.exDefinition = definition;
      else ref.exMotorMissing = true;
    }
  }
  numberOwners.delete(notes);
  return {
    name, hasRocketName: !!fileRocketName?.trim(), tree, motors, newerFormat, configs: emptyDefault ? [] : configs,
    ...(overrideNotes.length ? { expand: true } : {}),
    ...(configLabelNotes.length ? { configLabelNotes } : {}),
    chosenConfigId: emptyDefault ? null : chosenConfigId,
    ...(exIds.size ? { embeddedExMotors: [...exIds.values()] } : {}),
    ...(storedSimulations.length ? { storedSimulations } : {}),
    ...(desktopPredictions.length ? { desktopPredictions } : {}),
    ignored: [...ignored], notes, noteTiers: noteFlags(notes), ...(launch ? { launch } : {}),
    ...(launchForSite ? { launchForSite } : {}),
    ...(measured ? { measured } : {}),
    ...(longitudeCheck ? { longitudeCheck } : {}),
  };
}

/**
 * Floor for a `<timestep>` read out of a foreign design file. A distinct NAME
 * from the engine default on purpose — "what a simulation flies when nothing
 * is set" and "how low import lets a foreign file drag the step" are two
 * decisions — but the same VALUE by definition: the clamp's whole meaning is
 * "raise the file's step to the default", the value 24.12's tooltip calls
 * "quite accurate" for its 4th-order method. If the two ever need to diverge,
 * break this alias deliberately, then re-read the clamp note below — it
 * quotes both.
 */
export const MIN_IMPORTED_TIME_STEP_S: number = DEFAULT_TIME_STEP_S;

/**
 * The `creator` attribute this app stamps on every .ork it writes. Read back on
 * import to tell OUR file (whose settings the user chose here, and was warned
 * about) from a foreign one (whose settings they have never seen).
 */
export const ORK_CREATOR = 'MMRocket Sim';

function isAppCreator(creator: string | null | undefined): boolean {
  return creator === ORK_CREATOR || creator === 'Online OpenRocket';
}

/**
 * A `<timestep>` arrives as a raw double parsed from XML, and a tool-written
 * or hand-edited file can carry float noise no one typed (0.037000000000000005
 * is one representable double below 0.05). Six significant digits round-trip
 * anything the desktop's spinner can produce and shed the noise, so a note
 * quotes the number the file's author meant, not the bits.
 */
export const fmtStepS = (s: number, against?: number): string => {
  const value = String(Number(s.toPrecision(6)));
  return against !== undefined && !noticeEqual(s, against) && value === String(Number(against.toPrecision(6)))
    ? `just ${s < against ? 'below' : 'above'} ${value}` : value;
};

export function oversizedTimeStepText(step: number): string {
  const value = fmtStepS(step, PANEL_TIME_STEP_CEILING_S);
  return value.startsWith('just ')
    ? `a time step just above the ${fmtStepS(PANEL_TIME_STEP_CEILING_S)} s maximum`
    : `a time step of ${value} s`;
}

export const ORK_PARTIAL_MOTOR_FLIGHT_NOTE = 'This .ork leaves out an app flight because its configuration also names a motor the app could not load. The motor reference is still saved.';

/**
 * The envelope an imported `<atmosphere>` is believed inside: EXACTLY the
 * bounds the Temperature and Station pressure fields enforce on a human —
 * since the audit of 2026-09-22 literally the same arrays
 * (`atmosphere.ts` PAD_TEMP_C_RANGE / PAD_PRESSURE_HPA_RANGE), which the
 * panel's fields, the RASAero reader and `kernelSimOptions` also read. Sharing
 * the bound is the point — a value this reader accepted but the panel refuses
 * could not be seen, checked or re-entered, which is the trap the
 * `<timestep>` floor below documents.
 */
const IMPORTED_TEMP_C_RANGE: readonly [number, number] = PAD_TEMP_C_RANGE;
const IMPORTED_PRESSURE_HPA_RANGE: readonly [number, number] = PAD_PRESSURE_HPA_RANGE;

/** Replay the old and new setters together, including desktop's intensity-preserving speed change. */
function readAverageWind(condEl: XmlElement, notes: string[], clampGusts: (sd: number) => number) {
  // PinkNoiseWindModel.getTurbulenceIntensity uses MathUtil.equals(value, 0).
  const desktopZero = (value: number) => Math.abs(value) < 5e-9;
  const fields = Array.from(condEl.children).flatMap(el => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'windaverage' || tag === 'winddirection' || tag === 'windturbulence') return [el];
    return tag === 'wind' && windBlockModel(el) === 'average'
      ? Array.from(el.children).filter(c => ['speed', 'direction', 'standarddeviation'].includes(c.tagName)) : [];
  });
  const wind = replayXml(condEl, fields, {
    speed: NaN, sd: NaN, from: Math.PI / 2, signedSpeed: NaN, hasAbsoluteDeviation: false,
  }, (raw, field, previous) => {
    const value = parseDecimal(raw);
    if (!Number.isFinite(value)) return undefined;
    switch (field.tagName.toLowerCase()) {
      case 'direction': case 'winddirection': return { ...previous, from: value };
      case 'standarddeviation': return { ...previous, hasAbsoluteDeviation: true, sd: value < 0 ? clampGusts(value) : value };
      case 'windturbulence': {
        const sd = value * (Number.isNaN(previous.speed) ? 0 : previous.speed);
        return Number.isFinite(sd) ? { ...previous, sd: sd < 0 ? clampGusts(sd) : sd } : undefined;
      }
      default: {
        const speed = Math.abs(value);
        const oldSpeed = Number.isNaN(previous.speed) ? 0 : previous.speed;
        let sd = previous.sd;
        if (speed !== oldSpeed && Number.isFinite(sd)) {
          const intensity = desktopZero(oldSpeed) ? desktopZero(sd) ? 0 : 1 : sd / oldSpeed;
          sd = intensity * speed;
          if (!Number.isFinite(sd)) return undefined;
        }
        return { ...previous, speed, sd, from: previous.from + (value < 0 ? Math.PI : 0), signedSpeed: value };
      }
    }
  }, field => invalidNumberNote(field.parentElement!, field.tagName, notes, 'keeping the previous wind settings'));
  // An intensity alone supplies no absolute gust setting to the Launch panel.
  if (Number.isNaN(wind.speed) && !wind.hasAbsoluteDeviation) wind.sd = NaN;
  return wind;
}

function windBlockModel(wind: XmlElement): 'average' | 'multilevel' | null {
  const model = wind.getAttribute('model');
  return model === 'average' || model === 'multilevel' ? model : null;
}

function multilevelWindBlock(cond: XmlElement | null | undefined): XmlElement | undefined {
  return Array.from(cond?.querySelectorAll(':scope > wind') ?? [])
    .filter(w => windBlockModel(w) === 'multilevel').pop();
}

/** Fly the selected desktop profile; retain below-pad levels for interpolation. */
function readWindProfile(cond: XmlElement, launch: Partial<LaunchConditions>, notes: string[], siteAltitudeM: number): number {
  const block = multilevelWindBlock(cond);
  const rows = Array.from(block?.querySelectorAll(':scope > windlevel') ?? []);
  // Bound retained launch data and kernel wind models (audit 2026-10-11, S1a-6).
  // Refuse the whole profile, never fly a truncated sounding.
  if (rows.length > 500) {
    cautionNote(notes, 'I25.wind-profile', 'The file’s wind profile exceeds 500 levels and was not used; its surface wind settings are used.');
    return NaN;
  }
  const offset = block?.getAttribute('altituderef')?.toLowerCase() === 'agl' ? 0 : siteAltitudeM;
  const levels = rows.map((row) => {
    const speed = parseDecimal(row.getAttribute('speed'));
    return { altitude: parseDecimal(row.getAttribute('altitude')) - offset,
      speed: Math.abs(speed), direction: parseDecimal(row.getAttribute('direction')) + (speed < 0 ? Math.PI : 0),
      standardDeviation: row.hasAttribute('standarddeviation') ? parseDecimal(row.getAttribute('standarddeviation')) : 0,
      relative: parseDecimal(row.getAttribute('mmrrelativedirection')),
      ratio: parseDecimal(row.getAttribute('mmrcalmspeedratio')),
      calmPad: parseDecimal(row.getAttribute('mmrcalmpadspeed')) };
  }).filter((l) => validWindLevels([l])).sort((a, b) => a.altitude - b.altitude)
    .filter((l, i, a) => i === 0 || l.altitude !== a[i - 1]!.altitude);
  if (levels.length !== rows.length) cautionNote(notes, 'I25.wind-levels', 'Invalid or duplicate wind levels were omitted from the file’s winds aloft.');
  if (!levels.length) {
    cautionNote(notes, 'I25.wind-profile', 'The file’s multilevel wind profile has no usable levels; its surface wind settings are used.');
    return NaN;
  }
  const { windAverage, windStdDev, direction: from } = profileSurface(levels);
  // These app-only ratios restore a profile after a zero surface edit. A
  // desktop speed edit takes priority; invalid metadata must not drop winds.
  const retained = isCalmWind(windAverage) && levels.every((l) => Number.isFinite(l.ratio) && l.ratio >= 0
    && Math.abs(l.speed - l.ratio * windAverage) <= 1e-9 * Math.max(l.speed, l.ratio * windAverage));
  // The same for a pad wind entered over a calm pad: only while every other level still has the speed it had then.
  const raised = !isCalmWind(windAverage) && levels.every((l, i) => Number.isFinite(l.calmPad) && l.calmPad >= 0
    && (isPadLevel(levels, i) || l.speed === l.calmPad));
  // App profiles retain their fixed compass frame, even when the lowest row
  // turns. A desktop edit to any bearing invalidates the retained frame.
  const appFrame = levels.every(l => Number.isFinite(l.relative)
    && Math.abs(relativeWindDirection(l.direction - Math.PI / 2 - l.relative)) < 1e-12);
  const referenceFrom = retained || appFrame ? Math.PI / 2 : from;
  launch.windLevels = levels.map((l) => {
    const direction = relativeWindDirection(l.direction - referenceFrom);
    // Our extra attribute avoids losing low bits when undoing the π/2
    // rotation. Desktop ignores it; edited absolute directions take priority.
    const exact = Number.isFinite(l.relative) && Math.abs(relativeWindDirection(l.relative - direction)) < 1e-12;
    return { altitude: l.altitude, speed: l.speed, direction: exact ? l.relative : direction,
      standardDeviation: l.standardDeviation, ...(retained ? { calmSpeedRatio: l.ratio } : {}), ...(raised ? { calmPadSpeed: l.calmPad } : {}) };
  });
  launch.windAverage = windAverage;
  launch.windStdDev = windStdDev;
  launch.windProfileSource = { kind: 'ork' };
  try {
    launch.windProfileSource = boundedWindProfileSource(JSON.parse(block?.getAttribute('mmrsource') ?? 'null')) ?? { kind: 'ork' };
  } catch { /* Desktop files have no app provenance. */ }
  // The rod and every level must use the same rotation, even at a calm pad.
  // NaN is reserved for an unusable profile; the inactive average block cannot
  // supply a bearing for a profile rotated in a different frame.
  return referenceFrom;
}

/** Keep only the provenance fields used by the app and bounded captions. */
export function boundedWindProfileSource(source: unknown): LaunchConditions['windProfileSource'] {
  if (!validWindProfileSource(source)) return undefined;
  if (source.kind === 'ork') return { kind: 'ork' };
  const { place, validUnix, surfaceFromDeg, method, retrievedAt, latitudeDeg, longitudeDeg } = source;
  return { kind: 'open-meteo', place: place.slice(0, 512), validUnix, surfaceFromDeg,
    ...(method === undefined ? {} : { method }),
    ...(retrievedAt === undefined ? {} : { retrievedAt: retrievedAt.slice(0, 64) }),
    ...(latitudeDeg === undefined ? {} : { latitudeDeg, longitudeDeg }) };
}

function simulationForConfig(doc: XmlDocument, chosenConfigId?: string | null, notes?: string[]) {
  // A .ork carries one <simulation> per flight configuration, and they are NOT
  // in configuration order. Taking the first one applied whichever site that
  // simulation was set up for — one real file's other five simulations declare
  // standard ISA at 3 m while its default declares a 24 °C Florida afternoon,
  // worth 1.15 % of apogee. Match the configuration actually being opened, and
  // keep the first as the fallback for files that name no configid.
  const block = Array.from(doc.documentElement.children).find(el => el.tagName === 'simulations');
  const simEls = block ? Array.from(block.children).filter(s => s.tagName === 'simulation') : [];
  if (simEls.length > MAX_ORK_SIMULATIONS) {
    throw new Error(`This .ork file declares ${simEls.length.toLocaleString('en-US')} simulations, past the ${MAX_ORK_SIMULATIONS.toLocaleString('en-US')} the app will open. Reduce the simulations in OpenRocket and save it again.`);
  }
  const forChosen = chosenConfigId
    ? simEls.find((s) => simulationConfigId(s, notes) === chosenConfigId)
    : undefined;
  const simEl = forChosen ?? simEls[0];
  return { simEls, simEl };
}

type SiteWind = Pick<Partial<LaunchConditions>, 'windLevels' | 'windAverage' | 'windStdDev' | 'launchRodAimDeg'>;

function unsupportedLaunchValue(root: XmlElement | null | undefined): string | undefined {
  if (!root) return undefined;
  const rows = [];
  const pending = [root];
  while (pending.length) {
    const field = pending.pop()!;
    const attributes = (field as XmlElement & { attributes?: ArrayLike<{ name: string; value: string }> }).attributes;
    const pairs = Array.from(attributes ?? [], attr => [attr.name, attr.value] as const).sort(([a], [b]) => a.localeCompare(b));
    const text = field.childNodes ? Array.from(field.childNodes).flatMap(child =>
      child.nodeType === 3 || child.nodeType === 4 ? [child.nodeValue?.trim() ?? ''] : []).filter(Boolean)
      : field.children.length ? [] : [field.textContent?.trim() ?? ''].filter(Boolean);
    rows.push([field.tagName, pairs, text, field.children.length]);
    for (let i = field.children.length - 1; i >= 0; i--) pending.push(field.children[i]!);
  }
  return JSON.stringify(rows);
}

function launchKey(conditions: ReturnType<typeof readLaunchConditions>, ownFile: boolean, sim?: XmlElement): string {
  const source = conditions?.source;
  return JSON.stringify({
    ...DEFAULT_CONDITIONS,
    longitudeDeg: KERNEL_DEFAULT_LONGITUDE_DEG,
    timeStepS: DEFAULT_TIME_STEP_S,
    maxFlightTimeS: DEFAULT_MAX_FLIGHT_TIME_S,
    geodeticMethod: ownFile ? 'spherical' : 'flat',
    launchGuideAllowance: true,
    windLevels: undefined,
    ...source,
    // At an unresolved site, identical level tables still use different origins.
    windAltitudeRef: conditions?.launchForSite ? 'msl' : undefined,
    windFrom: conditions?.windFrom ?? Math.PI / 2,
    rodDirection: conditions?.rodDirection,
    unsupported: conditions?.unsupported,
    landingDispersion: unsupportedLaunchValue(sim?.querySelector(':scope > landingdispersion')),
  });
}

function readLaunchConditions(
  simEl: XmlElement | undefined, ourOwnFile: boolean, notes: string[], altitudeUnit: string | undefined,
  units: UnitSelection,
) {
  const condEl = simEl?.querySelector(':scope > conditions');
  if (!condEl) return undefined;
  const launch: Partial<LaunchConditions> = {
    launchGuideAllowance: text(condEl, ':scope > launchguideallowance', notes) !== 'false',
  };
  const source: Partial<LaunchConditions> = {};
  const maxTime = num(condEl, 'maxtime', DEFAULT_MAX_FLIGHT_TIME_S, notes, 'seconds');
  source.maxFlightTimeS = maxTime;
  if (condEl.querySelector(':scope > maxtime')) launch.maxFlightTimeS = importLaunchValue(maxTime, MAX_FLIGHT_TIME_S_RANGE,
    { what: 'maximum flight time', field: 'Maximum flight time', show: (x, against) =>
      against !== undefined && !noticeEqual(x, against) && noticeNumber(x, 6) === noticeNumber(against, 6)
        ? `just ${x < against ? 'below' : 'above'} ${noticeNumber(against, 6)} s` : `${noticeNumber(x, 6)} s` }, notes);

  // Every launch value is believed only inside the bounds the panel enforces on
  // a typed one (audit 2026-09-22) — the rule `<atmosphere>` below has followed
  // since v0.105. kernelSimOptions passes a rod, wind, latitude or longitude
  // value as stored. The kernel holds a latitude to ±90° and a negative gust
  // deviation to 0 by itself (WorldCoordinate, PinkNoiseWindModel), but
  // nothing re-checks a rod angle or length, or a wind average (a negative one
  // flies reversed), so a file could fly an 80° rail or a negative rod length
  // that the panel would refuse to have typed. Clamped into the panel's range,
  // with a note quoting the file's own number.
  const m = (x: number, against?: number): string => noticeQuantity('altitude', x, altitudeUnit ?? units.altitude, { against });
  const deg = (x: number, against?: number): string => against !== undefined && !noticeEqual(x, against) && noticeNumber(x, 6) === noticeNumber(against, 6) ? `just ${x < against ? 'below' : 'above'} ${noticeNumber(against, 6)}°` : `${noticeNumber(x, 6)}°`;
  const ms = (x: number, against?: number): string => noticeQuantity('windspeed', x, units, { against });
  const rodLen = num(condEl, 'launchrodlength', NaN, notes);
  if (!Number.isNaN(rodLen)) {
    source.launchRodLengthM = rodLen;
    launch.launchRodLengthM = importLaunchValue(rodLen, ROD_LENGTH_M_RANGE,
      { what: 'launch rod length', field: 'Rod length', show: (x, against) => noticeQuantity('length', x, units, { against }) }, notes);
  }
  const rodAngle = num(condEl, 'launchrodangle', NaN, notes);
  if (!Number.isNaN(rodAngle)) {
    source.launchRodAngleDeg = rodAngle;
    launch.launchRodAngleDeg = importLaunchValue(rodAngle, ROD_ANGLE_DEG_RANGE,
      { what: 'launch rod angle', field: 'Rod angle', show: deg }, notes);
  }

  let windModel = 'average';
  for (const field of condEl.children) {
    const model = field.tagName === 'wind' ? windBlockModel(field)
      : field.tagName === 'windmodeltype' ? scalarText(condEl, [field], notes, windModel)?.trim().toLowerCase() : null;
    if (model === 'average' || model === 'multilevel') windModel = model;
  }
  const multilevel = windModel === 'multilevel';
  const clampGusts = (sd: number) => importLaunchValue(sd, WIND_MS_RANGE,
    { what: 'wind gust standard deviation', field: 'Wind gusts σ', show: ms }, notes);
  const { speed, sd, signedSpeed, from: averageFrom } = readAverageWind(condEl, notes, clampGusts);
  if (signedSpeed < 0) notes.push(`The file's average wind is ${ms(signedSpeed)}, which desktop OpenRocket flies as ${ms(speed)}; `
    + `it was imported as ${ms(speed)}.`);
  if (!Number.isNaN(speed)) launch.windAverage = speed;
  if (!Number.isNaN(sd)) {
    launch.windStdDev = clampGusts(sd);
  }

  const alt = num(condEl, 'launchaltitude', NaN, notes);
  if (!Number.isNaN(alt)) {
    source.launchAltitudeM = alt;
    launch.launchAltitudeM = importLaunchValue(alt, SITE_ALTITUDE_M_RANGE,
      { what: 'site altitude', field: 'Site altitude', show: m,
        showField: altitudeUnit === undefined ? undefined : (x) => deployAltitudeText(x, altitudeUnit) }, notes);
  }
  const profileFrom = multilevel ? readWindProfile(condEl, launch, notes, launch.launchAltitudeM ?? DEFAULT_CONDITIONS.launchAltitudeM) : NaN;
  let sourceWind = launch;
  let sourceProfileFrom = profileFrom;
  if (multilevel && Number.isFinite(alt) && alt !== launch.launchAltitudeM) {
    sourceWind = { windAverage: speed };
    sourceProfileFrom = readWindProfile(condEl, sourceWind, [], alt);
  }
  source.windAverage = (Number.isFinite(sourceWind.windAverage) ? sourceWind.windAverage : undefined) ?? DEFAULT_CONDITIONS.windAverage;
  source.windStdDev = (sourceWind.windLevels ? sourceWind.windStdDev : undefined) ?? (Number.isFinite(sd) ? sd : DEFAULT_CONDITIONS.windStdDev);
  source.windLevels = sourceWind.windLevels?.map(({ altitude, speed, direction, standardDeviation }) => ({
    altitude, speed, direction, standardDeviation,
  }));

  // ROD AIM (weather build, step 2): the rod's lean relative to the wind.
  // Desktop stores the rod's COMPASS direction and uses it only when
  // <launchintowind> is false; true — and ABSENT, which 24.12 reads as its
  // preference default (decision D7), as every 15.03/23.09 file is — points
  // the rod into the wind. The app uses pad wind (aim 0). Desktop OR 24.12's
  // SimulationOptions.getLaunchRodDirection passes the site altitude to its
  // two-argument wind lookup even for AGL levels. Units differ on disk:
  // the rod direction is DEGREES (the saver multiplies by 360/2π), the wind's
  // RADIANS. The app's wind always blows from the east, so what travels is the
  // rod's angle TO the wind, not either bearing.
  //
  // The reference is the one used to rotate the selected profile, including
  // its stable frame at a calm pad (`readWindProfile`), else the average wind
  // when there is no usable profile, as desktop's loader leaves
  // it (file order, the last direction stated, turned
  // round by a negative speed with none after it — weather spec A4's "from
  // the direction the file states" for every file desktop writes).
  //
  // ALWAYS written, like longitude: App merges an open's launch over the
  // panel's, so a file that left the key out would inherit the previous
  // design's aim. Measured on the local .ork files (2026-09-23): every
  // simulation opens at aim 0 but LEM-IV.ork's one MultiLevel simulation,
  // which opens at 173° (its rail leans downwind of the profile's ground
  // wind) on a vertical rod — so no local file's flight moves.
  const iw = text(condEl, ':scope > launchintowind', notes);
  const intoWind = iw === null || iw.trim().toLowerCase() === 'true';
  if (!ourOwnFile && intoWind && launch.launchRodAngleDeg && Number.isFinite(alt) && alt !== 0
    && launch.windLevels && multilevelWindBlock(condEl)?.getAttribute('altituderef')?.toLowerCase() === 'agl') {
    const pad = profileSurface(launch.windLevels);
    const desktop = profileSurface(launch.windLevels.map(level => ({ ...level, altitude: level.altitude - alt })));
    if (!isCalmWind(pad.windAverage) && !isCalmWind(desktop.windAverage)
      && Math.abs(relativeWindDirection(desktop.direction - pad.direction)) > 1e-9) {
      flagNote(notes, { kind: 'I25.agl-rod-aim', tier: 'information',
        text: 'The app points the tilted rod into the wind at the pad. With this AGL wind profile, desktop OR uses the wind at a different height, so the launch direction can differ.' });
    }
  }
  const windFrom = Number.isNaN(profileFrom) ? averageFrom : profileFrom;
  const rodDeg = intoWind ? undefined : num(condEl, 'launchroddirection', 90, notes, 'degrees');
  const aimFrom = (from: number) => {
    const aim = rodDeg === undefined ? 0 : canonicalRodAimDeg(rodDeg - degreesFromRadians(from));
    return Number.isFinite(aim) ? aim : 0;
  };
  launch.launchRodAimDeg = aimFrom(windFrom);
  const launchForSite = launch.windLevels && launch.launchAltitudeM === undefined
    && multilevelWindBlock(condEl)?.getAttribute('altituderef')?.toLowerCase() !== 'agl'
    ? (altitudeM: number): SiteWind | undefined => {
      const wind: Partial<LaunchConditions> = {};
      const from = readWindProfile(condEl, wind, [], altitudeM);
      if (!wind.windLevels) return undefined;
      return { windLevels: wind.windLevels, windAverage: wind.windAverage, windStdDev: wind.windStdDev,
        launchRodAimDeg: aimFrom(from) };
    } : undefined;

  const lat = num(condEl, 'launchlatitude', NaN, notes);
  if (!Number.isNaN(lat)) {
    source.latitudeDeg = lat;
    launch.latitudeDeg = importLaunchValue(lat, LATITUDE_DEG_RANGE,
      { what: 'launch latitude', field: 'Latitude', show: deg }, notes);
  }
  // ALWAYS written (weather build, step 3): App merges an open's launch over
  // the panel's (`{ ...prev, ...imported.launch }`), so a file with no
  // longitude that left the key out would inherit the PREVIOUS design's —
  // a Nevada pad surviving into a Florida file. Blank (null) is what a file
  // without one flies, the kernel's default.
  const lon = num(condEl, 'launchlongitude', NaN, notes);
  if (Number.isFinite(lon)) source.longitudeDeg = lon;
  launch.longitudeDeg = Number.isFinite(lon)
    ? importLaunchValue(lon, LONGITUDE_DEG_RANGE, { what: 'launch longitude', field: 'Longitude', show: deg }, notes)
    : null;
  if (!ourOwnFile && Math.abs(lat) > 0 && Math.abs(lat) <= Math.PI / 2) {
    if (Math.abs(lon) <= Math.PI) {
      cautionNote(notes, 'I25.site-radians', `The file's latitude ${deg(lat)} and longitude ${deg(lon)} look like they may be in radians (`
        + `${deg(degreesFromRadians(lat))}, ${deg(degreesFromRadians(lon))} if so). The app kept the stored coordinates as degrees. Check Latitude (°) and Longitude (°) under Launch conditions on Motors & Configuration because the site affects the flight calculation.`);
    } else {
      flagNote(notes, { kind: 'I25.site-radians', tier: 'information',
        text: `The file gives the launch latitude as ${noticeNumber(lat, 4)}°, close to the equator. Some programs store this angle in radians; that would be ${noticeNumber(degreesFromRadians(lat), 2)}°. If your site is not near the equator, correct Latitude (°) under Launch conditions on Motors & Configuration.`,
      });
    }
  }
  // THE DEFAULT READS AS BLANK (review of 2026-09-23). A blank Longitude
  // flies −80.6, and the writer states that; read back as a number, every
  // save and share link turned a blank into a TYPED −80.6 — the greyed
  // placeholder became "-80.6" in the box, and the weather review's "blank
  // (−80.6 flown)" read "−80.6°". The same repair <atmosphere blank="…">
  // gets below, marked the other way round: here the BLANK is the common case
  // and the typed default the rare one, and the unmarked −80.6 is also what
  // every file written before the field carries (the old writer's constant)
  // and what desktop writes as its own default — none of them a number
  // anybody typed. So −80.6 reads blank unless the element says
  // typed="true", which the writer adds only for a −80.6 typed into the box.
  // No flight moves either way: flownLongitudeDeg flies −80.6 and blank
  // identically, kernelSimOptions omits both, and conditionsKeyOf never hashes
  // longitude.
  if (launch.longitudeDeg === KERNEL_DEFAULT_LONGITUDE_DEG
    && !replayXml(condEl, ':scope > launchlongitude', false, (raw, field) =>
      Number.isFinite(parseDecimal(raw)) ? field.getAttribute('typed') === 'true' : undefined)) {
    launch.longitudeDeg = null;
  }

  const atmospheres = Array.from(condEl.querySelectorAll(':scope > atmosphere'));
  const atmEl = atmospheres.at(-1);
  let tK = NaN;
  let pPa = NaN;
  let temperatureBlank = false;
  let pressureBlank = false;
  let humidity = 0;
  let wasExtended = false;
  let site = DEFAULT_CONDITIONS.launchAltitudeM;
  let standardSite = site;
  const resetWeather = () => {
    tK = NaN;
    pPa = NaN;
    temperatureBlank = false;
    pressureBlank = false;
    humidity = 0;
    standardSite = site;
  };
  // Desktop processes setters on close. A changed altitude under ISA resets
  // the weather even between two blocks, while extended ISA keeps it.
  const weatherNotes = atmEl?.getAttribute('model') === 'extendedisa' ? notes : [];
  for (const block of atmospheres.length ? Array.from(condEl.children) : []) {
    if (block.tagName === 'launchaltitude') {
      const changedSite = num(condEl, 'launchaltitude', site, [], undefined, { fields: [block] });
      if (changedSite !== site) {
        site = changedSite;
        if (!wasExtended) resetWeather();
      }
    } else if (block.tagName === 'atmosphere') {
      const extended = block.getAttribute('model') === 'extendedisa';
      if (!extended && wasExtended) {
        resetWeather();
      } else {
        const temperature = num(block, 'basetemperature', NaN, weatherNotes);
        const pressure = num(block, 'basepressure', NaN, weatherNotes);
        const blank = block.getAttribute('blank');
        if (Number.isFinite(temperature)) {
          tK = temperature;
          temperatureBlank = blank === 'temperature';
        }
        if (Number.isFinite(pressure)) {
          pPa = pressure;
          pressureBlank = blank === 'pressure';
        }
        humidity = replayXml(block, ':scope > baserelativehumidity', humidity, raw => {
          const value = parseDecimal(raw);
          return value >= 0 && value <= 1 ? value : undefined;
        });
      }
      wasExtended = extended;
    }
  }
  if (standardSite !== site) {
    if (Number.isNaN(tK)) tK = isaTemperatureK(standardSite);
    if (Number.isNaN(pPa)) pPa = isaPressurePa(standardSite);
  }
  const unsupported: string[] = [];
  const unsupportedValues: Record<string, number | string | undefined> = {};
  if (wasExtended && humidity > 0) {
    unsupportedValues['humidity'] = humidity;
    unsupported.push('relative humidity (the app uses dry air, which can give a slightly lower apogee)');
  }
  const gravity = Array.from(condEl.querySelectorAll(':scope > gravity')).at(-1);
  if (gravity?.getAttribute('model') === 'constant') {
    unsupportedValues['gravity'] = unsupportedLaunchValue(gravity);
    unsupported.push('constant gravity (the app varies gravity with altitude and latitude)');
  }
  const stepper = text(condEl, ':scope > simulationsteppermethod', notes);
  if (stepper && stepper.toLowerCase() !== 'rk4') {
    unsupportedValues['stepper'] = stepper.toLowerCase();
    unsupported.push(`the “${noteField(stepper)}” stepper (the app uses RK4, which can give a different trajectory)`);
  }
  for (const [owner, tag, description] of [
    [condEl, 'draglookup', 'the drag table (the app calculates drag from the design)'],
    [condEl, 'stabilitylookup', 'the stability table (the app calculates stability from the design)'],
  ] as const) {
    const field = owner?.querySelector(`:scope > ${tag}`);
    if (!field) continue;
    unsupportedValues[tag] = unsupportedLaunchValue(field);
    unsupported.push(description);
  }
  if (simEl?.querySelector(':scope > landingdispersion')) unsupported.push('landing dispersion (the app does not calculate the spread of possible landing points)');
  if (unsupported.length) cautionNote(notes, 'I25.newer-launch-models',
    `The app did not use these settings from the file: ${unsupported.join('; ')}. Check the launch settings and flight results before flying.`);
  if (atmEl) {
    if (atmEl.getAttribute('model') !== 'extendedisa') {
      // ISA standard: null means "blank = standard" in LaunchConditions.
      launch.temperatureC = null;
      launch.pressureHPa = null;
      if (atmEl.getAttribute('model') !== 'isa') cautionNote(notes, 'I04.enum',
        `Unknown or missing atmospheric model “${noteField(atmEl.getAttribute('model') ?? '(missing)')}”: using ISA, as desktop OpenRocket does. The file's temperature and pressure were ignored; drag and flight height can differ from those weather values. Check Launch conditions before flying.`);
    } else {
      // A stated atmosphere is believed only inside the envelope the panel
      // enforces on a typed value. Outside it the number is a UNIT MISTAKE in
      // whatever wrote the file, not a launch site:
      //   • hPa written into this PASCAL-valued element
      //     (<basepressure>1013.25</basepressure>) is 1013 Pa — 1 % of
      //     sea-level density, where drag collapses and apogee would be
      //     overstated several times over.
      //   • Celsius written into the KELVIN-valued element
      //     (<basetemperature>20</basetemperature>) is 20 K, a speed of sound
      //     near 90 m/s, so a genuinely subsonic flight would be computed on
      //     transonic and supersonic drag.
      // This check is not what keeps either out of the flight. Since the audit
      // of 2026-09-22 kernelSimOptions (launchConditions.ts) reads the pad
      // through padAir, which flies a value outside the same envelope as blank
      // (orkFileHardening.test pins both mistakes). What this check adds is the
      // user's view of it: stored as read, the open's merge (importedLaunch)
      // would put the number in the panel's box while the flight flew the
      // site's standard day, and no note would say the file's figure was not
      // flown. So fall back to the standard atmosphere HERE and SAY SO — the
      // same shape the <timestep> clamp below uses, and the same refusal
      // `measuredNum` above makes for a non-positive weighed mass.
      const siteAltM = launch.launchAltitudeM;
      const isStandard = (value: number, standard: number) => Math.abs(value - standard) <= 1e-9 * Math.abs(standard);
      // A writer-marked blank may hold a standard value outside the editable range.
      const blankTemperature = temperatureBlank && siteAltM !== undefined && isStandard(tK, isaTemperatureK(siteAltM));
      const blankPressure = pressureBlank && siteAltM !== undefined && isStandard(pPa, isaPressurePa(siteAltM));
      const keptTemperature = !blankTemperature && noticeEqual(tK - 273.15,
        Math.min(IMPORTED_TEMP_C_RANGE[1], Math.max(IMPORTED_TEMP_C_RANGE[0], tK - 273.15)));
      const keptPressure = !blankPressure && noticeEqual(pPa / 100,
        Math.min(IMPORTED_PRESSURE_HPA_RANGE[1], Math.max(IMPORTED_PRESSURE_HPA_RANGE[0], pPa / 100)));
      if (!Number.isNaN(tK)) {
        const c = tK - 273.15;
        source.temperatureC = blankTemperature ? null : c;
        if (blankTemperature) {
          launch.temperatureC = null;
        } else if (keptTemperature) {
          launch.temperatureC = Math.min(IMPORTED_TEMP_C_RANGE[1], Math.max(IMPORTED_TEMP_C_RANGE[0], c));
        } else {
          launch.temperatureC = null;
          cautionNote(notes, 'I25.temperature',
            `The file's launch site states ${noticeNumber(tK, 6)} K — ${noticeComparison('temperature', tK, (c < IMPORTED_TEMP_C_RANGE[0] ? IMPORTED_TEMP_C_RANGE[0] : IMPORTED_TEMP_C_RANGE[1]) + 273.15, units)[0].startsWith('just ') ? 'just outside the supported range' : noticeQuantity('temperature', tK, units)} — outside the `
            + `${noticeQuantity('temperature', IMPORTED_TEMP_C_RANGE[0] + 273.15, units)} to ${noticeQuantity('temperature', IMPORTED_TEMP_C_RANGE[1] + 273.15, units)} the Temperature `
            + 'field accepts. That element uses kelvin. The app uses the standard temperature for the site altitude.'
            + (keptPressure ? " The file's pressure stays in use." : '')
            + ' Check Temperature under Launch conditions before flying.');
        }
      } else {
        // Not stated: the standard value of the site, never the one the previous design left in the panel.
        source.temperatureC = null;
        launch.temperatureC = null;
      }
      if (!Number.isNaN(pPa)) {
        const hPa = pPa / 100;
        source.pressureHPa = blankPressure ? null : hPa;
        if (blankPressure) {
          launch.pressureHPa = null;
        } else if (keptPressure) {
          launch.pressureHPa = Math.min(IMPORTED_PRESSURE_HPA_RANGE[1], Math.max(IMPORTED_PRESSURE_HPA_RANGE[0], hPa));
        } else {
          launch.pressureHPa = null;
          cautionNote(notes, 'I25.pressure',
            `The file's launch site states ${noticeNumber(pPa, 6)} Pa — ${noticeComparison('pressure', pPa, (hPa < IMPORTED_PRESSURE_HPA_RANGE[0] ? IMPORTED_PRESSURE_HPA_RANGE[0] : IMPORTED_PRESSURE_HPA_RANGE[1]) * 100, units)[0].startsWith('just ') ? 'just outside the supported range' : noticeQuantity('pressure', pPa, units)} — outside the `
            + `${noticeQuantity('pressure', IMPORTED_PRESSURE_HPA_RANGE[0] * 100, units)} to ${noticeQuantity('pressure', IMPORTED_PRESSURE_HPA_RANGE[1] * 100, units)} the `
            + 'Station pressure field accepts. That element uses pascals. The app uses the standard pressure for the site altitude.'
            + (keptTemperature ? " The file's temperature stays in use." : '')
            + ' Check Station pressure under Launch conditions before flying.');
        }
      } else {
        source.pressureHPa = null;
        launch.pressureHPa = null;
      }
      // A BLANK THIS APP WROTE (weather design review, 2026-09-22). The format
      // is both-or-ISA, so the writer states a blank temperature or pressure
      // as the standard value at the site altitude — padAir's, at full
      // precision — and names it in blank="temperature" or blank="pressure"
      // on <atmosphere>, an attribute desktop ignores (its conditions handler
      // reads only model=) and drops on its own save. Without this the app's
      // own round trip turned the user's blank into a typed number. Kept
      // blank, it flies the identical value (padAir fills a blank with exactly
      // that standard), so no flown number moves; it only stays blank in the
      // panel, following the site altitude if that is edited. The MARKER
      // decides, not the value (audit 2026-09-22 review): inferring a blank
      // from a value equal to the site's standard also blanked TYPED ones —
      // 1013.25 hPa beside 20 °C at sea level, which is desktop's own default
      // pressure too. The value is still checked, so a marker left beside a
      // hand-edited number cannot throw that number away; and only against
      // the file's own <launchaltitude> — without one, the panel's altitude
      // stays, and its standard is not the file's.
    }
  }

  let step = num(condEl, 'timestep', NaN, notes, 'seconds', { valid: v => v > 0 });
  if (Number.isFinite(step)) {
    source.timeStepS = step;
    // Snap serialization and arithmetic residue at each time-step boundary.
    for (const bound of [PANEL_TIME_STEP_FLOOR_S, MIN_IMPORTED_TIME_STEP_S, PANEL_TIME_STEP_CEILING_S]) {
      if (noticeEqual(step, bound)) step = bound;
    }
    // The file's step is a CEILING on an adaptive step, not the step itself —
    // the RK4 stepper already shortens it wherever the flight is changing fast,
    // and already lands exactly on the next queued event. Below OpenRocket's own
    // 0.05 s default it therefore buys almost nothing and costs a great deal.
    // Measured against a CONVERGED dt 0.002 reference on four designs with real
    // published thrust curves, 0.05 moves apogee by at most 0.004 % (0.06 m on a
    // 6.4 km flight), maxMach by 0.025 %, the optimum delay by 36 ms, and leaves
    // the warning set byte-identical — while 0.01 costs 3.7-6.0x the run time.
    // That file is one a beta tester reported as a 40-second flight, and the
    // 0.01 was never visible to him. Clamp, say so, and leave the launch panel's
    // Time step field to put it back for anyone who wants the file's exact
    // desktop numbers.
    //
    // EXCEPT in a file this app wrote. There the step is not something inherited
    // from a stranger's desktop preferences — it is a choice the user made in
    // the Time step field, after the panel told them what it costs. Clamping it
    // back on reopen would silently undo their own deliberate setting, and no
    // amount of notice text makes that acceptable: their design would not
    // survive a save-and-reopen, or a share link.
    //
    // Trusting our creator stamp is trusting the SETTING's provenance, not the
    // number next to it: a shared .ork is one hand-edit away from
    // <timestep>0.0001</timestep>, roughly 270x the cost of the default — the
    // frozen-tab failure v0.071 shipped to fix — behind a panel field that
    // displays it as "0" and refuses to take it back. So even our own files
    // keep the panel's hard floor: a step the field cannot show or re-enter
    // never reaches the engine.
    const floorS = ourOwnFile ? PANEL_TIME_STEP_FLOOR_S : MIN_IMPORTED_TIME_STEP_S;
    launch.timeStepS = Math.min(PANEL_TIME_STEP_CEILING_S, Math.max(step, floorS));
    if (step > PANEL_TIME_STEP_CEILING_S) {
      cautionNote(notes, 'I24.timestep',
        `This design's simulation asks for ${oversizedTimeStepText(step)}. The browser’s Time step is set to ${fmtStepS(PANEL_TIME_STEP_CEILING_S)} s, the field maximum.`);
    } else if (step < PANEL_TIME_STEP_FLOOR_S) {
      // Below the panel's floor there is no "set it back" — NumField refuses
      // anything under 0.01 — so a note promising restoration would promise
      // the impossible. Say what the file asked for and why it stops here.
      // Two floors can apply at once, and naming only one left the sentence
      // with an unexplained second number: a foreign file asking 0.005 is
      // below the panel's 0.01 AND lands on the 0.05 an imported design
      // starts at. Say which number came from where.
      if (fmtStepS(step, PANEL_TIME_STEP_FLOOR_S).startsWith('just ')) {
        cautionNote(notes, 'I24.timestep', `This design's simulation asks for a time step just below the ${fmtStepS(PANEL_TIME_STEP_FLOOR_S)} s minimum of the Time step field. The browser’s Time step is set to ${fmtStepS(floorS)} s instead. A finer step costs run time.`);
      } else cautionNote(notes, 'I24.timestep',
        `This design's simulation asks for a ${fmtStepS(step, PANEL_TIME_STEP_FLOOR_S)} s time step — below the `
        + `${fmtStepS(PANEL_TIME_STEP_FLOOR_S)} s minimum of the Time step field, which matches `
        + `desktop OpenRocket's own. The browser’s Time step is set to ${fmtStepS(floorS)} s instead`
        + (floorS === PANEL_TIME_STEP_FLOOR_S ? '' : ', the step an imported design starts at')
        + ': a finer step costs run time; choose it only when its accuracy matters for this design.');
    } else if (step < MIN_IMPORTED_TIME_STEP_S && !ourOwnFile) {
      if (fmtStepS(step, floorS).startsWith('just ')) {
        cautionNote(notes, 'I24.timestep', `This design's simulation asks for a time step just below the ${fmtStepS(floorS)} s import minimum. The browser’s Time step is set to that minimum. To choose a finer step, use Time step in the Launch panel. A finer step costs run time.`);
      } else cautionNote(notes, 'I24.timestep',
        `This design's simulation asks for a ${fmtStepS(step, floorS)} s time step. The browser’s Time step is set to `
        + `${MIN_IMPORTED_TIME_STEP_S} s instead, which — measured `
        + `against a converged reference on four designs — lands apogee within ${noticeQuantity('altitude', 0.06, units, { digits: 3, otherDigits: 3 })} on a ${noticeQuantity('altitude', 6400, units)} `
        + `flight and raises exactly the same warnings. You can set it back to ${fmtStepS(step, floorS)} s `
        + 'under Time step in the Launch panel; it will tell you what that costs.');
    }
  }

  // THE EARTH MODEL (board Tier 1 row 2, GS1): the file's own, in desktop's
  // spellings — the kernel flies all three. Until it did, this element was read
  // only for a note saying it was ignored, and EVERY file flew a spherical
  // Earth, Coriolis term and all.
  //
  // A file that names none is desktop's rule, not ours: its loader pre-sets
  // FLAT before it reads a <conditions> — "default loading settings (which may
  // differ from the new defaults)", SimulationConditionsHandler — and keeps it
  // for a value it cannot read, with a warning. So such a file flies a flat
  // Earth there, and now here, and the note says so: the app used to fly it on
  // a sphere without a word. Matched trimmed and in any case, where desktop
  // wants the exact lower-case name: "Spherical" in a file means spherical.
  //
  // A file THIS APP wrote is the exception, and a share link is one: every
  // export since v0.046 — the release that first wrote <conditions>, and the
  // first share links — states its method, so one without it was edited by
  // hand, and the only Earth any build of ours flew before this one is the
  // sphere. That is the session's rule (`flownGeodeticMethod`) reached the
  // only way a file can reach it.
  //
  // ALWAYS written when there are conditions, so an opened file never inherits
  // the previous design's model (`importedLaunch` drops it for a file with none).
  const gmText = text(condEl, ':scope > geodeticmethod', notes);
  const gm = gmText?.toLowerCase();
  if (gm === 'flat' || gm === 'spherical' || gm === 'wgs84') {
    launch.geodeticMethod = gm;
  } else {
    launch.geodeticMethod = ourOwnFile ? 'spherical' : 'flat';
    if (!ourOwnFile && !condEl.querySelector(':scope > geodeticmethod')) {
      notes.push('This design\'s simulation names no geodetic model, so it opens on Flat Earth, the model '
        + 'desktop OpenRocket gives such a file, which leaves out the Coriolis effect. To include it, '
        + 'choose Spherical Earth under Geodetic calculations in the Launch panel.');
    }
  }

  source.launchGuideAllowance = launch.launchGuideAllowance;
  source.geodeticMethod = launch.geodeticMethod;
  return { launch, source, unsupported: unsupported.length ? unsupportedValues : undefined,
    windFrom: relativeWindDirection(Number.isNaN(sourceProfileFrom) ? averageFrom : sourceProfileFrom),
    rodDirection: rodDeg === undefined ? undefined : canonicalRodAimDeg(rodDeg), launchForSite };
}

// ============================ EXPORT ============================

export interface OrkExportMotor {
  /** Installed ID for nozzle inheritance. The writer emits the archive's EX ID separately. */
  nozzleMotorId?: string;
  curveAsFiled?: true;
  statedNozzleExitM?: number;
  /** Canonical flight inputs from the resolved spec, for the fingerprint only. */
  fingerprintCurve?: string;
  /** Starting delay and solver constraint for Auto, for the fingerprint only. */
  fingerprintAuto?: string;
  exMotorId?: string;
  exMotorMissing?: true;
  /** Archive the loaded curve independently of subsequent library changes. */
  exMotorSpec?: MotorSpec;
  exDefinition?: ExMotor;
  /** Effective published EX exit, injected only for the design fingerprint. */
  fingerprintExExit?: number | null;
  /** Available delays captured in older sessions without the source definition. */
  exDelays?: string;
  designation: string;
  manufacturer?: string;
  /** Maker token from a confirmed .CDX1 engine reference. */
  cdx1SourceManufacturer?: string;
  cdx1SourceEngine?: string;
  /** Desktop <type> (single|reload|hybrid); omitted from the file when unknown. */
  type?: string;
  /** Desktop motor digest, carried from import — its silent-match tier. */
  digest?: string;
  diameter: number;
  length: number;
  delay: number;
  /** Kernel ignition-event name (automatic|launch|ejectioncharge|burnout|never). */
  ignitionEvent?: string;
  ignitionDelay?: number;
  /**
   * The weighed pad mass (kg) this motor was weighed with, carried on the
   * configuration's PRIMARY mount only (orkExportMotors.orkMotorSet gates it
   * there). NEVER emitted inside <motor>: the writer's rocket-level pass reads
   * it and emits one `<measuredpadmass configid>` per configuration, so the
   * desktop sees the same warn-and-skip it gives <measuredmass>, not an
   * unknown motor child.
   */
  padMassKg?: number;
  /** An unmatched reference's RockSim "every delay" (OrkMotorRef.rktEveryDelay): .rkt writes −1. */
  rktEveryDelay?: true;
  /** A file reference that was preserved without a loaded motor. Used only by the writer. */
  unresolvedReference?: true;
  /**
   * The motor is on Auto (optimal) delay (MotorMeta.autoDelay), which neither
   * format can hold. A .rkt writes RockSim's "every delay" (−1) for a motor
   * whose listing gives no numeric delay, which its reader loads on Auto again;
   * everywhere else the file carries `delay`.
   */
  autoDelay?: true;
  /**
   * The mount's fixed exported delay comes from a complete settled flight vector,
   * or its provisional field when no qualifying Auto delay exists.
   */
  autoDelayFrom?: 'flown' | 'provisional' | 'unlit';
}

export const ORK_MACH_ALT_LOSS = 'This copy leaves out the RASAero Mach-Alt table for Drag analysis. Reopen the original .CDX1 to use its table again.';

/**
 * The Save note for an Auto-delay mount written as a fixed delay — said,
 * because the file reopens flying that delay, not Auto's. null when there is
 * nothing to say (not on Auto).
 */
export function autoDelaySaveNote(m: OrkExportMotor, format: '.ork' | '.rkt', action: 'save' | 'share' | 'recovery' = 'save'): string | null {
  if (!m.autoDelay || !m.autoDelayFrom) return null;
  const has = `“${noteField(m.designation)}” is on Auto (optimal) delay, which a ${format} has no setting for`;
  if (m.autoDelayFrom === 'unlit') {
    const delay = Number.isFinite(m.delay) ? `at ${m.delay} s` : 'plugged (no ejection charge)';
    return `${has}. This mount does not ignite with the current loadout. The motor is saved ${delay} and reopens fixed at that.`;
  }
  const advice = action === 'share' ? 'Launch, then copy the share link again'
    : action === 'recovery' ? 'After reopening this backup in the app, select Auto, launch, then save'
      : 'Launch, then save';
  if (!Number.isFinite(m.delay)) return (m.autoDelayFrom === 'flown'
    ? `${has}: it is saved plugged (no ejection charge), as flown, and reopens fixed at that. `
    : `${has}, and no flight of the design as it stands says what Auto flies: it is saved provisionally plugged (no ejection charge) and reopens fixed at that. `)
    + `Recovery that depends on this motor's charge will not deploy; apogee or altitude electronics and other motors' charges keep their settings. `
    + `${advice}, to keep the delay Auto flies.`;
  return m.autoDelayFrom === 'flown'
    // flownAutoDelays uses the newest qualifying Auto flight of this design.
    ? `${has}: it is saved at ${m.delay} s, the delay it flies on Auto, and reopens fixed at that.`
    : `${has}, and no flight of the design as it stands says what Auto flies: it is saved at its provisional `
      + `${m.delay} s, and reopens fixed at that. ${advice}, to keep the delay Auto flies.`;
}

/** One flight configuration to write (Stage B) — the stable id from import. */
export interface OrkExportConfig {
  /** Fingerprint-only location of the mount carrying the weighed hardware. */
  fingerprintPadMass?: { kg: number; path: string };
  ignitions?: FlightOverrides['ignitions'];
  motorLoadoutRefusal?: string;
  statedGuides?: StatedGuide[];
  stageMassOverrides?: Record<string, StageMassOverride>;
  id: string;
  /** Preserved file flags keyed by stage node id, including parallel boosters. */
  stageActiveness?: Record<string, boolean>;
  /** Written as <name> only when non-null (desktop writes renamed configs only). */
  name: string | null;
  isDefault: boolean;
  /** This configuration's motors keyed by mount node id. */
  motors: Record<string, OrkExportMotor>;
  /**
   * This configuration's recovery-deployment overrides keyed by recovery-device
   * node id. Bare tags come from the defaults tree; active and inactive
   * configurations both write their own sparse entries (FC-2).
   */
  deployments?: Record<string, OrkDeployOverride>;
  /**
   * This configuration's stage separation, keyed by stage node id, as captured
   * at import. Missing entries inherit the bare stage defaults, exactly as
   * `deployments` does (FC-2).
   */
  separations?: Record<string, OrkSeparationOverride>;
  /**
   * This configuration's nozzle exit diameter per stage (metres), as SavedConfig
   * carries it. An `.ork` has one nozzle per stage, so it is only compared with
   * the written value to say what the file loses; it is never written.
   */
  nozzles?: Record<string, number | null>;
}

export interface OrkTreeExportInput {
  /** Presentation only: a motor was omitted from the written archive. */
  onOmittedMotor?: () => void;
  workingOverrides?: FlightOverrides;
  /** Include flight inputs the ordinary .ork format cannot round-trip. Only for hashing. */
  forFingerprint?: boolean;
  /** Include desktop OR compatibility notes for the Save .ork action. */
  forSavedFile?: boolean;
  /** Crash recovery and flight-data bundles can carry settings from a design with no parts. */
  allowEmptyRecovery?: boolean;
  /** A bundle without coordinates omits opaque simulation and document data. */
  omitOpaqueData?: boolean;
  /** Preserve the current v1 /describe fragment bytes. */
  legacyAngleText?: boolean;
  exLibrary?: () => readonly ExMotor[];
  /**
   * Headless only: the source of every `<id>` and of a minted configuration's
   * id. Absent (App's saves and share links): a fresh random UUID each, as
   * always. The describe projection passes a counter so the same upload
   * writes the same bytes.
   */
  newId?: () => string;
  name: string;
  tree: FlightTree;
  /** Save notices, displayed by the caller only after a successful write. */
  notes?: string[];
  /**
   * Motors keyed by mount node id (Release C: one per mount). A legacy single
   * `motor` + `mountId` pair merged into this map was passed by no production
   * caller and went (audit 2026-09-22, Dead code row 575).
   */
  motors?: Record<string, OrkExportMotor>;
  /** Launch-site conditions — written as one <simulation> when present. */
  launch?: LaunchConditions;
  /**
   * Stage B multi-config save. Absent/empty keeps the classic single
   * minted-config output. When supplied, every configuration is written with
   * its stable id; the ACTIVE one's motors come from `motors` (the live
   * working set — in-app edits persist into it), the rest from their own map.
   */
  configs?: OrkExportConfig[];
  /** Which config the working set (`motors`) came from; null = none/custom. */
  activeConfigId?: string | null;
  /**
   * The user's weighed mass and balance point (SI, airframe only — motor
   * out). Each is written only when set, so a design that never used the box
   * produces exactly the file it did before. The weighed PAD mass (motor in)
   * is not here: it travels on `OrkExportMotor.padMassKg` of each
   * configuration's primary motor and is written per configuration.
   */
  measured?: MeasuredFigures;
  /**
   * Computed flight results to write into each configuration's
   * `<simulation>`, keyed by configid. Absent or empty produces exactly the
   * file this exporter produced before — every simulation `notsimulated`.
   *
   * The CALLER owns the guard. Only supply an entry for a configuration whose
   * design, motors and conditions are unchanged since the run that produced
   * it; a stale entry here becomes a stale number in the desktop's simulation
   * table with nothing on screen saying so, which is the failure mode this
   * whole feature was nearly not built to avoid.
   */
  flightData?: Record<string, OrkExportFlightData>;
  /**
   * Results for the DEFAULT simulation, used when the keyed map has nothing
   * for it. A design built in the app carries no flight configurations, so the
   * writer mints one with a fresh id on every export — there is no stable key
   * for the caller to use, and without this the results could only ever travel
   * for designs opened from a file that already had configurations.
   */
  flightDataDefault?: OrkExportFlightData;
}

/**
 * The ten summary values desktop OpenRocket stores in `<flightdata>`, in pure
 * SI, matching `FlightData`'s summary constructor. Every one is optional
 * exactly as it is in the desktop's own writer, which appends each attribute
 * only when it is not NaN — and the desktop's reader defaults each to NaN and
 * swallows a bad parse, so a partial block is a first-class shape rather than
 * a damaged one.
 *
 * No `<databranch>`: run history stores summaries, not series, so there are no
 * per-timestep points to write. Desktop handles that case explicitly — a
 * branch-less `<flightdata>` builds a summary-only `FlightData`, fills every
 * column of the simulation table, and correctly refuses to plot.
 */
export interface OrkExportFlightData extends AeroProvenance {
  /** App-only warning payload, including SI quantities when recorded. */
  simWarnings?: EngineWarning[];
  /** Identity of the app run that supplied this summary. */
  runId?: string;
  /** Historical file summary; no assertion that it matches today's design. */
  importedSummary?: boolean;
  maxAltitude?: number | null;
  maxVelocity?: number | null;
  maxAcceleration?: number | null;
  maxMach?: number | null;
  timeToApogee?: number | null;
  flightTime?: number | null;
  groundHitVelocity?: number | null;
  launchRodVelocity?: number | null;
  deploymentVelocity?: number | null;
  /** App-only first-opening airspeed. Presence identifies the desktop speed basis too. */
  firstOpeningAirspeed?: number | null;
  /** Historical app scalar, whose measurement basis was not stored. */
  storedDeploymentSpeed?: number;
  /** Keeps a desktop summary's basis when this app writes it back. */
  desktopDeploymentSpeed?: true;
  /** App-only delay from the primary motor's burnout. Null declares the desktop field's basis when this value is unknown. */
  primaryMountOptimumDelay?: number | null;
  optimumDelay?: number | null;
}

/** Attribute name on disk → field, in the desktop writer's own order. */
const FLIGHTDATA_ATTRS: [string, Exclude<keyof OrkExportFlightData, keyof AeroProvenance | 'runId' | 'importedSummary' | 'simWarnings' | 'firstOpeningAirspeed' | 'storedDeploymentSpeed' | 'desktopDeploymentSpeed' | 'primaryMountOptimumDelay'>][] = [
  ['maxaltitude', 'maxAltitude'],
  ['maxvelocity', 'maxVelocity'],
  ['maxacceleration', 'maxAcceleration'],
  ['maxmach', 'maxMach'],
  ['timetoapogee', 'timeToApogee'],
  ['flighttime', 'flightTime'],
  ['groundhitvelocity', 'groundHitVelocity'],
  ['launchrodvelocity', 'launchRodVelocity'],
  ['deploymentvelocity', 'deploymentVelocity'],
  ['optimumdelay', 'optimumDelay'],
];

export interface DesktopStoredPrediction {
  name: string;
  configId: string | null;
  status?: string;
  /** Creator's desktop version, not the .ork format version. */
  sourceVersion?: string;
  data: Omit<OrkExportFlightData, keyof AeroProvenance | 'runId' | 'importedSummary' | 'simWarnings' | 'firstOpeningAirspeed' | 'storedDeploymentSpeed' | 'desktopDeploymentSpeed'>;
}

export function validDesktopPrediction(value: unknown): value is DesktopStoredPrediction {
  const p = value as Partial<DesktopStoredPrediction> | null | undefined;
  const data = p?.data;
  return p != null && typeof p === 'object' && !Array.isArray(p)
    && typeof p.name === 'string' && (p.configId === null || validConfigId(p.configId))
    && (p.status === undefined || typeof p.status === 'string')
    && (p.sourceVersion === undefined || typeof p.sourceVersion === 'string')
    && data !== null && typeof data === 'object' && !Array.isArray(data)
    && FLIGHTDATA_ATTRS.every(([, key]) => data[key] === undefined || Number.isFinite(data[key]))
    && FLIGHTDATA_ATTRS.some(([, key]) => Number.isFinite(data[key]));
}

/** Tier 3 stored predictions: no provenance stamps or simulation inputs. */
function readDesktopPredictions(simEls: XmlElement[], creator: string | null | undefined, notes: string[]): DesktopStoredPrediction[] {
  const desktop = creator?.trim().match(/^OpenRocket(?:\s+(.+))?$/);
  if (creator && !desktop) return [];
  return simEls.flatMap((sim): DesktopStoredPrediction[] => {
    // Even an unrecognised app tag must not become a desktop result.
    if (sim.querySelector(':scope > aeromodel')) return [];
    const status = sim.getAttribute('status')?.trim();
    // W3-IMPORT: external data was imported into desktop, not computed there.
    if (status === 'external') return [];
    const summary = sim.querySelector(':scope > flightdata');
    if (!summary) return [];
    const data: DesktopStoredPrediction['data'] = {};
    for (const [attr, key] of FLIGHTDATA_ATTRS) {
      const value = parseDecimal(summary.getAttribute(attr));
      if (Number.isFinite(value)) data[key] = value;
    }
    if (!Object.keys(data).length) return [];
    return [{ name: text(sim, ':scope > name', notes) ?? '', configId: simulationConfigId(sim, notes),
      ...(status ? { status } : {}), ...(desktop?.[1] ? { sourceVersion: desktop[1] } : {}), data }];
  });
}

export interface OrkStoredSimulation {
  name: string;
  configId: string | null;
  /**
   * The `<simulation status>` attribute as written, absent when the file has
   * none. The exporter writes `uptodate` only for an app flight that
   * flightDataForExport proved still describes that configuration's motors
   * (describedMotors); a preserved imported summary, an inactive-stage
   * configuration or a simulation with extensions is `outdated`. So only
   * `uptodate` lets an unnamed configuration's motor-derived label name the
   * motors this flight flew (RES-1d).
   */
  status?: string;
  data: OrkExportFlightData;
}

/** Untagged files keep their existing behaviour; unknown extensions are ignored. */
function readStoredSimulations(simEls: XmlElement[], notes: string[], appFile: boolean): OrkStoredSimulation[] {
  const stored: OrkStoredSimulation[] = [];
  let repairedRunId = false;
  const warningBlocks = simEls.map(sim => Array.from(sim.querySelectorAll(':scope > simwarnings'))
    .filter(field => field.getAttribute('version') === '1'));
  let remainingWarningLists = warningBlocks.filter(fields => fields.length > 0).length;
  let warningCharactersLeft = MAX_DOCUMENT_WARNING_CHARACTERS;
  for (const [i, sim] of simEls.entries()) {
    const warningFields = warningBlocks[i]!;
    if (warningFields.length) remainingWarningLists--;
    const warningRoom = warningDocumentRoom(warningCharactersLeft, remainingWarningLists);
    const model = replayXml<{ field: XmlElement; value: OrkExportFlightData['aeroModel'] } | null>(sim, ':scope > aeromodel', null,
      (raw, field) => isAeroModel(raw.trim()) ? { field, value: raw.trim() as OrkExportFlightData['aeroModel'] } : undefined,
      () => invalidNumberNote(sim, 'aeromodel', notes));
    const tag = model?.field;
    const aeroModel = model?.value;
    const summary = sim.querySelector(':scope > flightdata');
    if (!isAeroModel(aeroModel) || !tag) continue;
    const data: OrkExportFlightData = { aeroModel };
    const runId = tag.getAttribute('runid');
    const primaryDelay = tag.getAttribute('primarymountoptimumdelay');
    if (primaryDelay !== null) {
      const delay = parseDecimal(primaryDelay);
      data.primaryMountOptimumDelay = Number.isFinite(delay) ? delay : null;
    }
    const opening = tag.getAttribute('firstopeningairspeed');
    if (opening !== null) {
      const speed = parseDecimal(opening);
      data.firstOpeningAirspeed = Number.isFinite(speed) && nonnegative(speed) ? speed : null;
    }
    for (const [attr, key] of FLIGHTDATA_ATTRS) {
      const value = parseDecimal(summary?.getAttribute(attr));
      if (Number.isFinite(value)) data[key] = value;
    }
    const legacySpeed = parseDecimal(tag.getAttribute('storeddeploymentspeed'));
    if (opening === null) {
      if (Number.isFinite(legacySpeed)) data.storedDeploymentSpeed = legacySpeed;
      if (data.deploymentVelocity != null) {
        if (!appFile || tag.getAttribute('deploymentbasis') === 'last-ground-speed') {
          if (data.storedDeploymentSpeed === undefined) data.desktopDeploymentSpeed = true;
        } else {
          data.storedDeploymentSpeed ??= data.deploymentVelocity;
          delete data.deploymentVelocity;
        }
      }
    }
    if (!hasSummaryData(data)) continue;
    if (runId) {
      data.runId = boundedOrkRunId(runId);
      repairedRunId ||= data.runId !== runId;
    }
    // "Warnings unavailable" must not read as "no warnings" (D7 §5, I28): the
    // note names the run, and says what its empty report does NOT mean.
    const simName = text(sim, ':scope > name', notes);
    const unreadable = `Saved simulation warnings${simName ? ` for “${noteField(simName)}”` : ''} could not all be read.`;
    const missingEvidence = 'This does not mean the flight had no warnings.';
    let unreadableWarnings = false;
    // Future extension versions are opaque, as before; only v1 is our setter.
    const warnings = replayXml<{ parsed: unknown[]; characters: number } | null>(sim, warningFields, null, raw => {
      try {
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) && (parsed.length === 0 || parsed.some(w => readableWarning(w) || hasStopKey(w)))
          ? { parsed, characters: raw.length } : undefined;
      } catch { return undefined; }
    }, (_field, previous) => {
      unreadableWarnings = true;
      cautionNote(notes, 'I28.stored-warnings', `${unreadable} ${previous ? 'The previous readable warnings were kept.' : 'No warnings could be read.'} ${missingEvidence}`);
    });
    if (!warnings && unreadableWarnings) {
      data.simWarnings = storedWarnings([null] as unknown as EngineWarning[]);
      warningCharactersLeft -= JSON.stringify(data.simWarnings).length;
    }
    if (warnings) {
      try {
        const parsed = warnings.parsed;
        // Keep readable evidence with an unavailable marker for damaged entries.
        // Optional new fields survive; the display validates them before use.
        const documentLimit = parsed.length > 0 && warnings.characters > warningRoom;
        if (!documentLimit && validStoredWarnings(parsed)) {
          data.simWarnings = storedWarnings(parsed);
        } else {
          // A too-wide warning never reaches matching. Keep a bounded, explicit
          // unavailable record, including readable stop/HIGH evidence.
          data.simWarnings = documentLimit ? compactStoredWarnings(parsed, warningRoom) : restoredWarnings(parsed as EngineWarning[]);
          const kept = data.simWarnings?.filter(w => w.key !== 'StoredWarningsUnavailable') ?? [];
          const oversized = !boundedWarningEvidence(parsed);
          const readable = parsed.some(w => readableWarning(w) && w.key !== 'StoredWarningsUnavailable');
          const stopLeft = kept.some(stopWithoutDetails) ? 'The stop signal was kept without its original details.' : '';
          const retained = [
            !kept.length ? readable ? 'No warning details were kept.' : 'No warnings could be read.'
              : documentLimit ? 'Only stop and high-priority warnings were kept, as space allowed.'
              : oversized ? 'Only stop and high-priority warnings were kept, without oversized details.'
              : kept.every(stopWithoutDetails) ? '' : 'The readable warnings were kept.',
            stopLeft].filter(Boolean).join(' ');
          cautionNote(notes, 'I28.stored-warnings',
            `${unreadable} ${retained} ${documentLimit ? documentWarningLimitNote + ' ' : ''}${oversized ? storedWarningLimitNote + ' ' : ''}${missingEvidence}`);
        }
        const retainedCharacters = !documentLimit && parsed.length > 0 && data.simWarnings === parsed ? warnings.characters
          : JSON.stringify(data.simWarnings ?? []).length;
        warningCharactersLeft = Math.max(0, warningCharactersLeft - retainedCharacters);
      } catch {
        data.simWarnings = storedWarnings([null] as unknown as EngineWarning[]);
        cautionNote(notes, 'I28.stored-warnings', `${unreadable} No warnings could be read. ${missingEvidence}`);
      }
    }
    const kbf = tag.getAttribute('kbf');
    if (kbf === 'true' || kbf === 'false') data.rogersKbf = kbf === 'true';
    const band = tag.getAttribute('band')?.trim().split(/\s+/).map((v) => parseDecimal(v));
    if (aeroModel === 'hybrid' && validHybridBand(band)) data.hybridBand = band;
    const status = sim.getAttribute('status')?.trim();
    stored.push({ name: text(sim, ':scope > name', notes) ?? '',
      configId: simulationConfigId(sim, notes), ...(status ? { status } : {}), data });
  }
  if (repairedRunId) cautionNote(notes, 'I28.stored-runs', 'Oversized saved simulation run IDs were replaced with shorter local IDs. The flight summaries were kept.');
  return stored;
}

/**
 * The `<flightdata .../>` attribute string, or null when there is nothing
 * worth writing. Non-finite values are skipped individually, exactly as the
 * desktop's saver skips NaN — and a block with NO attributes is never
 * emitted, because the desktop would still build an all-NaN FlightData from
 * it and mark the simulation "loaded" with nine blank columns.
 */
export function flightDataAttrs(fd: OrkExportFlightData | undefined): string | null {
  if (!fd) return null;
  const parts: string[] = [];
  for (const [attr, key] of FLIGHTDATA_ATTRS) {
    const v = fd[key];
    if (typeof v === 'number' && Number.isFinite(v)) parts.push(`${attr}="${v}"`);
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

const hasSummaryData = (fd: OrkExportFlightData | undefined): boolean =>
  Boolean(flightDataAttrs(fd)) || Number.isFinite(fd?.storedDeploymentSpeed)
  || Number.isFinite(fd?.firstOpeningAirspeed) || Number.isFinite(fd?.primaryMountOptimumDelay);

/** A typed exit follows the same motor, or carries forward from a motorless stage. */
function writtenNozzleMotorIdentity(motor: OrkExportMotor): readonly string[] {
  if (motor.nozzleMotorId) return ['id', motor.nozzleMotorId];
  // Older EX records without a recorded identity share a placeholder in the writer.
  if (motor.exMotorId === 'ex:snapshot') return ['file', motor.designation, motor.manufacturer ?? '', motor.exMotorId];
  if (motor.exMotorId) return ['id', motor.exMotorId];
  const diameterMm = motor.diameter > 0 ? motor.diameter * 1000 : undefined;
  const lengthMm = motor.length > 0 ? motor.length * 1000 : undefined;
  const match = matchDbMotor(motor.designation, diameterMm, undefined, motor.manufacturer, undefined, undefined, undefined,
    { lengthMm, unique: true });
  return match ? ['id', match.motor.motorId] : ['file', motor.designation, motor.manufacturer ?? ''];
}

/** Match written motors within this stage before inheriting the on-screen nozzle. */
export function orkNozzleInheritance(node: ComponentNode, nozzle: number | null,
  live: Readonly<Record<string, OrkExportMotor>>, inheritMotorless: boolean) {
  if (!nozzle) return () => nozzle;
  const mounts: string[] = [];
  const collect = (nodes: readonly ComponentNode[]) => {
    for (const child of nodes) {
      if (child.type === 'parallelstage') continue;
      if (child.id) mounts.push(child.id);
      collect(child.children ?? []);
    }
  };
  collect(node.children ?? []);
  const motorKey = (motors: Readonly<Record<string, OrkExportMotor>>) => JSON.stringify(mounts.flatMap(id => {
    const motor = Object.hasOwn(motors, id) ? motors[id] : undefined;
    return motor && !motor.unresolvedReference ? [[id, ...writtenNozzleMotorIdentity(motor)]] : [];
  }));
  // An exit typed for a motor that the app could not load belongs to that motor; the stage is not motorless.
  const unresolved = mounts.some(id => Object.hasOwn(live, id) && live[id]?.unresolvedReference);
  let liveKey: string | undefined;
  return (motors: Readonly<Record<string, OrkExportMotor>>) => {
    liveKey ??= motorKey(live);
    return (liveKey === '[]' ? inheritMotorless && !unresolved : motorKey(motors) === liveKey) ? nozzle : null;
  };
}

export function exportOrk({
  name, tree, motors, launch, configs, activeConfigId, measured, flightData,
  flightDataDefault, notes, onOmittedMotor, workingOverrides = {}, newId, forFingerprint = false, allowEmptyRecovery = false,
  forSavedFile = false, omitOpaqueData = false, legacyAngleText = false, exLibrary,
}: OrkTreeExportInput): string {
  if (!forFingerprint && !allowEmptyRecovery && !hasStageParts(tree)) {
    throw new Error(EMPTY_DESIGN_SAVE_MESSAGE);
  }
  const uuid = newId ?? configUuid;
  const checkSavedOutline = notes && savedFinOutlineBudget(notes);
  const partCount = countParts(tree.components);
  if (partCount > MAX_DESIGN_PARTS && notes) cautionNote(notes, 'I03.part-limit', `This design has ${partCount.toLocaleString('en-US')} parts; the app cannot reopen this .ork or its share link because its limit is ${MAX_DESIGN_PARTS.toLocaleString('en-US')} parts. Keep the file for desktop OpenRocket, which has no such limit.`);
  // Complete existing owners before minting a custom configuration, including
  // callers that export directly without first syncing the active config.
  if (configs) configs = completeStageMass(configs, tree);
  // Read in place, not copied. The copy that stood here kept the legacy
  // `motor` + `mountId` merge out of the caller's map, and went with that pair
  // (audit 2026-09-22, Dead code row 575). Nothing below writes a motor map:
  // every other configuration's `c.motors` was always read in place too, and
  // the Readonly here and on writeConfigs makes tsc refuse an index write or a
  // delete through either.
  const motorMap: Readonly<Record<string, OrkExportMotor>> = motors ?? {};
  if (launch && tree.distinctOrkLaunch === true && notes) {
    cautionNote(notes, 'export-loss', 'The original .ork used different launch settings across simulations. This save writes the app’s current launch settings to every simulation. Keep the original file to use the original sites and settings in desktop OpenRocket.');
  }
  if (configs?.some(c => c.stageMassOverrides)) {
    notes?.push('Per-configuration stage mass and CG are saved as an app extension. '
      + 'The app restores them when reopening; OpenRocket desktop uses the active configuration’s '
      + 'stage overrides for every configuration. Results that used different overrides are saved as outdated.');
  }
  // With no stored configurations, mint one even without motors: its simulation
  // carries the launch conditions that a dry design must keep on reopen.
  //
  // EVERY `c.id` BELOW IS ESCAPED WHERE IT IS EMITTED — seven sites: the
  // <motorconfiguration>, <deploymentconfiguration>, <separationconfiguration>,
  // <motor>, <ignitionconfiguration> and <measuredpadmass> attributes, and the
  // <configid> element inside <simulation>. An id is FILE-SOURCED free text
  // (`c.getAttribute('configid')` on import, kept verbatim as the stable key
  // through App state) exactly like <name>, <material> and <finish>, which this
  // exporter has always escaped. Unescaped it was the only one that could break
  // the file it wrote: a legal `configid="Main &amp; backup"` came back out as a
  // bare `&`, so the user's own saved design failed to reopen with "XML parse
  // error", and a `"` in the id closed the attribute and injected markup into a
  // design they then shared. Escaping round-trips the id byte-for-byte, so
  // nothing about matching or defaulting changes. The six attributes use
  // escapeXmlAttr, which also writes TAB/LF/CR as character references: raw,
  // attribute-value normalisation read them back as spaces while <configid>
  // kept them, and the two stopped matching. Characters XML cannot carry at
  // all are dropped at all seven sites alike (audit 2026-09-22), so the file
  // still agrees with itself.
  const active = configs?.find((c) => c.id === activeConfigId) ?? null;
  const writeConfigs: Array<{
    id: string;
    name: string | null;
    /** The caller's own maps, uncopied: read only. */
    motors: Readonly<Record<string, OrkExportMotor>>;
    fingerprintPadMass?: { kg: number; path: string };
    deployments: Record<string, OrkDeployOverride>;
    separations: Record<string, OrkSeparationOverride>;
    ignitions?: FlightOverrides['ignitions'];
    motorLoadoutRefusal?: string;
    statedGuides?: StatedGuide[];
    stageActiveness?: Record<string, boolean>;
    stageMassOverrides?: Record<string, StageMassOverride>;
    nozzles?: Record<string, number | null>;
  }> =
    configs && configs.length > 0
      ? configs.map((c) => ({
        id: c.id,
        name: c.name,
        motors: c === active ? motorMap : c.motors,
        fingerprintPadMass: c.fingerprintPadMass,
        deployments: c.deployments ?? {},
        separations: c.separations ?? {},
        ignitions: c.ignitions,
        stageActiveness: c.stageActiveness,
        ...(c.motorLoadoutRefusal ? { motorLoadoutRefusal: c.motorLoadoutRefusal } : {}),
        statedGuides: c.statedGuides,
        stageMassOverrides: c.stageMassOverrides,
        nozzles: c.nozzles,
      }))
      : [{ ...snapshotLoadedConfig(tree, motorMap, { deployments: false, separations: false, nozzles: forFingerprint }),
        ...(newId ? { id: newId() } : {}), ...workingOverrides }];
  // Active = none with working inputs: mint an extra config carrying the live
  // set, unnamed (the desktop renders unnamed configs as their motor list).
  const ownedNozzleIds = new Set((configs ?? []).flatMap(c => Object.keys(c.nozzles ?? {})));
  const minted = !forFingerprint && configs && configs.length > 0 && !active && (Object.keys(motorMap).length > 0
    || configs.some(c => !!c.stageMassOverrides)
    || hasMaskedWorkingNozzle(tree, configs, true)
    || Object.values(workingOverrides).some(map => Object.keys(map ?? {}).length > 0))
    ? { ...snapshotLoadedConfig(tree, motorMap, { deployments: false, separations: false, nozzles: ownedNozzleIds,
      stageMass: configs.some(c => !!c.stageMassOverrides) }), ...(newId ? { id: newId() } : {}), ...workingOverrides }
    : null;
  if (minted) writeConfigs.push(minted);
  if (!forFingerprint && writeConfigs.length > MAX_ORK_CONFIGURATIONS) {
    throw new Error(`This design would write ${writeConfigs.length} flight configurations, past the ${MAX_ORK_CONFIGURATIONS} the app will open. Choose a saved configuration in the Flight configuration chooser, or remove an unused configuration, before saving.`);
  }
  if (writeConfigs.some(c => !validConfigId(c.id))) {
    throw new Error(`This design has a flight configuration ID longer than ${MAX_CONFIG_ID_LENGTH.toLocaleString('en-US')} characters. The design could not be saved.`);
  }
  // default="true" (also what <simulation> references): the active config,
  // else the minted custom one, else the original default.
  const defaultId = active?.id ?? minted?.id
    ?? (configs && configs.length > 0
      ? (configs.find((c) => c.isDefault)?.id ?? configs[0]!.id)
      : writeConfigs[0]!.id);
  const lines: string[] = [];
  const emit = (depth: number, s: string) => lines.push('  '.repeat(depth) + s);
  const configsWithUnresolvedMotors = new Set<string>();

  const nameXml = (value: string | null | undefined, fallback: string) =>
    forFingerprint || hasXmlText(value) ? escapeXml(value ?? '') : fallback;
  const material = (depth: number, node: ComponentNode, kind: 'bulk' | 'surface' | 'line' = 'bulk') => {
    if (kind === 'bulk') {
      const name = typeof node['materialName'] === 'string' ? (node['materialName'] as string) : 'custom';
      if (typeof node.density === 'number' && node.density > 0) {
        emit(depth, `<material type="bulk" density="${node.density}">${nameXml(name, 'custom')}</material>`);
      } else {
        emit(depth, '<material type="bulk" density="680.0" group="PaperProducts">Cardboard</material>');
      }
    } else if (kind === 'surface') {
      const density = numOpt(node, 'surfaceDensity');
      if (density !== undefined) {
        const name = typeof node['surfaceMaterialName'] === 'string'
          ? (node['surfaceMaterialName'] as string) : 'custom';
        emit(depth, `<material type="surface" density="${density}">${nameXml(name, 'custom')}</material>`);
      } else {
        emit(depth, '<material type="surface" density="0.067" group="Fabrics">Ripstop nylon</material>');
      }
    } else {
      const density = numOpt(node, 'lineDensity');
      if (density !== undefined) {
        const name = typeof node['lineMaterialName'] === 'string'
          ? (node['lineMaterialName'] as string) : 'custom';
        emit(depth, `<material type="line" density="${density}">${nameXml(name, 'custom')}</material>`);
      } else {
        emit(depth, '<material type="line" density="0.0018" group="ThreadsLines">Elastic cord (round 2 mm, 1/16 in)</material>');
      }
    }
  };

  const position = (depth: number, node: ComponentNode, dflt: ComponentPosition['method'] = 'top') => {
    // A part with no position is written where the kernel flies it
    // (`positionOf`). `dflt` was that answer too, and for the app's own shroud
    // and protuberance it said 'middle' where they fly from the bottom and the
    // top: saving and reopening one moved it (2026-10-01). It is now only the
    // stand-in for a method outside the closed set, below.
    const pos = positionOf(node);
    // Mapped through the closed set AT THE EMIT, like radiusoffset/angleoffset
    // below, not trusted because today's importers whitelist it: a future path
    // that kept a file-sourced method would write it raw into an attribute —
    // one `"` and the saved file is broken (audit 2026-09-22).
    const method = AXIAL_METHODS.includes(pos.method) ? pos.method : forFingerprint ? 'top' : dflt;
    emit(depth, `<axialoffset method="${method}">${pos.offset}</axialoffset>`);
    if (!forFingerprint) emit(depth, `<position type="${method}">${pos.offset}</position>`);
  };

  /**
   * The part's catalogue link, as desktop's RocketComponentSaver writes it:
   * <preset type manufacturer partno digest/>, straight after <id> and so
   * before every explicit value — on load desktop applies its preset first and
   * each element after it, so explicit values stand. Clearing a file-carried
   * parachute Cd or mass, or rail-button mass, cannot undo a preset: the
   * digest is then cleared so desktop cannot silently restore that value.
   * Desktop's loader switches its preset
   * clearing off for the whole of a component's load (24.12
   * ComponentParameterHandler: setIgnorePresetClearing(true)), so it is only
   * desktop's EDITOR that lets go of a link when a value changes, never a
   * file. Without this a link did not survive a save, a reopen or a share
   * link (format audit, `RocketComponent:preset`: "exp=omitted, rt=no").
   * Historical desktop 24.12 checks (2026-10-01) confirmed digest lookup and
   * explicit-value precedence, including changed line counts/ring thickness.
   * Untouched desktop blanks keep identity only with import proof. The per-part
   * mmrsim-kept marker carries that proof across app saves; desktop ignores it
   * on load and drops it on save (ComponentPresetSetter/RocketComponentSaver).
   *
   * THE DIGEST. Desktop takes a row only when its digest matches the file's
   * (24.12 ComponentPresetSetter; the type branch beside it never fires), and
   * the digest is an MD5 over desktop's OWN preset fields
   * (ComponentPreset.computeDigest) — its unit conversions, its derived
   * densities, its manufacturer spellings — which this app's catalogue does not
   * reproduce (merged sources, corrected densities, curated part numbers). So:
   *  - a link that came FROM an .ork keeps desktop's digest (ORK_PRESET_KEYS)
   *    when preset-controlled fields are explicit or proven untouched blanks;
   *  - a link made here carries `digest=""`, desktop's own "no digest" (a
   *    ComponentPreset's initial value): desktop opens the file, keeps every
   *    explicit value, and reports the one warning "No matching
   *    ComponentPreset … found matching <manufacturer> <part number>". This
   *    app's own reader needs only the manufacturer and the part number.
   * Escaped as attributes: both names come from files.
   */
  const presetLink = (depth: number, node: ComponentNode) => {
    const type = DESKTOP_PRESET_TYPE[node.type];
    if (!type) return;
    const str = (key: string): string | undefined => {
      const v = node[key];
      return typeof v === 'string' && v !== '' ? v : undefined;
    };
    const desktopMfr = str(ORK_PRESET_KEYS.manufacturer);
    const desktopNo = str(ORK_PRESET_KEYS.partNo);
    const [mfr, partNo, digest] = desktopMfr && desktopNo
      ? [desktopMfr, desktopNo, str(ORK_PRESET_KEYS.digest) ?? '']
      : [str('presetManufacturer'), str('presetPartNo'), ''];
    if (!mfr || !partNo) return;
    // Explicit values follow the preset and win. Parachute auto Cd and absent
    // mass cannot undo a preset. Rail-button presets supply mass, but no CD.
    // Legacy records and unmarked app files cannot prove an untouched blank.
    const restoredFields = node.type === 'parachute' ? ['cd', 'overrideMass']
      : node.type === 'railbutton' ? ['overrideMass'] : [];
    const imported = presetImportState(node);
    const restoresUnset = restoredFields.some(key => numOpt(node, key) === undefined
      && !(imported?.['trustedBlanks'] === true && imported[key] === false));
    const keptDigest = restoresUnset ? '' : digest;
    if (digest && !keptDigest) {
      notes?.push(`“${noteField(nameOr(node, node.type === 'parachute' ? 'Parachute' : 'Rail button'))}”: `
        + 'This save clears the desktop OpenRocket catalogue match because a blank setting could be filled by the preset. '
        + 'The app keeps the part number and the current settings.');
    }
    emit(depth, `<preset type="${type}" manufacturer="${escapeXmlAttr(mfr)}" partno="${escapeXmlAttr(partNo)}"`
      + ` digest="${escapeXmlAttr(keptDigest)}"${keptDigest ? ` ${ORK_PRESET_KEPT_ATTRIBUTE}="1"` : ''}/>`);
  };

  const commentXml = (depth: number, node: ComponentNode) => {
    const comment = typeof node['comment'] === 'string' ? escapeXml(node['comment']) : '';
    if (comment) emit(depth, `<comment>${comment}</comment>`);
  };

  const savedMountIds = new Map<string, string>();
  const savedMountId = (id: string) => {
    const saved = savedMountIds.get(id) ?? uuid();
    savedMountIds.set(id, saved);
    return saved;
  };
  // Dec21:STATED-PICK-1. On <name>, not on <stage>: desktop warns about an attribute that it does not know on a component
  // element, and says nothing about one on a plain text element (PlainTextHandler).
  const statedStageAttribute = (stage: ComponentNode, value?: StageMassOverride) => {
    if (forFingerprint) return '';
    const figures = (value ?? captureStageMass(stage)).statedStageFigures;
    if (!figures || figures.includesMotor) return '';
    const saved = { ...figures };
    for (const key of ['mountId', 'loadedMountId'] as const) {
      const id = saved[key];
      if (!id) continue;
      if (!stage.children?.some(kid => kid.id === id && (kid['motorMount'] === true || mountConfigs(id).length > 0))) return '';
      saved[key] = savedMountId(id);
    }
    const raw = JSON.stringify(saved);
    return raw.length > 4096 ? '' : ` ${STATED_STAGE_ATTRIBUTE}="${escapeXmlAttr(raw)}"`;
  };
  const motorNozzleEntries: string[] = [];
  const chargeLinks = forFingerprint ? undefined : chargePlan(tree).links;
  const chargeDeviceIds = new Set([...chargeLinks?.values() ?? []].map(({ device }) => device.id));
  const header = (depth: number, node: ComponentNode, fallback: string) => {
    const link = chargeLinks?.get(node);
    const altimeter = !forFingerprint && isDeploymentCharge(node) ? chargeAltimeterForFile(node) : '';
    const mark = (link ? ` ${CHARGE_ROLE_MARK}="${link.role}" ${CHARGE_DEVICE_MARK}="${escapeXmlAttr(savedMountId(link.device.id!))}"` : '')
      + (altimeter ? ` ${CHARGE_ALTIMETER_MARK}="${escapeXmlAttr(altimeter)}"` : '');
    const label = link ? deploymentChargeName(link.device, link.role) : nameOr(node, fallback);
    emit(depth, `<name${mark}>${nameXml(label, DISPLAY_NAME[node.type] ?? fallback)}</name>`);
    const savedId = !forFingerprint && node.id && (chargeDeviceIds.has(node.id) || node['motorMount'] === true || mountConfigs(node.id).length > 0)
      ? savedMountId(node.id) : uuid();
    emit(depth, `<id>${savedId}</id>`);
    commentXml(depth, node);
    presetLink(depth, node);
    overrides(depth, node, !forFingerprint || node.type !== 'parallelstage');
  };

  // A ring/coupler radius: the author's number when they set one, `auto`
  // otherwise — writing `auto` unconditionally overwrote their dimensions in
  // their own file the first time they hit Save.
  const ringRadii = (depth: number, node: ComponentNode, withInner: boolean) => {
    const or = numOpt(node, 'outerRadius');
    emit(depth, `<outerradius>${or !== undefined && or >= 0 ? or : 'auto'}</outerradius>`);
    if (!withInner) return;
    const ir = numOpt(node, 'innerRadius');
    emit(depth, `<innerradius>${ir !== undefined && ir >= 0 ? ir : 'auto'}</innerradius>`);
  };

  // Mass/CG/Cd overrides, exactly as the desktop RocketComponentSaver writes them.
  const overrides = (depth: number, node: ComponentNode, includeMass = true) => {
    const sub = (key: string) => (node[key] === true ? 'true' : 'false');
    const mass = numOpt(node, 'overrideMass');
    if (includeMass && mass !== undefined) {
      emit(depth, `<overridemass>${mass}</overridemass>`);
      emit(depth, `<overridesubcomponentsmass>${sub('overrideSubcomponentsMass')}</overridesubcomponentsmass>`);
    }
    const cg = numOpt(node, 'overrideCGX');
    if (includeMass && cg !== undefined) {
      emit(depth, `<overridecg>${cg}</overridecg>`);
      emit(depth, `<overridesubcomponentscg>${sub('overrideSubcomponentsCG')}</overridesubcomponentscg>`);
    }
    const cd = numOpt(node, 'overrideCD');
    if (cd !== undefined) {
      emit(depth, `<overridecd>${cd}</overridecd>`);
      emit(depth, `<overridesubcomponentscd>${sub('overrideSubcomponentsCD')}</overridesubcomponentscd>`);
    }
  };

  // RASAero feature #4: supersonic airfoil section — our extension tags,
  // written only when set (the desktop loader warns-and-continues on them).
  const airfoilXml = (depth: number, node: ComponentNode) => {
    const section = node['airfoilSection'];
    if (typeof section === 'string' && section) {
      emit(depth, `<airfoilsection>${escapeXml(section)}</airfoilsection>`);
    }
    for (const [key, tag] of [
      ['airfoilLeDiamond', 'airfoillediamond'],
      ['airfoilTeDiamond', 'airfoiltediamond'],
      ['finLeRadius', 'finleradius'],
    ] as const) {
      const v = node[key];
      if (typeof v === 'number' && v > 0) emit(depth, `<${tag}>${v}</${tag}>`);
    }
  };

  /** Recovery defaults and overrides for Save, effective values for the fingerprint. */
  const deploymentConfigs = (depth: number, node: ComponentNode) => {
    const deployEvent = deployEventXml(node);
    const deployAltitude = n(node, 'deployAltitude', 200);
    const deployDelay = n(node, 'deployDelay', 0);
    if (!forFingerprint) {
      emit(depth, `<deployevent>${escapeXml(deployEvent)}</deployevent>`);
      emit(depth, `<deployaltitude>${deployAltitude}</deployaltitude>`);
      emit(depth, `<deploydelay>${deployDelay}</deploydelay>`);
    }
    for (const c of writeConfigs) {
      const explicit = node.id && Object.hasOwn(c.deployments, node.id) ? c.deployments[node.id] : undefined;
      const o = forFingerprint ? {
        deployEvent: explicit?.deployEvent ?? deployEvent,
        deployAltitude: explicit?.deployAltitude ?? deployAltitude,
        deployDelay: explicit?.deployDelay ?? deployDelay,
      } : explicit ?? {};
      if (Object.keys(o).length === 0) continue;
      emit(depth, `<deploymentconfiguration configid="${escapeXmlAttr(c.id)}">`);
      if (o.deployEvent !== undefined) emit(depth + 1, `<deployevent>${escapeXml(foldDeployEvent(o.deployEvent))}</deployevent>`);
      if (o.deployAltitude !== undefined) emit(depth + 1, `<deployaltitude>${o.deployAltitude}</deployaltitude>`);
      if (o.deployDelay !== undefined) emit(depth + 1, `<deploydelay>${o.deployDelay}</deploydelay>`);
      emit(depth, '</deploymentconfiguration>');
    }
  };

  /**
   * Separation for a booster stage / parallel stage: desktop's bare defaults
   * followed by one block per override. Each configuration writes ITS OWN
   * value — the writer used to repeat the live tree's into every block, so
   * saving while one configuration was open rewrote all the others. A design
   * that says "never separate" on six of its seven configurations came back
   * separating at the motor's ejection charge on all of them.
   */
  const separationBlocks = (depth: number, node: ComponentNode) => {
    const liveEv = typeof node['separationEvent'] === 'string' ? (node['separationEvent'] as string) : 'ejection';
    const liveDelay = n(node, 'separationDelay', 0);
    const liveAlt = n(node, 'separationAltitude', 200);
    const sep = (d: number, ev: string, delay: number, alt: number) => {
      emit(d, `<separationevent>${escapeXml(ev)}</separationevent>`);
      emit(d, `<separationaltitude>${alt}</separationaltitude>`);
      emit(d, `<separationdelay>${delay}</separationdelay>`);
    };
    if (!forFingerprint) sep(depth, liveEv, liveDelay, liveAlt);
    for (const c of writeConfigs) {
      const o = node.id && Object.hasOwn(c.separations, node.id) ? c.separations[node.id] : undefined;
      if (!forFingerprint && !o) continue;
      emit(depth, `<separationconfiguration configid="${escapeXmlAttr(c.id)}">`);
      sep(depth + 1, o?.separationEvent ?? liveEv, o?.separationDelay ?? liveDelay,
        o?.separationAltitude ?? liveAlt);
      emit(depth, '</separationconfiguration>');
    }
  };

  /**
   * Writes back whatever fillet the file came in with (see readFillet). The old
   * hard-coded 0.0 + Cardboard silently deleted a designer's epoxy fillets from
   * their own .ork on every save. Missing radius/material use the kernel's
   * existing defaults; an edited unnamed density is a custom material.
   */
  const filletXml = (depth: number, node: ComponentNode) => {
    emit(depth, `<filletradius>${n(node, 'filletRadius', 0)}</filletradius>`);
    const storedDensity = numOpt(node, 'filletDensity');
    const hasName = typeof node['filletMaterialName'] === 'string';
    const explicitDensity = storedDensity !== undefined && storedDensity > 0 ? storedDensity : undefined;
    const density = explicitDensity ?? KERNEL_DEFAULT_MATERIALS.bulk.density;
    // Desktop reads the effective density and ignores the app's fallback marker.
    const fallback = hasName && explicitDensity === undefined ? ` ${ORK_FILLET_FALLBACK_ATTRIBUTE}="true"` : '';
    const group = typeof node['filletMaterialGroup'] === 'string'
      ? ` group="${escapeXmlAttr(node['filletMaterialGroup'] as string)}"` : '';
    const matName = hasName ? node['filletMaterialName'] as string : explicitDensity !== undefined ? 'custom' : KERNEL_DEFAULT_MATERIALS.bulk.name;
    emit(depth, `<filletmaterial type="bulk" density="${density}"${group}${fallback}>`
      + `${nameXml(matName, explicitDensity !== undefined ? 'custom' : KERNEL_DEFAULT_MATERIALS.bulk.name)}</filletmaterial>`);
  };

  let notedCustomRoughness = false;
  const finishXml = (depth: number, node: ComponentNode, parent?: ComponentNode) => {
    // finish (like shape/crosssection/cluster below) is file-sourced free
    // text on import — escape it or a crafted file breaks the re-export.
    const roughness = surfaceRoughnessOf(node, parent);
    const finish = roughness === undefined ? String(node['finish'] ?? 'normal') : nearestFinish(roughness);
    const attribute = roughness === undefined ? '' : ` mmr-roughness-m="${roughness}"`;
    emit(depth, `<finish${attribute}>${escapeXml(finish)}</finish>`);
    if (roughness !== undefined && !notedCustomRoughness) {
      notes?.push('The app keeps custom surface roughness in .ork. OpenRocket desktop reads the nearest surface finish preset for each custom part.');
      notedCustomRoughness = true;
    }
  };

  // Fin tabs — written like the desktop's FinSetSaver: only when both depth
  // and length are nonzero, with the legacy relativeto spelling first
  // (front/center/end, OR 15.03 compat) then the modern one (top/middle/
  // bottom); readers apply the last occurrence.
  const finTabsXml = (depth: number, node: ComponentNode) => {
    const h = n(node, 'tabHeight', 0);
    const len = n(node, 'tabLength', 0);
    if (h <= 0 || len <= 0) return;
    // The closed set the editor offers, mapped at the emit as position() does
    // — anything else is the default, never raw text in an attribute.
    const m = node['tabOffsetMethod'];
    const method = m === 'top' || m === 'bottom' ? m : 'middle';
    const legacy = method === 'top' ? 'front' : method === 'bottom' ? 'end' : 'center';
    const offset = n(node, 'tabOffset', 0);
    emit(depth, `<tabheight>${h}</tabheight>`);
    emit(depth, `<tablength>${len}</tablength>`);
    emit(depth, `<tabposition relativeto="${legacy}">${offset}</tabposition>`);
    emit(depth, `<tabposition relativeto="${method}">${offset}</tabposition>`);
  };

  // The desktop encodes "solid" as <thickness>filled</thickness>.
  const thicknessXml = (depth: number, node: ComponentNode, fb: number) => {
    emit(depth, node['filled'] === true
      ? '<thickness>filled</thickness>'
      : `<thickness>${n(node, 'thickness', fb)}</thickness>`);
  };

  // A recovery device's packed size (readPackedSize), else the kernel's own
  // 25 mm x 12.5 mm that it flies without one. These were literals until KB1.
  const packedXml = (depth: number, node: ComponentNode) => {
    emit(depth, `<packedlength>${n(node, 'packedLength', 0.025)}</packedlength>`);
    emit(depth, `<packedradius>${n(node, 'packedRadius', 0.0125)}</packedradius>`);
  };

  /** The write-configs that hold a motor for this mount, in write order. */
  const mountConfigs = (nodeId: string | undefined) =>
    nodeId ? writeConfigs.filter((c) => Object.hasOwn(c.motors, nodeId) && c.motors[nodeId]) : [];

  // Configs may all be empty here: a mount with no motor loaded still writes
  // <motormount> so the mount flag survives the round trip (desktop same).
  const motorMountXml = (depth: number, nodeId: string | undefined, overhangM = 0) => {
    const withMotor = mountConfigs(nodeId);
    // Defaults belong to the mount. Existing API callers without a default
    // layer retain the previous default-config/first-motor fallback.
    const bare = forFingerprint ? undefined : (withMotor.find((c) => c.id === defaultId) ?? withMotor[0])?.motors[nodeId!];
    const own = nodeId && tree.ignitionDefaults && Object.hasOwn(tree.ignitionDefaults, nodeId)
      ? tree.ignitionDefaults[nodeId] : undefined;
    const ev = knownIgnitionEvent(own?.event ?? bare?.ignitionEvent ?? null) ?? 'automatic';
    const evDelay = own?.delay ?? bare?.ignitionDelay ?? 0;
    // Desktop ignores unknown attributes, unlike unknown child elements.
    const appIgnitions = forFingerprint ? [] : writeConfigs.flatMap(c => {
      const ignition = nodeId && c.ignitions && Object.hasOwn(c.ignitions, nodeId) ? c.ignitions[nodeId] : undefined;
      return ignition && !Object.hasOwn(c.motors, nodeId!)
        ? [[c.id, knownIgnitionEvent(ignition.event) ?? 'automatic', ignition.delay]] : [];
    });
    emit(depth, `<motormount${appIgnitions.length ? ` mmrignitions="${escapeXmlAttr(JSON.stringify(appIgnitions))}"` : ''}>`);
    if (!forFingerprint) {
      emit(depth + 1, `<ignitionevent>${escapeXml(ev)}</ignitionevent>`);
      emit(depth + 1, `<ignitiondelay>${evDelay}</ignitiondelay>`);
    }
    emit(depth + 1, `<overhang>${overhangM}</overhang>`);
    for (const c of withMotor) {
      const m = c.motors[nodeId!]!;
      if (m.unresolvedReference) configsWithUnresolvedMotors.add(c.id);
      const mount = savedMountIds.get(nodeId!);
      const exit = m.statedNozzleExitM;
      if (mount && exit !== undefined && Number.isFinite(exit) && exit > 0) {
        motorNozzleEntries.push(`<exit mountid="${escapeXmlAttr(mount)}" configid="${escapeXmlAttr(c.id)}">${exit}</exit>`);
      }
      emit(depth + 1, `<motor configid="${escapeXmlAttr(c.id)}"${forFingerprint && m.unresolvedReference ? ' unresolved="true"' : ''}>`);
      if (!forFingerprint && m.exMotorId !== undefined) {
        emit(depth + 2, `<${EX_MOTOR_ID_TAG}>${escapeXml(m.exMotorId)}</${EX_MOTOR_ID_TAG}>`);
      }
      // Desktop element order (RocketComponentSaver): type, manufacturer,
      // digest, designation, diameter, length, delay. Unknown identity is
      // OMITTED, never guessed: the desktop matcher treats a missing field
      // as "match anything", while a wrong <type> or an unregistered
      // manufacturer (the old 'custom' fallback, and our own 'unknown'
      // sentinel) fails every description-tier match and loses the motor.
      if (m.type && (!forFingerprint || m.fingerprintCurve === undefined)) {
        emit(depth + 2, `<type>${escapeXml(m.type)}</type>`);
      }
      if (namedMotorManufacturer(m.manufacturer) && m.manufacturer) {
        emit(depth + 2, `<manufacturer>${escapeXml(m.manufacturer)}</manufacturer>`);
      }
      if (m.digest && (!forFingerprint || m.fingerprintCurve === undefined)) {
        emit(depth + 2, `<digest>${escapeXml(m.digest)}</digest>`);
      }
      emit(depth + 2, `<designation>${escapeXml(m.designation)}</designation>`);
      if (m.diameter > 0) emit(depth + 2, `<diameter>${m.diameter}</diameter>`);
      if (m.length > 0) emit(depth + 2, `<length>${m.length}</length>`);
      // Plugged (no ejection charge) → the desktop's literal "none".
      const delay = (forFingerprint ? m.fingerprintAuto : undefined) ?? (Number.isFinite(m.delay) ? m.delay : 'none');
      emit(depth + 2, `<delay${forFingerprint && m.autoDelay ? ' auto="true"' : ''}${!forFingerprint && m.curveAsFiled ? ' mmrsim-curve-as-filed="1"' : ''}>${delay}</delay>`);
      if (forFingerprint && m.fingerprintCurve !== undefined) {
        emit(depth + 2, `<mmrsim-motor-curve>${escapeXml(m.fingerprintCurve)}</mmrsim-motor-curve>`);
        if (m.fingerprintExExit !== undefined) {
          emit(depth + 2, `<mmrsim-ex-nozzle>${m.fingerprintExExit ?? 'unknown'}</mmrsim-ex-nozzle>`);
        }
      }
      emit(depth + 1, '</motor>');
    }
    for (const c of writeConfigs) {
      // Explicit layer maps include unloaded mounts. For legacy API callers
      // without a mount default, difference motor ignition against the fallback.
      const m = nodeId && Object.hasOwn(c.motors, nodeId) ? c.motors[nodeId] : undefined;
      const explicit = nodeId && c.ignitions && Object.hasOwn(c.ignitions, nodeId) ? c.ignitions[nodeId] : undefined;
      const ignition = explicit ?? (forFingerprint ? {
        event: knownIgnitionEvent(own?.event ?? m?.ignitionEvent ?? null) ?? 'automatic',
        delay: own?.delay ?? m?.ignitionDelay ?? 0,
      } : !own && m ? sparsify(
        { event: knownIgnitionEvent(ev) ?? 'automatic', delay: evDelay },
        { event: knownIgnitionEvent(m.ignitionEvent ?? null) ?? 'automatic', delay: m.ignitionDelay ?? 0 }) : undefined);
      if (!ignition) continue;
      // Desktop applies a motorless configuration's block to the mount default.
      if (!m && !forFingerprint) continue;
      const tag = 'ignitionconfiguration';
      emit(depth + 1, `<${tag} configid="${escapeXmlAttr(c.id)}">`);
      emit(depth + 2, `<ignitionevent>${escapeXml(knownIgnitionEvent(ignition.event) ?? 'automatic')}</ignitionevent>`);
      emit(depth + 2, `<ignitiondelay>${ignition.delay}</ignitiondelay>`);
      emit(depth + 1, `</${tag}>`);
    }
    emit(depth, '</motormount>');
  };

  const chainPosition = (depth: number, node: ComponentNode) => {
    if (!forFingerprint) return;
    // SymmetricComponent.isAfter() forces the chain position in setAxialOffset,
    // except when the explicit method is ABSOLUTE (handled before isAfter).
    if (node.position?.method === 'absolute') position(depth, node);
    else emit(depth, '<axialoffset method="after">0</axialoffset>');
  };

  const angleXml = (node: ComponentNode, key: string, tag: string, attrs = '', fixed = false): string => {
    const raw = nodeNum(node, key, 0);
    // Desktop clamps these two setters; write the equivalent angle the app flies.
    // Keep both legal endpoints so +180 degrees retains its canonical spelling.
    const clamped = key === 'angleOffset' && (node.type === 'launchlug' || node.type === 'railbutton')
      && Math.abs(raw) > Math.PI ? reducePi(raw) : raw;
    if (forFingerprint) return `<${tag}${attrs}>${clamped}</${tag}>`;
    const angle = key === 'cant' ? clamped : key === 'rotation' ? finRotationForFile(clamped) : clockAngleForFile(clamped);
    const degrees = degreesFromRadians(angle);
    const rounded = fixed ? degrees.toFixed(4) : String(degrees);
    const written = legacyAngleText || radiansFromDegrees(Number(rounded)) === angle ? rounded : String(degrees);
    // Degree conversion can lose a bit even at full precision. Preserve the
    // exact SI value alongside the interoperable degree value when needed.
    const exact = legacyAngleText || radiansFromDegrees(Number(written)) === angle ? '' : ` mmr-radians="${angle}"`;
    const value = written === '-0.0000' && Math.abs(raw) > Math.PI ? '0.0000' : written;
    return `<${tag}${attrs}${exact}>${value}</${tag}>`;
  };
  // The one node-number reader (tree/nodeNum.ts), under the short name this
  // writer's hundred-odd fields use. Its private copy wrote a NaN field out
  // as <rootchord>NaN</rootchord>; this writes the default, as for a gap.
  const n = nodeNum;

  // Engine defaults from Transition.Shape.defaultParameter() — writing any
  // other fallback silently reshapes the nose (haack's default is 0, not 1).
  const shapeParamXml = (depth: number, node: ComponentNode) => {
    const dflt = shapeParamDefault(String(node['shape'] ?? 'ogive'));
    emit(depth, `<shapeparameter>${n(node, 'shapeParameter', dflt)}</shapeparameter>`);
  };

  const liveNozzle = (node: ComponentNode) => {
    const value = node['nozzleExitDiameter'];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  };
  const configNozzleExits = new Map<ComponentNode, (number | null)[]>();
  const nozzleXml = (depth: number, node: ComponentNode) => {
    const nozzle = liveNozzle(node);
    if (!forFingerprint) {
      if (nozzle !== null) emit(depth, `<nozzleexitdiameter>${nozzle}</nozzleexitdiameter>`);
    }
    const stageId = node.id;
    const exits = forFingerprint
      ? writeConfigs.map(c => stageId && c.nozzles && Object.hasOwn(c.nozzles, stageId)
        ? boundedNozzleDiameter(c.nozzles[stageId]) : nozzle)
      : configNozzleExits.get(node);
    if (!exits) return;
    writeConfigs.forEach((c, i) => {
      emit(depth, `<nozzleconfiguration configid="${escapeXmlAttr(c.id)}">${exits[i] ?? 'auto'}</nozzleconfiguration>`);
    });
  };

  const stageMassXml = (depth: number, node: ComponentNode) => {
    for (const c of writeConfigs) {
      const owns = node.type === 'stage' && node.id && c.stageMassOverrides && Object.hasOwn(c.stageMassOverrides, node.id);
      if (!forFingerprint && !owns) continue;
      const value = owns && c.id !== active?.id ? c.stageMassOverrides![node.id!]! : captureStageMass(node);
      emit(depth, `<stagemassconfiguration configid="${escapeXmlAttr(c.id)}"${statedStageAttribute(node, value)}>`);
      overrides(depth + 1, { type: 'stage', ...value });
      const motorMark = includedMotorElement({ type: 'stage', ...value });
      if (motorMark) emit(depth + 1, motorMark);
      emit(depth, '</stagemassconfiguration>');
    }
  };

  const emitChildren = (node: ComponentNode, depth: number) => {
    const kids = (node.children ?? []).filter(kid => (kid.type as string) !== 'tubehole');
    if (kids.length === 0) return;
    emit(depth, '<subcomponents>');
    for (const kid of kids) {
      emitNode(kid, depth + 1, node);
    }
    emit(depth, '</subcomponents>');
  };

  const emitNode = (node: ComponentNode, depth: number, parent?: ComponentNode) => {
    // Widened: the editor carries app-level types the engine union does not
    // (see tree/schema.ts EditorComponentType) and they still have to be saved.
    const t = node.type as ComponentType | 'protuberance';
    const open = (tag: string) => emit(depth, `<${tag}>`);
    const close = (tag: string) => {
      // Extension parameter, directly under the component (not subcomponents).
      // Desktop 24.12 ComponentParameterHandler warns and ignores unknown
      // parameters. This preserves provenance only, never a physics setting.
      if (!forFingerprint && node[BASE_DRAG_DECLARATION] === true) {
        emit(depth + 1, `<${BASE_DRAG_DECLARATION_TAG}>true</${BASE_DRAG_DECLARATION_TAG}>`);
      }
      emitChildren(node, depth + 1);
      emit(depth, `</${tag}>`);
    };

    switch (t) {
      case 'nosecone': {
        open('nosecone');
        header(depth + 1, node, 'Nose Cone');
        chainPosition(depth + 1, node);
        finishXml(depth + 1, node);
        material(depth + 1, node);
        // A chain member's length is the kernel's (axialLength): a cleared one
        // writes what flew, its type's default (audit 2026-09-30).
        emit(depth + 1, `<length>${axialLength(node)}</length>`);
        thicknessXml(depth + 1, node, 0.002);
        emit(depth + 1, `<shape>${escapeXml(String(node['shape'] ?? 'ogive'))}</shape>`);
        emit(depth + 1, '<shapeclipped>false</shapeclipped>');
        shapeParamXml(depth + 1, node);
        emit(depth + 1, `<aftradius>${n(node, 'aftRadius', 0.012)}</aftradius>`);
        emit(depth + 1, `<aftshoulderradius>${n(node, 'shoulderRadius', 0)}</aftshoulderradius>`);
        emit(depth + 1, `<aftshoulderlength>${n(node, 'shoulderLength', 0)}</aftshoulderlength>`);
        emit(depth + 1, `<aftshoulderthickness>${n(node, 'shoulderThickness', 0)}</aftshoulderthickness>`);
        emit(depth + 1, `<aftshouldercapped>${String(node['shoulderCapped'] === true)}</aftshouldercapped>`);
        // LAST, as NoseConeSaver writes it: desktop's loader flips the cone when
        // it meets this, moving the base and shoulder above to the fore side.
        emit(depth + 1, `<isflipped>${String(isTailCone(node))}</isflipped>`);
        close('nosecone');
        break;
      }
      case 'transition': {
        open('transition');
        header(depth + 1, node, 'Transition');
        chainPosition(depth + 1, node);
        finishXml(depth + 1, node);
        material(depth + 1, node);
        emit(depth + 1, `<length>${axialLength(node)}</length>`);
        thicknessXml(depth + 1, node, 0.002);
        emit(depth + 1, `<shape>${escapeXml(String(node['shape'] ?? 'conical'))}</shape>`);
        // Write what actually simulated so the desktop reproduces our
        // aerodynamics: an explicit imported/edited 'clipped' wins; otherwise
        // the kernel's default clipped state, which setShapeType() sets to
        // type.isClippable() (true for every shape that reaches this branch).
        // Desktop TransitionSaver only writes <shapeclipped> for CLIPPABLE
        // shapes — a conical transition carries no tag, and emitting one
        // anyway would grow a 'clipped' field on re-import that the golden
        // file never had (breaking bit-stable round trips).
        if (shapeIsClippable(String(node['shape'] ?? 'conical'))) {
          const clippedOut = typeof node['clipped'] === 'boolean'
            ? (node['clipped'] as boolean) : true;
          emit(depth + 1, `<shapeclipped>${String(clippedOut)}</shapeclipped>`);
        }
        shapeParamXml(depth + 1, node);
        emit(depth + 1, `<foreradius>${numOpt(node, 'foreRadius') ?? 'auto'}</foreradius>`);
        emit(depth + 1, `<aftradius>${numOpt(node, 'aftRadius') ?? 'auto'}</aftradius>`);
        for (const side of ['fore', 'aft'] as const) {
          const key = side === 'fore' ? 'foreShoulder' : 'aftShoulder';
          emit(depth + 1, `<${side}shoulderradius>${n(node, `${key}Radius`, 0)}</${side}shoulderradius>`);
          emit(depth + 1, `<${side}shoulderlength>${n(node, `${key}Length`, 0)}</${side}shoulderlength>`);
          emit(depth + 1, `<${side}shoulderthickness>${n(node, `${key}Thickness`, 0)}</${side}shoulderthickness>`);
          // What the design SAYS, not a literal `false`. The hard-coded value
          // rewrote every capped transition shoulder as uncapped on save (see
          // the reader), which is the fin-fillet and rail-button data loss over
          // again. Mirrors the nose cone's `<aftshouldercapped>` above.
          emit(depth + 1, `<${side}shouldercapped>${String(node[`${key}Capped`] === true)}</${side}shouldercapped>`);
        }
        close('transition');
        break;
      }
      case 'bodytube': {
        open('bodytube');
        const holes = (node.children ?? []).filter(child => (child.type as string) === 'tubehole');
        if (holes.length) {
          emit(depth + 1, '<mmrsim-tube-holes>');
          for (const hole of holes) {
            const marks = tubeHoleMarks(hole);
            const mark = marks[0]!;
            emit(depth + 2, '<hole>');
            emit(depth + 3, `<name>${nameXml(nameOr(hole, 'Vent / marking hole'), 'Vent / marking hole')}</name>`);
            emit(depth + 3, `<diameter>${mark.diameter}</diameter>`);
            emit(depth + 3, `<axialposition>${mark.station}</axialposition>`);
            emit(depth + 3, `<angle>${degreesFromRadians(clockAngleForFile(n(hole, 'angleOffset', 0)))}</angle>`);
            emit(depth + 3, `<count>${marks.length}</count>`);
            for (const key of ['comment', 'color']) {
              const value = hole[key];
              const escaped = typeof value === 'string' ? escapeXml(value) : '';
              if (key === 'color' ? escaped.trim() : escaped) emit(depth + 3, `<${key}>${escaped}</${key}>`);
            }
            emit(depth + 2, '</hole>');
          }
          emit(depth + 1, '</mmrsim-tube-holes>');
        }
        header(depth + 1, node, 'Body Tube');
        chainPosition(depth + 1, node);
        if (!forFingerprint && node['rasaeroPart'] === 'fincan') emit(depth + 1, '<rasaeropart>fincan</rasaeropart>');
        finishXml(depth + 1, node);
        material(depth + 1, node);
        emit(depth + 1, `<length>${axialLength(node)}</length>`);
        thicknessXml(depth + 1, node, kernelNum(node, 'thickness')); // `filled` for a solid tube
        emit(depth + 1, `<radius>${n(node, 'outerRadius', 0.012)}</radius>`);
        // Extension tag (desktop warns-and-ignores): sub-minimum flag.
        if (node['caseAirframe'] === true) {
          emit(depth + 1, '<caseairframe>true</caseairframe>');
        }
        const maxMotorLength = numOpt(node, 'maxMotorLength');
        if (maxMotorLength !== undefined) {
          emit(depth + 1, `<maxmotorlength>${maxMotorLength}</maxmotorlength>`);
        }
        // Min-diameter: the body tube itself is the motor mount.
        if (!forFingerprint && typeof node['boreAssumed'] === 'boolean') emit(depth + 1, `<mmrsim-bore-assumed>${String(node['boreAssumed'])}</mmrsim-bore-assumed>`);
        if (node['motorMount'] === true || mountConfigs(node.id).length > 0) {
          motorMountXml(depth + 1, node.id, n(node, 'motorOverhang', 0));
        }
        close('bodytube');
        break;
      }
      case 'trapezoidfinset': {
        open('trapezoidfinset');
        header(depth + 1, node, 'Trapezoidal Fin Set');
        emit(depth + 1, `<instancecount>${n(node, 'finCount', 3)}</instancecount>`);
        emit(depth + 1, `<fincount>${n(node, 'finCount', 3)}</fincount>`);
        emit(depth + 1, '<radiusoffset method="surface">0.0</radiusoffset>');
        emit(depth + 1, '<angleoffset method="relative">0.0</angleoffset>');
        emit(depth + 1, angleXml(node, 'rotation', 'rotation'));
        position(depth + 1, node, 'bottom');
        finishXml(depth + 1, node);
        material(depth + 1, node);
        emit(depth + 1, `<thickness>${n(node, 'thickness', 0.003)}</thickness>`);
        emit(depth + 1, `<crosssection>${escapeXml(String(node['crossSection'] ?? 'square'))}</crosssection>`);
        airfoilXml(depth + 1, node);
        emit(depth + 1, angleXml(node, 'cant', 'cant'));
        finTabsXml(depth + 1, node);
        filletXml(depth + 1, node);
        emit(depth + 1, `<rootchord>${n(node, 'rootChord', 0.05)}</rootchord>`);
        emit(depth + 1, `<tipchord>${n(node, 'tipChord', 0.03)}</tipchord>`);
        emit(depth + 1, `<sweeplength>${n(node, 'sweep', 0.02)}</sweeplength>`);
        emit(depth + 1, `<height>${n(node, 'height', 0.03)}</height>`);
        close('trapezoidfinset');
        break;
      }
      // Desktop OR applies setters in file order. These root setters can shorten
      // an existing tab, and the elliptical setter leaves its front based on
      // the default chord. Fingerprint XML keeps the historical order.
      case 'freeformfinset': {
        // On a tapered parent, setting the outline first can move the fin
        // before desktop checks the tab depth at its still-default position.
        const tabFirst = forFingerprint || parent?.type !== 'bodytube';
        open('freeformfinset');
        header(depth + 1, node, 'Freeform Fin Set');
        emit(depth + 1, `<instancecount>${n(node, 'finCount', 3)}</instancecount>`);
        emit(depth + 1, `<fincount>${n(node, 'finCount', 3)}</fincount>`);
        emit(depth + 1, '<radiusoffset method="surface">0.0</radiusoffset>');
        emit(depth + 1, '<angleoffset method="relative">0.0</angleoffset>');
        emit(depth + 1, angleXml(node, 'rotation', 'rotation'));
        position(depth + 1, node, 'bottom');
        finishXml(depth + 1, node);
        material(depth + 1, node);
        emit(depth + 1, `<thickness>${n(node, 'thickness', 0.003)}</thickness>`);
        emit(depth + 1, `<crosssection>${escapeXml(String(node['crossSection'] ?? 'square'))}</crosssection>`);
        airfoilXml(depth + 1, node);
        emit(depth + 1, angleXml(node, 'cant', 'cant'));
        if (tabFirst) finTabsXml(depth + 1, node);
        filletXml(depth + 1, node);
        emit(depth + 1, '<finpoints>');
        const ffPts = (node['points'] as [number, number][] | undefined) ?? [];
        checkSavedOutline?.(ffPts);
        for (const [px, py] of ffPts) {
          emit(depth + 2, `<point x="${px}" y="${py}"/>`);
        }
        emit(depth + 1, '</finpoints>');
        if (!tabFirst) finTabsXml(depth + 1, node);
        close('freeformfinset');
        break;
      }
      case 'ellipticalfinset': {
        open('ellipticalfinset');
        header(depth + 1, node, 'Elliptical Fin Set');
        emit(depth + 1, `<instancecount>${n(node, 'finCount', 3)}</instancecount>`);
        emit(depth + 1, `<fincount>${n(node, 'finCount', 3)}</fincount>`);
        emit(depth + 1, '<radiusoffset method="surface">0.0</radiusoffset>');
        emit(depth + 1, '<angleoffset method="relative">0.0</angleoffset>');
        emit(depth + 1, angleXml(node, 'rotation', 'rotation'));
        position(depth + 1, node, 'bottom');
        finishXml(depth + 1, node);
        material(depth + 1, node);
        emit(depth + 1, `<thickness>${n(node, 'thickness', 0.003)}</thickness>`);
        emit(depth + 1, `<crosssection>${escapeXml(String(node['crossSection'] ?? 'square'))}</crosssection>`);
        airfoilXml(depth + 1, node);
        emit(depth + 1, angleXml(node, 'cant', 'cant'));
        if (forFingerprint) finTabsXml(depth + 1, node);
        filletXml(depth + 1, node);
        emit(depth + 1, `<rootchord>${n(node, 'rootChord', 0.05)}</rootchord>`);
        emit(depth + 1, `<height>${n(node, 'height', 0.03)}</height>`);
        if (!forFingerprint) finTabsXml(depth + 1, node);
        close('ellipticalfinset');
        break;
      }
      case 'tubefinset': {
        open('tubefinset');
        header(depth + 1, node, 'Tube Fin Set');
        emit(depth + 1, `<instancecount>${n(node, 'finCount', 6)}</instancecount>`);
        emit(depth + 1, `<fincount>${n(node, 'finCount', 6)}</fincount>`);
        emit(depth + 1, '<radiusoffset method="coaxial">0.0</radiusoffset>');
        emit(depth + 1, '<angleoffset method="fixed">0.0</angleoffset>');
        emit(depth + 1, angleXml(node, 'rotation', 'rotation'));
        position(depth + 1, node, 'bottom');
        finishXml(depth + 1, node, parent);
        material(depth + 1, node);
        emit(depth + 1, `<radius>${numOpt(node, 'outerRadius') ?? 'auto'}</radius>`);
        emit(depth + 1, `<length>${n(node, 'length', 0.1)}</length>`);
        emit(depth + 1, `<thickness>${parent?.type === 'bodytube'
          ? tubeFinWall(node, tubeFinRadius(node, kernelNum(parent, 'outerRadius')),
            kernelNum(parent, parent['filled'] === true ? 'outerRadius' : 'thickness'))
          : tubeFinWall(node, n(node, 'outerRadius', 0.012))}</thickness>`);
        close('tubefinset');
        break;
      }
      case 'innertube': {
        open('innertube');
        header(depth + 1, node, 'Inner Tube');
        position(depth + 1, node, 'bottom');
        if (!forFingerprint && node['rasaeroPart'] === 'fincanliner') emit(depth + 1, '<rasaeropart>fincanliner</rasaeropart>');
        material(depth + 1, node);
        emit(depth + 1, `<length>${n(node, 'length', 0.07)}</length>`);
        emit(depth + 1, `<radialposition>${n(node, 'radialPosition', 0)}</radialposition>`);
        emit(depth + 1, angleXml(node, 'radialDirection', 'radialdirection', '', true));
        emit(depth + 1, `<outerradius>${n(node, 'outerRadius', 0.0095)}</outerradius>`);
        emit(depth + 1, `<thickness>${n(node, 'thickness', 0.0005)}</thickness>`);
        // Desktop stores cluster rotation in DEGREES; we keep radians inside.
        emit(depth + 1, `<clusterconfiguration>${escapeXml(typeof node['cluster'] === 'string' ? (node['cluster'] as string) : 'single')}</clusterconfiguration>`);
        emit(depth + 1, `<clusterscale>${n(node, 'clusterScale', 1)}</clusterscale>`);
        emit(depth + 1, angleXml(node, 'clusterRotation', 'clusterrotation'));
        const maxMotorLength = numOpt(node, 'maxMotorLength');
        if (maxMotorLength !== undefined) {
          // Extension tag (desktop warns-and-ignores): the mount's physical
          // motor-length limit travels with the design.
          emit(depth + 1, `<maxmotorlength>${maxMotorLength}</maxmotorlength>`);
        }
        if (!forFingerprint && typeof node['boreAssumed'] === 'boolean') emit(depth + 1, `<mmrsim-bore-assumed>${String(node['boreAssumed'])}</mmrsim-bore-assumed>`);
        if (node['motorMount'] === true || mountConfigs(node.id).length > 0) {
          motorMountXml(depth + 1, node.id, n(node, 'motorOverhang', 0));
        }
        close('innertube');
        break;
      }
      case 'tubecoupler': {
        open('tubecoupler');
        header(depth + 1, node, 'Tube Coupler');
        position(depth + 1, node, 'bottom');
        material(depth + 1, node);
        emit(depth + 1, `<length>${n(node, 'length', 0.05)}</length>`);
        emit(depth + 1, `<radialposition>${n(node, 'radialPosition', 0)}</radialposition>`);
        emit(depth + 1, angleXml(node, 'radialDirection', 'radialdirection', '', true));
        ringRadii(depth + 1, node, false);
        emit(depth + 1, `<thickness>${n(node, 'thickness', 0.0005)}</thickness>`);
        close('tubecoupler');
        break;
      }
      case 'centeringring':
      case 'bulkhead': {
        open(t);
        header(depth + 1, node, t === 'bulkhead' ? 'Bulkhead' : 'Centering Ring');
        emit(depth + 1, `<instancecount>${n(node, 'instanceCount', 1)}</instancecount>`);
        emit(depth + 1, `<instanceseparation>${n(node, 'instanceSeparation', 0)}</instanceseparation>`);
        position(depth + 1, node, 'bottom');
        material(depth + 1, node);
        emit(depth + 1, `<length>${n(node, 'length', 0.002)}</length>`);
        emit(depth + 1, `<radialposition>${n(node, 'radialPosition', 0)}</radialposition>`);
        emit(depth + 1, angleXml(node, 'radialDirection', 'radialdirection', '', true));
        ringRadii(depth + 1, node, t === 'centeringring');
        // Extension tag (desktop warns-and-ignores): a bulkhead with a hole,
        // flown as this ring with that bore, which still stops a motor its
        // hole is too small for (rocksimFile.ts, motorRoom.ts).
        if (t === 'centeringring' && node['holedBulkhead'] === true) {
          emit(depth + 1, '<holedbulkhead>true</holedbulkhead>');
        }
        close(t);
        break;
      }
      case 'engineblock': {
        open('engineblock');
        header(depth + 1, node, 'Engine Block');
        position(depth + 1, node, 'bottom');
        material(depth + 1, node);
        emit(depth + 1, `<length>${n(node, 'length', 0.005)}</length>`);
        emit(depth + 1, `<radialposition>${n(node, 'radialPosition', 0)}</radialposition>`);
        emit(depth + 1, angleXml(node, 'radialDirection', 'radialdirection', '', true));
        ringRadii(depth + 1, node, false);
        emit(depth + 1, `<thickness>${kernelNum(node, 'thickness')}</thickness>`);
        close('engineblock');
        break;
      }
      case 'fairing': {
        // Extension element: our own reader round-trips it; the desktop
        // warns-and-skips (same contract as the airfoil-section tags).
        open('fairing');
        header(depth + 1, node, 'Camera shroud');
        position(depth + 1, node, 'middle');
        finishXml(depth + 1, node);
        emit(depth + 1, `<length>${n(node, 'length', 0.08)}</length>`);
        emit(depth + 1, `<width>${n(node, 'width', 0.025)}</width>`);
        emit(depth + 1, `<height>${n(node, 'height', 0.02)}</height>`);
        // Both ends, resolved through the same helper every renderer uses, so
        // a file saved here says exactly what the screen showed. The legacy
        // `<fairingshape>` is written too, and ONLY when both ends agree: an
        // older build of this app reads that tag and would otherwise silently
        // pick up half of a two-ended shroud as the whole part.
        const fEnds = shroudEnds(node);
        emit(depth + 1, `<fairingforeshape>${escapeXml(fEnds.fore)}</fairingforeshape>`);
        emit(depth + 1, `<fairingaftshape>${escapeXml(fEnds.aft)}</fairingaftshape>`);
        if (fEnds.fore === fEnds.aft) {
          emit(depth + 1, `<fairingshape>${escapeXml(fEnds.fore)}</fairingshape>`);
        }
        emit(depth + 1, `<conformal>${isConformal(node) ? 'true' : 'false'}</conformal>`);
        emit(depth + 1, `<mass>${n(node, 'mass', 0.03)}</mass>`);
        emit(depth + 1, angleXml(node, 'angleOffset', 'angleoffset', ' method="relative"', true));
        close('fairing');
        break;
      }
      case 'protuberance': {
        // Extension element, same contract as <fairing>: our reader
        // round-trips it, the desktop warns-and-skips. Angles are RADIANS here
        // (SI internally) — degrees exist only at the RASAero boundary.
        open('protuberance');
        header(depth + 1, node, 'Protuberance');
        position(depth + 1, node, 'middle');
        emit(depth + 1, `<dragclass>${escapeXml(String(node['dragClass'] ?? 'streamlinedbase'))}</dragclass>`);
        const hardware = node['rasaeroHardware'];
        const proxy = hardware === 'railguide' || hardware === 'launchshoe';
        const clockAngle = numOpt(node, 'angleOffset');
        if (proxy && !forFingerprint) {
          const stated = clockAngle !== undefined ? ' angleset="true"' : '';
          emit(depth + 1, `<rasaerohardware${stated}>${hardware}</rasaerohardware>`);
        }
        emit(depth + 1, `<width>${n(node, 'width', 0.02)}</width>`);
        emit(depth + 1, `<height>${n(node, 'height', 0.01)}</height>`);
        emit(depth + 1, `<length>${n(node, 'length', 0.06)}</length>`);
        emit(depth + 1, `<count>${Math.max(1, Math.round(n(node, 'count', 1)))}</count>`);
        emit(depth + 1, `<plateangle>${n(node, 'plateAngle', Math.PI / 4)}</plateangle>`);
        if (forFingerprint || !proxy || clockAngle !== undefined) emit(depth + 1, angleXml(node, 'angleOffset', 'angleoffset', ' method="relative"', true));
        if (typeof node['cdFrontal'] === 'number' && Number.isFinite(node['cdFrontal'])) {
          emit(depth + 1, `<cdfrontal>${node['cdFrontal'] as number}</cdfrontal>`);
        }
        emit(depth + 1, `<mass>${n(node, 'mass', 0)}</mass>`);
        close('protuberance');
        break;
      }
      case 'launchlug': {
        open('launchlug');
        header(depth + 1, node, 'Launch Lug');
        emit(depth + 1, `<instancecount>${n(node, 'instanceCount', 1)}</instancecount>`);
        emit(depth + 1, `<instanceseparation>${n(node, 'instanceSeparation', 0)}</instanceseparation>`);
        emit(depth + 1, angleXml(node, 'angleOffset', 'angleoffset', ' method="relative"', true));
        emit(depth + 1, angleXml(node, 'angleOffset', 'radialdirection', '', true));
        position(depth + 1, node, 'middle');
        finishXml(depth + 1, node);
        material(depth + 1, node);
        emit(depth + 1, `<radius>${n(node, 'outerRadius', 0.0022)}</radius>`);
        emit(depth + 1, `<length>${n(node, 'length', 0.05)}</length>`);
        emit(depth + 1, `<thickness>${n(node, 'thickness', 0.0003)}</thickness>`);
        close('launchlug');
        break;
      }
      case 'railbutton': {
        open('railbutton');
        header(depth + 1, node, 'Rail Button');
        if (forFingerprint && node['launchGuide'] === false) emit(depth + 1, '<launchguide>false</launchguide>');
        emit(depth + 1, `<instancecount>${n(node, 'instanceCount', 1)}</instancecount>`);
        emit(depth + 1, `<instanceseparation>${n(node, 'instanceSeparation', 0)}</instanceseparation>`);
        emit(depth + 1, angleXml(node, 'angleOffset', 'angleoffset', ' method="relative"', true));
        position(depth + 1, node, 'middle');
        finishXml(depth + 1, node);
        // SIX LITERALS USED TO STAND HERE, and a save wrote them straight over
        // the user's real part: material Delrin 1420, innerdiameter 0.008,
        // height 0.0097, baseheight 0.002, flangeheight 0.002, screwheight 0.
        // So a desktop 1515 button (OD 12.446, ID 7.366, H 14.224 mm) that came
        // in through this app went out as a generic 9.7 mm one — data loss on
        // top of the simulation defect, and unrecoverable from the saved file.
        // Material first: three of the five non-default rail-button files in the
        // corpus carry their own density (964.30, 997.01, 1263.44 kg/m3, already
        // read at the <material> parse above), and the literal inflated their
        // button mass by +47 %, +42 % and +12 % on every save. The Delrin
        // fallback is kept for a node that states no density — that is the
        // kernel constructor's own material (RailButton.java:66), so an
        // undimensioned button still round-trips to exactly what it flies as,
        // rather than to material()'s generic Cardboard 680.
        if (typeof node.density === 'number' && node.density > 0) {
          material(depth + 1, node);
        } else {
          emit(depth + 1, '<material type="bulk" density="1420.0" group="Plastics">Delrin</material>');
        }
        const outerDiameter = n(node, 'outerDiameter', 0.0097);
        emit(depth + 1, `<outerdiameter>${outerDiameter}</outerdiameter>`);
        emit(depth + 1, `<innerdiameter>${n(node, 'innerDiameter', Math.min(0.008, outerDiameter))}</innerdiameter>`);
        emit(depth + 1, `<height>${n(node, 'totalHeight', 0.0097)}</height>`);
        emit(depth + 1, `<baseheight>${n(node, 'baseHeight', 0.002)}</baseheight>`);
        emit(depth + 1, `<flangeheight>${n(node, 'flangeHeight', 0.002)}</flangeheight>`);
        emit(depth + 1, `<screwheight>${n(node, 'screwHeight', 0)}</screwheight>`);
        close('railbutton');
        break;
      }
      case 'parachute': {
        open('parachute');
        header(depth + 1, node, 'Parachute');
        position(depth + 1, node, 'top');
        packedXml(depth + 1, node);
        emit(depth + 1, `<radialposition>${n(node, 'radialPosition', 0)}</radialposition>`);
        emit(depth + 1, angleXml(node, 'radialDirection', 'radialdirection', '', true));
        emit(depth + 1, `<cd>${numOpt(node, 'cd') ?? 'auto'}</cd>`);
        material(depth + 1, node, 'surface');
        deploymentConfigs(depth + 1, node);
        emit(depth + 1, `<diameter>${n(node, 'diameter', 0.3)}</diameter>`);
        if (typeof node['spillHoleDiameter'] === 'number' && (node['spillHoleDiameter'] as number) > 0) {
          // Extension tag (desktop warns-and-ignores, same as airfoilsection).
          emit(depth + 1, `<spillholediameter>${node['spillHoleDiameter']}</spillholediameter>`);
        }
        emit(depth + 1, `<linecount>${n(node, 'lineCount', 6)}</linecount>`);
        emit(depth + 1, `<linelength>${n(node, 'lineLength', 0.3)}</linelength>`);
        const lineDensity = numOpt(node, 'lineDensity');
        if (lineDensity !== undefined) {
          const lname = typeof node['lineMaterialName'] === 'string' ? (node['lineMaterialName'] as string) : 'custom';
          emit(depth + 1, `<linematerial type="line" density="${lineDensity}">${nameXml(lname, 'custom')}</linematerial>`);
        } else {
          emit(depth + 1, '<linematerial type="line" density="0.0018" group="ThreadsLines">Elastic cord (round 2 mm, 1/16 in)</linematerial>');
        }
        close('parachute');
        break;
      }
      case 'streamer': {
        open('streamer');
        header(depth + 1, node, 'Streamer');
        position(depth + 1, node, 'top');
        packedXml(depth + 1, node);
        emit(depth + 1, `<radialposition>${n(node, 'radialPosition', 0)}</radialposition>`);
        emit(depth + 1, angleXml(node, 'radialDirection', 'radialdirection', '', true));
        emit(depth + 1, `<cd>${numOpt(node, 'cd') ?? 'auto'}</cd>`);
        material(depth + 1, node, 'surface');
        deploymentConfigs(depth + 1, node);
        emit(depth + 1, `<striplength>${n(node, 'stripLength', 0.5)}</striplength>`);
        emit(depth + 1, `<stripwidth>${n(node, 'stripWidth', 0.05)}</stripwidth>`);
        close('streamer');
        break;
      }
      case 'shockcord': {
        open('shockcord');
        header(depth + 1, node, 'Shock Cord');
        position(depth + 1, node, 'top');
        packedXml(depth + 1, node);
        emit(depth + 1, `<radialposition>${n(node, 'radialPosition', 0)}</radialposition>`);
        emit(depth + 1, angleXml(node, 'radialDirection', 'radialdirection', '', true));
        const cordLength = n(node, 'cordLength', 0.3);
        emit(depth + 1, `<cordlength>${cordLength}</cordlength>`);
        if (forSavedFile && !forFingerprint && notes && cordLength !== 0.4) {
          // Desktop OR's ShockCord.setCordLength compares with MassObject.length
          // using MathUtil.equals. Either order fails when both lengths are 25 mm.
          const defaultPack = 0.025;
          const packedLength = Math.max(0, n(node, 'packedLength', defaultPack));
          const loadedPack = Math.abs(packedLength - defaultPack) < 1e-8 * packedLength ? defaultPack : packedLength;
          const lengthMatchesPack = loadedPack < 5e-9 ? Math.max(0, cordLength) < 5e-9
            : Math.abs(Math.max(0, cordLength) - loadedPack) < 1e-8 * loadedPack;
          if (lengthMatchesPack) cautionNote(notes, 'S.ork-shockcord-length', `“${noteField(nameOr(node, 'Shock cord'))}” has matching cord and packed lengths, `
            + 'so desktop OR opens this shock cord at 400 mm, which can change its mass.');
        }
        material(depth + 1, node, 'line');
        close('shockcord');
        break;
      }
      case 'masscomponent': {
        open('masscomponent');
        header(depth + 1, node, 'Mass Component');
        position(depth + 1, node, 'top');
        emit(depth + 1, `<packedlength>${n(node, 'length', 0.02)}</packedlength>`);
        emit(depth + 1, `<packedradius>${n(node, 'radius', 0.005)}</packedradius>`);
        emit(depth + 1, `<radialposition>${n(node, 'radialPosition', 0)}</radialposition>`);
        emit(depth + 1, angleXml(node, 'radialDirection', 'radialdirection', '', true));
        emit(depth + 1, `<mass>${n(node, 'mass', 0.01)}</mass>`);
        // Legal values = MassComponent.MassComponentType lowercased:
        // masscomponent, altimeter, flightcomputer, deploymentcharge,
        // tracker, payload, recoveryhardware, battery.
        emit(depth + 1, `<masscomponenttype>${escapeXml(String(node['massComponentType'] ?? 'masscomponent'))}</masscomponenttype>`);
        close('masscomponent');
        break;
      }
      case 'podset':
      case 'parallelstage': {
        open(t);
        header(depth + 1, node, t === 'podset' ? 'Pod set' : 'Booster');
        // ComponentAssembly: NO <color>/<linestyle>/<radialdirection> — the
        // desktop savers suppress all three for assemblies.
        emit(depth + 1, `<instancecount>${n(node, 'instanceCount', 2)}</instancecount>`);
        const method = String(node['radiusMethod'] ?? 'relative').toLowerCase();
        const rMethod = ['free', 'surface', 'coaxial'].includes(method) ? method : 'relative';
        emit(depth + 1, `<radiusoffset method="${rMethod}">${n(node, 'radiusOffset', 0)}</radiusoffset>`); // metres
        const aMethod = node['angleMethod'] === 'fixed' ? 'fixed' : 'relative';
        // angleOffset is stored in radians → DEGREES on disk (same as cant).
        emit(depth + 1, angleXml(node, 'angleOffset', 'angleoffset', ` method="${aMethod}"`));
        position(depth + 1, node, 'bottom');
        if (t === 'parallelstage') {
          if (forFingerprint) stageMassXml(depth + 1, node);
          nozzleXml(depth + 1, node);
          // Same separation block a booster <stage> writes (bare default + config).
          separationBlocks(depth + 1, node);
        }
        close(t);
        break;
      }
      // The loop at the foot of exportOrk writes each stage itself and hands
      // only its children here. Listed, not left to a `default`, so a type
      // added to the union later fails lint on this switch
      // (switch-exhaustiveness-check) instead of vanishing from saved files.
      case 'stage':
        break;
    }
  };

  emit(0, "<?xml version='1.0' encoding='utf-8'?>");
  // Stage nodes at the top level export as siblings. Legacy flat trees wrap into one implicit stage.
  const stageNodes = asStageNodes(tree);
  const numberedStages: ComponentNode[] = [];
  const collectStages = (nodes: ComponentNode[]) => {
    for (const node of nodes) {
      if (node.type === 'stage' || node.type === 'parallelstage') numberedStages.push(node);
      collectStages(node.children ?? []);
    }
  };
  collectStages(stageNodes);
  emit(0, `<openrocket version="1.10" creator="${ORK_CREATOR}"${forFingerprint ? '' : currentPlacementStamp(tree)}>`);
  emit(1, '<rocket>');
  emit(2, `<name${!forFingerprint && fromCdx1(configs) ? CDX1_STAGING_STAMP : ''}>${forFingerprint ? escapeXml(name) : nameXml(name, 'Rocket')}</name>`);
  emit(2, `<id>${uuid()}</id>`);
  emit(2, '<axialoffset method="absolute">0.0</axialoffset>');
  emit(2, '<position type="absolute">0.0</position>');
  writeDesignProvenance(tree, xml => emit(2, xml), escapeXml, notes);
  // Desktop 24.12 ComponentParameterHandler gives unknown rocket children to
  // PlainTextHandler, then warns and ignores their contents. MotorHandler has
  // no native embedded-curve form; it resolves references with MotorFinder.
  const exNotes: string[] = [];
  const exArchive = forFingerprint ? undefined : archiveExMotors(writeConfigs.flatMap(c => Object.values(c.motors)), exNotes, exLibrary);
  if (exArchive && [...exArchive.ids.values()].some(id => id === null)) onOmittedMotor?.();
  if (!forFingerprint) {
    const nozzleOwners = new Set(writeConfigs.flatMap(c => Object.keys(c.nozzles ?? {})));
    // The archive can rename two captured definitions of one installed motor.
    // Decide which exit each configuration flies using the installed IDs.
    for (const stage of numberedStages) {
      const stageId = stage.id;
      if (!stageId || !nozzleOwners.has(stageId)) continue;
      const nozzle = liveNozzle(stage);
      const inherited = orkNozzleInheritance(stage, nozzle, motorMap, active !== null);
      const exits = writeConfigs.map(c => {
        if (c.id === active?.id) return nozzle;
        if (c.nozzles && Object.hasOwn(c.nozzles, stageId)) return boundedNozzleDiameter(c.nozzles[stageId]);
        // A motor that could not be embedded is gone when the file is reopened. The exit must fit
        // the loadout as installed and also what is left of it.
        const kept = Object.entries(c.motors).filter(([, motor]) => exArchive?.ids.get(motor) !== null);
        const exit = inherited(c.motors);
        return exit === null || kept.length === Object.keys(c.motors).length ? exit : inherited(Object.fromEntries(kept));
      });
      // Desktop warns about this extension. Automatic everywhere needs no entry.
      if (exits.some(exit => exit !== null)) configNozzleExits.set(stage, exits);
    }
  }
  const configsMissingMotor = new Set<string>();
  // Copy only EX maps: never rewrite caller-owned configurations or loaded ids.
  for (const c of writeConfigs) {
    if (!exArchive || !Object.values(c.motors).some(m => exArchive.ids.has(m))) continue;
    c.motors = Object.fromEntries(Object.entries(c.motors).flatMap(([mount, motor]) => {
      const id = exArchive.ids.get(motor);
      if (id === null) configsMissingMotor.add(c.id);
      return id === null ? [] : [[mount, id === undefined ? motor : { ...motor, exMotorId: id }]];
    }));
  }
  if (exNotes.length) {
    if (notes) appendNotes(notes, exNotes);
    emit(2, `<${EX_MOTOR_NOTES_TAG}>${escapeXml(exNotes.join('\n'))}</${EX_MOTOR_NOTES_TAG}>`);
  }
  if (exArchive?.json) {
    emit(2, `<${EX_MOTORS_TAG} version="1">${escapeXml(exArchive.json)}</${EX_MOTORS_TAG}>`);
    notes?.push('Used EX motors are embedded for the app. Desktop OpenRocket needs the original motor files installed separately. Rename a .txt motor file to .eng (RASP text) or .rse (RockSim XML) first.');
  }
  // The mass and balance point the builder actually MEASURED. The ballast this
  // produces ("Build allowance") is an ordinary mass component and always
  // saved; these two numbers did not, so re-opening a file left the box blank
  // and the discrepancy it reports — the diagnostic half of the feature —
  // unrecoverable (issues-2026-08-23b #3).
  //
  // Extension elements: our own reader round-trips them, the desktop
  // warns-and-skips, exactly like <fairing> and <nozzleexitdiameter>. Emitted
  // only when set, so a design that never used the box is byte-identical to
  // what this wrote before the feature existed.
  if (typeof measured?.massKg === 'number' && Number.isFinite(measured.massKg) && measured.massKg > 0) {
    emit(2, `<measuredmass>${measured.massKg}</measuredmass>`);
  }
  if (typeof measured?.cgM === 'number' && Number.isFinite(measured.cgM) && measured.cgM > 0) {
    emit(2, `<measuredcg>${measured.cgM}</measuredcg>`);
  }
  // The weighed PAD mass — the rocket ready to fly WITH the motor in — is a
  // different measurement from the two above and lives with the motor it was
  // weighed with, so it is written PER CONFIGURATION: one rocket-level
  // <measuredpadmass configid="…"> for each configuration whose motors carry
  // a value (v0.118; v0.116 wrote one attribute-less tag beside the airframe
  // figures, and a v0.116 reader put it back in the airframe box, so that form
  // is never written again). The value is read off the configuration's
  // motors here rather than inside <motor>: the mount is implied — App keeps
  // it on the primary only, and no component id survives a round trip — and
  // a rocket-level unknown gets the desktop's one-line warn-and-skip, the
  // same as <measuredmass>. Only the weight is written, never the hardware
  // the app derives from it (services/hardwareMass.ts).
  //
  // The DEFAULT configuration's element comes first: a v0.116/v0.117 reader
  // takes the first element in document order, attribute ignored, and
  // applies it to the configuration it opens by default — which is this one.
  // Nothing is emitted when no motor carries the key, so a design without a
  // pad mass is byte-identical to what this wrote before the field existed.
  const padMassOf = (c: typeof writeConfigs[number]) => Object.values(c.motors).find((m) =>
    typeof m.padMassKg === 'number' && Number.isFinite(m.padMassKg) && m.padMassKg > 0)?.padMassKg;
  const ordered = [...writeConfigs].sort((a, b) => (a.id === defaultId ? -1 : 0) - (b.id === defaultId ? -1 : 0));
  for (const c of ordered) {
    const weighed = forFingerprint ? c.fingerprintPadMass : undefined;
    const pm = weighed?.kg ?? padMassOf(c);
    if (pm !== undefined) {
      const path = weighed ? ` mountpath="${escapeXmlAttr(weighed.path)}"` : '';
      emit(2, `<measuredpadmass configid="${escapeXmlAttr(c.id)}"${path}>${pm}</measuredpadmass>`);
    }
  }
  if (writeConfigs.some((c) => numberedStages.some((s) => c.stageActiveness?.[s.id!] === false))) {
    notes?.push('Inactive stages are preserved in this .ork file. The app does not apply stage activeness, so all stages fly in its simulation. Results for configurations with inactive stages are written as outdated because the app flew all stages; run them again in OpenRocket.');
  }
  for (const c of writeConfigs) {
    emit(2, `<motorconfiguration configid="${escapeXmlAttr(c.id)}"${c.id === defaultId ? ' default="true"' : ''}>`);
    // Desktop 24.12 MotorConfigurationHandler.closeElement reads only the name
    // text, and PlainTextHandler does not inspect its attributes.
    const guides = !forFingerprint && c.statedGuides?.length
      ? ` ${STATED_GUIDES_ATTRIBUTE}="${escapeXmlAttr(JSON.stringify(c.statedGuides))}"` : '';
    const named = c.name !== null && (forFingerprint || hasXmlText(c.name));
    if (named || guides) emit(3, `<name${guides}>${named ? escapeXml(c.name!) : ''}</name>`);
    // App extension: a reason, never a session-local mount id. Desktop ignores
    // it; ambiguous imports carry no guessed motors for desktop to fly either.
    if (c.motorLoadoutRefusal) emit(3, `<motorloadoutrefusal>${escapeXml(c.motorLoadoutRefusal)}</motorloadoutrefusal>`);
    for (let i = 0; i < numberedStages.length; i++) {
      emit(3, `<stage number="${i}" active="${c.stageActiveness?.[numberedStages[i]!.id!] === false ? 'false' : 'true'}"/>`);
    }
    emit(2, '</motorconfiguration>');
  }
  emit(2, '<referencetype>maximum</referencetype>');
  emit(2, '<subcomponents>');
  for (let i = 0; i < stageNodes.length; i++) {
    const st = stageNodes[i]!;
    emit(3, '<stage>');
    const stageName = i === 0 ? 'Sustainer' : `Booster ${i}`;
    emit(4, `<name${statedStageAttribute(st)}>${nameXml(nameOr(st, stageName), stageDefaultName(i))}</name>`);
    emit(4, `<id>${uuid()}</id>`);
    commentXml(4, st);
    // The stage's own overrides, in the desktop's element order. Emits nothing
    // when none are set, so a plain design round-trips byte-identically — but
    // without this a whole-stage Cd or weighed mass typed in the app was
    // applied to the simulation and then thrown away on Save.
    overrides(4, st, !forFingerprint);
    stageMassXml(4, st);
    // RASAero power-on base-drag input (metres, no conversion). Non-standard
    // element (OpenRocket desktop ignores it); only emitted when finite and nonnegative so a
    // plain design round-trips exactly. Applies to every stage incl. sustainer.
    nozzleXml(4, st);
    // The mass override above is a LAUNCH weight that still holds an
    // unidentified motor's weight (RASAero import; services/statedLaunchWeight.ts).
    // Non-standard element, desktop ignores it, emitted only when the mark is
    // set — so every other design still round-trips byte-identically. It has to
    // survive Save: without it, a design saved before the motor was found comes
    // back looking like a dry mass, and loading that motor doubles it again.
    const motorMark = !forFingerprint && includedMotorElement(st);
    if (motorMark) emit(4, motorMark);
    if (i > 0) {
      // Separation (lower stages only) — desktop writes the DEFAULT params
      // bare, then a per-config block (AxialStageSaver).
      separationBlocks(4, st);
    }
    emit(4, '<subcomponents>');
    for (const node of st.children ?? []) {
      emitNode(node, 5);
    }
    emit(4, '</subcomponents>');
    emit(3, '</stage>');
  }
  emit(2, '</subcomponents>');
  // One rocket-level extension, so desktop 24.12 does not warn on each motor.
  if (motorNozzleEntries.length) {
    emit(2, '<mmrmotornozzles>');
    for (const entry of motorNozzleEntries) emit(3, entry);
    emit(2, '</mmrmotornozzles>');
  }
  emit(1, '</rocket>');
  if (forFingerprint) {
    emit(0, '</openrocket>');
    return lines.join('\n') + '\n';
  }
  // Desktop's own place and shape (OpenRocketSaver.saveCustomDatatypes), with the text escaped, which 24.12 forgets.
  const documentExpressions = cleanDocumentExpressions((tree as FlightTree).documentExpressions, notes);
  if (documentExpressions.length && omitOpaqueData) {
    notes?.push('The bundle leaves out custom expressions from the opened file.');
  } else if (documentExpressions.length) {
    emit(1, '<datatypes>');
    for (const e of documentExpressions) {
      emit(2, '<type source="customexpression">');
      emit(3, `<name>${escapeXml(e.name)}</name>`);
      emit(3, `<symbol>${escapeXml(e.symbol)}</symbol>`);
      emit(3, `<unit unittype="auto">${escapeXml(e.unit)}</unit>`);
      emit(3, `<expression>${escapeXml(e.expression)}</expression>`);
      emit(2, '</type>');
    }
    emit(1, '</datatypes>');
  }
  emit(1, '<simulations>');
  if (omitOpaqueData && hasSimulationExtensions(tree)) {
    notes?.push('The bundle leaves out extra data that another program stored in the simulations of the opened file.');
  }
  const preservedExtensions = omitOpaqueData ? [] : preservedSimulationExtensions(tree);
  const mappedExtensions = new Set<typeof preservedExtensions[number]>();
  type SimulationWrite = {
    config: typeof writeConfigs[number]; group?: typeof preservedExtensions[number]; fd?: OrkExportFlightData; name?: string;
  };
  let simulationWrites = writeConfigs.flatMap<SimulationWrite>(c => {
    const groups = preservedExtensions.filter(g => g.defaultSimulation ? c.id === defaultId : g.configId === c.id);
    for (const group of groups) if (launch) mappedExtensions.add(group);
    let fd = (flightData && Object.hasOwn(flightData, c.id) ? flightData[c.id] : undefined)
      ?? (c.id === defaultId ? flightDataDefault : undefined);
    if (fd && !fd.importedSummary) {
      const partial = configsWithUnresolvedMotors.has(c.id);
      if (launch && partial && !notes?.includes(ORK_PARTIAL_MOTOR_FLIGHT_NOTE)) notes?.push(ORK_PARTIAL_MOTOR_FLIGHT_NOTE);
      if (partial || configsMissingMotor.has(c.id)) fd = undefined;
    }
    if (!groups.length) return [{ config: c, fd }];
    const writes: SimulationWrite[] = groups.map(group => ({ config: c, group }));
    // A configuration-level summary gives no evidence tying it to a named desktop run.
    if (hasSummaryData(fd)) writes.push({ config: c, fd, name: fd?.importedSummary ? 'Saved app summary' : 'MMRocket Sim flight' });
    return writes;
  });
  if (launch && simulationWrites.length > MAX_ORK_SIMULATIONS) {
    const required = simulationWrites.filter(write => !write.name).length;
    if (required > MAX_ORK_SIMULATIONS) {
      throw new Error(`This design would save ${required.toLocaleString('en-US')} simulations, past the ${MAX_ORK_SIMULATIONS.toLocaleString('en-US')} the app will open. Reduce the simulations before saving or sharing.`);
    }
    const omitted = simulationWrites.length - MAX_ORK_SIMULATIONS;
    let available = MAX_ORK_SIMULATIONS - required;
    simulationWrites = simulationWrites.filter(write => !write.name || available-- > 0);
    if (notes) cautionNote(notes, 'export-loss', `${omitted} app flight ${omitted === 1 ? 'result was' : 'results were'} omitted to stay within the ${MAX_ORK_SIMULATIONS.toLocaleString('en-US')}-simulation limit. The original named simulations were kept.`);
  }
  const droppedExtensions = preservedExtensions.filter(g => !mappedExtensions.has(g)).reduce((n, g) => n + g.xml.length, 0);
  if (droppedExtensions && notes) cautionNote(notes, 'export-loss', `${droppedExtensions} simulation extension${droppedExtensions === 1 ? '' : 's'} `
    + 'not saved: the corresponding simulation is no longer present or cannot be mapped to a simulation in this .ork file.');
  if (mappedExtensions.size) notes?.push('Simulation extensions are preserved but were not run by the app. '
    + 'App results that fit are saved in separate simulations. Run the preserved simulations in desktop OpenRocket to get results for their extensions.');
  if (launch) {
    // One <simulation> per configuration (or per preserved extension owner), in the shape of the
    // desktop's OpenRocketSaver.saveSimulation() so 24.12 opens it cleanly.
    // The desktop restores EVERY <simulation> unconditionally
    // (SingleSimulationHandler), including multiple runs of one configuration —
    // the old single minted block meant a file saved here with seven
    // configurations came back to the desktop with six sims gone. Its loader
    // tolerates missing elements but WARNS on any simulator/calculator other
    // than RK4Simulator/BarrowmanCalculator and on unknown status values —
    // write the only ones it accepts. We store no per-configuration launch
    // site, so every simulation carries the app's current conditions; with
    // no configs supplied this is the classic single-simulation output.
    //
    // ≤23.09 legacy trio the desktop still writes: turbulence here is the
    // INTENSITY ratio stddev/average (PinkNoiseWindModel maps zero wind to
    // 0 or 1 — mirror it so old desktops recover the same stddev).
    const turb = launch.windAverage !== 0 ? launch.windStdDev / launch.windAverage
      : launch.windStdDev !== 0 ? 1 : 0;
    // The Rod aim as the flight and the reader see it (canonicalRodAimDeg).
    // 90° + aim loses low bits, and the reader's own rounding takes them
    // back off, so the aim reopens as the same number. canonicalRodAimDeg
    // answers NaN for anything that is not a finite number; absent aim is 0.
    const canonicalAim = canonicalRodAimDeg(launch.launchRodAimDeg ?? 0);
    const aimDeg = Number.isFinite(canonicalAim) ? canonicalAim : 0;
    // State the flown bearing for tilted profiles without predicting desktop's
    // into-wind lookup, including calm winds and sampled turbulence.
    const manualRod = aimDeg !== 0 || (!!launch.windLevels?.length
      && Number.isFinite(launch.launchRodAngleDeg) && launch.launchRodAngleDeg !== 0);
    let remainingWarningLists = simulationWrites.filter(({ fd }) =>
      fd?.simWarnings !== undefined && isAeroModel(fd.aeroModel) && hasSummaryData(fd)).length;
    let warningCharactersLeft = MAX_DOCUMENT_WARNING_CHARACTERS;
    simulationWrites.forEach(({ config: c, group, fd, name }, i) => {
      // App flights have passed the caller's design/motor/conditions checks.
      // Imported historical summaries retain OUTDATED in desktop's loader:
      // preserving numbers does not assert they match the current design.
      const fdAttrs = flightDataAttrs(fd);
      const hasSummary = hasSummaryData(fd);
      // The app flew all stages, so its results cannot validate an inactive-stage configuration.
      const hasInactiveStage = numberedStages.some((s) => c.stageActiveness?.[s.id!] === false);
      const differentStageMass = fdAttrs && c.id !== active?.id && stageNodes.some(st => {
        const masses = c.stageMassOverrides;
        if (!st.id || !masses || !Object.hasOwn(masses, st.id)) return false;
        const value = masses[st.id]!;
        return value.overrideMass !== numOpt(st, 'overrideMass') || value.overrideCGX !== numOpt(st, 'overrideCGX')
          || (value.overrideMass !== undefined && (value.overrideSubcomponentsMass === true) !== (st['overrideSubcomponentsMass'] === true))
          || (value.overrideCGX !== undefined && (value.overrideSubcomponentsCG === true) !== (st['overrideSubcomponentsCG'] === true));
      });
      emit(2, `<simulation status="${hasSummary ? fd?.importedSummary || hasInactiveStage || differentStageMass ? 'outdated' : 'uptodate' : 'notsimulated'}"${name ? ' mmrappflight="true"' : ''}>`);
      // The desktop's sim table shows this name — a renamed configuration
      // reads as itself; unnamed ones get the desktop's own "Simulation N".
      emit(3, `<name>${nameXml(group?.name ?? name ?? c.name, `Simulation ${i + 1}`)}</name>`);
      emit(3, '<simulator>RK4Simulator</simulator>');
      emit(3, '<calculator>BarrowmanCalculator</calculator>');
      // Extension tag (desktop warns-and-ignores): SingleSimulationHandler
      // openElement returns null for unknown children; flightdata stays intact.
      if (hasSummary && isAeroModel(fd?.aeroModel)) {
        const kbf = typeof fd.rogersKbf === 'boolean' ? ` kbf="${String(fd.rogersKbf)}"` : '';
        const band = fd.aeroModel === 'hybrid' && validHybridBand(fd.hybridBand)
          ? ` band="${fd.hybridBand.join(' ')}"` : '';
        const runId = fd.runId ? ` runid="${escapeXmlAttr(boundedOrkRunId(fd.runId))}"` : '';
        const opening = fd.firstOpeningAirspeed === undefined ? ''
          : ` firstopeningairspeed="${Number.isFinite(fd.firstOpeningAirspeed) ? String(fd.firstOpeningAirspeed) : 'unknown'}"`;
        const legacy = Number.isFinite(fd.storedDeploymentSpeed) ? ` storeddeploymentspeed="${String(fd.storedDeploymentSpeed)}"` : '';
        const primaryDelay = fd.primaryMountOptimumDelay === undefined ? ''
          : ` primarymountoptimumdelay="${Number.isFinite(fd.primaryMountOptimumDelay) ? String(fd.primaryMountOptimumDelay) : 'unknown'}"`;
        const desktop = fd.desktopDeploymentSpeed || Number.isFinite(fd.storedDeploymentSpeed) && Number.isFinite(fd.deploymentVelocity)
          ? ' deploymentbasis="last-ground-speed"' : '';
        emit(3, `<aeromodel${kbf}${band}${runId}${opening}${legacy}${desktop}${primaryDelay}>${fd.aeroModel}</aeromodel>`);
        if (fd.simWarnings !== undefined) {
          const warnings = restoredWarnings(fd.simWarnings)!;
          const available = warningDocumentRoom(warningCharactersLeft, --remainingWarningLists);
          let json = JSON.stringify(warnings);
          if (warnings.length && json.length > available) {
            json = JSON.stringify(compactStoredWarnings(warnings, available));
            if (notes && !notes.includes(documentWarningLimitNote)) notes.push(documentWarningLimitNote);
          }
          warningCharactersLeft -= json.length;
          emit(3, `<simwarnings version="1">${escapeXml(json)}</simwarnings>`);
        }
      }
      emit(3, '<conditions>');
      emit(4, `<configid>${escapeXml(c.id)}</configid>`);
      emit(4, `<launchrodlength>${launch.launchRodLengthM}</launchrodlength>`);
      emit(4, `<launchguideallowance>${String(launch.launchGuideAllowance !== false)}</launchguideallowance>`);
      // ROD AIM (weather build, step 2) as desktop spells a rod's direction.
      // At aim 0 — absent, NaN or a whole turn too — "launch into the wind"
      // and the rod direction desktop saves beside it: exactly the two lines
      // every export carried before the field, so those files and share links
      // are byte-identical. Any other aim turns the automatic aiming off and
      // states the rod's COMPASS direction (DEGREES on disk, 90 = π/2 rad):
      // the app's wind is from the east (π/2, written below and never
      // changed), so the rod leans at 90° + aim — the same angle to the wind
      // the panel shows, and the one desktop then flies. Written even with a
      // vertical rod, so the setting survives until the rod is tilted.
      emit(4, `<launchintowind>${manualRod ? 'false' : 'true'}</launchintowind>`);
      // Rod angle is DEGREES on disk (the saver multiplies by 180/π).
      emit(4, `<launchrodangle>${launch.launchRodAngleDeg}</launchrodangle>`);
      emit(4, `<launchroddirection>${manualRod ? (((90 + aimDeg) % 360) + 360) % 360 : '90.0'}</launchroddirection>`);
      emit(4, `<windaverage>${launch.windAverage}</windaverage>`);
      emit(4, `<windturbulence>${turb}</windturbulence>`);
      // Wind direction is RADIANS on disk (unlike the rod elements — the
      // saver writes getDirection() raw); π/2 is the desktop default.
      emit(4, `<winddirection>${Math.PI / 2}</winddirection>`);
      emit(4, '<wind model="average">');
      emit(5, `<speed>${launch.windAverage}</speed>`);
      emit(5, `<direction>${Math.PI / 2}</direction>`);
      emit(5, `<standarddeviation>${launch.windStdDev}</standarddeviation>`);
      emit(4, '</wind>');
      if (launch.windLevels?.length) {
        emit(4, `<wind model="multilevel" altituderef="agl" mmrsource="${escapeXmlAttr(JSON.stringify(launch.windProfileSource ?? { kind: 'ork' }))}">`);
        for (const l of launch.windLevels) {
          emit(5, `<windlevel altitude="${l.altitude}" speed="${l.speed}" direction="${Math.PI / 2 + l.direction}" standarddeviation="${l.standardDeviation ?? 0}" mmrrelativedirection="${l.direction}"${l.calmSpeedRatio !== undefined ? ` mmrcalmspeedratio="${l.calmSpeedRatio}"` : ''}${l.calmPadSpeed !== undefined ? ` mmrcalmpadspeed="${l.calmPadSpeed}"` : ''}/>`);
        }
        emit(4, '</wind>');
      }
      emit(4, `<windmodeltype>${launch.windLevels?.length ? 'MultiLevel' : 'Average'}</windmodeltype>`);
      emit(4, `<launchaltitude>${launch.launchAltitudeM}</launchaltitude>`);
      emit(4, `<launchlatitude>${launch.latitudeDeg}</launchlatitude>`);
      // The Longitude field (weather build, step 3); a blank one writes what it
      // flies, the kernel's and desktop's default −80.6 — the exact line every
      // export carried before the field existed, so those files are unchanged,
      // and the reader takes it back as blank. Only a −80.6 TYPED into the box
      // says so, with typed="true" (desktop reads the number and ignores the
      // attribute), so it reopens typed.
      const lonTyped = typeof launch.longitudeDeg === 'number' && Number.isFinite(launch.longitudeDeg)
        ? launch.longitudeDeg : null;
      emit(4, lonTyped === KERNEL_DEFAULT_LONGITUDE_DEG
        ? `<launchlongitude typed="true">${lonTyped}</launchlongitude>`
        : `<launchlongitude>${lonTyped ?? KERNEL_DEFAULT_LONGITUDE_DEG}</launchlongitude>`);
      // The Earth model the flight flies (`flownGeodeticMethod`; null is the
      // spherical default), in desktop's spelling — so a design left on
      // Spherical Earth writes the very line every export carried before the
      // setting existed, and desktop opens each choice as itself.
      emit(4, `<geodeticmethod>${flownGeodeticMethod(launch) ?? 'spherical'}</geodeticmethod>`);
      // THE PAD AIR THE FLIGHT FLIES — padAir, the one reading the flight and
      // the recovery sizing already share. KELVIN / PASCAL on disk, and they
      // are the values AT THE PAD: desktop builds ExtendedISAModel(launch
      // altitude, T, P) from them. Desktop stores both-or-ISA, so a blank one
      // has to be written as something, and it was SEA LEVEL's (15 °C,
      // 1013.25 hPa) while the flight fills a blank from the site altitude
      // (since v0.122): at 2,682 m with only 30 °C typed, the file re-opened
      // — here and in desktop — at 1.1644 kg/m³ against the 0.83878 flown
      // (weather design review, 2026-09-22). Full precision, and the filled
      // one named in blank="…" — the field padAir filled, whether the user
      // left it blank or typed a value it flies as blank — so the reader keeps
      // it blank (see readLaunchConditions). Both blank (or out of the panel's
      // envelope) is the ISA marker, as before.
      const air = padAir(launch);
      if (air.standard) {
        emit(4, '<atmosphere model="isa"/>');
      } else {
        const flownAsTyped = (v: number | null | undefined, scale: number, offset: number, flown: number): boolean =>
          typeof v === 'number' && flown === v * scale + offset;
        const blank = !flownAsTyped(launch.temperatureC, 1, 273.15, air.temperatureK) ? 'temperature'
          : !flownAsTyped(launch.pressureHPa, 100, 0, air.pressurePa) ? 'pressure' : null;
        emit(4, `<atmosphere model="extendedisa"${blank ? ` blank="${blank}"` : ''}>`);
        emit(5, `<basetemperature>${air.temperatureK}</basetemperature>`);
        emit(5, `<basepressure>${air.pressurePa}</basepressure>`);
        emit(4, '</atmosphere>');
      }
      // The step we ACTUALLY FLEW, so a file exported from here reproduces the
      // numbers this app showed — including in desktop OpenRocket. Blank in the
      // panel means the engine default, which is also the desktop's own
      // RK4SimulationStepper recommendation. (A file imported carrying a finer
      // step was clamped on the way in and its panel field says so, so this
      // writes the clamped value, not the original — which is the honest thing
      // to write, because the clamped value is what produced the results.)
      emit(4, `<timestep>${launch.timeStepS ?? DEFAULT_TIME_STEP_S}</timestep>`);
      const maxTime = flownMaxFlightTimeS(launch);
      emit(4, `<maxtime>${maxTime === DEFAULT_MAX_FLIGHT_TIME_S ? '1200.0' : maxTime}</maxtime>`);
      emit(3, '</conditions>');
      // OpenRocketSaver: extensions follow conditions, before flightdata.
      // Push whole source slices: indenting their lines would change script bytes.
      for (const raw of group?.xml ?? []) lines.push(raw);
      // Sibling of <conditions>, inside <simulation> — the desktop's own
      // placement. Self-closing: run history stores summaries, not series, so
      // there are no <databranch> points to write. Desktop handles that shape
      // explicitly (a branch-less block builds a summary-only FlightData that
      // fills every column of its simulation table and correctly refuses to
      // plot), which is exactly the honest result: it shows the flight WE
      // computed, and it does not pretend to hold a trace it never had.
      if (fdAttrs) emit(3, `<flightdata ${fdAttrs}/>`);
      emit(2, '</simulation>');
    });
  }
  emit(1, '</simulations>');
  const storedMaterials = cleanDocumentMaterials((tree as FlightTree).documentMaterials, notes);
  // Only preserve the document's list. Part materials remain on their parts.
  // OR substitutes spaces for pipes; deduplicate on the resulting trimmed name.
  const normalizedMaterials = storedMaterials.map(m => ({ ...m, name: hasXmlText(m.name) ? m.name.replaceAll('|', ' ') : 'custom' }));
  const emptied = normalizedMaterials.filter(m => !hasXmlText(m.name)).length;
  if (emptied) notes?.push(`Document materials: ${emptied} ${emptied === 1 ? 'entry' : 'entries'} removed because replacing pipes with spaces emptied their names.`);
  const documentMaterials = cleanDocumentMaterials(normalizedMaterials.filter(m => hasXmlText(m.name)));
  if (documentMaterials.length) {
    emit(1, '<docprefs>');
    emit(2, '<docmaterials>');
    for (const m of documentMaterials) {
      const value = `${m.kind.toUpperCase()}|${m.name}|${m.density}${m.group ? `|${m.group}` : ''}`;
      emit(3, `<material>${escapeXml(value)}</material>`);
    }
    emit(2, '</docmaterials>');
    emit(1, '</docprefs>');
  }
  emit(0, '</openrocket>');
  return lines.join('\n') + '\n';
}

// ============================ helpers ============================

/** Dec21:S3a-b1: legacy marks cover both present figures. Paired dry and launch values identify the launch figure. */
function readIncludedMotor(el: XmlElement, node: ComponentNode, notes: string[]): void {
  // The figure belongs to the tag whose text is used, which is the last valid one.
  let only = null as string | null;
  const mark = scalarText(el, ':scope > overrideincludesmotor', notes, null, field => { only = field.getAttribute('figure'); });
  if (!mark) return;
  node[OVERRIDE_INCLUDES_MOTOR] = mark;
  const figures = includedMotorFigures(node, only === 'mass' || only === 'cg' ? only : undefined);
  if (figures) node[STATED_STAGE_FIGURES] = figures;
  else delete node[OVERRIDE_INCLUDES_MOTOR];
}

function includedMotorElement(node: ComponentNode): string | null {
  const figures = includedMotorFigures(node);
  if (!figures) return null;
  const scope = figures.massKg === undefined && numOpt(node, 'overrideMass') !== undefined ? ' figure="cg"'
    : figures.cgM === undefined && numOpt(node, 'overrideCGX') !== undefined ? ' figure="mass"' : '';
  return `<overrideincludesmotor${scope}>${escapeXml(figures.motor)}</overrideincludesmotor>`;
}

/**
 * Mass / CG / Cd overrides and their "applies to all subcomponents" flags.
 *
 * Module-level rather than inline in `base()` because a **stage** carries these
 * too and is built by its own code path — desktop OpenRocket writes
 * {@code <overridemass>} straight under {@code <stage>} for the very common
 * "I weighed the whole rocket" case. Reading them only in `base()` meant a
 * stage-level override was dropped at import: LEM-M2B.ork (beta thread,
 * 2026-08-22) states a weighed 0.6747 kg with subcomponents-override on, and we
 * imported 0.7346 kg — 8.9 % heavy, CG 31 mm aft, for a reason nothing on
 * screen could explain.
 */
function readOverrides(el: XmlElement, node: ComponentNode, notes: string[]): void {
  const om = num(el, 'overridemass', NaN, notes);
  if (!Number.isNaN(om)) node['overrideMass'] = om;
  const ocg = num(el, 'overridecg', NaN, notes);
  if (!Number.isNaN(ocg)) node['overrideCGX'] = ocg;
  const ocd = num(el, 'overridecd', NaN, notes);
  if (!Number.isNaN(ocd)) node['overrideCD'] = ocd;
  // "Override for all subcomponents": per-quantity flags (24.x format);
  // legacy files carry a single <overridesubcomponents> covering all.
  const flags: Record<string, string[]> = {
    overridesubcomponents: ['overrideSubcomponentsMass', 'overrideSubcomponentsCG', 'overrideSubcomponentsCD'],
    overridesubcomponentsmass: ['overrideSubcomponentsMass'], overridesubcomponentscg: ['overrideSubcomponentsCG'],
    overridesubcomponentscd: ['overrideSubcomponentsCD'],
  };
  const value = replayXml<Record<string, boolean>>(el, Array.from(el.children).filter(field => Object.hasOwn(flags, field.tagName)), {}, (raw, field, previous) => {
    if (!/^(true|false)$/i.test(raw.trim())) return undefined;
    return { ...previous, ...Object.fromEntries(flags[field.tagName]!.map(key => [key, raw.trim().toLowerCase() === 'true'])) };
  }, field => invalidNumberNote(el, field.tagName, notes));
  for (const [key, enabled] of Object.entries(value)) {
    if (enabled) node[key] = true;
    else delete node[key];
  }
}

/**
 * A radius that OpenRocket may write as a number OR as the literal `auto`
 * (rings, couplers, bulkheads and engine blocks size themselves off the parent
 * or a sibling mount when automatic). `undefined` means "leave it automatic";
 * a number is the author's explicit dimension.
 *
 * `num()` cannot express this — a bare `auto` parses to NaN and silently
 * becomes the fallback, which is how every explicit ring radius in a .ork was
 * being thrown away on import.
 */
function autoNum(el: XmlElement, tag: string, notes: string[], shown: NumDefault): number | undefined {
  const value = specialNum(el, tag, NaN, 'auto', notes, shown, nonnegative);
  return value === 'auto' || Number.isNaN(value) ? undefined : value;
}

/**
 * Every element OpenRocket 24.12 can write as an automatic dimension, from
 * `core/.../importt/DocumentConfig.java` (the `"auto"` DoubleSetters) and the
 * matching savers. Two shapes exist, and the difference is the whole bug:
 *
 * | element                                    | saver writes    | this reader |
 * |--------------------------------------------|-----------------|-------------|
 * | `BodyTube:radius`                          | `auto <value>`  | resolved    |
 * | `NoseCone:aftradius` (its BASE radius)     | `auto <value>`  | resolved    |
 * | `Transition:foreradius` / `aftradius`      | `auto <value>`  | resolved    |
 * | `MassObject:packedradius`                  | `auto <value>`  | resolved    |
 * | `TubeFinSet:radius`                        | bare `auto`     | kernel      |
 * | `CenteringRing:inner/outerradius`          | bare `auto`     | kernel      |
 * | `Bulkhead` / `TubeCoupler` / `EngineBlock` `:outerradius` | bare `auto` | kernel |
 * | `RecoveryDevice:cd`                        | bare `auto`     | kernel      |
 *
 * "kernel" means the value is left off the node and `ComponentFactory` turns
 * that into `set…Automatic(true)`, which is correct and stays that way.
 * "resolved" means the factory has no automatic path for it, so a bare `auto`
 * has to be turned into a number HERE or the component silently takes a hard
 * fallback — 12 mm for a body tube, which is the defect this exists to fix.
 *
 * OpenRocket 15.03 could write bare `auto` for airframe radii. The 22.02
 * savers append the stored manual radius to the four numbered forms above.
 * From 23.09 the savers append the resolved radius instead (OpenRocket #2096).
 */
/** Component tags that sit on the centreline (kernel `SymmetricComponent`). */
const SYMMETRIC_TAGS = new Set(['nosecone', 'bodytube', 'transition']);

const AUTO_RADIUS_FIELDS = {
  radius: 'outerRadius', foreradius: 'foreRadius', aftradius: 'aftRadius', packedradius: 'packedRadius',
};

function hasAutoRadiusPrefix(raw: string): boolean {
  return /^auto(?:\s|$)/i.test(raw.trim());
}

function boundedDimension(el: XmlElement, key: string, value: number): number {
  const limit = fieldLimit(el.tagName as ComponentType, key);
  return limit ? applyFieldLimit(limit, value) : value;
}

/**
 * `SymmetricComponent.DEFAULT_RADIUS` — what the desktop shows for an automatic
 * radius with no neighbour to take one from. NOT the 12 mm this reader falls
 * back to for a missing tag; that fallback is ours and stays where it is.
 */
const DEFAULT_AUTO_RADIUS = 0.025;

/**
 * `MassObject()`'s own radius, 12.5 mm — what every mass object (a mass
 * component too, built with `MassComponent()`) keeps when its automatic radius
 * finds a cavity of none: `MassObject.getAutoRadius` takes the 0 as no answer.
 */
const MASS_OBJECT_RADIUS = 0.0125;

/** An automatic radius that could not be resolved from any neighbour. */
const UNRESOLVED = -1;

interface AutoRadii {
  /** `BodyTube.getAutoOuterRadius()`. */
  bodyTube(el: XmlElement): number;
  /** `Transition.getAutoAftRadius()` — and a nose cone's automatic BASE radius. */
  aft(el: XmlElement): number;
  /** `Transition.getAutoForeRadius()`. */
  fore(el: XmlElement): number;
  /** `MassObject.getMaxParentRadius()` — the cavity the mass sits in. */
  packed(el: XmlElement): number;
  lostAssemblyAnchor(el: XmlElement, stored: number): boolean;
}

function readAssemblyRadius(el: XmlElement, notes?: string[]): { value: number; method: string } | null {
  return replayXml<{ value: number; method: string } | null>(el, ':scope > radiusoffset', null, (raw, field) => {
    const value = parseDecimal(raw);
    if (!Number.isFinite(value)) return undefined;
    const method = field.getAttribute('method')?.trim() ?? 'surface';
    return { value, method: ['free', 'surface', 'coaxial', 'relative'].includes(method) ? method : 'surface' };
  }, () => {
    if (notes) invalidNumberNote(el, 'radiusoffset', notes, 'keeping the previous or default radius position');
  });
}

/**
 * Resolves an automatic radius from the neighbouring component the way the
 * desktop does, working on the XML directly (the DOM already has every
 * neighbour; the editor tree does not exist yet at read time).
 *
 * Mirrors `BodyTube.getAutoOuterRadius` / `Transition.getAutoFore|AftRadius`
 * and the `getFront|RearAutoRadius` pair they call: a component asked for the
 * face it presents to its neighbour answers with a stated number, or chains on
 * to ITS neighbour when it is automatic too, or gives up (`UNRESOLVED`).
 *
 * A CHAIN of automatic tubes therefore chains all the way to its anchor —
 * 24.12 does NOT stop at the first automatic neighbour and fall through to
 * DEFAULT_RADIUS. Worth spelling out, because `BodyTube.java:95` reads as
 * though it should: `if (c != null && !c.usesNextCompAutomatic())`. That is a
 * circularity guard, not a "skip automatic neighbours" guard —
 * for a BODY TUBE neighbour, `usesNextCompAutomatic()` is
 * `isOuterRadiusAutomatic() && refComp == getNextSymmetricComponent()`
 * (`BodyTube.java:172-174`), so it fires only when that neighbour already
 * took ITS radius from us. (A transition or nose cone neighbour overrides it
 * as a plain `isAftRadiusAutomatic()` — `Transition.java:281-284` — so there
 * the guard IS a skip; it just changes nothing, because
 * `Transition.getFrontAutoRadius` returns -1 in exactly that case,
 * `Transition.java:263-267`.) The neighbour can only
 * have done that at `BodyTube.java:99-104`, reached only after its own forward
 * walk came back < 0 — so `front()` below returns `UNRESOLVED` for it anyway,
 * and the visited set lands on the same answer without a `refComp` field of
 * our own. The walk that actually chains is `BodyTube.getFrontAutoRadius`
 * (`BodyTube.java:216-227`), which recurses through automatic neighbours with
 * no guard at all until it reaches a stated radius.
 *
 * The desktop's own output settles it. `docs/User files/TRF RASAero Files/
 * 38mm Min.ork`, creator "OpenRocket 23.09", is a nose cone of aftradius
 * 0.02032 followed by THREE chained automatic tubes, and 23.09 saved
 * `<radius>auto 0.02032</radius>` on all three — not `auto 0.025` on the last
 * two. Replaying 24.12's algorithm, refComp field and all, across every .ork
 * in this repo (50 automatic dimensions) agrees with this resolver on all 50
 * and reproduces every value the desktop had stored.
 *
 * Two KINDS of desktop degeneracy are NOT reproduced:
 * `Transition.getRearAutoRadius` on an un-flipped nose cone hands back 0
 * instead of -1 (see `rear` below), and both `Transition.getForeRadius`
 * (`Transition.java:73-92`) and `getAftRadius` (`Transition.java:167-187`)
 * pass a -1 out of their auto-getter through unclamped. Either would put a zero or negative radius on a
 * component. This reader answers `UNRESOLVED` for both, which becomes
 * DEFAULT_AUTO_RADIUS and the "no neighbour" note instead.
 */
function makeAutoRadii(rocketEl: XmlElement, legacyAutoRadius: boolean): AutoRadii {
  // Centreline chains. The rocket's axial stages share ONE chain — desktop's
  // getPreviousSymmetricComponent walks across stage boundaries — while a
  // parallel stage or pod set gets its own, with the body tube it hangs off
  // standing in for the component ahead of its first child.
  const pos = new Map<XmlElement, { chain: XmlElement[]; i: number; owner: XmlElement | null; assembly?: XmlElement }>();
  const starts = new Map<XmlElement, number>();
  const lengths = new Map<XmlElement, number>();
  const symChildren = (asm: XmlElement): XmlElement[] => {
    const wrap = asm.querySelector(':scope > subcomponents');
    return wrap ? Array.from(wrap.children).filter((c) => SYMMETRIC_TAGS.has(c.tagName)) : [];
  };
  const register = (chain: XmlElement[], owner: XmlElement | null, assembly?: XmlElement): void => {
    chain.forEach((el, i) => pos.set(el, { chain, i, owner, assembly }));
    if (!legacyAutoRadius) return;
    const sizes = chain.map(el => {
      const fallback = el.tagName === 'bodytube' ? 0.2 : el.tagName === 'nosecone' ? 0.07 : 0.04;
      const length = boundedDimension(el, 'length', replayXml(el, ':scope > length', fallback, raw => {
        const value = parseDecimal(raw);
        return Number.isFinite(value) ? value : undefined;
      }));
      lengths.set(el, length);
      return length;
    });
    let x = 0;
    if (owner && assembly) {
      const position = readPosition(assembly) ?? { method: 'bottom', offset: 0 };
      const hostStart = starts.get(owner) ?? 0;
      const top = position.method === 'absolute' ? position.offset - hostStart
        : startFromPosition(position, sizes.reduce((sum, length) => sum + length, 0), lengths.get(owner) ?? 0);
      x = hostStart + (Math.abs(top) < 1e-6 ? 0 : top);
    }
    chain.forEach((el, i) => {
      starts.set(el, x);
      x += sizes[i]!;
    });
  };
  register(
    Array.from(rocketEl.querySelectorAll(':scope > subcomponents > stage'))
      .flatMap((s) => symChildren(s)),
    null);
  for (const asm of Array.from(rocketEl.querySelectorAll('parallelstage, podset, boosterset'))) {
    const grandparent = asm.parentElement?.parentElement ?? null;
    register(
      symChildren(asm),
      grandparent && SYMMETRIC_TAGS.has(grandparent.tagName) ? grandparent : null, asm);
  }

  const assemblyOnAxis = new Map<XmlElement, boolean>();
  const onAxis = (tube: XmlElement): boolean => {
    const p = pos.get(tube);
    if (!p?.owner || !p.assembly) return true;
    const cached = assemblyOnAxis.get(p.assembly);
    if (cached !== undefined) return cached;
    const { method, value } = readAssemblyRadius(p.assembly) ?? { method: 'relative', value: 0 };
    const hostRadius = p.owner.tagName === 'bodytube' && method !== 'coaxial' && method !== 'free'
      ? outerRadius(p.owner) : 0;
    const inline = inlineAssemblyRadius(method, value, hostRadius);
    assemblyOnAxis.set(p.assembly, inline);
    return inline;
  };
  const prevOf = (el: XmlElement): XmlElement | null => {
    for (let current: XmlElement | null = el; current; ) {
      const p = pos.get(current);
      if (!p) return null;
      if (p.i > 0) return p.chain[p.i - 1]!;
      if (!legacyAutoRadius || !p.owner || !p.assembly) return p.owner;
      if (!onAxis(current) || !onAxis(p.owner)) return null;
      if ((starts.get(current) ?? 0) > (starts.get(p.owner) ?? 0)) return p.owner;
      current = p.owner;
    }
    return null;
  };
  const nextOf = (el: XmlElement): XmlElement | null => {
    const p = pos.get(el);
    if (!p) return null;
    return p.i + 1 < p.chain.length ? p.chain[p.i + 1]! : null;
  };

  /**
   * A radius that can anchor a neighbour's automatic setting. For 22.02, the
   * stored automatic number only belongs to that part as its own fallback.
   */
  const stated = (el: XmlElement, tag: string, allowStoredFallback = false): number | null => {
    // parseDecimal, like num() below: the neighbour's radius must read the
    // way the neighbour's own node reads it.
    const ringRadius = (tag === 'outerradius' || tag === 'innerradius')
      && ['centeringring', 'bulkhead', 'tubecoupler', 'engineblock'].includes(el.tagName);
    const automatic = SYMMETRIC_TAGS.has(el.tagName) && ['radius', 'aftradius', 'foreradius'].includes(tag);
    return replayXml<number | null>(el, `:scope > ${tag}`, null, raw => {
      const t = raw.trim();
      if ((ringRadius || automatic) && t.toLowerCase() === 'auto') return null;
      const v = automatic ? automaticDimensionNumber(t) : parseDecimal(t);
      if (!Number.isFinite(v) || (ringRadius && !nonnegative(v))) return undefined;
      return automatic && legacyAutoRadius && !allowStoredFallback && hasAutoRadiusPrefix(t) ? null : v;
    });
  };

  // The two walks below are LOOPS with a per-element memo, not recursion.
  // Audit 2026-09-22: recursive and unmemoised, a chain of bare-`auto` tubes
  // was walked afresh from every tube in it — O(n²) DOM queries, with the
  // recursion as deep as the chain: 4,000 tubes (420 KB) took 7.7 s with the
  // anchor ahead of them and 15.6 s with it behind, and 8,000 overflowed the
  // stack. A walk's answer depends only on where it starts — backward it can
  // reach only predecessors and the chains of enclosing assemblies, forward
  // only successors, so the caller's own element is never on its path — so
  // each element's answer is computed once and reused by every later walk
  // that passes it. `seen` stays as the cycle guard it always was, and a walk
  // that ends on it is not memoised, so the memo never outlives its caller.
  const frontMemo = new Map<XmlElement, number>();
  const rearMemo = new Map<XmlElement, number>();
  const walk = (start: XmlElement, seen: Set<XmlElement>, memo: Map<XmlElement, number>,
      step: (el: XmlElement) => XmlElement | null, answer: (el: XmlElement) => number | null): number => {
    const path: XmlElement[] = [];
    let r = UNRESOLVED;
    let cyclic = false;
    for (let el: XmlElement | null = start; el; el = step(el)) {
      const known = memo.get(el);
      if (known !== undefined) { r = known; break; }
      if (seen.has(el)) { cyclic = true; break; } // cyclic auto chain — desktop's refComp guard
      seen.add(el);
      path.push(el);
      const a = answer(el);
      if (a !== null) { r = a; break; }
    }
    if (!cyclic) for (const el of path) memo.set(el, r);
    return r;
  };

  /**
   * A TAIL CONE (`<isflipped>true`): its <aftradius> is still its BASE, but the
   * base faces FORWARD and the point aft (NoseCone.setFlipped).
   */
  const flippedNose = (el: XmlElement): boolean =>
    el.tagName === 'nosecone' && text(el, ':scope > isflipped')?.toLowerCase() === 'true';

  /** `getFrontAutoRadius()` — the face this component shows to the one BEHIND it. */
  const front = (el: XmlElement, seen: Set<XmlElement>): number => walk(el, seen, frontMemo, prevOf,
    // A body tube states its radius or defers to the one ahead (null: keep
    // walking); anything else answers with its aft face, stated or not — a
    // tail cone's being its POINT, no face to take a radius from (the answer
    // rearFace gives for an ordinary nose cone's point, below).
    (e) => e.tagName === 'bodytube' ? stated(e, 'radius')
      : flippedNose(e) ? UNRESOLVED
        : stated(e, 'aftradius') ?? UNRESOLVED);

  /** `getRearAutoRadius()` — the face this component shows to the one AHEAD of it. */
  const rear = (el: XmlElement, seen: Set<XmlElement>): number => walk(el, seen, rearMemo, nextOf, rearFace);
  function rearFace(el: XmlElement): number | null {
    if (el.tagName === 'bodytube') return stated(el, 'radius');
    // A tail cone shows the part ahead of it its BASE.
    if (flippedNose(el)) return stated(el, 'aftradius') ?? UNRESOLVED;
    // A DELIBERATE DEVIATION from 24.12, not a mirror of it. An un-flipped
    // nose cone's fore radius is 0 and NOT automatic (`NoseCone
    // .resetForeRadius`, NoseCone.java:276-278), so `Transition
    // .getRearAutoRadius` (Transition.java:270-274) hands back that 0 rather
    // than -1 — and 0 is not < 0, so on the desktop a tube placed AHEAD of a
    // nose cone silently ends up with a ZERO radius. We answer UNRESOLVED,
    // which becomes the 25 mm DEFAULT_AUTO_RADIUS plus the "no neighbour"
    // note: a degenerate design the user is told about beats one they are not.
    if (el.tagName === 'nosecone') return UNRESOLVED;
    return stated(el, 'foreradius') ?? UNRESOLVED;
  }

  const bodyTube = (el: XmlElement): number => {
    const p = prevOf(el);
    const ahead = p ? front(p, new Set([el])) : UNRESOLVED;
    if (ahead > 0) return ahead;
    const n = nextOf(el);
    const behind = n ? rear(n, new Set([el])) : UNRESOLVED;
    return behind > 0 ? behind : UNRESOLVED;
  };
  const aft = (el: XmlElement): number => {
    const n = nextOf(el);
    const r = n ? rear(n, new Set([el])) : UNRESOLVED;
    return r > 0 ? r : UNRESOLVED;
  };
  const fore = (el: XmlElement): number => {
    const p = prevOf(el);
    const r = p ? front(p, new Set([el])) : UNRESOLVED;
    return r > 0 ? r : UNRESOLVED;
  };
  // A packed object uses its host's resulting size, including the host's own
  // stored fallback when the host cannot resolve a neighbour.
  const resolved = (el: XmlElement, tag: keyof typeof AUTO_RADIUS_FIELDS,
      resolve: (el: XmlElement) => number, fallback = UNRESOLVED): number => {
    const value = stated(el, tag);
    if (value !== null) return value;
    const r = resolve(el);
    if (r !== UNRESOLVED) return r;
    const stored = legacyAutoRadius ? stated(el, tag, true) : null;
    return stored === null ? fallback : boundedDimension(el, AUTO_RADIUS_FIELDS[tag], stored);
  };
  const outerRadius = (tube: XmlElement): number =>
    boundedDimension(tube, 'outerRadius',
      resolved(tube, 'radius', el => el.querySelector(':scope > radius') ? bodyTube(el) : 0.012, DEFAULT_AUTO_RADIUS));
  /** `BodyTube.getInnerRadius()`: the bore of a body tube, its own radius resolved as `packed` below describes. */
  const tubeBore = (tube: XmlElement): number => {
    // A SOLID tube (<thickness>filled</thickness>) has no cavity:
    // BodyTube.getInnerRadius is 0, which MassObject.getAutoRadius takes
    // as no answer and keeps the device's own radius — what autoDim does
    // with a 0. The word `filled` read as no wall gave the full radius.
    const thickness = specialNum(tube, 'thickness', 0.002, 'filled');
    if (thickness === 'filled') return 0;
    const r = outerRadius(tube);
    const wall = boundedDimension(tube, 'thickness', thickness);
    return r > 0 ? Math.max(r - wall, 0) : UNRESOLVED;
  };
  /**
   * `RingComponent.getInnerRadius()` of an inner tube, tube coupler or engine
   * block: its outer radius less its wall. A coupler's or engine block's outer
   * radius is automatic in every file desktop writes — a BARE `auto`, 24.12
   * included — and `ThicknessRingComponent.getOuterRadius` (:40-51) then takes
   * the bore of the part it sits in. Until batch 6 this stopped at the bare
   * `auto`, so a mass inside a coupler took this reader's 5 mm (a chute its
   * 12.5 mm) and a "no neighbour" note. A loop up through couplers nested in
   * couplers, not recursion. In a nose cone or transition the bore varies
   * along the part (desktop takes the narrower end of the coupler's span), so
   * it stays unresolved there, as before.
   */
  const ringBore = (ring: XmlElement): number => {
    let wall = 0;
    for (let el: XmlElement | null = ring; el; ) {
      // An omitted wall is read exactly as the importer reads it: 0 for a coupler or engine block (desktop OR's
      // constructor wall, clamped to the 0 outer radius it has before any parent), else the kernel default.
      const omitted = el.tagName === 'engineblock' || el.tagName === 'tubecoupler' ? 0 : kernelDefault(el.tagName, 'thickness') ?? 0.0005;
      wall += boundedDimension(el, 'thickness', stated(el, 'thickness') ?? omitted);
      const outer = stated(el, 'outerradius') ?? (el.tagName === 'innertube' ? 0.0095 : null);
      if (outer !== null) return Math.max(boundedDimension(el, 'outerRadius', outer) - wall, 0);
      const host: XmlElement | null = el.parentElement?.parentElement ?? null;
      if (host?.tagName === 'bodytube') {
        const bore = tubeBore(host);
        return bore === UNRESOLVED ? UNRESOLVED : Math.max(bore - wall, 0);
      }
      el = host?.tagName === 'tubecoupler' || host?.tagName === 'innertube' ? host : null;
    }
    return UNRESOLVED;
  };
  const packed = (el: XmlElement): number => {
    const owner = el.parentElement?.parentElement ?? null;
    if (!owner) return UNRESOLVED;
    switch (owner.tagName) {
      // An owner whose OWN radius cannot be resolved is the size the reader
      // gives it (board Tier 2, v0.148's claim check), never the device's own
      // fallback: for a body tube that is desktop's DEFAULT_RADIUS
      // (BodyTube.getAutoOuterRadius), so its bore is 25 mm less the wall; a
      // nose cone or transition desktop leaves at -1, a negative size it hands
      // the device unclamped, and the reader draws at the same 25 mm (the
      // deviation documented above makeAutoRadii), so the device packs to the
      // part it is drawn in.
      case 'nosecone': {
        // The base: from the part behind, or on a tail cone the part ahead.
        const base = resolved(owner, 'aftradius', flippedNose(owner) ? fore : aft);
        return base === UNRESOLVED ? DEFAULT_AUTO_RADIUS : base;
      }
      case 'transition': {
        const f = resolved(owner, 'foreradius', fore);
        const a = resolved(owner, 'aftradius', aft);
        return Math.max(f, a) > 0 ? Math.max(f, a) : f === UNRESOLVED && a === UNRESOLVED ? DEFAULT_AUTO_RADIUS : UNRESOLVED;
      }
      case 'bodytube':
        return tubeBore(owner);
      case 'innertube':
      case 'tubecoupler':
      case 'engineblock':
        return ringBore(owner);
      case 'centeringring':
      case 'bulkhead':
        return stated(owner, 'innerradius') ?? UNRESOLVED;
      default:
        return UNRESOLVED;
    }
  };
  const lostAssemblyAnchor = (el: XmlElement, stored: number): boolean => {
    const owner = pos.get(el)?.owner;
    if (!legacyAutoRadius || !owner) return false;
    const oldRadius = front(owner, new Set([el]));
    return oldRadius > 0 && !noticeEqual(oldRadius, stored);
  };
  return { bodyTube, aft, fore, packed, lostAssemblyAnchor };
}

/**
 * A recovery device's `<cd>`: a number, or the literal `auto` (desktop's
 * `RecoveryDevice.setCDAutomatic`, which the kernel factory honours by leaving
 * the field off). Anything else is dropped — `parseDecimal("auto 0.8")` is NaN,
 * and a NaN drag coefficient reaches the descent solver.
 */
function readAutoCd(el: XmlElement, node: ComponentNode, notes: string[]): void {
  const value = replayXml<number | null>(el, ':scope > cd', null, raw => {
    if (/^auto$/i.test(raw.trim())) return null;
    const v = parseDecimal(raw);
    return Number.isFinite(v) && v >= 0 ? v : undefined;
  }, () => invalidNumberNote(el, 'cd', notes));
  if (value !== null) node['cd'] = value;
}

const invalidNumberNotes = new WeakMap<string[], Set<string>>();
function noteInvalidNumber(notes: string[], note: string): void {
  let seen = invalidNumberNotes.get(notes);
  if (!seen) {
    seen = new Set<string>();
    invalidNumberNotes.set(notes, seen);
  }
  if (seen.has(note)) return;
  seen.add(note);
  cautionNote(notes, 'I04.invalid-number', note);
}

/** Match num's diagnostics for values dropped outside it (audit 2026-10-11, S1a-3/S1a-4). */
function invalidNumberNote(el: XmlElement, tag: string, notes: string[], action = 'the value was not used'): void {
  const label = numberOwner(el, notes);
  const note = `“${noteField(label)}”: invalid <${tag}> value; ${action}.`;
  noteInvalidNumber(notes, note);
}

/**
 * What a num() fallback is, for its note: a quantity printed in the user's
 * units, file degrees, or a sentinel that is never used. Without one the
 * fallback prints as the bare number (zero and unitless fallbacks).
 */
type NumDefault = readonly ['length' | 'motorDimensions' | 'altitude' | 'mass', UnitSelection] | 'degrees' | 'radians' | 'seconds';

/** Replay numeric and keyword setters together; malformed occurrences change neither. */
function specialNum<T extends string>(el: XmlElement, tag: string, fallback: number, keyword: T,
    notes?: string[], shown?: NumDefault, valid?: (value: number) => boolean): number | T {
  let retained = false;
  return replayXml<number | T>(el, `:scope > ${tag}`, fallback, raw => {
    const parsed = parseDecimal(raw);
    const value = raw.trim().toLowerCase() === keyword ? keyword
      : Number.isFinite(parsed) && (!valid || valid(parsed)) ? parsed : undefined;
    if (value !== undefined) retained = true;
    return value;
  }, (_field, value) => {
    if (notes) invalidNumberNote(el, tag, notes, typeof value === 'string'
      ? `keeping the previous ${keyword} setting` : fallbackAction(value, shown, retained));
  });
}

function readThickness(el: XmlElement, node: ComponentNode, notes: string[], shown: NumDefault): void {
  const value = specialNum(el, 'thickness', 0.002, 'filled', notes, shown);
  if (value === 'filled') node['filled'] = true;
  else node['thickness'] = value;
}

function fallbackAction(fallback: number, shown?: NumDefault, retained: boolean | 'inherited' = false): string {
  if (Array.isArray(shown) && shown[0] === 'motorDimensions' && fallback === 0) return 'this dimension does not restrict the motor match. Check the matched motor before flying';
  if (!Number.isFinite(fallback)) return 'the value was not used';
  const action = retained === 'inherited' ? 'keeping the previous or default value'
    : retained ? 'keeping the previous value' : 'using the default';
  if (shown === 'seconds') return `${action} (${noticeNumber(fallback)} s)`;
  if (shown === 'degrees') return `${action} (${noticeQuantity('angle', radiansFromDegrees(fallback), '°')})`;
  if (shown === 'radians') return `${action} (${noticeQuantity('angle', fallback, '°')})`;
  return `${action} (${shown ? noticeQuantity(shown[0], fallback, shown[1], { parenthesized: true }) : fallback})`;
}

const positive = (value: number) => value > 0;
const nonnegative = (value: number) => value >= 0;
const boundedCount = (value: number) => value >= 1 && value <= 1000;

function num(el: XmlElement, tag: string, fallback: number, notes: string[], shown?: NumDefault, options?: {
  inherited?: boolean;
  integer?: boolean;
  fields?: XmlElement[];
  valid?: (value: number) => boolean;
}): number {
  let retained: boolean | 'inherited' = options?.inherited ? 'inherited' : false;
  return replayXml(el, options?.fields ?? `:scope > ${tag}`, fallback, raw => {
    const t = raw.trim();
    // Other automatic dimensions use autoDim/autoNum; tube fins leave bare
    // auto to the kernel. Ordinary numeric fields must be one decimal value.
    const automatic = el.tagName === 'tubefinset' && tag === 'radius';
    if (automatic && t.toLowerCase() === 'auto') {
      retained = true;
      return fallback;
    }
    const parsed = parseDecimal(t);
    // IntSetter uses Integer.parseInt, including Java's signed 32-bit range.
    const v = options?.integer && (!/^[+-]?\d+$/.test(t) || parsed < -2147483648 || parsed > 2147483647) ? NaN : parsed;
    if (Number.isFinite(v) && (!options?.valid || options.valid(v))) {
      retained = true;
      // Named configuration heights live outside the tree sanitizer too.
      const key = tag === 'deployaltitude' ? 'deployAltitude' : tag === 'separationaltitude' ? 'separationAltitude' : null;
      const limit = key ? fieldLimit(key === 'deployAltitude' ? 'parachute' : 'stage', key) : undefined;
      if (limit) {
        const bounded = applyFieldLimit(limit, v);
        if (bounded !== v) noteInvalidNumber(notes, `The file's <${tag}> was outside the displayable altitude range; it was limited. Check deployment and separation before flying.`);
        return bounded;
      }
      return v;
    }
    return undefined;
  }, (field, value) => invalidNumberNote(el, field.tagName, notes, fallbackAction(value, shown, retained)));
}

function int(el: XmlElement, tag: string, fallback: number, notes: string[], valid?: (value: number) => boolean): number {
  return num(el, tag, fallback, notes, undefined, { integer: true, valid });
}

function finCount(el: XmlElement, fallback: number, notes: string[]): number {
  const fields = Array.from(el.children).filter(field => field.tagName === 'instancecount' || field.tagName === 'fincount');
  return num(el, 'fincount', fallback, notes, undefined, { integer: true, fields });
}

const SCALAR_ENUM_KEYS = lookupTable<string>({
  shape: 'shape', finish: 'finish', crosssection: 'crossSection', masscomponenttype: 'massComponentType',
  airfoilsection: 'airfoilSection', fairingforeshape: 'fairingForeShape', fairingaftshape: 'fairingAftShape',
  dragclass: 'dragClass',
});
const SCALAR_ENUMS = lookupTable<readonly string[]>({
  finish: FIELDS.nosecone.find(field => field.key === 'finish')?.options?.map(([value]) => value) ?? [],
  deployevent: ['ejection', 'apogee', 'altitude', 'launch', 'never', 'lowerstageseparation'],
  separationevent: ['ejection', 'burnout', 'upperignition', 'ignition', 'launch', 'apogee', 'altitudeascending', 'altitudedescending', 'never'],
  ignitionevent: ['automatic', 'launch', 'ejectioncharge', 'burnout', 'never'],
  referencetype: ['maximum', 'nosecone', 'custom'], geodeticmethod: ['flat', 'spherical', 'wgs84'],
  windmodeltype: ['average', 'multilevel'], type: ['single', 'reload', 'hybrid', 'unknown'],
  clusterconfiguration: ['single', ...Object.keys(CLUSTER_POINTS)],
  fairingshape: ['streamlined', 'halfround', 'box'], rasaerohardware: ['railguide', 'launchshoe'],
  rasaeropart: ['fincan', 'fincanliner'],
});
const BOOLEAN_TAGS = new Set(['isflipped', 'shapeclipped', 'aftshouldercapped', 'foreshouldercapped',
  'caseairframe', 'mmrsim-bore-assumed', 'holedbulkhead', 'conformal', 'launchguideallowance', 'launchintowind',
  BASE_DRAG_DECLARATION_TAG]);
// Keep each field's existing spelling policy. In particular, a deployment
// event must never validate after underscore removal and then store the raw
// text: the deployment bridge only folds case and would fly ejection instead.
const CANONICAL_SCALAR_ENUMS = new Set(['airfoilsection', 'separationevent', 'ignitionevent']);
const EXACT_SCALAR_ENUMS = new Set(['clusterconfiguration', 'fairingshape', 'fairingforeshape', 'fairingaftshape',
  'dragclass', 'rasaerohardware', 'rasaeropart', 'referencetype', 'type']);

/** All importer text reads use the same replay as numeric and atomic setters. */
function scalarText(el: XmlElement, selector: string | readonly [XmlElement], notes?: string[], fallback: string | null = null,
  onValid?: (field: XmlElement) => void, hasNote?: (note: string) => boolean): string | null {
  const tag = typeof selector === 'string' ? selector.split('>').at(-1)!.trim() : selector[0].tagName;
  const key = SCALAR_ENUM_KEYS[tag];
  const values = SCALAR_ENUMS[tag] ?? (key ? ENUM_LIMITS[el.tagName]?.[key]?.values
    ?? FIELDS[el.tagName as ComponentType]?.find(f => f.key === key)?.options?.map(([v]) => v) : undefined);
  return replayXml<string | null>(el, selector, fallback, (raw, field) => {
    const t = raw.trim();
    if (BOOLEAN_TAGS.has(tag)) return /^(true|false)$/i.test(t) ? t.toLowerCase() : undefined;
    const known = !values ? t : CANONICAL_SCALAR_ENUMS.has(tag) ? canonicalEnum(values, t)
      : values.find(v => v === (EXACT_SCALAR_ENUMS.has(tag) ? t : t.toLowerCase()));
    if (known == null) return undefined;
    onValid?.(field);
    return tag === 'deployevent' ? t : known;
  }, (field, previous) => {
    if (!notes) return;
    const raw = field.textContent?.trim() ?? '';
    const owner = numberOwner(el, notes);
    let note = `“${noteField(owner)}”: invalid <${tag}> value “${noteField(raw)}”; keeping the previous or default setting. Check the imported settings before flying.`;
    if (tag === 'separationevent') note = `“${noteField(['stage', 'parallelstage', 'boosterset', 'separationconfiguration'].includes(owner) ? 'Stage' : owner)}”: unknown separation event “${noteField(raw)}” was ignored; the stage's event was kept (${noteField(previous ?? 'ejection')}). Check separation before flying.`;
    if (tag === 'clusterconfiguration') note = `Motor mount “${noteField(owner)}”: cluster pattern “${noteField(raw)}” is not one this app knows, so the mount keeps its previous pattern or a single tube.`;
    if (tag === 'airfoilsection' && previous === null) note = `“${noteField(owner)}”: supersonic airfoil section “${noteField(raw)}” is not one the simulation knows — it now uses the classic cross-section drag.`;
    if (tag === 'crosssection' && previous === null) note = `“${noteField(owner)}”: Cross section “${noteField(raw)}” is not one the simulation knows — it now uses a square cross-section, which is what the simulation was already using.`;
    if (tag === 'geodeticmethod') {
      let root = el;
      while (root.parentElement) root = root.parentElement;
      const opensOn = previous ? `the previous ${noteField(previous)} model`
        : isAppCreator(root.getAttribute('creator')) ? 'Spherical Earth' : 'Flat Earth, as desktop OpenRocket opens it';
      note = `This design's simulation names the geodetic model “${noteField(raw)}”, which neither this app `
        + `nor desktop OpenRocket knows. It opens on ${opensOn}; Geodetic calculations, in the Launch panel, changes it.`;
    }
    if (tag === 'ignitionevent') note = `Motor ${noteField(owner)}: the file's ignition event “${noteField(raw)}” is not one OpenRocket knows, so it ${previous === null ? 'lights on Automatic' : 'keeps its previous ignition event'}. Desktop OpenRocket ignores it too, with a warning.`;
    if (!(hasNote?.(note) ?? notes.includes(note))) cautionNote(notes, tag === 'ignitionevent' ? 'I11.ignition-event'
      : tag === 'separationevent' ? 'I21.separation-event' : tag === 'geodeticmethod' ? 'I24.geodetic-unknown'
        : tag === 'crosssection' && previous === null ? 'I04.limits' : 'I04.enum', note);
  });
}

// Diagnostic/automatic-radius lookups have no note sink; actual setters do.
function text(el: XmlElement, selector: string, notes?: string[]): string | null {
  return scalarText(el, selector, notes);
}

function rawText(el: XmlElement, selector: string, notes: string[]): string | null {
  return xmlRawText(el, selector, field => {
    const note = `“${noteField(numberOwner(el, notes))}”: invalid <${noteField(field.tagName)}> value; keeping the previous or default text.`;
    if (!notes.includes(note)) cautionNote(notes, 'I04.enum', note);
  }, selector === ':scope > comment');
}

function zeroBulkMaterial(el: XmlElement): boolean {
  const material = readMaterial(el, 'bulk');
  return material?.density === 0
    && !Number.isFinite(num(el, 'overridemass', NaN, []))
    && !['podset', 'parallelstage', 'boosterset', 'parachute', 'streamer', 'shockcord',
      'masscomponent', 'fairing', 'protuberance'].includes(el.tagName);
}

/** A material setter owns its density, name and group together. */
interface OrkMaterial {
  density: number;
  name?: string;
  group?: string;
  field: XmlElement;
}

function readMaterial(el: XmlElement, kind: 'bulk' | 'surface' | 'line', notes?: string[],
    selector = ':scope > material', invalidAction?: string): OrkMaterial | null {
  return replayXml<OrkMaterial | null>(el, selector, null, (raw, field) => {
    if ((field.getAttribute('type') ?? kind) !== kind) return undefined;
    const density = parseDecimal(field.getAttribute('density'));
    if (!(Number.isFinite(density) && density >= 0)) return undefined;
    const name = raw.trim();
    const group = field.getAttribute('group');
    return { density, field, ...(name.toLowerCase() !== 'custom' ? { name } : {}), ...(group ? { group } : {}) };
  }, (field, previous) => {
    if (!notes) return;
    if ((field.getAttribute('type') ?? kind) !== kind) {
      const specification = field.tagName === 'filletmaterial' ? 'fillet material type' : 'material type';
      const note = `“${noteField(numberOwner(el, notes))}”: ${specification} “${noteField(field.getAttribute('type') ?? '')}” on “${noteField(field.textContent ?? '')}” is not ${kind} and was ignored. The previous or default material is used instead and will be saved; check ${kind === 'bulk' ? 'part' : 'recovery'} mass before flying.`;
      if (!notes.includes(note)) cautionNote(notes, 'I21.material-type', note);
    } else invalidNumberNote(el, `${field.tagName} density`, notes, previous ? 'keeping the previous material' : invalidAction);
  });
}

/** Surface/line material density+name for recovery devices and cords. */
function readSoftMaterial(el: XmlElement, node: ComponentNode, kind: 'surface' | 'line',
    densityKey: string, nameKey: string, notes: string[], selector = ':scope > material'): void {
  const m = readMaterial(el, kind, notes, selector);
  if (!m) return;
  node[densityKey] = m.density;
  if (m.name) node[nameKey] = m.name;
}

/**
 * Explicit ring/coupler/bulkhead/engine-block radii. OpenRocket writes these
 * as numbers whenever the author sized the part by hand and `auto` otherwise;
 * we read neither, so every hand-set dimension was replaced by our automatic
 * value. On CT-Concep98-External-Fincan.ork (beta thread) that changed the dry
 * mass and moved the CG, and one centering ring whose file says
 * `<innerradius>auto</innerradius>` next to an explicit outer radius became a
 * solid disk. Saving then wrote `auto` back over the author's numbers.
 */
function readRingRadii(el: XmlElement, node: ComponentNode, notes: string[], units: UnitSelection): void {
  const or = autoNum(el, 'outerradius', notes, ['length', units]);
  if (or !== undefined) node['outerRadius'] = or;
  const ir = autoNum(el, 'innerradius', notes, ['length', units]);
  if (ir !== undefined) node['innerRadius'] = ir;
}

/**
 * <instancecount>/<instanceseparation>.
 *
 * CenteringRing and Bulkhead are LineInstanceable and LaunchLug/RailButton are
 * Instanceable, so OpenRocket writes these for all four. Neither was read, and
 * export hard-wrote 1 / 0.0 — so a motor mount declared as one CenteringRing
 * with instancecount 3 came back from a save as a single ring, permanently
 * losing two-thirds of that structural mass from the user's own file. The file
 * now keeps all N. Lugs and rail buttons are drawn, weighed and flown as N
 * since v0.089 (ComponentFactory.applyLineInstances). Rings and bulkheads now
 * fly N copies too; the import note retains the single-copy drawing limit.
 */
function readInstances(el: XmlElement, node: ComponentNode, notes: string[]): void {
  const count = int(el, 'instancecount', 1, notes, value => value >= 1);
  if (count > 1) node['instanceCount'] = count;
  const sep = num(el, 'instanceseparation', 0, notes);
  if (sep !== 0) node['instanceSeparation'] = sep;
}

/**
 * RASAero feature #4: supersonic airfoil section (our extension tags — the
 * desktop loader warns on unknown elements and continues, so files stay
 * openable there). Absent tags leave the classic cross-section behavior.
 */
function readAirfoil(el: XmlElement, node: ComponentNode, notes: string[], units: UnitSelection, zeroDensityFillets: string[]): void {
  const section = text(el, ':scope > airfoilsection', notes);
  if (section) node['airfoilSection'] = section;
  const led = num(el, 'airfoillediamond', 0, notes, ['length', units], { valid: nonnegative });
  if (led > 0) node['airfoilLeDiamond'] = led;
  const ted = num(el, 'airfoiltediamond', 0, notes, ['length', units], { valid: nonnegative });
  if (ted > 0) node['airfoilTeDiamond'] = ted;
  const ler = num(el, 'finleradius', 0, notes, ['length', units], { valid: nonnegative });
  if (ler > 0) node['finLeRadius'] = ler;
  readFillet(el, node, notes, units, zeroDensityFillets);
}

/**
 * Fin fillets.
 *
 * OpenRocket's FinSetSaver writes <filletradius>/<filletmaterial> for every fin
 * set and counts the fillet volume toward fin mass. The exporter used to
 * hard-write `<filletradius>0.0</filletradius>` and a Cardboard material, so
 * opening a desktop design with 6 mm epoxy fillets and saving it DELETED them
 * from the user's own file; this reader keeps them. And they are MODELLED: the
 * fin-set case of ComponentFactory hands both to the kernel
 * (FinSet.setFilletRadius / setFilletMaterial), so the epoxy counts in mass and
 * CG as desktop counts it, and the import note that said it did not is gone.
 */
function readFillet(el: XmlElement, node: ComponentNode, notes: string[], units: UnitSelection, zeroDensityFillets: string[]): void {
  const r = num(el, 'filletradius', 0, notes, ['length', units], { valid: nonnegative });
  if (r > 0) node['filletRadius'] = r;
  // Keep the chosen material even with fillets disabled; increasing the
  // radius after reopening must use the density the user already selected.
  const m = readMaterial(el, 'bulk', notes, ':scope > filletmaterial',
    `using the default fillet density (${zeroDensityStandIn(units, true)}), which changes fin mass`);
  if (!m) return;
  const d = m.density;
  const savedFallback = m.name && d === KERNEL_DEFAULT_MATERIALS.bulk.density
    && m.field.getAttribute(ORK_FILLET_FALLBACK_ATTRIBUTE) === 'true';
  if (d > 0 && !savedFallback) node['filletDensity'] = d;
  else if (d === 0) {
    if (r > 0 && numOpt(node, 'overrideMass') === undefined) zeroDensityFillets.push(`${text(el, ':scope > name', notes) ?? el.tagName} fillets`);
  }
  if (m.group) node['filletMaterialGroup'] = m.group;
  if (m.name) node['filletMaterialName'] = m.name;
}

/**
 * Where a surface part sits around the body (.ork DEGREES -> rad). Desktop
 * writes <angleoffset method="..."> for AnglePositionable components (launch
 * lugs, rail buttons); we use the same tag on our own <fairing>/<protuberance>
 * extension elements.
 *
 * Until v0.087 this was never READ and was hard-written as 180.0, so a lug a
 * user had placed at any other angle came back at 180 — on a four-fin rocket,
 * exactly on a fin root line.
 *
 * ZERO IS A VALUE, NOT AN ABSENCE (v0.103). This used to skip `deg === 0`, so a
 * file storing an explicit `<angleoffset>0.0</angleoffset>` — which is what
 * desktop writes for a lug at the top of the airframe — produced a node with no
 * key at all. That was harmless only while nothing downstream could tell the
 * difference. It stopped being harmless the moment ComponentFactory started
 * bridging the angle: an absent key there is the kernel's own default of PI, so
 * the sentinel would have turned a deliberate 0 into a flown 180 — the exact
 * inverse of the v0.087 bug above, and silently.
 */
function readMountAngle(el: XmlElement, node: ComponentNode, notes: string[]): void {
  readAngularSetters(el, node, notes, node.type === 'launchlug' ? ['angleoffset', 'radialdirection'] : ['angleoffset'], 'angleOffset');
}

/**
 * Off-axis placement of a component INSIDE the airframe (OpenRocket's
 * RadiusPositionable): <radialposition> in metres, <radialdirection> in
 * degrees. A desktop "split cluster" makes each motor tube a single tube at
 * its own radius and angle, so dropping these collapsed the whole cluster
 * onto the centreline — and re-writing them as 0.0 destroyed the user's file.
 */
function readRadialPlacement(el: XmlElement, node: ComponentNode, notes: string[]): void {
  const pos = num(el, 'radialposition', 0, notes);
  if (pos !== 0) node['radialPosition'] = pos;
  readAngularSetters(el, node, notes, ['radialdirection'], 'radialDirection');
  if (pos !== 0 && ['tubecoupler', 'centeringring', 'bulkhead', 'engineblock'].includes(node.type)) {
    cautionNote(notes, 'I21.radial-offset', `“${noteField(nameOr(node, node.type))}”: its radial offset is kept when saving .ork, but the app and desktop OpenRocket both fly this part on the centerline, so the offset does not affect the simulated inertia.`);
  }
}

/** Fin-set rotation about the body axis (.ork stores DEGREES; we keep rad). */
function readFinRotation(el: XmlElement, node: ComponentNode, notes: string[]): void {
  readAngularSetters(el, node, notes, ['rotation', 'angleoffset'], 'rotation');
}

function angularRadians(degrees: number, field: XmlElement): number {
  const exact = parseDecimal(field.getAttribute('mmr-radians'));
  return Number.isFinite(exact) && degreesFromRadians(exact) === degrees ? exact : radiansFromDegrees(degrees);
}

function readAngularSetters(el: XmlElement, node: ComponentNode, notes: string[], tags: string[], key: string): void {
  const numericDefault = key === 'cant' || key === 'clusterRotation' || key === 'radialDirection';
  let previousDegrees: number | undefined;
  const value = replayXml<number | null>(el, Array.from(el.children).filter(field => tags.includes(field.tagName)), null, (raw, field) => {
    const degrees = parseDecimal(raw);
    if (!(key === 'cant' ? Number.isFinite(degrees) : validClockDegrees(degrees))) return undefined;
    previousDegrees = degrees;
    return angularRadians(degrees, field);
  }, setter => invalidNumberNote(el, setter.tagName, notes, numericDefault
    ? fallbackAction(previousDegrees ?? 0, key === 'cant' && previousDegrees === undefined ? undefined : 'degrees', previousDegrees !== undefined)
    : 'keeping the previous or default angle'));
  if (value !== null) {
    if (value === 0 && (key === 'rotation' || key === 'cant' || key === 'radialDirection')) delete node[key];
    else node[key] = value;
  }
}

/** Desktop accepts one numeric token or a prefix plus one numeric token. */
function automaticDimensionNumber(raw: string): number {
  const tokens = raw.trim().split(/\s+/);
  return tokens.length <= 2 ? parseDecimal(tokens.at(-1)) : NaN;
}

// Keyed by the import's note sink so helpers can share lookups for one parsed document.
const numberOwners = new WeakMap<string[], { names: WeakMap<XmlElement, string | null>; owners: WeakMap<XmlElement, string> }>();

/** Configuration blocks belong to their immediate component; motors name their designation. */
function numberOwner(el: XmlElement, notes: string[]): string {
  const index = numberOwners.get(notes);
  const cached = index?.owners.get(el);
  if (cached !== undefined) return cached;
  const nameOf = (node: XmlElement): string | null => {
    let name = index?.names.get(node);
    if (name === undefined) {
      name = text(node, ':scope > name');
      index?.names.set(node, name);
    }
    return name;
  };
  const own = nameOf(el) ?? text(el, ':scope > designation');
  let owner = own || el.tagName;
  const blocks = ['motor', 'deploymentconfiguration', 'separationconfiguration', 'ignitionconfiguration', 'motormount', 'stagemassconfiguration'];
  if (!own && blocks.includes(el.tagName)) {
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const name = nameOf(parent);
      if (name || !blocks.includes(parent.tagName)) {
        owner = name || parent.tagName;
        break;
      }
    }
  }
  index?.owners.set(el, owner);
  return owner;
}

/**
 * Fin tabs: <tabheight>, <tablength>, <tabposition relativeto="...">. Desktop
 * files carry TWO tabposition elements (legacy front/center/end + modern
 * top/middle/bottom) — replay them in order, retaining valid numeric offsets.
 */
function readFinTabs(el: XmlElement, node: ComponentNode, notes: string[], units: UnitSelection): void {
  const h = num(el, 'tabheight', 0, notes, ['length', units], { valid: nonnegative });
  const len = num(el, 'tablength', 0, notes, ['length', units], { valid: nonnegative });
  if (h <= 0 || len <= 0) return;
  node['tabHeight'] = h;
  node['tabLength'] = len;
  const span = finRootChord(node) - len;
  let front = span / 2;
  for (const last of Array.from(el.querySelectorAll(':scope > tabposition'))) {
    const rel = (last.getAttribute('relativeto') ?? '').trim();
    const method = rel.includes('front') || rel === 'top' ? 'top'
      : rel.includes('end') || rel === 'bottom' ? 'bottom'
      : rel.includes('center') || rel === 'middle' ? 'middle' : null;
    if (!method) {
      cautionNote(notes, 'I21.axial-position', `“${noteField(nameOr(node, node.type))}”: fin tab position has a missing or unsupported relative method “${noteField(rel)}”; that setter was ignored. Check the tab placement against the built fin.`);
      continue;
    }
    const origin = method === 'top' ? 0 : method === 'bottom' ? span : span / 2;
    // Desktop FinTabPositionSetter changes the reference method separately,
    // before its numeric setter. Rebase first so even a failed number keeps
    // the same physical tab position (the existing desktop-parity exception).
    node['tabOffsetMethod'] = method;
    const offset = replayXml(el, [last], front - origin, raw => {
      const v = parseDecimal(raw);
      return Number.isFinite(v) ? v : undefined;
    }, () => invalidNumberNote(el, 'tabposition', notes, 'keeping the previous or default tab position'));
    node['tabOffset'] = offset;
    front = origin + offset;
  }
}

/**
 * A recovery device's <deployevent> text: absent is the ejection charge, and
 * the case is folded the way the kernel folds it (RECOV-CASE), because desktop
 * OR matches the text case-sensitively (DocumentConfig.findEnum) and would drop
 * the "Altitude" the app flies as altitude. A value the kernel does not name —
 * desktop's "lowerstageseparation" — is written as the file had it.
 */
function deployEventXml(node: ComponentNode): string {
  return foldDeployEvent(String(node['deployEvent'] ?? 'ejection'));
}

/**
 * Recovery-device deployment: the bare tags are the defaults; the chosen
 * config's <deploymentconfiguration> block (same child tag names) overrides
 * them PER FIELD — the desktop handler clones the default and applies only
 * the fields the block carries.
 */
function readDeployment(el: XmlElement, node: ComponentNode, configEl: XmlElement | null = null, notes: string[], units: UnitSelection): void {
  for (const src of configEl ? [el, configEl] : [el]) {
    const event = text(src, ':scope > deployevent', notes);
    if (event) node['deployEvent'] = event;
    if (src.querySelector(':scope > deployaltitude')) {
      node['deployAltitude'] = num(src, 'deployaltitude', nodeNum(node, 'deployAltitude', 200), notes, ['altitude', units], { inherited: true });
    }
    if (src.querySelector(':scope > deploydelay')) {
      const delay = num(src, 'deploydelay', nodeNum(node, 'deployDelay', 0), notes, undefined, { inherited: true });
      node['deployDelay'] = importFlightDelay(delay, 'deployment', nameOr(node, 'Recovery device'), notes, node.id);
    }
  }
}

/** A partial separation block inherits bare fields, like deployment (audit 2026-10-11, S1a-1). */
function readSeparation(el: XmlElement, node: ComponentNode, configEl: XmlElement | null, notes: string[], units: UnitSelection): void {
  let event = 'ejection';
  let delay = 0;
  let altitude = 200;
  for (const src of configEl ? [el, configEl] : [el]) {
    event = scalarText(src, ':scope > separationevent', notes, event)!;
    if (src.querySelector(':scope > separationdelay')) delay = num(src, 'separationdelay', delay, notes, undefined, { inherited: true });
    if (src.querySelector(':scope > separationaltitude')) altitude = num(src, 'separationaltitude', altitude, notes, ['altitude', units], { inherited: true });
  }
  delay = importFlightDelay(delay, 'separation', nameOr(node, 'Stage'), notes, node.id);
  if (event !== 'ejection') node['separationEvent'] = event;
  if (delay !== 0) node['separationDelay'] = delay;
  if (altitude !== 200) node['separationAltitude'] = altitude;
}

/** The axial-position methods an .ork carries — the exporter's closed set for `method=`/`type=`. */
const AXIAL_METHODS: readonly string[] = ['top', 'middle', 'bottom', 'absolute'];

function readPosition(el: XmlElement, notes?: string[]): ComponentPosition | undefined {
  // Desktop applies both modern and legacy setters in document order.
  let invalidMethodNoted = false;
  return replayXml<ComponentPosition | null>(el, Array.from(el.children).filter(field => field.tagName === 'axialoffset' || field.tagName === 'position'), null, (raw, off, previous) => {
    const offset = parseDecimal(raw);
    if (!Number.isFinite(offset)) return undefined;
    const method = [off.getAttribute('method'), off.getAttribute('type')].map(m => m?.trim()).find(m => m !== undefined && AXIAL_METHODS.includes(m));
    if (!method) {
      if (notes && !invalidMethodNoted) cautionNote(notes, 'I21.axial-position', `“${noteField(text(el, ':scope > name', notes) ?? el.tagName)}”: invalid or missing axial position method, or a method unsupported by the app; the previous or default position was kept. Check part placement before flying.`);
      invalidMethodNoted = true;
      return previous;
    }
    return { method: method as ComponentPosition['method'], offset };
  }, off => { if (notes) invalidNumberNote(el, off.tagName, notes, 'keeping the previous or default position'); }) ?? undefined;
}
