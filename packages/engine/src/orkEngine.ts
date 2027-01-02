/**
 * Typed wrapper around the TeaVM-compiled OpenRocket kernel
 * (vendor/orkengine.mjs — regenerate with `npm run engine:js`).
 *
 * Engine invariants: pure SI units (m, kg, s, N), angles in RADIANS.
 * Documented exceptions: launchLatitude/launchLongitude are DEGREES.
 * See engine-java/ for the kernel, shims, patches and differential tests.
 */
// MUST stay above the vendor import: it installs the TeaVM stdout/stderr sinks
// that the kernel module reads once, as it evaluates. ES modules evaluate in
// import order, so this line ordering is load-bearing — see kernelLogSink.ts.
import './kernelLogSink.js';
import * as ork from '../vendor/orkengine.mjs';

/**
 * CP coordinates in metres, CNa per radian, remaining fields dimensionless.
 * `cpX` is the REPORTED CP: the derivative (CNa-weighted) CP up to 20 degrees
 * AoA, and above 20 degrees the force-consistent CP of the zero-rate normal
 * force (x = d * Cm / CN, decision 66(b)) - `null` where that is undefined
 * (|CN| <= 1e-8). `cna` is always the derivative weight.
 */
export type AeroForceSample = [cpX: number | null, cpY: number, cpZ: number, cna: number,
  cn: number, cside: number, cm: number, cyaw: number, croll: number, crollForce: number,
  crollDamp: number, cd: number, cdAxial: number, frictionCD: number, pressureCD: number,
  baseCD: number, overrideCD: number, pitchDamping: number, yawDamping: number];

/**
 * Calculator diagnostics: CP in metres, CNa per radian, stall margin in radians.
 * CP x is the reported CP (force-consistent above 20 degrees AoA, decision
 * 66(b)) and is `null` where undefined; `cna` is the derivative weight, and is
 * `null` only for a high-AoA worstCP with no defined roll plane at all.
 */
export interface AeroDiagnostics {
  cp: [x: number | null, y: number, z: number, cna: number | null];
  worstCP: AeroDiagnostics['cp'];
  /** 360 roll-plane samples at theta = 2*pi*i/360. */
  cpByTheta: AeroDiagnostics['cp'][];
  stallMargin: number;
}

export type NoseShape = 'ogive' | 'conical' | 'ellipsoid' | 'power' | 'parabolic' | 'haack';

export interface RocketSpec {
  noseCone: {
    length: number;
    aftRadius: number;
    thickness: number;
    shape?: NoseShape;
    /** Bulk density kg/m^3; omit for OpenRocket's default material. */
    materialDensity?: number;
  };
  bodyTube: {
    length: number;
    outerRadius: number;
    thickness: number;
    materialDensity?: number;
  };
  fins: {
    count: number;
    rootChord: number;
    tipChord: number;
    sweep: number;
    height: number;
    thickness: number;
    materialDensity?: number;
  };
  motorMount: {
    length: number;
    outerRadius: number;
    thickness: number;
  };
  parachute?: {
    diameter: number;
    dragCoefficient?: number;
  };
}

export interface MotorSpec {
  designation: string;
  diameter: number;
  length: number;
  /** Thrust curve: times[i] (s) -> thrusts[i] (N); masses[i] = motor mass (kg) at times[i]. */
  times: number[];
  thrusts: number[];
  masses: number[];
  /** Motor CG position from its leading end (m). */
  cgX: number;
  ejectionDelay: number;
}

/**
 * The integration time step (s) a simulation flies when none is given — the
 * same 0.05 s desktop OpenRocket defaults to. This is THE definition: the
 * launch panel's field copy, the .ork import floor and the session migration
 * all derive from this constant, so retuning it retunes them together instead
 * of leaving a clamp, a caution and a notice each quoting a different number.
 */
export const DEFAULT_TIME_STEP_S = 0.05;

/**
 * One level of the multi-level ("winds aloft") wind model — see
 * {@link SimulationOptions.windLevels}. SI units, radians.
 */
export interface WindLevel {
  /** Altitude of this level (m), above sea level or above the pad per `windAltitudeReference`. */
  altitude: number;
  /** Mean wind speed at this altitude (m/s), 0 or more. */
  speed: number;
  /**
   * RADIANS: the direction the wind blows FROM, clockwise from north — desktop's
   * own convention (its table: 0 = from the north, π/2 = from the east). The
   * kernel's vector is `speed × (sin d, cos d, 0)`, which it ADDS to the
   * rocket's velocity to get airspeed, so it points where the wind comes from.
   * The single-level model has always flown d = π/2 and the app has never
   * exposed a direction, so π/2 reproduces it.
   */
  direction: number;
  /** Turbulence standard deviation at this altitude (m/s), 0 or more; default 0 (steady). */
  standardDeviation?: number;
}

/**
 * Desktop OpenRocket's three geodetic models, as its `.ork` files spell them —
 * see {@link SimulationOptions.geodeticMethod}.
 */
export type GeodeticMethod = 'flat' | 'spherical' | 'wgs84';

export interface NozzleTermOptions {
  /** Research override for pressure thrust. Defaults to the rocket's enabled setting. */
  pressureThrustEnabled?: boolean;
  /** Research override for power-on base relief. Defaults to the rocket's enabled setting. */
  nozzleBaseReliefEnabled?: boolean;
  /**
   * How BOTH nozzle terms (pressure thrust and base relief) fade with the motor's thrust at the end
   * of the burn (C25). Default 'sep-linear' since Tier 0 row 203 (Eric, 25 Dec 2026); the other values are
   * research arms, with 'off' retaining the step at burnout shipped until v0.264.
   * A motor without a throat keeps its own share in full while the others fade beside it.
   * If any burning mount lacks a copy exit, the stage keeps both terms in full.
   * Typed and imported exits are eligible for the fade. Classic ignores it.
   */
  pressureThrustTailoff?: PressureThrustTailoff;
}

/**
 * Round 2 row 25 (C25): 'off' (the step until v0.264) | 'sp8039' (gamma 1.20, eta_F 0.96) | its gamma and eta_F
 * sensitivity arms | 'sp8039-r95' (relief-share upper bound, eps_0.95/eps) | 'cut' (f = 0 once the
 * flight is separated: the bracket, not a candidate). Round 3 (C25 candidate B, PREREG2 section 1):
 * 'sep-linear' (thrust half x min(1, F/F_sep,stand), relief x min(1, F/F_sep,flight), F_sep the stand thrust where
 * the isentropic exit pressure is psi P_ref or psi P_h, psi 0.40) and its psi sensitivity arms 'sep-linear-p30',
 * 'sep-linear-p50'.
 */
export type PressureThrustTailoff = 'off' | 'sp8039' | 'sp8039-g118' | 'sp8039-g125'
  | 'sp8039-e092' | 'sp8039-e098' | 'sp8039-r95' | 'cut' | 'sep-linear' | 'sep-linear-p30' | 'sep-linear-p50';

/**
 * Body-base drag law for exposed aft-facing body bases in non-Classic models (Round 2 row 17).
 * 'A' is the default since C17 (Eric, 2026-12-14); 'off' is the pre-C17 law; 'B' and 'D4821'
 * are research values. Classic Extended Barrowman ignores it.
 */
export type BodyBaseCandidate = 'off' | 'A' | 'B' | 'D4821';

/**
 * Pitch/yaw rotary damping in non-Classic models (Round 2 row 12). 'arm+linear1' is the
 * default since C12 (Eric, 2026-12-15): the 24.12 quadratic term at x1 with arms from the CG,
 * out-of-plane damping on, plus linear rotary damping. 'off' is the pre-C12 term (nose-tip
 * arms, x3, no yaw damping); 'arm' and 'arm+linear3' are research values. Classic Extended
 * Barrowman ignores it.
 */
