import { DEFAULT_SAFETY_LIMITS, effectiveSafetyLimits, normalizeSafetyLimits, type SafetyLimits } from './safetyLimits.js';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { G0, ISA_SEA_LEVEL } from '@online-openrocket/engine';
// The ONE manufacturer alias table, shared with the preset pipeline, so two
// spellings of one company cannot each claim a slot in a list whose whole job
// is to be spread ACROSS companies.
import { mfrKey } from '../../scripts/manufacturers.mjs';
import type { LaunchConditions } from './launchConditions.js';
import { mountBore } from '../tree/scaleRocket.js';
import { absoluteStations, axialLength, positionOf, startFromPosition, type AbsoluteStation } from '../tree/position.js';
import { profileRadius } from '../tree/shapeProfile.js';
import { noseEnds } from '../tree/tailCone.js';
import { CANOPY_DIAMETER_FALLBACK, ventLimit } from '../tree/canopyVent.js';
import { num as nnum, numOrNull } from '../tree/nodeNum.js';
import { kernelNum } from '../tree/kernelDefaults.js';
import { flownDeployEvent } from '../tree/deployEvent.js';
import {
  findParent, isSeparatingParallelStage, kernelStageIdByNode, KERNEL_DEFAULT_CD, mountMotorCount, nameOr, stageIndexOf, suppressingAncestor,
} from '../tree/treeModel.js';
import { padAir, R_AIR, type AtmosphereModel } from './atmosphere.js';
import type { Preset } from './presets.js';
import type { RecoveryMass } from './recoveryMass.js';
import { sustainerScope } from './recoveryMass.js';
import { recoveryDeploymentGroups, type DeploymentReport } from './simReport.js';
import { effectiveDeploymentDelay, sameDeployment } from './deployOverrideNote.js';
import { recoveryAssembly } from './flightAdvisories.js';
import { noteField } from './noteField.js';
import { hasAssumedMotorBore } from './assumedBore.js';
import { MAX_DIMENSION_M } from '../tree/schema.js';

/**
 * RECOVERY SIZING — the answer, not the arithmetic.
 *
 * `recoveryMass.ts` works out WHAT comes down; this works out what to hang it
 * under. The owner's ruling (2026-09-04) is that both halves get said, in this
 * order:
 *
 *   1. the SIZE — "you need about 65 inches at Cd 2.2" — which is the answer
 *      for someone sewing their own canopy or shopping outside the catalogue,
 *      and is meaningless without the Cd it was computed at, so the Cd is
 *      always named; and
 *   2. real CATALOGUE PARTS that hit it, each with the descent rate it would
 *      actually give this rocket.
 *
 * Bands, also his (all quoted in ft/s, stored here in SI):
 *
 *   main    15-20 ft/s      drogue   50-75 ft/s
 *
 * Everything below is `sqrt`-law arithmetic on one equation,
 *
 *   v = sqrt( 2 m g / (rho . Cd . A) ),   A = pi D^2 / 4
 *
 * so the three inputs that decide whether the answer is right are m (which
 * `recoveryMass` owns), rho (which the launch SITE owns, not sea level) and
 * the effective Cd.A (which the spill hole owns). Each is handled below and
 * each is a place this feature could quietly be wrong by several percent.
 */

/** Feet per second in m/s. The bands are stated in ft/s; the code is SI. */
const FT_S = 0.3048;

// R_AIR (the kernel's `AtmosphericConditions.R`, 287.053) used to be declared
// here as well as in atmosphere.ts, and so did the ISA lapse rate. R_AIR is
// imported from there now (2026-09-08, from review): two constants for one
// physical quantity is how a number starts disagreeing with itself across
// screens. The lapse rate is not needed here at all any more — the pad's
// temperature comes whole from `padAir` (audit 2026-09-22).

/**
 * A recovery band: the descent-rate window this panel searches the catalogue
 * over, plus the single rate the SIZE line is computed at.
 *
 * The targets are not the arithmetic midpoints, and both have a reason:
 *
 *  - MAIN 18 ft/s sits toward the FAST end of 15-20, because every ft/s slower
 *    is bought with canopy: at Cd 2.2 and 8.786 kg, 15 ft/s asks for 78 in
 *    where 18 ft/s asks for 65 in — a canopy a third larger in area, heavier,
 *    and drifting proportionally further downwind. It is still clear of
 *    `DEFAULT_SAFETY_LIMITS.maxLandingRate`, which is the rate the flight report checks.
 *  - DROGUE 60 ft/s is the middle of 50-70, NOT of 50-75. 70 ft/s is
 *    `DEFAULT_SAFETY_LIMITS.maxDrogueDescentRate`, the top of the PREFERRED drogue rate: above
 *    it this app's own launch report writes a CAUTION ("above the preferred
 *    70 ft/s, in the caution band up to 90 ft/s"), and above 90 a warning —
 *    the three tiers of `SAFETY`, one vocabulary on both surfaces (audit
 *    2026-09-22). Sizing at the raw 62.5 ft/s midpoint would put the app's
 *    recommendation within 8 ft/s of the app's own caution; sizing at 60
 *    cannot.
 */
export interface Band {
  /** Slow edge of the searched window (m/s). */
  min: number;
  /** Fast edge of the searched window (m/s). */
  max: number;
  /** The rate the SIZE line is computed at (m/s). */
  target: number;
  /**
   * The top of the PREFERRED tier (m/s): above it the app's own flight report
   * writes a caution. Null when the band's own `max` is already the report's
   * limit. Candidates above it are ordered last and MARKED — never silently
   * dropped and never silently recommended.
   */
  warnAbove: number | null;
  /**
   * The top of the CAUTION tier (m/s): above it the report's caution becomes
   * a warning. Null alongside a null `warnAbove`. The panel quotes it so a
   * marked candidate says which tier it is in, in the report's own words.
   */
  cautionTo: number | null;
}

/**
 * Main: 15-20 ft/s. The fast edge is `DEFAULT_SAFETY_LIMITS.maxLandingRate` itself rather
 * than a fresh `20 * FT_S` literal — the constant is 6.1 m/s against 6.096,
 * 4 mm/s apart, and one definition of "too fast to land" is worth more than
 * that rounding: what this panel offers and what the launch report complains
 * about are then the same threshold, on the same rocket.
 *
 * The sliver is real but, on the owner's 8.786 kg at sea level, EMPTY: every
 * candidate is weighed with its own mass (`bandAdvice`), and weighed that way
 * no catalogue canopy lands between 20.000 and 20.013 ft/s, so this code finds
 * exactly the 33 mains he counted at a literal 20 ft/s. Admitting a canopy in
 * it would be the point rather than the price: the app's own report would not
 * complain about a rocket landing at 6.098 m/s either.
 *
 * This note used to say the sliver held one canopy — Fruity Chutes CFC-072-N,
 * 20.008 ft/s — and that it made the count 34. That was a rate taken WITHOUT
 * the canopy's own 482 g, which lands it at 20.55 ft/s; the 34 was the
 * empty-slot defect in `recoverySizing` rating every candidate without its own
 * mass, blamed on the sliver (audit 2026-09-22).
 */
export const MAIN_BAND: Band = {
  min: 15 * FT_S,
  max: DEFAULT_SAFETY_LIMITS.maxLandingRate,
  target: 18 * FT_S,
  warnAbove: null,
  cautionTo: null,
};

/**
 * Drogue: 50-75 ft/s, with the top of the app's own preferred 70 ft/s marked.
 * The window's 75 ft/s edge sits inside the report's 70-90 caution tier, so a
 * marked drogue is always a caution, never a warning.
 */
export const DROGUE_BAND: Band = {
  min: 50 * FT_S,
  max: 75 * FT_S,
  target: 60 * FT_S,
  warnAbove: DEFAULT_SAFETY_LIMITS.maxDrogueDescentRate,
  cautionTo: DEFAULT_SAFETY_LIMITS.warnDrogueDescentRate,
};

/**
 * The Cd the kernel gives a canopy that states none — the same constant
 * engineTree flies (tree/treeModel.ts KERNEL_DEFAULT_CD), not a copy of it, so
 * the size line and the flown Cd cannot drift apart.
 */
export const DEFAULT_CANOPY_CD = KERNEL_DEFAULT_CD;

/** How many candidates a band lists, and how many one manufacturer may own. */
const LIST_LIMIT = 5;
const PER_MANUFACTURER_LIMIT = 2;

// ---------------------------------------------------------------- atmosphere

/**
 * Air density at the LAUNCH SITE (kg/m^3).
 *
 * Descent happens at the field, not at sea level, and the error is not small:
 * rho falls 13.8 % by 5,000 ft (1.2250 -> 1.0555 kg/m^3), and v goes as
 * 1/sqrt(rho), so the same canopy lands 7.7 % faster there. A main sized at
 * sea level for 18 ft/s touches down at 19.4 ft/s in Colorado — still inside
 * the band, but a 20 ft/s sea-level choice is outside it, and the app would
 * have said it was fine.
 *
 * It is `p / (R.T)` of the pad temperature and pressure `padAir` returns —
 * the SAME two numbers `kernelSimOptions` hands the kernel, whose
 * `ExtendedISAModel(launchAltitude, T, p)` reads exactly them at the pad. So a
 * blank field is the ISA value for the SITE here as it is in the flight, and a
 * canopy is sized in the air it will come down through.
 *
 * It did not use to be. This function mirrored the kernel's own branch at
 * `OrkEngine.java:919-926` — a blank field beside a typed one filled with the
 * STANDARD SEA-LEVEL value — and kept doing so after v0.122 stopped the
 * flight doing it (audit 2026-09-22). That is the unsafe direction: at
 * 2,682 m and 30 °C with the pressure blank it sized on 1.1644 kg/m^3 while
 * the flight flew 0.8388, so the Wildman's size line at Cd 2.2 read 66.4 in
 * where 78.2 in hits the 18 ft/s target, and every canopy listed landed
 * 17.8 % faster than its listed rate (sqrt of the density ratio).
 *
 * With both fields blank the kernel interpolates its own ISA on a 500 m grid
 * (`InterpolatingAtmosphericModel.DELTA`); `padAir` evaluates the same profile
 * analytically. The two differ by at most 0.059 % in density anywhere in the
 * site-altitude field's 0-10,000 m range (measured, worst case at 9,754 m,
 * mid-cell), which is 0.029 % on a descent rate — far below the spread between
 * two manufacturers' published Cd for the same canopy shape.
 */
export function siteAirDensity(
  launch: Pick<LaunchConditions, 'launchAltitudeM' | 'temperatureC' | 'pressureHPa'>,
  model?: AtmosphereModel,
): number {
  // `padAir` never returns a non-positive temperature or pressure: a typed one
  // is inside the panel's envelope (-60 °C, 300 hPa at the bottom) and a blank
  // one is ISA at an altitude clamped to 0-10,000 m, so there is no fallback
  // branch left to take.
  const { temperatureK, pressurePa } = padAir(launch, model);
  return pressurePa / (R_AIR * temperatureK);
}

