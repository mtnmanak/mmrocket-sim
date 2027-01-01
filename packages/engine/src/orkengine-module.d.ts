/** Ambient types for the vendored TeaVM engine artifact (see engine-java/). */
declare module '*orkengine.mjs' {
  export function reset(): void;
  export function releaseRocket(rocket: number): void;
  export function setLengthUnit(symbol: string): void;
  export function takeWorkCounters(): string;
  export function newRocket(): number;
  export function buildRocket(treeJson: string): number;
  export function setMotorById(
    rocket: number, componentId: string, designation: string, diameter: number,
    length: number, times: number[], thrusts: number[], masses: number[],
    cgX: number, ejectionDelay: number): void;
  export function setMotorIgnitionById(
    rocket: number, componentId: string, ignitionEvent: string, ignitionDelay: number): void;
  export function addNoseCone(
    rocket: number, length: number, aftRadius: number,
    thickness: number, shape: string, materialDensity: number): number;
  export function addBodyTube(
    rocket: number, length: number, outerRadius: number,
    thickness: number, materialDensity: number): number;
  export function addTrapezoidFins(
    parent: number, finCount: number, rootChord: number, tipChord: number,
    sweep: number, height: number, thickness: number, materialDensity: number): number;
  export function addInnerTube(
    parent: number, length: number, outerRadius: number,
    thickness: number, materialDensity: number): number;
  export function addParachute(parent: number, diameter: number, dragCoefficient: number): number;
  export function setMotor(
    rocket: number, mount: number, designation: string, diameter: number, length: number,
    times: number[], thrusts: number[], masses: number[], cgX: number, ejectionDelay: number): void;
  export function getStaticInfo(rocket: number): string;
  export function getComponentInfo(rocket: number, componentId: string): string;
  export function simulate(
    rocket: number, launchRodLength: number, launchRodAngle: number,
    windAverage: number, windStdDeviation: number, launchAltitude: number,
    timeStep: number): string;
  export function simulateJson(rocket: number, optionsJson: string): string;
  export function getDragSweep(rocket: number, optionsJson: string): string;
  export function setRogersModifiedBarrowman(rocket: number, enabled: boolean): void;
  export function setSupersonicAero(rocket: number, enabled: boolean): void;
  export function setPressureThrustEnabled(rocket: number, enabled: boolean): void;
  export function setNozzleBaseReliefEnabled(rocket: number, enabled: boolean): void;
  export function setBodyBaseCandidate(rocket: number, candidate: string): void;
  export function setPitchDampingCandidate(rocket: number, candidate: string): void;
  export function setBoatTailCandidate(rocket: number, candidate: string): void;
  export function setPressureThrustTailoff(rocket: number, tailoff: string): void;
  export function probePressureThrustTailoff(tailoff: string, throatDiameter: number, exitDiameter: number,
    copyThrust: number, ambientPressure: number): string;
  export function setHybridAero(rocket: number, enabled: boolean): void;
  export function setExperimentalSupersonicBase(rocket: number, enabled: boolean): void;
  export function setExperimentalSweepWave(rocket: number, enabled: boolean): void;
  export function setExperimentalKbfSectionSweep(rocket: number, enabled: boolean): void;
  export function setExperimentalRollPair(rocket: number, enabled: boolean): void;
  export function setHybridBand(rocket: number, low: number, high: number): void;
  export function getAeroDiagnostics(rocket: number, mach: number, aoa: number, clone: boolean): string;
  export function getForceSamples(rocket: number, machs: number[], aoa: number,
    pitchRate: number, yawRate: number, rollRate: number): string;
  export function getForceSamplesAbout(rocket: number, machs: number[], aoa: number,
    pitchRate: number, yawRate: number, rollRate: number, pitchCenterX: number, theta: number): string;
  export function setPerfectFinish(rocket: number, enabled: boolean): void;
  export function main(): void;
}