export type PitchDampingCandidate = 'off' | 'arm' | 'arm+linear1' | 'arm+linear3';

/**
 * Round 2 row 18 boat-tail law (A: Supersonic/Hybrid, B: Kbf). 'A16' is the default since C18 (Eric, 2026-12-15):
 * A applied only where the narrowing component owning the base has a chord half-angle
 * atan((r_fore - r_aft) / length) at or below 16 deg; steeper tails keep the shipped square law. It acts in
 * Supersonic, Hybrid's supersonic endpoint and Auto when it re-flies Supersonic. 'off' is the pre-C18 law; 'A', 'B',
 * 'A8' and 'A10' are research values. Rogers Kbf reads only 'B'; Classic Extended Barrowman ignores every value.
 */
export type BoatTailCandidate = 'off' | 'A' | 'B' | 'A8' | 'A10' | 'A16';

export interface SimulationOptions extends NozzleTermOptions {
  /** Per-flight override of the body-base law in non-Classic models (default 'A'). */
  bodyBaseCandidate?: BodyBaseCandidate;
  /** Per-flight override of pitch/yaw damping in non-Classic models (default 'arm+linear1'). */
  pitchDampingCandidate?: PitchDampingCandidate;
  /** Per-flight override of the boat-tail base law (default 'A16'; acts in Supersonic and Hybrid). */
  boatTailCandidate?: BoatTailCandidate;
  /**
   * Per-flight override of the corrected roll pair (round 2 row 24): roll forcing and roll damping of
   * canted fins corrected together. Absent = the rocket's setting, which is on. `false` flies OpenRocket
   * 24.12's pair, for A/B research. Classic never reads it.
   */
  experimentalRollPair?: boolean;
  /** Recovery-free target probe; keeps ignition, charges and separation active. */
  delayProbe?: boolean;
  launchRodLength?: number;
  /** Absent = allow for launch-guide positions. */
  guideAllowance?: boolean;
  /** Radians from vertical. */
  launchRodAngle?: number;
  /**
   * RADIANS: the compass bearing the rod's TOP leans toward — 0 = north,
   * π/2 = east (the kernel's `SimulationConditions.launchRodDirection`).
   * Default π/2 (OrkEngine.simulateJson's own), which is straight INTO the
   * kernel's single-level wind: that always blows from the east
   * (`KERNEL_WIND_FROM_RAD`), and nothing here sets it ({@link windLevels}
   * carries directions of its own, and nothing in the app sets those yet).
   * Meaningless with a vertical rod — but not bit-for-bit inert (the launch
   * quaternion's product rounds), so the app sends it only when the rod is
   * tilted AND aimed away from the wind (`flownRodAimDeg`, the app's
   * services/launchConditions.ts). Left undefined, it is absent from the JSON the kernel
   * reads, so every flight that never set it is byte-identical to before it
   * existed. Never NaN: JSON writes that as null, which the kernel's
   * `JsonLite.dbl` silently reads as the default.
   */
  launchRodDirection?: number;
  /** Single-level wind (m/s). Ignored when {@link windLevels} is non-empty. */
  windAverage?: number;
  /** Single-level turbulence σ (m/s). Ignored when {@link windLevels} is non-empty. */
  windStdDeviation?: number;
  /**
   * WINDS ALOFT — desktop OpenRocket 24.12's own multi-level wind model
   * (`MultiLevelPinkNoiseWindModel`), engine-API only: nothing in the app sets
   * it yet. A non-empty list replaces the single-level wind for this flight —
   * desktop's "Multi-level" wind-model switch — and `windAverage` /
   * `windStdDeviation` are then ignored; absent or empty, the flight is the
   * single-level one, bit for bit.
   *
   * Between two levels the wind VECTOR is interpolated linearly in altitude;
   * below the lowest level and above the highest it holds that level's value.
   * Each level carries its own turbulence stream. Those streams are SEEDED
   * from `randomSeed` (desktop seeds them at random, so its multi-level
   * turbulence differs run to run): the lowest level uses `randomSeed` itself,
   * which makes a single level with the single-level model's speed, σ and
   * direction π/2 the same flight, bit for bit.
   */
  windLevels?: readonly WindLevel[];
  /**
   * Which altitude {@link windLevels} are measured from: 'MSL' (desktop's
   * default) or 'AGL' (above the pad). The two differ by `launchAltitude`, so
   * it matters only on a pad that is not at sea level.
   */
  windAltitudeReference?: 'MSL' | 'AGL';
  launchAltitude?: number;
  /** Launch-site temperature (K). Default: ISA standard. */
  temperature?: number;
  /** Launch-site pressure (Pa). Default: ISA standard. */
  pressure?: number;
  /** DEGREES (exception to the radians rule — WorldCoordinate's own unit). */
  launchLatitude?: number;
  /** DEGREES (exception to the radians rule). */
  launchLongitude?: number;
  /**
   * The Earth the flight is computed on — desktop OpenRocket's "Geodetic
   * calculations" simulation option, in its on-disk spellings
   * (`GeodeticComputationStrategy`). 'spherical' adds the Coriolis acceleration
   * and places the flight's latitude and longitude on a sphere; 'flat' leaves
   * Coriolis out and places them with a fixed metres-per-degree scaling; 'wgs84'
   * is the spherical Coriolis term with positions on the WGS84 ellipsoid.
   *
   * Absent flies 'spherical', which is what every flight flew before the option
   * existed and desktop's default for a new simulation: left undefined it is
   * absent from the JSON the kernel reads, so those flights are byte-identical.
   */
  geodeticMethod?: GeodeticMethod;
  /** Integration ceiling (s); default {@link DEFAULT_TIME_STEP_S}. */
  timeStep?: number;
  maxTime?: number;
  randomSeed?: number;
  /**
   * Series payload mode. 'summary' (the default) returns the 12 friendly-named
   * arrays plus only the symbol series the app's flight report reads every run
   * (Pl, θl, Px, Py, dΦ, Vz, Vs). 'full' additionally returns every series the branch
   * carries — except tc (wall-clock noise, nondeterministic) and the symbols
   * duplicating the friendly dozen. Full costs ~45% extra single-sim wall
   * clock in serialization, so request it only when the extra series are
   * actually consumed (plot pickers, CSV export).
   */
  series?: 'summary' | 'full';
}