/** ISA sea-level density (kg/m^3), 1.225 — the figure the elevation clause compares against. */
export const SEA_LEVEL_DENSITY = ISA_SEA_LEVEL.pressurePa / (R_AIR * ISA_SEA_LEVEL.temperatureK);

// ------------------------------------------------------------------- physics

/**
 * Effective drag area Cd.A of a catalogue canopy (m^2).
 *
 * THE SPILL HOLE IS NOT OPTIONAL. A manufacturer's Cd is referenced to the
 * canopy area MINUS the vent; ours is referenced to the nominal diameter and
 * scaled by 1 - (d/D)^2, which is algebraically the same area. Taking the Cd
 * and dropping the hole reads ~2 % optimistic on every vented canopy — 68 of
 * the 256 usable rows — and the app would be recommending a canopy on numbers
 * its own simulation would not reproduce. Standing ruling, 2026-09-03.
 *
 * This is the SAME arithmetic as `presets.ts:presetPatch` (which writes both
 * fields onto the node) followed by `treeModel.ts:engineTree` (which folds the
 * hole into the flown Cd), including engineTree's `min(hole, 0.95 D)` clamp —
 * so a candidate's predicted rate here and the rate the same part gives after
 * you apply it in the picker and press Launch are one number, not two.
 *
 * Returns null for a row with no usable Cd: 217 of the 473 catalogue
 * parachutes carry none, and a canopy sized on the kernel's 0.8 default when
 * the real part is a Cd 2.2 elliptical would be recommended 1.66x too small.
 */
export function canopyCdA(p: Preset): number | null {
  // Through nodeNum (audit row 522): an absent or non-finite diameter or Cd
  // reads as NaN, which the `> 0` bail refuses — +Infinity used to pass it and
  // return an infinite drag area — and a non-finite hole is no hole.
  const d = nnum(p, 'diameter', NaN);
  const cd = nnum(p, 'dragCoefficient', NaN);
  if (!(d > 0) || d > MAX_DIMENSION_M || !(cd > 0)) return null;
  const hole = Math.min(Math.max(0, nnum(p, 'spillHoleDiameter', 0)), d * 0.95);
  const area = cd * (1 - (hole / d) ** 2) * Math.PI * d * d / 4;
  return Number.isFinite(area) ? area : null;
}

/** Terminal descent rate (m/s) for a mass under a given Cd.A at a given density. */
export function descentRate(massKg: number, cdA: number, rho: number): number {
  if (!(massKg > 0) || !(cdA > 0) || !(rho > 0)) return NaN;
  return Math.sqrt((2 * massKg * G0) / (rho * cdA));
}

/**
 * The canopy diameter (m) that descends at `rate` — the SIZE line.
 *
 * `G0` rather than the kernel's WGS84 latitude-dependent gravity: at the
 * default 28.61 deg launch latitude WGS84 gives 9.7893 m/s^2, 0.18 % below
 * standard, which is 0.09 % on a rate and 0.09 % on a diameter — 0.06 in on a
 * 65 in main. Using standard g keeps the size line reproducible by hand, which
 * is what a number someone cuts fabric to has to be.
 */
export function diameterForRate(massKg: number, cd: number, rho: number, rate: number): number {
  if (!(massKg > 0) || !(cd > 0) || !(rho > 0) || !(rate > 0)) return NaN;
  return Math.sqrt((8 * massKg * G0) / (Math.PI * rho * cd * rate * rate));
}

// ------------------------------------------------------- the design's chutes

/** Which slot a recovery device fills. */
export type DeviceRole = 'main' | 'drogue';

/**
 * The design's current parachutes, split into the slot each one fills.
 *
 * Use the last opening group from a matching flight when its devices can be
 * identified. Without those observations:
 *  - the lowest descending altitude trigger estimates the main;
 *  - with none set that way, the LARGEST canopy is the main, because in a
 *    single-deploy rocket the apogee chute IS the landing device and calling it
 *    a drogue would size the whole rocket against the wrong band;
 *  - the largest canopy on a different deployment tuple is the drogue;
 *    co-deployed landing canopies remain mains.
 *
 * Streamers are deliberately not classified. A streamer's published Cd is
 * referenced to strip area, not to a diameter, so it cannot be substituted for
 * a canopy in the one-exact-substitution arithmetic below without silently
 * mixing two reference areas.
 *
 * `scope` limits the walk to the stages that come down together. Without it a
 * two-stage design let a BOOSTER's canopy be chosen as the sustainer's drogue
 * — and then have its mass substituted out of the sustainer's recovery weight
 * — because the walk was over the whole tree and the largest remaining chute
 * anywhere won. It defaults to the whole tree, so every single-stage design
 * (which is almost all of them) is unaffected.
 *
 * The walk also STOPS at a strap-on that separates (`isSeparatingParallelStage`,
 * audit 2026-09-22): it lives inside the core stage's subtree, so a scope of
 * stage nodes reaches it, but it leaves and comes down under its own canopy —
 * its chute is not the core's. Latent while the recovery weight refuses such a
 * design; one on Never stays bolted on, so its chute is walked like a pod's.
 */
export function classifyRecoveryDevices(
  tree: RocketTree,
  scope?: readonly ComponentNode[],
  apogeeM?: number,
  deployments?: RecoverySizingInput['deployments'],
): {
  main: ComponentNode | null;
  drogue: ComponentNode | null;
  coDeployedMains?: ComponentNode[];
  coDeployedDrogues?: ComponentNode[];
  earlierCanopies?: ComponentNode[];
  earlierUncountedMainCanopies?: ComponentNode[];
  earlierUncountedDrogueCanopies?: ComponentNode[];
  uncertainCanopies?: ComponentNode[];
  unconfirmedAltitudeCanopies?: ComponentNode[];
  missedOpenings?: string[];
  recordedOrder?: true;
  provisionalOrder?: true;
  streamerOnly?: true;
} {
  const chutes: ComponentNode[] = [];
  let streamers = false;
  const walk = (ns: readonly ComponentNode[] | undefined): void => {
    for (const n of ns ?? []) {
      if (isSeparatingParallelStage(n)) continue;
      if (n.type === 'parachute' && flownDeployEvent(n['deployEvent']) !== 'never') chutes.push(n);
      if (n.type === 'streamer' && flownDeployEvent(n['deployEvent']) !== 'never') streamers = true;
      walk(n.children);
    }
  };
  walk(scope ?? tree.components);
  if (streamers && chutes.length === 0) return { main: null, drogue: null, streamerOnly: true };

  // Ranked at the diameter the kernel FLIES: a chute stating none — or a NaN
  // or infinite one — flies at 0.3 m (ComponentFactory's dbl(node, "diameter",
  // 0.3); JSON sends a non-finite number as null), the same fallback the size
  // line's vent reads through ventLimit. Ranked at 0 it lost to any smaller
  // canopy deploying on the same kind of event, and the Main and Drogue lines
  // described each other's chute (the v0.141 claim check's C12). A diameter
  // stated as 0 or less is a real number and stays one.
  const dia = (n: ComponentNode): number => nnum(n, 'diameter', CANOPY_DIAMETER_FALLBACK);
  const biggest = (list: ComponentNode[]): ComponentNode | null =>
    list.reduce<ComponentNode | null>((best, n) => (best === null || dia(n) > dia(best) ? n : best), null);

  // Reuse the report's grouping and ground-hit exclusion for this branch.
  // Older reports with names alone cannot establish which component opened.
  const knownOpenings = deployments?.every(d => typeof d.sourceId === 'string' && typeof d.isLanding === 'boolean');
  const openedIds = new Set(knownOpenings ? deployments?.map(d => d.sourceId) : []);
  const missed = knownOpenings
    ? chutes.filter(n => n.id !== undefined && !openedIds.has(n.id)).map(n => noteField(nameOr(n, 'Parachute')))
    : [];
  const openingEvidence = missed.length ? { missedOpenings: missed } : {};
  if (deployments?.length && knownOpenings) {
    const landingIds = new Set(deployments.filter(d => d.isLanding).map(d => d.sourceId));
    const earlierIds = new Set(deployments.filter(d => !d.isLanding).map(d => d.sourceId));
    const landing = chutes.filter(n => landingIds.has(n.id));
    const main = biggest(landing);
    if (main) {
      const coDeployedMains = landing.filter(n => n !== main);
      const earlierCanopies = chutes.filter(n => earlierIds.has(n.id) && !landingIds.has(n.id));
      const drogue = biggest(earlierCanopies);
      const recorded = deployments.flatMap(d => d.time !== undefined && Number.isFinite(d.time) ? [{ ...d, time: d.time }] : [])
        .sort((a, b) => a.time - b.time);
      const { groupOf } = recoveryDeploymentGroups(recorded);
      const drogueGroup = groupOf[recorded.findIndex(d => d.sourceId === drogue?.id && !d.isLanding)];
      const companionIds = new Set(recorded.filter((d, i) => !d.isLanding && groupOf[i] === drogueGroup).map(d => d.sourceId));
      const coDeployedDrogues = earlierCanopies.filter(n => n !== drogue && companionIds.has(n.id));
      return { main, drogue, recordedOrder: true, ...openingEvidence,
        ...(coDeployedMains.length ? { coDeployedMains } : {}),
        ...(coDeployedDrogues.length ? { coDeployedDrogues } : {}),
        ...(earlierCanopies.length ? { earlierCanopies } : {}) };
    }
    if (landingIds.size > 0) return { main: null, drogue: null, recordedOrder: true, ...openingEvidence };
  }
  if (chutes.length === 0) return { main: null, drogue: null };

  const setting = (n: ComponentNode) => ({ deployEvent: String(n['deployEvent'] ?? 'ejection'),
    deployAltitude: nnum(n, 'deployAltitude', 200), deployDelay: nnum(n, 'deployDelay', 0) });
  // Descending altitude triggers are reached highest first. Size the last
  // group for landing and keep the largest-canopy tie break at one altitude.
  const atAltitude = chutes.filter(n => flownDeployEvent(n['deployEvent']) === 'altitude');
  const lowest = atAltitude.reduce((alt, n) => Math.min(alt, setting(n).deployAltitude), Infinity);
  const main = biggest(atAltitude.length ? atAltitude.filter(n => setting(n).deployAltitude === lowest) : chutes);
  const stageOf = kernelStageIdByNode(tree);
  // Ejection follows the nearest assembly, including pod sets; other
  // stage-relative triggers follow the kernel stage.
  const sharesSource = (n: ComponentNode, reference: ComponentNode): boolean => {
    const event = flownDeployEvent(reference['deployEvent']);
    return ['apogee', 'altitude', 'launch'].includes(event) || (event === 'ejection'
        ? recoveryAssembly(tree, n.id ?? '')[0] === recoveryAssembly(tree, reference.id ?? '')[0]
        : stageOf.get(n.id ?? '') === stageOf.get(reference.id ?? ''));
  };
  const coDeploys = (n: ComponentNode, reference: ComponentNode): boolean =>
    n !== reference && sameDeployment(setting(n), setting(reference)) && sharesSource(n, reference);
  const shorterDelayOnSameTrigger = (n: ComponentNode, reference: ComponentNode): boolean => {
    const own = setting(n), other = setting(reference);
    return effectiveDeploymentDelay(other.deployDelay) - effectiveDeploymentDelay(own.deployDelay) > 1e-9
      && sameDeployment({ ...own, deployDelay: other.deployDelay }, other) && sharesSource(n, reference);
  };
  const coDeployedMains = chutes.filter(n => coDeploys(n, main!));
  const separate = chutes.filter(n => n !== main && !coDeployedMains.includes(n));
  const mainSetting = setting(main!);
  const mainEvent = flownDeployEvent(mainSetting.deployEvent);
  const earlierCanopies: ComponentNode[] = [];
  const earlierUncountedMainCanopies: ComponentNode[] = [];
  const uncertainCanopies: ComponentNode[] = [];
  const unconfirmedAltitudeCanopies: ComponentNode[] = [];
  const knownApogee = apogeeM !== undefined && Number.isFinite(apogeeM);
  for (const n of separate) {
    const own = setting(n);
    const event = flownDeployEvent(own.deployEvent);
    // The kernel queues deployment at least 1 ms after the trigger.
    const noLongerDelay = effectiveDeploymentDelay(own.deployDelay) <= effectiveDeploymentDelay(mainSetting.deployDelay);
    const earlierAltitude = event === 'altitude' && own.deployAltitude >= mainSetting.deployAltitude;
    if (event === 'launch' && effectiveDeploymentDelay(own.deployDelay) === effectiveDeploymentDelay(0) && mainEvent !== 'launch') {
      earlierCanopies.push(n);
    } else if (mainEvent === 'altitude' && noLongerDelay && (event === 'apogee' || earlierAltitude)) {
      if (earlierAltitude && own.deployAltitude > mainSetting.deployAltitude
        && (!knownApogee || own.deployAltitude >= apogeeM)) unconfirmedAltitudeCanopies.push(n);
      else earlierCanopies.push(n);
    } else if (shorterDelayOnSameTrigger(n, main!)) earlierUncountedMainCanopies.push(n);
    else uncertainCanopies.push(n);
  }
  const provisionalOrder = uncertainCanopies.some(n =>
    effectiveDeploymentDelay(setting(n).deployDelay) > effectiveDeploymentDelay(mainSetting.deployDelay));
  const drogue = biggest(separate);
  const coDeployedDrogues = drogue ? separate.filter(n => coDeploys(n, drogue)) : [];
  const earlierUncountedDrogueCanopies = drogue ? separate.filter(n => shorterDelayOnSameTrigger(n, drogue)) : [];
  return { main, drogue, ...openingEvidence, ...(coDeployedMains.length ? { coDeployedMains } : {}),
    ...(coDeployedDrogues.length ? { coDeployedDrogues } : {}),
    ...(provisionalOrder ? { provisionalOrder: true } : {}),
    ...(earlierCanopies.length ? { earlierCanopies } : {}), ...(uncertainCanopies.length ? { uncertainCanopies } : {}),
    ...(earlierUncountedMainCanopies.length ? { earlierUncountedMainCanopies } : {}),
    ...(earlierUncountedDrogueCanopies.length ? { earlierUncountedDrogueCanopies } : {}),
    ...(unconfirmedAltitudeCanopies.length ? { unconfirmedAltitudeCanopies } : {}) };
}

