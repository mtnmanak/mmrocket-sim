/**
 * MMRocket Sim — simulation engine package.
 *
 * ENGINE INVARIANTS (mirroring OpenRocket's info.openrocket.core):
 *  - All internal quantities are pure SI: meters, kilograms, seconds, newtons.
 *  - All internal angles are RADIANS. Degrees appear only at the file-format
 *    boundary (.ork stores some angles in degrees) and the UI boundary.
 *  - Rocket orientation is tracked as a quaternion, never Euler angles.
 *  - Numerical integration: RK4 with adaptive time step (error ~O(dt^4)).
 *  - Aerodynamics: Extended Barrowman method (CP, normal force, drag).
 *  - Atmosphere: International Standard Atmosphere (sea level +15 °C,
 *    -6.5 °C/km lapse, 101325 Pa), base configurable to launch-site altitude.
 *  - After recovery deployment the simulation drops from 6DOF to 3DOF
 *    (position only); parachute Cd defaults to 0.8 referenced to canopy area.
 *
 * Engine track (decided in Phase 0, validated in P1.1–P1.4): the REAL
 * OpenRocket physics kernel, carved from info.openrocket.core and compiled
 * to JS by TeaVM, differentially tested against the JVM. See engine-java/.
 * This package is the typed wrapper around that artifact.
 */

export {
  boosterBranches,
  DEFAULT_TIME_STEP_S,
  OrkRocket,
  probePressureThrustTailoff,
  resetEngine,
  setEngineLengthUnit,
  takeKernelWorkCounters,
  type AeroForceSample,
  type AeroDiagnostics,
  type BodyBaseCandidate,
  type PitchDampingCandidate,
  type BoatTailCandidate,
  type PressureThrustTailoff,
  type PressureThrustTailoffCounts,
  type PressureThrustTailoffProbe,
  type ComponentInfo,
  type ComponentNode,
  type ComponentPosition,
  type ComponentType,
  type DragCurve,
  type DragSweep,
  type DragSweepOptions,
  type EngineWarning,
  type FlightBranch,
  type FlightEvent,
  type FlightResult,
  type FlightSeries,
  type FlightSummary,
  type GeodeticMethod,
  type IgnitionEvent,
  type KernelWorkCounters,
  type MotorSpec,
  type SeparationEvent,
  type NoseShape,
  type RocketSpec,
  type RocketTree,
  type SimulationOptions,
  type NozzleTermOptions,
  type NozzleImpulses,
  type StaticInfo,
  type WindLevel,
} from './orkEngine.js';

/**
 * Kernel console output. OpenRocket's core logs at INFO throughout a flight and
 * TeaVM wires that to console.error, so it is captured into a ring buffer
 * instead of the console — read it with kernelLog(), or setKernelLogEcho(true)
 * to watch it live while debugging.
 */
export { clearKernelLog, kernelLog, setKernelLogEcho } from './kernelLogSink.js';

export const ENGINE_VERSION = '0.0.1';

/** Standard gravitational acceleration (m/s^2). */
export const G0 = 9.80665;

/**
 * The direction the kernel's wind blows FROM (radians, compass: 0 = north,
 * π/2 = east) — PinkNoiseWindModel's `direction = Math.PI / 2`, "an East
 * wind", which nothing in the app or this wrapper ever sets. So it is also the
 * rod direction that leans a tilted rod straight into the wind (the kernel's
 * own `rodDirection` default, OrkEngine.simulateJson): the app's Rod aim is
 * measured from it, and `SimulationOptions.launchRodDirection` is this plus
 * the aim. Downwind — the app's WIND_BLOWS_TOWARD_DEG, 270° — is this plus π.
 */
export const KERNEL_WIND_FROM_RAD = Math.PI / 2;

/** ISA sea-level conditions. */
export const ISA_SEA_LEVEL = {
  temperatureK: 288.15, // +15 °C
  pressurePa: 101325,
  lapseRateKPerM: -0.0065,
} as const;