export interface StaticInfo {
  length: number;
  /**
   * Span of the AERODYNAMIC components only (m) — desktop OpenRocket's
   * FlightConfiguration.getLengthAerodynamic(). This, not `length`, is the
   * denominator OpenRocket uses when stability is shown as a percentage
   * (PercentageOfLengthUnit); the two differ when a mass or internal component
   * pokes past the airframe.
   */
  lengthAerodynamic: number;
  /** Launch mass (kg) — includes the motor when one is set. */
  mass: number;
  /** Dry structure mass (kg) — no motor. */
  massEmpty: number;
  /** Dry structure CG (m from nose tip) — no motor. */
  cgEmpty: number;
  /** Launch CG (m from nose tip) — includes the motor when one is set. */
  cg: number;
  /**
   * Roll moment of inertia about the CG (kg·m²), loaded — the kernel's Ixx.
   * This is the axis a canted fin set spins the rocket about.
   */
  rotationalInertia: number;
  /**
   * Pitch/yaw moment of inertia about the CG (kg·m²), loaded — the kernel's
   * Iyy. This is the one that governs how hard the rocket weathercocks, so it
   * is the one a wrong value shows up in as downwind drift rather than apogee.
   */
  longitudinalInertia: number;
  /** Roll moment of inertia (kg·m²), dry — no motor. */
  rotationalInertiaEmpty: number;
  /** Pitch/yaw moment of inertia (kg·m²), dry — no motor. */
  longitudinalInertiaEmpty: number;
  /**
   * CP in ONE plane, at roll angle theta = 0 (m from the nose tip).
   *
   * For three or more fins this is the whole story. For fewer, or for a single
   * asymmetric appendage like a camera shroud, it depends on how that part is
   * CLOCKED — measured on this kernel, a one-finned rocket reads -5.346 cal
   * with the fin at 0 degrees and +1.696 cal at 90, same rocket. Kept because
   * it still says what the CURRENT clocking does, which is real information
   * for a shroud even though it is noise for a fin set; `cpWorst` is what the
   * app puts on screen.
   */
  cp: number;
  cna: number;
  stabilityCalibers: number;
  /**
   * The FORWARD CP: the most-forward centre of pressure over a full 360-step
   * sweep of roll angles (m from the nose tip), and the number the app shows.
   *
   * This is desktop OpenRocket's own default and Chuck Rogers' rule — a rocket
   * with an asymmetric appendage has more than one CP and the forward one is
   * the one to watch. Being a sweep, it does not depend on clocking.
   *
   * OPTIONAL in the type, not because it is ever missing from a real payload —
   * the kernel always emits it — but because several test files build complete
   * StaticInfo literals by hand, and `shownCp` falls back to `cp` for them.
   * StaticInfo is never persisted, so there is no stored-data case to carry.
   *
   * Zero, with `cnaWorst` zero, when NO roll angle produces normal force at
   * all: the kernel's sweep skips angles below its epsilon, so a design with
   * nothing to measure reports the same shape `cp` does rather than the
   * Double.MAX_VALUE sentinel.
   */
  cpWorst?: number;
  /** CNalpha at the worst-CP angle. Zero when no angle produces force. */
  cnaWorst?: number;
  /** Static margin from `cpWorst`, in calibers. */
  stabilityCalibersWorst?: number;
  refDiameter: number;
  warnings: number;
  /** Engine warning messages (geometry problems etc.). */
  warningTexts: string[];
}

// ---------- Component-tree API (P2.1) ----------

export type ComponentType =
  | 'stage'
  | 'nosecone' | 'transition' | 'bodytube'
  | 'trapezoidfinset' | 'ellipticalfinset' | 'freeformfinset' | 'tubefinset'
  | 'innertube' | 'tubecoupler' | 'centeringring' | 'bulkhead' | 'engineblock'
  | 'launchlug' | 'railbutton'
  // App-level component: the editor's engineTree() lowers a fairing to a
  // kernel strake-fin + CD/mass overrides before buildTree — the kernel
  // itself never sees this type.
  | 'fairing'
  | 'parachute' | 'streamer' | 'shockcord' | 'masscomponent'
  // Off-axis assemblies (ComponentAssembly): a non-separating pod, or a
  // separable parallel booster. Nested under a body component, never at the
  // rocket root. Kernel support (PodSet/ParallelStage) is compiled in AND the
  // bridge builds them (ComponentFactory.buildAssembly, since v0.021) — the
  // "lands in a later phase" this comment used to carry was stale by four
  // months and priced a real defect as unreachable (corrected 2026-09-21).
  | 'podset' | 'parallelstage';

/**
 * Stage separation trigger (lower stages only; desktop default "ejection").
 * On a `stage` node: `separationEvent`, `separationDelay` (s),
 * `separationAltitude` (m, for the altitude events), and `nozzleExitDiameter`
 * (m; 0/absent = the stage has no nozzle model at all, on every stage).
 *
 * `nozzleExitDiameter` drives BOTH halves of the RASAero nozzle model, and
 * since 2026-09-08 that is two things, not one: the power-on base-drag
 * reduction (the exhaust pressurizes its own footprint of the base) and
 * PRESSURE THRUST (`F(h) = F_curve(t) + A_exit x (101325 - P(h))` — a published
 * thrust curve is a sea-level measurement, so the motor gains the exit area
 * times the pressure lost as the rocket climbs). Both are gated on
 * {@link OrkRocket.setRogersModifiedBarrowman} or
 * {@link OrkRocket.setSupersonicAero}; both are inert in the parity model.
 *
 * For a CLUSTER the value is the single equivalent nozzle with the exit AREAS
 * summed (d_eq = d x sqrt(N) for N identical nozzles) — the kernel charges one
 * area per stage, never one per motor. The drag half takes that area off the
 * stage's AFT-MOST base only: a pod's own base, or a step part way along the
 * airframe, keeps its whole base drag (2026-09-22 — until then each of those
 * took an area of its own, so two pods tripled the reduction; see
 * `nozzleBaseDrag.test.ts`). A stage whose last component is not a base — one
 * sitting flush on the stage below it — is credited nowhere, a step in it
 * included: its motors fire into that stage, not through the step. A
 * `parallelstage` node takes the field
 * too, and there it is ONE strap-on's equivalent exit: both halves charge one
 * area per stage INSTANCE, so N strap-ons get N areas (code review E2, fixed
 * 2026-09-22 — pressure thrust used to charge one area for the whole ring). A
 * `podset` refuses it; see `assertNoPodSetNozzle`.
 */
export type SeparationEvent =
  | 'launch' | 'ignition' | 'burnout' | 'ejection' | 'upperignition'
  | 'altitudeascending' | 'apogee' | 'altitudedescending' | 'never';

/**
 * When a mount's motor ignites. "automatic" = launch-stage motors at launch,
 * upper-stage motors on the ejection charge of the stage below (the low/mid-
 * power pattern). High-power sustainers use electronics: "burnout" or
 * "launch" plus a timer delay.
 */
export type IgnitionEvent = 'automatic' | 'launch' | 'ejectioncharge' | 'burnout' | 'never';

export interface ComponentPosition {
  method: 'top' | 'middle' | 'bottom' | 'absolute';
  /** meters, per the method's convention */
  offset: number;
}

/**
 * A component-tree node. `type` selects the component; the remaining keys are
 * that type's parameters (SI units, radians — see engine-java ComponentFactory
 * for the full per-type list). Nodes with an `id` can be addressed later,
 * e.g. as motor mounts.
 */
export interface ComponentNode {
  /** Optional per-part aerodynamic surface roughness (m). */
  surfaceRoughness?: number;
  type: ComponentType;
  id?: string;
  name?: string;
  /** Bulk material density (kg/m^3). */
  density?: number;
  position?: ComponentPosition;
  children?: ComponentNode[];
  [param: string]: unknown;
}

export interface RocketTree {
  name?: string;
  components: ComponentNode[];
}

export interface NozzleImpulses {
  /** Signed thrust change after the zero-thrust floor, in N·s. */
  pressureThrustNs: number;
  /** Signed thrust change as a percentage of the ignited motors' nozzle-equipped curves. */
  pressureThrustPercent: number;
  /** Axial drag impulse removed, in N·s. */
  baseReliefNs: number;
  /** Full curve impulse of ignited motors on stages with an exit, in N·s. */
  curveImpulseNs: number;
}

/** C25 diagnostics: counts per stage or motor evaluation (several per RK4 step). */
export interface PressureThrustTailoffCounts {
  stageEvaluations: number;
  faded: number;
  clampHits: number;
  closingRamp: number;
  missingThroatStages: number;
  epsAtMostOne: number;
  flightSeparatedOnly: number;
  /** Motor evaluations whose relief factor was not exactly 1 (round 2). */
  reliefFaded: number;
}

