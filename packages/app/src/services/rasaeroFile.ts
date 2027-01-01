import { noteField, noteFileNames } from './noteField.js';
import { MOTOR_PICKER_LABEL } from './motorPickerLabel.js';
import { recordCurrentPlacement } from './legacyPositionCheck.js';
import { MAX_MACH_ALT_ROWS } from './machAltLimits.js';
import { cautionNote, noteFlags, unpoweredStageIgnitionNote } from './importNotes.js';
import { importFlightDelay } from './sessionFlightLayers.js';
import { cleanDesignProvenance } from './designProvenance.js';
import { GENERIC_ROCKET_NAMES } from './designFileName.js';
import { captureStageMass } from './stageMassOverrides.js';
import { filletExportNotes } from './filletExport.js';
import { simulationExtensionLossNotes } from './orkExtensions.js';
import { AERO_NAME, type AeroChoice } from '../prefs/aeroChoice.js';
import { INITIAL_UNITS, noticeEqual, noticeNumber, noticeComparison, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import { deployAltitudeText } from '../components/recoveryContext.js';
import { retainBaseDragDeclaration } from './baseDragImportNotes.js';
import type { ComponentNode, MotorSpec, RocketTree } from '@online-openrocket/engine';
import {
  canonicalRodAimDeg, flownRodAimDeg, importLaunchValue, ROD_ANGLE_DEG_RANGE, ROD_LENGTH_M_RANGE, WIND_MS_RANGE, type LaunchConditions,
} from './launchConditions.js';
import { asStageNodes, EMPTY_DESIGN_SAVE_MESSAGE, flownInstanceCount, freshId, mountMotorCount, mountsIn, nameOr, protuberanceFrontalArea } from '../tree/treeModel.js';
import { KERNEL_DEFAULT_FIN_POINTS, KERNEL_DEFAULT_MATERIALS, kernelNum, kernelRecoveryCd } from '../tree/kernelDefaults.js';
import { flownTransitionEnds } from '../tree/transitionRadii.js';
import { outerProfile } from '../tree/shapeProfile.js';
import { signedArea } from '../tree/polygon.js';
import { finCountOf, lineInstanceCount } from '../tree/counts.js';
import { reducePi } from '../tree/mountAngle.js';
import { MAX_DESIGN_PARTS, refuseTooManyParts, sanitizeTree } from '../tree/sanitize.js';
import { refuseOversizedForeignXml } from './foreignPartPrecount.js';
import { num as nnum, numOpt } from '../tree/nodeNum.js';
import { flownDeployEvent } from '../tree/deployEvent.js';
import { axialLength, positionOf } from '../tree/position.js';
import { isTailCone } from '../tree/tailCone.js';
import { isAssembly } from '../tree/assembly.js';
import { ventLimit } from '../tree/canopyVent.js';
import { MAX_DIMENSION_M, presetSurfaceRoughness, supportsCustomSurfaceRoughness, surfaceRoughnessOf } from '../tree/schema.js';
import {
  isaPressurePa, PAD_PRESSURE_HPA_RANGE, PAD_PRESSURE_SEA_LEVEL_MARGIN, PAD_TEMP_C_RANGE, padAir, SITE_ALTITUDE_M_RANGE,
} from './atmosphere.js';
import {
  cdx1MotorName, findDbMotor, fitsRasaeroCase, getCatalogue, hasMassData, loadRasaeroMotorNames, offeredInfixDelay, purchaseDelay,
  rasaeroCatalogueMotor, rasaeroCaseMotorIds, rasaeroManufacturerAbbrev, rasaeroNames, rasaeroNamesFailed,
  withoutLabelDelay, type MotorDbEntry, type RasaeroMotorNames,
} from './motorDb.js';
import { delayPolicy, fixedPluggedOnly, listsOnlyPluggedDelays } from './motorDelayPolicy.js';
import { decodeXml, escapeXml as esc, lookupTable, parseDecimal, xmlRawText, xmlText as text } from './xmlUtil.js';
import { matcherEngineName } from '../../scripts/matcher-engine-name.mjs';
import { gunzipCapped, unzipMember } from './zipMember.js';
import { MAX_ORK_CONFIGURATIONS, validCdx1SourceEngine, type OrkFlightConfig, type OrkMotorRef } from './orkFile.js';
import {
  type BackedOutMotor, cgFromCombined, OVERRIDE_INCLUDES_MOTOR, STATED_STAGE_FIGURES, stageCgWithoutMotor, stageLength,
  stageMassWithoutMotor, includedMotorFigures, namesSameMotor, type StatedStageFigures,
} from './statedLaunchWeight.js';
import { parseXml, preflightXml, xmlLocalName, type XmlElement } from './xmlParse.js';
import type { FlightOverrides, FlightTree, IgnitionTuple, SeparationTuple } from '../model/design.js';
import type { LayeredOrkFlightConfig, LayeredOrkImportResult } from './orkFile.js';
import { overrideFor, resolveFlightState, sparsify } from './flightState.js';
import { separationTuple } from './flightOverrideText.js';
import { overrideFliesDifferently } from './flightOverrideSummary.js';
import { repairImportedFinOutline } from './importFinOutline.js';
import { degreesFromRadians, radiansFromDegrees } from './fileAngles.js';

const CDX1_ASSUMED_WALL_M = 0.002;
import { deploymentTuple, exportIgnitions } from './foreignConfigLayers.js';
import { knownIgnitionEvent } from './ignitionEvent.js';
import type { Cdx1StageFigures } from './cdx1StageFigures.js';

/**
 * RASAero II (.CDX1) design import/export — Phase 3 "file imports and
 * exports". Format knowledge mirrors the desktop's file/rasaero package:
 * - Geometry in INCHES (÷39.37 → m), diameters not radii; angles degrees;
 *   altitudes feet; weights pounds.
 * - The airframe is a FLAT part list (NoseCone/BodyTube/Transition/FinCan/
 *   BoatTail/Booster), each with an absolute <Location>; fins nest inside
 *   their parent tube. A <Booster> element IS a lower stage.
 * - RASAero is aerodynamics-only: parts carry no material/mass data (the
 *   desktop fakes 2 mm walls; so do we) — masses/CG live in <Simulation>
 *   blocks as CUMULATIVE per-stage launch weights, applied as stage
 *   mass/CG overrides with the motor backed out (see the override block in
 *   importCdx1, desktop SimulationHandler parity). Each engine-carrying
 *   <Simulation> becomes a flight configuration (motors on each stage's
 *   aft-most tube, same parity).
 * - Nose shapes are strings ("Tangent Ogive", "Von Karman Ogive"…), mapped
 *   with the desktop's shape parameters.
 */

const IN = 39.37; // inches per meter (the desktop's OPENROCKET_TO_RASAERO_LENGTH)
const doubleWedgeTrailingEdge = (rootM: number, tipM: number, leM: number): number => (rootM + tipM) / 2 - leM;
const FT = 3.28084;
const LB = 2.20462262;
const MPH = 2.23694; // mph per m/s (the desktop's OPENROCKET_TO_RASAERO_SPEED)
const INHG = 33.8639; // hPa per in-Hg (RASAero's launch-site pressure unit)
const CDX1_SEA_LEVEL_HPA = isaPressurePa(0) / 100;
// FAA AIM §7-2 (altimeter errors and procedures) treats settings below
// 28.00 inHg as abnormally low and above 31.00 inHg as abnormally high.
// https://www.faa.gov/air_traffic/publications/aim_html/chap7_section_2.html
const CDX1_NORMAL_ALTIMETER_HPA = [28 * INHG, 31 * INHG] as const;

function pressureInRange(hPa: number, [low, high]: readonly [number, number]): number | null {
  const bounded = Math.min(high, Math.max(low, hPa));
  return noticeEqual(hPa, bounded) ? bounded : null;
}

function cdx1PadPressure(statedHPa: number, altitudeM: number):
  { hPa: number; fromStation: boolean; bothCredible: boolean } | null {
  const stated = pressureInRange(statedHPa, PAD_PRESSURE_HPA_RANGE);
  if (stated === null) return null;

  const standardHPa = isaPressurePa(altitudeM) / 100;
  const margin = PAD_PRESSURE_SEA_LEVEL_MARGIN;
  const credibleStation = pressureInRange(stated, [standardHPa * (1 - margin), standardHPa * (1 + margin)]) !== null;
  const normalAltimeter = pressureInRange(stated, CDX1_NORMAL_ALTIMETER_HPA) !== null;
  if (!normalAltimeter && credibleStation) {
    return { hPa: stated, fromStation: true, bothCredible: false };
  }
  // Keep accepting unusually high sea-level readings within the existing
  // pressure envelope, and readings with a zero reduction altitude.
  if (!normalAltimeter && altitudeM > 0 && stated < CDX1_NORMAL_ALTIMETER_HPA[0]) return null;
  // RASAero II Users Manual p. 80: station = stated * p_ISA(h) / p_ISA(0).
  const reduced = pressureInRange(stated * (standardHPa / CDX1_SEA_LEVEL_HPA), PAD_PRESSURE_HPA_RANGE);
  return reduced === null ? null : { hPa: reduced, fromStation: false, bothCredible: credibleStation };
}

/**
 * A number of a .CDX1 file. RASAero II is a .NET program: it writes numbers with the decimal separator of the machine it runs on and
 * reads a comma as well as a period (OpenRocket 26.11, BaseHandler.parseDouble). One comma and no period is that separator, in a file
 * whose numbers have one (`comma`): a hand-typed "1,500" in a file with points stays unreadable and is reported.
 */
const cdx1Point = <T extends string | null | undefined>(raw: T, comma: boolean): T | string => comma && typeof raw === 'string' && /^[^.,]*,[^.,]*$/.test(raw) ? raw.replace(',', '.') : raw;
const cdx1Decimal = (raw: string | null | undefined, comma: boolean): number => parseDecimal(cdx1Point(raw, comma));

const NOSE_SHAPES: Record<string, { shape: string; param?: number }> = lookupTable({
  'Conical': { shape: 'conical' },
  'Tangent Ogive': { shape: 'ogive', param: 1 },
  'Von Karman Ogive': { shape: 'haack', param: 0 },
  'Power Law': { shape: 'power' },
  'LV-Haack': { shape: 'haack', param: 1 / 3 },
  'Parabolic': { shape: 'power', param: 0.5 },
  'Elliptical': { shape: 'ellipsoid' },
  // Older RASAero files; RASAero reads them as Tangent Ogive and Conical (OpenRocket 26.11, #3405).
  'Ogive': { shape: 'ogive', param: 1 },
  'Conic': { shape: 'conical' },
});

const CROSS_SECTIONS: Record<string, string> = lookupTable({
  'square': 'square', 'rounded': 'rounded', 'subsonic naca': 'airfoil',
  'round': 'rounded', // written by RASAero's own RockSim importer (OpenRocket 26.11, #3405)
});

/**
 * RASAero's SUPERSONIC airfoil strings ↔ our airfoilSection ids (feature #4),
 * keyed lowercase. A matched section also sets crossSection 'airfoil' — the
 * desktop maps every non-Square/Rounded/NACA section to AIRFOIL, so that is
 * desktop parity with the section geometry kept on top.
 */
const AIRFOIL_SECTIONS: Record<string, string> = lookupTable({
  'double wedge': 'doublewedge',
  'hexagonal blunt base': 'hexbluntbase',
  'hexagonal': 'hexagonal',
  'naca': 'naca',
  'biconvex': 'biconvex',
  'single wedge': 'singlewedge',
});
const SECTION_TO_AIRFOIL: Record<string, string> = lookupTable({
  doublewedge: 'Double Wedge',
  hexbluntbase: 'Hexagonal Blunt Base',
  hexagonal: 'Hexagonal',
  naca: 'NACA',
  biconvex: 'Biconvex',
  singlewedge: 'Single Wedge',
});

/**
 * RASAero's eight global surface strings ↔ our nine finish ids.
 *
 * Desktop's fallback names are retained. The three paint surfaces also
 * carry the approved RASAero roughness as a component input.
 *
 * Corrected 2026-09-07 (format audit rows 3 and 41). The previous table was
 * NOT desktop's and read rougher on the two strings the corpus actually uses:
 * "Smooth (Zero Roughness)" landed on 0.5 µm where desktop says 0, and
 * "Smooth Paint" on 20 µm where desktop says 5 — 47 of the 60 corpus `.CDX1`
 * files between them. "Sheet Metal" (2 → 5 µm) and "Cast Iron" (500 → 250 µm)
 * also moved; no corpus file uses either.
 */
const SURFACE_TO_FINISH: Record<string, string> = lookupTable({
  'Smooth (Zero Roughness)': 'mirror',
  'Polished': 'finishpolished',
  'Sheet Metal': 'optimum',
  'Smooth Paint': 'optimum',
  'Camouflage Paint': 'smooth',
  'Rough Camouflage Paint': 'normal',
  'Galvanized Metal': 'unfinished',
  'Cast Iron (Very Rough)': 'roughunfinished',
});

/**
 * A surface string we do not know is regular paint, which is desktop's
 * fallback (`:361-363`, with a warning) and our own schema default.
 */
const DEFAULT_SURFACE_FINISH = 'normal';

// RASAero II Users Manual, p. 53, Table 1. PRFL-2 uses the nominal paint
// values of 0.00025, 0.0004 and 0.0012 in: 6.35, 10.16 and 30.48 micrometres (RASAero II Users Manual, Table 1).
const PAINT_ROUGHNESS_M: Readonly<Record<string, number>> = lookupTable({
  'Smooth Paint': 6.35e-6,
  'Camouflage Paint': 10.16e-6,
  'Rough Camouflage Paint': 30.48e-6,
});

const SURFACE_ROUGHNESS_M = {
  'Smooth (Zero Roughness)': 0,
  'Polished': 1.27e-6,
  'Sheet Metal': 4.064e-6,
  ...PAINT_ROUGHNESS_M,
  'Galvanized Metal': 152.4e-6,
  'Cast Iron (Very Rough)': 254e-6,
};

function nearestCdx1Surface(roughness: number): string {
  let closest = 'Smooth (Zero Roughness)';
  let distance = Infinity;
  for (const [surface, value] of Object.entries(SURFACE_ROUGHNESS_M)) {
    const next = Math.abs(roughness - value);
    if (next < distance) {
      closest = surface;
      distance = next;
    }
  }
  return closest;
}

/**
 * The reverse. Missing desktop cases use nearest neighbours below. Optimum
 * follows desktop's OPENROCKET_TO_RASAERO_SURFACE (:372-373). RASAero's
 * Users Manual p. 53, Table 1 rates Sheet Metal at 0.00016 in (4.06 µm)
 * and Smooth Paint at 0.00025 in (6.35 µm): Sheet Metal is nearer the app's
 * 5 µm. Imported Smooth Paint also carries its custom roughness.
 *
 * RASAero has eight surface strings and OpenRocket has nine finishes, so
 * desktop's export leaves POLISHED (2 µm) and ROUGH (500 µm) with no case at
 * all — and its `else` branch returns FINISH_SMOOTH, "Smooth (Zero
 * Roughness)", the SMOOTHEST string it has (`:384-387`). Exporting a
 * 500 µm surface as a mirror inverts the roughness by three orders of
 * magnitude and hands RASAero a rocket with far too little skin friction. We
 * send each to its nearest neighbour instead. Table 1 rates "Polished" at
 * 0.00005 in (1.27 µm), nearer polished's 2 µm than "Sheet Metal" at
 * 0.00016 in (4.06 µm). On re-import, "Polished" becomes finishpolished
 * (0.5 µm): one step away, and closer than the old optimum (5 µm).
 *   polished (2 µm)  → "Polished"               → finishpolished (0.5 µm)
 *   rough    (500)   → "Cast Iron (Very Rough)" → roughunfinished (250 µm)
 * Polished and Cast Iron are already the destination of another finish,
 * which is unavoidable with eight slots for nine values.
 */
const FINISH_TO_SURFACE: Record<string, string> = lookupTable({
  mirror: 'Smooth (Zero Roughness)',
  finishpolished: 'Polished',
  optimum: 'Sheet Metal',
  smooth: 'Camouflage Paint',
  normal: 'Rough Camouflage Paint',
  unfinished: 'Galvanized Metal',
  roughunfinished: 'Cast Iron (Very Rough)',
  // Desktop has no case for these two and defaults both to the smoothest
  // string; nearest-neighbour is the honest answer. See the note above.
  polished: 'Polished',
  rough: 'Cast Iron (Very Rough)',
});

/** CDX1-NAMES-1: RASAero looks up the exact engine name. The generated form is
 * 'DESIGNATION  (ABBREV)' with two spaces, as in the single-stage J350W file
 * opened in RASAero II. A stage without a name omits the engine element. */
export const CDX1_ENGINE_EXPORT = true;

export { cdx1MotorName, loadRasaeroMotorNames, rasaeroManufacturerAbbrev, rasaeroMotorNamesReady } from './motorDb.js';

/**
 * CDX1-NAMES-2: the motor this app loads when it opens a written name again, where that is another motor than the one saved
 * (null: none for a catalogue assignment). An added curve only needs this note if a catalogue motor wins.
 */
function reopensAs(motor: Cdx1ExportEngine, engine: string): MotorDbEntry | null | undefined {
  const catalogue = getCatalogue();
  const maker = rasaeroManufacturerAbbrev(motor.manufacturer);
  const own = maker && motor.exMotorId === undefined ? rasaeroCatalogueMotor(motor, maker, catalogue) : undefined;
  const read = readCdx1Motor(engine, rasaeroNames, catalogue);
  if (!read || (!own && motor.exMotorId === undefined)) return undefined;
  const back = findDbMotor(read.designation, undefined, catalogue, read.manufacturer, read.matchContext);
  if (motor.exMotorId !== undefined) {
    return back && rasaeroManufacturerAbbrev(back.manufacturerAbbrev) === rasaeroManufacturerAbbrev(read.manufacturer) ? back : undefined;
  }
  return back?.motorId === own?.motorId ? undefined : back;
}

/**
 * A design-level **conditions table**: `[mach, altitude m]` pairs, ascending in
 * Mach. RASAero calls it the Mach-Alt table and uses it to evaluate each Mach
 * point of an aero run at a chosen altitude — which is how a published
 * wind-tunnel comparison is made at the tunnel's Reynolds number instead of at
 * sea level. It feeds `DragSweepOptions.machAlt` verbatim (the engine
 * interpolates linearly between rows and clamps outside them), and the
 * validation fixtures already carry the same tables by hand.
 *
 * A design property, not a component property: it describes the *air*, not the
 * rocket.
 */
export type MachAltTable = [number, number][];

/**
 * The file's `<MachAlt>` table in SI, Mach-ascending and deduplicated, or
 * undefined when the file carries none (three of the five bundled fixtures) or
 * an empty element (what our own exporter writes when it has no table).
 *
 * RASAero stores one `<Item>mach, altitude_ft</Item>` per row and **repeats the
 * whole table once per grid page**: ARCAS-Long carries 60 items that are ten
 * distinct pairs written six times over. Deduplication is therefore mandatory,
 * not tidiness — the engine's interpolator walks the rows assuming each Mach
 * appears once and ascending. First row wins for a repeated Mach.
 */
/** The two columns of a Mach-Alt row. RASAero parts them with a comma and a space ("0.42, 1000"), so a decimal comma stands apart ("0,42, 1000"). */
function machAltFields(raw: string): string[] | undefined {
  return [raw.split(/,\s+/), raw.split(',')].find(fields => fields.length === 2);
}

function readMachAltTable(el: XmlElement | null, notes: string[], units: UnitSelection, comma: boolean): MachAltTable | undefined {
  if (!el) return undefined;
  const byMach = new Map<number, number>();
  const conflicts = new Map<number, number>();
  let dropped = 0;
  for (const item of Array.from(el.querySelectorAll(':scope > Item'))) {
    const raw = item.textContent ?? '';
    if (!raw.trim()) continue;
    const fields = machAltFields(raw);
    if (!fields) { dropped++; continue; }
    const [machStr, altStr] = fields;
    // Decimal only, as xmlNum: `Number` read "0x10" as Mach 16 and a blank
    // field (", 4750") as Mach 0 (audit 2026-09-22).
    const mach = cdx1Decimal(machStr, comma);
    const altFt = cdx1Decimal(altStr, comma);
    // A negative Mach or a sub-sea-level altitude is not a row RASAero can
    // mean; dropping it beats handing the ISA model an altitude it clamps.
    if (!Number.isFinite(mach) || !Number.isFinite(altFt) || mach < 0 || altFt < 0) { dropped++; continue; }
    const retained = byMach.get(mach);
    if (retained === undefined) {
      if (byMach.size >= MAX_MACH_ALT_ROWS) {
        throw new Error(`Mach-Alt table exceeds the limit of ${MAX_MACH_ALT_ROWS.toLocaleString('en-US')} distinct rows.`);
      }
      byMach.set(mach, altFt / FT);
    } else if (retained !== altFt / FT) {
      conflicts.set(mach, retained);
    }
  }
  if (dropped > 0) cautionNote(notes, 'I04.unreadable-numbers', `Mach-Alt table: dropped ${dropped} unreadable or unsupported row(s). Check the file conditions before using them in Drag analysis; these rows never affect a flight.`);
  if (conflicts.size > 0) {
    const examples = [...conflicts].slice(0, 3).map(([mach, altitude]) => `Mach ${mach} at ${noticeQuantity('altitude', altitude, units)}`);
    cautionNote(notes, 'I04.mach-alt-conflict', `Mach-Alt table: conflicting altitudes at ${conflicts.size} Mach value(s). The first altitude for each was kept (${examples.join('; ')}${conflicts.size > examples.length ? ', and others' : ''}). Check the table before using it in Drag analysis.`);
  }
  if (byMach.size === 0) return undefined;
  return [...byMach.entries()].sort((a, b) => a[0] - b[0]).map(([m, alt]) => [m, alt]);
}

// Dec21:S1c-b3. All five dimensions use the same units. Sample the can or
// its shoulder only where it overlaps the joint, using the host underneath.
function finCanJointRadius(host: number, can: number, inside: number, length: number, shoulder: number, bottom: number): number {
  if (bottom < 0 || bottom > length + shoulder) return host;
  if (bottom <= length) return Math.max(host, can);
  return Math.max(host, inside + (can - inside) * (length + shoulder - bottom) / shoulder);
}

function finCanBottomOffset(deltaIn: number): number {
  return Math.abs(deltaIn) > 0.001 + 1e-9 ? deltaIn : 0;
}

const poweredEngine = (value: string | null): string | null => value && !value.includes('NoThrust') ? value : null;

/**
 * What `importCdx1` returns: an `.ork` import result plus the RASAero-only
 * design-level conditions table. Nothing downstream is required to read it —
 * `machAlt` is optional, and the drag panel's default is still sea level.
 */
export interface Cdx1ImportResult extends LayeredOrkImportResult {
  /** The file's `<MachAlt>` conditions table (see {@link MachAltTable}). */
  machAlt?: MachAltTable;
}

/** RASAero mounts a stage's motor in its aft-most body tube. */
function aftTube(stage: ComponentNode | undefined): ComponentNode | undefined {
  return stage?.children?.filter(c => c.type === 'bodytube').at(-1);
}

/** A powered lower booster cannot supply the adjacent stage's missing burnout. */
export function cdx1StagingGapNote(stages: readonly ComponentNode[], cfg: Pick<OrkFlightConfig, 'motors'>,
  loads: (ref: OrkMotorRef, mountId: string) => boolean): string | undefined {
  if (stages.length !== 3) return undefined;
  const topId = aftTube(stages[0])?.id ?? '';
  const top = cfg.motors[topId];
  if (top?.ignitionEvent !== 'burnout') return undefined;
  const bottomId = aftTube(stages[2])?.id ?? '';
  const bottom = cfg.motors[bottomId];
  if (!bottom || !loads(top, topId) || !loads(bottom, bottomId)) return undefined;
  const middleId = aftTube(stages[1])?.id ?? '';
  const middle = cfg.motors[middleId];
  return middle && loads(middle, middleId) ? undefined : unpoweredStageIgnitionNote(top.designation);
}

// ============================ IMPORT ============================

/**
 * `importCdx1` with each stated launch weight backed out by the mass the
 * flight will really load (board Tier 0 row 81, ruled exact 2026-10-11): the
 * header mass of the curve file the flight picks, through `flownSpec` — which
 * the caller sets to the SAME curve load its motor match uses (App:
 * `fetchMotorSpec`; the headless open: its own `fetchSpec`), so there is never
 * a second picking rule. The G12ST is where the two differ: 150.3 g in the
 * catalogue against 150.0 g in both its curve files, so a stated weight with
 * the catalogue's taken off flew 0.3 g light.
 *
 * Two passes over the file: the first names every catalogue row a stage would
 * back out (with the catalogue's mass, as `importCdx1` alone does), the second
 * backs out each row's flown figures. A .CDX1 is a few kilobytes, so reading
 * it twice is cheaper than splitting the importer around an await. A curve that
 * will not load (offline, none published) is not an error: that row falls back
 * to the catalogue's mass, and the import note names it. Without `flownSpec`
 * this IS `importCdx1`.
 */
export async function importCdx1Flown(data: ArrayBuffer | Uint8Array | string, opts: Omit<Cdx1ImportOptions, 'flownMotor'> & {
  flownSpec?: (row: MotorDbEntry, ejectionDelay: number) => Promise<MotorSpec>;
} = {}): Promise<Cdx1ImportResult> {
  const { flownSpec, ...rest } = opts;
  // CDX1-NAMES-2: keep one snapshot through both passes, even if another open retries a failed load.
  const names = await loadRasaeroMotorNames().then(() => rasaeroNames, () => null);
  const rows = new Map<string, MotorDbEntry>();
  const first = readCdx1(data, { ...rest, flownMotor: (row) => { rows.set(row.motorId, row); return undefined; } }, names);
  if (!flownSpec || rows.size === 0) return first;
  const figures = new Map(await Promise.all([...rows.values()].map(async (row) => {
    try {
      // The delay picks nothing about the curve or its masses (pickSampleFile).
      const spec = await flownSpec(row, 0);
      const massKg = spec.masses[0];
      return [row.motorId, massKg !== undefined && massKg > 0 && spec.length > 0 && Number.isFinite(spec.cgX)
        ? { massKg, lengthM: spec.length, cgXFromFrontM: spec.cgX } : null] as const;
    } catch {
      return [row.motorId, null] as const;
    }
  })));
  return readCdx1(data, { ...rest, flownMotor: (row) => figures.get(row.motorId) ?? null }, names);
}

/** Design-level elements RASAero writes as its own computed results, not as inputs (D7 I03). */
const RASAERO_OUTPUT_TAGS: ReadonlySet<string> = new Set(['CP']);

/** Double.parseDouble syntax, for desktop compatibility notes only. */
function javaDoubleText(value: string | null): value is string {
  if (value === null) return false;
  const decimal = '(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?';
  const hex = '0[xX](?:[0-9a-fA-F]+(?:\\.[0-9a-fA-F]*)?|\\.[0-9a-fA-F]+)[pP][+-]?[0-9]+';
  // Java's String.trim (characters up to U+0020 at both ends) as a linear scan: the
  // regex form /^[\x00-\x20]+|[\x00-\x20]+$/g is quadratic on a long inner run of spaces.
  let start = 0, end = value.length;
  while (start < end && value.charCodeAt(start) <= 0x20) start++;
  while (end > start && value.charCodeAt(end - 1) <= 0x20) end--;
  return new RegExp(`^[+-]?(?:NaN|Infinity|(?:${decimal}|${hex})[fFdD]?)$`).test(value.slice(start, end));
}

/** Keep a catalogue suffix on the motor identity while reading a stated ejection delay. */
export function parseCdx1Engine(s: string, catalogue?: MotorDbEntry[], legacyRktDefaults = false): {
  designation: string; manufacturer: string; delay?: number; explicitDelay?: number | 'plugged';
} | null {
  const standard = matcherEngineName(s);
  // Dec21:S1e-g2: accept a compact AeroTech purchase name only if the catalogue confirms it.
  const compact = !standard && !legacyRktDefaults
    ? /^((?:HP-)?[A-O]\d+(?:\.\d+)?-(?:\d+(?:\.\d+)?|P)[A-Z]+(?:\/L)?(?: \(Loadable\))?) \((AT|AeroTech)\)$/i.exec(s.trim()) : null;
  const parts = standard ?? (compact ? [compact[1]!, compact[2]!] as const : null);
  if (!parts) return null;
  let [designation, manufacturer] = parts;
  let delay: number | undefined;
  // D5-P, B4-4 and BB-54-1750 can be exact motor identities.
  const whole = findDbMotor(designation, undefined, catalogue, manufacturer, undefined, legacyRktDefaults);
  const exact = whole?.designation.toLowerCase() === designation.toLowerCase();
  const purchased = whole ? purchaseDelay(whole, designation, catalogue, legacyRktDefaults) : undefined;
  // A purchase alias can supply the delay without rewriting an exact file identity.
  if (whole && purchased != null) return { designation: exact ? designation : whole.designation, manufacturer, delay: purchased,
    explicitDelay: purchased === Infinity ? 'plugged' : purchased };
  // The same for a name that is not on a package: an adjustable H128-10W, or a loadable motor without its qualifier.
  const infix = whole && !legacyRktDefaults ? offeredInfixDelay(whole, designation) : undefined;
  if (infix !== undefined) return { designation: whole!.designation, manufacturer, delay: infix, explicitDelay: infix };
  if (compact) return null;
  const dm = exact && withoutLabelDelay(designation.toUpperCase()) === designation.toUpperCase() ? null : designation.match(/-([0-9]+|[pP])$/);
  if (dm) {
    if (!exact) designation = designation.slice(0, designation.lastIndexOf('-'));
    delay = /^[0-9]+$/.test(dm[1]!) ? Number(dm[1]) : Infinity;
  }
  const explicitDelay = dm && /^[pP]$/.test(dm[1]!) ? 'plugged' as const
    : Number.isFinite(delay) ? delay : undefined;
  return { designation, manufacturer, delay, explicitDelay };
}

function readCdx1Motor(engine: string, names: RasaeroMotorNames | null | undefined,
  catalogue = getCatalogue(), legacyRktDefaults = false) {
  const parsed = parseCdx1Engine(engine, catalogue, legacyRktDefaults);
  if (!parsed) return null;
  const parts = names && matcherEngineName(engine);
  const maker = parts && rasaeroManufacturerAbbrev(parts[1]);
  const rasaeroCase = parts && maker && names?.byMaker.get(maker)?.some(entry => entry.name === parts[0])
    ? { maker, name: parts[0] } : undefined;
  const matchContext: NonNullable<OrkMotorRef['matchContext']> = {
    source: 'rasaero',
    ...(parsed.delay !== undefined ? { explicitDelay: Number.isFinite(parsed.delay) ? parsed.delay : 'plugged' as const } : {}),
    ...(rasaeroCase ? { rasaeroCase } : {}),
  };
  return { ...parsed, matchContext };
}

interface Cdx1ImportOptions {
  /** Optional host cap; browser imports retain the shared 64 MiB default. */
  maxInflatedBytes?: number;
  units?: UnitSelection;
  /** Subtracted motor mass and moment must agree with the later match (2026-10-01). */
  catalogue?: MotorDbEntry[];
  legacyRktDefaults?: boolean;
  /** Choice when the import began, including a session override. Omit when unknown. */
  aeroChoice?: AeroChoice;
  /** Altitude unit for new height notes (N032); legacy name matches the file door. */
  distanceUnit?: string;
  /**
   * The figures the flight will load for a catalogue row — its curve file's
   * header mass, not the catalogue's (board Tier 0 row 81). `undefined`: not
   * asked, so the catalogue's stand in and nothing is said; `null`: the curve
   * could not be loaded, so the catalogue's stand in and the note says so.
   * Filled by {@link importCdx1Flown}, which is what the app's open calls.
   */
  flownMotor?: (row: MotorDbEntry) => BackedOutMotor | null | undefined;
}

export function importCdx1(data: ArrayBuffer | Uint8Array | string, opts?: Cdx1ImportOptions): Cdx1ImportResult {
  return readCdx1(data, opts, rasaeroNamesFailed ? null : rasaeroNames);
}

function readCdx1(data: ArrayBuffer | Uint8Array | string, opts: Cdx1ImportOptions | undefined,
  names: RasaeroMotorNames | null | undefined): Cdx1ImportResult {
  // decodeXml, not a blind UTF-8 read: see its note (audit 2026-09-22). A
  // GZIP-compressed file (magic 1f 8b) is inflated first, under the .ork's
  // cap: desktop's GeneralRocketLoader sniffs gzip before the format, so it
  // opens one, and its bytes reached the XML parser here as "XML parse error".
  // A damaged one is refused as damaged (zipMember.ts gunzipCapped).
  // A ZIP (magic "PK") too: desktop's loadStep1 reads the archive's first entry
  // when its name ends in .CDX1 (or .ork/.rkt). Its member is taken the way the
  // .rkt reader takes one, bounded and checksummed (zipMember.ts unzipMember):
  // the first entry named .CDX1, past a macOS `__MACOSX/._` sidecar, else the
  // first real entry, which then reads as whatever it is.
  const inflated = (bytes: Uint8Array) => (bytes[0] === 0x50 && bytes[1] === 0x4b
    ? unzipMember(bytes, '.cdx1', '.CDX1', opts?.maxInflatedBytes)
    : bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipCapped(bytes, '.CDX1', opts?.maxInflatedBytes) : bytes);
  const decoded: { xml: string; note?: string } =
    typeof data === 'string' ? { xml: data } : decodeXml(inflated(data instanceof Uint8Array ? data : new Uint8Array(data)));
  preflightXml(decoded.xml, 'Not a valid RASAero file (XML parse error)');
  const xml = decoded.xml.replace(/^\uFEFF?/, '');
  refuseOversizedForeignXml(xml, 'cdx1');
  // Through the parser seam (xmlParse.ts); same message as before it.
  const doc = parseXml(xml, 'Not a valid RASAero file (XML parse error)');
  const root = doc.documentElement;
  const localRoot = xmlLocalName(root.tagName) === 'RASAeroDocument';
  const documentDesign = doc.querySelector('RASAeroDocument > RocketDesign');
  const rootFallback = !documentDesign && localRoot;
  const design = documentDesign ?? (rootFallback ? root.querySelector(':scope > RocketDesign') : null);
  if (!design) throw new Error('Not a RASAero design file (missing RocketDesign)');
  const states = (tag: string) => design.querySelector(`:scope > ${tag}`) !== null;
  // RASAero marks its design with CP. The older app and desktop OR 24.12 use CD instead.
  const hasRasaeroDesignMarker = states('CP');
  const auxiliary = (tag: string) => doc.querySelector(`RASAeroDocument > ${tag}`)
    ?? (localRoot ? root.querySelector(`:scope > ${tag}`) : null);

  const notes: string[] = decoded.note ? [decoded.note] : [];
  const designs = rootFallback ? root.querySelectorAll(':scope > RocketDesign') : doc.querySelectorAll('RASAeroDocument > RocketDesign');
  if (designs.length > 1) {
    cautionNote(notes, 'I22.multiple-designs', 'This file contains multiple RASAero designs. The app opened one design; check the parts and flight settings before flying.');
  }
  const units = opts?.units ?? { ...INITIAL_UNITS, altitude: opts?.distanceUnit ?? INITIAL_UNITS.altitude };
  const altitudeUnit = units.altitude;
  // Only an explicit False says the file has the model switched off.
  if (text(design, ':scope > ModifiedBarrowman')?.toLowerCase() === 'false'
      && opts?.aeroChoice !== undefined && opts.aeroChoice !== 'eb') {
    cautionNote(notes, 'I23.aero-model', 'Modified Barrowman is off in this file. '
      + `When this import began, the app’s aerodynamics model was ${AERO_NAME[opts.aeroChoice]}. `
      + 'Classic Extended Barrowman matches this setting. Importing leaves the app’s aerodynamics setting as it was.');
  }
  // Which decimal separator the file uses (cdx1Decimal): the one that most of its number fields have. Free text decides nothing, and a
  // file whose only commas could part thousands ("1,500") is not one with a decimal comma: its number stays unreadable and is reported.
  const written = { comma: 0, point: 0, sure: false };
  for (const open: XmlElement[] = [root]; open.length;) { // a list, not recursion: a file may be nested thousands deep
    const el = open.pop()!, tag = xmlLocalName(el.tagName);
    if (tag === 'Comments') continue;
    for (const child of Array.from(el.children)) open.push(child);
    if (el.children.length) continue;
    const raw = el.textContent ?? '';
    for (const field of tag === 'Item' ? machAltFields(raw) ?? [] : [raw]) {
      const mark = /^\s*[-+]?\d*([.,])\d+(?:[eE][-+]?\d+)?\s*$/.exec(field)?.[1];
      if (mark === '.') written.point++;
      else if (mark) { written.comma++; written.sure ||= !/^\s*[-+]?[1-9]\d{0,2},\d{3}\s*$/.test(field); }
    }
  }
  const comma = written.sure && written.comma > written.point;
  if (comma) notes.push('This file writes its numbers with a decimal comma. The app reads them; desktop OpenRocket 24.12 does not.');
  const ignored = new Set<string>();
  /**
   * Tag → the first raw text under it we could not turn into a number. One
   * entry per tag, not per part: a file can have every number of a kind
   * unreadable, and 60 identical notes on a 20-part rocket is a banner nobody
   * reads.
   */
  const unreadable = new Map<string, string>();
  /**
   * A numeric setter replay with the substitution made VISIBLE. xmlNum cannot tell "the field
   * is absent" from "the field is there and unreadable" — both land on the
   * caller's fallback, and this importer's fallbacks are real-looking
   * dimensions, not sentinels (Diameter 4 in, Length 12 in, Chord 4 in,
   * Size 36 in). An unreadable `<Diameter>` on a BT-20-class model (0.736 in)
   * would import as a 4 in tube — 5.4x the diameter, ~30x the reference area,
   * with every drag number, the Barrowman CP and the stability margin
   * meaningless — and '', 'N/A' and '1e999' (Infinity) all land that way.
   * (A decimal comma, `2,5`, is read: cdx1Decimal.)
   * ABSENT stays silent — RASAero legitimately omits fields — while
   * unreadable is collected here and reported once per tag at the end, the
   * same `notes` mechanism every other lossy branch in this importer uses.
   */
  const num = (el: XmlElement, tag: string, fb: number, integer = false, reportUnreadable = true): number => {
    let value = fb;
    // Replay direct fields in order, retaining the previous valid setter.
    // Keep the last-valid/leaf-only read and its receipt together so they
    // cannot inspect different occurrences (including an unreadable last one).
    for (const element of el.querySelectorAll(`:scope > ${tag}`)) {
      const nested = element.children.length > 0;
      const raw = nested ? '(element content)' : element.textContent?.trim() ?? '';
      const parsed = nested ? NaN : cdx1Decimal(raw, comma);
      // Java Integer.parseInt accepts signed decimal integers in int range,
      // never fractions, integer-valued decimals, or exponent notation.
      const valid = Number.isFinite(parsed) && (!integer
        || (/^[+-]?\d+$/.test(raw) && parsed >= -2147483648 && parsed <= 2147483647));
      if (valid) value = parsed;
      else if (reportUnreadable && !unreadable.has(tag)) unreadable.set(tag, noteField(raw, 40) || '(blank)');
    }
    return value;
  };
  const surfaceStr = text(design, ':scope > Surface');
  const surfaceKey = Object.keys(SURFACE_TO_FINISH).find(key => key.toLowerCase() === surfaceStr?.toLowerCase());
  const finish = (surfaceKey ? SURFACE_TO_FINISH[surfaceKey] : undefined) ?? DEFAULT_SURFACE_FINISH;
  const surfaceRoughness = surfaceKey ? PAINT_ROUGHNESS_M[surfaceKey] : undefined;
  // Desktop warns on a surface string it does not know and falls back to
  // regular paint (`RASAeroCommonConstants.java:361-363`); say the same thing
  // rather than silently flying a finish the file never asked for.
  if (surfaceStr !== null && surfaceKey === undefined) {
    cautionNote(notes, 'I04.surface-finish', `Unknown RASAero surface finish “${noteField(surfaceStr)}” — imported as regular paint (60 µm).`);
  }

  const readFin = (parentEl: XmlElement, parentNode: ComponentNode, ordinal: number) => {
    const finElements = parentEl.querySelectorAll(':scope > Fin');
    const finEl = finElements[0];
    if (!finEl) return;
    if (finElements.length > 1) {
      const omitted = finElements.length - 1;
      cautionNote(notes, 'I03.ignored-elements', `“${noteField(nameOr(parentNode, 'Part'))}” (design part ${ordinal}): kept the first fin set and omitted ${omitted} additional fin set${omitted === 1 ? '' : 's'}. The missing fins can change stability. Check the fin layout before flying.`);
    }
    const rootChord = num(finEl, 'Chord', 4) / IN;
    const tipChord = num(finEl, 'TipChord', 2) / IN;
    const sweep = num(finEl, 'SweepDistance', 1) / IN;
    const height = num(finEl, 'Span', 2) / IN;
    const locIn = num(finEl, 'Location', NaN, false, false);
    const hasLocation = Number.isFinite(locIn);
    if (!hasLocation) cautionNote(notes, 'I21.cdx1-fin-location',
      `The file gives no usable location for the fins on “${noteField(nameOr(parentNode, 'Part'))}”. The app places them flush with the back of that part. Check fin placement before flying.`);
    // Fins on a transition/boat tail must be FREEFORM (same trapezoid
    // planform as points) — the kernel refuses trapezoid sets there, so the
    // desktop converts too.
    const onTransition = parentNode.type === 'transition';
    const fin: ComponentNode = {
      type: onTransition ? 'freeformfinset' : 'trapezoidfinset',
      id: freshId(),
      name: 'Fins',
      finCount: Math.max(1, num(finEl, 'Count', 3, true)),
      thickness: num(finEl, 'Thickness', 0.125) / IN,
      // RASAero fin Location = front edge from the tube's BOTTOM.
      position: { method: 'bottom', offset: hasLocation ? rootChord - locIn / IN : 0 },
    };
    if (onTransition) {
      if (height <= 0) cautionNote(notes, 'I04.limits',
        `Fins on “${noteField(nameOr(parentNode, 'Transition'))}”: Span is ${noticeQuantity('length', height, units)}, which gives no usable fin. Check the fin shape before flying.`);
      if (tipChord < 0) cautionNote(notes, 'I04.limits',
        `Fins on “${noteField(nameOr(parentNode, 'Transition'))}”: TipChord is ${noticeQuantity('length', tipChord, units)}. The fin opens as a triangle. Check fin geometry before flying.`);
      // A zero tip chord (an ordinary triangular/delta fin, and RASAero's
      // default) would repeat the tip point. The kernel refuses that zero-length
      // edge as a self-intersection, so the build dies (with "Unknown format
      // conversion: g" until 2026-09-22, naming the fin set since) and the
      // design loses CG, CP, stability and Simulate.
      // Collapse the tip to a single point instead.
      fin['points'] = tipChord > 1e-9
        ? [[0, 0], [sweep, height], [sweep + tipChord, height], [rootChord, 0]]
        : [[0, 0], [sweep, height], [rootChord, 0]];
      repairImportedFinOutline(fin, notes, units);
    } else {
      fin['rootChord'] = rootChord;
      fin['tipChord'] = tipChord;
      fin['sweep'] = sweep;
      fin['height'] = height;
    }
    const sectionName = text(finEl, ':scope > AirfoilSection') ?? '';
    const airfoil = AIRFOIL_SECTIONS[sectionName.toLowerCase()];
    if (airfoil) {
      fin['airfoilSection'] = airfoil;
      fin['crossSection'] = 'airfoil';
      const ler = num(finEl, 'LERadius', 0);
      if (ler > 0) fin['finLeRadius'] = ler / IN;
      const fx1 = num(finEl, 'FX1', 0);
      if (fx1 > 0) fin['airfoilLeDiamond'] = fx1 / IN;
      if (airfoil === 'hexagonal') {
        const fx3 = num(finEl, 'FX3', 0);
        if (fx3 > 0) fin['airfoilTeDiamond'] = fx3 / IN;
      } else if (airfoil === 'doublewedge') {
        // A double wedge's TE chamfer is DERIVED: mean chord − FX1. The file's
        // <FX3> is a stale UI leftover — measured on a tester file, the true TE
        // (32.669 mm) equals (Chord+TipChord)/2 − FX1 exactly while its FX3
        // (0.465 in) matches nothing.
        const te = doubleWedgeTrailingEdge(rootChord, tipChord, fx1 / IN);
        if (te > 0) fin['airfoilTeDiamond'] = te;
      }
    } else {
      const cs = CROSS_SECTIONS[sectionName.toLowerCase()];
      fin['crossSection'] = cs ?? (sectionName ? 'airfoil' : 'square');
      if (!cs && sectionName) cautionNote(notes, 'I04.fin-section', `Unknown RASAero fin section “${noteField(sectionName)}” — imported as Airfoil (pointed); this changes fin drag and mass, so check the fin cross-section.`);
      const ler = num(finEl, 'LERadius', 0);
      if (ler > 0) cautionNote(notes, 'I04.fin-section', `“${noteField(nameOr(fin, 'Fins'))}”: <LERadius> ${noticeQuantity('length', ler / IN, units)} is not used for the “${noteField(sectionName || 'Square')}” fin section. Its leading-edge bluntness drag is not flown; check the fin section before trusting the flight.`);
    }
    (parentNode.children ??= []).push(fin);
  };

  /**
   * `<Protuberance>` → our `protuberance` components (§7.5e). RASAero stores a
   * TOTAL frontal area in square inches per class per tube ("the frontal areas
   * of all the … Protuberances are added up", Users Manual p. 25), plus up to
   * two inclined-flat-plate entries each with its own plate angle in degrees
   * measured from the body tube.
   *
   * A total area carries no shape, so each entry becomes ONE component whose
   * width and height are the side of the equal-area SQUARE — which is Rogers'
   * own convention for entering these ("the resulting final frontal area was
   * turned into a square (same diameter and height) rail guide", RASAero II
   * Comparisons with ARCAS CP and CD Data, slide 2). Length is cosmetic, so it
   * gets the same side: a cube-ish bump that draws sensibly and round-trips the
   * area exactly.
   */
  const readProtuberances = (el: XmlElement, tube: ComponentNode, name: string): void => {
    const IN2 = IN * IN; // in² per m²
    const add = (prot: XmlElement, field: string, dragClass: string, angleDeg: number, label: string) => {
      const areaIn2 = num(prot, field, 0);
      if (areaIn2 < 0) cautionNote(notes, 'I03.hardware',
        `“${noteField(name)}”: ${field} is negative. The protuberance was omitted, so its drag was omitted too. Check the hardware before flying.`);
      if (!(areaIn2 > 0)) return;
      const side = Math.sqrt(areaIn2 / IN2);
      const node: ComponentNode = {
        type: 'protuberance', id: freshId(), name: label,
        dragClass, width: side, height: side, length: side, count: 1, mass: 0,
        position: { method: 'middle', offset: 0 },
      } as unknown as ComponentNode;
      if (dragClass === 'plate') node['plateAngle'] = radiansFromDegrees(angleDeg);
      // Every part under a tube is appended IN PLACE, as the stage pushes are.
      // A spread copied every sibling at each append, N²/2 for N protuberances,
      // fin cans or recessed boat tails under one tube (audit 2026-09-30:
      // 20,000 protuberances took 1.7 s); the tree is this import's own until it
      // returns, so nothing else holds these arrays.
      (tube.children ??= []).push(node);
    };
    for (const prot of Array.from(el.querySelectorAll(':scope > Protuberance'))) {
      add(prot, 'StreamlinedNoBaseDrag', 'streamlined', 0, 'Protuberance (streamlined)');
      add(prot, 'StreamlinedWithBaseDrag', 'streamlinedbase', 0, 'Protuberance (with base drag)');
      for (const i of [1, 2] as const) {
        add(prot, `InclinedPlate${i}FrontalArea`, 'plate',
          num(prot, `InclinedPlate${i}Angle`, 0), `Protuberance (flat plate ${i})`);
      }
    }
    const made = (tube.children ?? []).filter((c) => (c.type as string) === 'protuberance');
    if (made.length > 0) {
      notes.push(`Imported ${made.length} RASAero protuberance${made.length === 1 ? '' : 's'} on ${noteField(name)} `
        + `(${made.map((c) => noticeQuantity('area', (c['width'] as number) * (c['height'] as number), units, { parenthesized: true })).join(', ')}) `
        + '— drag only, entered as equal-area squares; edit the shape in its properties.');
    }
  };

  const mkTube = (el: XmlElement, name: string, ordinal: number): ComponentNode => {
    const tube: ComponentNode = {
      type: 'bodytube',
      id: freshId(),
      name,
      length: num(el, 'Length', 12) / IN,
      outerRadius: num(el, 'Diameter', 4) / IN / 2,
      thickness: CDX1_ASSUMED_WALL_M, // RASAero has no wall data — the desktop fakes 2 mm too
      boreAssumed: true,
    };
    readFin(el, tube, ordinal);
    const lugD = num(el, 'LaunchLugDiameter', 0);
    const lugL = num(el, 'LaunchLugLength', 0);
    if (lugD > 0 && lugL > 0) {
      const radius = Math.max(Number.MIN_VALUE, Math.min(MAX_DIMENSION_M, lugD / IN / 2));
      const parentRadius = Math.max(0, Math.min(MAX_DIMENSION_M, tube['outerRadius'] as number));
      (tube.children ??= []).push({
        type: 'launchlug', id: freshId(), name: 'Launch lug',
        length: lugL / IN, outerRadius: radius, thickness: Math.min(0.001, radius),
        instanceCount: 2, instanceSeparation: (tube['length'] as number) - 0.0508 - lugL / IN,
        position: { method: 'top', offset: 0.0254 },
        angleOffset: -Math.acos(Math.max(-1, Math.min(1, (0.6616 * parentRadius - radius) / (parentRadius + radius)))),
      } as ComponentNode);
    } else if (lugD !== 0 || lugL !== 0) {
      cautionNote(notes, 'I03.hardware', `“${noteField(name)}”: LaunchLugDiameter and LaunchLugLength do not both state positive dimensions. Launch lugs and their drag are omitted. Add the measured hardware before flying or predicted apogee can be too high.`);
    }
    readProtuberances(el, tube, name);
    // Users Manual pp. 19–21: dimensions/area describe ONE item; drag counts TWO.
    const guideD = num(el, 'RailGuideDiameter', 0) / IN;
    const guideH = num(el, 'RailGuideHeight', 0) / IN;
    const shoeArea = num(el, 'LaunchShoeArea', 0) / (IN * IN);
    const addHardware = (kind: 'railguide' | 'launchshoe', width: number, height: number) => {
      (tube.children ??= []).push({
        type: 'protuberance', id: freshId(), name: kind === 'railguide' ? 'RASAero rail guides' : 'RASAero launch shoes',
        rasaeroHardware: kind, dragClass: 'plate', plateAngle: Math.PI / 2,
        width, height, length: width, count: 2, mass: 0, position: { method: 'middle', offset: 0 },
      } as unknown as ComponentNode);
      cautionNote(notes, 'I04.enum', `“${noteField(name)}”: created two ${kind === 'railguide' ? 'rail guides' : 'launch shoes'} as Protuberance parts, with the file's frontal area. Their drag flies as vertical flat plates (Cd 1.17), an approximation of RASAero's hardware drag. Placement is at the tube's middle and mass is zero because the file gives neither; they do not set rail clearance. Check hardware mass, placement and predicted apogee before flying.`);
    };
    if (guideD > 0 && guideH > 0) addHardware('railguide', guideD, guideH);
    else if (guideD !== 0 || guideH !== 0) {
      cautionNote(notes, 'I03.hardware', `“${noteField(name)}”: RailGuideDiameter and RailGuideHeight do not both state positive dimensions. Rail guides and their drag are omitted; add the measured hardware before flying or predicted apogee can be too high.`);
    }
    if (shoeArea > 0) addHardware('launchshoe', Math.sqrt(shoeArea), Math.sqrt(shoeArea));
    else if (shoeArea !== 0) cautionNote(notes, 'I03.hardware', `“${noteField(name)}”: LaunchShoeArea is not positive. Launch shoes and their drag are omitted; add the measured hardware before flying or predicted apogee can be too high.`);
    return tube;
  };

  // ---- sustainer (top-level flat list) ----
  const sustainer: ComponentNode = { type: 'stage', id: freshId(), name: 'Sustainer', children: [] };
  const stages: ComponentNode[] = [sustainer];

  /*
   * AXIAL STATION BOOKKEEPING — why a flat document-order chain is not enough.
   *
   * RASAero's part list is flat, but two of its part kinds OVERLAP the part in
   * front of them and so contribute NO length to the airframe:
   *  - <FinCan> is a tube that slides OVER the tube ahead of it. A flush can
   *    replaces the covered exterior with its own shoulder and tube. Other
   *    overlaps use Desktop's inline PodSet form (FinCanHandler.java:46-58,
   *    :82-93).
   *  - <BoatTail> sitting above a <Booster> is recessed INTO that booster, so
   *    the booster starts where the boat tail starts (BoattailHandler.java:52-65).
   * Stacking either one end-to-end lengthened the rocket by its whole <Length>:
   * measured, MESOS_Last_Preflight_File imported 160.82 in against the 147.32 in
   * its own <Location> fields imply (+9.2 %), Complex.Two-Stage 74.00 against
   * 65.00 (+13.8 %), Show-off 25.34 against 22.00 (+15.2 %) — and every CP,
   * CG and stability number downstream of that length was wrong with it.
   *
   * `stationIn` is the running AFT station in inches — advanced by the parts
   * that really occupy length (nose, body tube, inline transition/boat tail,
   * and a whole booster stage), NOT by the two overlapping kinds. It exists to
   * cross-check <Booster><Location> (below) and to place a fin can that is not
   * flush with its host tube's aft end.
   * `stationAftRadius` is the airframe's outer radius AT that station, which is
   * the fin can's OD once a fin can is in play — the following transition's
   * fore radius has to come from there and not from the host tube it hides
   * (see the Transition/BoatTail branch).
   */
  let lastTube: ComponentNode | undefined; // last STAGE-LEVEL bodytube appended
  let lastTubeAftIn = 0;
  let stationAftRadius: number | undefined;
  let stationIn = 0;
  const hasBoosterEl = Array.from(design.children).some((e) => e.tagName === 'Booster');

  for (const [index, el] of Array.from(design.children).entries()) {
    const ordinal = index + 1;
    switch (el.tagName) {
      case 'NoseCone': {
        const shapeName = text(el, ':scope > Shape') ?? 'Tangent Ogive';
        const shapeKey = Object.keys(NOSE_SHAPES).find(key => key.toLowerCase() === shapeName.toLowerCase());
        const mapped = (shapeKey ? NOSE_SHAPES[shapeKey] : undefined) ?? { shape: 'ogive' };
        // Unknown geometry changes CP and drag; name the fallback (audit 2026-10-11, S1c-6).
        if (shapeKey === undefined) cautionNote(notes, 'I21.nose-shape', `Unknown nose shape “${noteField(shapeName)}” — imported as tangent ogive; check the nose shape.`);
        const nose: ComponentNode = {
          type: 'nosecone', id: freshId(), name: 'Nose cone',
          length: num(el, 'Length', 12) / IN,
          aftRadius: num(el, 'Diameter', 4) / IN / 2,
          thickness: 0.002,
          shape: mapped.shape,
        };
        const power = num(el, 'PowerLaw', NaN);
        const param = shapeKey === 'Power Law' && !Number.isNaN(power) ? power : mapped.param;
        if (param !== undefined) nose['shapeParameter'] = param;
        const blunt = num(el, 'BluntRadius', 0);
        if (blunt > 0) {
          cautionNote(notes, 'I21.blunt-radius', `Ignored RASAero nose <BluntRadius> ${noticeQuantity('length', blunt / IN, units)} — tip blunting is not modeled.`);
        }
        sustainer.children!.push(nose);
        stationIn += num(el, 'Length', 12);
        stationAftRadius = nose['aftRadius'] as number;
        break;
      }
      case 'BodyTube': {
        const tube = mkTube(el, 'Body tube', ordinal);
        sustainer.children!.push(tube);
        lastTube = tube;
        stationIn += num(el, 'Length', 12);
        lastTubeAftIn = stationIn;
        stationAftRadius = tube['outerRadius'] as number;
        break;
      }
      case 'Transition':
      case 'BoatTail': {
        // A .CDX1 transition takes its FRONT diameter implicitly from the part
        // in front of it; the stored <Diameter> just duplicates <RearDiameter>
        // (verified across the fixtures: Diameter 2.5 / RearDiameter 2.5 sitting
        // between a 3" and a 2.5" tube). Taking it literally turned every
        // mid-body transition into a cylinder and put a false step in the
        // airframe — wrong geometry feeding Barrowman CP and body drag, plus
        // spurious DISCONTINUITY warnings. Desktop OpenRocket resolves this with
        // setForeRadiusAutomatic(true); resolving from the preceding sibling is
        // the same thing, with <Diameter> kept only for a leading transition.
        //
        // …but the preceding SIBLING is no longer the preceding part once a fin
        // can moves into a pod: the chain's last child is then the HOST tube the
        // can hides, not the can. `stationAftRadius` is the airframe radius at
        // the current station and knows about the can; the sibling walk stays as
        // the fallback for a leading transition. Measured with the sibling walk
        // alone after the fin-can fix, Complex.Two-Stage's boat tail narrowed
        // from a 3.00 in front instead of 3.25 and MESOS's from 3.15 instead of
        // 3.21 — both contradicting the files' own <BoatTail><Diameter>.
        const prev = sustainer.children![sustainer.children!.length - 1];
        const prevAft = stationAftRadius
          ?? (prev ? numOpt(prev, 'aftRadius') ?? numOpt(prev, 'outerRadius') : undefined);
        const trans: ComponentNode = {
          type: 'transition', id: freshId(),
          name: el.tagName === 'BoatTail' ? 'Boat tail' : 'Transition',
          length: num(el, 'Length', 2) / IN,
          foreRadius: prevAft ?? num(el, 'Diameter', 4) / IN / 2,
          aftRadius: num(el, 'RearDiameter', 3) / IN / 2,
          thickness: 0.002,
          shape: 'conical', // RASAero transitions are always conical
        };
        readFin(el, trans, ordinal);
        // A <BoatTail> with a <Booster> below it is RECESSED into that booster:
        // the booster's shoulder starts where the boat tail starts, so the boat
        // tail occupies none of the axial chain. Desktop hangs it off the
        // previous body tube as an inline pod, TOP / hostTube.getLength()
        // (BoattailHandler.java:52-65) — that is exactly the node built here.
        // Verified against the corpus: Complex.Two-Stage's <Booster><Location>
        // 55 and Show-off's 19 both equal the aft station WITHOUT the boat tail,
        // and were 58 / 20 when we stacked it.
        //
        // DELIBERATE DEVIATION FROM DESKTOP: desktop pod-ises EVERY boat tail,
        // single-stage ones included (and inserts a phantom zero-length tube
        // when the previous child is a nose cone or transition, :66-75). We only
        // do it when a <Booster> follows. It is numerically free either way
        // (ARCAS-Long - 2 measures 53.5001 in / CG 37.4201 / CP 40.6627 /
        // 1.4412 cal inline AND pod-ised), but schematicLayout.ts computes the
        // drawing's totalLen from the TOP-LEVEL chain only, so a pod that
        // overhangs its host tube draws off the right edge and mis-scales the
        // whole schematic. A recessed tail must still start after any inline
        // transition, even when its pod attaches to an earlier body tube.
        if (el.tagName === 'BoatTail' && hasBoosterEl && lastTube) {
          (lastTube.children ??= []).push({
            type: 'podset', id: freshId(), name: 'Boat tail pod',
            instanceCount: 1, radiusOffset: 0, radiusMethod: 'free', angleOffset: 0,
            position: { method: 'top', offset: (lastTube['length'] as number) + (stationIn - lastTubeAftIn) / IN },
            children: [trans],
          } as unknown as ComponentNode);
          notes.push('The boat tail slides inside the booster below it, so it is imported as a pod on '
            + `“${noteField(nameOr(lastTube, 'Body tube'))}”. The booster starts where the boat tail starts, as it does in RASAero.`);
          // stationIn, stationAftRadius and lastTube all stay where they were.
          break;
        }
        sustainer.children!.push(trans);
        stationIn += num(el, 'Length', 2);
        stationAftRadius = trans['aftRadius'] as number;
        break;
      }
      case 'FinCan': {
        const canTube = mkTube(el, 'Fin can tube', ordinal);
        if (!lastTube || sustainer.children!.at(-1) !== lastTube) {
          // No body tube immediately ahead of it to slide over. Desktop THROWS here
          // (FinCanHandler.java:39-44); we keep the old flat behaviour rather
          // than refuse the file. No .CDX1 in the 54-design corpus does this.
          cautionNote(notes, 'I21.fin-can-flat', 'This file’s fin can has no body tube immediately in front of it to slide over, so it is '
            + 'imported as a plain body tube — it adds its own length to the rocket.');
          sustainer.children!.push(canTube);
          lastTube = canTube;
          stationIn += num(el, 'Length', 12);
          lastTubeAftIn = stationIn;
          stationAftRadius = canTube['outerRadius'] as number;
          break;
        }
        const shLen = Math.max(0, num(el, 'ShoulderLength', 0)) / IN;
        const insideDia = num(el, 'InsideDiameter', 0);
        const hostR = lastTube['outerRadius'] as number;
        const canR = canTube['outerRadius'] as number;
        const insideR = insideDia > 0 ? insideDia / IN / 2 : hostR;
        const shoulder: ComponentNode | undefined = shLen > 0 ? {
          type: 'transition', id: freshId(), name: 'Fin can shoulder',
          length: shLen, foreRadius: insideR, aftRadius: canR,
          thickness: CDX1_ASSUMED_WALL_M, shape: 'conical',
        } : undefined;
        // Desktop hard-codes BOTTOM/0 and never reads <Location> or <Offset> —
        // RASAeroCommonConstants has no Offset constant at all, and
        // BaseHandler.java:52-53 parses <Location> into a field no handler
        // reads. Across the corpus <Offset> appears ONLY on <FinCan>, in three
        // designs, and is always −<Length> against a <Location> that is the HOST
        // TUBE'S AFT station (MESOS −8/8 at 66.85, Complex −6/6 at 55, Show-off
        // −2.34/2.34 at 8) — i.e. bottom-flush, desktop's answer exactly. So
        // honour the two fields only where they DISAGREE with flush, and say so
        // rather than silently trusting a convention nothing in the corpus
        // exercises.
        const locIn = num(el, 'Location', NaN);
        const offIn = num(el, 'Offset', NaN);
        const canLen = canTube['length'] as number;
        let bottomOffM = 0;
        if (Number.isFinite(locIn) && Number.isFinite(offIn)) {
          const delta = finCanBottomOffset(locIn + offIn + num(el, 'Length', 12) - stationIn);
          if (delta !== 0) {
            bottomOffM = delta / IN;
            notes.push(`This file’s fin can is not flush with the tube’s aft end — its <Location> ${locIn} `
              + `and <Offset> ${offIn} put it ${noticeQuantity('length', Math.abs(delta) / IN, units)} `
              + `${delta > 0 ? 'aft of' : 'ahead of'} that tube’s end. The pod keeps that offset. Check it against the original design.`);
          }
        }
        const covered = canLen + shLen;
        const hostLen = lastTube['length'] as number;
        const hostName = noteField(nameOr(lastTube, 'Body tube'));
        stationAftRadius = Math.max(stationAftRadius ?? hostR, finCanJointRadius(hostR, canR, insideR, canLen, shLen, bottomOffM));
        if (bottomOffM === 0 && covered > 0 && hostLen > covered && lastTube['rasaeroPart'] !== 'fincan'
          && canLen >= 0 && canR >= hostR && (!shoulder || insideR <= canR)) {
          const shortened = hostLen - covered;
          lastTube['length'] = shortened;
          for (const child of lastTube.children ?? []) {
            const pos = child.position;
            if (pos?.method === 'bottom') pos.offset += covered;
            // CDX1 supplies area alone for these drag parts. Keep their assumed placement.
            if (pos?.method === 'middle' && !((child.type as string) === 'protuberance'
              && child['mass'] === 0 && pos.offset === 0)) pos.offset += covered / 2;
            if (child.type === 'launchlug') {
              const spare = shortened - (child['length'] as number);
              const margin = Math.min(0.0254, Math.max(0, spare / 2));
              child.position = { method: 'top', offset: margin };
              child['instanceSeparation'] = Math.max(0, spare - 2 * margin);
            }
          }
          canTube['rasaeroPart'] = 'fincan';
          (canTube.children ??= []).push({
            type: 'innertube', id: freshId(), name: 'Fin can liner', rasaeroPart: 'fincanliner',
            outerRadius: hostR, thickness: CDX1_ASSUMED_WALL_M, length: covered,
            position: { method: 'bottom', offset: 0 },
          });
          if (shoulder) sustainer.children!.push(shoulder);
          sustainer.children!.push(canTube);
          lastTube = canTube;
          notes.push(`The RASAero fin can replaces the covered end of “${hostName}” in the airframe. `
            + 'The inner liner carries the covered tube’s mass and the overall length stays the same.');
          break;
        }
        (lastTube.children ??= []).push({
          type: 'podset', id: freshId(), name: 'Fin can',
          instanceCount: 1, radiusOffset: 0, radiusMethod: 'free', angleOffset: 0,
          position: { method: 'bottom', offset: bottomOffM },
          children: shoulder ? [shoulder, canTube] : [canTube],
        } as unknown as ComponentNode);
        notes.push('The RASAero fin can slides over the tube in front of it, so it is imported as a pod '
          + `on “${hostName}”${bottomOffM === 0 ? ', flush with that tube’s aft end' : ''} — it adds no length. It shows in the tree `
          + 'as “Fin can”.');
        break;
      }
      case 'Booster': {
        const idx = stages.length;
        const stageName = idx === 1 ? 'Booster' : `Booster ${idx}`;
        const stage: ComponentNode = { type: 'stage', id: freshId(), name: stageName, children: [] };
        const shoulderLen = num(el, 'ShoulderLength', 0);
        const insideDia = num(el, 'InsideDiameter', 0);
        if (shoulderLen > 0) {
          stage.children!.push({
            type: 'transition', id: freshId(), name: `${stageName} shoulder`,
            length: shoulderLen / IN,
            foreRadius: insideDia > 0 ? insideDia / IN / 2 : stationAftRadius ?? num(el, 'Diameter', 4) / IN / 2,
            aftRadius: num(el, 'Diameter', 4) / IN / 2,
            thickness: 0.002, shape: 'conical',
          } as ComponentNode);
        }
        const boosterTube = mkTube(el, `${stageName} body tube`, ordinal);
        stage.children!.push(boosterTube);
        const btLen = num(el, 'BoattailLength', 0);
        const btRear = num(el, 'BoattailRearDiameter', 0);
        if (btLen > 0 && btRear <= 0) {
          cautionNote(notes, 'I21.booster-boattail', `${stageName} boat tail is omitted because its rear diameter is missing or nonpositive (BoattailRearDiameter). Its length still advances the next station; the missing geometry changes drag and mass. Check the boat tail before flying.`);
        } else if (btRear > 0 && btLen <= 0) {
          cautionNote(notes, 'I21.booster-boattail', `${stageName} boat tail is omitted because BoattailLength is missing or nonpositive despite a positive BoattailRearDiameter. The missing geometry changes drag and mass. Check the boat tail before flying.`);
        }
        if (btLen > 0 && btRear > 0) {
          stage.children!.push({
            type: 'transition', id: freshId(), name: `${stageName} boat tail`,
            length: btLen / IN,
            foreRadius: num(el, 'Diameter', 4) / IN / 2,
            aftRadius: btRear / IN / 2,
            thickness: 0.002, shape: 'conical',
          } as ComponentNode);
        }
        stages.push(stage);
        /*
         * READ-ONLY cross-check, never a reposition. <Booster><Location> is the
         * SHOULDER start (2,4-D 70.875 with ShoulderLength 10; SS Wild Bash 47
         * then 83 = 47 + shoulder 3 + length 33), which is exactly `stationIn`
         * here once the fin can and a recessed boat tail have stopped inflating
         * it. Across the 54 distinct corpus designs it agrees to <0.001 in
         * EVERYWHERE except ThreeCarbYen-2018's second booster, whose stored
         * 170.625 sits 2.1875 in ahead of the stack — exactly booster 1's own
         * <ShoulderLength>, i.e. a cached <Location> RASAero never reflowed.
         * SS Wild Bash proves the opposite convention on the same shape, so the
         * corpus is 1-1 on the only two files that discriminate and desktop
         * breaks the tie: BoosterHandler.java:76-86 builds the shoulder as an
         * exposed Transition INSIDE the booster stage, which is what we build
         * above, and no desktop handler reads <Location> at all. So say the
         * numbers disagree and let the user decide; do not move the stage.
         */
        const boosterLocIn = num(el, 'Location', NaN);
        if (Number.isFinite(boosterLocIn) && Math.abs(boosterLocIn - stationIn) > 0.01) {
          const [actual, built] = noticeComparison('length', boosterLocIn / IN, stationIn / IN, units);
          cautionNote(notes, 'I21.booster-location', `${noteField(stageName)}: the file says it starts at ${actual.startsWith('just ') ? 'a slightly different station' : actual}, but the parts above `
            + `it add up to ${built}. Built from the parts — a stale <Location> is the `
            + 'usual cause, but check this one against RASAero.');
        }
        stationIn += Math.max(0, shoulderLen) + num(el, 'Length', 12) + Math.max(0, btLen);
        stationAftRadius = (btLen > 0 && btRear > 0)
          ? btRear / IN / 2
          : boosterTube['outerRadius'] as number;
        // A booster stage is its own axial chain — nothing above it can slide
        // over a lower stage, so lastTube must not survive into it.
        lastTube = undefined;
        break;
      }
      case 'Surface': case 'CD': case 'ModifiedBarrowman': case 'Turbulence':
      case 'SustainerNozzle': case 'Booster1Nozzle': case 'Booster2Nozzle':
      case 'UseBooster1': case 'UseBooster2': case 'Comments':
        // Scalar design fields — Surface and ModifiedBarrowman handled above, the three Design-tab
        // nozzles read in the simulation block below (they are the FALLBACK
        // behind each <Simulation>'s own nozzle), the rest N/A.
        break;
      default:
        ignored.add(el.tagName);
    }
  }

  if (stages.every((s) => (s.children ?? []).length === 0)) {
    throw new Error('No supported components found in this RASAero design.');
  }

  // ---- recovery: two indexed slots on <Recovery> ----
  const recovery = auxiliary('Recovery');
  if (recovery) {
    // Compatibility checks must retain empty elements and Unicode whitespace;
    // xmlText intentionally normalizes both for the app's own import defaults.
    const rawRecoveryValues = (field: string) => Array.from(recovery.querySelectorAll(`:scope > ${field}`), element => element.textContent ?? '');
    const rawRecovery = (field: string) => rawRecoveryValues(field).at(-1) ?? null;
    const firstTube = sustainer.children!.find((c) => c.type === 'bodytube');
    const firstEnabled = (text(recovery, ':scope > Event1') ?? 'false').toLowerCase() === 'true'
      && (text(recovery, ':scope > EventType1') ?? 'None') !== 'None';
    const secondEvent = text(recovery, ':scope > EventType2') ?? 'None';
    const reverseRoles = firstEnabled && text(recovery, ':scope > EventType1') === 'Altitude'
      && (text(recovery, ':scope > Event2') ?? 'false').toLowerCase() === 'true'
      && secondEvent !== 'None' && secondEvent !== 'Altitude'
      && [1, 2].every(slot => ['Parachute', 'None'].includes(text(recovery, `:scope > DeviceType${slot}`) ?? 'Parachute'));
    const desktopEnabled = (slot: number) => rawRecovery(`Event${slot}`)?.toLowerCase() === 'true'
      && rawRecovery(`EventType${slot}`) !== 'None';
    // Keep each slot's diagnostics together, including overlapping numeric and
    // string compatibility problems, without dropping either consequence.
    const recoveryEventNotes = new Map<number, string[]>();
    const recoveryEventNote = (slot: number, message: string) => {
      const messages = recoveryEventNotes.get(slot) ?? [];
      messages.push(message);
      recoveryEventNotes.set(slot, messages);
    };
    const pairedApogee = firstEnabled
      && (text(recovery, ':scope > Event2') ?? 'false').toLowerCase() === 'true'
      && text(recovery, ':scope > EventType1') === 'Apogee'
      && text(recovery, ':scope > EventType2') === 'Apogee'
      && ['Parachute', 'None'].includes(text(recovery, ':scope > DeviceType2') ?? 'Parachute');
    const pairedAltitude = pairedApogee ? num(recovery, 'Altitude2', NaN) : NaN;
    const movePairedMain = pairedApogee && pairedAltitude > 0;
    // Desktop parses every supplied double, even in disabled slots, and
    // unboxes all required doubles before creating an enabled parachute.
    const recoveryProblems = [1, 2].map(slot => {
      const enabled = desktopEnabled(slot) && (slot === 1 || desktopEnabled(1));
      const device = rawRecovery(`DeviceType${slot}`);
      const fields = ['Altitude', 'Size', 'CD'].filter(field => {
        const value = rawRecovery(`${field}${slot}`);
        const required = enabled && (device === 'Parachute' || device === 'None')
          && (field !== 'Size' || device !== 'None');
        return rawRecoveryValues(`${field}${slot}`).some(value => !javaDoubleText(cdx1Point(value, comma)))
          || (required && !javaDoubleText(cdx1Point(value, comma)));
      }).map(field => `${field}${slot}`);
      if (rawRecovery(`Event${slot}`) === null) fields.push(`Event${slot}`);
      if (enabled && rawRecovery(`EventType${slot}`) === null) fields.push(`EventType${slot}`);
      if (enabled && rawRecovery(`DeviceType${slot}`) === null) fields.push(`DeviceType${slot}`);
      if (fields.length) {
        const event = text(recovery, `:scope > EventType${slot}`);
        const appDevice = text(recovery, `:scope > DeviceType${slot}`) ?? 'Parachute';
        const appEnabled = (text(recovery, `:scope > Event${slot}`) ?? 'false').toLowerCase() === 'true'
          && (event ?? 'None') !== 'None' && (slot === 1 || firstEnabled);
        const cd = appEnabled && (appDevice === 'Parachute' || appDevice === 'None')
          ? num(recovery, `CD${slot}`, NaN) : NaN;
        const fallback = appEnabled && (appDevice === 'Parachute' || appDevice === 'None')
          ? `The app uses ${slot === 2 && movePairedMain ? noticeQuantity('altitude', pairedAltitude / FT, units) : event !== 'Altitude' ? 'apogee' : noticeQuantity('altitude', num(recovery, `Altitude${slot}`, 500) * 0.3048, units)} deployment, a ${noticeQuantity('length', (appDevice === 'None' ? 0 : num(recovery, `Size${slot}`, 36)) * 0.0254, units)} diameter and ${Number.isFinite(cd) && cd !== 0 ? `Cd ${noticeNumber(cd)}` : 'automatic Cd 0.8'} for this slot.`
          : 'This slot is ignored by the app; no recovery device is added for it.';
        const inputs = fields.map(field => `${field} (“${noteField(rawRecoveryValues(field).find(value => !javaDoubleText(cdx1Point(value, comma))) ?? rawRecovery(field) ?? '(missing)')}”)`).join(', ');
        recoveryEventNote(slot, `RASAero recovery ${inputs} missing or unreadable; desktop OpenRocket 24.12 cannot import this file. ${fallback} Repair the named fields and check recovery before flying.`);
      }
      return fields;
    });
    const validRecovery = recoveryProblems.every(fields => fields.length === 0);
    const desktopPaired = [1, 2].every(index => desktopEnabled(index)
      && rawRecovery(`EventType${index}`) === 'Apogee')
      && ['Parachute', 'None'].includes(rawRecovery('DeviceType2') ?? '');
    for (const slot of [1, 2] as const) {
      const appEvent = text(recovery, `:scope > EventType${slot}`) ?? 'None';
      const appDevice = text(recovery, `:scope > DeviceType${slot}`) ?? 'Parachute';
      const appCreates = (text(recovery, `:scope > Event${slot}`) ?? 'false').toLowerCase() === 'true'
        && appEvent !== 'None' && (slot === 1 || firstEnabled)
        && ['Parachute', 'None'].includes(appDevice);
      const desktopCreates = desktopEnabled(slot) && (slot === 1 || desktopEnabled(1))
        && ['Parachute', 'None'].includes(rawRecovery(`DeviceType${slot}`) ?? '');
      // Let the paired warning govern the omissions/event differences it
      // explains; retain HF14 for other differences such as duplicate sizes.
      const pairedExplainsSlot = pairedApogee && validRecovery && (!desktopPaired
        || (slot === 1 && !['Parachute', 'None'].includes(rawRecovery('DeviceType1') ?? '')));
      const desktopOnlyPair = slot === 2 && desktopPaired && !pairedApogee;
      if (!pairedExplainsSlot
        && (appCreates !== desktopCreates || (appCreates && (rawRecovery(`DeviceType${slot}`) !== appDevice
          || rawRecovery(`EventType${slot}`) !== appEvent || desktopOnlyPair)))) {
        recoveryEventNote(slot, `RASAero recovery slot ${slot}: the app uses trimmed fields and a missing or empty DeviceType defaults to Parachute. Desktop OpenRocket reads untrimmed recovery values (the last occurrence) and ${!desktopCreates ? 'would omit this device' : !appCreates ? 'would keep this device' : 'can use a different device size or deployment event'}, if the file opens there. The app ${appCreates ? 'keeps this recovery device active' : 'omits this recovery device'}; recovery drag, deployment and landing speed can differ.${desktopOnlyPair ? ` Desktop OR changes slot 2 to Altitude at the file's Altitude2 value “${noteField(rawRecovery('Altitude2') ?? '')}” ft; at 0 ft it may not open before landing.` : ''} Check recovery in both programs before flying.`);
      }
      if ((text(recovery, `:scope > Event${slot}`) ?? 'false').toLowerCase() !== 'true') continue;
      let eventType = text(recovery, `:scope > EventType${slot}`) ?? 'None';
      if (eventType === 'None') continue;
      if (slot === 2 && !firstEnabled) {
        cautionNote(notes, 'I04.recovery-disabled', 'RASAero recovery slot 2 is ignored because slot 1 is disabled or has no event. Desktop OR ignores slot 2 when its untrimmed Event1 is false or EventType1 is exactly None, if the file opens there. No recovery device is added for slot 2; check recovery before flying.');
        continue;
      }
      const deviceType = text(recovery, `:scope > DeviceType${slot}`) ?? 'Parachute';
      if (deviceType !== 'Parachute' && deviceType !== 'None') {
        cautionNote(notes, 'I04.recovery-device', `Unknown RASAero recovery device type “${noteField(deviceType)}” in slot ${slot} — ignored; no recovery device is added for this slot.`);
        continue;
      }
      if (eventType !== 'Apogee' && eventType !== 'Altitude') {
        recoveryEventNote(slot, `RASAero recovery slot ${slot}: unknown event “${noteField(eventType)}”; using apogee, as desktop OpenRocket does. Recovery can open at a different time; check deployment before flying.`);
        eventType = 'Apogee';
      }
      if (slot === 2 && pairedApogee) {
        const altitude2 = rawRecovery('Altitude2') ?? '';
        // Match num's last-readable, leaf-only selection, preserving the
        // spelling of the token that supplied the deployed height.
        const usedAltitude2 = Array.from(recovery.querySelectorAll(':scope > Altitude2'))
          .filter(field => field.children.length === 0 && Number.isFinite(cdx1Decimal(field.textContent, comma)))
          .at(-1)?.textContent ?? '';
        // The shared check requires altitude only for devices desktop creates.
        // Disabled slots and unknown devices may omit it without an exception.
        const appFirstDevice = text(recovery, ':scope > DeviceType1') ?? 'Parachute';
        if (movePairedMain) eventType = 'Altitude';
        const appDeployment = (['Parachute', 'None'].includes(appFirstDevice)
          ? '' : 'the app omits the unknown slot 1 device; ')
          + (movePairedMain
            ? `the app changes slot 2 to Altitude at ${noticeQuantity('altitude', pairedAltitude / FT, units)} using the file's Altitude2 value “${noteField(usedAltitude2)}” ft.`
            : 'the app keeps supported devices at apogee because Altitude2 is not a readable positive height.');
        recoveryEventNote(slot, `Both RASAero recovery slots say Apogee; ${appDeployment} ${validRecovery
          ? desktopPaired
            ? `${['Parachute', 'None'].includes(rawRecovery('DeviceType1') ?? '') ? '' : 'Desktop OR omits slot 1 because its untrimmed DeviceType1 is not Parachute or None. Do not assume both devices will be present. '}RASAero itself and desktop OR use an Altitude event for slot 2 at the file’s Altitude2 value “${noteField(altitude2)}” ft; desktop OR does this when it can import the file; hand-edited numeric fields can prevent that.${movePairedMain ? '' : ' Deployment can differ from apogee; at 0 ft it may not open before landing.'}`
            : 'Desktop OR reads Event, EventType and DeviceType without trimming, using the last occurrence of each: unknown, empty or padded strings can disable or omit a device, or change its deployment event. Do not assume both devices will be present or deploy as in the app. Check both slots in desktop OR if the file opens there.'
          : 'Recovery fields are missing or unreadable; desktop OpenRocket 24.12 cannot import this file. Repair the named recovery fields before opening it there.'} Check recovery before flying in those tools.`);
      }
      const cd = num(recovery, `CD${slot}`, NaN);
      const chute: ComponentNode = {
        type: 'parachute', id: freshId(),
        name: (slot === 1) !== reverseRoles ? 'Drogue' : 'Main',
        diameter: deviceType === 'None' ? 0 : num(recovery, `Size${slot}`, 36) / IN,
        cd: Number.isFinite(cd) && cd !== 0 ? cd : undefined,
        deployEvent: eventType === 'Apogee' ? 'apogee' : 'altitude',
        position: { method: 'top', offset: 0.02 },
      } as ComponentNode;
      if (deviceType === 'None') {
        cautionNote(notes, 'I04.recovery-none', `RASAero recovery slot ${slot} has DeviceType None: imported as a zero-diameter parachute. Desktop OR uses zero diameter for an enabled slot whose untrimmed DeviceType is exactly None, if the file opens there. It supplies no canopy drag; check recovery before flying.`);
      }
      // Deliberately depart from desktop OR 24.12 RecoveryHandler.java:185,
      // which sets CD literally: real RASAero mains use 0 for an unset Cd.
      // Flying those as zero drag would remove the main's recovery drag.
      if (cd === 0) {
        cautionNote(notes, 'I04.recovery-cd', `The RASAero file gives ${noteField(nameOr(chute, 'Parachute'))} a drag coefficient of 0, which RASAero uses for an unset value; the app uses its automatic Cd of 0.8; enter the canopy's Cd if you know it.`,
          { part: chute.name });
      }
      if (eventType === 'Altitude') {
        chute['deployAltitude'] = num(recovery, `Altitude${slot}`, 500) / FT;
      }
      if (firstTube) {
        (firstTube.children ??= []).push(chute);
      } else {
        sustainer.children!.push(chute);
      }
    }
    for (const messages of recoveryEventNotes.values()) {
      cautionNote(notes, 'I04.recovery-event', messages.join(' '));
    }
  }

  // ---- launch site: feet / °F / in-Hg / mph → SI (desktop LaunchSiteHandler) ----
  let launch: Partial<LaunchConditions> | undefined;
  let launchForSite: Cdx1ImportResult['launchForSite'];
  const site = auxiliary('LaunchSite');
  if (site) {
    launch = {};
    // Each value is clamped into the Launch panel's own bounds, with a note in
    // the file's units (audit 2026-09-22) — the rule the .ork reader follows.
    // Nothing downstream re-checks a rod or wind value (kernelSimOptions passes
    // them as stored), so a <RodAngle>80</RodAngle> used to fly an 80° rail,
    // and the <Altitude> reached the atmosphere unclamped (150,000 ft once made
    // an import note read "about NaN mbar").
    const ft = (m: number, against?: number): string => noticeQuantity('altitude', m, units, { against });
    const alt = num(site, 'Altitude', NaN) / FT;
    if (!Number.isNaN(alt)) {
      launch.launchAltitudeM = importLaunchValue(alt, SITE_ALTITUDE_M_RANGE,
        { what: 'launch site altitude', field: 'Site altitude', show: ft,
          showField: opts?.distanceUnit === undefined ? undefined : (x) => deployAltitudeText(x, altitudeUnit) }, notes);
    }
    // The pad's air is believed only inside the envelope the Temperature and
    // Station pressure fields enforce on a typed value (audit 2026-09-22) —
    // the same arrays the .ork reader checks its <atmosphere> against. This
    // reader had none, and nothing downstream checked either, so a unit
    // mistake flew raw: hPa typed into this in-Hg field
    // (<Pressure>1013.25</Pressure>) is 34,313 hPa and flew 34x sea-level
    // density; <Temperature>-300</Temperature> (°F) flew 88.7 K. Out of range
    // the field is left blank — the site's standard day, as a blank flies —
    // and the note says so in the user's units.
    const temp = num(site, 'Temperature', NaN);
    if (!Number.isNaN(temp)) {
      const c = (temp - 32) * 5 / 9;
      if (noticeEqual(c, Math.min(PAD_TEMP_C_RANGE[1], Math.max(PAD_TEMP_C_RANGE[0], c)))) {
        launch.temperatureC = Math.min(PAD_TEMP_C_RANGE[1], Math.max(PAD_TEMP_C_RANGE[0], c));
      } else {
        launch.temperatureC = null;
        // Bound by bound, not `.map`, which hands back number[] and loses the pair.
        const toF = (b: number) => noticeQuantity('temperature', b + 273.15, units);
        const loF = toF(PAD_TEMP_C_RANGE[0]);
        const hiF = toF(PAD_TEMP_C_RANGE[1]);
        cautionNote(notes, 'I25.temperature', `Launch site: this file's temperature, ${noticeComparison('temperature', c + 273.15, (c < PAD_TEMP_C_RANGE[0] ? PAD_TEMP_C_RANGE[0] : PAD_TEMP_C_RANGE[1]) + 273.15, units)[0].startsWith('just ') ? 'just outside the supported range' : noticeQuantity('temperature', c + 273.15, units)}, `
          + `is outside the ${loF} to ${hiF} the Temperature field `
          + 'accepts. The temperature reading was ignored. Flying the standard temperature for '
          + 'the site altitude instead — set it under Launch conditions if you know it.');
      }
    }
    // RASAero writes <Pressure>0</Pressure> for "unset". Unset means
    // explicit ISA (null), never an ABSENT field: App
    // merges launch over the previous design's conditions, and an absent
    // pressure would let a stale barometric reading survive into this import.
    const press = num(site, 'Pressure', 0);
    const hPa = press * INHG;
    // Use the altitude the app flies, including any clamp applied above.
    const showPressure = (value: number) => noticeQuantity('pressure', value * 100, units);
    const pressureAt = (altitude: number | undefined, receipt: string[], retained = false): Partial<LaunchConditions> => {
      const pad = press > 0 ? cdx1PadPressure(hPa, altitude ?? 0) : null;
      if (pad) {
        const source = `Launch site: RASAero stores sea-level pressure. The file states ${showPressure(hPa)}`;
        const used = retained && altitude !== undefined
          ? `. With no usable altitude in the file, the app keeps the site altitude of ${ft(altitude)}. It ${pad.fromStation ? 'keeps the file’s pressure as a station reading and ' : ''}flies ${showPressure(pad.hPa)} at the pad.`
          : altitude === undefined
            ? `. With no usable site altitude in the file, the app flies ${showPressure(pad.hPa)} at the pad.`
            : pad.fromStation
              ? ', which fits this site’s station pressure. The app keeps it as a station reading and flies it at the pad.'
              : (pad.bothCredible ? ', which could also be a station reading here. The app reads it as sea-level pressure.' : '.')
                + ` At a site altitude of ${ft(altitude)}, the app flies ${showPressure(pad.hPa)} at the pad.`;
        receipt.push(source + used);
        return { pressureHPa: pad.hPa, ...(!pad.fromStation && altitude !== undefined && altitude > 0
          ? { cdx1PressureConversion: { pressureHPa: pad.hPa, launchAltitudeM: altitude } } : {}) };
      }
      if (press !== 0) {
        const [low, high] = PAD_PRESSURE_HPA_RANGE;
        const against = (hPa < low ? low : high) * 100;
        const rejected = noticeComparison('pressure', hPa * 100, against, units)[0].startsWith('just ')
          ? 'just outside the supported range' : showPressure(hPa);
        const reason = pressureInRange(hPa, PAD_PRESSURE_HPA_RANGE) === null
          ? `${rejected}, is outside the ${showPressure(low)} to ${showPressure(high)} the Station pressure `
            + 'field accepts. (That file field holds in-Hg: sea level is 29.92 in it, not 1013.25.) '
          : `${showPressure(hPa)}, does not yield a supported pad pressure for this site. `;
        cautionNote(receipt, 'I25.pressure', `Launch site: this file's pressure, ${reason}`
          + 'The pressure reading was ignored. The app uses the standard pressure for the site altitude. '
          + 'Set the station pressure under Launch conditions if you know it.');
      }
      return { pressureHPa: null };
    };
    const pressureNoteIndex = notes.length;
    Object.assign(launch, pressureAt(launch.launchAltitudeM, notes));
    if (launch.launchAltitudeM === undefined && press > 0 && pressureInRange(hPa, PAD_PRESSURE_HPA_RANGE) !== null) {
      const provisional = notes[pressureNoteIndex]!;
      launchForSite = (altitude, receipt = []) => {
        const index = receipt.indexOf(provisional);
        if (index >= 0) receipt.splice(index, 1);
        return pressureAt(altitude, receipt, true);
      };
    }
    const rodAngle = num(site, 'RodAngle', NaN);
    if (!Number.isNaN(rodAngle)) {
      launch.launchRodAngleDeg = importLaunchValue(rodAngle, ROD_ANGLE_DEG_RANGE,
        { what: 'launch rod angle', field: 'Rod angle', show: (d, bound) => bound !== undefined && !noticeEqual(d, bound) && noticeNumber(d, 6) === noticeNumber(bound, 6) ? `just ${d < bound ? 'below' : 'above'} ${noticeNumber(bound, 6)}°` : `${noticeNumber(d, 6)}°` }, notes);
    }
    // The format has no rod direction, so the rail leans into the wind — and
    // that is STATED, as aim 0, for the same reason the pressure above is: App
    // merges an open's launch over the panel's, and an absent aim would let the
    // previous design's Rod aim survive into this one (weather build, step 2).
    launch.launchRodAimDeg = 0;
    const rodLen = num(site, 'RodLength', NaN); // FEET, unlike the part geometry
    if (!Number.isNaN(rodLen)) {
      launch.launchRodLengthM = importLaunchValue(rodLen / FT, ROD_LENGTH_M_RANGE,
        { what: 'launch rod length', field: 'Rod length', show: (m, against) => noticeQuantity('length', m, units, { against }) }, notes);
    }
    const wind = num(site, 'WindSpeed', NaN);
    if (!Number.isNaN(wind)) {
      launch.windAverage = importLaunchValue(Math.abs(wind) / MPH, WIND_MS_RANGE,
        { what: 'wind speed', field: 'Wind avg', show: (v, against) => noticeQuantity('windspeed', v, units, { against }) }, notes);
      // Users Manual p. 78: "Positive wind speed is a headwind … Negative wind speed is a tailwind". The app's wind has no sign;
      // which way the rail leans is the Rod aim. Until v0.271 a tailwind was refused and flew as no wind.
      if (wind < 0) {
        launch.launchRodAimDeg = 180;
        notes.push(`The file states a tailwind of ${noticeQuantity('windspeed', launch.windAverage, units)}. The app’s wind has no sign, so Rod aim under Launch conditions is 180° (downwind).`);
      }
    }
  }

  // ---- simulations → motors + flight configurations (desktop SimulationHandler) ----
  const configs: LayeredOrkFlightConfig[] = [];
  const ignitionDefaults: Record<string, IgnitionTuple> = {};
  // The file-order simulation number the USER sees in RASAero, keyed by config
  // id. Engine-less sims produce no configuration, so a config's position in
  // `configs` diverges from its number as soon as a file carries one — and the
  // notes below quote the number. Kept as data instead of being surgically
  // recovered from the id string, whose 'rasaero-sim-N' format is otherwise a
  // private naming choice.
  const simNumbers = new Map<string, number>();
  const unattached = new Set<string>();
  const unreadableEngines = new Set<string>();
  const lists = Array.from(design.parentElement?.querySelectorAll(':scope > SimulationList') ?? []);
  const sims = lists.flatMap(list => Array.from(list.querySelectorAll(':scope > Simulation')));
  const simulationOrdinals = new Map(sims.map((sim, i) => [sim, i + 1]));
  /*
   * NOZZLE EXIT DIAMETER — RASAero keeps it in TWO places and flies with one.
   *
   * `<RocketDesign><SustainerNozzle|Booster1Nozzle|Booster2Nozzle>` is the
   * Design tab; `<Simulation><Sustainer|Booster1|Booster2NozzleDiameter>` is
   * per simulation. The per-simulation value governs the flight: Chuck
   * Rogers's own `MESOS_Last_Preflight_File.CDX1` carries 0/0 on the Design
   * tab and 2.15/3.33 in in its simulation, and its stored apogee (266,294 ft)
   * is 58 % above his no-nozzle run of the same rocket (168,979 ft) — with
   * Design-tab zeros, the Design tab cannot be what RASAero read. Users also
   * maintain the simulation value and let the Design tab go stale (the
   * LEM-M2B family: Design tab 0.5 in on every save, simulations 0.44 then
   * 0.9). So: the simulation's value, and when that is 0 but the Design tab
   * is not, the Design tab's (3 of the 51 distinct corpus designs —
   * vb38-dragstudy02 and the two ARCAS No Fins files — are filled in only
   * there). A stated 0 in the winning field means OFF, just as in .ork;
   * absent or invalid flight and Design fields stay automatic when neither
   * source supplies a valid value. Preserve the positive simulation / Design
   * fallback order (Eric, 2026-11-27).
   * Eric's ruling 2026-09-07 on docs/research/rasaero-nozzle-diameters-2026-09-07.md.
   *
   * Desktop OpenRocket 24.12 reads neither (no nozzle handling anywhere under
   * file/rasaero/importt/), so this is a deliberate step past parity: our
   * kernel already spends the number — Rogers Kbf (the default) and the
   * supersonic model subtract the exit area from the base while the stage
   * thrusts (BarrowmanCalculator patch) — and every non-zero value in the
   * corpus (0.04–3.33 in = 1.0–84.6 mm) sits inside the field's 1–200 mm
   * range. Apogee moves by well under 1 % on the designs that gain a value.
   *
   * It is carried PER CONFIGURATION (`OrkFlightConfig.nozzles`, every stage,
   * 0 = none) and App.applyConfig writes it onto the stage nodes, the way
   * separation already switches, so a file whose simulations disagree shows
   * the nozzle of the configuration on screen. The chosen configuration's
   * values are baked onto the stage nodes below with its separation.
   */
  const NOZZLE_TAGS = [
    { design: 'SustainerNozzle', sim: 'SustainerNozzleDiameter' },
    { design: 'Booster1Nozzle', sim: 'Booster1NozzleDiameter' },
    { design: 'Booster2Nozzle', sim: 'Booster2NozzleDiameter' },
  ] as const;
  const readNozzleIn = (el: XmlElement, tag: string): number | null => {
    const value = num(el, tag, NaN);
    if (!Number.isFinite(value)) return null;
    if (value < 0) {
      // A negative dimension is refused, never converted to durable OFF.
      const selected = Array.from(el.querySelectorAll(`:scope > ${tag}`))
        .filter(field => field.children.length === 0 && Number.isFinite(cdx1Decimal(field.textContent, comma))).at(-1);
      unreadable.set(tag, noteField(selected?.textContent?.trim() ?? '', 40));
      return null;
    }
    return value;
  };
  const designNozzleIn = NOZZLE_TAGS.map(t => readNozzleIn(design, t.design));
  const warnedDesignNozzles = new Set<string>();
  /** Per config id, per stage index: where its nozzle came from — for the ONE note. */
  const nozzleSource = new Map<string, ('sim' | 'design' | null)[]>();
  const carriesNozzle = (sim: XmlElement): boolean =>
    NOZZLE_TAGS.some((t, i) => Boolean(stages[i]?.id) && num(sim, t.sim, 0) > 0);
  const statesNozzleOff = (sim: XmlElement): boolean =>
    NOZZLE_TAGS.some((t, i) => Boolean(stages[i]?.id) && num(sim, t.sim, NaN) === 0);
  const readNozzles = (sim: XmlElement | null, cfgId: string): Record<string, number | null> => {
    const out: Record<string, number | null> = {};
    const sources: ('sim' | 'design' | null)[] = [];
    for (const [stageIdx, t] of NOZZLE_TAGS.entries()) {
      const stage = stages[stageIdx];
      if (!stage?.id) break;
      const simIn = sim ? readNozzleIn(sim, t.sim) : null;
      const designIn = designNozzleIn[stageIdx] ?? null;
      const inches = (simIn ?? 0) > 0 ? simIn! : designIn ?? simIn;
      const fromSim = (simIn ?? 0) > 0 || (designIn === null && simIn !== null);
      if (inches === null) { out[stage.id] = null; sources.push(null); continue; }
      const diameter = inches / IN;
      if (diameter > MAX_DIMENSION_M && (fromSim || !warnedDesignNozzles.has(t.design))) {
        const simNr = simNumbers.get(cfgId) ?? (sim ? simulationOrdinals.get(sim) : undefined);
        const where = fromSim ? `simulation ${simNr ?? 1}` : 'the Design tab';
        const limitIn = MAX_DIMENSION_M * IN;
        const roundedIn = inches.toFixed(2);
        const shownIn = Number(roundedIn) > limitIn ? roundedIn : String(inches);
        cautionNote(notes, 'I04.nozzle-dimension', `<${fromSim ? t.sim : t.design}> in ${where}: nozzle exit diameter ${shownIn} in exceeds the ${limitIn.toFixed(2)} in (${MAX_DIMENSION_M} m) limit; using ${limitIn.toFixed(2)} in. Check it before trusting the flight.`);
        if (!fromSim) warnedDesignNozzles.add(t.design);
      }
      out[stage.id] = Math.min(diameter, MAX_DIMENSION_M);
      sources.push(fromSim ? 'sim' : 'design');
    }
    nozzleSource.set(cfgId, sources);
    return out;
  };
  const motorRowOf = (ref: OrkMotorRef) =>
    findDbMotor(ref.designation, undefined, opts?.catalogue, ref.manufacturer, ref.matchContext, opts?.legacyRktDefaults);
  /**
   * Whether a simulation flies booster `n`, as its box says. OpenRocket 26.11 (#3405) keeps an unticked first booster when the second is
   * ticked. No RASAero file on hand has that pair, and Save .CDX1 writes it for a middle stage that is left out, so the box stands.
   */
  function boosterIncluded(sim: XmlElement, n: number): boolean {
    return (text(sim, `:scope > IncludeBooster${n}`) ?? 'false').toLowerCase() === 'true';
  }
  /** Each upper motor that waits for a late separation, with the simulations it stands in. */
  const separationCounted = new Map<string, number[]>();
  let notedMissingMotorList = false;
  let notedPluggedD5 = false;
  for (const [simIdx, sim] of sims.entries()) {
    const cfgMotors: Record<string, OrkMotorRef> = {};
    const separations: Record<string, SeparationTuple> = {};
    const placed: { stageIdx: number; ref: OrkMotorRef }[] = [];
    const slots = [
      { engine: 'SustainerEngine', ignitionDelay: 'SustainerIgnitionDelay' },
      { engine: 'Booster1Engine', ignitionDelay: 'Booster1IgnitionDelay', separationDelay: 'Booster1SeparationDelay' },
      { engine: 'Booster2Engine', separationDelay: 'Booster2Delay' },
    ] as const;
    for (const [stageIdx, slot] of slots.entries()) {
      // The desktop passes IncludeBooster1/2 as enableMotorMount — a False
      // booster flies sustainer-only, its engine string notwithstanding.
      if (stageIdx > 0 && !boosterIncluded(sim, stageIdx)) continue;
      const rawEngine = xmlRawText(sim, `:scope > ${slot.engine}`);
      const engineStr = poweredEngine(rawEngine?.trim() ?? null);
      if (!engineStr) continue;
      const eng = readCdx1Motor(engineStr, names, opts?.catalogue, opts?.legacyRktDefaults);
      const stage = stages[stageIdx];
      if (!eng) {
        const stageName = nameOr(stage, stageIdx === 0 ? 'Sustainer' : `Booster ${stageIdx}`);
        unreadableEngines.add(`${noteField(stageName)}: the motor entry “${noteField(engineStr)}” could not be read`);
        continue;
      }
      if (names === null && !notedMissingMotorList) {
        cautionNote(notes, 'I12.rasaero-motor-list',
          'Motor names were read without RASAero’s list. A different motor can change the predicted flight. Check the motor of each stage before flying.');
        notedMissingMotorList = true;
      }
      const mount = aftTube(stage);
      if (!stage?.id || !mount?.id) {
        unattached.add(engineStr);
        continue;
      }
      mount['motorMount'] = true;
      ignitionDefaults[mount.id] = { event: stageIdx === stages.length - 1 ? 'automatic' : 'burnout', delay: 0 };
      const ref: OrkMotorRef = {
        designation: eng.designation,
        ...(hasRasaeroDesignMarker && validCdx1SourceEngine(rawEngine) ? { cdx1SourceEngine: rawEngine } : {}),
        matchContext: eng.matchContext,
        ...(eng.explicitDelay !== undefined ? { statedDelay: eng.explicitDelay } : {}),
        manufacturer: eng.manufacturer, // RASAero abbreviation (AT/CTI/…) — a HINT, used by both motor lookups
        diameter: 0, // no dimensions stated in the file; list evidence lives in matchContext
        length: 0,
        // RASAero requires apogee deployment, so the sustainer motor is
        // PLUGGED (the desktop sets Motor.PLUGGED_DELAY = +Inf).
        delay: stageIdx === 0 ? Infinity : eng.delay ?? 0,
        mountId: mount.id,
        // Placeholder — which stage lights first is a property of the whole
        // simulation, not the slot; assigned after the slot loop below.
        ignitionEvent: 'burnout',
        ignitionDelay: 'ignitionDelay' in slot ? num(sim, slot.ignitionDelay, 0) : 0,
      };
      // The writer keeps the raw catalogue name. Dec21:BX-12 also honors
      // a catalogue with only a plug, even when its delay policy is unknown.
      if (!opts?.legacyRktDefaults && stageIdx > 0 && eng.delay === undefined) {
        const row = motorRowOf(ref);
        if (row) {
          const policy = delayPolicy(row);
          if (fixedPluggedOnly(policy) || (policy.kind === 'unknown' && listsOnlyPluggedDelays(row))) ref.delay = Infinity;
        }
      }
      // CDX1-NAMES-2: keep the file's D5-0 delay as evidence, but a plugged
      // D5-P cannot supply the burnout charge a 0 s simulation delay would add.
      if (stageIdx > 0 && eng.explicitDelay === 0 && rasaeroCaseMotorIds(eng.matchContext.rasaeroCase, opts?.catalogue)?.length
        && rasaeroManufacturerAbbrev(eng.manufacturer) === 'QU' && matcherEngineName(engineStr)?.[0] === 'D5-0') {
        const row = motorRowOf(ref);
        if (row?.designation === 'D5-P' && listsOnlyPluggedDelays(row)) {
          ref.delay = Infinity;
          if (!notedPluggedD5) {
            cautionNote(notes, 'I11.delay-plugged', 'The file gives a 0 s ejection delay for the Quest D5-0 booster. The matching catalogue motor, Quest D5-P, is plugged and flies without an ejection charge. Check the motor and staging before flying.');
            notedPluggedD5 = true;
          }
        }
      }
      cfgMotors[mount.id] = ref;
      placed.push({ stageIdx, ref });
      if (stageIdx > 0 && 'separationDelay' in slot) { // include gate passed above
        separations[stage.id] = {
          separationEvent: 'burnout',
          separationDelay: importFlightDelay(num(sim, slot.separationDelay, 0), 'separation', nameOr(stage, `Booster ${stageIdx}`), notes,
            `${stage.id}:${num(sim, slot.separationDelay, 0)}`, sims.length > 1 ? `simulation ${simIdx + 1}` : undefined),
          separationAltitude: 200,
        };
      }
    }
    if (placed.length === 0) continue; // engine-less sim: no configuration
    // Which motor lights at launch. Keying 'automatic' on the TREE's bottom
    // stage deadlocked any simulation that excludes it: stages come from PART
    // presence (a stage per <Booster>, the Use flags above only gate motors),
    // and the kernel resolves 'automatic' above the bottom stage as "previous
    // stage's ejection charge" — so a file whose every sim excludes the last
    // booster left even the sustainer waiting on a burnout that never comes,
    // and the kernel aborted "no motors ignited" with a chart of nothing.
    // Light the sim's own LOWEST motorized stage instead: 'automatic' when
    // that is the tree's bottom stage (desktop parity, unchanged), an explicit
    // 'launch' when an unpowered booster sits below it.
    const launchIdx = Math.max(...placed.map((p) => p.stageIdx));
    for (const p of placed) {
      if (p.stageIdx === launchIdx) {
        if (launchIdx === stages.length - 1) {
          p.ref.ignitionEvent = 'automatic';
          p.ref.ignitionDelay = 0;
        } else {
          // The slot-read delay dies with the rekeying: RASAero measures it
          // from the EXCLUDED stage below's burnout and ignores it when that
          // stage never flies — keeping it launch-relative would hold e.g. a
          // SustainerIgnitionDelay=8 rocket on the pad for 8 s of a flight
          // RASAero never produces. Same burnout-only guard the export side
          // applies to these fields.
          p.ref.ignitionEvent = 'launch';
          p.ref.ignitionDelay = 0;
        }
      } else {
        // Only a motor that waits for the stage below uses its delay.
        const above = stages[p.stageIdx]!;
        const ownDelay = importFlightDelay(p.ref.ignitionDelay ?? 0, 'ignition',
          nameOr(above, p.stageIdx === 0 ? 'Sustainer' : 'Booster 1'), notes,
          `${String(above.id)}:${p.ref.ignitionDelay ?? 0}`, sims.length > 1 ? `simulation ${simIdx + 1}` : undefined); // each value once
        // RASAero II counts an upper stage's ignition delay from the SEPARATION of the stage below it, not from its burnout
        // (Users Manual p. 103: "the time delay after the Booster separates, where the Sustainer by itself coasts"). The app and
        // desktop OR count from burnout, so the two delays add up. Until v0.271 this read the ignition delay alone: a file with
        // 2 s to separation and 0 s to ignition lit the sustainer inside the booster (CDX1-STAGE-1).
        const separation = separations[stages[p.stageIdx + 1]?.id ?? '']?.separationDelay ?? 0;
        p.ref.ignitionDelay = ownDelay + separation;
        if (separation > 0) {
          const times = `“${noteField(nameOr(above, p.stageIdx === 0 ? 'Sustainer' : `Stage ${p.stageIdx + 1}`))}” lights ${noticeNumber(ownDelay + separation)} s after burnout| (${noticeNumber(separation)} s to separation and ${noticeNumber(ownDelay)} s more)`;
          separationCounted.set(times, [...separationCounted.get(times) ?? [], simIdx + 1]);
        }
      }
    }
    const cfgId = `rasaero-sim-${simIdx + 1}`;
    // No file default layer: use deterministic mount/stage defaults, independent
    // of the simulation selected at open (audit 2026-10-11, FC-3).
    const ignitions: Record<string, IgnitionTuple> = {};
    for (const [id, ref] of Object.entries(cfgMotors)) {
      const ignition = { event: knownIgnitionEvent(ref.ignitionEvent) ?? 'automatic', delay: ref.ignitionDelay ?? 0 } satisfies IgnitionTuple;
      if (sparsify(ignitionDefaults[id]!, ignition)) ignitions[id] = ignition;
    }
    for (const [id, tuple] of Object.entries(separations)) {
      if (!sparsify({ separationEvent: 'ejection', separationDelay: 0, separationAltitude: 200 }, tuple)) delete separations[id];
    }
    simNumbers.set(cfgId, simIdx + 1);
    configs.push({
      id: cfgId, name: null, isDefault: configs.length === 0,
      motors: cfgMotors, deployments: {}, separations,
      ...(Object.keys(ignitions).length ? { ignitions } : {}),
      nozzles: readNozzles(sim, cfgId),
    });
    if (configs.length > MAX_ORK_CONFIGURATIONS) {
      throw new Error(`This file would open as more than ${MAX_ORK_CONFIGURATIONS} flight configurations, past the ${MAX_ORK_CONFIGURATIONS} the app will open. Reduce the simulations in RASAero and save it again.`);
    }
  }
  if (separationCounted.size) {
    const lines = [...separationCounted].map(([times, inSims]) => times.replace('|', sims.length < 2 ? '' : ` in simulation${inSims.length > 1 ? 's' : ''} ${new Intl.ListFormat('en').format(inSims.map(String))}`));
    notes.push('RASAero counts an upper stage’s ignition delay from the separation of the stage below it. The app counts it from that stage’s burnout, '
      + `so it shows and flies the sum: ${lines.slice(0, 6).join('; ')}${lines.length > 6 ? `; and ${lines.length - 6} more` : ''}.`);
    // RASAero writes <CP> into its design; desktop OR 24.12 writes <CD>, as the app did up to v0.271. Both pass the design's own delay
    // on. Such a file is still read as RASAero reads it: made from a RASAero file, its delays are RASAero's own.
    if (states('CD') && !hasRasaeroDesignMarker) cautionNote(notes, 'I11.rasaero-old-writer',
      'The app (up to v0.271) or desktop OpenRocket 24.12 wrote this .CDX1 file, not RASAero. They did not count the ignition delay of an upper motor from the separation, as RASAero does. '
      + 'If the file was made from a design of your own, that motor can light at the wrong time here and in RASAero, usually too late: open the design itself and save the .CDX1 again, or correct the ignition delay on Motors & Configuration. '
      + 'If it was made from a RASAero file, its delays can be right.');
  }
  // Which configuration to open. The first engine-carrying simulation is the
  // natural choice, but a RASAero file's first <Simulation> is often a
  // sustainer-only study — `<IncludeBooster1>False</IncludeBooster1>`, or a
  // booster engine string our parser cannot read. Prefer the first configuration
  // that powers the BOTTOM stage, rather than carrying it along unpowered.
  const bottomStage = stages[stages.length - 1];
  // mountsIn's innertube/bodytube filter is vacuous on a tree this importer
  // built — the slot loop above sets `motorMount` on nothing but aftTube()'s
  // body tube — but keeping the shared walk means a future component type
  // gaining the flag behaves the same here as everywhere else.
  const bottomMountIds = new Set(
    mountsIn(bottomStage?.children ?? []).flatMap((m) => (m.id ? [m.id] : [])));
  const flyable = configs.find((c) => Object.keys(c.motors).some((id) => bottomMountIds.has(id)));
  const chosen = flyable ?? configs[0];
  const motors: Record<string, OrkMotorRef> = { ...(chosen?.motors ?? {}) };
  const chosenConfigId = chosen?.id ?? null;
  // Nozzles and stage mass retain today's Apply-time behavior, outside the
  // recovery/separation/ignition layers. With NO engine-carrying simulation there is no
  // configuration to carry them. Prefer the first positive exit (ARCAS-Long - 2
  // has one with no engine), then the first readable OFF for a stage present.
  // With no simulation at all only the Design tab supplies a value.
  const nozzleSim = chosen ? null : (sims.find(carriesNozzle) ?? sims.find(statesNozzleOff) ?? sims[0] ?? null);
  const openingNozzles = chosen?.nozzles ?? readNozzles(nozzleSim, 'design');
  for (const [stageId, m] of Object.entries(openingNozzles)) {
    const stage = stages.find((s) => s.id === stageId);
    if (stage && m !== null) stage['nozzleExitDiameter'] = m;
  }

  // ---- stated launch weight + CG -> stage mass/CG overrides ----
  /*
   * `<SustainerLaunchWt>` / `<SustainerCG>` and their Booster1/Booster2 twins
   * are the file's stated as-flown numbers. We used to read them only to print
   * a note saying they were NOT applied, and fly the fabricated 2 mm-wall mass
   * distribution instead: over the 42-file TRF corpus that put 36 of the 39
   * files carrying a weight at under HALF their own stated loaded weight
   * (`OR vs RAS Test 1.CDX1` imported 2.020 lb against a stated 37.80 lb;
   * median 1.903 lb against 10.49 lb), which made the designs statically
   * UNSTABLE and is the cause behind 17 of the 72 flyable corpus designs
   * aborting — docs/research/trf-file-corpus-2026-08-25.md §1.
   *
   * Desktop OpenRocket 24.12 applies both, as a stage override covering the
   * subcomponents, with the motor backed out:
   * core/…/file/rasaero/importt/SimulationHandler.java:230-342 (mass) and
   * :344-524 (CG). This mirrors it. Two facts do all the work:
   *
   *  - The weights are CUMULATIVE STACK weights. SustainerLaunchWt is stage 0
   *    plus its motor; Booster1LaunchWt is stages 0-1 plus BOTH motors;
   *    Booster2LaunchWt is the whole stack plus all three. (Our own exporter
   *    documents the same convention at the SimulationList writer below, and
   *    RASAero's own two-stage file agrees: __fixtures__/Complex.Two-Stage.CDX1
   *    carries sustainer 4.06 lb against booster1 5.64 lb.) So a stage's own
   *    mass is its cumulative weight minus its motor minus the stack above it.
   *  - The CGs are cumulative AND motor-inclusive, so each is back-transformed
   *    twice: once against the stack above it, once against its own motor.
   *
   * The corpus proves the semantics to 0.1 %: `2,4-D.CDX1`'s sustainer
   * 13.3 lb − M1378LR 9.548 lb = 3.752 lb against the `.rkt` twin's own
   * `<Stage3Mass>` = 3.748 lb, and its booster 53.2 − N1000W 28.155 − 13.3 =
   * 11.745 lb against 11.700 lb.
   *
   * A WRONG override is worse than none — it looks authoritative and nothing
   * on screen can contradict it — so every branch below that cannot compute a
   * number it believes skips that stage, leaves today's behaviour in place,
   * and says so in the note.
   */

  /** Absolute x (m from the nose tip) of each stage's front — desktop's
   *  `stage.getPosition().x`. Stages stack AFTER one another (the kernel's
   *  default for an AxialStage, and this importer sets no stage position) and
   *  every stage child it builds is a length-carrying body component, so the
   *  running sum IS the stage front. `nodeLength`/`stageLength` are imported
   *  rather than declared here (2026-09-08, from review): the reconcile reads
   *  `overrideCGX` back in the frame they define, so the two halves have to be
   *  the same arithmetic and not two copies of it. */
  const stageFrontX: number[] = [];
  for (let x = 0, i = 0; i < stages.length; i++) {
    stageFrontX.push(x);
    x += stageLength(stages[i]);
  }

  /**
   * The loaded mass and length of the motor the CHOSEN configuration puts on a
   * stage — our `getLaunchMass()`. `null` is desktop's `motor == null` (no
   * motor on that stage, so no motor term at all); `'unknown'` is a motor we
   * cannot weigh, which is NOT the same thing and must never be read as zero —
   * subtracting nothing would leave an unknown motor's mass inside the stage
   * override.
   *
   * The mass is the one the loaded motor will weigh in flight: its curve
   * file's own header mass, which `thrustcurve.ts` flies in preference to the
   * catalogue's (`samplesToMotorSpec`, `file?.totalWeightG ?? motor.totalWeightG`),
   * looked up by `opts.flownMotor` through the flight's own curve load. The two
   * DO differ — the G12ST's catalogue row says 150.3 g and both its curve files
   * 150.0 g — which is why this said "can never disagree" wrongly until board
   * Tier 0 row 81 (2026-10-11). When the curve cannot be had, the catalogue's
   * `totalWeightG` stands in and the import note says so; 145 of the 1,156
   * catalog entries publish no loaded weight (bundled snapshot of 2026-09-30),
   * and `hasMassData` is the same guard the motor picker uses to disable those
   * rows.
   */
  /** `label` as the file names the motor; `row` as the motor database does, which is what loads. */
  type StageMotor = BackedOutMotor & { label: string; row: string };
  const stageMotorOf = (stageIdx: number, chosen: OrkFlightConfig | undefined,
    catalogueStandIns: Map<string, number>): StageMotor | null | 'absent' | 'unknown' => {
    const mount = aftTube(stages[stageIdx]);
    const ref = mount?.id ? chosen?.motors[mount.id] : undefined;
    if (!ref) return null;
    // RockSim/RASAero refs carry no motor diameter, so the diameter argument
    // stays undefined — but the MANUFACTURER hint must be passed, because this
    // lookup has to resolve to the same catalogue row that
    // App.matchImportedMotor will mount (motorMatch.ts:192 passes it). It did
    // not until 2026-09-21, so on a designation two makers share — 33 such
    // groups in the shipped catalogue — the mass and moment subtracted here
    // could come from a different motor than the one that flies. Worst real
    // case measured: Contrail K456 at 2.220 kg against the other K456.
    const db = motorRowOf(ref);
    // NO catalog entry at all is not the same as an entry we cannot trust, and
    // the two must not skip together. With no entry App.matchImportedMotor
    // mounts NOTHING and says so, so the rocket really does fly with no motor
    // — which makes desktop's own `sustainerEngine == null` path (motor
    // weight 0, stated weight applied whole) exactly right, and is far closer
    // than the 2 mm-wall fabrication it replaces. Ten corpus designations
    // landed here; four of them are Cesaroni's, named by propellant code, and
    // since audit 2026-09-23 the matcher finds those (J150-MY, N5800-CS,
    // L265-MY, N2501-WH), and two are Loki's, written without the dash Loki's
    // catalogue puts in, found since the review of that audit (J326-LR, the
    // catalogue's “J-326-LR”; K1127LB, its “K1127-LB”). Four still do (M787,
    // O4374, ARA1200by9, ARA1100by8).
    if (!db) return 'absent';
    // What the flight will load, from the curve file the flight itself picks.
    // Asked before the catalogue's guard below: a row publishing no loaded
    // weight still flies its curve file's header mass, so with that mass in
    // hand it can be backed out like any other.
    const flown = opts?.flownMotor?.(db);
    if (flown) return { ...flown, label: ref.designation, row: db.designation };
    // An entry that exists but publishes no loaded weight (145 of 1,156 at the
    // 2026-09-30 snapshot), with no curve to read one from, is the
    // dangerous one and still skips: thrustcurve.ts takes `masses[0]` from the
    // DOWNLOADED file's header when it carries one, so this motor may well be
    // mounted WITH a real mass — and folding that unknown mass into the
    // airframe would be an authoritative-looking wrong number.
    if (!hasMassData(db) || !(db.length > 0)) return 'unknown';
    if (flown === null) catalogueStandIns.set(db.designation, db.totalWeightG / 1000);
    return {
      massKg: db.totalWeightG / 1000, lengthM: db.length / 1000, cgXFromFrontM: db.length / 2000,
      label: ref.designation, row: db.designation,
    };
  };

  /*
   * Backing the motor out (desktop `getStageCGWithoutMotorCG`, :504-524, and
   * the mass subtraction beside it) is statedLaunchWeight.ts's
   * `stageMassWithoutMotor` / `stageCgWithoutMotor`, in the STAGE's own frame:
   * the same arithmetic a later re-pick of this motor runs again
   * (`restateBackedOutMotor`), so the two land on one number. The motor's CG is
   * the flown spec's `cgX`, corresponding to desktop's `CGPoints[0].x`. An
   * EX motor can supply a manual or captured CG. Desktop's other branch (`CGPoints` null
   * or a single point) returns the combined CG unchanged and is unreachable for
   * a real thrust curve, so only the back-out is mirrored. A curve that will
   * not load leaves the catalogue's figures, with the CG at the midpoint.
   */

  const lbTxt = (kg: number, parenthesized = false): string => noticeQuantity('mass', kg, units, { parenthesized });
  const inTxt = (m: number): string => noticeQuantity('length', m, units);

  // Derive EVERY simulation against its own motors, with the same refusals
  // and cumulative stack arithmetic as direct open.
  const carriesWeights = (sim: XmlElement): boolean =>
    ['SustainerLaunchWt', 'SustainerCG', 'Booster1LaunchWt', 'Booster1CG',
      'Booster2LaunchWt', 'Booster2CG'].some((tag) => num(sim, tag, 0) !== 0);
  const reportedStageRepairs = new Set<string>();
  const deriveOverrides = (chosen: OrkFlightConfig | undefined, overrideSim: XmlElement | undefined) => {
    const overrideStages = stages.map(s => ({ ...s }));
    /** Per-stage note fragments for what actually landed, and why anything didn't. */
    const massDetail: (string | undefined)[] = [];
    const cgDetail: (string | undefined)[] = [];
    const overrideCgM: (number | undefined)[] = [];
    const skipped: string[] = [];
    /** Stages whose stated weight was applied WITH an unidentified motor still in
     *  it — nothing is mounted there, so the figure is right for what flies, but
     *  the user has to know it is not a dry airframe mass. */
    const motorless: string[] = [];
    const noMotorNamed: number[] = [];
    /** Stages the simulation gives no usable weight or CG for, and that no line of `skipped` names. */
    const unstated: { stage: number; figures: string }[] = [];
    const refused = new Set<string>();
    const catalogueStandIns = new Map<string, number>();
    let backedOut = false;
    /** The overridden stage mass the CG pass divides by; undefined = not overridden. */
    const overrideMassKg: (number | undefined)[] = [];

    if (overrideSim) {
      // NaN stands in for desktop's `null` (element absent). 0 is RASAero's own
      // "not entered" and desktop skips it too — __fixtures__/ARCAS-Long - 2.CDX1
      // has SustainerLaunchWt 0, and Show-off.CDX1 keeps IncludeBooster1 True
      // over a 0 Booster1LaunchWt.
      const wt: [number, number, number] = [
        num(overrideSim, 'SustainerLaunchWt', NaN) / LB,
        num(overrideSim, 'Booster1LaunchWt', NaN) / LB,
        num(overrideSim, 'Booster2LaunchWt', NaN) / LB,
      ];
      const cg: [number, number, number] = [
        num(overrideSim, 'SustainerCG', NaN) / IN,
        num(overrideSim, 'Booster1CG', NaN) / IN,
        num(overrideSim, 'Booster2CG', NaN) / IN,
      ];
      const include: [boolean, boolean, boolean] = [true, boosterIncluded(overrideSim, 1), boosterIncluded(overrideSim, 2)];
      type SlotMotor = StageMotor | null | 'absent' | 'unknown';
      const motor: [SlotMotor, SlotMotor, SlotMotor] =
        [stageMotorOf(0, chosen, catalogueStandIns), stageMotorOf(1, chosen, catalogueStandIns), stageMotorOf(2, chosen, catalogueStandIns)];
      // The fallbacks below count as Motors & Configuration does, the sustainer being Stage 1.
      const stageName = (i: number): string => nameOr(stages[i], `Stage ${i + 1}`);
      const prefix = (i: number): string => i === 0 ? 'Sustainer' : `Booster${i}`;
      const invalidCell = (tag: string, value: number, show: (n: number) => string): string =>
        Number.isNaN(value) ? `<${tag}> is missing or unreadable` : `<${tag}> is ${show(value)} and must be positive`;

      // Desktop runs every mass override and THEN every CG override. One pass
      // per stage is the same computation — a stage's CG needs only its OWN
      // overridden mass, plus the file's (not the override's) numbers for the
      // stack above — and it keeps each stage's two decisions and its one skip
      // message together. The mass still lands before the CG inside the
      // iteration, which is the ordering that actually matters.
      for (const i of [0, 1, 2] as const) {
        const st = overrideStages[i];
        // Desktop ignores an excluded booster's cells regardless of its engine
        // string, including the fallback path with no motor configuration.
        if (!st || !include[i]) continue;
        // Cumulative weight/CG of everything above this stage. Stage 0 has
        // nothing above it; a booster needs the stage above to have stated a
        // weight at all (desktop's `sustainerLaunchWt == null` guard).
        const above = i === 0 ? 0 : wt[i - 1]!;
        const cgAbove = i === 0 ? 0 : cg[i - 1]!;
        // A 0 above is "not entered" too, and must disqualify the subtraction the
        // same way a 0 here does — this is a DELIBERATE divergence from desktop,
        // which guards booster1 on `sustainerLaunchWt == null` but not on
        // `== 0`. Older app exports wrote 0 into every stage above the last.
        // Reading that 0 back as a real weight subtracts nothing and
        // lands the ENTIRE stack mass on the booster alone, on top of the
        // sustainer's own fabricated mass — mass inflated, CG wrong, a stable
        // design flipped unstable, compounding on every import→export→import.
        const weightCell = `${prefix(i)}LaunchWt`;
        const cgCell = `${prefix(i)}CG`;
        const weightAboveCell = `${prefix(i - 1)}LaunchWt`;
        const badWeight = wt[i] > 0 ? undefined : invalidCell(weightCell, wt[i], lbTxt);
        const badWeightAbove = i === 0 || above > 0 ? undefined : invalidCell(weightAboveCell, above, lbTxt);
        const badStackWeight = badWeight ?? badWeightAbove;
        const hasWt = badStackWeight === undefined;
        const refusal = (figures: string, why: string) => {
          for (const figure of ['mass', 'CG']) if (figures.includes(figure)) refused.add(`${i} ${figure}`);
          return `${stageName(i)} keeps its computed ${figures}: ${why}`;
        };
        const statedWeight = `<${weightCell}>`;
        const statedCg = `<${cgCell}> of ${inTxt(cg[i])}`;
        const stackCg = `${statedCg} gives the CG of the whole stack down to this stage.`;
        const needsStackWeights = `${stackCg} The stage’s own CG needs both launch weights to give a positive weight for this stage.`;
        let hasCg = cg[i] > 0;
        let massProblem: string | undefined;
        if (cg[i] < 0) skipped.push(refusal('CG', `${invalidCell(cgCell, cg[i], inTxt)}.`));
        if (badStackWeight) {
          const refusesWeight = wt[i] > 0 || wt[i] < 0;
          if (i > 0 && hasCg) {
            skipped.push(refusal(refusesWeight ? 'mass and CG' : 'CG',
              `${refusesWeight ? `The stated ${statedWeight} could not be used. ` : ''}${stackCg} `
              + `The app could not work out the stage’s own ${refusesWeight ? 'mass or CG' : 'CG'} because ${badStackWeight}.`));
            hasCg = false;
          } else if (refusesWeight) {
            massProblem = badWeight ? `${badWeight}.` : `The stated ${statedWeight} could not be used because ${badStackWeight}.`;
          }
        }
        if (i > 0 && hasCg && !(cgAbove > 0)) {
          skipped.push(refusal('CG', `${stackCg} The app could not work out the stage’s own CG because ${invalidCell(`${prefix(i - 1)}CG`, cgAbove, inTxt)}.`));
          hasCg = false;
        }
        if (!hasWt && !hasCg) {
          if (massProblem) skipped.push(refusal('mass', massProblem));
          continue;
        }

        const rawEngine = poweredEngine(text(overrideSim, `:scope > ${prefix(i)}Engine`));
        // A named but unreadable engine has no mounted reference either. Keep
        // its designation solely to reconcile the stated figures on a later pick.
        const unreadEngine = motor[i] === null && rawEngine
          ? rawEngine.replace(/\s+\([^()]*\)$/, '').trim() : null;
        const slot = unreadEngine ? 'absent' : motor[i];
        if (slot === 'unknown') {
          // The entry exists but publishes no loaded weight, and the download may
          // still supply one — so this motor could be mounted with a real mass we
          // did not subtract. Applying the weight anyway would fold that mass
          // into the airframe.
          const ref = chosen?.motors[aftTube(st)?.id ?? ''];
          const stated = [hasWt ? `${statedWeight} (${lbTxt(wt[i])})` : null, hasCg ? statedCg : null]
            .filter((s): s is string => s !== null).join(' / ');
          if (massProblem) skipped.push(refusal('mass', massProblem));
          skipped.push(refusal(hasWt && hasCg ? 'mass and CG' : hasWt ? 'mass' : 'CG',
            `“${noteField(ref?.designation ?? '?')}” isn’t in the motor database with a loaded weight, so it can’t be taken back out of the stated ${stated}.`));
          continue;
        }
        // 'absent' takes desktop's engine-less path: nothing is mounted for this
        // stage, so there is no motor mass to subtract and the stated figures
        // describe the airframe as it will fly here.
        const m = slot === 'absent' ? null : slot;
        // The mount the motor is backed out of, kept with the stated figures so
        // only a motor loaded there restates them (StatedStageFigures.mountId).
        const mountId = aftTube(st)?.id;
        const recordedMount = mountId ? { mountId } : {};
        /**
         * The designation whose weight the stated figures still carry, or null.
         *
         * A missing or unreadable named motor, independently of `hasWt`. It was gated on
         * `hasWt` too, which tied the mark to the mass half — but the CG half is
         * motor-inclusive in exactly the same way and lands on its own path
         * below, so a stage stating a CG and no usable weight got a launch CG
         * with the motor's moment inside it, no mark, and no correction when
         * that motor was later loaded. Narrow (no file in the 138-simulation
         * corpus has that shape) but it is the same defect on the stability
         * number instead of the mass, so the mark now follows whichever override
         * actually landed.
         */
        const unbacked = slot === 'absent'
          ? (chosen?.motors[aftTube(st)?.id ?? '']?.designation ?? unreadEngine)
          : null;
        const asStated = (figure: string) => `${stageName(i)}: ${unreadEngine ? `the motor entry “${noteField(rawEngine!)}” could not be read` : `“${noteField(unbacked ?? '?')}” isn’t in the motor database`}, so `
          + `no motor is loaded on it and the stated ${figure} is used as it stands — `;
        let weightApplied = false;

        // ---- mass (desktop applySustainer/Booster1/Booster2MassOverride) ----
        if (hasWt) {
          if (i > 0 && above > wt[i] && !noticeEqual(above, wt[i])) {
            // Desktop warns here and overrides with a mass of 0 (:286-288). A
            // zero-mass stage is exactly the authoritative-looking wrong number
            // this whole block exists to avoid, so we skip instead and say why.
            const [actual, limit] = noticeComparison('mass', wt[i], above, units);
            skipped.push(refusal(hasCg ? 'mass and CG' : 'mass',
              `Its ${statedWeight} ${actual.startsWith('just ') ? `is slightly LESS than the ${limit}` : `of ${actual} is LESS than the ${limit}`} `
              + `stated for the stack above it in <${weightAboveCell}>. The file’s weights disagree with themselves.`
              + (hasCg ? ` ${needsStackWeights}` : '')));
            continue;
          } else {
            const launchKg = wt[i] - above;
            const dry = stageMassWithoutMotor(launchKg, m);
            // Keep the inputs even when the catalogue fallback rejects them:
            // the file's EX motor can yield valid overrides (audit 2026-10-11, S1c-1).
            if (m) {
              st[STATED_STAGE_FIGURES] = {
                motor: m.row, fileMotor: m.label, ...recordedMount, launchKg,
                ...(dry > 0 ? { massKg: dry } : {}),
              } satisfies StatedStageFigures;
            }
            if (dry > 0) {
              st['overrideMass'] = dry;
              st['overrideSubcomponentsMass'] = true;
              overrideMassKg[i] = dry;
              // The one case where the override that just landed is NOT a dry
              // airframe mass: no motor could be backed out of it, so it still
              // holds that motor's weight. Marked on the stage so that loading
              // the motor later takes it out instead of adding it twice — see
              // services/statedLaunchWeight.ts, which measures the MESOS case
              // this closes (+79 % on the pad). Nothing else in the app writes
              // this key, and no stage with a catalogued motor ever carries it.
              if (unbacked !== null) {
                st[OVERRIDE_INCLUDES_MOTOR] = unbacked;
                weightApplied = true;
                motorless.push(`${asStated(lbTxt(wt[i]))}it still includes that motor’s weight.`);
              } else if (!m) noMotorNamed.push(i);
              if (m) backedOut = true;
              massDetail[i] = `${lbTxt(wt[i])}${m ? ` − ${noteField(m.label)} ${lbTxt(m.massKg)}` : ''}`
                + `${above > 0 ? ` − ${lbTxt(above)} above` : ''} = ${lbTxt(dry)}`;
            } else {
              massProblem = `Using ${statedWeight} (${lbTxt(wt[i])})${m ? ` and backing out ${noteField(m.label)} (${lbTxt(m.massKg, true)})` : ''}`
                + `${above > 0 ? ` and subtracting ${lbTxt(above)} above from <${weightAboveCell}>` : ''} leaves ${lbTxt(dry)}, which is not a mass.`;
              if (i > 0 && hasCg && !(launchKg > 0)) {
                skipped.push(refusal('mass and CG', `${massProblem} ${needsStackWeights}`));
                continue;
              }
            }
          }
        }

        // ---- CG (desktop applyCGOverrides, :353-475) ----
        if (!hasCg) {
          if (massProblem) skipped.push(refusal('mass', massProblem));
          continue;
        }
        // The file's CG is of the whole stack down to here, so back-transform
        // against the stack above (desktop applyBooster1/2CGOverride) before
        // removing this stage's own motor. Stage 0 has no stack above it.
        let combined = cg[i];
        if (i > 0) combined = cgFromCombined(above, wt[i] - above, cgAbove, cg[i]);
        // Desktop references a booster's override to the front of the BOOSTER,
        // not to the nose (:427) — an override CG is always component-relative —
        // so the combined CG moves into that frame before the motor comes out.
        const launchCg = combined - (stageFrontX[i] ?? 0);
        const stageCg = stageCgWithoutMotor(stages[i]!, aftTube(stages[i]), m, overrideMassKg[i] ?? 0, launchCg);
        const len = stageLength(st);
        // A rejected fallback CG must also survive for the actual loaded motor.
        if (m) {
          st[STATED_STAGE_FIGURES] = {
            ...(st[STATED_STAGE_FIGURES] as StatedStageFigures | undefined ?? { motor: m.row, fileMotor: m.label, ...recordedMount }),
            launchCgM: launchCg,
            ...(stageCg >= 0 && stageCg <= len ? { cgM: stageCg } : {}),
          } satisfies StatedStageFigures;
          if (overrideMassKg[i] === undefined) {
            const needDryMass = `Working out the stage’s own CG from ${statedCg} needs a positive dry mass.`;
            skipped.push(massProblem ? refusal('mass and CG', `${massProblem} ${needDryMass}`)
              : refusal('CG', `${needDryMass} ${invalidCell(weightCell, wt[i], lbTxt)}.`));
            continue;
          }
        }
        if (massProblem) skipped.push(refusal('mass', massProblem));
        if (!(stageCg >= 0) || stageCg > len) {
          // Outside the stage's own extent is not a CG the file can mean — a
          // stage's mass is inside the stage. Either the file's numbers
          // disagree with each other or our airframe does not match the one
          // RASAero laid out, and in both cases the honest move is to leave the
          // computed CG alone. (Until v0.102 our airframe was the usual culprit:
          // stacking the fin can and the recessed boat tail end-to-end pushed
          // every booster stage aft of where RASAero puts it, which is what made
          // Complex.Two-Stage's booster CG land ahead of the booster's own front.
          // With the pods in place that file's override applies, and this branch
          // is back to meaning what it says.)
          skipped.push(refusal('CG', `${statedCg} works out to `
            + `${Number.isFinite(stageCg) ? noticeComparison('length', stageCg, stageCg < 0 ? 0 : len, units)[0].startsWith('just ') ? stageCg < 0 ? 'just before the front of a' : 'just beyond the end of a' : `${noticeQuantity('length', stageCg, units)} into a` : 'no computable place in a'} ${noticeQuantity('length', len, units)} `
            + `stage${m && i > 0 ? ' once the motor and the stack above are backed out' : m ? ' once the motor is backed out'
              : i > 0 ? ' once the stack above is backed out' : ''}, which is outside the stage.`));
          continue;
        }
        st['overrideCGX'] = stageCg;
        st['overrideSubcomponentsCG'] = true;
        // Same mark, same reason as the mass above: with no motor to back out,
        // this CG override is a LAUNCH CG and still holds that motor's moment.
        // Idempotent — the mass branch usually set it already.
        if (unbacked !== null) {
          st[OVERRIDE_INCLUDES_MOTOR] = unbacked;
          motorless.push(weightApplied ? 'Its stated CG includes that motor too.' : `${asStated(`CG of ${inTxt(cg[i])}`)}it still includes that motor.`);
        }
        if (m) backedOut = true;
        overrideCgM[i] = stageCg;
        cgDetail[i] = `CG ${inTxt(stageCg)}${i > 0 ? ' from its own front' : ''}`;
      }
    }

    for (const i of [0, 1, 2]) {
      if (!overrideSim || !stages[i] || (i > 0 && !boosterIncluded(overrideSim, i))) continue;
      const missing = [...(overrideMassKg[i] === undefined && !refused.has(`${i} mass`) ? ['mass'] : []),
        ...(overrideCgM[i] === undefined && !refused.has(`${i} CG`) ? ['CG'] : [])];
      if (missing.length) unstated.push({ stage: i, figures: missing.join(' and ') });
    }

    for (const stage of overrideStages) {
      const figures = includedMotorFigures(stage);
      if (figures) stage[STATED_STAGE_FIGURES] = { ...figures, mountId: aftTube(stage)?.id };
    }
    const values = Object.fromEntries(overrideStages.map(s => {
      const repairs: string[] = [];
      const snapshot = captureStageMass(s, repairs, units);
      if (repairs.length && !reportedStageRepairs.has(s.id!)) {
        // Each configuration still gets repaired; report the stage once per import.
        for (const repair of repairs) cautionNote(notes, 'I04.limits', repair);
        reportedStageRepairs.add(s.id!);
      }
      return [s.id!, snapshot];
    }));
    return { values, massDetail, cgDetail, skipped, motorless, noMotorNamed, unstated, overrideMassKg, overrideCgM, backedOut, catalogueStandIns };
  };
  // Keep each simulation's cautions beside its figures, so a later switch
  // cannot silently install a rejected weight (audit 2026-10-11, S1c-3).
  const overrideNotes = ({ skipped, motorless }: { skipped: string[]; motorless: string[] }): string[] => [
    ...(skipped.length ? ['NOT applied from the RASAero simulation, because the numbers don’t support an override '
      + `— the app keeps its own figure, computed with ${noticeQuantity('length', 0.002, units, { preserveSmall: false })} walls, in place of each: ${skipped.join(' ')}`] : []),
    ...(motorless.length ? ['Applied WITH the motor still included, because the file’s motor could not be loaded. '
      + 'Nothing is loaded on those stages, so each figure stands for the stage with that motor in it: '
      + `${motorless.join(' ')} If you load that motor later — ${MOTOR_PICKER_LABEL} takes `
      + 'an .eng, .rse or .txt file — the app first takes it back out of the stage mass and CG, or clears a figure '
      + 'it cannot correct, so it is never counted twice.'] : []),
  ];
  const stageNoteCodes = new Map<string, string>();
  const stageNoteCode = (text: string) => stageNoteCodes.get(text) ?? 'I17.override-not-applied';
  const quotedStages = (list: readonly number[]) => new Intl.ListFormat('en')
    .format(list.map(i => `“${noteField(nameOr(stages[i]!, `Stage ${i + 1}`))}”`));
  const canIncludeMotor = 'can already include one. If it does, take that weight out of the stage mass when you load a motor there, or it counts twice.';
  // The open says these two in its own words for the simulation it opens (configurationNotes), so only a switch shows them.
  const SWITCH_ONLY = new Set(['I17.computed-stage', 'I17.can-include-motor']);
  const switchNotes = ({ unstated, noMotorNamed }: Pick<ReturnType<typeof deriveOverrides>, 'unstated' | 'noMotorNamed'>, simNr: number) => [
    ...(unstated.length ? [{ code: 'I17.computed-stage', text: `RASAero simulation ${simNr} states ${new Intl.ListFormat('en').format(unstated.map(({ stage, figures }) =>
      `no usable ${figures.replace('mass', 'launch weight').replace(' and ', ' or ')} for ${quotedStages([stage])}`))}. `
      + `The app computes what is missing with ${noticeQuantity('length', 0.002, units, { preserveSmall: false })} walls. `
      + `${unstated.some(({ figures }) => figures.includes('mass')) ? 'That mass can be far too low. ' : ''}Check the mass and CG before you fly this configuration.` }] : []),
    ...(noMotorNamed.length ? [{ code: 'I17.can-include-motor',
      text: `RASAero simulation ${simNr} names no motor for ${quotedStages(noMotorNamed)}, so the stage weight it states ${canIncludeMotor}` }] : []),
  ];
  const derived = new Map(configs.map(c => {
    const sim = sims[simNumbers.get(c.id)! - 1]!;
    const result = deriveOverrides(c, sim);
    c.stageMassOverrides = result.values;
    c.stageMassNotes = overrideNotes(result);
    for (const { code, text: note } of switchNotes(result, simNumbers.get(c.id)!)) {
      stageNoteCodes.set(note, code);
      c.stageMassNotes.push(note);
    }
    // A three-stage loadout can leave the middle stage without a source of
    // burnout. Inspect the assigned mounts and the curve lookup on a normal open.
    const gap = cdx1StagingGapNote(stages, c, ref => {
      const row = motorRowOf(ref);
      return !!row && opts?.flownMotor?.(row) !== null;
    });
    if (gap) {
      stageNoteCodes.set(gap, 'I11.staging-unresolved');
      c.stageMassNotes.push(gap);
    }
    for (const [i, stage] of stages.entries()) {
      if (i === 0 || boosterIncluded(sim, i)) continue;
      if (stage.id) c.stageActiveness = { ...c.stageActiveness, [stage.id]: false };
      const note = `${noteField(nameOr(stage, `Stage ${i + 1}`))} is excluded in RASAero simulation ${simNumbers.get(c.id)!}. `
        + 'In the app it flies along unpowered, adding drag and mass, so the flight differs from RASAero. '
        + 'To match RASAero, save a separate copy of the design, then delete that stage in the Design tab of the copy. Deleting it in this design removes it from every flight configuration.';
      stageNoteCodes.set(note, 'I12.booster-excluded');
      c.stageMassNotes.push(note);
    }
    c.stageMassNoteKinds = c.stageMassNotes.map(stageNoteCode);
    return [c.id, result] as const;
  }));
  // RASAero's own stored result for the simulation opened, as its author last ran
  // it there: a free "RASAero said X" to set the app's flight beside (board Tier 2).
  // A prediction, not a measurement, so it is quoted and never compared or scored.
  // A simulation never run stores 0 and says nothing.
  const storedPrediction = (simNr: number): string | undefined => {
    const storedSim = sims[simNr - 1]!;
    // Read apart from num(), which would report an unreadable prediction among the flight inputs.
    const stored = (tag: string): number => { const value = cdx1Decimal(text(storedSim, `:scope > ${tag}`), comma); return Number.isFinite(value) ? value : 0; };
    const storedApogeeFt = stored('MaxAltitude');
    if (!(storedApogeeFt > 0)) return undefined;
    // Every motor that flew it — a stored apogee is the whole stack's, so naming
    // only the sustainer told a reader one K627LR reached 100,727 ft.
    const engineOf = (tag: string) => noteField((poweredEngine(text(storedSim, `:scope > ${tag}`)) ?? '').replace(/\s+/g, ' ').trim());
    const included = (n: number) => boosterIncluded(storedSim, n);
    // A booster by the name it has on screen, RASAero's own beside it where they
    // differ (batch 6): the import names RASAero's Booster 1 "Booster".
    const boosterSaid = (n: number): string => {
      const shown = stages[n]?.name;
      return !shown ? `RASAero’s Booster ${n}` : shown === `Booster ${n}` ? `“${shown}”` : `“${shown}” (RASAero’s Booster ${n})`;
    };
    const flown = [
      ...[2, 1].filter(included).map((n) => [boosterSaid(n), engineOf(`Booster${n}Engine`)] as const),
      ['the sustainer', engineOf('SustainerEngine')] as const,
    ].filter(([, e]) => e !== '');
    const withMotors = flown.length === 0 ? ''
      : flown.length === 1 && flown[0]![0] === 'the sustainer' ? ` with the ${flown[0]![1]}`
        : ` with ${flown.map(([stage, e]) => `the ${e} on ${stage}`).join(' and ')}`;
    // N032: keep the file's stored feet as evidence beside the selected readout.
    const apogee = `${noticeQuantity('altitude', storedApogeeFt / FT, units, { grouped: true })} (file: ${storedApogeeFt} ft)`;
    const vFps = stored('MaxVelocity');
    return `RASAero’s stored prediction for simulation ${simNr}, as last run in RASAero`
      + `${withMotors}: apogee ${apogee}`
      + `${vFps > 0 ? `, maximum velocity ${noticeQuantity('velocity', vFps / FT, units, { grouped: true })}` : ''}. It is RASAero’s prediction, not a `
      + 'measurement; the app flies the design with its own models.';
  };
  const opening = chosen ? derived.get(chosen.id)! : deriveOverrides(undefined, sims.find(carriesWeights));
  for (const st of stages) Object.assign(st, opening.values[st.id!]);

  // ---- design-level conditions table (Mach -> altitude) ----
  const machAlt = readMachAltTable(auxiliary('MachAlt'), notes, units, comma);

  // ---- what RASAero can't tell us (be honest, don't invent) ----
  // Leads the honesty block: a substituted dimension changes every number
  // downstream of it, so it outranks the 2 mm-wall caveat below.
  if (unreadable.size > 0) {
    cautionNote(notes, 'I04.unreadable-numbers', `Could not read ${unreadable.size} number${unreadable.size === 1 ? '' : 's'} in this file, `
      + 'so the import kept the previous valid value or its default — check these fields before trusting any '
      + `result: ${[...unreadable].map(([tag, raw]) => `<${tag}> “${noteField(raw)}”`).join(', ')}.`);
  }
  if (machAlt) {
    const top = noticeQuantity('altitude', machAlt.reduce((top, [, altitude]) => Math.max(top, altitude), 0), units, { parenthesized: true });
    notes.push(`This file carries a Mach-Alt conditions table (${machAlt.length} point${machAlt.length === 1 ? '' : 's'}, `
      + `to ${top}) — pick it under Drag analysis → Conditions to sweep at the `
      + 'file’s altitudes instead of sea level.');
  }
  if (unattached.size) {
    cautionNote(notes, 'I12.unattached-motors', `Motors in the RASAero file with no stage tube to mount them on: ${[...unattached].map(n => noteField(n)).join(', ')} — add a body tube and pick them from the database.`);
  }
  if (unreadableEngines.size) {
    cautionNote(notes, 'I12.unreadable-motors', `${[...unreadableEngines].join('. ')}. Check the motor entries in the RASAero file.`);
  }
  // Open-time disclosures follow the same configuration as the working tree.
  // planImport swaps this group when the catalogue resolves another simulation.
  const configurationNotes = (candidate: LayeredOrkFlightConfig | undefined, figures: typeof opening): string[] => {
    const configNotes: string[] = [];
    const simNr = candidate ? simNumbers.get(candidate.id)! : undefined;
    const simTxt = simNr !== undefined ? `simulation ${simNr}` : 'the RASAero simulation';
    if (simNr !== undefined && candidate !== chosen) {
      configNotes.push(`Simulation ${simNr} was opened — switch under Flight configurations.`);
    } else if (simNr !== undefined && candidate !== configs[0]) {
      const firstN = simNumbers.get(configs[0]!.id)!;
      cautionNote(configNotes, 'I12.simulation-opened',
        `Simulation ${firstN} in this file puts no motor on the launch stage, so that stage would fly along `
        + `unpowered. Simulation ${simNr} was opened instead — switch under Flight configurations.`);
    }
    const prediction = simNr === undefined ? undefined : storedPrediction(simNr);
    if (prediction) configNotes.push(prediction);
    const { massDetail, cgDetail, overrideMassKg, overrideCgM, catalogueStandIns } = figures;
    if (stages.length <= 3 && stages.every((_, i) => overrideMassKg[i] !== undefined && cgDetail[i] !== undefined)) {
      configNotes.push(`RASAero designs carry no material or wall data — walls default to ${noticeQuantity('length', 0.002, units, { preserveSmall: false })}, but every stage’s `
        + 'mass and CG come from the launch weight and CG stated in the simulation, so the wall default '
        + 'does not drive the numbers.');
    } else {
      cautionNote(configNotes, 'I22.default-walls',
        `RASAero designs carry no material or wall data — walls default to ${noticeQuantity('length', 0.002, units, { preserveSmall: false })}; review masses before trusting the numbers.`);
    }
    const appliedParts = stages.flatMap((st, i) => {
      const captured = figures.values[st.id!]?.overrideMass;
      const mass = massDetail[i] && captured !== undefined && captured !== overrideMassKg[i]
        ? `${lbTxt(captured)} applied (file calculation: ${massDetail[i]})` : massDetail[i];
      const capturedCg = figures.values[st.id!]?.overrideCGX;
      const cg = cgDetail[i] && capturedCg !== undefined && capturedCg !== overrideCgM[i]
        ? `CG ${inTxt(capturedCg)}${i > 0 ? ' from its own front' : ''} applied (file calculation: ${cgDetail[i]})` : cgDetail[i];
      const bits = [mass, cg].filter((s): s is string => s !== undefined);
      return bits.length > 0 ? [`${noteField(nameOr(st, `Stage ${i + 1}`))} ${bits.join(', ')}`] : [];
    });
    if (appliedParts.length > 0) {
      cautionNote(configNotes, 'I17.stage-overrides', `Applied from ${simTxt}, as stage overrides${figures.backedOut ? ' with the motor backed out where its weight and moment were known' : ''} (desktop OpenRocket `
        + `uses this method when it can import the file; hand-edited numeric fields can prevent that): ${appliedParts.join('; ')}. Each replaces the computed mass or CG for that whole `
        + `stage — clear it under Overrides to go back to the ${noticeQuantity('length', 0.002, units)}-wall geometry.`
        // CDX1-NAMES-1: RASAero's launch weight is a loaded weight, and this app writes it so for a motor that RASAero does not list.
        + (figures.noMotorNamed.length > 0 ? ` The file names no motor for ${quotedStages(figures.noMotorNamed)}, so this weight ${canIncludeMotor}` : ''));
    }
    if (catalogueStandIns.size > 0) {
      const list = [...catalogueStandIns].map(([d, kg]) => `${noteField(d)} (${lbTxt(kg, true)})`).join(', ');
      cautionNote(configNotes, 'I17.stand-in-mass', `The thrust curve for ${list} could not be loaded during the import, so the motor `
        + 'database’s loaded weight was backed out of the stated launch weight instead of the curve file’s '
        + 'own, which is what the flight carries; the two can differ by tens of grams on some motors. When '
        + 'that motor loads, the app backs it out again with its curve’s own weight.');
    }
    for (const t of candidate?.stageMassNotes ?? overrideNotes(figures)) {
      if (!SWITCH_ONLY.has(stageNoteCode(t))) cautionNote(configNotes, stageNoteCode(t), t);
    }
    const sources = nozzleSource.get(candidate?.id ?? 'design') ?? [];
    const nozzles = candidate?.nozzles ?? openingNozzles;
    const fromSim: string[] = [];
    const excluded: string[] = [];
    const fromDesign: string[] = [];
    const sourceSim = simNr === undefined ? nozzleSim : sims[simNr - 1];
    let positive = false;
    for (const [i, src] of sources.entries()) {
      const st = stages[i];
      const m = st?.id !== undefined ? nozzles[st.id] : undefined;
      if (!src || !st || m == null) continue;
      positive ||= m > 0;
      const list = src === 'design' ? fromDesign
        : i > 0 && sourceSim && !boosterIncluded(sourceSim, i) ? excluded : fromSim;
      list.push(`${noteField(nameOr(st, `Stage ${i + 1}`))} ${m === 0 ? 'OFF' : inTxt(m)}`);
    }
    if (fromSim.length || fromDesign.length || excluded.length) {
      const parts: string[] = [];
      const motorlessSimNr = nozzleSim ? simulationOrdinals.get(nozzleSim) : undefined;
      const nozzleSimTxt = motorlessSimNr === undefined ? simTxt : `simulation ${motorlessSimNr}`;
      if (fromSim.length > 0) parts.push(`${fromSim.join(', ')} from ${nozzleSimTxt} (the value RASAero flies with)`);
      for (const exit of excluded) parts.push(`${exit} stored in ${nozzleSimTxt}, but RASAero does not fly this stage`);
      if (fromDesign.length > 0) {
        parts.push(`${fromDesign.join(', ')} from the Design tab`
          + (candidate || nozzleSim ? `, because ${nozzleSimTxt} has no positive exit` : ' (this file carries no simulation)'));
      }
      // Only worth a sentence when some other configuration would show a
      // different number in the same box.
      const differs = configs.some((c) => c !== candidate && Object.entries(c.nozzles ?? {})
        .some(([id, m]) => m == null || nozzles[id] == null
          ? m !== nozzles[id] : Math.abs(m - nozzles[id]!) > 1e-9));
      // The clause about thrust was added 2026-09-08, when the same value
      // started buying thrust as well as trimming drag: an imported RASAero
      // design is the ONE place the number arrives without anyone typing it,
      // so this note is the only thing that tells its owner what it now costs.
      const effects = !positive ? '' : ' While a stage’s motor burns, a positive exit both '
        + 'trims base drag and adjusts thrust from the published sea-level curve, as in RASAero. '
        + 'The correction can raise thrust below standard sea-level pressure or lower it above standard sea-level pressure (Rogers '
        + 'Kbf, Auto, Supersonic and Hybrid); set the stage’s Nozzle exit diameter to 0, or fly Classic '
        + 'Extended Barrowman, to use the published curve and power-off drag; blank stays automatic.';
      configNotes.push(`Nozzle exit diameter: ${parts.join('; ')}.${effects}`
        + `${differs ? ' Other simulations in this file carry their own — switching '
          + 'under Flight configurations applies it.' : ''}`);
    }
    return configNotes;
  };
  const configNotes = Object.fromEntries(configs.map(c => [c.id, configurationNotes(c, derived.get(c.id)!)]));
  const openingNotes = chosen ? configNotes[chosen.id]! : configurationNotes(undefined, opening);
  notes.push(...openingNotes);
  if (ignored.size) {
    // D7 I03: Caution only when something left out could carry a part or a
    // flight input. <CP> is RASAero's own computed centre of pressure — an
    // output it stores, not an input — so a file ignoring only that is quiet.
    const text = `Ignored RASAero elements: ${noteFileNames(ignored)}.`;
    if ([...ignored].every(tag => RASAERO_OUTPUT_TAGS.has(tag))) notes.push(text);
    else cautionNote(notes, 'I03.ignored-elements', text);
  }

  // XML line ends are LF; happy-dom keeps a raw CR that Chrome and the JS parser normalise.
  const comment = (design.querySelector(':scope > Comments')?.textContent ?? '').replace(/\r\n?/g, '\n');
  const fileRocketName = comment.trim().split('\n')[0]?.trim();
  const name = fileRocketName || 'Imported RASAero rocket';
  // The part limit (board row 84): refused here, before a motor is matched or the kernel builds anything.
  refuseTooManyParts(stages);
  const tree: FlightTree = { ...recordCurrentPlacement(sanitizeTree({ name, components: stages, ...(comment ? { provenance: { comment } } : {}) }, notes, units)),
    ...(Object.keys(ignitionDefaults).length ? { ignitionDefaults } : {}) };
  // Desktop SurfaceFinishHandler applies the global surface to every
  // ExternalComponent, including generated shoulders, boat tails and lugs.
  const applyFinish = (nodes: ComponentNode[]) => { for (const n of nodes) {
    if (['nosecone', 'bodytube', 'transition', 'trapezoidfinset', 'freeformfinset', 'launchlug'].includes(n.type)) {
      n['finish'] = finish;
      if (surfaceRoughness !== undefined && supportsCustomSurfaceRoughness(n.type)) n.surfaceRoughness = surfaceRoughness;
    }
    applyFinish(n.children ?? []);
  } };
  applyFinish(tree.components);
  retainBaseDragDeclaration(tree, text(design, ':scope > Comments') ?? '');
  return {
    sourceFormat: 'cdx1',
    // The limits table (audit 2026-09-22), applied where its notes still reach
    // the import banner — a fin <Count> had a floor of 1 and no ceiling, and a
    // negative <Span> failed the whole build. Each repair is named in one note.
    name, hasRocketName: !!fileRocketName, tree,
    motors,
    ignored: [...ignored], notes,
    // Keep each producer's code when planImport opens another configuration.
    noteTiers: [notes, ...(chosen ? Object.values(configNotes) : [openingNotes])].flatMap(noteFlags),
    ...(launch ? { launch } : {}),
    ...(launchForSite ? { launchForSite } : {}),
    ...(machAlt ? { machAlt } : {}),
    configs, chosenConfigId,
    configSources: Object.fromEntries(configs.map(c => [c.id, `Simulation ${simNumbers.get(c.id)!}`])),
    configNotes,
  };
}

// ============================ EXPORT ============================

/** The slice of a motor assignment the engine-string writer reads — the .ork
    export map (OrkExportMotor) satisfies it verbatim, extra fields ignored. */
export interface Cdx1ExportEngine {
  designation: string;
  manufacturer?: string;
  exMotorId?: string;
  /** Loaded case dimensions, in metres. */
  diameter?: number;
  length?: number;
  cdx1SourceManufacturer?: string;
  cdx1SourceEngine?: string;
  matchContext?: OrkMotorRef['matchContext'];
  /** Kernel ignition event; charge timers also require the lower motor's delay. */
  ignitionEvent?: string;
  /** Seconds after ignitionEvent; CDX1 stores a burnout-relative timer. */
  ignitionDelay?: number;
  /** Fixed/provisional charge delay, used to translate charge-relative staging. */
  delay?: number;
  autoDelay?: boolean;
  /** A motor absent from the loaded weight must never be written as an engine. */
  cdx1Omission?: 'unmatched' | 'refused';
}

export interface Cdx1ExportInput {
  /** Losses for the existing export notice. */
  notes?: string[];
  /** Display units for loss notices. */
  units?: UnitSelection;
  name: string;
  tree: FlightTree;
  /** Active configuration (or detached working set); recovery has only global file slots. */
  overrides?: FlightOverrides;
  /** Stage marks from the working configuration, after synchronizing its motors. */
  stageActiveness?: Readonly<Record<string, boolean>>;
  /** Loaded launch mass (kg) and CG (m), for the mandatory simulation block. */
  launchMassKg?: number;
  launchCgM?: number;
  /** Cumulative loaded figures for each stage, in nose coordinates. Required for a staged measured save. */
  launchStages?: readonly Cdx1StageFigures[];
  /** Launch panel conditions (SI) for <LaunchSite>; RASAero defaults when absent. */
  launch?: Partial<LaunchConditions>;
  /**
   * The design's Mach-Alt conditions table (SI), written back as `<MachAlt>`
   * rows in feet. Absent ⇒ the empty `<MachAlt></MachAlt>` element we have
   * always written, which is RASAero's "no table set".
   */
  machAlt?: MachAltTable;
  /**
   * Export motors keyed by mount node id. App's exportMotorsMap() marks
   * unresolved/refused motors for omission: only motors included in the
   * loaded weight may become an Engine string (CDX1_ENGINE_EXPORT).
   */
  motors?: Record<string, Cdx1ExportEngine>;
  /** Engine-string override for tests and file generation; defaults to the
      CDX1_ENGINE_EXPORT gate. */
  engineExport?: boolean;
  /**
   * Raise every refusal and push every note exactly as a real save does, but
   * build no XML (the result is ''). For checkFormatLoss; nothing in the
   * writer reads its own output back.
   */
  dryRun?: boolean;
  /** Filled with each stage's separation as the file states it. */
  staging?: Cdx1Separation[];
}

const FIN_MIN = 3;
const FIN_MAX = 8;

/**
 * The line a .CDX1 save adds when the design leans its rod at an angle to the
 * wind (weather build, step 2): `<LaunchSite>` has a rod angle and no
 * direction, so the Rod aim cannot travel and the file reopens — here, as
 * aim 0 or, for an aim past 90°, 180 — with the rail straight into the wind
 * or, with a wind to say it, straight downwind. Null when nothing is lost: aim
 * 0, aim 180 in a wind, or a vertical rod, whose aim flies nothing
 * (`flownRodAimDeg`).
 */
export function cdx1RodAimNote(launch: Cdx1RodAim): string | null {
  const aim = flownRodAimDeg(launch);
  return aim === null || (aim === 180 && cdx1Tailwind(launch)) ? null
    : `RASAero has no rod direction, so this file's launch rail points straight ${cdx1Tailwind(launch) ? 'downwind' : 'into the wind'}; `
      + `Rod aim (${Number(aim.toPrecision(6))}°) was not saved.`;
}

type Cdx1RodAim = Pick<LaunchConditions, 'launchRodAimDeg' | 'launchRodAngleDeg'> & Partial<Pick<LaunchConditions, 'windAverage'>>;

/** RASAero's one way to state a rail that leans away from the wind: a negative wind speed (Users Manual p. 78). A calm has no sign. */
function cdx1Tailwind(launch: Cdx1RodAim): boolean {
  const aim = launch.launchRodAimDeg;
  return (launch.windAverage ?? 0) > 0 && typeof aim === 'number' && Number.isFinite(aim) && Math.abs(canonicalRodAimDeg(aim)) > 90;
}

/** Tree order chooses the two recovery devices the format can carry. */
function cdx1Chutes(tree: RocketTree): ComponentNode[] {
  const chutes: ComponentNode[] = [];
  const walk = (nodes: ComponentNode[]) => {
    for (const n of nodes) {
      if (n.type === 'parachute' && chutes.length < 2) chutes.push(n);
      walk(n.children ?? []);
    }
  };
  walk(asStageNodes(tree));
  return chutes;
}

/** One of RASAero's two recovery slots as exportCdx1 fills it. */
export interface Cdx1RecoverySlot {
  chute: ComponentNode;
  /** What the slot's <EventType> says; 'None' writes <Event>False</Event>. */
  eventType: 'Apogee' | 'Altitude' | 'None';
  /** RASAero and desktop OpenRocket interpret a second apogee slot as altitude 0. */
  groundTrigger: boolean;
}

/*
 * RASAero's two recovery slots are ORDERED BY WHEN THEY FIRE, not
 * interchangeable: slot 1 is the first event of the descent and slot 2 the
 * second. Import names an apogee/altitude pair by what each device does.
 * Export uses deployment events even if an older design has swapped names. A
 * conventional dual-deploy is laid out nose-to-tail — payload-bay MAIN
 * (altitude, e.g. 700 ft) ahead of booster-tube DROGUE (apogee) — so
 * findChutes hands the MAIN to slot 1, and without the sort the export would carry
 * <EventType1>Altitude</EventType1> with <EventType2>Apogee</EventType2>.
 * RASAero's own editor cannot author that file, and reading it back: the
 * drogue never deploys, the descent is ballistic to 700 ft and the main
 * opens at terminal velocity. Sort by deploy semantics — apogee, then
 * altitude (higher altitude first, since it opens first), then anything that
 * exports as no event at all so a real event never loses slot 1. The sort is
 * stable, so two chutes on the same event keep tree order.
 */
const eventRank = (c: ComponentNode): number => {
  const ev = cdx1Event(c);
  return ev === 'apogee' ? 0 : ev === 'altitude' ? 1 : 2;
};
/**
 * The event this writer exports a chute on: a chute stating none goes out at
 * apogee (checkFormatLoss says so), and any other is read as the kernel reads
 * it, case-blind (RECOV-CASE) — "Altitude" flies as altitude and is written so.
 */
function cdx1Event(c: ComponentNode): string {
  return c['deployEvent'] == null ? 'apogee' : flownDeployEvent(c['deployEvent']);
}
/*
 * A field the chute leaves blank is written as what the kernel FLIES for it
 * (audit 2026-09-22): ComponentFactory's 0.3 m diameter, Parachute.DEFAULT_CD
 * 0.8 (kernelRecoveryCd), and DeploymentConfiguration's 200 m deploy altitude.
 * This writer had its own 0.9 m, Cd 0.75 and 150 m, so a blank-altitude main
 * re-opened 50 m lower on a canopy three times the size — and the sort below
 * ranked a blank altitude as 0 m while it flies at 200. The sort now reads the
 * altitude of an ALTITUDE chute only: another chute's stored altitude is not
 * what it deploys on, and must not reorder two chutes on the same event.
 */
const KERNEL_CHUTE_DIAMETER_M = 0.3;
const KERNEL_DEPLOY_ALTITUDE_M = 200;
const deployAltOf = (c: ComponentNode): number =>
  eventRank(c) === 1 ? nnum(c, 'deployAltitude', KERNEL_DEPLOY_ALTITUDE_M) : 0;

/**
 * The parachutes exportCdx1 writes, slot 1 first: the first two anywhere in
 * the design, then ordered by deploy event — tree position decides WHICH two,
 * never which slot. checkFormatLoss reads the same list.
 */
function cdx1RecoverySlots(tree: RocketTree): Cdx1RecoverySlot[] {
  const chutes = cdx1Chutes(tree);
  chutes.sort((a, b) => eventRank(a) - eventRank(b) || deployAltOf(b) - deployAltOf(a));
  return chutes.map((chute, i): Cdx1RecoverySlot => {
    const ev = cdx1Event(chute);
    return { chute, eventType: ev === 'apogee' ? 'Apogee' : ev === 'altitude' ? 'Altitude' : 'None',
      groundTrigger: i === 1 && ev === 'apogee' && cdx1Event(chutes[0]!) === 'apogee' };
  });
}

type TransitionEnds = ReturnType<typeof flownTransitionEnds>;

/**
 * What a pod set on a sustainer body tube goes out as — RASAero's fin can or
 * recessed boat tail — or why exportCdx1 refuses it. The writer acts on this
 * and checkFormatLoss reads it, so the two cannot disagree on which pods and
 * which of their parts the file carries. A transition's AUTOMATIC end is the
 * radius the kernel flies (flownTransitionEnds), 0 where it has none.
 */
export type Cdx1PodPart =
  | { kind: 'finCan'; can: ComponentNode; shoulder?: ComponentNode }
  | { kind: 'boatTail'; boatTail: ComponentNode }
  | { kind: 'refused'; error: string };

function cdx1PodPart(host: ComponentNode, pod: ComponentNode, ends: TransitionEnds): Cdx1PodPart {
  const onAxis = pod['radiusMethod'] === 'coaxial'
    || (pod['radiusMethod'] === 'free' && nnum(pod, 'radiusOffset', 0) === 0);
  if (flownInstanceCount(pod) !== 1 || !onAxis) {
    return { kind: 'refused', error: 'RASAero has no off-axis or repeated pods — export as .ork or .rkt to keep their geometry.' };
  }
  const kids = pod.children ?? [];
  const rotated = reducePi(nnum(pod, 'angleOffset', 0)) !== 0;
  const refuseRotation = (): Cdx1PodPart => ({ kind: 'refused',
    error: `RASAero cannot keep the angle of rotated pod “${noteField(nameOr(pod, 'Pod set'))}”. Save as .ork to keep its orientation.` });
  if (rotated && pod['radiusMethod'] === 'coaxial') return refuseRotation();
  const canTube = kids.find((c) => c.type === 'bodytube');
  const shoulder = kids[0] !== canTube && kids[0]?.type === 'transition' ? kids[0] : undefined;
  if (canTube && nnum(canTube, 'outerRadius', 0.012) >= nnum(host, 'outerRadius', 0.012)
    && (kids.length === 1 || (kids.length === 2 && shoulder
    && (ends(shoulder).fore ?? 0) <= (ends(shoulder).aft ?? 0)))) {
    if (rotated && cdx1FinSetOf(canTube)) return refuseRotation();
    return { kind: 'finCan', can: canTube, ...(shoulder ? { shoulder } : {}) };
  }
  const bt = kids.length === 1 && kids[0]!.type === 'transition' ? kids[0]! : undefined;
  if (bt && (ends(bt).fore ?? 0) > (ends(bt).aft ?? 0)) {
    if (String(bt['shape'] ?? 'conical') !== 'conical') {
      return { kind: 'refused', error: 'RASAero boat tails must be conical — change the shape or export as .ork/.rkt.' };
    }
    if (rotated && cdx1FinSetOf(bt)) return refuseRotation();
    return { kind: 'boatTail', boatTail: bt };
  }
  return { kind: 'refused', error: `RASAero cannot represent pod set “${noteField(nameOr(pod, 'Pod set'))}” as a fin can or boat tail. `
    + 'Export as .ork or .rkt to keep its geometry.' };
}

/**
 * A booster stage's exterior as exportCdx1 reads it: its body tubes, a
 * leading widening transition (the shoulder into the stage above), a trailing
 * narrowing one (the boat tail), any other transition (refused) and the parts
 * carrying fins (more than one, or one that is not a tube, is refused).
 */
function cdx1BoosterParts(stage: ComponentNode, ends: TransitionEnds) {
  const kids = stage.children ?? [];
  const tubes = kids.filter((c) => c.type === 'bodytube');
  const externals = kids.filter((c) => c.type === 'bodytube' || c.type === 'transition');
  const first = externals[0];
  const shoulder = first && first.type === 'transition'
    && (ends(first).fore ?? 0) <= (ends(first).aft ?? 0) ? first : null;
  const last = externals[externals.length - 1];
  const boattail = last && last !== shoulder && last.type === 'transition'
    && (ends(last).fore ?? 0) > (ends(last).aft ?? 0) ? last : null;
  const extraTrans = kids.filter((c) => c.type === 'transition' && c !== shoulder && c !== boattail);
  const finParents = kids.filter((c) => (c.children ?? []).some((k) => k.type.endsWith('finset')));
  return { kids, tubes, shoulder, boattail, extraTrans, finParents };
}

/** The one fin set a part carries into the file, or undefined (several is refused). */
const cdx1FinSetOf = (parent: ComponentNode): ComponentNode | undefined => {
  const finSets = (parent.children ?? []).filter((c) => c.type.endsWith('finset'));
  return finSets.length === 1 ? finSets[0] : undefined;
};

/**
 * The sustainer's external chain, in order: the noses, body tubes and
 * transitions exportCdx1 writes as its flat part list. Internals and other
 * parts have no RASAero representation.
 */
const cdx1ExternalChain = (stage: ComponentNode | undefined): ComponentNode[] =>
  (stage?.children ?? []).filter((c) => c.type === 'nosecone' || c.type === 'bodytube' || c.type === 'transition');

interface Cdx1SteppedCan {
  can: ComponentNode;
  shoulder?: ComponentNode;
}

/** Consecutive exterior parts that can be recombined into RASAero's overlapping fin can. */
function cdx1SteppedCans(chain: ComponentNode[], ends: TransitionEnds): Map<ComponentNode, Cdx1SteppedCan> {
  const cans = new Map<ComponentNode, Cdx1SteppedCan>();
  for (let i = 0; i < chain.length; i++) {
    const host = chain[i]!;
    if (host.type !== 'bodytube') continue;
    const next = chain[i + 1];
    const shoulder = next?.type === 'transition' ? next : undefined;
    const can = shoulder ? chain[i + 2] : next;
    if (can?.type !== 'bodytube' || can['rasaeroPart'] !== 'fincan') continue;
    const canRadius = nnum(can, 'outerRadius', 0.012);
    if (canRadius < nnum(host, 'outerRadius', 0.012)) continue;
    if (shoulder) {
      const { fore, aft } = ends(shoulder);
      if (String(shoulder['shape'] ?? 'conical') !== 'conical' || fore === undefined || aft === undefined
        || fore > aft || Math.abs(aft - canRadius) > 1e-9
        || (shoulder.children ?? []).some(c => c.type.endsWith('finset'))) continue;
    }
    cans.set(host, { can, shoulder });
    i += shoulder ? 2 : 1;
  }
  return cans;
}

/** The launch lug whose size a written tube or fin can carries: its first. */
const cdx1LugOf = (tube: ComponentNode): ComponentNode | undefined =>
  (tube.children ?? []).find((c) => c.type === 'launchlug');

const cdx1FormatNumber = (v: number): string => {
  // toFixed is exponential from 1e21, whose exponent's zeros are not decimals (1e+30 wrote "1e+3").
  const t = v.toFixed(4);
  const s = t.includes('e') ? t : t.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
};

const cdx1FinLengthText = (lengthM: number): string => cdx1FormatNumber(lengthM * IN);

/** Trapezoid planform of a fin set (m), or null when it has none. */
function finPlanform(fin: ComponentNode): { root: number; tip: number; sweep: number; height: number } | null {
  if (fin.type === 'trapezoidfinset') {
    return {
      root: nnum(fin, 'rootChord', 0.05),
      tip: nnum(fin, 'tipChord', 0.03),
      // A blank sweep flies the kernel's 20 mm (kernelNum); this wrote 0.
      sweep: kernelNum(fin, 'sweep'),
      height: nnum(fin, 'height', 0.03),
    };
  }
  if (fin.type === 'freeformfinset') {
    // Exact conversion for trapezoid-shaped outlines — including the ones
    // our own importer synthesizes for fins on transitions/boat tails.
    // No outline flies FreeformFinSet's own (KERNEL_DEFAULT_FIN_POINTS), a
    // trapezoid; this read none, and refused the fin set.
    const pts = Array.isArray(fin['points']) ? fin['points'] as [number, number][] : KERNEL_DEFAULT_FIN_POINTS;
    const eps = 1e-9;
    const flat = (v: number) => Math.abs(v) < eps;
    if (pts.length === 4 && flat(pts[0]![1]) && flat(pts[3]![1])
        && Math.abs(pts[1]![1] - pts[2]![1]) < eps && pts[1]![1] > 0
        && pts[2]![0] >= pts[1]![0] - eps) {
      return {
        root: pts[3]![0] - pts[0]![0],
        tip: pts[2]![0] - pts[1]![0],
        sweep: pts[1]![0] - pts[0]![0],
        height: pts[1]![1],
      };
    }
    if (pts.length === 3 && flat(pts[0]![1]) && flat(pts[2]![1]) && pts[1]![1] > 0) {
      return {
        root: pts[2]![0] - pts[0]![0],
        tip: 0,
        sweep: pts[1]![0] - pts[0]![0],
        height: pts[1]![1],
      };
    }
  }
  return null;
}

export function cdx1DoubleWedgeLosesTrailingEdge(fin: ComponentNode, te: number | undefined): boolean {
  const plan = finPlanform(fin);
  if (!plan) return false;
  const leM = nnum(fin, 'airfoilLeDiamond', 0);
  const reopened = doubleWedgeTrailingEdge(
    Number(cdx1FinLengthText(plan.root)) / IN,
    Number(cdx1FinLengthText(plan.tip)) / IN,
    Number(cdx1FinLengthText(leM)) / IN,
  );
  if (!(reopened > 0)) return te !== undefined;
  // Field presence follows the rounded file. Compare positive values against
  // the design geometry so ordinary output precision leaves a match quiet.
  return te === undefined || te === 0 || Math.abs(te - doubleWedgeTrailingEdge(plan.root, plan.tip, leM)) > 1e-9;
}

function cdx1SeaLevelPressureHPa(pressureHPa: number, altitudeM: number): number {
  return pressureHPa / (isaPressurePa(altitudeM) / 100 / CDX1_SEA_LEVEL_HPA);
}

function cdx1PressureText(pressureHPa: number, altitudeM: number, units: UnitSelection, notes?: string[]): string {
  const seaLevelHPa = cdx1SeaLevelPressureHPa(pressureHPa, altitudeM);
  const inHg = seaLevelHPa / INHG;
  const rounded = cdx1FormatNumber(inHg);
  const full = cdx1PadPressure(seaLevelHPa, altitudeM);
  const roundedHPa = Number(rounded) * INHG;
  const roundedPad = cdx1PadPressure(roundedHPa, altitudeM);
  const normal = pressureInRange(seaLevelHPa, CDX1_NORMAL_ALTIMETER_HPA) !== null;
  const roundedNormal = pressureInRange(roundedHPa, CDX1_NORMAL_ALTIMETER_HPA) !== null;
  // Keep the unrounded value whenever four decimals could change the interpretation.
  const keepPrecision = full?.fromStation !== roundedPad?.fromStation || normal !== roundedNormal;
  const reopened = keepPrecision ? full : roundedPad;
  if (notes && (!normal || !reopened || reopened.fromStation)) {
    const reading = noticeQuantity('pressure', reopened ? reopened.hPa * 100 : isaPressurePa(altitudeM), units);
    const outcome = reopened
      ? `Reopening in the app sets Station pressure to ${reading}.`
      : `Reopening in the app leaves Station pressure blank and flies the standard site pressure (${reading}).`;
    notes.push('The saved sea-level equivalent of Station pressure is outside the normal CDX1 altimeter band '
      + 'or yields a pad pressure the app cannot use. ' + outcome + ' Save .ork to keep the original station reading.');
  }
  return keepPrecision ? String(inHg) : rounded;
}

/** Exactly the hardware pairs the writer can represent, including its precision. */
const cdx1HardwareOf = (tubes: ComponentNode[]): { guide: ComponentNode | undefined; shoes: ComponentNode[] } => {
  const positiveField = (value: number): boolean => Number.isFinite(value) && Number(cdx1FormatNumber(value)) > 0;
  const parts = tubes.flatMap(t => t.children ?? []).filter(p => (p.type as string) === 'protuberance'
    && p['dragClass'] === 'plate' && nnum(p, 'plateAngle', 0) === Math.PI / 2
    && !(nnum(p, 'cdFrontal', 0) > 0) && nnum(p, 'count', 1) === 2
    && nnum(p, 'width', 0) > 0 && nnum(p, 'height', 0) > 0);
  const guide = parts.find(p => p['rasaeroHardware'] === 'railguide'
    && positiveField(nnum(p, 'width', 0) * IN) && positiveField(nnum(p, 'height', 0) * IN));
  const shoes = parts.filter(p => p['rasaeroHardware'] === 'launchshoe'
    && positiveField(protuberanceFrontalArea(p) / 2 * IN * IN));
  // Shoes share one area field. Do not mark them saved if their sum cannot be written.
  return { guide, shoes: positiveField(shoes.reduce((sum, p) => sum + protuberanceFrontalArea(p) / 2, 0) * IN * IN) ? shoes : [] };
};

/** What a .CDX1 save carries of a design's parts — see cdx1WrittenParts. */
export interface Cdx1WrittenParts {
  /** asStageNodes(tree), once, so the sets below and the caller share its stage objects. */
  stages: ComponentNode[];
  /** Noses, body tubes and transitions whose geometry the file carries, pod parts included. */
  exterior: Set<ComponentNode>;
  /** A fin can's leading transition: only its length is written, as conical, without fins. */
  canShoulders: Set<ComponentNode>;
  /** Marked cans written as FinCan and their generated liners recreated on reopen. */
  steppedCans: Set<ComponentNode>;
  canLiners: Set<ComponentNode>;
  /** The fin sets the file carries. */
  fins: Set<ComponentNode>;
  /** Transition and boat-tail fins reopen as editable freeform sets. */
  transitionFins: Set<ComponentNode>;
  /** Bumps on written fin cans whose drag has no file field. */
  omittedCanProtuberances: Set<ComponentNode>;
  /** The launch lug whose size each written tube carries (its first). */
  lugs: Set<ComponentNode>;
  /** Imported hardware whose original fields the writer carries. */
  hardware: Set<ComponentNode>;
  /** Pod sets written, as what. */
  pods: Map<ComponentNode, Exclude<Cdx1PodPart, { kind: 'refused' }>>;
  /** Each booster stage's shoulder and boat tail, as the reader rebuilds and names them. */
  boosterShoulders: Map<ComponentNode, ComponentNode>;
  boosterBoatTails: Map<ComponentNode, ComponentNode>;
  /** The recovery slots, slot 1 first. */
  recovery: Cdx1RecoverySlot[];
}

/**
 * THE PARTS A .CDX1 SAVE WRITES, from the writer's own selection (review of
 * v0.174, 2026-10-10). checkFormatLoss names what a save loses; its .CDX1
 * branch kept its own copy of which parts this writer writes — the external
 * chain, pod fin cans and boat tails, the fin-can shoulders, the fin sets, the
 * two parachute slots and their order — and nothing tied the two together.
 * exportCdx1 decides with the same classifiers (cdx1ExternalChain, cdx1LugOf,
 * cdx1SteppedCans, cdx1PodPart, cdx1BoosterParts, cdx1FinSetOf, cdx1RecoverySlots). Never throws: a part the writer would
 * refuse is simply not listed, and the refusal is the writer's to raise.
 */
export function cdx1WrittenParts(tree: RocketTree): Cdx1WrittenParts {
  const ends = flownTransitionEnds(tree);
  const stages = asStageNodes(tree);
  const out: Cdx1WrittenParts = {
    stages, exterior: new Set(), canShoulders: new Set(), fins: new Set(), lugs: new Set(), hardware: new Set(), pods: new Map(),
    steppedCans: new Set(), canLiners: new Set(), transitionFins: new Set(), omittedCanProtuberances: new Set(),
    boosterShoulders: new Map(), boosterBoatTails: new Map(), recovery: cdx1RecoverySlots(tree),
  };
  const finsOn = (p: ComponentNode) => {
    const f = cdx1FinSetOf(p);
    if (!f) return;
    out.fins.add(f);
    if (p.type === 'transition') out.transitionFins.add(f);
  };
  const lugOn = (t: ComponentNode) => { const l = cdx1LugOf(t); if (l) out.lugs.add(l); };
  const hardwareOn = (tubes: ComponentNode[]) => {
    const { guide, shoes } = cdx1HardwareOf(tubes);
    if (guide) out.hardware.add(guide);
    for (const shoe of shoes) out.hardware.add(shoe);
  };
  const finCanHardwareOn = (can: ComponentNode) => {
    hardwareOn([can]);
    for (const child of can.children ?? []) {
      if ((child.type as string) === 'protuberance' && child['rasaeroHardware'] !== 'railguide' && child['rasaeroHardware'] !== 'launchshoe') {
        out.omittedCanProtuberances.add(child);
      }
    }
  };
  const chain = cdx1ExternalChain(stages[0]);
  const writtenLength = (lengthM: number) => Number(cdx1FinLengthText(lengthM)) / IN;
  for (const [host, { can, shoulder }] of cdx1SteppedCans(chain, ends)) {
    out.steppedCans.add(can);
    if (shoulder) out.canShoulders.add(shoulder);
    const canLength = axialLength(can);
    const shoulderLength = shoulder ? axialLength(shoulder) : 0;
    const covered = writtenLength(canLength) + writtenLength(shoulderLength);
    const fullLength = writtenLength(axialLength(host) + (canLength + shoulderLength));
    if (!(covered > 0 && fullLength - covered > 1e-9)) continue;
    const hostRadius = writtenLength(nnum(host, 'outerRadius', 0.012) * 2) / 2;
    const { name, density } = KERNEL_DEFAULT_MATERIALS.bulk;
    const liner = can.children?.find(c => {
      if (c.type !== 'innertube' || c['rasaeroPart'] !== 'fincanliner') return false;
      const pos = positionOf(c);
      return (c['cluster'] ?? 'single') === 'single' && nnum(c, 'radialPosition', 0) === 0
        && pos.method === 'bottom' && pos.offset === 0
        && Math.abs(kernelNum(c, 'outerRadius') - hostRadius) <= 1e-9
        && Math.abs(axialLength(c) - covered) <= 1e-9
        && c['filled'] !== true && !c.children?.length
        && kernelNum(c, 'thickness') === CDX1_ASSUMED_WALL_M
        && (c['materialName'] ?? name) === name && (c.density ?? density) === density;
    });
    if (liner) out.canLiners.add(liner);
  }
  for (const n of chain) {
    out.exterior.add(n);
    if (n.type === 'nosecone') continue;
    finsOn(n);
    if (n.type !== 'bodytube') continue;
    lugOn(n);
    if (out.steppedCans.has(n)) finCanHardwareOn(n);
    else hardwareOn([n]);
    for (const pod of (n.children ?? []).filter((c) => (c.type as string) === 'podset')) {
      const part = cdx1PodPart(n, pod, ends);
      if (part.kind === 'refused') continue;
      out.pods.set(pod, part);
      if (part.kind === 'boatTail') { out.exterior.add(part.boatTail); finsOn(part.boatTail); continue; }
      out.exterior.add(part.can); finsOn(part.can); lugOn(part.can);
      finCanHardwareOn(part.can);
      if (part.shoulder) { out.exterior.add(part.shoulder); out.canShoulders.add(part.shoulder); }
    }
  }
  for (const stage of stages.slice(1)) {
    const b = cdx1BoosterParts(stage, ends);
    hardwareOn(b.tubes);
    for (const t of b.tubes) out.exterior.add(t);
    if (b.shoulder) { out.exterior.add(b.shoulder); out.boosterShoulders.set(stage, b.shoulder); }
    if (b.boattail) { out.exterior.add(b.boattail); out.boosterBoatTails.set(stage, b.boattail); }
    if (b.finParents.length === 1 && b.finParents[0]!.type === 'bodytube') finsOn(b.finParents[0]!);
  }
  return out;
}

/** One global finish, weighted by represented exterior wetted area (m²). */
export function cdx1SurfaceFinish(tree: RocketTree): { surface: string; note: string | null; hasCustom: boolean } {
  const written = cdx1WrittenParts(tree);
  const parts = [...written.exterior, ...written.fins, ...written.lugs];
  const finishOf = (n: ComponentNode): string => typeof n['finish'] === 'string' && Object.hasOwn(FINISH_TO_SURFACE, n['finish'])
    ? n['finish'] : DEFAULT_SURFACE_FINISH;
  const hasCustom = parts.some(n => surfaceRoughnessOf(n) !== undefined);
  const surfaceKey = (n: ComponentNode): string => {
    const finish = finishOf(n);
    const roughness = surfaceRoughnessOf(n);
    return roughness === undefined ? FINISH_TO_SURFACE[finish]! : nearestCdx1Surface(roughness);
  };
  const ends = flownTransitionEnds(tree);
  const instances = new Map<ComponentNode, number>();
  const walk = (nodes: ComponentNode[], count: number) => { for (const n of nodes) {
    const copies = count * (isAssembly(n.type) ? flownInstanceCount(n) : 1);
    instances.set(n, copies);
    walk(n.children ?? [], copies);
  } };
  walk(tree.components, 1);
  const area = (n: ComponentNode): number => {
    if (written.fins.has(n)) {
      const planform = n.type === 'freeformfinset'
        ? Math.abs(signedArea(Array.isArray(n['points']) ? n['points'] as [number, number][] : KERNEL_DEFAULT_FIN_POINTS))
        : (kernelNum(n, 'rootChord') + kernelNum(n, 'tipChord')) * kernelNum(n, 'height') / 2;
      return 2 * planform * finCountOf(n);
    }
    const length = kernelNum(n, 'length');
    if (n.type === 'bodytube' || n.type === 'launchlug') return 2 * Math.PI * kernelNum(n, 'outerRadius') * length
      * (n.type === 'launchlug' ? lineInstanceCount(n) : 1);
    const radii = n.type === 'nosecone' ? { fore: 0, aft: kernelNum(n, 'aftRadius') } : ends(n);
    // Integrate the existing flown outer profile as conical frusta. This
    // estimates lateral wetted area, excluding internal walls and end disks.
    const profile = outerProfile(String(n['shape'] ?? (n.type === 'nosecone' ? 'ogive' : 'conical')),
      numOpt(n, 'shapeParameter'), length, radii.fore ?? 0, radii.aft ?? 0, 128, undefined,
      n.type === 'nosecone' ? false : n['clipped'] as boolean | undefined);
    return profile.slice(1).reduce((sum, [x, r], i) => {
      const [px, pr] = profile[i]!;
      return sum + Math.PI * (r + pr) * Math.hypot(x - px, r - pr);
    }, 0);
  };
  const totals = new Map<string, number>();
  for (const n of parts) {
    const finish = surfaceKey(n);
    const wetted = area(n) * (instances.get(n) ?? 1);
    totals.set(finish, (totals.get(finish) ?? 0) + (Number.isFinite(wetted) ? wetted : 0));
  }
  // Stable ties keep the first represented finish; an empty design uses normal.
  const surface = [...totals].reduce((best, entry) => entry[1] > best[1] ? entry : best,
    [FINISH_TO_SURFACE[DEFAULT_SURFACE_FINISH]!, -1] as [string, number])[0];
  const reopenedRoughness = PAINT_ROUGHNESS_M[surface]
    ?? presetSurfaceRoughness(SURFACE_TO_FINISH[surface] ?? DEFAULT_SURFACE_FINISH);
  const different = parts.filter(n => {
    const roughness = surfaceRoughnessOf(n) ?? presetSurfaceRoughness(finishOf(n));
    // Equivalent decimal micrometre values can differ by an ulp after SI conversion.
    return Math.abs(roughness - reopenedRoughness) > Number.EPSILON * Math.max(roughness, reopenedRoughness);
  });
  return { surface, hasCustom, note: different.length
    ? `Surface finish is global: ${surface}${totals.size > 1 ? ' (selected by exterior wetted area)' : ''}. `
      + `These parts reopen with a different finish, changing skin friction and flight: ${noteField(different.map(n => nameOr(n, n.type)).join(', '))}.`
    : null };
}

export function cdx1RecoveryDelayNote(tree: RocketTree, units?: UnitSelection): string | null {
  const slots = cdx1RecoverySlots(tree);
  const delayed = slots.flatMap(({ chute, eventType, groundTrigger }, i) => {
    const delay = nnum(chute, 'deployDelay', 0);
    if (eventType === 'None' || delay === 0) return [];
    const name = noteField(nameOr(chute, 'Parachute'));
    const rounded = noticeNumber(delay);
    const shownDelay = rounded === '0' ? String(Number(delay.toPrecision(3))) : rounded;
    const stored = `${name} (${shownDelay} s) loses its delay in slot ${i + 1}.`;
    const event = eventType.toLowerCase();
    if (groundTrigger) {
      return [`${stored} RASAero and desktop OpenRocket use an altitude trigger at ${noticeQuantity('altitude', 0, units)}, so it may not open before landing.`];
    }
    const flown = flownDeployEvent(chute['deployEvent']);
    return [flown === event
      ? `${stored} It uses the ${event} trigger with no added delay.`
      : `${stored} The trigger changes from ${flown} to ${event}.`];
  });
  return delayed.length ? `RASAero cannot store deployment delays. ${delayed.join(' ')}` : null;
}

export type Cdx1LaunchFigures = Pick<Cdx1ExportInput, 'launchMassKg' | 'launchCgM' | 'launchStages'>;

/** The writer and save notes must agree on which stages carry an engine. */
export function cdx1EngineSlots({ tree, motors, engineExport, stageActiveness, notes }: Pick<Cdx1ExportInput, 'tree' | 'motors' | 'engineExport' | 'stageActiveness' | 'notes'>,
  refuseClusters = false, stackWt?: (stageIdx: number) => string) {
  const stagesIn = asStageNodes(tree);
  // Per-stage engine strings use the catalogue's exact spelling and two spaces
  // before the maker, the format parseCdx1Engine reads back.
  const engineOn = engineExport ?? CDX1_ENGINE_EXPORT;
  // One record per stage: engine string plus its ignition delay, computed
  // TOGETHER so the two can never desync. RASAero holds one delay per stage
  // and measures it from the stage below's burnout, which is exactly what
  // importCdx1 reads back as `ignitionEvent: 'burnout'`. Writing a hard 0
  // (what we used to do) silently dropped a staged design's timers on every
  // .CDX1 export — and the first fix filled a parallel delays array by
  // side-effect pushes on each of the map's exit paths, one future
  // early-return away from writing Booster1's delay into the Sustainer cell.
  return stagesIn.map((st, stIdx): { engine: string | null; ignitionDelay: number; motor?: Cdx1ExportEngine; delayLossNoted?: true;
    switchedOff?: true; excludedMotors?: Cdx1ExportEngine[]; excludedLoadedMotor?: boolean; nameLoss?: string } => {
    if (!engineOn || !motors) return { engine: null, ignitionDelay: 0 };
    const switchedOff = stIdx > 0 && overrideFor(stageActiveness, st.id ?? '') === false;
    const excludedMotors: Cdx1ExportEngine[] = [];
    let found: Cdx1ExportEngine | undefined;
    let motorCount = 0;
    const seek = (nodes: ComponentNode[]) => {
      for (const n of nodes) {
        if (n.id && Object.hasOwn(motors, n.id) && motors[n.id]) {
          const candidate = motors[n.id]!;
          if (switchedOff) {
            excludedMotors.push(candidate);
          } else if (candidate.cdx1Omission) {
            const provenance = includedMotorFigures(st);
            const retained = provenance && (provenance.massKg ?? 0) > 0
              && namesSameMotor(provenance.motor, candidate.designation);
            const weight = Number(stackWt?.(stIdx)) > 0
              ? (retained ? 'The launch weight still includes this motor through the imported stage override.'
                : 'The launch weight excludes this motor.')
              : 'The launch weight is unstated.';
            notes?.push(`Motor “${noteField(candidate.designation)}” on “${noteField(nameOr(st, `Stage ${stIdx + 1}`))}”: its engine is not saved in .CDX1 because ${candidate.cdx1Omission === 'refused' ? 'the build refused it' : 'the file reference has no loaded motor'}. ${weight} Resolve the motor before exporting it.`);
          } else {
            found ??= candidate;
            motorCount += mountMotorCount(tree, n.id);
          }
        }
        seek(n.children ?? []);
      }
    };
    seek(st.children ?? []);
    if (switchedOff) return { engine: null, ignitionDelay: 0, switchedOff: true, excludedMotors,
      excludedLoadedMotor: excludedMotors.some(candidate => !candidate.cdx1Omission) };
    if (motorCount > 1 && refuseClusters) {
      // An unnamed stage by the number Motors & Configuration shows for it.
      throw new Error(`RASAero supports one engine per stage — “${noteField(nameOr(st, `Stage ${stIdx + 1}`))}” has ${motorCount} motors. `
        + 'Export as .ork or .rkt to keep every motor and its thrust.');
    }
    // Only a burnout-triggered motor has a delay this format can express; a
    // launch-stage motor, or any other ignition event, writes RASAero's own 0.
    if (!found) return { engine: null, ignitionDelay: 0 };
    const fileText = validCdx1SourceEngine(found.cdx1SourceEngine) ? found.cdx1SourceEngine : undefined;
    const listMatch = rasaeroNames ? cdx1MotorName(found) : undefined;
    // The app's own files of v0.272 to v0.274 look like RASAero's (<CP>), with the app's designation as the motor's name.
    // Where RASAero's list has a name for that motor, it replaces such a text; every other text of the file goes back as it stood.
    const appsOwnText = fileText !== undefined && (listMatch?.kind === 'exact' || listMatch?.kind === 'common')
      && fileText.trim() === `${found.designation}  (${listMatch.entry.maker})`;
    const original = appsOwnText ? undefined : fileText;
    const match = original ? undefined : listMatch;
    const listed = match?.kind === 'exact' || match?.kind === 'common' ? match.entry : undefined;
    const abbrev = listed?.maker ?? (!original && !rasaeroNames ? rasaeroManufacturerAbbrev(found.manufacturer) : null);
    const engine = original ?? (abbrev ? `${listed?.name ?? found.designation}  (${abbrev})` : null);
    const uncheckedNote = 'Motor names could not be checked against RASAero’s list. Check each motor on RASAero’s Flight Simulation screen.';
    if (engine && !original && rasaeroNamesFailed && !rasaeroNames && notes && !notes.includes(uncheckedNote)) notes.push(uncheckedNote);
    if (!engine) {
      const motor = `“${noteField(found.designation)}”${found.manufacturer ? ` by ${noteField(found.manufacturer)}` : ' (maker unknown)'}`;
      const nameLoss = match?.kind === 'ambiguous'
        ? `RASAero’s list has more than one name that fits ${motor} (${new Intl.ListFormat('en').format(match.entries.map(row => `“${noteField(row.name)}”`))}),`
        : match?.kind === 'missing' ? `RASAero’s list has no motor that fits ${motor},` : `the app has no RASAero abbreviation for the maker of ${motor},`;
      return { engine: null, ignitionDelay: 0, motor: found, nameLoss };
    }
    const sourceMaker = found?.cdx1SourceManufacturer
      ?? (found?.matchContext?.source === 'rasaero' ? found.manufacturer : undefined);
    const reopened = notes ? reopensAs(found, engine) : undefined;
    if (found.exMotorId !== undefined && reopened) {
      const name = matcherEngineName(engine)?.[0] ?? engine;
      notes?.push(`“${noteField(nameOr(st, `Stage ${stIdx + 1}`))}”: the file holds only the name “${noteField(name)}”, so on reopening the app replaces your added curve with the ${noteField(reopened.manufacturerAbbrev)} ${noteField(reopened.designation)} from the catalogue, and you’ll need to choose the added motor again before flying.`);
    } else if (reopened !== undefined) {
      const parts = matcherEngineName(engine);
      const maker = parts && rasaeroManufacturerAbbrev(parts[1]);
      const entry = maker ? rasaeroNames?.byMaker.get(maker)?.find(row => row.name === parts[0]) : undefined;
      const caseDetail = entry && reopened && fitsRasaeroCase(entry, reopened.diameter, reopened.length)
        && !fitsRasaeroCase(entry, (found.diameter ?? 0) * 1000, (found.length ?? 0) * 1000)
        ? ` RASAero lists that name with a ${entry.diameterMm} × ${entry.lengthMm} mm case, which fits the ${noteField(reopened.designation)}.` : '';
      notes?.push(`“${noteField(nameOr(st, `Stage ${stIdx + 1}`))}”: the file names the motor “${noteField(parts?.[0] ?? engine)}”.${caseDetail} If you open the file here again, the app `
        + `${reopened ? `loads the ${noteField(reopened.manufacturerAbbrev)} ${noteField(reopened.designation)} for that name` : 'finds no motor for that name'}, so choose the ${noteField(found.designation)} again before flying.`);
    }
    if (!original && sourceMaker?.toUpperCase() === 'LOKI' && abbrev === 'LR') {
      notes?.push(`Motor “${noteField(found.designation)}”: .CDX1 changes the maker in its engine text from “(${noteField(sourceMaker)})” to “(LR)”.`);
    }
    const ignitionDelay = knownIgnitionEvent(found.ignitionEvent) === 'burnout' ? (found.ignitionDelay ?? 0) : 0;
    if (stIdx === stagesIn.length - 1
      && (knownIgnitionEvent(found.ignitionEvent) ?? 'automatic') === 'automatic' && (found.ignitionDelay ?? 0) !== 0) {
      notes?.push(`Motor “${noteField(found.designation)}”: .CDX1 cannot keep the launch-stage ignition delay of ${found.ignitionDelay ?? 0} s. `
        + 'On reopen it ignites at launch with no delay, which can change the flight. Save .ork to keep this timing.');
    }
    const g80tDelayLoss = (abbrev ?? rasaeroManufacturerAbbrev(found.manufacturer)) === 'AT' && found.designation === 'G80T'
      ? found.autoDelay ? 'the Auto (optimal) ejection delay'
        : found.delay === Infinity ? 'the plugged setting'
          : typeof found.delay === 'number' && Number.isFinite(found.delay) ? `the ${found.delay} s ejection delay` : undefined
      : undefined;
    if (g80tDelayLoss) notes?.push(`.CDX1 drops ${g80tDelayLoss} for G80T. Save .ork to keep the motor delay.`);
    return {
      engine,
      ignitionDelay,
      motor: found,
      ...(g80tDelayLoss ? { delayLossNoted: true } : {}),
    };
  });
}

/** A stage's separation as a .CDX1 states it: seconds after its burnout. `stated` is false where 0 only stands for "no such time". */
export interface Cdx1Separation { seconds: number; stated: boolean }

/** Seconds from burnout to a motor's ejection charge, when the design states them (an Auto delay by its current value). */
export function cdx1ChargeTime(slot: { engine: string | null; motor?: Cdx1ExportEngine } | undefined): number | undefined {
  const delay = slot?.engine ? slot.motor?.delay : undefined;
  return delay !== undefined && Number.isFinite(delay) ? delay : undefined;
}

export function exportCdx1({ name, tree, overrides = {}, stageActiveness, launchMassKg, launchCgM, launchStages, launch, motors, engineExport, machAlt, notes, units = INITIAL_UNITS, dryRun, staging }: Cdx1ExportInput): string {
  // CDX1 can carry only the effective recovery, not its separate own setting.
  // Disclose the lost layer even for one configuration (audit 2026-10-11, FC-3).
  for (const chute of cdx1Chutes(tree)) {
    const override = chute.id ? overrideFor(overrides.deployments, chute.id) : undefined;
    if (override && sparsify(deploymentTuple(chute), override)) {
      notes?.push(`“${noteField(nameOr(chute, 'Parachute'))}”: the parachute's own setting is not kept; the file carries the configuration's.`);
    }
  }
  for (const booster of asStageNodes(tree).slice(1)) {
    const override = booster.id ? overrideFor(overrides.separations, booster.id) : undefined;
    const own = separationTuple(booster);
    const defaults = { separationEvent: 'ejection', separationDelay: 0, separationAltitude: 200 };
    if (override && overrideFliesDifferently(own, override) && overrideFliesDifferently(own, defaults)) {
      notes?.push(`“${noteField(nameOr(booster, 'Booster'))}”: the booster’s own separation setting is lost on save.`);
    }
  }
  motors = exportIgnitions(tree, motors, overrides);
  tree = resolveFlightState(tree, [], null, overrides, {}).tree;
  notes?.push(...filletExportNotes(tree, '.CDX1'));
  notes?.push(...simulationExtensionLossNotes(tree, '.CDX1'));
  const noteHoles = (nodes: ComponentNode[]) => {
    for (const n of nodes) {
      if ((n.type as string) === 'tubehole') notes?.push(`Tube hole “${noteField(nameOr(n, 'Hole'))}” (fabrication only) is omitted; save .ork to keep it.`);
      noteHoles(n.children ?? []);
    }
  };
  noteHoles(tree.components);
  const stagesIn = asStageNodes(tree);
  if (stagesIn.length > 3) throw new Error('RASAero supports at most 3 stages.');
  if (stagesIn.every(stage => cdx1ExternalChain(stage).length === 0)) throw new Error(EMPTY_DESIGN_SAVE_MESSAGE);

  // Each prefix includes its loaded motors. Zero marks an unstated weight.
  const figure = (i: number): Cdx1StageFigures | undefined => i < stagesIn.length
    ? (stagesIn.length === 1 ? { mass: launchMassKg ?? 0, cg: launchCgM ?? 0 } : launchStages?.[i]) : undefined;
  const stackWt = (i: number): string => cdx1FormatNumber((figure(i)?.mass ?? 0) * LB);
  const stageSlots = cdx1EngineSlots({ tree, motors, engineExport, stageActiveness, notes }, true, stackWt);
  const stageEngines = stageSlots.map((s) => s.engine);
  for (const [i, slot] of stageSlots.entries()) {
    const stage = stagesIn[i]!;
    const lowerEngine = stageEngines.slice(i + 1).some(Boolean);
    if (slot.engine && slot.motor && knownIgnitionEvent(slot.motor.ignitionEvent) === 'never') {
      const timing = !lowerEngine ? 'lights at launch with no delay'
        : stageEngines[i + 1] ? 'lights when the stage below separates'
          : 'stays unlit because the stage immediately below has no exported engine';
      notes?.push(`The Never setting for motor “${noteField(slot.motor.designation)}” is lost. If the reader finds all the motors named in the file, this motor ${timing}.`);
    }
    if (slot.engine && slot.motor && !lowerEngine) {
      if (!stageSlots[i + 1]?.excludedLoadedMotor && knownIgnitionEvent(slot.motor.ignitionEvent) === 'burnout') {
        notes?.push(`Motor “${noteField(slot.motor.designation)}” reopens at launch with no delay because there is no exported lower engine; its burnout trigger is not kept. This can turn an unlit motor into a lit motor and change the flight. Save .ork to keep the timing.`);
      }
      slot.ignitionDelay = 0;
    }
    if (i === 0 && slot.nameLoss) {
      notes?.push(`“${noteField(nameOr(stage, 'Stage 1'))}”: ${slot.nameLoss} so the file names none. Choose the motor on RASAero’s Flight Simulation screen.`
        + (Number(stackWt(i)) > 0 || (dryRun && launchMassKg !== undefined)
          ? ' The launch weight in the file already includes it. If you open the file here again and load the motor, its weight counts twice: take it out of the stage mass then, and check the CG.'
          : ''));
    }
    if (i === 0 || slot.engine) continue;
    // The reader lights the lowest exported engine at launch and every other one on the burnout of the stage right below it.
    // With this stage left out and an engine further down, that burnout never comes. An automatic or charge-relative motor
    // has a line of its own for this, unless the motor left out here is one the app loaded.
    const above = stageSlots[i - 1]!;
    const aboveEvent = knownIgnitionEvent(above.motor?.ignitionEvent ?? null) ?? 'automatic';
    const unlit = above.engine && lowerEngine && aboveEvent !== 'never'
      && (slot.excludedLoadedMotor || (aboveEvent !== 'automatic' && aboveEvent !== 'ejectioncharge'))
      ? ' The motor above it would stay unlit on reopening, because it waits for the burnout of this stage.' : '';
    if (slot.excludedMotors?.length) {
      const motorNames = new Intl.ListFormat('en').format(slot.excludedMotors.map(m => noteField(m.designation)));
      const aboveDelay = above.motor?.ignitionDelay ?? 0;
      const lights = slot.excludedLoadedMotor && above.engine && !lowerEngine && aboveEvent !== 'never'
        && !(aboveEvent === 'launch' && aboveDelay === 0);
      const timing = unlit || (lights ? ` The motor above it then lights at launch${aboveDelay !== 0 ? `, without its ${aboveDelay} s delay` : ''}.` : '');
      notes?.push(`“${noteField(nameOr(stage, `Stage ${i + 1}`))}” is switched off in this configuration, so RASAero flies without it. `
        + (slot.excludedLoadedMotor ? "The app's own flights include it. " : '')
        + `Its ${slot.excludedMotors.length === 1 ? 'motor' : 'motors'} (${motorNames}) and its separation setting do not come back when this file is opened again.${timing} `
        + 'The reader skips its launch weight and CG settings.');
    } else if (slot.nameLoss) {
      notes?.push(`“${noteField(nameOr(stage, `Stage ${i + 1}`))}”: ${slot.nameLoss} so the file names none, and RASAero flies without this booster. On RASAero’s Flight Simulation screen, include the booster and choose its motor.`
        + ` If you open the file here again, the app computes the booster’s weight and CG itself.${unlit}`);
    } else {
      notes?.push(`${noteField(nameOr(stage, `Stage ${i + 1}`))}: no booster engine is exported, so RASAero excludes this stage. `
        + `Its weight and CG cells are ignored when reopened; its mass and balance use the computed construction figures.${unlit} Save .ork to preserve them.`);
    }
  }
  /**
   * A stage's nozzle exit diameter in INCHES, which is the unit this format
   * uses for every length. The importer reads these back and divides by IN.
   * The app passes its flight-only resolved tree: automatic exits are written
   * to CDX1 without ever filling the stored design (B-9 export ruling).
   */
  const stageNozzleIn = (i: number): string => {
    const st = stagesIn[i];
    return fmt(st ? nnum(st, 'nozzleExitDiameter', 0) * IN : 0);
  };
  const eventOf = (s: (typeof stageSlots)[number]) => knownIgnitionEvent(s.motor?.ignitionEvent) ?? 'automatic';
  /**
   * When each upper motor lights, in seconds after the burnout of the stage below it. Undefined where the design states no such time:
   * never, launch, or a charge that is plugged or unknown. The file then carries 0, and RASAero lights the motor as the stages separate.
   */
  const ignitionTimes = stageSlots.map((s, i): number | undefined => {
    const lower = stageSlots[i + 1];
    if (!s.engine || lower?.excludedLoadedMotor) return undefined;
    const event = eventOf(s);
    if (event === 'burnout') return s.ignitionDelay;
    const upper = `“${noteField(s.motor!.designation)}”`;
    // Automatic on an upper stage is the ejection charge of the stage below, too (AxialStage).
    const charge = event === 'ejectioncharge' || event === 'automatic' ? cdx1ChargeTime(lower) : undefined;
    if (charge !== undefined) {
      if (lower!.motor!.autoDelay) notes?.push(`Motor ${upper}: its charge-relative ignition is saved using the lower motor's current saved delay. This burnout timer will not follow later Auto-delay changes. Save .ork to keep charge-relative staging.`);
      return charge + (s.motor?.ignitionDelay ?? 0);
    }
    if (event !== 'ejectioncharge') return undefined;
    const plugged = lower?.motor?.delay === Infinity && !lower.motor.autoDelay
      ? ` The lower motor is plugged, so ${upper} would stay unlit in the app.` : '';
    const timing = !stageEngines.slice(i + 1).some(Boolean)
      ? 'reopens at launch with no delay because there is no exported lower engine. This can change the flight.'
      : !lower?.engine
        ? 'waits for burnout of the stage immediately below. That stage has no exported engine, so this motor would stay unlit on reopening.'
        : 'lights as the stage below separates in the .CDX1. This can change when the motor lights.';
    notes?.push(`Motor ${upper} ${timing}${plugged} Save .ork to keep charge-timed ignition.`);
    return undefined;
  });
  /**
   * RASAero's staging clock (Users Manual p. 103): a booster separates so many seconds after ITS OWN burnout, and the stage above
   * it lights so many seconds after THAT SEPARATION. The app counts both from the burnout. The reader adds the two figures, so
   * the writer has to take the first off the second (CDX1-STAGE-1; until v0.271 neither did). A separation on the motor's charge
   * or on the upper stage's ignition is written as the time it stands for; without such a time, and for any other event, the file
   * carries RASAero's own 0 (`stated` false).
   */
  const separations = stageSlots.map((slot, i): Cdx1Separation => {
    const st = stagesIn[i];
    if (!st || i === 0 || !slot.engine) return { seconds: 0, stated: false };
    const event = String(st['separationEvent'] ?? 'ejection');
    const extra = nnum(st, 'separationDelay', 0);
    const time = event === 'burnout' ? 0 : event === 'upperignition' ? ignitionTimes[i - 1] : event === 'ejection' ? cdx1ChargeTime(slot) : undefined;
    const who = noteField(nameOr(st, `Stage ${i + 1}`));
    if (event === 'ejection' && time === undefined) notes?.push(`${who}: separation on the motor’s ejection charge is saved as 0 s after burnout in RASAero. `
      + `${slot.motor?.delay === Infinity && !slot.motor.autoDelay ? 'The plugged motor has no charge, so this stage would not separate on that event in the app; it separates at burnout on reopening.'
        : 'Its charge or separation delay is not kept, so this booster can separate earlier on reopening.'} Save .ork to keep charge-timed staging.`);
    if (time === undefined) return { seconds: 0, stated: false };
    if (event === 'ejection' && slot.motor!.autoDelay) notes?.push(`${who}: separation on the motor’s ejection charge is saved as ${noticeNumber(time + extra)} s after burnout in RASAero, from the motor’s current Auto delay. `
      + 'It will not follow later Auto-delay changes. Save .ork to keep charge-timed staging.');
    return { seconds: time + extra, stated: true };
  });
  // A stage that has left lights nothing above it: that motor stays unlit in the app, and the file, which counts from burnout, lights it.
  for (const [i, slot] of stageSlots.entries()) {
    const st = stagesIn[i], above = stageSlots[i - 1];
    if (!st || !above?.engine || !slot.engine) continue;
    const trigger = eventOf(above), leaves = String(st['separationEvent'] ?? 'ejection'), extra = nnum(st, 'separationDelay', 0);
    const fires = trigger === 'burnout' ? 0 : trigger === 'ejectioncharge' || trigger === 'automatic' ? cdx1ChargeTime(slot) : undefined;
    // From launch or from its own ignition the stage has its burn before it, and the writer does not know how long that is:
    // up to the charge's own seconds it leaves too early for certain, later than that perhaps.
    const timed = leaves === 'launch' || leaves === 'ignition';
    if (fires === undefined || !(timed || (leaves === 'burnout' && extra < fires))) continue;
    notes?.push(`Motor “${noteField(above.motor!.designation)}” stays unlit in the app${timed && extra > fires ? ' if' : ', because'} “${noteField(nameOr(st, `Stage ${i + 1}`))}” separates before ${trigger === 'burnout' ? 'its motor burns out' : 'its ejection charge fires'}. `
      + `RASAero and a reopened .CDX1 light it ${noticeNumber(ignitionTimes[i - 1] ?? 0)} s after the burnout of that stage. Check the staging before you use the file.`);
  }
  staging?.push(...separations);
  /** Seconds from the separation of the stage below to this stage's ignition. RASAero cannot light a stage that is still attached. */
  const ignitionAfterSeparation = ignitionTimes.map((time, i) => {
    const separation = separations[i + 1]?.seconds ?? 0;
    if (time === undefined) return 0;
    if (time >= separation) return time - separation;
    if (separation - time > 1e-9) notes?.push(`Motor “${noteField(stageSlots[i]!.motor!.designation)}” is set to light ${noticeNumber(separation - time)} s before “${noteField(nameOr(stagesIn[i + 1]!, `Stage ${i + 2}`))}” separates. `
      + 'RASAero lights a stage only after separation, so the file lights it at separation, that much later. Save .ork to keep the timing.');
    return 0;
  });

  const fmt = cdx1FormatNumber;
  const lines: string[] = [];
  const emit = dryRun ? (): void => undefined : (s: string): void => { lines.push(s); };
  /**
   * A transition's ends as the kernel flies them (flownTransitionEnds). An
   * automatic end was written as 12 / 9 mm whatever its neighbours were; the
   * placeholders stay only for two automatic ends facing each other.
   */
  const transitionEnds = flownTransitionEnds(tree);
  const foreR = (n: ComponentNode, placeholder: number) => transitionEnds(n).fore ?? placeholder;
  const aftR = (n: ComponentNode, placeholder: number) => transitionEnds(n).aft ?? placeholder;
  const sustainerChain = cdx1ExternalChain(stagesIn[0]);
  const steppedCans = cdx1SteppedCans(sustainerChain, transitionEnds);
  const chainLengthM = sustainerChain.reduce((total, node) => total + axialLength(node), 0);

  let locM = 0; // running absolute location (nose tip origin)
  let reopenedStationIn = 0;
  let previousDiameterIn: string | undefined;
  let reopenedParts = 1; // The reader always synthesizes the sustainer stage.
  const positive = (field: string): boolean => Number.isFinite(Number(field)) && Number(field) > 0;
  const noteForeRadius = (node: ComponentNode, fore: number, reopenedDiameter: string | undefined) => {
    if (!notes || reopenedDiameter === undefined || fmt(fore * 2 * IN) === reopenedDiameter) return;
    const reopened = Number(reopenedDiameter) / IN / 2;
    const [before, after] = noticeComparison('length', fore, reopened, units, { digits: 3 });
    const change = before === after || before.startsWith('just ')
      ? `reopens at ${after}, slightly ${reopened < fore ? 'smaller' : 'larger'} than the original`
      : `changes from ${before} to ${after} on reopening`;
    notes.push(`“${noteField(nameOr(node, 'Transition'))}”: fore radius ${change}. This changes the taper and can change drag and stability. Save .ork to keep the geometry.`);
  };

  /**
   * `aftOfParentM`: body length aft of `parent` that RASAero measures the fin
   * from too — non-zero only for a booster built from several tubes (see the
   * booster loop).
   */
  const finXml = (parent: ComponentNode, aftOfParentM = 0): void => {
    const finSets = (parent.children ?? []).filter((c) => c.type.endsWith('finset'));
    if (finSets.length > 1) {
      throw new Error('RASAero allows ONE fin set per tube — remove extras or export as .ork/.rkt.');
    }
    const fin = cdx1FinSetOf(parent);
    if (!fin) return;
    const plan = finPlanform(fin);
    if (!plan) {
      // Never drop fins silently — an aero program with no fins is a
      // radically different rocket.
      throw new Error(fin.type === 'freeformfinset'
        ? `RASAero fins are trapezoids — the freeform outline of “${noteField(nameOr(fin, 'Fins'))}” isn't a simple 3/4-point trapezoid. Simplify it or export as .ork/.rkt.`
        : `RASAero has no ${fin.type === 'ellipticalfinset' ? 'elliptical' : 'tube'} fins — “${noteField(nameOr(fin, 'Fins'))}” can't be exported. Use trapezoid fins or export as .ork/.rkt.`);
    }
    const count = Math.round(nnum(fin, 'finCount', 3));
    if (count < FIN_MIN || count > FIN_MAX) {
      throw new Error(`RASAero needs 3–8 fins per set (found ${count}). Adjust “${noteField(nameOr(fin, 'Fins'))}”.`);
    }
    const pos = positionOf(fin);
    // Convert any position method to a bottom-referenced offset (of the fin's
    // trailing edge vs the tube's aft end) — silently zeroing top/middle
    // offsets used to shift the fins to the tube bottom.
    const tubeLen = axialLength(parent);
    const bottomOffset = pos.method === 'bottom' ? pos.offset
      : pos.method === 'top' ? pos.offset + plan.root - tubeLen
      : pos.method === 'middle' ? pos.offset + (plan.root - tubeLen) / 2
      : 0; // 'absolute' has no tube-relative meaning here
    // Fin Location = front edge from the tube bottom (inches) — from the
    // bottom of the whole booster body on a booster, hence `aftOfParentM`.
    const locIn = (plan.root - bottomOffset + aftOfParentM) * IN;
    const cs = String(fin['crossSection'] ?? 'square');
    // A supersonic airfoil section (feature #4) beats the plain cross section.
    // FX3 is only real for Hexagonal — RASAero derives the other TEs itself
    // (a double wedge's TE is mean chord − FX1, see the importer).
    const section = SECTION_TO_AIRFOIL[String(fin['airfoilSection'] ?? '')];
    // No <PartType> inside <Fin> — neither RASAero's own files nor the
    // desktop exporter write one, and RASAero's parser is rigid.
    emit('<Fin>');
    reopenedParts++;
    emit(`<Count>${count}</Count>`);
    emit(`<Chord>${cdx1FinLengthText(plan.root)}</Chord>`);
    emit(`<Span>${fmt(plan.height * IN)}</Span>`);
    emit(`<SweepDistance>${fmt(plan.sweep * IN)}</SweepDistance>`);
    emit(`<TipChord>${cdx1FinLengthText(plan.tip)}</TipChord>`);
    emit(`<Thickness>${fmt(nnum(fin, 'thickness', 0.003) * IN)}</Thickness>`);
    emit(`<LERadius>${section ? fmt(nnum(fin, 'finLeRadius', 0) * IN) : '0'}</LERadius>`);
    emit(`<Location>${fmt(locIn)}</Location>`);
    emit(`<AirfoilSection>${section ?? (cs === 'airfoil' ? 'Subsonic NACA' : cs === 'rounded' ? 'Rounded' : 'Square')}</AirfoilSection>`);
    emit(`<FX1>${section ? cdx1FinLengthText(nnum(fin, 'airfoilLeDiamond', 0)) : '0'}</FX1>`);
    emit(`<FX3>${fin['airfoilSection'] === 'hexagonal' ? fmt(nnum(fin, 'airfoilTeDiamond', 0) * IN) : '0'}</FX3>`);
    emit('</Fin>');
  };

  /**
   * `<Protuberance>` block for a body tube, the mirror of readProtuberances:
   * frontal areas summed per class into square inches, inclined flat plates
   * grouped by their plate angle into RASAero's two slots (largest area first).
   *
   * Emitted ONLY inside `<BodyTube>` — the one place a RASAero-written file is
   * known to carry it. `<Booster>` exposes the same protuberance-family fields
   * (LaunchLug/RailGuide/LaunchShoe) but no sample writes a `<Protuberance>`
   * there, and this parser is rigid (see the no-`<PartType>`-inside-`<Fin>`
   * note above), so a booster's protuberances drop — the same way the booster
   * block already drops launch lugs.
   */
  const writtenHardware = new Set<ComponentNode>();
  const hardwareXml = (tubes: ComponentNode[]): void => {
    const { guide, shoes } = cdx1HardwareOf(tubes);
    reopenedParts += Number(Boolean(guide)) + Number(shoes.length > 0);
    if (guide) writtenHardware.add(guide);
    for (const shoe of shoes) writtenHardware.add(shoe);
    emit(`<RailGuideDiameter>${fmt(guide ? nnum(guide, 'width', 0) * IN : 0)}</RailGuideDiameter>`);
    emit(`<RailGuideHeight>${fmt(guide ? nnum(guide, 'height', 0) * IN : 0)}</RailGuideHeight>`);
    emit(`<LaunchShoeArea>${fmt(shoes.reduce((sum, p) => sum + protuberanceFrontalArea(p) / 2, 0) * IN * IN)}</LaunchShoeArea>`);
  };
  const lugXml = (tube: ComponentNode): void => {
    const lug = cdx1LugOf(tube);
    const lugDiameter = (part: ComponentNode) => fmt(nnum(part, 'outerRadius', 0.0022) * 2 * IN);
    const lugLength = (part: ComponentNode) => fmt(nnum(part, 'length', 0.05) * IN);
    const diameter = lug ? lugDiameter(lug) : '0';
    const length = lug ? lugLength(lug) : '0';
    if (positive(diameter) && positive(length)) {
      reopenedParts++;
      if (notes) {
        const count = (tube.children ?? []).reduce((total, child) => child.type === 'launchlug'
          && positive(lugDiameter(child)) && positive(lugLength(child))
          ? total + lineInstanceCount(child) : total, 0);
        const location = noteField(nameOr(tube, 'Body tube'));
        if (count === 1) notes.push(`RASAero uses your one launch lug as a pair on “${location}”.`);
        if (count > 2) notes.push(`RASAero uses two launch lugs on “${location}”. The extra lugs are lost.`);
      }
    }
    else if (lug) notes?.push(`“${noteField(nameOr(lug, 'Launch lug'))}”: the saved lug needs positive length and diameter. The lugs and their drag are omitted on reopening. Check both dimensions or save .ork.`);
    emit(`<LaunchLugDiameter>${diameter}</LaunchLugDiameter>`);
    emit(`<LaunchLugLength>${length}</LaunchLugLength>`);
  };
  const protuberanceXml = (node: ComponentNode): void => {
    const IN2 = IN * IN; // in² per m²
    const prots = (node.children ?? []).filter((c) => (c.type as string) === 'protuberance' && !writtenHardware.has(c));
    if (prots.length === 0) return;
    // The frontal area the kernel charges (protuberanceFrontalArea): a blank
    // width or height is the app's 20 x 10 mm, which this read as 0 and dropped.
    const areaOf = (p: ComponentNode) => protuberanceFrontalArea(p) * IN2;
    let noBase = 0;
    let withBase = 0;
    const plates = new Map<number, number>(); // plate angle (deg, rounded) -> in²
    for (const p of prots) {
      const cls = String(p['dragClass'] ?? 'streamlinedbase');
      const a = areaOf(p);
      if (!(a > 0)) continue;
      if (cls === 'streamlined') noBase += a;
      else if (cls === 'plate') {
        const deg = Math.round(degreesFromRadians(nnum(p, 'plateAngle', Math.PI / 4)) * 100) / 100;
        plates.set(deg, (plates.get(deg) ?? 0) + a);
      } else withBase += a;
    }
    // RASAero has exactly two inclined-plate slots. With more distinct angles,
    // fold the smaller remainder into the nearest kept angle rather than drop
    // it — losing frontal area is losing drag, which is the defect this fixes.
    const sorted = [...plates.entries()].sort((a, b) => b[1] - a[1]);
    const kept = sorted.slice(0, 2);
    for (const [deg, a] of sorted.slice(2)) {
      let best = 0;
      for (let i = 1; i < kept.length; i++) {
        if (Math.abs(kept[i]![0] - deg) < Math.abs(kept[best]![0] - deg)) best = i;
      }
      kept[best]![1] += a;
    }
    const areaXml = (tag: string, area: number) => {
      const written = fmt(area);
      if (positive(written)) reopenedParts++;
      emit(`<${tag}>${written}</${tag}>`);
    };
    emit('<Protuberance>');
    areaXml('StreamlinedNoBaseDrag', noBase);
    areaXml('StreamlinedWithBaseDrag', withBase);
    for (const i of [0, 1] as const) {
      const slot = kept[i];
      emit(`<InclinedPlate${i + 1}Angle>${slot ? fmt(slot[0]) : '0'}</InclinedPlate${i + 1}Angle>`);
      areaXml(`InclinedPlate${i + 1}FrontalArea`, slot?.[1] ?? 0);
    }
    emit('</Protuberance>');
  };

  // RASAero's nose cone points forward, and it has no tail cone to stand in
  // for a flipped one; desktop refuses the export too (BasePartDTO). In a
  // booster, where nose cones are not written at all, it would vanish instead.
  const refuseTailCone = (node: ComponentNode): void => {
    if (isTailCone(node)) {
      throw new Error(`RASAero has no tail cone — “${noteField(nameOr(node, 'Nose cone'))}” is flipped to point aft. `
        + 'Export as .ork or .rkt, or make it a transition.');
    }
  };

  // The same in a POD SET or a STRAP-ON, wherever it sits. A pod's parts reach
  // the file only as RASAero's fin can or recessed boat tail (podXml keeps its
  // body tubes and transitions), a pod on a booster's tube or a transition not
  // at all, and a strap-on never (RASAero has no parallel staging), so a tail
  // cone in one vanished without a word: a tube with a tail cone behind it went
  // out as a fin can. Refused, as a booster's is — the other place here whose
  // nose cones are not written. desktop ignores the whole pod set or strap-on
  // with a warning instead (BodyTubeDTOAdapter, RASAeroExport.warning9). No
  // "make it a transition": a pod of a tube and a transition is not a shape
  // podXml writes either, and a strap-on is not written at all.
  const refusePodTailCones = (nodes: readonly ComponentNode[], pod: ComponentNode | null): void => {
    for (const n of nodes) {
      if (pod && isTailCone(n)) {
        const strapOn = (pod.type as string) === 'parallelstage';
        throw new Error(`RASAero has no tail cone — “${noteField(nameOr(n, 'Nose cone'))}” in ${strapOn ? 'strap-on' : 'pod set'} `
          + `“${noteField(nameOr(pod, strapOn ? 'Strap-on' : 'Pod set'))}” is flipped to point aft. Export as .ork or .rkt.`);
      }
      refusePodTailCones(n.children ?? [], isAssembly(n.type as string) ? n : pod);
    }
  };
  for (const st of stagesIn) refusePodTailCones(st.children ?? [], null);

  // Only direct sustainer tubes call podXml. Refuse assemblies everywhere
  // else before an external-only writer can silently leave them out.
  const podHosts = new Set((stagesIn[0]!.children ?? []).filter((n) => n.type === 'bodytube'));
  const refuseUnwrittenAssemblies = (node: ComponentNode, parent?: ComponentNode): void => {
    if ((node.type as string) === 'parallelstage') {
      throw new Error('RASAero has no parallel staging — export as .ork or .rkt to keep strap-ons.');
    }
    if ((node.type as string) === 'podset' && (!parent || !podHosts.has(parent))) {
      throw new Error(`RASAero cannot represent pod set “${noteField(nameOr(node, 'Pod set'))}” in this location. `
        + 'Export as .ork or .rkt to keep its geometry.');
    }
    for (const child of node.children ?? []) refuseUnwrittenAssemblies(child, node);
  };
  for (const st of stagesIn) refuseUnwrittenAssemblies(st);

  const noseXml = (node: ComponentNode) => {
    refuseTailCone(node);
    const shape = String(node['shape'] ?? 'ogive');
    const param = nnum(node, 'shapeParameter', NaN);
    let rasShape: string;
    let powerLaw: number | null = null;
    if (shape === 'conical') rasShape = 'Conical';
    else if (shape === 'ogive') rasShape = 'Tangent Ogive';
    else if (shape === 'ellipsoid') rasShape = 'Elliptical';
    else if (shape === 'haack') rasShape = !Number.isNaN(param) && Math.abs(param - 0.33) < 0.01 ? 'LV-Haack' : 'Von Karman Ogive';
    else if (shape === 'power') { rasShape = 'Power Law'; powerLaw = Number.isNaN(param) ? 0.5 : param; }
    else throw new Error(`RASAero has no "${shape}" nose shape — use conical/ogive/ellipsoid/haack/power, or export as .ork/.rkt.`);
    const len = axialLength(node);
    const lengthIn = fmt(len * IN);
    previousDiameterIn = fmt(nnum(node, 'aftRadius', 0.012) * 2 * IN);
    reopenedParts++;
    reopenedStationIn += Number(lengthIn);
    emit('<NoseCone>');
    emit('<PartType>NoseCone</PartType>');
    emit(`<Length>${lengthIn}</Length>`);
    emit(`<Diameter>${previousDiameterIn}</Diameter>`);
    emit(`<Shape>${rasShape}</Shape>`);
    emit('<BluntRadius>0</BluntRadius>');
    emit(`<Location>${fmt(locM * IN)}</Location>`);
    emit('<Color>Black</Color>');
    if (powerLaw !== null) emit(`<PowerLaw>${fmt(powerLaw)}</PowerLaw>`);
    emit('</NoseCone>');
    locM += len;
  };

  // Both the stepped airframe and legacy pod forms write the same FinCan fields.
  const finCanXml = (host: ComponentNode, can: ComponentNode, shoulder: ComponentNode | undefined,
    locationIn: number, bottomOffsetM: number) => {
    const canLen = axialLength(can);
    const shoulderIn = fmt((shoulder ? axialLength(shoulder) : 0) * IN);
    const insideRadius = shoulder ? foreR(shoulder, 0.012) : nnum(host, 'outerRadius', 0.012);
    const insideDiameterIn = fmt(insideRadius * 2 * IN);
    if (shoulder && positive(shoulderIn) && !positive(insideDiameterIn)) {
      noteForeRadius(shoulder, insideRadius, fmt(nnum(host, 'outerRadius', 0.012) * 2 * IN));
    }
    const hostDiameterIn = fmt(nnum(host, 'outerRadius', 0.012) * 2 * IN);
    const canDiameterIn = fmt(nnum(can, 'outerRadius', 0.012) * 2 * IN);
    const lengthIn = fmt(canLen * IN);
    const location = fmt(locationIn);
    const offset = fmt((bottomOffsetM - canLen) * IN);
    const bottom = finCanBottomOffset(Number(location) + Number(offset) + Number(lengthIn) - reopenedStationIn);
    previousDiameterIn = fmt(finCanJointRadius(Number(previousDiameterIn ?? hostDiameterIn), Number(canDiameterIn),
      positive(insideDiameterIn) ? Number(insideDiameterIn) : Number(hostDiameterIn), Number(lengthIn), Number(shoulderIn), bottom));
    reopenedParts += 2 + Number(positive(shoulderIn)); // Can, liner or pod, and optional shoulder.
    emit('<FinCan>');
    emit('<PartType>FinCan</PartType>');
    emit(`<Length>${lengthIn}</Length>`);
    emit(`<Diameter>${canDiameterIn}</Diameter>`);
    emit(`<InsideDiameter>${insideDiameterIn}</InsideDiameter>`);
    lugXml(can);
    hardwareXml([can]);
    emit(`<Location>${location}</Location>`);
    emit(`<ShoulderLength>${shoulderIn}</ShoulderLength>`);
    emit(`<Offset>${offset}</Offset>`);
    emit('<Color>Black</Color>');
    // No RASAero-written fin can in the corpus carries a <Protuberance> block.
    finXml(can);
    emit('</FinCan>');
  };

  const emittedTails = new Set<ComponentNode>();
  const podXml = (host: ComponentNode, hostLen: number, hostLocM: number, kind: 'finCan' | 'boatTail', throughStation = Infinity) => {
    for (const pod of (host.children ?? []).filter((c) => (c.type as string) === 'podset')) {
      // Which RASAero part, if any, is cdx1PodPart's call — shared with checkFormatLoss.
      const part = cdx1PodPart(host, pod, transitionEnds);
      if (part.kind === 'refused') throw new Error(part.error);
      if (part.kind !== kind) continue;
      const pos = positionOf(pod);
      if (part.kind === 'finCan') {
        const { can: canTube, shoulder } = part;
        // FIN CAN. <Location> is the HOST tube's aft station and <Offset> is the
        // can's front measured from it — negative, and exactly −<Length> when
        // the can is flush, which is what the three corpus fin cans all carry
        // (MESOS −8/8, Complex −6/6, Show-off −2.34/2.34).
        const canLen = axialLength(canTube);
        const chainLen = canLen + (shoulder ? axialLength(shoulder) : 0);
        // Any axial method → the can's aft end relative to the host's aft end.
        const bottomOff = pos.method === 'bottom' ? pos.offset
          : pos.method === 'top' ? pos.offset + chainLen - hostLen
            : pos.method === 'middle' ? pos.offset + (chainLen - hostLen) / 2
              : 0; // 'absolute' has no host-relative meaning here
        finCanXml(host, canTube, shoulder, (hostLocM + hostLen) * IN, bottomOff);
        continue;
      }
      // RECESSED BOAT TAIL. The importer builds it TOP / hostLen, so its
      // <Location> is the host tube's aft station — the same station the
      // <Booster> below it claims, which is exactly the overlap.
      const bt = part.boatTail;
      const tailLength = axialLength(bt);
      const topOff = pos.method === 'top' ? pos.offset
        : pos.method === 'bottom' ? pos.offset + hostLen - tailLength
          : pos.method === 'middle' ? pos.offset + (hostLen - tailLength) / 2
            : 0;
      const writtenStation = hostLocM + topOff;
      if (emittedTails.has(pod) || writtenStation > throughStation + 1e-9) continue;
      emittedTails.add(pod);
      const inline = stagesIn.length === 1;
      const tailLengthIn = fmt(tailLength * IN);
      const rearDiameterIn = fmt(aftR(bt, 0.009) * 2 * IN);
      noteForeRadius(bt, foreR(bt, 0.012), previousDiameterIn);
      const tailStation = pos.method === 'absolute' ? pos.offset : writtenStation;
      const reopenedStation = reopenedStationIn / IN;
      if (notes && fmt(tailStation * IN) !== fmt(reopenedStationIn)) {
        const [before, after] = noticeComparison('length', tailStation, reopenedStation, units, { digits: 3 });
        const change = before === after || before.startsWith('just ')
          ? `reopens at ${after} from the nose, slightly ${reopenedStation < tailStation ? 'closer to' : 'farther from'} the nose`
          : `moves from ${before} to ${after} from the nose on reopening`;
        notes.push(`“${noteField(nameOr(bt, 'Boat tail'))}”: its front ${change}`
          + (inline ? ' when the app places it inline. This can change the rocket length and stability.' : '. This can change drag and stability.')
          + ' Save .ork to keep its position.');
      } else if (notes && inline && locM < chainLengthM && positive(tailLengthIn)) {
        notes.push(`“${noteField(nameOr(bt, 'Boat tail'))}”: reopening places the tail inline and moves the following inline airframe aft by ${noticeQuantity('length', Number(tailLengthIn) / IN, units)}. This can change the rocket length and stability. Save .ork to keep the layout.`);
      }
      reopenedParts += inline ? 1 : 2;
      if (inline) {
        reopenedStationIn += Number(tailLengthIn);
        previousDiameterIn = rearDiameterIn;
      }
      emit('<BoatTail>');
      emit('<PartType>BoatTail</PartType>');
      emit(`<Length>${tailLengthIn}</Length>`);
      emit(`<Diameter>${fmt(foreR(bt, 0.012) * 2 * IN)}</Diameter>`);
      emit(`<RearDiameter>${rearDiameterIn}</RearDiameter>`);
      emit(`<Location>${fmt(writtenStation * IN)}</Location>`);
      emit('<Color>Black</Color>');
      finXml(bt); // RASAero boat tails carry fins too
      emit('</BoatTail>');
    }
  };

  const tubeXml = (node: ComponentNode, canSpan = 0) => {
    const len = axialLength(node) + canSpan;
    const lengthIn = fmt(len * IN);
    previousDiameterIn = fmt(nnum(node, 'outerRadius', 0.012) * 2 * IN);
    reopenedParts++;
    reopenedStationIn += Number(lengthIn);
    emit('<BodyTube>');
    emit('<PartType>BodyTube</PartType>');
    emit(`<Length>${lengthIn}</Length>`);
    emit(`<Diameter>${previousDiameterIn}</Diameter>`);
    lugXml(node);
    hardwareXml([node]);
    emit(`<Location>${fmt(locM * IN)}</Location>`);
    emit('<Color>Black</Color>');
    emit('<BoattailLength>0</BoattailLength>');
    emit('<BoattailRearDiameter>0</BoattailRearDiameter>');
    emit('<BoattailOffset>0</BoattailOffset>');
    emit('<Overhang>0</Overhang>');
    finXml(node, canSpan);
    protuberanceXml(node);
    emit('</BodyTube>');
    podXml(node, axialLength(node), locM, 'finCan');
    locM += len;
  };

  const transitionXml = (node: ComponentNode) => {
    if (String(node['shape'] ?? 'conical') !== 'conical') {
      throw new Error('RASAero transitions must be conical — change the shape or export as .ork/.rkt.');
    }
    const len = axialLength(node);
    const lengthIn = fmt(len * IN);
    const fore = foreR(node, 0.012);
    noteForeRadius(node, fore, previousDiameterIn);
    previousDiameterIn = fmt(aftR(node, 0.009) * 2 * IN);
    reopenedParts++;
    reopenedStationIn += Number(lengthIn);
    emit('<Transition>');
    emit('<PartType>Transition</PartType>');
    emit(`<Length>${lengthIn}</Length>`);
    emit(`<Diameter>${fmt(fore * 2 * IN)}</Diameter>`);
    emit(`<RearDiameter>${previousDiameterIn}</RearDiameter>`);
    emit(`<Location>${fmt(locM * IN)}</Location>`);
    emit('<Color>Black</Color>');
    finXml(node); // RASAero transitions/boat tails carry fins too
    emit('</Transition>');
    locM += len;
  };

  emit('<RASAeroDocument>');
  emit('<FileVersion>2</FileVersion>');
  emit('<RocketDesign>');

  // Sustainer chain (flat): cdx1ExternalChain's call — shared with
  // checkFormatLoss through cdx1WrittenParts.
  let pendingTail: { host: ComponentNode; station: number } | undefined;
  const flushTail = (throughStation = Infinity) => {
    if (pendingTail) podXml(pendingTail.host, axialLength(pendingTail.host), pendingTail.station, 'boatTail', throughStation);
    if (throughStation === Infinity) pendingTail = undefined;
  };
  for (let i = 0; i < sustainerChain.length; i++) {
    const node = sustainerChain[i]!;
    flushTail(node.type === 'transition' ? locM : Infinity);
    const stepped = steppedCans.get(node);
    if (stepped) {
      const { can, shoulder } = stepped;
      const hostStation = locM;
      const canLen = axialLength(can);
      tubeXml(node, canLen + (shoulder ? axialLength(shoulder) : 0));
      finCanXml(node, can, shoulder, reopenedStationIn, 0);
      podXml(node, axialLength(node), hostStation, 'boatTail');
      pendingTail = { host: can, station: locM - canLen };
      podXml(can, canLen, pendingTail.station, 'finCan');
      i += shoulder ? 2 : 1;
      continue;
    }
    if (node.type === 'bodytube') pendingTail = { host: node, station: locM };
    if (node.type === 'nosecone') noseXml(node);
    else if (node.type === 'bodytube') tubeXml(node);
    else transitionXml(node);
  }
  flushTail();

  // Boosters (each lower stage). A leading widening transition is the
  // shoulder into the stage above; a trailing narrowing one is the boat
  // tail — the same shapes our importer synthesizes, so this round-trips.
  for (let i = 1; i < stagesIn.length; i++) {
    const st = stagesIn[i]!;
    // How a refusal below names this stage: its own name, quoted, or — for a
    // stage saved without one — the number Motors & Configuration shows for it
    // (`Stage ${i + 1}`, the sustainer being Stage 1), with RASAero's own name
    // for it beside the number (batch 6: it said "stage 1", counting from the
    // sustainer as 0, for the stage the screen calls Stage 2). Quoting
    // `st.name` refused such a stage as stage "undefined" (audit 2026-09-30).
    const stageSaid = st.name?.trim() ? `“${noteField(st.name)}”` : `${i + 1}`;
    const rasaeroSaid = st.name?.trim() ? '' : ` (RASAero’s Booster ${i})`;
    // Which parts are the shoulder, boat tail and fin carrier is
    // cdx1BoosterParts' call — shared with checkFormatLoss.
    const { kids, tubes, shoulder, boattail, extraTrans, finParents } = cdx1BoosterParts(st, transitionEnds);
    kids.forEach(refuseTailCone);
    if (tubes.length === 0) {
      throw new Error(`Stage ${stageSaid}${rasaeroSaid} has no body tube — RASAero boosters need one.`);
    }
    const bodyLen = tubes.reduce((s, t) => s + axialLength(t), 0);
    if (extraTrans.length > 0) {
      throw new Error(`RASAero boosters support only a shoulder and a boat tail — stage ${stageSaid}${rasaeroSaid} has other transitions; export as .ork/.rkt.`);
    }
    // Never below zero, as the reader counts them: a negative length must not pull the next booster forward.
    const shoulderLen = shoulder ? Math.max(0, axialLength(shoulder)) : 0;
    const btLen = boattail ? Math.max(0, axialLength(boattail)) : 0;
    if (finParents.length > 1) {
      throw new Error(`RASAero allows ONE fin set per booster — stage ${stageSaid}${rasaeroSaid} has several; export as .ork/.rkt.`);
    }
    // A booster's fins sit on the booster BODY: RASAero measures their
    // <Location> from its bottom, and the importer puts them on the one body
    // tube it builds. A fin set on the shoulder or the boat tail has no such
    // location (audit 2026-09-22): written relative to that transition, a fin
    // on a boat tail re-opened on the body, moved aft by the boat tail's
    // length. Refused, never dropped — as desktop refuses it, though in other
    // words: it looks for fins on the booster's tubes alone
    // (BoosterDTO.getFinSetFromBodyTube), finds none, and throws
    // RASAeroExport.error16, "Body tube '…' in stage '…' must have a
    // TrapezoidFinSet", which RASAeroSaver adds to the save's errors and the
    // save fails. It does not lose them silently, as this comment used to say.
    const finParent = finParents[0];
    if (finParent && finParent.type !== 'bodytube') {
      const where = finParent === boattail ? 'boat tail' : finParent === shoulder ? 'shoulder' : finParent.type;
      throw new Error(`RASAero puts a booster's fins on its body tube — the fins on “${noteField(nameOr(finParent, where))}” `
        + `(stage ${stageSaid}'s ${where}${st.name?.trim() ? '' : ` — RASAero’s Booster ${i}`}) can't be exported there. Move them to the body tube, or export as .ork/.rkt.`);
    }
    // RASAero's booster body is every tube of the stage end to end, and its
    // fin <Location> counts from the bottom of all of them — so a fin set on
    // one tube also sits above the tubes aft of it. Desktop adds exactly this
    // (BoosterDTO.java:159-212, `finLocationOffset`); without it a fin on the
    // first of two tubes moved aft by the second tube's length.
    const aftOfFins = finParent
      ? kids.slice(kids.indexOf(finParent) + 1).filter((c) => c.type === 'bodytube')
        .reduce((s, t) => s + axialLength(t), 0)
      : 0;
    const shoulderIn = fmt(shoulderLen * IN);
    const tailLengthIn = fmt(btLen * IN);
    const tailRearIn = fmt(boattail ? aftR(boattail, 0) * 2 * IN : 0);
    const tubeDiameterIn = fmt(nnum(tubes[0]!, 'outerRadius', 0.012) * 2 * IN);
    const insideRadius = shoulder ? foreR(shoulder, 0.012) : nnum(tubes[0]!, 'outerRadius', 0.012);
    const insideDiameterIn = fmt(insideRadius * 2 * IN);
    const keepsTail = boattail && positive(tailLengthIn) && positive(tailRearIn);
    if (keepsTail) noteForeRadius(boattail, foreR(boattail, 0.012), tubeDiameterIn);
    else if (boattail) notes?.push(`“${noteField(nameOr(boattail, 'Boat tail'))}”: the saved booster boat tail needs positive length and rear diameter. Its geometry, drag and mass are omitted on reopening.${positive(tailLengthIn) ? ' Its length still advances the next station.' : ''} Check both dimensions or save .ork.`);
    if (shoulder && positive(shoulderIn) && !positive(insideDiameterIn)) {
      noteForeRadius(shoulder, insideRadius, previousDiameterIn ?? tubeDiameterIn);
    }
    previousDiameterIn = keepsTail ? tailRearIn : tubeDiameterIn;
    reopenedParts += 2 + Number(positive(shoulderIn)) + Number(Boolean(keepsTail));
    emit('<Booster>');
    emit('<PartType>Booster</PartType>');
    emit(`<Length>${fmt(bodyLen * IN)}</Length>`);
    emit(`<Diameter>${tubeDiameterIn}</Diameter>`);
    emit(`<InsideDiameter>${insideDiameterIn}</InsideDiameter>`);
    emit('<LaunchLugDiameter>0</LaunchLugDiameter>');
    emit('<LaunchLugLength>0</LaunchLugLength>');
    hardwareXml(tubes);
    // <Booster><Location> is the SHOULDER START, not the body start. The corpus
    // says so unambiguously — 2,4-D 70.875 with ShoulderLength 10, 38-54 38.5
    // with 4, 50k 48 with 4, Rockoon 26 with 10, and SS Wild Bash's second
    // booster 83 = 47 + shoulder 3 + length 33 — and so does desktop's writer
    // (BoosterDTO.java:116 takes `stage.getChild(0)`, which IS the shoulder,
    // and :218 writes its ABSOLUTE axial offset as the Location). We used
    // to add the shoulder length here, on the theory that the shoulder slid up
    // into the stage above; it does not, and the round trip walked the booster
    // one shoulder aft on every export→import.
    emit(`<Location>${fmt(locM * IN)}</Location>`);
    emit('<Color>Black</Color>');
    emit(`<ShoulderLength>${shoulderIn}</ShoulderLength>`);
    // DELIBERATELY STILL ZERO, and not the same field as the two nozzle tags
    // written further down. This one sits inside a <Booster> PART block; all
    // 26 occurrences across the corpus here are 0, and no RASAero
    // documentation in this repo says what it drives. A number here would be
    // a guess about its meaning.
    emit('<NozzleExitDiameter>0</NozzleExitDiameter>');
    emit(`<BoattailLength>${tailLengthIn}</BoattailLength>`);
    emit(`<BoattailRearDiameter>${tailRearIn}</BoattailRearDiameter>`);
    finXml(finParent ?? tubes[0]!, aftOfFins);
    emit('</Booster>');
    locM += shoulderLen + bodyLen + btLen;
  }

  const { surface, note: surfaceNote, hasCustom } = cdx1SurfaceFinish(tree);
  if (surfaceNote) notes?.push(surfaceNote);
  if (hasCustom) notes?.push(`Custom surface roughness is saved as a single RASAero surface preset for the whole rocket (${surface}). Save as .ork to keep per-part values.`);
  emit(`<Surface>${surface}</Surface>`);
  emit('<CP>0</CP>'); // RASAero's own field. <CD> stood here up to v0.271, as in desktop OR 24.12, and the reader tells those files by it.
  emit('<ModifiedBarrowman>False</ModifiedBarrowman>');
  emit('<Turbulence>False</Turbulence>');
  // THE NOZZLE EXIT DIAMETER, which this exporter used to write as six zeros.
  // The format keeps it in two places and we read BOTH on import (see the
  // NOZZLE EXIT DIAMETER note on importCdx1); writing 0 threw the number away
  // on every export, and with it RASAero's own base-drag and pressure-thrust
  // terms. Inches, like every other length in this format.
  emit(`<SustainerNozzle>${stageNozzleIn(0)}</SustainerNozzle>`);
  emit(`<Booster1Nozzle>${stageEngines[1] ? stageNozzleIn(1) : '0'}</Booster1Nozzle>`);
  emit(`<Booster2Nozzle>${stageEngines[2] ? stageNozzleIn(2) : '0'}</Booster2Nozzle>`);
  emit(`<UseBooster1>${stagesIn.length >= 2 ? 'True' : 'False'}</UseBooster1>`);
  emit(`<UseBooster2>${stagesIn.length === 3 ? 'True' : 'False'}</UseBooster2>`);
  const comment = cleanDesignProvenance(tree.provenance)?.comment;
  const title = name.trim().split(/\r\n?|\n/)[0]!.trim();
  const commentTitle = comment?.trim().split(/\r\n?|\n/)[0]?.trim();
  // Comments is the only name field. Preserve the original comment text,
  // which may have come from a format where its first line was never a title.
  const comments = comment && title && commentTitle !== title ? `${title}\n${comment}` : comment ?? name;
  emit(`<Comments>${esc(comments)}</Comments>`);
  const reopenedTitle = title || commentTitle;
  if (!reopenedTitle) {
    notes?.push('With no rocket name in Comments, this design reopens under the filename.');
  } else if (GENERIC_ROCKET_NAMES.has(reopenedTitle.toLowerCase())) {
    notes?.push(`“${noteField(reopenedTitle)}” is a generic rocket name. The design reopens under the filename if it differs.`);
  }
  emit('</RocketDesign>');

  // Launch site back to RASAero units (feet / °F / in-Hg / mph). Pressure 0 is
  // RASAero's own "unset" (it reads back blank, the site's standard pressure).
  // Temperature has no unset, so it states the temperature the flight FLIES —
  // padAir: a typed one, else the standard one at the site altitude (audit
  // 2026-09-22). A blank used to be written as 59 °F, sea level's, whatever the
  // site: at 2,682 m that re-opened 17.4 °C too warm, 0.8824 kg/m³ against the
  // 0.9393 flown. 59 °F is still what a sea-level site writes.
  const air = padAir(launch ?? {});
  if (air.temperatureFromSite) {
    notes?.push('Temperature is blank. The .CDX1 saves the temperature for the current site as a fixed value. After reopening, clear Temperature to let it follow Site altitude again.');
  }
  let altitudeFt = fmt(air.altitudeM * FT);
  const pressureHPa = air.pressurePa / 100;
  // A rounded altitude can move a sea-level equivalent off a closed band edge.
  if (!air.pressureFromSite
    && pressureInRange(cdx1SeaLevelPressureHPa(pressureHPa, air.altitudeM), CDX1_NORMAL_ALTIMETER_HPA) !== null
    && pressureInRange(cdx1SeaLevelPressureHPa(pressureHPa, Number(altitudeFt) / FT), CDX1_NORMAL_ALTIMETER_HPA) === null) {
    altitudeFt = String(air.altitudeM * FT);
  }
  emit('<LaunchSite>');
  emit(`<Altitude>${altitudeFt}</Altitude>`);
  emit(`<Pressure>${air.pressureFromSite
    ? '0' : cdx1PressureText(pressureHPa, Number(altitudeFt) / FT, units, notes)}</Pressure>`);
  emit(`<RodAngle>${fmt(launch?.launchRodAngleDeg ?? 0)}</RodAngle>`);
  emit(`<RodLength>${launch?.launchRodLengthM != null ? fmt(launch.launchRodLengthM * FT) : '10'}</RodLength>`);
  emit(`<Temperature>${fmt((air.temperatureK - 273.15) * 9 / 5 + 32)}</Temperature>`);
  const windMph = (launch?.windAverage ?? 0) * MPH;
  emit(`<WindSpeed>${fmt(cdx1Tailwind({ launchRodAngleDeg: 0, ...launch }) ? -windMph : windMph)}</WindSpeed>`);
  emit('</LaunchSite>');

  // Recovery: cdx1RecoverySlots, shared with checkFormatLoss — the first two
  // parachutes anywhere in the design, in deploy order.
  const recovery = cdx1RecoverySlots(tree);
  if (recovery[1]?.groundTrigger) {
    notes?.push('RASAero cannot express two apogee recovery devices. The app reopens both at apogee, but Altitude2 is written as “0” ft, so RASAero itself and desktop OR use an Altitude event at 0 ft for slot 2; that device may not open before landing. Save .ork to keep both deployments across tools.');
  }
  // Recovery children are grouped BY FIELD (Altitude1, Altitude2, DeviceType1,
  // …) — the order RASAero itself writes. Our old per-slot interleaving
  // matched neither RASAero's files nor the desktop exporter.
  const slotVals = ([1, 2] as const).map((slot) => {
    const c = recovery[slot - 1]?.chute;
    const evType = recovery[slot - 1]?.eventType ?? 'None';
    const vent = c ? ventLimit(c) : null;
    const hole = c ? nnum(c, 'spillHoleDiameter', 0) : 0;
    const ventFactor = vent && hole > 0 ? 1 - (Math.min(hole, vent.maxHole) / vent.diameter) ** 2 : 1;
    const cdText = fmt(c ? kernelRecoveryCd(c) * ventFactor : 0);
    if (c && evType !== 'None' && cdText === '0') {
      notes?.push(`${noteField(nameOr(c, 'Parachute'))}: RASAero writes this drag coefficient as an explicit Cd of 0 after vent adjustment and rounding; it reopens in the app as automatic Cd 0.8, adding parachute drag. Save .ork to keep the intended Cd.`);
    }
    return {
      altitude: fmt(c && evType === 'Altitude' ? nnum(c, 'deployAltitude', KERNEL_DEPLOY_ALTITUDE_M) * FT : 0),
      deviceType: c ? 'Parachute' : 'None',
      event: c && evType !== 'None' ? 'True' : 'False',
      size: fmt(c ? nnum(c, 'diameter', KERNEL_CHUTE_DIAMETER_M) * IN : 0),
      eventType: c ? evType : 'None',
      cd: cdText,
    };
  });
  reopenedParts += slotVals.filter(slot => slot.event === 'True').length;
  emit('<Recovery>');
  for (const slot of [1, 2] as const) emit(`<Altitude${slot}>${slotVals[slot - 1]!.altitude}</Altitude${slot}>`);
  for (const slot of [1, 2] as const) emit(`<DeviceType${slot}>${slotVals[slot - 1]!.deviceType}</DeviceType${slot}>`);
  for (const slot of [1, 2] as const) emit(`<Event${slot}>${slotVals[slot - 1]!.event}</Event${slot}>`);
  for (const slot of [1, 2] as const) emit(`<Size${slot}>${slotVals[slot - 1]!.size}</Size${slot}>`);
  for (const slot of [1, 2] as const) emit(`<EventType${slot}>${slotVals[slot - 1]!.eventType}</EventType${slot}>`);
  for (const slot of [1, 2] as const) emit(`<CD${slot}>${slotVals[slot - 1]!.cd}</CD${slot}>`);
  emit('</Recovery>');
  // Mach-Alt conditions table. RASAero's own row text is 'mach, altitude_ft'
  // (one <Item> each, its editor repeating the block per grid page — we write
  // each row once, which our importer reads back identically). No table ⇒ the
  // empty element, which is what RASAero writes for "unset".
  if (machAlt && machAlt.length > 0) {
    emit('<MachAlt>');
    // Mach is the reader's deduplication key. Preserve the full key on save.
    for (const [mach, altM] of machAlt) emit(`<Item>${mach}, ${fmt(altM * FT)}</Item>`);
    emit('</MachAlt>');
  } else {
    emit('<MachAlt></MachAlt>');
  }

  // Simulation block: RASAero's loader (GetSimulations) dereferences EVERY
  // one of these nodes without null checks — its own files always carry all
  // 21 numeric/boolean children, even for a motorless single-stage design.
  // Our old 5-element "minimal" block crashed it with a NullReferenceException.
  // Omit unused *Engine elements. Write each engine immediately before its
  // LaunchWt, as in RASAero's files and the desktop SimulationDTO.
  // The per-stage weight/CG cells are CUMULATIVE: each is the vehicle from the
  // nose down to and including that stage, at that stage's ignition — not the
  // stage on its own. Desktop parity (24.12 SimulationDTO, constructor cases
  // 0/1/2): SustainerLaunchWt = structure(stage 0) + the sustainer motor;
  // Booster1LaunchWt = structure(stages 0-1) + BOTH motors; Booster2LaunchWt =
  // the whole stack + all three. Its importer inverts exactly that
  // (SimulationHandler.applyBooster1MassOverride subtracts the booster motor
  // AND SustainerLaunchWt). A RASAero-written two-stage file agrees:
  // __fixtures__/Complex.Two-Stage.CDX1 carries sustainer 4.06 lb / CG
  // 35.96 in against booster1 5.64 lb / CG 43.06 in — heavier and further aft.
  //
  // Each prefix is measured by the kernel with its loaded motors. Inner parts
  // and individual overrides survive in these stage totals, not as editable parts.
  // Zero still means unstated, for callers without measured figures and unused slots.
  if (!dryRun && stagesIn.length > 1 && (launchMassKg !== undefined || launchCgM !== undefined)
      && (!launchStages || launchStages.length !== stagesIn.length)) {
    throw new Error('RASAero staged saves need the loaded weight and CG of every stage stack.');
  }
  const stackCg = (i: number): string => fmt((figure(i)?.cg ?? 0) * IN);
  emit('<SimulationList>');
  emit('<Simulation>');
  const engineText = (engine: string) => esc(engine).replace(/\r/g, '&#13;');
  if (stageEngines[0]) emit(`<SustainerEngine>${engineText(stageEngines[0])}</SustainerEngine>`);
  emit(`<SustainerLaunchWt>${stackWt(0)}</SustainerLaunchWt>`);
  emit(`<SustainerNozzleDiameter>${stageNozzleIn(0)}</SustainerNozzleDiameter>`);
  emit(`<SustainerCG>${stackCg(0)}</SustainerCG>`);
  emit(`<SustainerIgnitionDelay>${fmt(ignitionAfterSeparation[0] ?? 0)}</SustainerIgnitionDelay>`);
  if (stageEngines[1]) emit(`<Booster1Engine>${engineText(stageEngines[1])}</Booster1Engine>`);
  emit(`<Booster1LaunchWt>${stackWt(1)}</Booster1LaunchWt>`);
  emit(`<Booster1SeparationDelay>${fmt(separations[1]?.seconds ?? 0)}</Booster1SeparationDelay>`);
  emit(`<Booster1IgnitionDelay>${fmt(ignitionAfterSeparation[1] ?? 0)}</Booster1IgnitionDelay>`);
  emit(`<Booster1CG>${stackCg(1)}</Booster1CG>`);
  // A simulation's nozzle is zero when its booster is excluded. The design retains the staged geometry.
  emit(`<Booster1NozzleDiameter>${stageEngines[1] ? stageNozzleIn(1) : '0'}</Booster1NozzleDiameter>`);
  emit(`<IncludeBooster1>${stageEngines[1] ? 'True' : 'False'}</IncludeBooster1>`);
  if (stageEngines[2]) emit(`<Booster2Engine>${engineText(stageEngines[2])}</Booster2Engine>`);
  emit(`<Booster2LaunchWt>${stackWt(2)}</Booster2LaunchWt>`);
  emit(`<Booster2Delay>${fmt(separations[2]?.seconds ?? 0)}</Booster2Delay>`);
  emit(`<Booster2CG>${stackCg(2)}</Booster2CG>`);
  emit(`<Booster2NozzleDiameter>${stageEngines[2] ? stageNozzleIn(2) : '0'}</Booster2NozzleDiameter>`);
  emit(`<IncludeBooster2>${stageEngines[2] ? 'True' : 'False'}</IncludeBooster2>`);
  emit('<FlightTime>0</FlightTime>');
  emit('<TimetoApogee>0</TimetoApogee>');
  emit('<MaxAltitude>0</MaxAltitude>');
  emit('<MaxVelocity>0</MaxVelocity>');
  emit('<OptimumWt>0</OptimumWt>');
  emit('<OptimumMaxAlt>0</OptimumMaxAlt>');
  emit('</Simulation>');
  emit('</SimulationList>');
  emit('</RASAeroDocument>');
  const noteHardware = (nodes: ComponentNode[]): void => {
    for (const node of nodes) {
      if ((node['rasaeroHardware'] === 'railguide' || node['rasaeroHardware'] === 'launchshoe') && !writtenHardware.has(node)) {
        notes?.push(`“${noteField(nameOr(node, 'RASAero hardware'))}”: its rail-guide or launch-shoe fields are not kept. Its drag settings, pair count, dimensions after rounding, or supported tube's single guide-pair slot cannot be represented there; only grouped protuberance frontal area on a regular sustainer body tube can be saved, subject to rounding and two plate-angle slots. Other locations lose any nonzero drag it has. Save .ork to keep the part and check predicted apogee before flying the exported file.`);
      }
      noteHardware(node.children ?? []);
    }
  };
  noteHardware(tree.components);
  if (notes && reopenedParts > MAX_DESIGN_PARTS) {
    cautionNote(notes, 'I03.part-limit', `This .CDX1 would import as ${reopenedParts.toLocaleString('en-US')} parts. The app cannot reopen it because its limit is ${MAX_DESIGN_PARTS.toLocaleString('en-US')} parts. Reduce the part count before saving a copy to reopen in the app.`);
  }
  return dryRun ? '' : lines.join('\n');
}