/**
 * The inner diameter (m) a recovery device has to pack into, or null when the
 * design has no tube at all.
 *
 * `mountBore` is reused rather than re-derived: it is the app's ONE reading of
 * "outer radius less wall, doubled", it already carries the wall the kernel
 * applies to a mount stating no thickness (each type's own: 0.3 mm for a body
 * tube, 0.5 mm for an inner tube or coupler — tree/kernelDefaults.ts), and it already handles the
 * `caseAirframe` case where the outer radius IS the bore, and a SOLID tube's
 * bore of 0, which makes it no bay at all. Writing
 * `(or - t) * 2` again here is how the fit filter would start disagreeing with
 * the motor-mount readout about what a tube's inside is
 * (`scaleRocket.ts:248-258`).
 *
 * The device's OWN parent tube wins when there is one, because that is the bay
 * the canopy actually rides in. With no device the widest body tube in the
 * design is the honest upper bound: nothing wider exists to pack into.
 *
 * `scope` limits that fallback the same way `classifyRecoveryDevices` is
 * limited: a booster's fatter airframe is not a bay the sustainer's canopy can
 * pack into once the booster is gone — and, for the same reason, neither is a
 * strap-on that separates, so the walk stops there too (audit 2026-09-22). The
 * parent lookup stays whole-tree, because a device's own parent is wherever it
 * is.
 */
export function recoveryBayBore(
  tree: RocketTree,
  device: ComponentNode | null,
  scope?: readonly ComponentNode[],
): number | null {
  const TUBES = new Set(['bodytube', 'tubecoupler', 'innertube']);
  if (device?.id) {
    const parent = findParent(tree, device.id);
    if (parent && parent !== 'stage' && (parent.type === 'nosecone' || parent.type === 'transition')) {
      // Use the opening into this cavity; an unknown or solid cavity is not
      // evidence that a canopy fits the wider body tube elsewhere.
      if (parent['filled'] === true) return null;
      if (parent.type === 'transition') {
        const opening = (side: 'fore' | 'aft'): number => {
          const base = nnum(parent, `${side}Radius`, NaN);
          const prefix = `${side}Shoulder`;
          const shoulder = nnum(parent, `${prefix}Radius`, 0);
          const wall = nnum(parent, 'thickness', 0.002);
          if (shoulder > 0 && nnum(parent, `${prefix}Length`, 0) > 0) {
            if (parent[`${prefix}Capped`] === true) return 0;
            if (!(nnum(parent, `${prefix}Thickness`, 0) > 0)) return NaN;
            const shoulderBore = (Number.isFinite(base) ? Math.min(shoulder, base) : shoulder)
              - nnum(parent, `${prefix}Thickness`, 0);
            return 2 * shoulderBore;
          }
          return 2 * (base - wall);
        };
        const bore = Math.max(...[opening('fore'), opening('aft')].filter(Number.isFinite));
        return bore > 0 ? bore : null;
      }
      const nose = parent.type === 'nosecone';
      const shoulder = nnum(parent, nose ? 'shoulderRadius' : 'aftShoulderRadius', 0);
      const shoulderLength = nnum(parent, nose ? 'shoulderLength' : 'aftShoulderLength', 0);
      const aftRadius = nnum(parent, 'aftRadius', nose ? 0.012 : NaN);
      const hasAftRadius = Number.isFinite(aftRadius);
      const baseBore = aftRadius - nnum(parent, 'thickness', 0.002);
      let radius = baseBore;
      if (shoulder > 0 && shoulderLength > 0) {
        if (parent[nose ? 'shoulderCapped' : 'aftShoulderCapped'] === true) return null;
        if (!(nnum(parent, nose ? 'shoulderThickness' : 'aftShoulderThickness', 0) > 0)) return null;
        // The kernel caps the shoulder's outside at the base radius; its own
        // wall determines the mouth even when the body has a thicker wall.
        const effectiveShoulder = hasAftRadius ? Math.min(shoulder, aftRadius) : shoulder;
        const shoulderBore = effectiveShoulder - Math.min(effectiveShoulder,
          nnum(parent, nose ? 'shoulderThickness' : 'aftShoulderThickness', 0));
        radius = shoulderBore;
      }
      return radius > 0 ? 2 * radius : null;
    }
    if (parent && parent !== 'stage' && TUBES.has(parent.type)) {
      const bore = packingBore(tree, parent);
      return bore !== null && bore > 0 ? bore : null;
    }
  }
  let widest = 0;
  const walk = (ns: readonly ComponentNode[] | undefined): void => {
    for (const n of ns ?? []) {
      if (isSeparatingParallelStage(n)) continue;
      if (n.type === 'bodytube') widest = Math.max(widest, mountBore(n));
      walk(n.children);
    }
  };
  walk(scope ?? tree.components);
  return widest > 0 ? widest : null;
}

const BAY_TYPES = new Set(['bodytube', 'innertube', 'tubecoupler', 'nosecone', 'transition']);
const PACKED_TYPES = new Set(['parachute', 'streamer', 'shockcord']);
const OBSTRUCTION_TYPES = new Set(['bulkhead', 'engineblock', 'centeringring', 'innertube', 'tubecoupler']);

/** Keep the actual container even when it is solid; otherwise try every eligible tube. */
function recoveryBays(tree: RocketTree, device: ComponentNode | null, scope: readonly ComponentNode[]): ComponentNode[] {
  if (device?.id) {
    const parent = findParent(tree, device.id);
    if (parent && parent !== 'stage' && BAY_TYPES.has(parent.type)) return [parent];
  }
  const bays: ComponentNode[] = [];
  const walk = (nodes: readonly ComponentNode[]): void => {
    for (const node of nodes) {
      if (isSeparatingParallelStage(node)) continue;
      if (node.type === 'bodytube' && node['filled'] !== true && mountBore(node) > 0) bays.push(node);
      walk(node.children ?? []);
    }
  };
  walk(scope);
  return bays.sort((a, b) => mountBore(b) - mountBore(a));
}

export interface RecoveryFit {
  fits: boolean;
  known: boolean;
  reason: string;
  checked?: true;
  packingNote?: string;
  beyondEstimatedBore?: true;
  /** The bay's bore comes from an assumed wall. */
  estimatedBore?: true;
}

/** Couplers inherit their parent's bore; mountBore's placeholder is not fit evidence. */
function packingBore(tree: RocketTree, node: ComponentNode): number | null {
  if (node['filled'] === true) return 0;
  if (node.type !== 'tubecoupler' || numOrNull(node, 'outerRadius') !== null) return mountBore(node);
  const parent = node.id ? findParent(tree, node.id) : null;
  if (!parent || parent === 'stage' || !['bodytube', 'innertube', 'tubecoupler'].includes(parent.type)) return null;
  const bore = packingBore(tree, parent);
  return bore === null ? null : Math.max(0, bore - 2 * nnum(node, 'thickness', 0.0005));
}

function assumedPackingWall(tree: RocketTree, node: ComponentNode): ComponentNode | undefined {
  if (hasAssumedMotorBore(node)) return node;
  if (node.type !== 'tubecoupler' || numOrNull(node, 'outerRadius') !== null) return undefined;
  const parent = node.id ? findParent(tree, node.id) : null;
  return parent && parent !== 'stage' ? assumedPackingWall(tree, parent) : undefined;
}