export interface FlightSummary {
  /** An enabled nozzle term was evaluated during an accepted powered RK4 step. */
  nozzleTermsEvaluated?: boolean;
  /** Integrated on the actual flight. Optional for older and synthetic results. */
  nozzleImpulses?: NozzleImpulses;
  /** Present when a stage with a nozzle exit burned: how its terms faded, and stages without a throat. */
  pressureThrustTailoff?: PressureThrustTailoffCounts;
  maxAltitude: number;
  maxVelocity: number;
  maxAcceleration: number;
  maxMachNumber: number;
  timeToApogee: number;
  flightTime: number;
  groundHitVelocity: number;
  /** Velocity when clearing the launch rod/rail (m/s). */
  launchRodVelocity: number;
  /** Velocity at recovery-device deployment (m/s); null if never deployed. */
  deploymentVelocity: number | null;
  /**
   * Kernel-computed optimum ejection delay (s): coast time from burnout to
   * BALLISTIC apogee (a deployment-free probe flight — not the deployed
   * flight's apogee). null when not computable.
   */
  optimumDelay: number | null;
}

export interface FlightEvent {
  /** Stable application component ID, preserved through simulation clones. */
  sourceId?: string;
  /** Motor mount responsible for ignition, burnout or ejection. */
  motorMountId?: string;
  type: string;
  time: number;
  /**
   * Name of the component that raised the event (present for events with a
   * source, e.g. RECOVERY_DEVICE_DEPLOYMENT carries the parachute's name —
   * how dual-deployment drogue and main are told apart).
   */
  source?: string;
  /**
   * SIM_ABORT only: the kernel's machine-readable reason the flight stopped
   * early — NO_MOTORS_FIRED, TUMBLE_UNDER_THRUST, DEPLOY_UNDER_THRUST,
   * NO_LIFTOFF, NO_CP, ACTIVE_MASS_ZERO… (SimulationAbort.Cause).
   *
   * The NAME only, never the kernel's own translated sentence: this build ships
   * no resource bundle, so that comes back as a bracketed l10n key. The app
   * words them (simReport.ts ABORT_CAUSES).
   */
  cause?: string;
}

export interface FlightSeries {
  time: number[];
  altitude: number[];
  velocity: number[];
  acceleration: number[];
  mass: number[];
  /**
   * Thrust (N) as FLOWN, which since 2026-09-08 is not the same thing as the
   * motor's published curve: under Rogers Kbf or the supersonic model, a stage
   * carrying a `nozzleExitDiameter` gets the RASAero pressure-thrust term
   * `A_exit x (101325 - P(h))` added on top of the curve while it burns. Any UI
   * that overlays the catalogue curve on this series will therefore show the
   * flown trace sitting ABOVE it, by nothing at a sea-level pad and by up to
   * `A_exit x 101325` near vacuum. Zero before ignition and after burnout, and
   * zero in the parity model.
   */
  thrust: number[];
  drag: number[];
  mach: number[];
  /** Stability margin (calibers). */
  stability: number[];
  cpLocation: number[];
  cgLocation: number[];
  /** Active aerodynamic span (m), sample-aligned; absent on older artifacts. */
  activeLength?: (number | null)[];
  /** Angle of attack (rad). */
  aoa: number[];
  /**
   * Symbol-keyed series beyond the friendly-named dozen above. Which symbols
   * are present depends on {@link SimulationOptions.series}: 'summary' (the
   * default) carries only Pl, θl, Px, Py, dΦ, Vz, Vs — the ones the app's flight
   * report reads every run; 'full' carries every series the branch records
   * ("Vz", "Cdf", "ρ"…) except tc (wall-clock noise) and the symbols that
   * would duplicate the friendly dozen ("t", "h"…). NaN/Infinity samples
   * arrive as null (JSON), hence the (number | null)[] element type; the
   * named arrays share that wire behavior. Always check for undefined
   * before use.
   */
  [symbol: string]: (number | null)[] | undefined;
}

/**
 * One flight branch of a staged rocket: branch 0 is the sustainer stack
 * (same data as the top-level events/series); each further branch is a
 * separated booster's own flight — its descent, recovery and ground hit.
 */
export interface FlightBranch {
  /** Stage name from the design ("Sustainer", "Booster"…). */
  name: string;
  events: FlightEvent[];
  series: FlightSeries;
}

/**
 * The separated-booster branches of a flight: everything but branch 0, which
 * duplicates the top-level events/series (see {@link FlightBranch}). Consumers
 * of `result.branches` want either the whole flight — the top-level fields —
 * or the boosters; this is the ONE place the "boosters start at index 1"
 * knowledge lives, so no call site has to re-derive which half branch 0 is.
 */
export function boosterBranches(result: FlightResult): FlightBranch[] {
  return (result.branches ?? []).slice(1);
}

/**
 * One simulation warning (large AoA, high-speed deployment, no recovery
 * device…). ABSENT on engine artifacts predating the warning export.
 */
export interface EngineWarning {
  /**
   * Stable machine key: the typed Warning subclass name ("LargeAOA",
   * "HighSpeedDeployment", "EventAfterLanding", "MissingMotor") or the
   * kernel's l10n key for the singleton warnings ("NO_RECOVERY_DEVICE",
   * "TUMBLE_UNDER_THRUST", "SUPERSONIC"…); "Other" when neither applies.
   */
  key: string;
  /** Human message incl. source component names (Warning.toString()). */
  message: string;
  /** MessagePriority export label. */
  priority?: 'LOW' | 'NORMAL' | 'HIGH';
  /** Raw SI value (m/s or radians); absent on older artifacts and text-only warnings. */
  quantity?: { kind: 'velocity' | 'angle'; value: number };
  /** Sources at simulation time. IDs use the app's component IDs; null means removed. */
  sources?: ({ id?: string; name: string } | null)[];
}

export interface FlightResult {
  /** Opt-in telemetry. Absent on artifacts predating the per-mount probe. */
  delayProbe?: {
    version: 1;
    branches: (FlightBranch & {
      id: string;
      parentId?: string;
      separationTime?: number;
      /** Mounts still carried by this branch after all its separations. */
      mountIds: string[];
    })[];
  };
  /**
   * The guide-aware launch rod length the kernel's clearance check flew (m): the
   * lug travel or the best rail line's second axial station. Mixed viable
   * launchers use the shorter travel. An unusable rail gives zero; no guides or allowance
   * off gives the full entered length. Absent from an older kernel artifact.
   */
  effectiveLaunchRodLength?: number;
  launchGuideIgnoredButtons?: boolean;
  launchGuideReason?: 'none' | 'lug' | 'buttons' | 'single-button' | 'mixed-lug' | 'mixed-buttons' | 'off';
  /** Whole-flight summary (branch 0 = the sustainer stack). */
  summary: FlightSummary;
  events: FlightEvent[];
  series: FlightSeries;
  /** Present only for staged flights that actually separated (≥2 branches). */
  branches?: FlightBranch[];
  /**
   * Simulation warnings (whole flight, not per-branch). Optional: the
   * committed vendor orkengine.mjs predates the export — arrives after the
   * next engine rebuild (engine:js + differential pass).
   */
  warnings?: EngineWarning[];
  /** The same warnings as plain text — the shape staticInfo() uses. */
  warningTexts?: string[];
}

/** Per-component static info (SI), from OrkRocket.componentInfo(). */
export interface ComponentInfo {
  /** Component's own length (m). */
  length: number;
  /**
   * The component's own mass (kg), override-aware. For a fin SET this is the
   * mass of ALL fins combined (OpenRocket semantics — overrides too).
   */
  mass: number;
  /** Mass of the component plus all its children (kg). */
  sectionMass: number;
  /** CG measured from the component's own front (m). */
  cgX: number;
  /** Absolute position of the component's front from the nose tip (m). */
  positionX: number;
}

