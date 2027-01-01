import { noteField } from '../services/noteField.js';
import { INITIAL_UNITS, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import type { ComponentNode, ComponentPosition, RocketTree } from '@online-openrocket/engine';
import {
  classLabel, fitsMount, nearestCommonClass,
} from '../services/motorDb.js';
import { includedMotorFigures, OVERRIDE_INCLUDES_MOTOR, STATED_STAGE_FIGURES } from '../services/statedLaunchWeight.js';
import { hasAssumedMotorBore } from '../services/assumedBore.js';
import { kernelDefault, kernelNum, KERNEL_DEFAULT_FIN_POINTS } from './kernelDefaults.js';
import { finCoordinateProblem, finOutlineProblem, kernelFinPoints, MAX_FIN_POINT_M, MAX_FIN_OUTLINE_POINTS, type FinOutlinePoint } from './finOutline.js';
import { ancestorsOf, motorMounts, mountName, nameOr } from './treeModel.js';
import { absoluteStations, axialLength, positionOf, startFromPosition, type AbsoluteStation } from './position.js';
import { lookupTable } from '../services/xmlUtil.js';
import { TUBE_HOLE_DEFAULTS } from './tubeHoles.js';
import { combinedFinOutlineProblem, limitPatch } from './sanitize.js';
import { customSurfaceRoughnessLimit, MAX_DIMENSION_M, surfaceFinishPresetLabel, surfaceRoughnessLabel } from './schema.js';
import { clusterOffsets } from './cluster.js';
import { resolveTransitionRadii } from './transitionRadii.js';
import { profileRadius } from './shapeProfile.js';
import { isTailCone, noseEnds } from './tailCone.js';
// Under its old local name: this module's field walk carried a private copy
// of numOrNull until 2026-09-22, and ten call sites read it as `num`.
import { numOpt, numOrNull as num } from './nodeNum.js';

/**
 * Scale a whole rocket by one factor — the "upscale/downscale a plan" workflow
 * (Eric, issues-2026-08-31a; researched in docs/research/scale-tool-research-
 * 2026-08-31.md; "I say go - build it", issues-2026-08-31c).
 *
 * WHY THIS IS A KEY LIST AND NOT A SCHEMA WALK
 * --------------------------------------------
 * `schema.ts`'s FIELDS table looks like the natural driver — every length is
 * declared `unit: 'mm' | 'm'`. It is the wrong driver twice over:
 *
 *  - It is INCOMPLETE. `ComponentNode` carries an open index signature, and the
 *    file importers write length-valued keys the schema never declares:
 *    a freeform fin's whole planform (`points`), ring/coupler/bulkhead
 *    `outerRadius` and `innerRadius`, `foreShoulderThickness`,
 *    `aftShoulderThickness`, `instanceSeparation` on rings and lugs,
 *    `filletRadius`, `overrideCGX`, and `radialPosition` on mass components,
 *    recovery gear, tube couplers, centering rings, bulkheads and engine blocks.
 *    A FIELDS-driven scaler leaves every freeform fin unchanged — which is
 *    Eric's own primary workflow — and puts original-size centering rings
 *    inside a doubled airframe.
 *  - It contains lengths that are NOT rocket geometry. `deployAltitude` is
 *    declared `unit: 'm'` and is an altitude AGL; scaling it moves the
 *    deployment of every altimeter-triggered chute.
 *
 * So the lists below are explicit, per type, and a key is scaled when it is
 * PRESENT as a number, or when it is absent and the kernel flies a CONSTANT for
 * it (tree/kernelDefaults.ts) — a tube with no length is 300 mm, and scaling
 * it means writing 300·k. The distinction matters: absence is a value in this
 * tree where it means AUTOMATIC — an absent transition radius copies the
 * neighbour, an absent ring radius sizes itself off the parent, an absent
 * tube-fin radius is the touching-circle formula. Those have no constant, so
 * they stay absent; writing `k × (value ?? placeholder)` would freeze each into
 * an explicit number and change the design. Scaling present keys ONLY was the
 * opposite error: a nose, tube and transition with no length came out of a 2x
 * scale 420 mm long, as they went in, under a dialog promising 840 (audit
 * 2026-09-30, on review).
 *
 * WHAT DOES NOT SCALE, AND WHY (Eric, issues-2026-08-31c)
 * ------------------------------------------------------
 * "things like camera shrouds and rail buttons can't 'scale' - a camera is
 * always the same size, it doesn't change. Rail buttons functionally only come
 * in preset sizes (micro, mini, 1010, 1515, unistrut)".
 *
 * The rule that generalises: a part whose size is set by something OUTSIDE the
 * rocket keeps its size and only moves to its new station. That is the camera
 * shroud (the camera is the camera), the rail button (the rail is the rail),
 * and — the same argument, extended here — a launch lug's BORE, which is set
 * by the launch rod, though its length is a design choice and does scale.
 *
 * Angles, counts, densities, drag coefficients, surface finish, cluster
 * spacing (a ratio, already scale-free), motor selection, deployment and
 * separation settings, and the pad conditions are all untouched.
 *
 * ONE PLACE THE RESULT IS DELIBERATELY NOT GEOMETRICALLY SIMILAR
 * -------------------------------------------------------------
 * Densities are left alone, so every SOLID part's mass follows its volume and
 * goes as k³ — measured exactly on the app's default rocket, nose/tube/fins/
 * mount all land on 8.000x at k = 2. A parachute does not: its canopy is a
 * SURFACE density and its lines a LINE density, so the canopy goes as k² and
 * the lines as k (7.976 g -> 25.424 g at k = 2, not 63.8 g). Until 2026-10-01
 * the lines of a chute with no stated line length stayed 0.3 m long through a
 * scale (22.184 g here), which is every chute the Add menu makes.
 *
 * That is correct for a real build — nobody buys thicker ripstop for a bigger
 * rocket — but it means a design carrying recovery gear is NOT exactly
 * similar, and its stability in calibers shifts a little (2.409 -> 2.276 cal
 * on that same rocket). `scaleRocket.test.ts` pins both halves: exact
 * similarity for a structure-only design, and the recovery exception.
 */

/**
 * Length-valued keys per component type, multiplied by k: a present value, or
 * an absent one's kernel constant (see above).
 *
 * Keys NOT in a list are deliberate, and the ones a reader will ask about are
 * commented where they are omitted.
 */
const LENGTH_KEYS: Record<string, readonly string[]> = lookupTable<readonly string[]>({
  nosecone: ['length', 'aftRadius', 'thickness',
    'shoulderRadius', 'shoulderLength', 'shoulderThickness'],
  // foreRadius/aftRadius absent = AUTOMATIC: no kernel constant, so they stay absent.
  transition: ['length', 'foreRadius', 'aftRadius', 'thickness',
    'foreShoulderRadius', 'foreShoulderLength', 'foreShoulderThickness',
    'aftShoulderRadius', 'aftShoulderLength', 'aftShoulderThickness'],
  // motorOverhang is how far the MOTOR protrudes past the tube — retention
  // practice (~6 mm), referenced to the motor, not the airframe. Not scaled.
  bodytube: ['length', 'outerRadius', 'thickness', 'maxMotorLength'],
  // N045: fabrication dimensions follow the tube's geometric scale; clocks and count stay put.
  tubehole: ['holeDiameter', 'holePosition'],
  trapezoidfinset: ['rootChord', 'tipChord', 'sweep', 'height', 'thickness',
    'airfoilLeDiamond', 'airfoilTeDiamond', 'finLeRadius',
    'tabHeight', 'tabLength', 'tabOffset', 'filletRadius'],
  // `points` is the whole planform and is handled separately below.
  freeformfinset: ['thickness',
    'airfoilLeDiamond', 'airfoilTeDiamond', 'finLeRadius',
    'tabHeight', 'tabLength', 'tabOffset', 'filletRadius'],
  ellipticalfinset: ['rootChord', 'height', 'thickness',
    'airfoilLeDiamond', 'airfoilTeDiamond', 'finLeRadius',
    'tabHeight', 'tabLength', 'tabOffset', 'filletRadius'],
  // outerRadius absent = the touching-circle formula, which scales itself.
  tubefinset: ['length', 'outerRadius', 'thickness'],
  innertube: ['length', 'outerRadius', 'thickness', 'radialPosition', 'maxMotorLength'],
  tubecoupler: ['length', 'thickness', 'outerRadius', 'innerRadius', 'radialPosition'],
  centeringring: ['length', 'outerRadius', 'innerRadius', 'instanceSeparation', 'radialPosition'],
  bulkhead: ['length', 'outerRadius', 'instanceSeparation', 'radialPosition'],
  engineblock: ['length', 'thickness', 'outerRadius', 'radialPosition'],
  // A lug's BORE is the launch rod's diameter — 1/8", 3/16", 1/4" — and rods
  // do not scale. Its length is a design choice and does.
  launchlug: ['length', 'instanceSeparation'],
  // A rail button is a catalogue part (micro / mini / 1010 / 1515 / unistrut).
  // The SPACING between a pair is an airframe span and does scale.
  railbutton: ['instanceSeparation'],
  // spillHoleDiameter must track `diameter` — the effective-Cd model is
  // cd·(1−(d/D)²), so only the ratio matters, and scaling both preserves it.
  // The packed size is the cylinder the device's mass sits in, inside a bay
  // that grows with the airframe — scaled as a mass component's is.
  parachute: ['diameter', 'spillHoleDiameter', 'lineLength', 'packedLength', 'packedRadius', 'radialPosition'],
  streamer: ['stripLength', 'stripWidth', 'packedLength', 'packedRadius', 'radialPosition'],
  shockcord: ['cordLength', 'packedLength', 'packedRadius', 'radialPosition'],
  masscomponent: ['length', 'radius', 'radialPosition'],
  // A camera shroud is sized by the camera inside it. Nothing here.
  fairing: [],
  // A protuberance is a bump the user typed dimensions for rather than a
  // catalogue part, so it scales with the airframe it is on.
  protuberance: ['width', 'height', 'length'],
  podset: ['radiusOffset'],
  parallelstage: ['radiusOffset'],
  // nozzleExitDiameter is the MOTOR's nozzle, used for power-on base drag.
  stage: [],
});

/** Types whose own geometry is fixed hardware — they move, they do not grow. */
const FIXED_SIZE = new Set(['fairing', 'railbutton']);

/** Mass keys — scaled only on parts whose geometry actually scaled. */
const MASS_KEYS = ['mass', 'overrideMass'] as const;

/**
 * The exponent a PINNED mass scales by, per type.
 *
 * It has to match how the same part's COMPUTED mass scales, or a design where
 * the user pinned a weight behaves differently from one where they did not —
 * and a preset pins one automatically (`presets.presetPatch` writes
 * `overrideMass` for any catalogue row carrying a mass, which most parachutes
 * do). Densities are untouched by the scale, so:
 *   - a solid part is a volume: k³
 *   - a canopy or a streamer is a SURFACE density on an area: k²
 *   - a shock cord is a LINE density on a length: k
 *   - a launch lug keeps its bore and wall; only its length scales: k
 * Getting this wrong is not subtle — a catalogued 85 g chute came out at 680 g
 * instead of 340 g, while the summary printed beside it said recovery gear does
 * not go as the cube.
 */
const MASS_EXPONENT: Record<string, number> = lookupTable({
  parachute: 2,
  streamer: 2,
  shockcord: 1,
  launchlug: 1,
});

export interface ScaleResult {
  /** Applied factor, also used for inactive configuration snapshots. */
  factor: number;
  tree: RocketTree;
  /** Notice lines, headline first (NoticeBar shows only line 1 collapsed). */
  notes: string[];
  /** Component-specific advisories, without whole-design guidance. */
  componentNotes?: string[];
  /**
   * Something in `notes` needs the user to act — a loaded motor that no longer
   * fits the scaled bore, or a mount left off-class. The caller raises the
   * notice severity on this, so the bar opens itself instead of hiding the
   * warning behind a collapsed headline.
   */
  needsAttention: boolean;
}

/**
 * What to do with ONE motor mount.
 *
 * `'scaled'`  leave the geometric result alone (the default).
 * `'nearest'` put it on the nearest standard casing size.
 * `{ boreMm }` put it on a size the user picked, standard or not.
 *
 * Stored as a discriminated choice rather than a bare number so that
 * `'nearest'` keeps TRACKING the factor as the user retypes it. A number
 * captured at the moment of choosing would silently stop being the nearest
 * size the next time the factor moved.
 */
export type MountChoice = 'scaled' | 'nearest' | { boreMm: number };

export interface ScaleOptions {
  units?: UnitSelection;
  /**
   * After scaling, snap every motor mount's bore to the nearest standard motor
   * size. Off by default: the scaled tube is the honest geometric answer, and
   * the summary says which class it landed near either way.
   *
   * This is the MASTER default (the owner's word: "keep the snap to nearest
   * motor size toggle for people who do not know what they want"). A per-mount
   * entry in `mountChoices` overrides it for that mount.
   */
  snapMounts?: boolean;
  /**
   * Per-mount size decisions, by mount id — the owner's 2026-09-01a request.
   * His case: a 4 in LOC IV upscaled to a 7.51 in tube wants a 75 mm mount by
   * arithmetic, and most people would build 98 mm in a rocket that size. The
   * nearest size is a recommendation, not an answer.
   */
  mountChoices?: Record<string, MountChoice>;
  /** Motor diameters currently assigned, by mount id (m), for the fit report. */
  assignedMotorDiameters?: Record<string, number>;
}

/** Greatest body diameter (m). A body selection still resolves radii against the whole tree. */
export function maxBodyDiameter(tree: RocketTree, include?: (node: ComponentNode) => boolean): number {
  return maxResolvedBodyDiameter(resolveTransitionRadii(tree), include);
}

/** Measure a tree whose automatic transition radii have already been resolved. */
export function maxResolvedBodyDiameter(tree: RocketTree, include?: (node: ComponentNode) => boolean): number {
  let r = 0;
  const walk = (nodes: ComponentNode[]) => {
    for (const n of nodes) {
      const t = n.type as string;
      // The radius each flies: a tube or nose with none is the kernel's 12 mm,
      // not 0. Resolve automatic transition ends too, including the kernel's
      // 25 mm fallback where there is no neighbour.
      if (!include || include(n)) {
        if (t === 'bodytube') r = Math.max(r, kernelNum(n, 'outerRadius'));
        else if (t === 'nosecone') r = Math.max(r, kernelNum(n, 'aftRadius'));
        else if (t === 'transition') {
          r = Math.max(r, num(n, 'foreRadius') ?? 0, num(n, 'aftRadius') ?? 0);
        }
      }
      walk(n.children ?? []);
    }
  };
  walk(tree.components);
  return r * 2;
}

/**
 * Total nose-to-tail length (m) of the CORE axial chain, stages summed.
 *
 * Does not descend into a pod set or a parallel booster: those hang off the
 * side and their own nose cones and tubes are not part of the rocket's length.
 * Adding them made the dialog's headline read a strap-on design as core plus
 * every booster laid end to end.
 */
export function rocketLength(tree: RocketTree): number {
  const CHAIN = new Set(['nosecone', 'bodytube', 'transition']);
  const OFF_AXIS = new Set(['podset', 'parallelstage']);
  let total = 0;
  const walk = (nodes: ComponentNode[]) => {
    for (const n of nodes) {
      const t = n.type as string;
      if (OFF_AXIS.has(t)) continue;
      // The kernel's length: a cleared one is its type's default, not 0.
      if (CHAIN.has(t)) total += axialLength(n);
      walk(n.children ?? []);
    }
  };
  walk(tree.components);
  return total;
}

/**
 * A motor mount's wall (m). ONE definition, because the bore reader and the
 * snap writer disagreeing about what an absent thickness means put the snapped
 * tube 1 mm off the class it reported: the reader assumed the kernel's 0.5 mm
 * default and the writer assumed none.
 *
 * An absent one is the kernel's for the mount's own type — an inner tube's
 * 0.5 mm, a min-diameter body tube's 0.3 mm (with its 12 mm radius below, not
 * the inner tube's 9.5) — and the inner tube's for a parent that has none.
 */
const mountWall = (n: ComponentNode): number =>
  num(n, 'thickness') ?? kernelDefault(n.type as string, 'thickness') ?? 0.0005;

/**
 * A SOLID body tube (Solid (filled)), which has no bore at any size. A case
 * airframe is not one: its bore is its outside, which no wall moves.
 */
const isSolidTube = (n: ComponentNode): boolean =>
  n['caseAirframe'] !== true && n.type === 'bodytube' && n['filled'] === true;

/**
 * A motor mount's bore (m): outer radius less wall, or the outer radius for a
 * case airframe — and none for a SOLID body tube (Solid (filled)), whatever wall
 * it states: BodyTube.getInnerRadius, and so getMotorMountDiameter, is 0 when
 * filled. Read through that wall, a solid 60 mm rod with a 1 mm wall had a
 * 58 mm bore in the Scale dialog, the motor browser's fit, the recovery bay and
 * a .rkt's <MotorDia>. A case airframe keeps its outside: that branch never
 * reads the wall.
 */
export function mountBore(n: ComponentNode): number {
  // A coupler's absent radius is automatic (the bore it sits in): no constant,
  // so it keeps the inner tube's placeholder, as it always has.
  const or = num(n, 'outerRadius') ?? kernelDefault(n.type as string, 'outerRadius') ?? 0.0095;
  if (n['caseAirframe'] === true) return or * 2;
  if (isSolidTube(n)) return 0;
  return (or - mountWall(n)) * 2;
}

/**
 * The outer radius a mount needs in order to HAVE a given bore — the exact
 * inverse of `mountBore`, `caseAirframe` branch included.
 *
 * The snap writer used to hard-code `bore/2 + wall`, which is only the
 * non-case branch. Nothing reached the other one today (a `caseAirframe` flag
 * is written on body tubes, and a body tube is never snapped), so it was a
 * split held shut by call-site geometry rather than by the code — the same
 * shape of latent bug that put a snapped tube 1 mm off the class it reported.
 * Writing the inverse next to the reader means the next thing that makes a
 * case-airframe mount snappable cannot re-open it. (A SOLID tube's bore is 0
 * at any outer radius, so it has no inverse; only inner tubes are snapped, and
 * an inner tube is never solid.)
 */
function outerRadiusForBore(n: ComponentNode, boreM: number): number {
  if (n['caseAirframe'] === true) return boreM / 2;
  return boreM / 2 + mountWall(n);
}

/** Largest outer radius that keeps every tube in an inner mount inside the parent. */
function mountOuterRoom(mount: ComponentNode, parentRadius: number): number {
  const radial = Math.max(0, num(mount, 'radialPosition') ?? 0);
  const angle = num(mount, 'radialDirection') ?? 0;
  const cluster = typeof mount['cluster'] === 'string' ? mount['cluster'] : undefined;
  const offsets = clusterOffsets(cluster, 1, num(mount, 'clusterScale') ?? 1,
    num(mount, 'clusterRotation') ?? 0, { radialDirection: angle });
  if (offsets.every(({ y, z }) => y === 0 && z === 0)) return Math.max(0, parentRadius - radial);
  if (radial >= parentRadius) return 0;
  const y = radial * Math.cos(angle);
  const z = radial * Math.sin(angle);
  // Each centre is a fixed radial offset plus a pattern offset linear in
  // radius. The feasible radii therefore form an interval containing zero.
  let lo = 0;
  let hi = parentRadius;
  for (let i = 0; i < 48; i++) {
    const r = (lo + hi) / 2;
    if (offsets.every(off => Math.hypot(y + r * off.y, z + r * off.z) + r <= parentRadius)) lo = r;
    else hi = r;
  }
  return lo;
}

/**
 * How close a scaled bore has to be to a standard casing size to count as
 * being ON it. One constant: the same test was written out four times across
 * two files, so changing it meant four coordinated edits and one miss made the
 * dialog's list disagree with its own checkbox.
 */
const CLASS_TOLERANCE_MM = 0.05;

export interface MountPreview {
  id: string;
  name: string;
  /** Bore before and after, in mm. */
  boreMm: number;
  scaledBoreMm: number;
  /** Nearest standard motor size to the scaled bore (mm). */
  nearestMm: number;
  /** The bore the user will really get, given the snap setting and mount type. */
  finalBoreMm: number;
  /** Is the scaled bore already a standard casing size? */
  onStandardClass: boolean;
  /** Can snapping do anything here — an inner tube that is not already on a class? */
  snappable: boolean;
  /**
   * Can the user pick a size for this mount at all? Every mount that is not
   * the airframe, INCLUDING one already sitting on a standard class — an
   * on-class mount is `snappable: false` because the toggle has nothing to do
   * there, but "my 75 mm scaled mount should be a 98" is exactly the case the
   * owner reported, so the pulldown must still be offered.
   */
  choosable: boolean;
  /**
   * The bore this mount is being RESIZED to (mm), or null to leave the scaled
   * tube alone. One decision, resolved here from the per-mount choice and the
   * global toggle, and consumed by both the writer and the summary — the
   * previous shape re-derived "should this be snapped" in the writer as well.
   */
  targetBoreMm: number | null;
  /**
   * What is going to happen to this mount, decided ONCE.
   *
   * The dialog's list, the post-apply notes and the notice severity each used
   * to re-derive this from `onStandardClass` / `snappable` / `isAirframe` in
   * their own words, and two of the three had already drifted apart: an
   * off-class airframe mount with the snap OFF was told by the dialog that it
   * was "left for you to resize" (true only when you asked for a snap) and by
   * the notes that it simply was not a standard size. One discriminant, three
   * consumers, so the next change to what counts as snapped cannot make the
   * dialog promise one outcome and the note report another.
   *
   * `solid` is a mount ticked Solid (filled): no bore at any size, so nothing
   * to size and no motor to lose. As `off-class` it offered "nearest is 6 mm"
   * for 0 mm, and the motor checks called a motor that never fitted it lost
   * and sent the reader to a motor browser that lists none for it.
   */
  verdict: 'on-class' | 'snapped' | 'airframe-left' | 'off-class' | 'resized' | 'solid' | 'assumed-bore';
  /** Outside diameter used for fit when the file gives no measured bore. */
  motorFitOutsideMm: number | null;
  /** Why an unchanged zero-bore mount cannot take a motor. */
  noBoreReason: 'filled' | 'wall' | null;
  /** The assigned motor's class (mm), when one is loaded. */
  motorMm: number | null;
  /** True when the mount IS the airframe (a body tube with motorMount) — never snapped. */
  isAirframe: boolean;
  /**
   * Does the assigned motor still fit the bore the user will actually get?
   * Snapping changes the answer: a mount scaled to just under a class and then
   * snapped UP to it fits again, and warning about it anyway trains people to
   * ignore the warning.
   */
  motorStillFits: boolean;
  /**
   * Would the motor still fit if the snap were OFF — i.e. against the plain
   * scaled bore?
   *
   * This is what separates "the scale lost your motor" from "the SNAP lost
   * your motor", and the second one is fixable by clearing a checkbox. A
   * comment here used to assert the second case could not happen, on the
   * reasoning that snapping goes to the NEAREST class so anything the scaled
   * bore took the snapped bore takes too. That is false: `nearestCommonClass`
   * only ever answers with a COMMON class, while the motor database really
   * contains 10.5, 20, 32, 64, 81 and 161 mm classes. A 64 mm motor in a bore
   * scaled to 63.5 mm fits, and snapping that bore to the nearest common class
   * — 54 — loses it.
   */
  motorFitsUnsnapped: boolean;
  /**
   * The widest bore (mm) whose walls and all cluster instances fit within the
   * scaled parent bore, including the mount's radial offset and any shoulder
   * overlap. Null when the parent bore cannot be measured.
   *
   * Nothing bounded a chosen size before (audit 2026-09-22): a 380 mm custom
   * bore previewed as "resized" in a 98 mm rocket and applied a 190.8 mm-radius
   * motor tube inside a 49 mm-radius airframe, and the Standard sizes list and
   * the snap took an oversized class the same way. The dialog refuses a
   * CHOSEN size past this. The scaled size needs no check: it is the design's
   * own geometry, and fits exactly as well as it did before the scale.
   *
   * 0, never less, where that tube has no room for one: a SOLID tube has no
   * bore at all. The room came out as minus the mount's two walls there, and
   * the dialog printed "at most -3.2 mm" and seeded Custom… with -4 mm, which
   * Apply wrote as a negative outer radius.
   */
  maxBoreMm: number | null;
  /** Widest bore whose outer radius, including the scaled wall, meets the field limit. */
  hardMaxBoreMm: number;
  /**
   * The tube around this mount is SOLID (Solid (filled)) — why `maxBoreMm` is
   * 0, which the dialog says in words.
   */
  inSolidTube: boolean;
}

/** The parents whose bore a motor mount sits in (`mountBore` reads them as tubes). */
const TUBE_PARENTS = new Set(['bodytube', 'tubecoupler', 'innertube']);

export function mountBoreLimitMm(mount: MountPreview): number {
  const limit = Math.min(mount.hardMaxBoreMm, mount.maxBoreMm ?? Infinity);
  // A positive limit gets the same floating-point slack in the dialog and writer.
  return limit === 0 ? 0 : limit + 1e-6;
}

/**
 * What each motor mount becomes under `factor` — the dialog's live preview and
 * the ruling Eric gave for mounts: scale them like desktop does, then check
 * against the standard classes and ask, because "18 mm × 2.27 = 40.86 mm" is
 * not a motor you can buy (Apogee's own worked example).
 */
export function previewMounts(
  tree: RocketTree, factor: number, opts: ScaleOptions = {},
): MountPreview[] {
  const assigned = lookupTable(opts.assignedMotorDiameters ?? {});
  const snapMounts = opts.snapMounts ?? false;
  const choices = lookupTable(opts.mountChoices ?? {});
  const targetBore = (m: ComponentNode, scaledBoreMm: number): number | null => {
    if (m.type !== 'innertube') return null;
    const nearest = nearestCommonClass(scaledBoreMm);
    const onStandardClass = Math.abs(scaledBoreMm - nearest) < CLASS_TOLERANCE_MM;
    const choice = m.id && Object.hasOwn(choices, m.id) ? choices[m.id] : undefined;
    return choice === 'scaled' ? null
      : choice === 'nearest' ? nearest
        : typeof choice === 'object' ? choice.boreMm
          : snapMounts && !onStandardClass ? nearest
            : null;
  };
  const defaultEnds = new Map<ComponentNode, Set<string>>();
  resolveTransitionRadii(tree, (n, key) => {
    if (!defaultEnds.has(n)) defaultEnds.set(n, new Set());
    defaultEnds.get(n)!.add(key);
  });
  const scaleNodes = (nodes: ComponentNode[]): ComponentNode[] => nodes.map(n => {
    const scaled = scaleNode(n, factor);
    for (const key of defaultEnds.get(n) ?? []) {
      Object.assign(scaled, limitPatch(n, { [key]: round(0.025 * factor) }));
    }
    // Resolve automatic couplers from the enclosing sizes that Apply writes.
    // Each ancestor is resized before descending to its children.
    if (n['motorMount'] === true) {
      const target = targetBore(scaled, mountBore(scaled) * 1000);
      if (target !== null) Object.assign(scaled, limitPatch(n, { outerRadius: round(outerRadiusForBore(scaled, target / 1000)) }));
    }
    return { ...scaled, ...(n.children ? { children: scaleNodes(n.children) } : {}) };
  });
  const scaledTree = resolveTransitionRadii({ ...tree, components: scaleNodes(tree.components) });
  return motorMounts(tree).map((m) => {
    const boreMm = mountBore(m) * 1000;
    // NOT boreMm * factor. Whether a key scales is `scaleNode`'s decision, and
    // the preview must not take one of its own: when an absent wall stayed
    // absent through a scale (it now scales from the kernel's constant), the
    // product disagreed with the applied tree by 2·0.0005·(k−1) — "28.0 →
    // 56.0 mm" against a real 57.0 mm at k = 2. The same reader/writer split
    // `mountWall` closed on the snap path.
    //
    // It runs the REAL `scaleNode`, not a hand-kept twin of it. The twin had
    // to track LENGTH_KEYS by hand and omitted `scaleNode`'s round(), so the
    // preview and the applied tree already differed in the 1e-9 mm — a
    // docstring promising they "cannot disagree" resting on two functions
    // somebody remembers to keep in step. `scaleNode` scales keys `mountBore`
    // never reads, which costs nothing and cannot drift.
    const scaledMount = scaleNode(m, factor);
    const scaledBoreMm = mountBore(scaledMount) * 1000;
    const nearestMm = nearestCommonClass(scaledBoreMm);
    // The loaded motor's diameter, if it is a real one (audit row 522): a NaN
    // fitted no class, so the notes said "the NaN mm motor … no longer fits".
    const motorM = m.id ? num(assigned, m.id) : null;
    const motorMm = motorM !== null ? motorM * 1000 : null;
    // A min-diameter mount IS the airframe and is never snapped, so its bore
    // stays the scaled one whatever the checkbox says.
    const isAirframe = m.type !== 'innertube';
    const onStandardClass = Math.abs(scaledBoreMm - nearestMm) < CLASS_TOLERANCE_MM;
    // Snapping is only OFFERED, and only DONE, for an inner tube that is not
    // already on a class.
    const snappable = !isAirframe && !onStandardClass;
    // Offered wherever the mount is not the airframe, on-class or not.
    const choosable = !isAirframe;
    const choice = m.id && Object.hasOwn(choices, m.id) ? choices[m.id] : undefined;
    // ONE resolution of "what bore does this mount end up with", read by the
    // writer, the summary and the notice alike. A mount that IS the airframe is
    // never resized whatever is asked: resizing it would silently change the
    // rocket's skin and leave it discontinuous with the tube above.
    const targetBoreMm = targetBore(m, scaledBoreMm);
    const finalBoreMm = targetBoreMm ?? scaledBoreMm;
    // `airframe-left` means "you asked for a snap and this one could not take
    // it", so it is gated on snapMounts: with the box unticked nothing was
    // going to be snapped, and blaming the mount's airframe-ness for that is
    // an explanation of something that did not happen.
    // An explicitly CHOSEN size is 'resized' — the user asked for it, so the
    // copy must not call it a snap or complain that it is not standard. A
    // choice of 'nearest', or the global toggle, is still 'snapped'.
    // Gated on targetBoreMm, not on the choice alone: a mount that IS the
    // airframe refuses every choice, so asking for 98 mm there must NOT report
    // 'resized' - it has not been resized, and the note branch would then read
    // a null target. Found by the test, not by inspection.
    const chosenExplicitly = targetBoreMm !== null
      && choice !== undefined && choice !== 'scaled' && choice !== 'nearest';
    // A SOLID mount comes first: it is the airframe, so nothing resizes it, and
    // with no bore there is no class to be on, near or off.
    // A wall reaching the axis is also no bore; a requested resize can open
    // it, so judge the final bore (audit 2026-10-11, S4a-4).
    const motorFitOutsideMm = targetBoreMm === null && hasAssumedMotorBore(m)
      ? kernelNum(scaledMount, 'outerRadius') * 2000 : null;
    const noBoreReason = finalBoreMm <= 0 && motorFitOutsideMm === null ? (isSolidTube(m) ? 'filled' : 'wall') : null;
    const verdict: MountPreview['verdict'] = motorFitOutsideMm !== null ? 'assumed-bore'
      : noBoreReason ? 'solid'
      : chosenExplicitly ? 'resized'
        : onStandardClass && targetBoreMm === null ? 'on-class'
          : targetBoreMm !== null ? 'snapped'
            : snapMounts && isAirframe ? 'airframe-left'
              : 'off-class';
    const fits = (boreMm2: number) => motorMm === null || (motorFitOutsideMm !== null
      ? motorMm <= motorFitOutsideMm + 1e-9
      : fitsMount(boreMm2, { diameter: motorMm }));
    // The room inside the scaled host, less this mount's own walls —
    // `outerRadiusForBore` at a zero bore IS the wall, case-airframe branch
    // included. Both through the real `scaleNode`, as the bore above is.
    const ancestors = choosable && m.id ? ancestorsOf(scaledTree, m.id) : [];
    let inSolidTube = false;
    let stations: Map<string, AbsoluteStation> | undefined;
    // Physical bores have no printable-radius floor. An automatic coupler
    // follows its parent's bore, including zero, through any coupler ancestors.
    const boreRadius = (i: number, child: ComponentNode): number | null => {
      const host = ancestors[i];
      if (!host || host.type === 'stage') return null;
      if (isSolidTube(host) || ((host.type === 'nosecone' || host.type === 'transition') && host['filled'] === true)) {
        inSolidTube = true;
        return 0;
      }
      if (host.type === 'tubecoupler') {
        const outer = num(host, 'outerRadius') ?? boreRadius(i + 1, host);
        return outer === null ? null : Math.max(0, outer - mountWall(host));
      }
      if (host.type === 'nosecone' || host.type === 'transition') {
        const length = axialLength(host);
        const { fore, aft } = host.type === 'nosecone' ? noseEnds(host, kernelNum(host, 'aftRadius'))
          : { fore: num(host, 'foreRadius'), aft: num(host, 'aftRadius') };
        if (fore === null || aft === null) return null;
        const radiusAt = profileRadius(typeof host['shape'] === 'string' ? host['shape'] : host.type === 'nosecone' ? 'ogive' : 'conical',
          num(host, 'shapeParameter') ?? undefined, length, fore, aft,
          typeof host['clipped'] === 'boolean' ? host['clipped'] : undefined);
        // An ABSOLUTE position is a station on the whole rocket, not in the
        // host: measure it from the host's own resolved start (Codex W3C r3).
        // Without both stations the clearance is unknown, not guessed.
        let start = startFromPosition(positionOf(child), axialLength(child), length);
        if (positionOf(child).method === 'absolute') {
          stations ??= absoluteStations(scaledTree);
          const childStart = child.id ? stations.get(child.id)?.start : undefined;
          const hostStart = host.id ? stations.get(host.id)?.start : undefined;
          if (childStart === undefined || hostStart === undefined) return null;
          start = childStart - hostStart;
        }
        const end = start + axialLength(child);
        const at = (x: number) => radiusAt(Math.min(length, Math.max(0, x)));
        let bore = Math.max(0, Math.min(at(start), at(end)) - kernelNum(host, 'thickness'));
        const nose = host.type === 'nosecone';
        const noseShoulderSide = isTailCone(host) ? 'fore' : 'aft';
        for (const side of ['fore', 'aft'] as const) {
          if (nose && side !== noseShoulderSide) continue;
          const prefix = nose ? 'shoulder' : `${side}Shoulder`;
          const shoulderLength = num(host, `${prefix}Length`) ?? 0;
          // Measure both mount ends outwards from the shoulder joint.
          const near = side === 'fore' ? -end : start - length;
          const far = side === 'fore' ? -start : end - length;
          // A touch at the joint (or the shoulder's end) is not an overlap: an
          // absolute station resolves through a subtraction that can land a
          // rounding error past it (review of the W3H merge).
          const touch = 1e-9;
          if (shoulderLength <= 0 || far <= touch || near >= shoulderLength - touch || near >= far) continue;
          const radius = num(host, `${prefix}Radius`) ?? 0;
          const wall = num(host, `${prefix}Thickness`) ?? 0;
          if (radius <= 0 || wall <= 0) return null;
          const crossesCap = host[`${prefix}Capped`] === true && far > shoulderLength - wall;
          const shoulderBore = crossesCap ? 0 : Math.max(0, Math.min(radius, side === 'fore' ? fore : aft) - wall);
          bore = near >= 0 ? shoulderBore : Math.min(bore, shoulderBore);
        }
        return bore;
      }
      return TUBE_PARENTS.has(host.type) ? Math.max(0, mountBore(host) / 2) : null;
    };
    const parentRadius = boreRadius(0, scaledMount);
    const maxBoreMm = parentRadius !== null && ancestors[0]?.['caseAirframe'] !== true
      ? Math.max(0, (mountOuterRoom(scaledMount, parentRadius) - outerRadiusForBore(scaledMount, 0)) * 2000)
      : null;
    return {
      id: m.id ?? '',
      name: mountName(m),
      boreMm,
      scaledBoreMm,
      nearestMm,
      finalBoreMm,
      onStandardClass,
      snappable,
      choosable,
      targetBoreMm,
      verdict,
      noBoreReason,
      motorMm,
      motorFitOutsideMm,
      isAirframe,
      motorStillFits: fits(finalBoreMm),
      motorFitsUnsnapped: fits(scaledBoreMm),
      maxBoreMm,
      hardMaxBoreMm: Math.max(0, (MAX_DIMENSION_M - outerRadiusForBore(scaledMount, 0)) * 2000),
      inSolidTube,
    };
  });
}

const round = (x: number, places = 12): number => {
  const p = 10 ** places;
  return Math.round(x * p) / p;
};

/** Refuse newly introduced freeform failures or silent clamps. */
export function scaledFinProblems(tree: RocketTree, factor: number, units: UnitSelection = INITIAL_UNITS): string[] {
  return prepareScaledFinProblems(tree, units)(factor);
}

/** The Scale dialog can reuse each original's validation while the factor changes. */
export function prepareScaledFinProblems(tree: RocketTree, units: UnitSelection = INITIAL_UNITS): (factor: number) => string[] {
  const combined = combinedFinOutlineProblem(tree);
  if (combined) return () => [`${combined}.`];
  const simulatorProblem = (points: FinOutlinePoint[]) => {
    const [x0, y0] = points[0] ?? [0, 0];
    const relative = points.map(([x, y]): FinOutlinePoint => [x - x0, y - y0]);
    return kernelFinPoints(relative).some(([x, y], i) => x !== relative[i]![0] || y !== relative[i]![1])
      ? `The simulator would change this outline at its ${noticeQuantity('length', MAX_FIN_POINT_M, units)} limit.` : null;
  };
  // Retained large outlines still get the linear dimension/snap checks.
  const outlineProblem = (points: FinOutlinePoint[]) => points.length > MAX_FIN_OUTLINE_POINTS
    ? finCoordinateProblem(points, units) : finOutlineProblem(points, units);
  const fins: { node: ComponentNode; snapped: boolean; valid: boolean }[] = [];
  const visit = (nodes: ComponentNode[]) => {
    for (const n of nodes) {
      if (n.type === 'freeformfinset') {
        const original = scaleNode(n, 1)['points'] as FinOutlinePoint[];
        const snapped = simulatorProblem(original) !== null;
        fins.push({ node: n, snapped, valid: !snapped && !outlineProblem(original) });
      }
      visit(n.children ?? []);
    }
  };
  visit(tree.components);
  return factor => fins.flatMap(({ node, snapped, valid }) => {
    const scaled = scaleNode(node, factor)['points'] as FinOutlinePoint[];
    const why = finCoordinateProblem(scaled, units)
      ?? (snapped ? null : simulatorProblem(scaled))
      ?? (valid && factor !== 1 ? outlineProblem(scaled) : null);
    return why ? [`Fin set “${noteField(nameOr(node, 'Freeform fins'))}”: ${why} Choose a smaller factor or edit the outline.`] : [];
  });
}

/** Scales one node's own fields. Children are handled by the caller. */
function scaleNode(n: ComponentNode, k: number, notes?: string[], units?: UnitSelection): ComponentNode {
  const type = n.type as string;
  const fixed = FIXED_SIZE.has(type);
  const out: ComponentNode = { ...n };
  delete out['fileMotorIds'];
  if (type === 'masscomponent') {
    delete out['rocksimLen'];
    delete out['rocksimImportedLength'];
  }
  if (n['motorMount'] === true) out['fileMotorIds'] = [];
  const marked = includedMotorFigures(n);

  // A key the part leaves to the kernel scales from the constant the kernel
  // flies for it; one with no constant is AUTOMATIC and stays absent (see the
  // header). A PARACHUTE WITH NO DIAMETER, the first case found, flies 0.3 m —
  // it does not size itself. Left alone it stayed 0.3 m while its spill hole
  // was scaled, so the vent ratio the comment on LENGTH_KEYS relies on broke
  // (Cd 1.5 with a 0.1 m hole flew 1.33 before a 2x scale and 0.83 after), and
  // a canopy that does not grow with the rocket breaks the Scale dialog's
  // "descent goes as roughly the square root of the factor" (review of board
  // Tier 1 row 31, 2026-09-24). A tube, nose or transition with no length, a
  // tube with no radius, a fin with no chord were the same case, missed until
  // the audit of 2026-09-30.
  const lengths: Partial<ComponentNode> = {};
  for (const key of LENGTH_KEYS[type] ?? []) {
    const v = num(n, key) ?? kernelDefault(type, key)
      ?? (type === 'tubehole' ? TUBE_HOLE_DEFAULTS[key as keyof typeof TUBE_HOLE_DEFAULTS] : null);
    if (v !== null) lengths[key] = round(v * k);
  }
  Object.assign(out, limitPatch(n, lengths, notes, units));

  // A freeform fin's planform lives entirely in `points` — [x along the body,
  // y off the surface], metres. Both coordinates scale. This is the path Eric
  // designs on, so it is the one that must not be missed.
  const points = n['points'] ?? (type === 'freeformfinset' ? KERNEL_DEFAULT_FIN_POINTS : undefined);
  if (Array.isArray(points)) {
    const pts = points as unknown[];
    // A row it cannot read is passed through as a COPY, never by reference:
    // the result must share nothing with the input (cloneSubtree's rule, and
    // for the same reason).
    out['points'] = pts.map((p) => (Array.isArray(p) && p.length >= 2
      && Number.isFinite(p[0]) && Number.isFinite(p[1])
      ? [round((p[0] as number) * k), round((p[1] as number) * k)]
      : Array.isArray(p) ? [...p] : p));
  }

  // Masses go as k³ — but only where the geometry moved. A camera shroud and a
  // rail button are the same physical part after scaling and weigh the same.
  // (Densities are untouched, so every COMPUTED mass follows its geometry on
  // its own; these two keys are the ones a user pinned by hand or a preset
  // pinned from a catalogue.)
  if (!fixed) {
    const exp = MASS_EXPONENT[type] ?? 3;
    for (const key of MASS_KEYS) {
      if (marked?.massKg !== undefined && key === 'overrideMass') continue;
      // A mass component with no mass flies the kernel's 10 g; an absent
      // override is no override, and has no constant.
      const v = num(n, key) ?? kernelDefault(type, key) ?? null;
      if (v !== null) Object.assign(out, limitPatch(n, { [key]: round(v * k ** exp, 15) }, notes, units));
    }
    // An override CG is a station measured from the component's own front — a
    // length, whatever the mass above it does. It belongs INSIDE the
    // !fixed guard: a rail button that kept its 9.7 mm size must keep the CG
    // station measured within it, or the override points outside the part.
    const cg = num(n, 'overrideCGX');
    if (cg !== null && marked?.cgM === undefined) Object.assign(out, limitPatch(n, { overrideCGX: round(cg * k) }, notes, units));
  }

  // Axial placement. startFromPosition is homogeneous of degree 1 in
  // (parentLength, childLength, offset) for all four methods, so scaling the
  // offset alongside the two lengths keeps every part at the same relative
  // station — including the fixed-size ones, which is desktop's rule too
  // (its "Scale component offsets" box, on for a whole-rocket scale).
  const pos = n.position as ComponentPosition | undefined;
  if (pos && Number.isFinite(pos.offset)) {
    Object.assign(out, limitPatch(n, { position: { ...pos, offset: round(pos.offset * k) } }, notes, units));
  } else if (pos && typeof pos === 'object') {
    // Nothing to scale, but still this tree's own object, not the input's.
    out.position = { ...pos };
  }

  return out;
}

/** A motor or bore size (mm) in a Scale note — shared with the per-configuration fit line. */
export function motorDimensionText(mm: number, units: UnitSelection = INITIAL_UNITS): string {
  return noticeQuantity('motorDimensions', mm / 1000, units);
}

/**
 * Scales the whole design by `factor`, returning a new tree plus the lines the
 * app shows afterwards. Pure — the input tree is untouched.
 */
export function scaleRocket(
  tree: RocketTree, factor: number, opts: ScaleOptions = {},
): ScaleResult {
  const k = factor;
  const units = opts.units ?? INITIAL_UNITS;
  const dimension = (m: number) => noticeQuantity('length', m, units);
  const motorDimension = (mm: number) => motorDimensionText(mm, units);
  if (!(k > 0) || !Number.isFinite(k) || k === 1) {
    return { tree, factor: 1, notes: [], needsAttention: false };
  }
  const mounts = previewMounts(tree, k, opts);
  // With no enclosing bore to measure, the existing radius clamp still applies.
  const oversizedMount = mounts.find(m => m.maxBoreMm !== null && m.targetBoreMm !== null
    && m.targetBoreMm > mountBoreLimitMm(m));
  if (oversizedMount) {
    return { tree, factor: 1, needsAttention: true, notes: [
      `${noteField(oversizedMount.name)}: the selected bore does not fit within the scaled mount's limit.`,
    ] };
  }

  const fixedSeen = new Set<string>();
  const lugSeen = new Set<string>();
  let finSets = 0;
  let massPinned = 0;
  let recovery = false;
  const limitNotes: string[] = [];
  const defaultEnds = new Map<ComponentNode, Set<string>>();
  resolveTransitionRadii(tree, (n, key) => {
    if (!defaultEnds.has(n)) defaultEnds.set(n, new Set());
    defaultEnds.get(n)!.add(key);
  });
  /** Stages whose overrides were the file's stated LAUNCH weight — see below. */
  const statedLaunch: { name: string; motor: string; hadMass: boolean; hadCg: boolean }[] = [];

  const walk = (nodes: ComponentNode[], parent?: ComponentNode): ComponentNode[] => nodes.map((n) => {
    const type = n.type as string;
    if (FIXED_SIZE.has(type)) fixedSeen.add(type);
    if (type === 'launchlug') lugSeen.add(type);
    if (type.endsWith('finset')) finSets++;
    if (type === 'parachute' || type === 'streamer' || type === 'shockcord') recovery = true;
    // Both MASS_KEYS, on every type that is not fixed-size. `mass` is a
    // user-typed weight wherever it appears — a mass component and a
    // protuberance both carry one, and both are scaled by scaleNode — so
    // naming only `masscomponent` here left a protuberance's weight cubed
    // silently. Drive it off the same list scaleNode uses, not off a type.
    //
    // ZERO IS NOT A PINNED WEIGHT. A protuberance is created with `mass: 0`
    // (schema.ts), the `.ork` reader always writes the key, and the field's
    // own label reads "0 = not counted" — so testing `!== null` made every
    // design containing a stock protuberance report a pinned mass it does not
    // have and tell the user to re-weigh a part weighing nothing. It is also
    // the right test for a deliberate `overrideMass: 0`: 0 · k³ is 0, so there
    // is nothing for the reader to go and check either way.
    //
    // A stage whose override is about to be DROPPED below is not a pinned mass
    // that survived the scale, so it is not counted here either — the note
    // that number drives tells the reader to go and re-weigh something.
    const marked = includedMotorFigures(n);
    if (!FIXED_SIZE.has(type) && MASS_KEYS.some((key) =>
      (key !== 'overrideMass' || marked?.massKg === undefined) && (num(n, key) ?? kernelDefault(type, key) ?? 0) !== 0)) massPinned++;
    const scaled = scaleNode(n, k, limitNotes, units);
    if (n[STATED_STAGE_FIGURES] !== undefined) {
      delete scaled[STATED_STAGE_FIGURES];
      if (!marked) limitNotes.push(`${noteField(nameOr(n, 'Stage'))}: original stated launch figures were discarded. They describe the unscaled rocket; weigh the scaled stage before flying.`);
    }
    for (const key of defaultEnds.get(n) ?? []) {
      Object.assign(scaled, limitPatch(n, { [key]: round(0.025 * k) }, limitNotes, units));
    }
    const roughness = numOpt(scaled, 'surfaceRoughness');
    if (type === 'tubefinset' && roughness !== undefined) {
      const limit = customSurfaceRoughnessLimit(scaled, parent);
      if (roughness > limit) {
        limitNotes.push(`“${noteField(nameOr(scaled, 'Tube fins'))}”: the stored custom roughness ${surfaceRoughnessLabel(roughness)} exceeds the scaled bore limit of ${surfaceRoughnessLabel(limit)}. The part flies ${surfaceFinishPresetLabel(scaled)}.`);
      }
    }
    // A RASAero stage whose overrides are the file's stated LAUNCH figures,
    // motor still inside them (services/statedLaunchWeight.ts). Scaling has
    // just multiplied that motor's weight by k³ along with the airframe's,
    // which is not a weight of anything: the motor did not scale, and the
    // reconcile that fires when it is loaded would subtract an unscaled motor
    // from a scaled figure. MEASURED on MESOS at 2x: the sustainer's 10.573 kg
    // becomes 84.59 kg, and loading the M787 wrote 77.61 kg as "airframe"
    // against a true 28.81 (2026-09-08, from review).
    //
    // So the stated figures go the way the measured mass and the weighed pad
    // mass already go on this path — they describe a rocket that no longer
    // exists — and the stage falls back to its computed geometry. The note
    // below names it. (Missed when the mark shipped in v0.120.)
    if (marked) {
      statedLaunch.push({
        name: nameOr(n, 'Stage'),
        motor: marked.motor,
        hadMass: marked.massKg !== undefined,
        hadCg: marked.cgM !== undefined,
      });
      delete scaled[OVERRIDE_INCLUDES_MOTOR];
      if (marked.massKg !== undefined) {
        delete scaled['overrideMass'];
        delete scaled['overrideSubcomponentsMass'];
      }
      if (marked.cgM !== undefined) {
        delete scaled['overrideCGX'];
        delete scaled['overrideSubcomponentsCG'];
      }
    }
    return n.children ? { ...scaled, children: walk(n.children, scaled) } as ComponentNode : scaled;
  });

  let next: RocketTree = { ...tree, components: walk(tree.components) };

  // Motor mounts: scaled geometrically like desktop, then optionally snapped to
  // a real motor size. Snapping preserves the WALL and moves the outer radius,
  // so the bore is exactly the standard class and the tube stays buildable.
  const mountNotes: string[] = [];
  if (mounts.some((m) => m.targetBoreMm !== null)) {
    // Driven by the preview's own decision, so the tree cannot be resized to a
    // bore the dialog did not promise. The writer used to re-derive "snappable
    // and the toggle is on", which is a second copy of the same rule.
    const wanted = new Map(mounts.filter((m) => m.targetBoreMm !== null)
      .map((m) => [m.id, m.targetBoreMm! / 1000]));
    const snap = (nodes: ComponentNode[]): ComponentNode[] => nodes.map((n) => {
      const target = n.id ? wanted.get(n.id) : undefined;
      let out = n;
      // ONLY an inner tube. A body tube carrying `motorMount` is the
      // minimum-diameter case, where the mount IS the airframe — snapping its
      // outer radius would silently resize the rocket's skin and leave it
      // discontinuous with the nose cone above it. Those mounts are reported
      // in the summary and left for the user to resize deliberately.
      if (target !== undefined) {
        // Through `outerRadiusForBore`, the inverse of `mountBore`, so the
        // bore this writes back is the bore the preview promised whatever the
        // mount type. The wall it uses is the SCALED wall (this runs on the
        // scaled tree), so the snapped tube keeps the proportions the scale
        // gave it and only its bore lands on the standard size.
        // The bore is now the one that was asked for, not the file's estimate (as with a typed wall in updateNode).
        out = { ...n, ...limitPatch(n, { outerRadius: round(outerRadiusForBore(n, target)) }, limitNotes, units),
          ...(n['boreAssumed'] === true ? { boreAssumed: false } : {}) } as ComponentNode;
      }
      return out.children ? { ...out, children: snap(out.children) } as ComponentNode : out;
    });
    next = { ...next, components: snap(next.components) };
  }
  for (const m of mounts) {
    // The class is named through `classLabel` here exactly as the dialog names
    // it, so the 75 class does not read "75/76 mm" in the dialog and "75 mm"
    // in the note about the same mount in the same sitting — which reads to a
    // 76 mm casing owner as though their size was not the one targeted.
    const cls = `${classLabel(m.nearestMm)} mm`;
    const head = `${noteField(m.name)}: ${m.boreMm <= 0 ? 'no bore' : `${motorDimension(m.boreMm)} bore`}`
      + ` becomes ${m.scaledBoreMm <= 0 ? 'no bore' : motorDimension(m.scaledBoreMm)}`;
    // Switched on the SAME discriminant the dialog renders from — see
    // `MountPreview.verdict`.
    if (m.motorFitOutsideMm !== null) {
      mountNotes.push(`${noteField(m.name)}: scaled outside diameter ${motorDimension(m.motorFitOutsideMm)}. The file’s bore was estimated. Measure the actual bore before building.`);
    } else if (m.verdict === 'solid') {
      mountNotes.push(m.noBoreReason === 'wall'
        ? `${noteField(m.name)}: its wall reaches or passes its radius, so it has no bore. Reduce its wall thickness to fit a motor.`
        : `${noteField(m.name)}: solid (filled), so it has no bore and no motor fits it, scaled or not.`
          + ' Untick Solid (filled) on it to make it a tube.');
    } else if (m.verdict === 'resized') {
      const target = m.targetBoreMm!;
      const standard = Math.abs(target - nearestCommonClass(target)) < CLASS_TOLERANCE_MM;
      mountNotes.push(`${head} — resized to the ${standard
        ? `standard ${classLabel(nearestCommonClass(target))} mm`
        : motorDimension(target)} mount you chose.`);
    } else if (m.verdict === 'airframe-left') {
      mountNotes.push(`${head}, which is not a standard motor size (nearest is ${cls})`
        + ' — and it was NOT snapped, because this mount IS the airframe (a minimum-diameter'
        + ' design). Resize it yourself so the tube above it still matches.');
    } else if (m.verdict === 'snapped') {
      mountNotes.push(`${head} — snapped ${m.nearestMm > m.scaledBoreMm ? 'up' : 'down'}`
        + ` to the standard ${cls}.`);
    } else if (m.verdict === 'on-class') {
      mountNotes.push(`${head}, which is the standard ${cls}.`);
    } else {
      mountNotes.push(`${head}, which is not a standard motor size `
        + `(nearest is ${cls}) — pick the mount you can actually build.`);
    }
    // Not on a SOLID mount, whose line above already says no motor fits it:
    // the scale lost nothing there, and another motor is no remedy.
    if (m.motorMm !== null && !m.motorStillFits && m.verdict !== 'solid') {
      // Name the bore that actually rejected it — the FINAL one, which is the
      // snapped bore when snapping applied. Naming the scaled bore there sent
      // the user to look at a number that was not the problem.
      //
      // And say so when the SNAP is what lost it, because that one is undone
      // by clearing a checkbox rather than by choosing a different motor. This
      // branch was left out once on the reasoning that snapping goes to the
      // nearest class so it can never lose a motor the scaled bore kept — see
      // `motorFitsUnsnapped` for why that is false and how to reach it.
      // Only a SNAP is undone by clearing the checkbox. A size the user chose
      // is undone by choosing another, so do not send them to the tick box.
      const snapLostIt = m.verdict === 'snapped' && m.motorFitsUnsnapped;
      mountNotes.push(`${noteField(m.name)}: the ${motorDimension(m.motorMm)} motor loaded in it no longer `
        + `fits ${m.motorFitOutsideMm === null
          ? `the ${motorDimension(m.finalBoreMm)} bore`
          : `within the ${motorDimension(m.motorFitOutsideMm)} outside diameter`}.`
        + (snapLostIt
          ? ' Snapping to the standard size is what lost it — untick “Snap to standard motor'
            + ` sizes” and the scaled ${motorDimension(m.scaledBoreMm)} bore still takes it.`
          : '')
        + ' Choose another motor on Motors & Configuration.');
    }
  }

  const pct = `${(k * 100).toFixed(1)} %`;
  const notes: string[] = [
    `Scaled the whole design to ${pct} — ${dimension(rocketLength(tree))} long`
    + ` and ${dimension(maxBodyDiameter(tree))} across becomes`
    + ` ${dimension(rocketLength(next))} and`
    + ` ${dimension(maxBodyDiameter(next))}.`,
    'Scaled: every length, diameter, wall thickness, fin planform (freeform points included),'
    + ' shoulder, tab, fillet, chute and streamer size, cord length, and every axial position.',
    'Not scaled, on purpose: angles, fin and instance counts, material densities, drag'
    + ' coefficients, surface finish, motor choice, deployment and separation settings, and'
    + ' the launch conditions.',
    'Mount Max motor length values scale with the airframe. Check them on Motors & Configuration before choosing motors.',
  ];
  const componentNotes = [...limitNotes];
  notes.push(...limitNotes);
  if (fixedSeen.size) {
    // Sorted so the sentence reads the same whatever order the tree holds
    // them in — a note that reorders itself is a note nobody can test.
    const which = ['fairing', 'railbutton'].filter((t) => fixedSeen.has(t))
      .map((t) => (t === 'fairing' ? 'camera shrouds' : 'rail buttons'));
    notes.push(`${which.join(' and ')} kept their size — a camera is the same camera and a rail`
      + ' button comes in fixed sizes (micro, mini, 1010, 1515, unistrut). They moved to their new'
      + ' stations, and the spacing between a pair of buttons did scale. Check they still suit'
      + ' the new airframe.');
  }
  if (lugSeen.size) {
    notes.push('A launch lug kept its bore — that is the launch rod’s diameter, and rods come'
      + ' in fixed sizes. Its length scaled.');
  }
  for (const s of statedLaunch) {
    componentNotes.push(`“${noteField(s.name)}” lost the ${s.hadMass ? s.hadCg ? 'mass and CG' : 'mass' : 'CG'} the RASAero file stated for`
      + ` it. That was a LAUNCH ${s.hadMass ? 'weight' : 'CG'} with “${noteField(s.motor)}” still inside it —`
      + ' that motor matched no motor in the motor database when the file was imported, so nothing'
      + ' could take it out — and scaling it'
      + ' would have scaled that motor along with the airframe, which describes no rocket. The'
      + ` stage is back on its computed ${s.hadMass && s.hadCg ? 'geometry' : s.hadMass ? 'mass' : 'CG'}. Measure the scaled stage and enter the result under`
      + ' Overrides.');
  }
  if (massPinned) {
    componentNotes.push(`${massPinned} pinned mass${massPinned === 1 ? '' : 'es'} scaled the same way that`
      + ' part’s own material would — the cube of the factor for a solid part, the square for a'
      + ' canopy, the factor for a cord or launch lug — and any pinned CG station by the factor, which is what'
      + ' keeps the balance point at the same percentage of the length. If a pinned mass was a'
      + ' real part you weighed, it is now a guess: re-weigh it.');
  }
  notes.push(...componentNotes.slice(limitNotes.length), ...mountNotes);
  // MEASURED, not assumed: on the app's own default rocket a 2x scale takes the
  // structure to exactly 8x (nose 34.133 -> 273.064 g, tube 50.928 -> 407.422,
  // fins 58.752 -> 470.016, mount 11.066 -> 88.528) while the parachute goes
  // 7.976 -> 25.424 g, because a canopy is fabric of a fixed thickness and its
  // shroud lines are line. That is the RIGHT answer for a real build — you do
  // not buy thicker ripstop for a bigger rocket — but it means a scaled design
  // carrying recovery gear is not exactly similar, and its stability in
  // calibers moves a little (2.41 -> 2.28 cal on that rocket).
  if (recovery) {
    notes.push('Recovery gear is fabric and line, so it does NOT go as the cube: a canopy scales'
      + ' with its area and shroud lines with their length, because that is what you would really'
      + ' build. Two consequences. The design is not exactly similar any more, so the stability'
      + ' margin shifts slightly. If landing mass scaled with the cube of the factor, descent speed'
      + ` would be about ${Math.sqrt(k).toFixed(2)}× as high. Parts that keep their size can make a`
      + ' downscaled rocket land faster. Size the canopy for the new landing mass.');
  }
  notes.push('What a simulator cannot scale, and neither can anything else: Reynolds number, so'
    + ' a downscale flies in proportionally lazier air; the ratio of inertia to aerodynamic'
    + ' moment, so it damps differently; and surface finish, since microns stay microns. The'
    + ' flight is re-computed for the new size rather than assumed — expect different numbers,'
    + ' and treat a big downscale with suspicion.');
  notes.push('Ctrl+Z undoes the whole scale in one step. Use Save As to keep it under a new name'
    + ' — your original file on disk is untouched.');

  if (finSets === 0) {
    notes.push('This design has no fin set, so nothing here checks its stability.');
  }

  // Third consumer of the one discriminant. Equivalent to the condition it
  // replaces (`!onStandardClass && !(snapMounts && snappable)`), stated in the
  // same vocabulary as the list and the notes.
  // A 'resized' mount is what the user asked for, so it is not a complaint.
  // A 'solid' one is, motor or none: its note asks for the tick box to be cleared.
  // A dropped stated launch weight joins them: the stage's mass just changed by
  // whatever the file stated, and that note has to be on screen rather than
  // folded into a collapsed bar.
  const needsAttention = limitNotes.length > 0 || statedLaunch.length > 0 || mounts.some((m) => !m.motorStillFits
    || m.verdict === 'airframe-left' || m.verdict === 'off-class' || m.verdict === 'solid');
  return { tree: next, factor, notes, componentNotes, needsAttention };
}