/** The assembly column and the hardware inside a nested recovery bay. */
export function recoveryBayColumn(
  tree: RocketTree, stations: ReadonlyMap<string, AbsoluteStation>, bay: ComponentNode,
): (node: ComponentNode) => boolean {
  const lineage = (node: ComponentNode): ComponentNode[] => {
    const result: ComponentNode[] = [];
    const seen = new Set<ComponentNode>();
    let current: ComponentNode | null = node;
    while (current && !seen.has(current)) {
      seen.add(current);
      result.push(current);
      const parent: ComponentNode | 'stage' | null = current.id
        ? stations.get(current.id)?.parent ?? findParent(tree, current.id) : null;
      current = parent && parent !== 'stage' ? parent : null;
    }
    return result;
  };
  const column = (chain: ComponentNode[]): ComponentNode | undefined =>
    chain.find((node) => node.type === 'podset' || node.type === 'parallelstage');
  const chainMember = (chain: ComponentNode[]): ComponentNode | undefined =>
    chain.find((node) => ['bodytube', 'nosecone', 'transition'].includes(node.type));
  const bayChain = lineage(bay);
  const bayColumn = column(bayChain);
  const bayMember = chainMember(bayChain);
  const nestedTube = bay.type === 'innertube' || bay.type === 'tubecoupler';
  return (node) => {
    const chain = lineage(node);
    if (column(chain) !== bayColumn) return false;
    // Rings around a payload tube are outside it; adjacent chain members can
    // still send hardware through its ends.
    return !nestedTube || chainMember(chain) !== bayMember || chain.includes(bay);
  };
}

/** Find a packing span; mass-placement anchors are not packing plans. */
export function recoveryFit(
  tree: RocketTree, device: ComponentNode | null, preset: Preset,
  scope: readonly ComponentNode[] = sustainerScope(tree),
): RecoveryFit {
  return recoveryFitFor(tree, device, scope)(preset);
}

/** The candidate canopies for a device share the same bays and station geometry. */
function recoveryFitFor(tree: RocketTree, device: ComponentNode | null, scope: readonly ComponentNode[]) {
  let bays: ComponentNode[] | undefined;
  let geometry: { stations: ReturnType<typeof absoluteStations>; tapers: AbsoluteStation[] } | undefined;
  const stationGeometry = () => {
    if (!geometry) {
      const stations = absoluteStations(tree);
      const tapers = [...stations.values()].filter(({ node }) => node.type === 'nosecone' || node.type === 'transition');
      geometry = { stations, tapers };
    }
    return geometry;
  };
  const stages = new Map<string, number>();
  const stageOf = (id: string) => {
    let stage = stages.get(id);
    if (stage === undefined) stages.set(id, stage = stageIndexOf(tree, id));
    return stage;
  };
  return (preset: Preset): RecoveryFit => {
    bays ??= recoveryBays(tree, device, scope);
    if (!bays.length) return { fits: true, known: false, reason: 'No recovery bay is modelled.' };
    let unverified: RecoveryFit | undefined;
    let exclusion: RecoveryFit | undefined;
    for (const bay of bays) {
      const fit = recoveryFitInBay(tree, device, preset, scope, bay, stationGeometry, stageOf);
      if (fit.known && fit.fits) return fit;
      if (!fit.known) {
        if (!unverified || (unverified.beyondEstimatedBore && !fit.beyondEstimatedBore)) unverified = fit;
      } else exclusion ??= fit;
    }
    return (unverified ?? exclusion)!;
  };
}