/** Options for {@link OrkRocket.dragSweep}; a Mach grid at a fixed angle. */
export interface DragSweepOptions {
  /** First Mach (default 0.05). */
  machMin?: number;
  /** Last Mach (default 3.0). */
  machMax?: number;
  /** Mach increment (default 0.05). */
  machStep?: number;
  /** Angle of attack in degrees (default 0 — the zero-alpha drag polar). */
  aoaDeg?: number;
  /**
   * Optional Reynolds matching: [mach, altitude m] pairs pin the ISA
   * atmosphere (hence Re) per Mach point, linearly interpolated — the same
   * mechanism as RASAero's Mach-Alt table. Absent ⇒ sea level throughout.
   */
  machAlt?: [number, number][];
  /**
   * Research/test hook (C25 round 2): the base relief's own tail-off factor applied to every
   * power-on stage. Absent: no factor (the shipped power-on relief).
   */
  nozzleReliefFade?: number;
}

/** One power state's drag coefficients across the Mach grid (index-aligned to `machs`). */
export interface DragCurve {
  /** Total CD per Mach. */
  total: number[];
  /** Skin-friction CD per Mach. */
  friction: number[];
  /** Pressure/wave CD per Mach. */
  pressure: number[];
  /** Base CD per Mach (the power-on curve reflects the nozzle-exit reduction). */
  base: number[];
}

/**
 * Drag polar sweep (RASAero-style Aero Plots). A static design property — no
 * flight required. NOTE: the underlying method is Extended Barrowman: accurate
 * subsonic/transonic, approximate above ~Mach 1.5-2 (full supersonic fidelity
 * is a later feature). The UI labels the supersonic region accordingly.
 */
export interface DragSweep {
  /** Mach grid (x-axis for every curve). */
  machs: number[];
  /** Whether any stage sets a nozzle exit diameter (so power-on differs from power-off). */
  hasNozzle: boolean;
  /**
   * CP location per Mach (m from the nose tip), at the sweep's angle of attack.
   * Power state doesn't move CP, so one curve serves both. Feeds the
   * validation harness and CP-vs-Mach plotting. Above 20 degrees AoA it is the
   * force-consistent CP (x = d * Cm / CN, decision 66(b)), `null` where that is
   * undefined; `cna` stays the derivative weight.
   */
  cp: (number | null)[];
  /** Normal-force-coefficient slope CNα per Mach (per radian, kernel reference area). */
  cna: number[];
  /** Coast (motors off) drag. */
  powerOff: DragCurve;
  /** Boost (all stages thrusting) drag — differs from powerOff only when hasNozzle. */
  powerOn: DragCurve;
  /**
   * Per-component power-off total CD (index-aligned to `machs`). Each row
   * covers every active instance of the component (a 4-fin set's row is 4x
   * the per-fin CD), so the rows sum to `powerOff.total` — including a row
   * for a stage/booster/pod set that carries its own CD override (named
   * after the assembly; its parts' rows drop to zero when the override
   * covers subcomponents). Components sharing a display name stay separate
   * rows, disambiguated as "Body tube", "Body tube (2)", ... — skipping any
   * suffix a user already authored.
   */
  components: { name: string; cd: number[] }[];
}

/**
 * A nozzle exit diameter on a POD SET is refused at the package boundary,
 * because the kernel has nowhere to put it.
 *
 * A pod set is not a stage. The bridge hands `nozzleExitDiameter` to serial
 * and parallel stages only (`OrkEngine.applySeparationConfig`), and a pod's
 * motors burn as part of the ENCLOSING stage, whose own exit already stands for
 * them — so on a pod set the field would be dropped without a word. A THROW
 * rather than a silent strip: a raw-API caller who sets it means it, and
 * dropping it quietly would be the defect. No app path produces it — the stage
 * schema is the only one carrying the field, and `applyStageNozzles` writes
 * top-level stages only.
 *
 * A PARALLEL STAGE was refused here too, from v0.136 until 2026-09-22, because
 * `RK4SimulationStepper.calculatePressureThrust` credited ONE area per stage
 * NUMBER while the thrust and the power-on base-drag recovery both scale by the
 * instance count: two instances of a 32 N, 10 mm-exit motor at about 86 kPa flew
 * 65.203822 N against the 66.407645 N per-instance accounting gives (code review
 * E2). The kernel now charges one area per stage INSTANCE, as the drag half
 * does (on a one-base stage it always did; a stage with pods or a step took an
 * area per base until kernel pass 2 — `nozzleBaseDrag.test.ts`), so on a
 * parallel stage the field means ONE strap-on's equivalent exit and is accepted
 * (`pressureThrust.test.ts` pins it bit-exactly).
 */
function assertNoPodSetNozzle(tree: RocketTree): void {
  const walk = (nodes: readonly ComponentNode[]): void => {
    for (const n of nodes) {
      const d = n['nozzleExitDiameter'];
      if (n.type === 'podset' && typeof d === 'number' && d > 0) {
        throw new Error(
          `nozzleExitDiameter on a podset (${n.id ?? 'unnamed'}) is not supported: a pod set is `
          + 'not a stage, so the kernel has nowhere to hold it, and the motors in its pods burn '
          + 'as part of the enclosing stage. Put the exit on that stage (or on a parallel stage), '
          + 'or leave it unset.',
        );
      }
      walk(n.children ?? []);
    }
  };
  walk(tree.components);
}

/**
 * Guards the motor curve before it crosses into the kernel. TeaVM reports a
 * non-finite number as an opaque BigInt conversion RangeError from deep inside
 * the compiled Java, so catching it here is the difference between a message
 * naming the motor and a design that silently blanks.
 */
function assertFiniteCurve(motor: MotorSpec): void {
  if (motor.ejectionDelay !== Infinity && (!Number.isFinite(motor.ejectionDelay) || motor.ejectionDelay < 0)) {
    throw new Error(`Motor ${motor.designation}: its ejection delay must be 0 s or more, or Infinity for a plugged motor.`);
  }
  // The bridge sizes the curve by `times`: extra masses were silently dropped
  // (a wrong mass curve flew), and fewer masses or a thrust count that differs
  // reached the user as a raw kernel error (audit S3-1).
  for (const [values, what] of [[motor.thrusts, 'thrust'], [motor.masses, 'mass']] as const) {
    if (values.length !== motor.times.length) {
      throw new Error(`Motor ${motor.designation}: its thrust curve has ${values.length} ${what} readings for ${motor.times.length} times; import a corrected .eng, .rse or .txt file.`);
    }
  }
  // Before the CG check: a NaN length passed it, since nothing is greater than NaN.
  for (const [value, what] of [[motor.length, 'length'], [motor.diameter, 'diameter']] as const) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`Motor ${motor.designation}: its ${what} must be a finite number above 0 m; import a corrected .eng, .rse or .txt file.`);
    }
  }
  if (!Number.isFinite(motor.cgX) || motor.cgX < 0 || motor.cgX > motor.length) {
    throw new Error(`Motor ${motor.designation}: its CG must be between the front and end of the motor; import a corrected .eng, .rse or .txt file.`);
  }
  if (motor.times.length < 2) {
    throw new Error(`Motor ${motor.designation}: its thrust curve needs at least two readings; import a corrected .eng, .rse or .txt file.`);
  }
  const bad = (xs: readonly number[]) => !xs.every((n) => Number.isFinite(n));
  if (bad(motor.times) || bad(motor.thrusts) || bad(motor.masses)) {
    throw new Error(
      `Motor ${motor.designation}: thrust curve contains non-finite values ` +
        '(a missing published weight or a malformed .rse/.eng file).',
    );
  }
  if (motor.times.some((t) => t < 0) || motor.thrusts.some((f) => f < 0)) {
    throw new Error(`Motor ${motor.designation}: thrust curve contains negative time or thrust; try another data file for this motor, or import a corrected .eng, .rse or .txt file.`);
  }
  if (motor.times[0] !== 0) {
    throw new Error(`Motor ${motor.designation}: its thrust curve must start at t=0 s; import a corrected .eng, .rse or .txt file.`);
  }
  if (!motor.thrusts.some(f => f > 0)) {
    throw new Error(`Motor ${motor.designation}: its curve has no positive thrust and cannot launch a rocket; import a corrected .eng, .rse or .txt file.`);
  }
  if (motor.thrusts.some(f => f > 10e6)) {
    throw new Error(`Motor ${motor.designation}: its thrust curve exceeds the maximum thrust of 10,000,000 N; import a corrected .eng, .rse or .txt file.`);
  }
  if (motor.masses.some((m) => m < 0)) {
    throw new Error(
      `Motor ${motor.designation}: thrust curve ends at a negative mass ` +
        '(propellant mass exceeds loaded mass).',
    );
  }
  // A motor that weighs nothing for the whole burn is not a motor. The kernel
  // simulates it happily and returns an optimistic flight, so catch it here:
  // the real-world source is an .rse whose samples carry no mass attribute.
  if (motor.masses.length > 0 && motor.masses.every((m) => m === 0)) {
    throw new Error(
      `Motor ${motor.designation}: thrust curve carries no mass at any point ` +
        '(the motor file is missing its per-sample masses).',
    );
  }
  // ThrustCurveMotor.Builder requires strictly increasing time points and
  // throws a raw Java message naming array indices, which reached a beta
  // tester verbatim. Callers are expected to repair curves first (the app's
  // repairSamples does); this says so in words a rocketeer can act on.
  const at = motor.times.findIndex((t, i) => i > 0 && t <= motor.times[i - 1]!);
  if (at > 0) {
    throw new Error(
      `Motor ${motor.designation}: its thrust curve has two readings at ` +
        `t=${motor.times[at]!} s, which cannot be simulated. The published ` +
        'motor file is malformed — try another data file for this motor, or ' +
        'import a corrected .eng, .rse or .txt file.',
    );
  }
}

