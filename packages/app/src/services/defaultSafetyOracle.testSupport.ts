import type { FlightResult, RocketTree, StaticInfo } from '@online-openrocket/engine';
import { IMPERIAL_UNITS, METRIC_UNITS, type UnitSelection } from '../prefs/units.js';
import { testMotor } from './autoDelay.testSupport.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { buildSimRun, SAFETY, type SimRun } from './simReport.js';
import { APP_VERSION } from '../version.js';

export const defaultOracleUnits = [METRIC_UNITS, IMPERIAL_UNITS];

/**
 * The default-output digests were recorded from 047da438 (v0.251), and the exports print the app version a flight was
 * flown with. Without this pin every release breaks the digests while nothing they guard has changed. The stamp itself is
 * checked first, so the pin cannot hide a wrong one.
 */
export const flownAtBaseVersion = (run: SimRun): SimRun => {
  if (run.appVersion !== APP_VERSION || run.exportContext?.appVersion !== APP_VERSION) {
    throw new Error(`the fixture flight is stamped ${String(run.appVersion)} / ${String(run.exportContext?.appVersion)}, not ${APP_VERSION}`);
  }
  return { ...run, appVersion: '0.251', exportContext: { ...run.exportContext, appVersion: '0.251' } };
};

const rocketName = 'Boundary fixture';
export const defaultOracleTree: RocketTree = { name: rocketName, components: [{ type: 'stage', children: [
  { type: 'bodytube', id: 'body', length: 0.6, outerRadius: 0.024, thickness: 0.001, children: [
    { type: 'parachute', id: 'drogue', name: 'Drogue', diameter: 0.15, cd: 0.8, deployEvent: 'apogee' },
    { type: 'parachute', id: 'main', name: 'Main', diameter: 0.6, cd: 0.8, deployEvent: 'altitude' },
  ] },
] }] };

export const defaultOracleInfo: StaticInfo = {
  length: 0.6, lengthAerodynamic: 0.6, mass: 0.5, massEmpty: 0.4, cgEmpty: 0.2, cg: 0.26,
  rotationalInertia: 1.2e-4, longitudinalInertia: 3.4e-3,
  rotationalInertiaEmpty: 1.0e-4, longitudinalInertiaEmpty: 3.0e-3,
  cp: 0.356, cna: 8, stabilityCalibers: 2, refDiameter: 0.048, warnings: 0, warningTexts: [],
};

const bounds = [
  ['landing', SAFETY.maxLandingRate],
  ['opening', SAFETY.maxDeploymentVelocity], ['opening', SAFETY.warnDeploymentVelocity],
  ['drogue', SAFETY.maxDrogueDescentRate], ['drogue', SAFETY.warnDrogueDescentRate],
  ['rodExit', SAFETY.minRodExitVelocity], ['thrustToWeight', SAFETY.minThrustToWeight],
  ['margin', SAFETY.minStaticMargin], ['margin', SAFETY.maxStaticMargin],
] as const;
const offsets = [-0.1, -0.02, -0.005, -0.0005, 0, 0.0005, 0.005, 0.02, 0.1];

export function defaultBoundaryRuns(units: UnitSelection) {
  return bounds.flatMap(([field, limit], boundIndex) => offsets.map((offset, offsetIndex) => {
    const value = limit * (1 + offset);
    const values = { landing: 4, opening: 3, drogue: 15, rodExit: 18, thrustToWeight: 8, margin: 2 };
    values[field] = value;
    const { landing, opening, drogue, rodExit, thrustToWeight, margin } = values;
    const time = [0, 0.2, 2, 7, 7.5, 29.8, 30, 30.5, 90];
    const velocity = [0, rodExit, 100, opening, drogue, drogue, drogue, landing, landing];
    const mainAltitude = landing * 60;
    const apogee = mainAltitude + drogue * 23;
    // A power of two keeps the Mach round trip exact at the verdict thresholds.
    const soundSpeed = 256;
    const result = {
      summary: {
        maxAltitude: apogee, maxVelocity: 100, maxAcceleration: 120, maxMachNumber: 0.3, timeToApogee: 7,
        flightTime: 90, groundHitVelocity: landing, launchRodVelocity: rodExit, deploymentVelocity: opening, optimumDelay: 5,
      },
      events: [
        { type: 'LAUNCH', time: 0 }, { type: 'LAUNCHROD', time: 0.2 }, { type: 'BURNOUT', time: 2 },
        { type: 'APOGEE', time: 7 }, { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 7, source: 'Drogue', sourceId: 'drogue' },
        { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 30, source: 'Main', sourceId: 'main' },
        { type: 'GROUND_HIT', time: 90 }, { type: 'SIMULATION_END', time: 90 },
      ],
      series: {
        time, altitude: [0, 3, 100, apogee, apogee - drogue * 0.5, mainAltitude + drogue * 0.2, mainAltitude, mainAltitude - landing * 0.5, 0],
        velocity,
        Vz: [0, rodExit, 100, 0, -drogue, -drogue, -drogue, -landing, -landing],
        acceleration: [0, 120, 30, -9.8, -9.8, -9.8, -9.8, -9.8, 0],
        mass: time.map(() => 0.5), g: time.map(() => 10), thrust: [0, thrustToWeight * 5, 0, 0, 0, 0, 0, 0, 0],
        aoa: time.map(() => 0), drag: time.map(() => 0),
        mach: velocity.map(speed => speed / soundSpeed), Vs: time.map(() => soundSpeed),
        stability: time.map(() => margin), cpLocation: time.map(() => 0.26 + margin * 0.048), cgLocation: time.map(() => 0.26),
      },
      effectiveLaunchRodLength: 0,
    } as unknown as FlightResult;
    const id = `boundary-${boundIndex}-${offsetIndex}`;
    const flown = buildSimRun({ result, info: defaultOracleInfo, motor: testMotor().spec, launch: DEFAULT_CONDITIONS,
      advisoryTree: defaultOracleTree, rocketName, execMs: 1, units });
    const measured = {
      landing: flown.landingRate, opening: flown.deployments?.[0]?.velocityAtDeployment, drogue: flown.deployments?.[0]?.descentRate,
      rodExit: flown.rodExitVelocity, thrustToWeight: flown.thrustToWeightAtRod, margin: flown.launchStaticMarginCal,
    }[field];
    // From rest to rod departure over 3 m, so both Batch thresholds can be reached or missed.
    const railProfile = { segments: [[0, rodExit, 0, 3] as [number, number, number, number]],
      railM: 3, offsetM: 0, allowance: false, thrustEnded: false };
    return { run: flownAtBaseVersion({ ...flown, id, when: 0, railProfile }), field, value, measured };
  }));
}