function recoveryFitInBay(
  tree: RocketTree, device: ComponentNode | null, preset: Preset,
  scope: readonly ComponentNode[], bay: ComponentNode,
  stationGeometry: () => { stations: ReturnType<typeof absoluteStations>; tapers: AbsoluteStation[] },
  stageOf: (id: string) => number,
): RecoveryFit {
  let checked = false;
  let beyondEstimatedBore = false;
  const sharedItems = new Set<string>();
  const note = (): { packingNote?: string } => sharedItems.size
    ? { packingNote: `Allow room for ${[...sharedItems].join(', ')} sharing this bay.` } : {};
  const unknown = (reason: string): RecoveryFit => ({ fits: true, known: false, reason, ...note(),
    ...(checked ? { checked: true } : {}), ...(beyondEstimatedBore ? { beyondEstimatedBore: true } : {}), ...(assumedWall ? { estimatedBore: true } : {}) });
  const no = (reason: string): RecoveryFit => ({ fits: false, known: true, reason, ...note(), ...(checked ? { checked: true } : {}) });
  if (bay['filled'] === true) return no('The recovery bay is solid.');
  const cavity = bay.type === 'nosecone' || bay.type === 'transition';
  const transition = bay.type === 'transition';
  const wallUnknown = (node: ComponentNode, prefix: string): boolean =>
    nnum(node, `${prefix}Length`, 0) > 0 && nnum(node, `${prefix}Radius`, 0) > 0
      && node[`${prefix}Capped`] !== true && !(nnum(node, `${prefix}Thickness`, 0) > 0);
  let uncertain = false;
  const bore = cavity ? recoveryBayBore(tree, device, scope) : packingBore(tree, bay);
  const assumedWall = assumedPackingWall(tree, bay);
  if (!assumedWall && !cavity && bore !== null && bore <= 0) return no('The recovery bay has no usable bore.');
  const diameter = numOrNull(preset, 'packedDiameter');
  const length = numOrNull(preset, 'packedLength');
  const outsideRadius = assumedWall ? numOrNull(assumedWall, 'outerRadius') : null;
  if (outsideRadius !== null && diameter !== null && diameter > 2 * outsideRadius + 1e-9) {
    checked = true;
    return no('The packed diameter exceeds the tube’s outside diameter.');
  }
  if (!assumedWall && !transition && diameter !== null && diameter > 0 && bore !== null) {
    checked = true;
    if (diameter > bore + 1e-9) return no('The packed diameter exceeds the bay opening.');
  }
  beyondEstimatedBore = !!assumedWall && diameter !== null && bore !== null && diameter > bore + 1e-9;
  if (length === null || !(length > 0)) return unknown('Packed length is unpublished.');
  checked = true;
  const bayLength = axialLength(bay);
  const nose = bay.type === 'nosecone';
  const flipped = nose && bay['flipped'] === true;
  const shoulderLength = (side: 'fore' | 'aft'): number => {
    if (!cavity || (nose && (side === 'fore') !== flipped)) return 0;
    const prefix = nose ? 'shoulder' : `${side}Shoulder`;
    const radius = nnum(bay, `${prefix}Radius`, 0);
    return radius > 0 ? nnum(bay, `${prefix}Length`, 0) : 0;
  };
  const foreExtension = shoulderLength('fore');
  const aftExtension = shoulderLength('aft');
  let bayMin = -foreExtension;
  const bayMax = bayLength + aftExtension;
  const { stations, tapers } = stationGeometry();
  const bayStart = bay.id ? stations.get(bay.id)?.start : undefined;
  const bayStage = stageOf(bay.id ?? '');
  const sameColumn = recoveryBayColumn(tree, stations, bay);
  let forwardCavity: { part: ComponentNode; start: number; shoulderEnd: number;
    boreAt: ((x: number) => number) | null; opening: number | null; unknownWall: boolean } | undefined;
  if (bay.type === 'bodytube' && bayStart !== undefined) {
    for (const station of tapers) {
      const part = station.node;
      if (Math.abs(station.end - bayStart) > 1e-9 || part['filled'] === true
        || !sameColumn(part) || stageOf(part.id ?? '') !== bayStage) continue;
      const isNose = part.type === 'nosecone';
      if (isNose && part['flipped'] === true) continue;
      const prefix = isNose ? 'shoulder' : 'aftShoulder';
      const shoulderEnd = nnum(part, `${prefix}Length`, 0);
      if (!(shoulderEnd > 0) || part[`${prefix}Capped`] === true) continue;
      const shoulderRadius = nnum(part, `${prefix}Radius`, 0);
      if (shoulderRadius <= 0) continue;
      const aft = isNose ? kernelNum(part, 'aftRadius') : numOrNull(part, 'aftRadius');
      const fore = isNose ? 0 : numOrNull(part, 'foreRadius');
      const partLength = axialLength(part);
      if (!(partLength > 0)) continue;
      const radius = aft === null || fore === null ? null : profileRadius(
        String(part['shape'] ?? (isNose ? 'ogive' : 'conical')),
        numOrNull(part, 'shapeParameter') ?? undefined, partLength, fore, aft,
        typeof part['clipped'] === 'boolean' ? part['clipped'] : undefined);
      forwardCavity = {
        part, shoulderEnd,
        unknownWall: wallUnknown(part, prefix),
        start: station.start - bayStart,
        boreAt: radius === null ? null : (x) => 2 * (radius(x + partLength) - nnum(part, 'thickness', 0.002)),
        opening: aft === null ? null
          : 2 * (Math.min(shoulderRadius, aft) - nnum(part, `${prefix}Thickness`, 0)),
      };
      bayMin = forwardCavity.start;
      break;
    }
  }
  if (length > bayMax - bayMin + 1e-9) return no('The packed length exceeds the bay length.');
  const obstacles: [start: number, end: number, adjacent: boolean, hole: number][] = [];
  const openings: [start: number, end: number, bore: number | null, unknownWall: boolean, otherStage: boolean, own: boolean][] = [];
  const ancestors = new Set<ComponentNode>([bay]);
  let parent = bay.id ? findParent(tree, bay.id) : null;
  while (parent && parent !== 'stage' && !ancestors.has(parent)) {
    ancestors.add(parent);
    parent = parent.id ? findParent(tree, parent.id) : null;
  }
  const intersects = (a: number, b: number): boolean => a < bayMax - 1e-9 && b > bayMin + 1e-9;
  const ownsPackingPart = (child: ComponentNode): boolean => {
    let owner = child.id ? stations.get(child.id)?.parent ?? null : null;
    const seen = new Set<ComponentNode>();
    while (owner && owner !== bay && owner !== forwardCavity?.part && !seen.has(owner)) {
      seen.add(owner);
      owner = owner.id ? stations.get(owner.id)?.parent ?? null : null;
    }
    return owner === bay || owner === forwardCavity?.part;
  };
  const addObstacle = (a: number, b: number, child: ComponentNode): void => {
    obstacles.push([a, b, !ownsPackingPart(child), child.type === 'centeringring' ? 2 * Math.max(0, nnum(child, 'innerRadius', 0)) : 0]);
  };
  for (const station of stations.values()) {
    const child = station.node;
    if (child === device || ancestors.has(child) || !sameColumn(child)) continue;
    if (bayStart === undefined) { uncertain = true; continue; }
    const a = station.start - bayStart;
    const b = station.end - bayStart;
    if (intersects(a, b)) {
      if (OBSTRUCTION_TYPES.has(child.type)) {
        if (child.type === 'tubecoupler' && child['filled'] !== true) {
          const assumed = !!assumedPackingWall(tree, child);
          openings.push([a, b, assumed ? null : packingBore(tree, child), assumed,
            stageOf(child.id ?? '') !== bayStage, ownsPackingPart(child)]);
        } else {
          addObstacle(a, b, child);
        }
      }
      if (PACKED_TYPES.has(child.type) || child.type === 'masscomponent') {
        sharedItems.add(noteField(nameOr(child, ({ shockcord: 'shock cord', streamer: 'streamer', parachute: 'another parachute',
          masscomponent: 'mass component' } as Record<string, string>)[child.type]!)));
      }
      if (child['filled'] === true && !OBSTRUCTION_TYPES.has(child.type)
        && !PACKED_TYPES.has(child.type) && child.type !== 'masscomponent') addObstacle(a, b, child);
    }
    if (child.type === 'nosecone' || child.type === 'transition') {
      const isNose = child.type === 'nosecone';
      const isFlipped = isNose && child['flipped'] === true;
      const fore = isNose ? (isFlipped ? nnum(child, 'shoulderLength', 0) : 0) : nnum(child, 'foreShoulderLength', 0);
      const aft = isNose ? (isFlipped ? 0 : nnum(child, 'shoulderLength', 0)) : nnum(child, 'aftShoulderLength', 0);
      const shoulder = (start: number, end: number, side: 'fore' | 'aft'): void => {
        if (end <= start || !intersects(start, end)) return;
        const prefix = isNose ? 'shoulder' : `${side}Shoulder`;
        const r = nnum(child, `${prefix}Radius`, 0);
        if (r <= 0) return;
        if (child['filled'] === true || child[`${prefix}Capped`] === true) {
          addObstacle(start, end, child);
          return;
        }
        const base = isNose ? kernelNum(child, 'aftRadius') : numOrNull(child, `${side}Radius`);
        const outer = base === null ? r : Math.min(r, base);
        openings.push([start, end,
          Math.max(0, 2 * (outer - nnum(child, `${prefix}Thickness`, 0))), wallUnknown(child, prefix),
          stageOf(child.id ?? '') !== bayStage, false]);
      };
      shoulder(a - fore, a, 'fore');
      shoulder(b, b + aft, 'aft');
    }
  }
  const ownBay = device?.id && findParent(tree, device.id) === bay;
  const pos = device ? positionOf(device) : null;
  const anchor = ownBay && pos
    ? pos.method === 'absolute' && bayStart !== undefined ? pos.offset - bayStart : startFromPosition(pos, length, bayLength)
    : undefined;
  const starts = [...(anchor === undefined ? [] : [anchor]), bayMin, bayMax - length,
    ...(forwardCavity ? [0, -length] : []),
    ...(cavity ? [0, bayLength - length] : []),
    ...[...obstacles, ...openings].flatMap(([a, b]) => [b, a - length])];
  const crosses = (start: number, end: number, a: number, b: number): boolean =>
    start < b - 1e-9 && end > a + 1e-9;
  const clearsRoute = (start: number, end: number, ignoreAdjacent = false): boolean =>
    !obstacles.some(([a, b, adjacent]) => !(ignoreAdjacent && adjacent) && crosses(start, end, a, b))
    && !openings.some(([a, b, opening, , adjacent]) => !(ignoreAdjacent && adjacent) && opening !== null && diameter !== null
      && diameter > opening + 1e-9 && crosses(start, end, a, b));
  const knownRoute = (start: number, end: number): boolean =>
    !openings.some(([a, b, opening, unknownWall]) => (opening === null || unknownWall)
      && crosses(start, end, a, b));
  const inBay = (x: number): boolean => x >= bayMin - 1e-9 && x + length <= bayMax + 1e-9;
  const clears = (x: number): boolean => inBay(x) && clearsRoute(x, x + length);
  const adjacentBay = () => unknown('A rigid part from an adjacent bay blocks packing access; check the physical assembly.');
  const noSpan = 'No uninterrupted span clears the modelled rigid internals, narrowed openings and bay ends.';
  let possibleStarts = starts.filter(inBay);
  if (diameter === null || !(diameter > 0)) {
    if (possibleStarts.some(clears)) return unknown('Packed diameter is unpublished.');
    return possibleStarts.some(start => clearsRoute(start, start + length, true)) ? adjacentBay() : no(noSpan);
  }
  const forwardRouteEnd = (start: number): number => forwardCavity
    ? Math.max(start + length, Math.min(bayMax, forwardCavity.shoulderEnd))
    : start + length;
  if (forwardCavity) {
    const { boreAt, opening } = forwardCavity;
    possibleStarts = possibleStarts.filter((start) => start >= 0
      || ((opening === null || diameter <= opening + 1e-9)
        && (boreAt === null || diameter <= Math.min(boreAt(start), boreAt(0)) + 1e-9)));
    if (!possibleStarts.length) return no('The packed bundle exceeds the adjoining cavity taper or shoulder opening.');
  }
  let routeFits = (start: number, ignoreAdjacent: boolean): boolean => clearsRoute(start, forwardRouteEnd(start), ignoreAdjacent);
  let routeKnown = (start: number): boolean => knownRoute(start, forwardRouteEnd(start))
    && (start >= 0 || !forwardCavity || (!forwardCavity.unknownWall && forwardCavity.boreAt !== null && forwardCavity.opening !== null));
  let noRoute = forwardCavity ? 'No packing span in the adjoining cavity can be reached through its shoulder.' : noSpan;
  if (cavity) {
    const aft = nnum(bay, 'aftRadius', nose ? 0.012 : NaN);
    const fore = nnum(bay, 'foreRadius', NaN);
    const ends = nose ? noseEnds(bay, aft) : { fore, aft };
    if (!Number.isFinite(ends.fore) || !Number.isFinite(ends.aft)) {
      if (!possibleStarts.some(start => clearsRoute(start, start + length, true))) return no(noRoute);
      return unknown('The cavity taper is automatic or unknown.');
    }
    const radius = profileRadius(String(bay['shape'] ?? (nose ? 'ogive' : 'conical')),
      numOrNull(bay, 'shapeParameter') ?? undefined, bayLength, ends.fore, ends.aft,
      typeof bay['clipped'] === 'boolean' ? bay['clipped'] : undefined);
    const innerRadius = (x: number): number => {
      if (x < 0 || x > bayLength) {
        const prefix = nose ? 'shoulder' : x < 0 ? 'foreShoulder' : 'aftShoulder';
        const base = nose ? aft : x < 0 ? fore : aft;
        return Math.min(nnum(bay, `${prefix}Radius`, 0), base) - nnum(bay, `${prefix}Thickness`, 0);
      }
      return radius(x) - nnum(bay, 'thickness', 0.002);
    };
    {
      const endOpening = (side: 'fore' | 'aft', base: number): number => {
        const prefix = nose ? 'shoulder' : `${side}Shoulder`;
        if (nose && (side === 'fore') !== flipped) return 0;
        const shoulderR = nnum(bay, `${prefix}Radius`, 0);
        if (nnum(bay, `${prefix}Length`, 0) > 0 && shoulderR > 0) {
          if (bay[`${prefix}Capped`] === true) return 0;
          return 2 * (Math.min(shoulderR, base)
            - nnum(bay, `${prefix}Thickness`, 0));
        }
        return 2 * (base - nnum(bay, 'thickness', 0.002));
      };
      const foreOpening = endOpening('fore', ends.fore);
      const aftOpening = endOpening('aft', ends.aft);
      const foreKnown = !wallUnknown(bay, nose ? 'shoulder' : 'foreShoulder');
      const aftKnown = !wallUnknown(bay, nose ? 'shoulder' : 'aftShoulder');
      // Profiles are monotonic; endpoints and shoulder steps bound the entire
      // insertion path, not just the diameter where the bundle finally sits.
      const rangeBore = (start: number, end: number): number => Math.min(
        ...(start < -1e-9 ? [foreOpening] : []), ...(end > bayLength + 1e-9 ? [aftOpening] : []),
        ...(end > 1e-9 && start < bayLength - 1e-9
          ? [2 * innerRadius(Math.max(0, start)), 2 * innerRadius(Math.min(bayLength, end))] : []),
      );
      const throughFore = (end: number, ignoreAdjacent: boolean): boolean =>
        diameter <= Math.min(foreOpening, rangeBore(bayMin, end)) + 1e-9 && clearsRoute(bayMin, end, ignoreAdjacent);
      const throughAft = (start: number, ignoreAdjacent: boolean): boolean =>
        diameter <= Math.min(aftOpening, rangeBore(start, bayMax)) + 1e-9 && clearsRoute(start, bayMax, ignoreAdjacent);
      possibleStarts = possibleStarts.filter(start => diameter <= rangeBore(start, start + length) + 1e-9);
      routeFits = (start, ignoreAdjacent) => throughFore(start + length, ignoreAdjacent) || throughAft(start, ignoreAdjacent);
      routeKnown = (start) => {
        const end = start + length;
        return (foreKnown && (end <= bayLength + 1e-9 || aftKnown) && throughFore(end, false) && knownRoute(bayMin, end))
          || (aftKnown && (start >= -1e-9 || foreKnown) && throughAft(start, false) && knownRoute(start, bayMax));
      };
      noRoute = 'No open cavity end reaches a packing span clear of the taper and rigid internals.';
    }
  }
  const freeStarts = possibleStarts.filter(start => routeFits(start, false));
  if (!freeStarts.length) {
    return possibleStarts.some(start => routeFits(start, true)) ? adjacentBay() : no(noRoute);
  }
  // Dec21:S7b-b4: check entry to each span. A removable neighbour comes off, which
  // leaves the tube's own end open at its full bore: only a span that starts inside
  // the shoulder has to pass the shoulder's opening. A ring closes the way when its
  // hole is narrower than the bundle.
  const tubeAccess = (start: number, requireKnown: boolean): boolean => {
    const clearsOwnParts = (from: number, to: number): boolean =>
      !obstacles.some(([a, b, adjacent, hole]) => !adjacent && crosses(from, to, a, b) && diameter > hole + 1e-9)
      && !openings.some(([a, b, opening, unknownWall, , own]) => own && crosses(from, to, a, b)
        && (opening === null ? requireKnown : diameter > opening + 1e-9 || (requireKnown && unknownWall)));
    const clearsShoulder = start >= -1e-9 || !forwardCavity || (forwardCavity.opening === null
      ? !requireKnown
      : diameter <= forwardCavity.opening + 1e-9 && (!requireKnown || !forwardCavity.unknownWall));
    return (clearsShoulder && clearsOwnParts(Math.min(0, start), forwardRouteEnd(start))) || clearsOwnParts(start, bayLength);
  };
  if (!cavity && !freeStarts.some(start => tubeAccess(start, false))) {
    return unknown('Rigid parts close both ends of the bay. Check which part comes out for packing and deployment.');
  }
  if (assumedWall) return unknown('The bore is estimated. Measure the bay opening and check the packed diameter.');
  if (!transition && bore === null) return unknown('The bay opening or shoulder wall is unknown. A blank or zero shoulder wall does not verify a physical opening; measure it before choosing a canopy.');
  if (!freeStarts.some(start => routeKnown(start) && (cavity || tubeAccess(start, true)))) uncertain = true;
  if (uncertain) return unknown('An internal opening, shoulder wall or position is unknown. A blank or zero shoulder wall does not verify a physical opening; measure it before choosing a canopy.');
  // Clearing the minimum bore throughout this uninterrupted span also bounds
  // pi * packedDiameter^2 * packedLength / 4 by the usable cavity volume.
  return { fits: true, known: true, checked: true, ...note(), reason: anchor !== undefined && !clears(anchor)
    ? "The chute's modelled position overlaps a part or bay end; another span clears. Allow extra room for wadding and deployment."
    : 'Cylindrical bundle clears the modelled bay and rigid internals; allow extra room for wadding and deployment.' };
}