/**
 * Guards the winds-aloft levels before they cross into the kernel. A NaN or an
 * Infinity crosses JSON as null, and the bridge would then refuse the flight
 * with a message about a level it can no longer name the value of; a negative
 * speed the kernel would silently turn into a wind from the opposite side. So
 * both are refused here, naming the level, as is a repeated altitude (the
 * kernel refuses that too, but by value, after sorting, where the list
 * position the caller wrote is gone).
 */
function assertWindLevels(options: SimulationOptions): void {
  const ref = options.windAltitudeReference;
  if (ref != null && ref !== 'MSL' && ref !== 'AGL') {
    throw new Error(`windAltitudeReference must be 'MSL' or 'AGL', not '${String(ref)}'.`);
  }
  const levels = options.windLevels ?? [];
  const seen = new Set<number>();
  levels.forEach((l, i) => {
    const sigma = l.standardDeviation ?? 0;
    if (![l.altitude, l.speed, l.direction, sigma].every((n) => Number.isFinite(n))) {
      throw new Error(`Wind level ${i + 1}: altitude, speed, direction and standard deviation must be finite numbers.`);
    }
    if (l.speed < 0 || sigma < 0) {
      throw new Error(`Wind level ${i + 1}: speed and standard deviation cannot be negative (turn the direction instead).`);
    }
    if (seen.has(l.altitude)) {
      throw new Error(`Wind level ${i + 1}: another level is already at ${l.altitude} m; each altitude can carry one level.`);
    }
    seen.add(l.altitude);
  });
}

/**
 * Refuses a geodetic method the kernel does not know, by name, before it
 * crosses. The kernel refuses one too (OrkEngine.geodeticFor), but as a Java
 * exception from inside the bridge; absent (undefined) is the spherical
 * default and passes.
 */
function assertGeodeticMethod(options: SimulationOptions): void {
  const m: unknown = options.geodeticMethod;
  if (m !== undefined && m !== 'flat' && m !== 'spherical' && m !== 'wgs84') {
    throw new Error(`geodeticMethod must be 'flat', 'spherical' or 'wgs84', not '${String(m)}'.`);
  }
}

/** A rocket design held inside the engine, addressed by handle. */
export class OrkRocket {
  private readonly handle: number;
  private readonly mountHandle: number;

  private constructor(handle: number, mountHandle: number) {
    this.handle = handle;
    this.mountHandle = mountHandle;
  }

  /**
   * Builds a rocket from an arbitrary component tree (Phase 2 API).
   * Give the motor-mount inner tube an `id` and pass it to setMotorById.
   */
  static buildTree(tree: RocketTree): OrkRocket {
    assertNoPodSetNozzle(tree);
    const handle = ork.buildRocket(JSON.stringify(tree));
    return new OrkRocket(handle, -1);
  }

  /** Frees this rocket and its derived handles; safe to repeat after reset. */
  release(): void {
    ork.releaseRocket(this.handle);
  }

  /** Attaches a motor to the mount with the given node id (buildTree rockets). */
  setMotorById(componentId: string, motor: MotorSpec): void {
    // Reject a malformed curve at the package boundary. A NaN in `masses` used
    // to surface as TeaVM's internal "The number NaN cannot be converted to a
    // BigInt", which told the user nothing and blanked their design; catalog
    // data with missing weights is the real-world source (see thrustcurve.ts).
    assertFiniteCurve(motor);
    ork.setMotorById(
      this.handle, componentId, motor.designation, motor.diameter, motor.length,
      motor.times, motor.thrusts, motor.masses, motor.cgX, motor.ejectionDelay);
  }

  /**
   * Overrides WHEN this mount's motor ignites (call after setMotorById).
   * Staged rockets: "automatic" is the low/mid-power default; high-power
   * sustainers are electronics-timed — e.g. ('burnout', 1.0) for booster
   * burnout + 1 s.
   */
  setMotorIgnitionById(componentId: string, event: IgnitionEvent, delayS = 0): void {
    ork.setMotorIgnitionById(this.handle, componentId, event, delayS);
  }

  /** @deprecated Fixed-layout builder kept for the engine tests; the app uses buildTree(). */
  static build(spec: RocketSpec): OrkRocket {
    const r = ork.newRocket();
    ork.addNoseCone(
      r, spec.noseCone.length, spec.noseCone.aftRadius, spec.noseCone.thickness,
      spec.noseCone.shape ?? 'ogive', spec.noseCone.materialDensity ?? 0);
    const body = ork.addBodyTube(
      r, spec.bodyTube.length, spec.bodyTube.outerRadius, spec.bodyTube.thickness,
      spec.bodyTube.materialDensity ?? 0);
    ork.addTrapezoidFins(
      body, spec.fins.count, spec.fins.rootChord, spec.fins.tipChord,
      spec.fins.sweep, spec.fins.height, spec.fins.thickness,
      spec.fins.materialDensity ?? 0);
    const mount = ork.addInnerTube(
      body, spec.motorMount.length, spec.motorMount.outerRadius, spec.motorMount.thickness, 0);
    if (spec.parachute) {
      ork.addParachute(body, spec.parachute.diameter, spec.parachute.dragCoefficient ?? 0);
    }
    return new OrkRocket(r, mount);
  }

  /** @deprecated Pairs with build(); the app assigns motors via setMotorById(). */
  setMotor(motor: MotorSpec): void {
    assertFiniteCurve(motor);
    ork.setMotor(
      this.handle, this.mountHandle, motor.designation, motor.diameter, motor.length,
      motor.times, motor.thrusts, motor.masses, motor.cgX, motor.ejectionDelay);
  }