// -------------------------------------------------------------------- result

/** One catalogue canopy offered for a band. */
export interface Candidate {
  manufacturer: string;
  partNo: string;
  description: string;
  /** Nominal canopy diameter (m). */
  diameter: number;
  /** Manufacturer's rated Cd, referenced to the vented area. */
  cd: number;
  /** Vent diameter (m); 0 for an unvented canopy. */
  spillHoleDiameter: number;
  /** Published canopy mass (kg), or null when the row states none. */
  mass: number | null;
  packedDiameter: number | null;
  packedLength: number | null;
  /**
   * Descent rate this rocket would have under it (m/s) — under all of the
   * slot's `instances` of it — see the substitution note.
   */
  rate: number;
  /** Unpinned slot with zero fitted mass and no candidate mass to add to the estimate. */
  massExcluded?: true;
  /** Candidate mass missing. The unpinned estimate still includes the fitted canopy's mass. */
  keepsInstalledMass?: true;
  /**
   * 'fits' — its published packed diameter clears the bay;
   * 'unverified' — the row publishes no packed size, or the design has no tube
   * to measure against. Never a reason to drop a canopy silently.
   */
  fit: 'fits' | 'unverified';
  fitReason: string;
  packingNote?: string;
  /** Above the band's preferred rate — the report's caution tier (drogues only). */
  flagged: boolean;
  /**
   * How many catalogue rows this line stands for — the same canopy in a
   * different fabric weight. 1 means it is the only row of its family.
   */
  variants: number;
}

/** One band's answer. */
export interface BandAdvice {
  role: DeviceRole;
  /** Display name of the device these suggestions replace, when one is present. */
  deviceName?: string;
  /** Bore of this device’s own bay (m), or null when unverified. */
  boreM: number | null;
  estimatedBore?: true;
  band: Band;
  /** Positive replacement diameter (m) at `cd` for `band.target`, when available. */
  diameter: number | null;
  /** Descent rate (m/s) with the other canopies alone, when they already meet the target. */
  companionRate?: number;
  /** Why this band's size line is unavailable; catalogue candidates remain usable. */
  reason?: string;
  /**
   * The Cd the size line was computed at — never omitted from the copy, and
   * VENT-CORRECTED: it is `cdNominal * ventFactor`, so the diameter beside it
   * is reproducible from it by hand.
   */
  cd: number;
  /** The rated Cd before the vent — what the chute's own field says. */
  cdNominal: number;
  /**
   * 1 − (d/D)² of the chute the Cd came from; 1 when it has no spill hole.
   * The UI needs it to say WHICH convention the size line quoted.
   */
  ventFactor: number;
  /**
   * Where that Cd came from, so the UI can say whose number it is:
   * 'this device' — the Cd the slot's chute states; 'automatic' — the slot's
   * chute states none, so it flies the kernel's automatic 0.8; 'the design’s
   * other chute' — the slot holds no parachute and borrows the other one's;
   * 'default' — no parachute in the slot and none with a Cd beside it.
   */
  cdSource: 'this device' | 'automatic' | 'the design’s other chute' | 'default';
  /** Mass the size line was computed against (kg). */
  massKg: number;
  /**
   * How many of this slot's canopy the design deploys at once — one per
   * instance of every pod set or strap-on it rides in (`deviceInstances`); 1
   * for an empty slot. The size line is PER CANOPY, and every candidate's rate
   * is for this many of it.
   */
  instances: number;
  candidates: Candidate[];
  /** Catalogue canopies whose rate falls inside the band, before any filtering. */
  inBand: number;
  /** Of those, how many were dropped because their packed size will not fit. */
  excludedForFit: number;
  /** In-band rows with published dimensions on which a packing check ran. */
  checkedFits: number;
  excludedFitReasons: string[];
  /** Of those, how many were folded into another line as the same canopy. */
  mergedVariants: number;
}

export type RecoverySizing =
  | { state: 'no-motor' }
  | { state: 'unavailable'; reason: string; missedOpenings?: string[] }
  | {
    state: 'ok';
    /** Recovery weight as the design stands (kg) — `recoveryMass`'s number. */
    massKg: number;
    /** Site air density used (kg/m^3). */
    rho: number;
    /** Site elevation used (m). Zero means the clause about it stays off. */
    elevationM: number;
    /** How much faster this site lands the rocket than sea level, as a ratio. */
    siteRateFactor: number;
    /** Main's bay bore (m), or null when unknown; each band carries its own bore. */
    boreM: number | null;
    main: BandAdvice;
    drogue: BandAdvice;
    coDeployedMainCount?: number;
    drogueCompanions?: string[];
    excludedDrogueCanopies?: string[];
    excludedEarlierMainCanopies?: string[];
    earlierMainCanopies?: string[];
    uncertainMainCanopies?: string[];
    unconfirmedAltitudeMainCanopies?: { names: string[]; knownApogee: boolean };
    missedOpenings?: string[];
    recordedOrder?: true;
    provisionalOrder?: true;
  };

export interface RecoverySizingInput {
  safetyLimits?: Partial<SafetyLimits>;
  /** The answer from `recoveryMass` — reused, never recomputed. */
  recovery: RecoveryMass;
  /** The design tree, for the current chutes and the bay bore. */
  tree: RocketTree;
  /**
   * Per-role mass of the chute already in the design (kg), from the kernel's
   * `componentInfo(id).mass`. Null when unknown, which turns the substitution
   * off for that role rather than guessing. Not called for an EMPTY slot, which
   * holds nothing and is weighed as 0 — see `bandAdvice`.
   */
  deviceMass: (node: ComponentNode) => number | null;
  /** The catalogue. Rows of other kinds are ignored. */
  presets: readonly Preset[];
  /** Launch conditions, for the site density. */
  launch: Pick<LaunchConditions, 'launchAltitudeM' | 'temperatureC' | 'pressureHPa'>;
  atmosphereModel?: AtmosphereModel;
  /** Apogee of a matching flight for this recovery group, in metres above launch. */
  apogeeM?: number;
  /** Opening groups from the same matching flight. */
  deployments?: readonly (Pick<DeploymentReport, 'sourceId' | 'isLanding'> & Partial<Pick<DeploymentReport, 'time'>>)[];
  /**
   * The stage nodes whose devices and bay this answer is about. Defaults to
   * the stages that come down with the sustainer (`sustainerScope`), which is
   * what a single-stage design always is. The per-stage panel passes each
   * separating group in turn, so a booster is sized against ITS canopies and
   * ITS airframe, never the sustainer's.
   */
  scope?: readonly ComponentNode[];
}

// ------------------------------------------------------------------ the work

/**
 * The product family a catalogue row belongs to: manufacturer, the letters
 * before the first digit of the part number, and the nominal diameter.
 *
 * This is what stops the list being five spellings of one canopy. Fruity
 * Chutes sell the 72 in Iris Ultra as IFC-072-N, IFC-072-S and IFC-72-SUL —
 * one canopy in three fabric weights, identical Cd, rates within 0.2 ft/s of
 * each other — and all three otherwise qualify. Spherachutes' HS-108-CL and
 * HS-108-UL are the same pair of shoes. Keying on the alpha prefix keeps them
 * apart from genuinely different products at the same size: Rocketman's LS-08
 * and PX-08 are both 96 in at Cd 0.83 but are a parabolic and a Pro-X, weigh
 * 138 g and 519 g, and both deserve a line.
 */
function familyKey(p: Preset): string {
  const prefix = String(p.partNo ?? '').toUpperCase().match(/^[^0-9]*/)?.[0] ?? '';
  const mm = Math.round(nnum(p, 'diameter', 0) * 1000);
  return `${mfrKey(p.manufacturer)}|${prefix.replace(/[^A-Z]/g, '')}|${mm}`;
}

/** Manufacturer-published mass of a catalogue row (kg), or null. */
function presetMass(p: Preset): number | null {
  return typeof p.mass === 'number' && Number.isFinite(p.mass) && p.mass >= 0 ? p.mass : null;
}

/** tree/nodeNum.ts's numOrNull, for a node that may be absent. */
function num(n: ComponentNode | null, key: string): number | null {
  return n ? numOrNull(n, key) : null;
}

/**
 * The vent factor 1 − (d/D)² of a chute already in the design.
 *
 * THE SIZE LINE OWES THE SPILL HOLE THE SAME DEBT `canopyCdA` DOES. The Cd on
 * a chute that came from the catalogue is the maker's, referenced to the canopy
 * area MINUS the vent (`presets.ts` writes `cd` and `spillHoleDiameter`
 * together for exactly that reason), so feeding it to `diameterForRate` — which
 * has no vent term — quotes a diameter against the full nominal disc. On the
 * owner's 8.786 kg at sea level with Cd 2.2 and the 18 ft/s main target that
 * printed "about 64.75 in"; a canopy built to it with the same 17.6–20 % vent
 * the Cd was measured against lands at 18.29–18.37 ft/s, and the diameter that
 * really hits 18 is 65.8–66.1 in. The number a user sews fabric to was 1.0–1.3 in
 * small, and the candidate list directly beneath it — which DOES apply the vent —
 * was on a different convention from the headline.
 *
 * Mirrors `treeModel.ts:engineTree` branch for branch, INCLUDING its
 * `min(hole, 0.95 D)` clamp and its `D > 0` divide guard, so the size line, the
 * candidate rates and the flight are one convention rather than three.
 *
 * D comes from the SAME `ventLimit` engineTree reads (tree/canopyVent.ts), and
 * with it the 0.3 m fallback for a diameter that is absent, NaN or infinite —
 * the canopy the kernel flies for it. This read D itself with no fallback, so
 * such a chute's size line went unvented while its flight was vented: Cd 1.5
 * with a 0.1 m hole sized at 1.5 and flew at 1.33 (review of audit row 522,
 * which made a non-finite diameter read as an absent one in engineTree).
 * makeNode and all three importers write a finite diameter, but an ABSENT one
 * still reaches here two ways (re-verification of row 522, claim check of the
 * v0.141 notes): a session saved before v0.138, when the property panel let
 * Canopy diameter be cleared (it committed `undefined` and the autosave's
 * JSON drops the key); and, since v0.138 (fe8f307), picking one of the user's
 * own ⬆ CSV preset rows with no usable diameter — presets.ts OWNS the canopy
 * fields, so `own('diameter', pos(…))` clears it. Every shipped parachute row
 * has one (473 of 473, 2026-09-23). Such a chute's size line now quotes the
 * vented rate its flight already used — for a 0.1 m hole about 6 % more
 * diameter than before, whatever the Cd.
 */
function ventFactor(n: ComponentNode | null): number {
  const vent = n ? ventLimit(n) : null;
  const dh = num(n, 'spillHoleDiameter');
  if (vent === null || dh === null || !(dh > 0)) return 1;
  return 1 - (Math.min(dh, vent.maxHole) / vent.diameter) ** 2;
}