  /**
   * Enable the opt-in "Rogers Modified Barrowman" body-in-presence-of-fins
   * interference (Kbf). Affects both the reported static CP/stability and the
   * flight sim. Call before {@link staticInfo}/{@link simulate}. Off by default;
   * off ⇒ classic Barrowman (bit-identical to before).
   *
   * This flag (or {@link setSupersonicAero}) is also what admits the two halves
   * of the nozzle model — power-on base drag and pressure thrust — for a stage
   * that names a `nozzleExitDiameter`. Both are ours, not desktop
   * OpenRocket 24.12's, so both stay out of the parity model.
   */
  setRogersModifiedBarrowman(enabled: boolean): void {
    ork.setRogersModifiedBarrowman(this.handle, enabled);
  }

  /** Experimental Kbf/Supersonic Mach blend; independent of the endpoint flags. */
  setHybridAero(enabled: boolean): void {
    ork.setHybridAero(this.handle, enabled);
  }

  /** C1 supersonic base: floors the shared base coefficient over Mach 1.3–4 in non-Classic models. On by default since v0.235; pass false for the pre-v0.235 law. */
  setExperimentalSupersonicBase(enabled: boolean): void {
    ork.setExperimentalSupersonicBase(this.handle, enabled);
  }

  /** Two-edge fin thickness-wave sweep relief in non-Classic models. On by default since v0.235; pass false for the pre-v0.235 single-cosine law. */
  setExperimentalSweepWave(enabled: boolean): void {
    ork.setExperimentalSweepWave(this.handle, enabled);
  }

  /** Kbf named-section wave sweep, independent of {@link setExperimentalSweepWave}. On by default since v0.235; pass false for the pre-v0.235 cos² law. */
  setExperimentalKbfSectionSweep(enabled: boolean): void {
    ork.setExperimentalKbfSectionSweep(this.handle, enabled);
  }

  /** The corrected roll pair (round 2 row 24): on by default in every model except Classic, which never reads it. `false` is for A/B research. */
  setExperimentalRollPair(enabled: boolean): void {
    ork.setExperimentalRollPair(this.handle, enabled);
  }

  /** Independently enable pressure thrust in non-Classic models. Enabled by default. */
  setPressureThrustEnabled(enabled: boolean): void {
    ork.setPressureThrustEnabled(this.handle, enabled);
  }

  /** Select the exposed body-base drag law (non-Classic models). Defaults to 'A'; 'off' is the pre-C17 law. */
  setBodyBaseCandidate(candidate: BodyBaseCandidate): void {
    ork.setBodyBaseCandidate(this.handle, candidate);
  }

  /** Select the row 18 boat-tail base law. Defaults to 'A16'; 'off' is the pre-C18 law. */
  setBoatTailCandidate(candidate: BoatTailCandidate): void {
    ork.setBoatTailCandidate(this.handle, candidate);
  }

  /** Select the C25 tail-off law. Defaults to 'sep-linear' since v0.265. Use 'off' for the old step in research runs. */
  setPressureThrustTailoff(tailoff: PressureThrustTailoff): void {
    ork.setPressureThrustTailoff(this.handle, tailoff);
  }

  /** Independently enable power-on nozzle base relief in non-Classic models. Enabled by default. */
  setNozzleBaseReliefEnabled(enabled: boolean): void {
    ork.setNozzleBaseReliefEnabled(this.handle, enabled);
  }

  /** Select the pitch/yaw damping term (non-Classic models). Defaults to 'arm+linear1'; 'off' is the pre-C12 term. */
  setPitchDampingCandidate(candidate: PitchDampingCandidate): void {
    ork.setPitchDampingCandidate(this.handle, candidate);
  }

  /** Experiment band, Mach units. Defaults to 0.8-1.2; requires finite 0 <= low < high. */
  setHybridBand(low: number, high: number): void {
    if (!Number.isFinite(low) || !Number.isFinite(high) || low < 0 || high <= low) {
      throw new RangeError('Hybrid band requires finite 0 <= low < high');
    }
    ork.setHybridBand(this.handle, low, high);
  }

  /**
   * Complete force diagnostics. AoA is radians; angular rates are radians/second.
   * `pitchCenterX` (metres from the nose tip) stands in for the CG a flight would
   * supply; only the row 12 damping (non-Classic, not 'off') reads it. Absent, its
   * damping arms run from the nose tip, so pass the CG when the damping slots matter.
   * `theta` (radians, default 0) is the roll angle of the angle-of-attack plane; the
   * rates are then in that plane's frame, as a flight supplies them.
   */
  forceSamples(machs: number[], aoa = 0, pitchRate = 0, yawRate = 0, rollRate = 0,
    pitchCenterX?: number, theta?: number): AeroForceSample[] {
    const raw = pitchCenterX === undefined && theta === undefined
      ? ork.getForceSamples(this.handle, machs, aoa, pitchRate, yawRate, rollRate)
      : ork.getForceSamplesAbout(this.handle, machs, aoa, pitchRate, yawRate, rollRate,
        pitchCenterX ?? Number.NaN, theta ?? 0);
    return JSON.parse(raw) as AeroForceSample[];
  }

  /** Direct CP/worst-CP and stall diagnostics, optionally from calculator.newInstance(). */
  aeroDiagnostics(mach: number, aoa = 0, clone = false): AeroDiagnostics {
    return JSON.parse(ork.getAeroDiagnostics(this.handle, mach, aoa, clone)) as AeroDiagnostics;
  }

  /**
   * Enable the opt-in supersonic aerodynamics model (RASAero feature #1,
   * Phase 1): corrected supersonic fin normal force, exact NACA-1307 body-fin
   * interference, and Mach-dependent nose CNα — CP moves with Mach above M1
   * instead of collapsing forward. Affects staticInfo, simulate and dragSweep.
   * Off by default; off ⇒ classic Extended Barrowman (bit-identical).
   * Validated against the wind-tunnel anchor suite in validation/.
   *
   * Like {@link setRogersModifiedBarrowman}, this also admits the nozzle model
   * (power-on base drag and pressure thrust) for a stage that names a
   * `nozzleExitDiameter`. The gate is a disjunction: either flag is enough.
   */
  setSupersonicAero(enabled: boolean): void {
    ork.setSupersonicAero(this.handle, enabled);
  }

  /**
   * Boundary-layer transition — allow a **laminar run** over the forward part
   * of the airframe instead of charging the whole rocket as fully turbulent
   * from the nose tip.
   *
   * This is OpenRocket's own `Rocket.perfectFinish` property, exposed here for
   * the first time: until 2026-08-25 it was unreachable through this bridge, so
   * every rocket the app has ever flown was scored fully turbulent. On, the
   * kernel takes its partial-laminar branch — fully laminar (Blasius
   * `1.328/√Re`) below Re 5.39e5, turbulent minus a `1700/Re` laminar-run
   * credit above it, a weaker compressibility correction, and roughness
   * limiting only above Re 1e6. Reynolds number is built from the whole
   * airframe's aerodynamic length, so this is one whole-rocket switch, not a
   * per-component property (the per-component `finish` still drives the
   * roughness limit).
   *
   * Size of the effect, measured on a 1.04 m body: Cf falls ~5 % at Re 1e7,
   * ~39 % at Re 1e6, and the branch is fully laminar below Re 5.4e5 — i.e. it
   * matters for small/slow models and hardly at all for HPR.
   *
   * **Two things it deliberately does not do.**
   * 1. It is **ignored in the parity model**, taking effect only with
   *    {@link setRogersModifiedBarrowman} or {@link setSupersonicAero} on.
   *    Desktop OpenRocket 24.12 never sets this property — it defaults false,
   *    no UI writes it, `.ork` does not store it, and the only call in the
   *    release passes `false` — so honouring it with both flags off would break
   *    the classic model's bit-identical-to-desktop promise. The gate is in the
   *    kernel (`BarrowmanCalculator.partialLaminar`), not in this wrapper.
   * 2. It is **off by default in every model**, including Rogers Kbf. The only
   *    measured cell that could arbitrate the default (ARCAS fins-off, NASA
   *    TN D-4013) had its boundary layer deliberately tripped, so it cannot —
   *    see `validation/scorecard-transition-2026-08-25.md`.
   */
  setPerfectFinish(enabled: boolean): void {
    ork.setPerfectFinish(this.handle, enabled);
  }