/**
 * How many of this device the kernel deploys at once: one per instance of
 * every pod set and strap-on it rides in. The landing stepper sums
 * `imap.count(c) * c.getCD() * c.getArea()` over the deployed devices
 * (BasicLandingStepper), so a chute inside a two-instance pod set is two
 * canopies in the air. Sizing it as one listed every rate sqrt(N) too fast —
 * measured on an H128 design with a Fruity Chutes CFC-018-S in each of two
 * pods, the flight descends at 13.58 ft/s where the panel rated that canopy at
 * 19.22 (audit 2026-09-22).
 *
 * The count is `mountMotorCount`'s — the same walk the kernel's instance
 * multiplicities take for a motor, and a canopy has no cluster of its own —
 * so the two cannot drift. An empty slot is 1: a canopy not yet placed rides
 * in no pod.
 */
function deviceInstances(tree: RocketTree, device: ComponentNode | null): number {
  return device?.id ? mountMotorCount(tree, device.id) : 1;
}

/**
 * Is the weight that comes down PINNED against a change of canopy in this slot?
 *
 * A mass override that "includes everything inside" replaces the whole
 * subtree's mass with one number, so under it a heavier or lighter canopy
 * changes nothing the kernel flies — measured, a stage pinned at 2.5 kg weighs
 * 2.5000 kg with a 0.1 kg chute in it and 2.5000 kg with a 0.9 kg one — while
 * `componentInfo(chute).mass` still answers the chute's own 0.1. Substituting
 * then rated every candidate against a weight the flight will never have
 * (audit 2026-09-22). Every RASAero `.CDX1` stating a launch weight pins its
 * stages this way, and "Use instead of everything inside" does it by hand.
 *
 * With a chute in the slot, it is pinned when an ancestor suppresses its mass
 * — `suppressingAncestor`, the kernel's own two-condition rule. An EMPTY slot
 * has no node to ask, so it is pinned only when EVERY stage it could be added
 * to — each stage of `scope` — pins its subtree: wherever the canopy goes, the
 * weight is the override. Anything short of that weighs the candidate, which
 * errs heavy, the safe direction for a canopy.
 */
function slotMassPinned(
  tree: RocketTree,
  device: ComponentNode | null,
  scope: readonly ComponentNode[],
): boolean {
  if (device?.id) {
    return suppressingAncestor(tree, device.id, 'overrideSubcomponentsMass', 'overrideMass') !== null;
  }
  const stageNodes = scope.filter((n) => n.type === 'stage');
  // The same two conditions, a finite override among them (audit row 522).
  return stageNodes.length > 0 && stageNodes.every(
    (st) => st['overrideSubcomponentsMass'] === true && num(st, 'overrideMass') !== null);
}

/**
 * Build one band's advice.
 *
 * THE SUBSTITUTION (requirement B, and the subtle half of this feature). The
 * chute already in the design is inside `massEmpty`, and therefore inside the
 * recovery weight. Swapping it for a different canopy changes the very weight
 * being sized against, so each candidate is weighed as
 *
 *     recoveryMass - (the chute in that slot now) + (this candidate)
 *
 * This is ONE EXACT SUBSTITUTION, not an iteration: the two masses are known
 * numbers, so the result is closed-form and converged on the first evaluation.
 * There is nothing to iterate — the candidate's mass does not depend on the
 * rate it produces.
 *
 * It is not a rounding correction either. A Fruity Chutes 96 in Classic
 * Elliptical weighs 851 g; on a 3 kg rocket that is a 28 % mass swing and 13 %
 * on the descent rate. Ignoring it is the difference between a canopy that
 * makes the band and one that misses it.
 *
 * When either mass is unknown the substitution is skipped for that candidate
 * rather than half-applied: subtracting the old canopy without adding the new
 * one understates the rocket, and understating buys a canopy that is too small
 * — the direction that breaks airframes.
 *
 * AN EMPTY SLOT IS NOT AN UNKNOWN ONE (audit 2026-09-22). It holds nothing, so
 * its `currentMass` is 0 and every candidate is weighed with its whole own
 * mass added. It used to pass null — "unknown" — which skipped the
 * substitution and rated every candidate WITHOUT its own mass: on the owner's
 * 8.786 kg at sea level with no main in the design, b2's CRT-080 L (964 g)
 * was listed at 19.25 ft/s and lands at 20.28, past the landing limit, and
 * the main band counted 34 canopies where 33 make it.
 *
 * UNDER A PINNED MASS THERE IS NOTHING TO SUBSTITUTE (audit 2026-09-22): when
 * a mass override above the slot covers everything inside it, swapping the
 * canopy changes nothing the kernel flies, so every candidate is rated at the
 * recovery weight as it stands — see `slotMassPinned`.
 */
function bandAdvice(
  role: DeviceRole,
  band: Band,
  opts: {
    massKg: number;
    rho: number;
    boreM: number | null;
    device: ComponentNode | null;
    otherDevice: ComponentNode | null;
    currentMass: number | null;
    /** A mass override above this slot covers it — see `slotMassPinned`. */
    massPinned: boolean;
    /** Canopies this slot deploys at once — see `deviceInstances`. */
    instances: number;
    /** Drag area (m^2) of other parachutes expected to be deployed alongside the replacement. */
    otherCdA?: number;
    canopies: readonly Preset[];
    fitFor: (preset: Preset) => RecoveryFit;
  },
): BandAdvice {
  const { massKg, rho, boreM, device, otherDevice, currentMass, massPinned, instances, canopies, otherCdA = 0 } = opts;

  // --- the size line -------------------------------------------------------
  // Quoted at the Cd the chute in THIS slot FLIES, when the slot holds one — it
  // is the number they are already flying: the Cd it states, or, when it states
  // none, the kernel's automatic 0.8 (ComponentFactory calls setCD only for a
  // finite cd; flownRecoveryDevices reports it as "0.80 (auto)"). An EMPTY
  // slot borrows the design's other chute's Cd, which is still their own
  // fabric; failing that, the kernel's 0.8. A diameter with no Cd beside it is
  // not an answer, so the source travels with it — and so does the SPILL HOLE
  // of the chute the Cd came from, folded into the quoted Cd (see
  // `ventFactor`), because a rated figure is referenced to the vented area.
  //
  // A slot holding a chute with no Cd used to borrow the other chute's too,
  // though it flies at 0.8: beside a Cd 2.2 main, a hand-added drogue was sized
  // at 2.2, and a drogue built to that size, flown as the design stands,
  // descends about 1.66 times the target rate (review of board Tier 1 row 31,
  // 2026-09-24). makeNode writes no Cd, and 217 of the 473 catalogue canopies
  // carry none, so that was the common case, not a rare one.
  const own = num(device, 'cd');
  const other = num(otherDevice, 'cd');
  let cdNominal: number;
  let cdSource: BandAdvice['cdSource'];
  let vent: number;
  if (device !== null) {
    // Its own hole scales even the automatic 0.8: engineTree vents
    // KERNEL_DEFAULT_CD exactly as it vents a typed Cd (tree/treeModel.ts).
    cdNominal = own ?? DEFAULT_CANOPY_CD;
    cdSource = own !== null ? 'this device' : 'automatic';
    vent = ventFactor(device);
  } else if (other !== null) {
    // The vent travels with the Cd it was measured against — from the SAME
    // chute, never a mix of one canopy's coefficient and another's hole.
    cdNominal = other;
    cdSource = 'the design’s other chute';
    vent = ventFactor(otherDevice);
  } else {
    // No chute in the slot: the kernel's 0.8 is not a manufacturer's figure
    // and implies no vent.
    cdNominal = DEFAULT_CANOPY_CD;
    cdSource = 'default';
    vent = 1;
  }
  const cd = cdNominal * vent;
  const usableCd = cd > 0 && Number.isFinite(cd);
  // The size line uses the recovery weight AS THE DESIGN STANDS. A canopy that
  // has not been chosen has no mass to substitute, so there is nothing honest
  // to swap; the candidate list below is where the substitution belongs.
  // Subtract the drag of co-deployed canopies that stay in place, then share
  // the remaining required drag across this slot's instances (PER CANOPY).
  const remainingCdA = 2 * massKg * G0 / (rho * band.target ** 2) - otherCdA;
  const companionRate = remainingCdA <= 0 ? descentRate(massKg, otherCdA, rho) : undefined;
  const diameter = usableCd && companionRate === undefined ? Math.sqrt(Math.max(0,
    diameterForRate(massKg, cd, rho, band.target) ** 2 - 4 * otherCdA / (Math.PI * cd)) / instances) : null;

  // --- the candidates ------------------------------------------------------
  interface Scored extends RecoveryFit { p: Preset; rate: number }
  const scored: Scored[] = [];
  for (const p of canopies) {
    const cdA = canopyCdA(p);
    if (cdA === null) continue;
    const cm = presetMass(p);
    // Every instance of the slot's canopy is swapped, so the substitution and
    // the drag area both scale with `instances`.
    const m = massPinned ? massKg
      : cm !== null && currentMass !== null ? massKg + instances * (cm - currentMass) : massKg;
    if (!(m > 0)) continue;
    const rate = descentRate(m, instances * cdA + otherCdA, rho);
    if (!Number.isFinite(rate) || rate < band.min || rate > band.max) continue;
    scored.push({ p, rate, ...opts.fitFor(p) });
  }
  const inBand = scored.length;
  const kept = scored.filter((s) => s.fits);
  const excludedForFit = inBand - kept.length;

  // --- collapse the fabric-weight variants of one canopy -------------------
  // The survivor of a family is the row we can VERIFY fits (an unverified row
  // being preferred would make the whole fit filter cosmetic), then the
  // lighter one — lighter packs smaller and, under the substitution above,
  // descends slightly slower, which is the forgiving direction.
  const families = new Map<string, { best: Scored; count: number }>();
  for (const s of kept) {
    const key = familyKey(s.p);
    const prev = families.get(key);
    if (!prev) { families.set(key, { best: s, count: 1 }); continue; }
    prev.count += 1;
    const better = (a: Scored, b: Scored): boolean => {
      if (a.known !== b.known) return a.known;
      // Under an estimated bore: a published size that fits it, then an unpublished size, then one beyond it.
      const estimate = (s: Scored): number => !s.estimatedBore ? 0 : s.beyondEstimatedBore ? 2
        : numOrNull(s.p, 'packedDiameter') !== null && numOrNull(s.p, 'packedLength') !== null ? 0 : 1;
      if (estimate(a) !== estimate(b)) return estimate(a) < estimate(b);
      return (presetMass(a.p) ?? Infinity) < (presetMass(b.p) ?? Infinity);
    };
    if (better(s, prev.best)) prev.best = s;
  }
  const mergedVariants = kept.length - families.size;

  // --- order, then spread across manufacturers -----------------------------
  // A drogue above DEFAULT_SAFETY_LIMITS.maxDrogueDescentRate goes LAST, not away: the owner's
  // band reaches 75 ft/s and the app's launch report cautions above 70, and
  // the resolution he can act on is to see both facts on the same line.
  const ranked = [...families.values()].sort((a, b) => {
    if (!!a.best.beyondEstimatedBore !== !!b.best.beyondEstimatedBore) return a.best.beyondEstimatedBore ? 1 : -1;
    const fa = band.warnAbove !== null && a.best.rate > band.warnAbove ? 1 : 0;
    const fb = band.warnAbove !== null && b.best.rate > band.warnAbove ? 1 : 0;
    if (fa !== fb) return fa - fb;
    const da = Math.abs(a.best.rate - band.target);
    const db = Math.abs(b.best.rate - band.target);
    if (Math.abs(da - db) > 1e-9) return da - db;
    return a.best.p.partNo.localeCompare(b.best.p.partNo);
  });

  // Round-robin by manufacturer: every company gets its best line before any
  // company gets a second. Five near-misses from one catalogue is a list that
  // looks like a search result, not a recommendation.
  const byMfr = new Map<string, typeof ranked>();
  for (const r of ranked) {
    const k = mfrKey(r.best.p.manufacturer);
    const list = byMfr.get(k);
    if (list) list.push(r); else byMfr.set(k, [r]);
  }
  const picked: typeof ranked = [];
  for (const beyondEstimate of [false, true]) {
    for (let round = 0; round < PER_MANUFACTURER_LIMIT && picked.length < LIST_LIMIT; round++) {
      for (const list of byMfr.values()) {
        if (picked.length >= LIST_LIMIT) break;
        const r = list[round];
        if (r && !!r.best.beyondEstimatedBore === beyondEstimate) picked.push(r);
      }
    }
  }
  picked.sort((a, b) => ranked.indexOf(a) - ranked.indexOf(b));

  const candidates: Candidate[] = picked.map(({ best, count }) => ({
    manufacturer: best.p.manufacturer,
    partNo: best.p.partNo,
    description: best.p.description,
    // Finite by now: canopyCdA refused any other diameter or Cd.
    diameter: best.p['diameter'] as number,
    cd: best.p['dragCoefficient'] as number,
    // Read as canopyCdA and the fit test above read them: a non-finite figure
    // is none (audit row 522).
    spillHoleDiameter: nnum(best.p, 'spillHoleDiameter', 0),
    mass: presetMass(best.p),
    packedDiameter: numOrNull(best.p, 'packedDiameter'),
    packedLength: numOrNull(best.p, 'packedLength'),
    rate: best.rate,
    ...(currentMass === 0 && !massPinned && presetMass(best.p) === null ? { massExcluded: true } : {}),
    ...(device && !massPinned && currentMass !== null && currentMass > 0 && presetMass(best.p) === null
      ? { keepsInstalledMass: true } : {}),
    fit: best.known ? 'fits' : 'unverified',
    fitReason: best.reason,
    packingNote: best.packingNote,
    flagged: band.warnAbove !== null && best.rate > band.warnAbove,
    variants: count,
  }));

  const otherRole = role === 'main' ? 'drogue' : 'main';
  return {
    role, boreM, band, diameter, cd, cdNominal, ventFactor: vent, cdSource, massKg, instances,
    ...(companionRate === undefined ? {} : { companionRate }),
    ...(device ? { deviceName: noteField(nameOr(device, 'Parachute')) } : {}),
    ...(usableCd ? {} : { reason: cdSource === 'the design’s other chute'
      ? `there is no ${role} parachute in this design, and the Cd it borrows from the ${otherRole} canopy is not greater than zero after its spill hole; check the ${otherRole} canopy's Cd and spill hole`
      : `the ${role} canopy needs an effective Cd greater than zero for sizing; check its Cd and spill hole` }),
    candidates, inBand, excludedForFit, mergedVariants,
    checkedFits: scored.filter((s) => s.checked).length,
    excludedFitReasons: [...new Set(scored.filter((s) => !s.fits).map((s) => s.reason))],
  };
}

/**
 * The whole answer for one design.
 *
 * Gated on `recoveryMass`: with no motor loaded there is no recovery weight,
 * so there is no canopy to recommend, and the panel says the same thing the
 * Recovery weight tile says rather than inventing a second vocabulary for the
 * same absence.
 */
export function recoverySizing(input: RecoverySizingInput): RecoverySizing {
  const { recovery, tree, deviceMass, presets, launch } = input;
  if (recovery.state === 'no-motor') return { state: 'no-motor' };
  if (recovery.state === 'unavailable') return { state: 'unavailable', reason: recovery.reason };

  const rho = siteAirDensity(launch, input.atmosphereModel);
  if (!(rho > 0)) return { state: 'unavailable', reason: 'the launch conditions give no air density' };

  // `recovery.mass` is ONE object's weight (`recoveryMass.ts`), so the devices
  // sized against it have to be that object's too — read over the stages that
  // come down together, not over the whole stack. The default is the
  // sustainer's group; the per-stage panel passes each booster group in turn.
  const scope = input.scope ?? sustainerScope(tree);
  const { main, drogue, coDeployedMains, coDeployedDrogues, earlierCanopies, uncertainCanopies, unconfirmedAltitudeCanopies,
    earlierUncountedMainCanopies, earlierUncountedDrogueCanopies, recordedOrder, provisionalOrder, streamerOnly, missedOpenings } =
    classifyRecoveryDevices(tree, scope, input.apogeeM, input.deployments);
  const openingEvidence = missedOpenings ? { missedOpenings } : {};
  if (streamerOnly) {
    return { state: 'unavailable', reason: 'this recovery group has no parachute set to deploy' };
  }
  if (recordedOrder && !main) {
    return { state: 'unavailable', reason: 'the last recovery group in the matching flight had no parachute', ...openingEvidence };
  }
  // Each canopy has to fit the bay it actually rides in.
  const boreM = recoveryBayBore(tree, main, scope);
  const drogueBoreM = recoveryBayBore(tree, drogue, scope);

  const canopies = presets.filter((p) => p.kind === 'Parachute');
  const companionCdA = (devices: ComponentNode[]) => devices.reduce((total, device) => {
    const diameter = Math.max(0, nnum(device, 'diameter', CANOPY_DIAMETER_FALLBACK));
    const cd = Math.max(0, nnum(device, 'cd', DEFAULT_CANOPY_CD)) * ventFactor(device);
    return total + deviceInstances(tree, device) * cd * Math.PI * diameter ** 2 / 4;
  }, 0);

  const limits = effectiveSafetyLimits(normalizeSafetyLimits(input.safetyLimits));
  const landing = limits.maxLandingRate;
  const preferred = limits.maxDrogueDescentRate;
  const caution = limits.warnDrogueDescentRate;
  // Keep the default sizing targets proportionate to the selected maximum or preferred rate.
  const mainBand = landing === MAIN_BAND.max ? MAIN_BAND : {
    ...MAIN_BAND, max: landing,
    min: landing * (MAIN_BAND.min / MAIN_BAND.max), target: landing * (MAIN_BAND.target / MAIN_BAND.max),
  };
  const drogueBand = preferred === DROGUE_BAND.warnAbove && caution === DROGUE_BAND.cautionTo ? DROGUE_BAND : {
    min: preferred * (DROGUE_BAND.min / DEFAULT_SAFETY_LIMITS.maxDrogueDescentRate),
    max: Math.min(caution, preferred * (DROGUE_BAND.max / DEFAULT_SAFETY_LIMITS.maxDrogueDescentRate)),
    target: preferred * (DROGUE_BAND.target / DEFAULT_SAFETY_LIMITS.maxDrogueDescentRate),
    warnAbove: preferred, cautionTo: caution,
  };
  const mainAdvice = bandAdvice('main', mainBand, {
    massKg: recovery.mass, rho, boreM, device: main, otherDevice: drogue,
    fitFor: recoveryFitFor(tree, main, scope),
    currentMass: main ? deviceMass(main) : 0,
    massPinned: slotMassPinned(tree, main, scope), instances: deviceInstances(tree, main), canopies,
    otherCdA: companionCdA([...(coDeployedMains ?? []), ...(earlierCanopies ?? [])]),
  });
  const excludedDrogueCanopies = drogue ? [...new Set([...(earlierCanopies ?? []), ...(earlierUncountedDrogueCanopies ?? [])])]
    .filter(canopy => canopy !== drogue && !coDeployedDrogues?.includes(canopy)) : [];
  const drogueAdvice = bandAdvice('drogue', drogueBand, {
    massKg: recovery.mass, rho, boreM: drogueBoreM, device: drogue, otherDevice: main,
    fitFor: recoveryFitFor(tree, drogue, scope),
    currentMass: drogue ? deviceMass(drogue) : 0,
    massPinned: slotMassPinned(tree, drogue, scope), instances: deviceInstances(tree, drogue), canopies,
    otherCdA: companionCdA(coDeployedDrogues ?? []),
  });
  for (const [advice, device] of [[mainAdvice, main], [drogueAdvice, drogue]] as const) {
    const bay = recoveryBays(tree, device, scope)[0];
    if (bay && assumedPackingWall(tree, bay)) advice.estimatedBore = true;
  }

  return {
    state: 'ok',
    massKg: recovery.mass,
    rho,
    // The altitude the density above was evaluated at — `padAir`'s clamp, so
    // the clause the panel prints and the air it sized in are one site.
    elevationM: padAir(launch).altitudeM,
    siteRateFactor: Math.sqrt(SEA_LEVEL_DENSITY / rho),
    boreM,
    main: mainAdvice,
    drogue: drogueAdvice,
    ...openingEvidence,
    ...(recordedOrder ? { recordedOrder } : {}),
    ...(provisionalOrder ? { provisionalOrder } : {}),
    ...(coDeployedMains ? { coDeployedMainCount: [main!, ...coDeployedMains]
      .reduce((total, device) => total + deviceInstances(tree, device), 0) } : {}),
    ...(earlierCanopies ? { earlierMainCanopies: earlierCanopies.map(n => noteField(nameOr(n, 'Parachute'))) } : {}),
    ...(excludedDrogueCanopies.length ? { excludedDrogueCanopies: excludedDrogueCanopies.map(n => noteField(nameOr(n, 'Parachute'))) } : {}),
    ...(earlierUncountedMainCanopies ? { excludedEarlierMainCanopies: earlierUncountedMainCanopies.map(n => noteField(nameOr(n, 'Parachute'))) } : {}),
    ...(coDeployedDrogues ? { drogueCompanions: coDeployedDrogues.map(n => noteField(nameOr(n, 'Parachute'))) } : {}),
    ...(uncertainCanopies ? { uncertainMainCanopies: uncertainCanopies.map(n => noteField(nameOr(n, 'Parachute'))) } : {}),
    ...(unconfirmedAltitudeCanopies ? { unconfirmedAltitudeMainCanopies: {
      names: unconfirmedAltitudeCanopies.map(n => noteField(nameOr(n, 'Parachute'))),
      knownApogee: Number.isFinite(input.apogeeM),
    } } : {}),
  };
}