  /** Length, mass, CG/CP, stability margin — computed at Mach 0.3, AoA 0. */
  staticInfo(): StaticInfo {
    const parsed = JSON.parse(ork.getStaticInfo(this.handle)) as StaticInfo & { error?: string };
    if (parsed.error) throw new Error(`Static analysis failed: ${parsed.error}`);
    return parsed;
  }

  /** Static info for one component, addressed by its tree-node id. */
  componentInfo(componentId: string): ComponentInfo {
    const parsed = JSON.parse(ork.getComponentInfo(this.handle, componentId)) as ComponentInfo & { error?: string };
    if (parsed.error) throw new Error(`Component info failed: ${parsed.error}`);
    return parsed;
  }

  /**
   * Drag polar sweep (CD vs Mach) with power-off/power-on curves and a
   * per-component breakdown. Static — no flight needed. See {@link DragSweep}.
   */
  dragSweep(options: DragSweepOptions = {}): DragSweep {
    const raw = ork.getDragSweep(this.handle, JSON.stringify({
      machMin: options.machMin ?? 0.05,
      machMax: options.machMax ?? 3.0,
      machStep: options.machStep ?? 0.05,
      aoaDeg: options.aoaDeg ?? 0,
      machAlt: options.machAlt,
      nozzleReliefFade: options.nozzleReliefFade,
    }));
    const parsed = JSON.parse(raw) as DragSweep & { error?: string };
    if (parsed.error) throw new Error(`Drag sweep failed: ${parsed.error}`);
    return parsed;
  }

  simulate(options: SimulationOptions = {}): FlightResult {
    assertWindLevels(options);
    assertGeodeticMethod(options);
    const raw = ork.simulateJson(this.handle, JSON.stringify({
      rodLength: options.launchRodLength ?? 1.0,
      guideAllowance: options.guideAllowance !== false,
      rodAngle: options.launchRodAngle ?? 0,
      // No `??` default: undefined drops out of the JSON, and the kernel's own
      // π/2 applies — see SimulationOptions.launchRodDirection.
      rodDirection: options.launchRodDirection,
      windAverage: options.windAverage ?? 0,
      windStdDeviation: options.windStdDeviation ?? 0,
      // Absent unless given: JSON.stringify drops undefined, so a flight with no
      // levels (and no reference) sends the kernel the very string it always
      // did; an empty list is sent as no list. The kernel reads the reference
      // only when there are levels to measure.
      windLevels: options.windLevels?.length ? options.windLevels : undefined,
      windAltitudeReference: options.windAltitudeReference,
      launchAltitude: options.launchAltitude ?? 0,
      temperature: options.temperature,
      pressure: options.pressure,
      launchLatitude: options.launchLatitude,
      launchLongitude: options.launchLongitude,
      // Absent unless given, like the levels above: undefined drops out of the
      // JSON, and the kernel flies its spherical default.
      geodeticMethod: options.geodeticMethod,
      timeStep: options.timeStep ?? DEFAULT_TIME_STEP_S,
      maxTime: options.maxTime,
      randomSeed: options.randomSeed,
      series: options.series,
      delayProbe: options.delayProbe,
      pressureThrustEnabled: options.pressureThrustEnabled,
      nozzleBaseReliefEnabled: options.nozzleBaseReliefEnabled,
      bodyBaseCandidate: options.bodyBaseCandidate,
      pitchDampingCandidate: options.pitchDampingCandidate,
      boatTailCandidate: options.boatTailCandidate,
      pressureThrustTailoff: options.pressureThrustTailoff,
      experimentalRollPair: options.experimentalRollPair,
    }));
    const parsed = JSON.parse(raw) as FlightResult & { error?: string };
    if (parsed.error) {
      throw new Error(`Simulation failed: ${parsed.error}`);
    }
    return parsed;
  }
}

/** C25 equation probe: the kernel's SP-8039 arithmetic for one motor copy (no flight). */
export interface PressureThrustTailoffProbe {
  eps: number;
  /** Full-flow P_e/P_a at the eq. (32) onset; null when eps <= 1. */
  onsetExitToAmbient: number | null;
  chokeRatio: number;
  fade: number;
  /** Round 2: the base relief's own flight-state factor r. */
  relief: number;
  /** 0 full flow, 1 flight separated only, 2 stand separated, 3 closing ramp, 4 eps <= 1. */
  reason: number;
  clamped: boolean;
  chamberPressure: number | null;
  /** Round 3, the sep-linear arms only: F_sep,stand and F_sep,flight (N); null for the other arms. */
  sepThrustStand: number | null;
  sepThrustFlight: number | null;
}

/** Research/test only: f for one motor copy at a stand thrust (N) and an ambient pressure (Pa). */
export function probePressureThrustTailoff(tailoff: Exclude<PressureThrustTailoff, 'off'>,
  throatDiameterM: number, exitDiameterM: number, copyThrustN: number, ambientPa: number): PressureThrustTailoffProbe {
  return JSON.parse(ork.probePressureThrustTailoff(tailoff, throatDiameterM, exitDiameterM, copyThrustN,
    ambientPa)) as PressureThrustTailoffProbe;
}

/**
 * Frees all engine-side objects (all OrkRocket handles become invalid). Handle
 * numbers are NOT reused afterwards, so any call on an OrkRocket built before
 * the reset throws `stale engine handle` rather than addressing whatever rocket
 * was built next under the same number — which is what it did until the
 * 2026-09-22 audit, when the kernel restarted its numbering at 1 on every reset.
 */
export function resetEngine(): void {
  ork.reset();
}

/**
 * The length unit the user reads ("mm", "cm", "m", "in", "ft"). The kernel
 * decides an airframe diameter step, gap or overlap by comparing the two values
 * as display strings in this unit, as desktop does in its own; it starts in cm.
 * Formatting only: no computed number depends on it. Unknown symbols are ignored.
 */
export function setEngineLengthUnit(symbol: string): void {
  ork.setLengthUnit(symbol);
}

/** Kernel work since the last {@link takeKernelWorkCounters} call (see that function). */
export interface KernelWorkCounters {
  /** Child-list entries the kernel's tree-structure check and child-index lookup scanned. */
  structureScanSteps: number;
  /** Times the airframe geometry check (diameter steps, gaps, overlaps) ran. */
  geometryChecks: number;
  /** Base-cover calculations that used in-line pod geometry. */
  inlinePodBaseCovers: number;
  /** Siblings the fin-interference count and a centering ring's automatic inner radius visited. */
  siblingScanSteps: number;
  /** Stored warnings a new warning was compared against before it was kept. */
  messageScanSteps: number;
  /** Stage numbers and stage flags the kernel's stage bookkeeping probed. */
  stageScanSteps: number;
}

/**
 * Counts of kernel work since the last call, which this call zeroes. Counts,
 * not timings: the app's tests hold a design build to work linear in the parts
 * under one parent, and to one geometry check per static analysis, on any
 * machine (2026-10-11; engine-java/patches/LEDGER.md). Nothing reads them in a
 * build or a flight.
 */
export function takeKernelWorkCounters(): KernelWorkCounters {
  return JSON.parse(ork.takeWorkCounters()) as KernelWorkCounters;
}
