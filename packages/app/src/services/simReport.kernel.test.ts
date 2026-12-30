import { describe, expect, it, vi } from 'vitest';
import { railNeeded, railNeededLine } from './railNeeded.js';
import type { ComponentNode, MotorSpec, RocketTree } from '@online-openrocket/engine';
import type { FlightResult, FlightSeries } from '@online-openrocket/engine';
import { buildSimRun, extractLandingDrift, flightStoppedEarly, kernelGravity, rodExitFromSeries, WIND_BLOWS_TOWARD_DEG } from './simReport.js';
import { runsToCsv } from './simStore.js';
import { formatWarning } from './simWarnings.js';
import { DEFAULT_CONDITIONS, kernelSimOptions } from '../components/LaunchPanel.js';
import { densityAltitudeM, flightAtmospherePressure, isaAltitudeForDensity, padAir } from './atmosphere.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { flyImpulseBand } from './impulseBand.js';
import { probeFlight, testResolution } from './autoDelay.testSupport.js';
import { engineTree } from '../tree/treeModel.js';
import type { MountMotor } from '../model/design.js';

/**
 * Simulation warnings and landing drift, end-to-end through the REAL kernel
 * (TeaVM artifact): the engine must emit the warning/series, and simReport
 * must surface them into the SimRun the report and CSV render.
 */

const C6: MotorSpec = {
  designation: 'C6', diameter: 0.018, length: 0.07,
  times: [0, 0.1, 0.3, 0.5, 1.0, 1.5, 1.85, 2.0],
  thrusts: [0, 12.0, 6.0, 5.1, 4.9, 4.8, 4.5, 0],
  masses: [0.024, 0.0231, 0.0215, 0.0202, 0.0174, 0.0147, 0.0133, 0.0132],
  cgX: 0.035, ejectionDelay: 5.0,
};

/** The reference test rocket, with or without its parachute. */
const tree = (withChute: boolean): RocketTree => ({
  name: withChute ? 'Chuted' : 'Ballistic',
  components: [
    { type: 'nosecone', length: 0.07, aftRadius: 0.012, thickness: 0.002, shape: 'ogive' } as ComponentNode,
    {
      type: 'bodytube', length: 0.3, outerRadius: 0.012, thickness: 0.0003, density: 950,
      children: [
        { type: 'trapezoidfinset', finCount: 3, rootChord: 0.05, tipChord: 0.03, sweep: 0.02, height: 0.03, thickness: 0.003 },
        { type: 'innertube', id: 'mount', length: 0.07, outerRadius: 0.0095, thickness: 0.0005, motorMount: true },
        ...(withChute ? [{ type: 'parachute', diameter: 0.3 } as ComponentNode] : []),
      ],
    } as ComponentNode,
  ],
});

it('Dec21:S7a-b3 uses the measured vertical airspeed of a settled drogue in 5 m/s wind', async () => {
  const { OrkRocket } = await import('@online-openrocket/engine');
  const design = tree(false);
  design.components[1]!.children!.push(
    { type: 'parachute', id: 'drogue', name: 'Drogue', diameter: 0.12, cd: 0.8, deployEvent: 'apogee' },
    { type: 'parachute', id: 'main', name: 'Main', diameter: 0.3, cd: 0.8, deployEvent: 'altitude', deployAltitude: 30 },
  );
  const rocket = OrkRocket.buildTree(design);
  const launch = { ...DEFAULT_CONDITIONS, windAverage: 5, windStdDev: 0 };
  try {
    rocket.setMotorById('mount', C6);
    const result = rocket.simulate({ ...kernelSimOptions(launch), series: 'summary' });
    const run = buildSimRun({ result, info: rocket.staticInfo(), motor: C6, launch, rocketName: 'Dual deployment', execMs: 0 });
    const [drogue, main] = run.deployments;
    expect(main?.device).toBe('Main');
    expect(main?.openingSpeedBasis).toBe('airspeed');
    const sample = result.series.time.indexOf(main!.time);
    expect(sample).toBeGreaterThan(0);
    const vertical = Math.abs(result.series['Vz']![sample]!);
    expect(main!.time - drogue!.time).toBeGreaterThan(2);
    // After the drogue has settled, unresolved lateral airspeed contributes
    // less than 0.05 m/s to the opening speed. Ground speed still adds drift.
    expect(Math.abs(main!.velocityAtDeployment! - vertical)).toBeLessThan(0.05);
    expect(main!.groundSpeedAtDeployment).toBeGreaterThan(main!.velocityAtDeployment! + 0.1);
  } finally {
    rocket.release();
  }
});

it('uses the coarse effective guide crossing when the first CP sample is still in range', async () => {
  const { OrkRocket } = await import('@online-openrocket/engine');
  const rocket = OrkRocket.buildTree(tree(true));
  const launch = { ...DEFAULT_CONDITIONS, launchRodLengthM: 0.8, windAverage: 11, windStdDev: 0, timeStepS: 0.20 };
  try {
    rocket.setMotorById('mount', C6);
    const result = rocket.simulate(kernelSimOptions(launch));
    const { time, aoa, cpLocation } = result.series;
    const cpIndex = cpLocation.findIndex(Number.isFinite);
    const crossing = rodExitFromSeries(result.series, result.effectiveLaunchRodLength!, launch.timeStepS)!;
    const after = time.findIndex(t => t >= crossing.time);
    const before = after - 1;
    const fraction = (crossing.time - time[before]!) / (time[after]! - time[before]!);
    const exitAngle = aoa[before]! + fraction * (aoa[after]! - aoa[before]!);
    expect(aoa[cpIndex]).toBeLessThan(28 * Math.PI / 180);
    expect(exitAngle).toBeGreaterThan(28 * Math.PI / 180);
    const run = buildSimRun({ result, info: rocket.staticInfo(), motor: C6, launch, rocketName: 'Coarse exit',
      execMs: 0, windReserveRocket: rocket });
    expect(run.windAngleReserve?.exitAngleRad).toBeCloseTo(exitAngle, 9);
    expect(run.windAngleReserve?.marginCal).toBeNull();
    expect(run.launchStaticMarginCal).toBe(result.series.stability[cpIndex]);
  } finally {
    rocket.release();
  }
}, 30000);

it.each([false, true])('uses the flown layered atmosphere on standard, warm and cold days (Kbf: %s)', async effectiveKbf => {
  const { OrkRocket } = await import('@online-openrocket/engine');
  const rocket = OrkRocket.buildTree(tree(true));
  try {
    rocket.setMotorById('mount', C6);
    const model = { effectiveKbf };
    rocket.setRogersModifiedBarrowman(effectiveKbf);
    for (const temperatureC of [null, 35, -10]) {
      const launch = { ...DEFAULT_CONDITIONS, launchAltitudeM: 1100, temperatureC, windAverage: 0, windStdDev: 0 };
      const result = rocket.simulate({ ...kernelSimOptions(launch, model), series: 'full' });
      const run = buildSimRun({ result, info: rocket.staticInfo(), motor: C6, launch,
        rocketName: 'Pressure altitude', rogersKbf: effectiveKbf, execMs: 0 });
      expect(run.maxAltitude).toBeGreaterThan(20);
      expect(Number.isFinite(run.barometricApogeeM)).toBe(true);
      const difference = run.barometricApogeeM! - run.maxAltitude;
      const pressureAt = flightAtmospherePressure(padAir(launch, model), model);
      const padSample = result.series.altitude.findIndex((h, i) => h === 0 && Number.isFinite(result.series['P']?.[i]));
      // The live pad is 20% of the way through the kernel's 1000–1500 m pressure cell.
      const interpolated = 0.8 * pressureAt(-100) + 0.2 * pressureAt(400);
      expect(result.series['P']?.[padSample]).toBeCloseTo(interpolated, 5);
      if (temperatureC === null) expect(Math.abs(difference)).toBeLessThan(run.maxAltitude * 0.001);
      else if (temperatureC > 0) expect(difference).toBeLessThan(-run.maxAltitude * 0.02);
      else expect(difference).toBeGreaterThan(run.maxAltitude * 0.02);
    }
  } finally {
    rocket.release();
  }
});

it('Dec21:S7a-b1 scales each ignited mount, including after touchdown, and skips a flight without apogee', async () => {
  const { OrkRocket } = await import('@online-openrocket/engine');
  const design = tree(true);
  design.components[1]!.children!.push({ ...design.components[1]!.children![1]!, id: 'second' });
  const launch = { ...DEFAULT_CONDITIONS, launchAltitudeM: 2000, temperatureC: 25 };
  const opts = kernelSimOptions(launch, { effectiveKbf: true });
  const assigned: [string, MountMotor][] = [['mount', 'Black Powder'], ['second', 'Composite']].map(([id, propellant]) =>
    [id!, { label: 'C6', spec: C6, meta: { label: 'C6', propellant }, ignition: { event: 'automatic', delay: 0 } }]);
  const rocket = OrkRocket.buildTree(engineTree(design));
  rocket.setRogersModifiedBarrowman(true);
  for (const [id] of assigned) rocket.setMotorById(id, C6);
  const result = rocket.simulate(opts);
  expect(result.events.filter(event => event.type === 'IGNITION').map(event => event.motorMountId)).toEqual(expect.arrayContaining(['mount', 'second']));
  const motors = vi.spyOn(OrkRocket.prototype, 'setMotorById');
  const model = vi.spyOn(OrkRocket.prototype, 'setRogersModifiedBarrowman');
  const simulate = vi.spyOn(OrkRocket.prototype, 'simulate');
  try {
    const input = { tree: design, assigned, hardware: undefined, refusedMountIds: [], launch, primaryMountId: 'mount',
      run: { aeroModel: 'classic' as const, rogersKbf: true }, flight: { result, usedSupersonic: false, execMs: 0,
        flownDelayS: C6.ejectionDelay, delayResolution: testResolution(assigned, [5, 5]) } };
    expect(flyImpulseBand({ ...input, flight: { ...input.flight,
      result: { ...result, events: result.events.filter(event => event.type !== 'APOGEE') } } })).toBeNull();
    expect(simulate).not.toHaveBeenCalled();
    const ground = result.events.find(event => event.type === 'GROUND_HIT')!;
    const events = result.events.map(event => event.type === 'IGNITION' && event.motorMountId === 'second'
      ? { ...event, time: ground.time + 1 } : event);
    const band = flyImpulseBand({ ...input, flight: { ...input.flight, result: { ...result, events } } });
    expect(band?.percentages).toEqual([3, 10]);
    expect(band?.lowerThrustApogeeM).toBeLessThan(band?.higherThrustApogeeM ?? 0);
    const installedThrusts = (id: string) => motors.mock.calls.filter(([mount]) => mount === id).map(([, spec]) => spec.thrusts[1]);
    expect(installedThrusts('mount')).toEqual(expect.arrayContaining([C6.thrusts[1]! * 0.9, C6.thrusts[1]! * 1.1]));
    expect(installedThrusts('second')).toEqual(expect.arrayContaining([C6.thrusts[1]! * 0.97, C6.thrusts[1]! * 1.03]));
    expect(model).toHaveBeenCalledWith(true);
    expect(simulate).toHaveBeenCalledTimes(2);
    for (const [options] of simulate.mock.calls) expect(options?.pressure).toBeCloseTo(opts.pressure!, 6);
  } finally {
    motors.mockRestore();
    model.mockRestore();
    simulate.mockRestore();
    rocket.release();
  }
});

it.each(['SIM_ABORT', 'SIMULATION_END'] as const)('rejects an impulse probe with %s before main touchdown', async end => {
  const { OrkRocket } = await import('@online-openrocket/engine');
  const assigned: [string, MountMotor][] = [['mount', { label: 'C6', spec: C6,
    meta: { label: 'C6', propellant: 'Black Powder' }, ignition: { event: 'automatic', delay: 0 } }]];
  const completed = { ...probeFlight(['mount']), events: [
    { type: 'IGNITION' as const, motorMountId: 'mount', time: 0 },
    { type: 'APOGEE' as const, time: 6 },
    { type: 'GROUND_HIT' as const, time: 12 },
  ] };
  const early = [...completed.events.slice(0, 2), { type: end, time: 8 }];
  const stopped = { ...completed, events: early };
  const boosterStopped = { ...completed, branches: [
    { name: 'Sustainer', events: completed.events, series: completed.series },
    { name: 'Booster', events: early, series: completed.series },
  ] };
  expect(flightStoppedEarly(boosterStopped)).toBe(true);
  const input = { tree: tree(true), assigned, hardware: undefined, refusedMountIds: [], launch: DEFAULT_CONDITIONS,
    primaryMountId: 'mount', run: { aeroModel: 'classic' as const, rogersKbf: false },
    flight: { result: completed, delayResolution: testResolution(assigned, [5]), usedSupersonic: false,
      execMs: 0, flownDelayS: C6.ejectionDelay } };
  const simulate = vi.spyOn(OrkRocket.prototype, 'simulate')
    .mockReturnValueOnce(stopped).mockReturnValueOnce(boosterStopped);
  try {
    expect(flyImpulseBand(input)).toMatchObject({
      lowerThrustApogeeM: null, higherThrustApogeeM: completed.summary.maxAltitude,
    });
    if (end === 'SIM_ABORT') expect(flyImpulseBand({ ...input, flight: { ...input.flight, result: stopped } })).toBeNull();
    expect(simulate).toHaveBeenCalledTimes(2);
  } finally {
    simulate.mockRestore();
  }
});

it.each([['Black Powder', 0.10], ['Composite', 0.03]] as const)(
  're-flies %s with its default band, retaining all times, masses and the main flight',
  async (propellant, change) => {
    const { OrkRocket } = await import('@online-openrocket/engine');
    const design = tree(true);
    const rocket = OrkRocket.buildTree(engineTree(design));
    const launch = { ...DEFAULT_CONDITIONS, windSpeedAvg: 0, windStdDev: 0 };
    const assigned: [string, MountMotor][] = [['mount', { label: 'C6', spec: C6,
      meta: { label: 'C6', propellant }, ignition: { event: 'automatic', delay: 0 } }]];
    const delayResolution = testResolution(assigned, [C6.ejectionDelay]);
    rocket.setMotorById('mount', C6);
    const opts = kernelSimOptions(launch);
    const result = rocket.simulate(opts);
    const test = vi.spyOn(OrkRocket.prototype, 'setMotorById');
    try {
      const band = flyImpulseBand({ tree: design, assigned, hardware: undefined, refusedMountIds: [], launch,
        primaryMountId: 'mount', run: { aeroModel: 'classic', rogersKbf: false },
        flight: { result, delayResolution, usedSupersonic: false, execMs: 0, flownDelayS: C6.ejectionDelay } });
      expect(band?.percentages).toEqual([change * 100]);
      expect(band?.lowerThrustApogeeM).toBeLessThan(result.summary.maxAltitude);
      expect(band?.higherThrustApogeeM).toBeGreaterThan(result.summary.maxAltitude);
      const thrusts = test.mock.calls.map(([, spec]) => spec.thrusts[1]);
      for (const direction of [-1, 1]) {
        expect(thrusts).toContain(C6.thrusts[1]! * (1 + direction * change));
      }
      for (const [, spec] of test.mock.calls) {
        expect(spec.times).toEqual(C6.times);
        expect(spec.masses).toEqual(C6.masses);
        expect(spec.ejectionDelay).toBe(C6.ejectionDelay);
      }
      expect(rocket.simulate(opts).summary.maxAltitude).toBe(result.summary.maxAltitude);
    } finally {
      test.mockRestore();
      rocket.release();
    }
  },
);

it.each([false, true])('names the guiding rail line with three button stations (mixed lugs: %s)', async (withLug) => {
  const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
  resetEngine();
  const design = tree(true);
  const body = design.components[1]!;
  body.length = 0.8;
  // Aft edges are 0.1/0.3/0.6 m from the tail. Only 0.1 and 0.6
  // share a rail line; the globally second-from-aft station cannot guide it.
  for (const [gap, angleOffset] of [[0.1, 0], [0.3, Math.PI], [0.6, 0]] as const) {
    body.children!.push({ type: 'railbutton', outerDiameter: 0.01,
      instanceCount: 1, angleOffset,
      position: { method: 'top', offset: 0.8 - gap - 0.005 } });
  }
  if (withLug) body.children!.push({ type: 'launchlug', length: 0.02,
    outerRadius: 0.003, thickness: 0.001,
    position: { method: 'top', offset: 0.8 - 0.2 - 0.02 } });
  const rocket = OrkRocket.buildTree(design);
  rocket.setMotorById('mount', C6);
  const launch = { ...DEFAULT_CONDITIONS, launchRodLengthM: 1 };
  const result = rocket.simulate({ ...kernelSimOptions(launch), randomSeed: 42 });
  const run = buildSimRun({ result, info: rocket.staticInfo(), motor: C6, launch,
    rocketName: 'Three stations on two rail lines', execMs: 0 });
  expect(run.railProfile?.guideKind).toBe(withLug ? 'mixed-buttons' : 'buttons');
  // Nanometre tolerance allows floating-point geometry noise, but distinguishes
  // the 0.6 m aft edge from its centre (0.605 m) and the other station (0.3 m).
  expect(result.effectiveLaunchRodLength).toBeCloseTo(0.4, 9);
  expect(run.railProfile?.offsetM).toBeCloseTo(0.6, 9);
  const line = railNeededLine(run.railProfile, 15, 'm', 'm/s');
  expect(line).toContain('the bottom edge of the second rail button up from the tail on the line the rail runs through (the upper button on a two-button rocket)');
  expect(line).toContain('from that button edge to the end of the rail');
  if (withLug) expect(line).toContain('the app used the shorter travel (buttons)');
}, 30000);

it('re-flies exactly the computed rail and exits within 0.1 m/s of the target', async () => {
  const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
  resetEngine();
  const design = tree(true);
  const body = design.components[1]!;
  body.children![0] = {
    type: 'freeformfinset', finCount: 3, thickness: 0.003, crossSection: 'rounded',
    points: [[0, 0], [0.02, 0.03], [0.05, 0.03], [0.05, 0]],
  } as ComponentNode;
  body.children!.push({ type: 'launchlug', length: 0.02, outerRadius: 0.003,
    thickness: 0.001, position: { method: 'top', offset: 0.1 } } as ComponentNode);
  const rocket = OrkRocket.buildTree(design);
  rocket.setMotorById('mount', C6);
  const fly = (length: number, allowance: boolean) => {
    const launch = { ...DEFAULT_CONDITIONS, launchRodLengthM: length, launchGuideAllowance: allowance };
    const result = rocket.simulate({ ...kernelSimOptions(launch), randomSeed: 42 });
    return buildSimRun({ result, info: rocket.staticInfo(), motor: C6, launch, rocketName: 'Rail test', execMs: 0 });
  };
  for (const allowance of [true, false]) {
    const original = fly(3, allowance);
    expect(original.railProfile?.guideKind).toBe(allowance ? 'lug' : 'off');
    const needed = railNeeded(original.railProfile, 15);
    expect(needed?.status).toBe('reached');
    if (needed?.status !== 'reached') throw new Error('No measured crossing');
    if (allowance) expect(needed.railM).toBeGreaterThan(needed.travelM);
    else expect(needed.railM).toBe(needed.travelM);
    const reflown = fly(needed.railM, allowance);
    expect(reflown.rodExitVelocity).not.toBeNull();
    expect(Math.abs(reflown.rodExitVelocity! - 15)).toBeLessThan(0.1);
    console.log({ allowance, travelM: needed.travelM, railM: needed.railM, exitMps: reflown.rodExitVelocity });
  }
}, 30000);

it('S7b-2 uses the recorded loadout for the rail verdict and its CSV cell', async () => {
  const { OrkRocket } = await import('@online-openrocket/engine');
  const rocket = OrkRocket.buildTree(tree(true));
  const info = rocket.staticInfo();
  const launch = { ...DEFAULT_CONDITIONS, launchRodLengthM: 3 };
  rocket.setMotorById('mount', C6);
  const complete = rocket.simulate(kernelSimOptions(launch));
  rocket.release();
  const series = Object.fromEntries(Object.entries(complete.series).map(([key, data]) => [key, data?.slice(0, 4)]));
  const result = { ...complete, effectiveLaunchRodLength: 3,
    events: [{ type: 'BURNOUT', time: 0.02, motorMountId: 'first' }, { type: 'SIMULATION_END', time: 0.03 }],
    series: { ...series, time: [0, 0.01, 0.02, 0.03], altitude: [0, 0.02, 0.07, 0.12],
      velocity: [0, 4, 5, 4], thrust: [0, 12, 5, 0] },
  } as FlightResult;
  const first = { mountId: 'first', mountName: 'First', role: 'candidate', motor: 'C6', count: 1 } as const;
  const later = { mountId: 'later', mountName: 'Later', role: 'kept', motor: 'C6', count: 1 } as const;
  for (const [batchMounts, status] of [
    [[first, { ...later, ignition: 'flight-stopped' }], 'undetermined'],
    [[first, { ...later, ignition: 'never' }], 'thrust-ended'],
    [[first], 'thrust-ended'],
  ] as const) {
    const run = buildSimRun({ result, info, motor: C6, launch, rocketName: 'Rail test', execMs: 0,
      batchMounts: [...batchMounts] });
    expect(railNeeded(run.railProfile, 15)?.status).toBe(status);
    expect(runsToCsv([run], undefined, 15)).toContain(status === 'undetermined'
      ? 'Cannot be determined: run stopped early on the guide' : 'Cannot reach: thrust ended');
  }
  for (const motorCount of [1, 2]) {
    const run = buildSimRun({ result, info, motor: C6, launch, rocketName: 'Rail test', execMs: 0,
      meta: { label: 'C6', motorCount } });
    expect(railNeeded(run.railProfile, 15)?.status).toBe(motorCount === 1 ? 'thrust-ended' : 'undetermined');
  }
});

describe('kernel warnings + drift, end-to-end', () => {
  it.each([
    ['ignition', 'automatic'], ['never', 'automatic'], ['ignition', 'ejectioncharge'], ['never', 'ejectioncharge'],
  ] as const)('BH-2 uses the active core at strap-on burnout (separation: %s, upper ignition: %s)', async (separationEvent, upperIgnition) => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { testMotor } = await import('./autoDelay.testSupport.js');
    resetEngine();
    const upper = tree(false).components;
    const lower = tree(false).components[1]!;
    const strapOn = tree(false).components[1]!;
    upper[1]!.children!.find(c => c.id === 'mount')!.name = 'Upper mount';
    lower.children!.find(c => c.id === 'mount')!.id = 'lower-mount';
    strapOn.children!.find(c => c.id === 'mount')!.id = 'strap-mount';
    upper[1]!.children!.push({ type: 'parallelstage', id: 'strap', instanceCount: 2,
      radiusMethod: 'relative', radiusOffset: 0, separationEvent: 'never', children: [strapOn] });
    const design: RocketTree = { components: [
      { type: 'stage', id: 'upper', children: upper },
      { type: 'stage', id: 'lower', separationEvent, separationDelay: 0.4, children: [lower] },
    ] };
    const fly = (strapDelay: number) => {
      const rocket = OrkRocket.buildTree(design);
      rocket.setMotorById('mount', C6);
      rocket.setMotorIgnitionById('mount', upperIgnition, 0);
      rocket.setMotorById('lower-mount', { ...C6, ejectionDelay: Infinity });
      rocket.setMotorIgnitionById('lower-mount', 'launch', 0);
      rocket.setMotorById('strap-mount', { ...C6, ejectionDelay: strapDelay });
      rocket.setMotorIgnitionById('strap-mount', 'launch', 0);
      const result = rocket.simulate({ launchRodLength: 0.2, timeStep: 0.05, randomSeed: 42 });
      return { result, info: rocket.staticInfo() };
    };
    const separates = separationEvent === 'ignition';
    // Automatic answers to the bottom active core stage, which is the sustainer once the lower stage separates; an
    // explicit "lower stage ejection charge" still answers to the strap-on's charge.
    const explicit = upperIgnition === 'ejectioncharge';
    const { result, info } = fly(Infinity);
    const { result: charged } = fly(0);
    const report = (flight = result) => buildSimRun({ result: flight, info, motor: C6, launch: DEFAULT_CONDITIONS,
      rocketName: 'Strap-on charge test', execMs: 0, advisoryTree: design, advisoryMotors: [
        ['mount', { ...testMotor(false, 5), ignition: { event: upperIgnition, delay: 0 } }],
        ['lower-mount', { ...testMotor(false, Infinity), ignition: { event: 'launch', delay: 0 } }],
        ['strap-mount', { ...testMotor(false, Infinity), ignition: { event: 'launch', delay: 0 } }],
      ] });
    const strapBurnout = result.events.find(e => e.type === 'BURNOUT' && e.motorMountId === 'strap-mount')!;
    const separation = result.events.find(e => e.type === 'STAGE_SEPARATION' && e.sourceId === 'lower');
    expect(strapBurnout.time).toBeCloseTo(2, 5);
    if (separates) expect(separation?.time).toBeCloseTo(0.4, 5);
    else expect(separation).toBeUndefined();
    expect(result.events.some(e => e.type === 'IGNITION' && e.motorMountId === 'mount')).toBe(false);
    expect(charged.events.some(e => e.type === 'EJECTION_CHARGE' && e.motorMountId === 'strap-mount')).toBe(true);
    expect(charged.events.some(e => e.type === 'IGNITION' && e.motorMountId === 'mount')).toBe(explicit || !separates);
    const expectAdvice = (run: ReturnType<typeof report>, attributed: boolean) => {
      const cause = run.simWarnings?.find(w => w.key === 'PLUGGED_CHARGE_MISSING');
      if (attributed) expect(cause?.message).toContain('Upper mount');
      else expect(cause).toBeUndefined();
      expect(run.comments).toContain('“Upper mount” did not ignite');
    };
    expectAdvice(report(), explicit || !separates);
    if (separation) {
      const ambiguous = { ...result, events: result.events.map(event => event === separation
        ? { ...event, sourceId: undefined } : event) };
      expectAdvice(report(ambiguous), false);
    }
  }, 30000);

  it('BH-2 omits missed deployment advice on a NO_LIFTOFF abort that records burnout', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { testMotor } = await import('./autoDelay.testSupport.js');
    resetEngine();
    const parts = tree(true).components;
    Object.assign(parts[1]!.children!.find(c => c.type === 'parachute')!,
      { id: 'chute', name: 'Pad chute', deployEvent: 'ejection' });
    const design: RocketTree = { components: [{ type: 'stage', id: 'stage', children: parts }] };
    const plugged = { ...C6, thrusts: C6.thrusts.map(thrust => thrust / 100), ejectionDelay: Infinity };
    const rocket = OrkRocket.buildTree(design);
    rocket.setMotorById('mount', plugged);
    const result = rocket.simulate({ launchRodLength: 0.2, timeStep: 0.05, randomSeed: 42 });
    expect(result.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'BURNOUT', motorMountId: 'mount' }),
      expect.objectContaining({ type: 'SIM_ABORT', cause: 'NO_LIFTOFF' }),
    ]));
    const run = buildSimRun({ result, info: rocket.staticInfo(), motor: plugged, launch: DEFAULT_CONDITIONS,
      rocketName: 'Pad abort charge test', execMs: 0, advisoryTree: design, advisoryMotors: [['mount', testMotor(false, Infinity)]] });
    expect(run.simWarnings?.some(w => w.key === 'PLUGGED_CHARGE_MISSING')).not.toBe(true);
    expect(run.comments).not.toContain('Pad chute” did not deploy');
    expect(run.pluggedChargeConsequences).toBeUndefined();
  }, 30000);

  it.each(['ignition', 'never'])('BH-2 attributes the missing charge only while the stages share a branch (%s)', async separationEvent => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { testMotor } = await import('./autoDelay.testSupport.js');
    resetEngine();
    const booster = tree(true).components[1]!;
    booster.children!.find(c => c.type === 'innertube')!.id = 'booster-mount';
    Object.assign(booster.children!.find(c => c.type === 'parachute')!,
      { id: 'drogue', name: 'Booster drogue', deployEvent: 'ejection' });
    const design: RocketTree = { components: [
      { type: 'stage', id: 'upper', name: 'Same stage name', children: tree(false).components },
      { type: 'stage', id: 'lower', name: 'Same stage name', separationEvent, separationDelay: 0.4, children: [booster] },
    ] };
    design.components[0]!.children![1]!.children!.find(c => c.type === 'innertube')!.name = 'Upper mount';
    const plugged = { ...C6, ejectionDelay: Infinity };
    const rocket = OrkRocket.buildTree(design);
    rocket.setMotorById('mount', C6);
    rocket.setMotorIgnitionById('mount', 'ejectioncharge', 0);
    rocket.setMotorById('booster-mount', plugged);
    rocket.setMotorIgnitionById('booster-mount', 'launch', 0);
    const result = rocket.simulate({ launchRodLength: 0.2, timeStep: 0.05, randomSeed: 42 });
    const [upper, lower] = result.branches ?? [];
    if (separationEvent === 'ignition') {
      const separation = upper!.events.find(e => e.type === 'STAGE_SEPARATION' && e.sourceId === 'lower')!;
      expect(lower!.events.find(e => e.type === 'BURNOUT' && e.motorMountId === 'booster-mount')!.time)
        .toBeGreaterThan(separation.time);
      expect(upper!.events.some(e => e.type === 'BURNOUT' && e.motorMountId === 'booster-mount')).toBe(false);
    } else {
      expect(result.events.some(e => e.type === 'STAGE_SEPARATION')).toBe(false);
    }
    expect(result.events.some(e => e.type === 'IGNITION' && e.motorMountId === 'mount')).toBe(false);
    const run = buildSimRun({ result, info: rocket.staticInfo(), motor: plugged,
      launch: DEFAULT_CONDITIONS, rocketName: 'Separated charge test', execMs: 0, advisoryTree: design,
      advisoryMotors: [
        ['mount', { ...testMotor(false, 5), ignition: { event: 'ejectioncharge', delay: 0 } }],
        ['booster-mount', { ...testMotor(false, Infinity), ignition: { event: 'launch', delay: 0 } }],
      ] });
    const message = run.simWarnings?.find(w => w.key === 'PLUGGED_CHARGE_MISSING')?.message;
    expect(message).toContain('Booster drogue');
    if (separationEvent === 'ignition') expect(message).not.toContain('Upper mount');
    else expect(message).toContain('Upper mount');
    expect(run.comments.includes('did not ignite')).toBe(separationEvent === 'never');
  }, 30000);

  it.each([2, 3])('r5 keeps fixed sustainer advice but rejects a detached bottom in a real %i-stage flight', async count => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { testMotor, testResolution } = await import('./autoDelay.testSupport.js');
    resetEngine();
    const design: RocketTree = { name: 'Carrier stack', components: Array.from({ length: count }, (_, i) => {
      const parts = tree(true).components;
      const body = parts[1]!;
      body.children!.find(c => c.type === 'innertube')!.id = `mount-${i}`;
      return { type: 'stage', id: `stage-${i}`, name: `Stage ${i}`,
        separationEvent: i === 1 ? 'burnout' : 'never',
        children: i === 0 ? parts : [body] } as ComponentNode;
    }) };
    const rocket = OrkRocket.buildTree(design);
    const assigned = design.components.map((_, i) => {
      const id = `mount-${i}`;
      rocket.setMotorById(id, C6);
      rocket.setMotorIgnitionById(id, 'launch', 0);
      return [id, { ...testMotor(false, 5), spec: C6, ignition: { event: 'launch' as const, delay: 0 } }] as const;
    });
    const result = rocket.simulate({ launchRodLength: 1, timeStep: 0.05, randomSeed: 42 });
    const separations = result.branches!.flatMap(b => b.events).filter(e => e.type === 'STAGE_SEPARATION');
    expect(separations.some(e => e.sourceId === 'stage-1')).toBe(true);
    expect(separations.some(e => e.sourceId === 'stage-2')).toBe(false);
    expect(Number.isFinite(result.summary.optimumDelay)).toBe(true);
    const report = (primaryMountId: string) => buildSimRun({ result, info: rocket.staticInfo(), motor: C6,
      launch: DEFAULT_CONDITIONS, rocketName: 'Carrier stack', execMs: 1, advisoryTree: design,
      advisoryMotors: assigned, primaryMountId,
      delayResolution: testResolution(assigned.map(([id, mm]) => [id, mm]), assigned.map(() => 5)) });
    expect(report('mount-0').optimumDelayS).not.toBeNull();
    const bottom = report(`mount-${count - 1}`);
    expect(bottom.optimumDelayS).toBeNull();
    expect(bottom.recommendedDelayS).toBeNull();
    expect(bottom.comments).not.toMatch(/flown delay 5s vs optimal/i);
  }, 30000);

  it.each(['burnout', 'ejection'])('reads a separated booster\'s recovery weight from its own landing mass (%s)', async (separationEvent) => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    resetEngine();
    const boosterBody = tree(true).components[1]!;
    boosterBody.children!.find((c) => c.type === 'innertube')!.id = 'booster-mount';
    const rocket = OrkRocket.buildTree({
      name: 'Two stage recovery',
      components: [
        { type: 'stage', name: 'Sustainer', children: tree(true).components },
        { type: 'stage', name: 'Booster', separationEvent, children: [boosterBody] } as ComponentNode,
      ],
    });
    rocket.setMotorById('mount', C6);
    rocket.setMotorById('booster-mount', C6);
    const result = rocket.simulate({ launchRodLength: 1.0, timeStep: 0.05, randomSeed: 42 });
    const run = buildSimRun({
      result, info: rocket.staticInfo(), motor: C6,
      launch: DEFAULT_CONDITIONS, rocketName: 'Two stage recovery', execMs: 1,
    });
    const branch = result.branches![1]!;
    expect(branch.events.some((e) => e.type === 'GROUND_HIT')).toBe(true);
    expect(branch.events.some((e) => e.type === 'RECOVERY_DEVICE_DEPLOYMENT')).toBe(true);
    expect(run.branches![0]!.recoveryMass).toBeGreaterThan(0);
    expect(run.branches![0]!.recoveryMass).toBeCloseTo(branch.series.mass.at(-1)!, 9);
    expect(run.branches![0]!.recoveryMass).not.toBeCloseTo(run.burnoutMass!, 6);
  }, 30000);

  it('a recovery-device-less rocket surfaces NO_RECOVERY_DEVICE into the SimRun', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    resetEngine();
    const rocket = OrkRocket.buildTree(tree(false));
    rocket.setMotorById('mount', C6);
    const result = rocket.simulate({ launchRodLength: 1.0, timeStep: 0.05 });

    const w = (result.warnings ?? []).find((x) => x.key === 'NO_RECOVERY_DEVICE');
    expect(w, 'engine must emit the NO_RECOVERY_DEVICE warning').toBeTruthy();
    expect(w!.priority).toBe('HIGH');

    const run = buildSimRun({
      result, info: rocket.staticInfo(), motor: C6, meta: { label: 'C6-5' },
      launch: DEFAULT_CONDITIONS, rocketName: 'Ballistic', execMs: 1,
    });
    expect(run.simWarnings?.some((x) => x.key === 'NO_RECOVERY_DEVICE')).toBe(true);
    expect(formatWarning(run.simWarnings!.find((x) => x.key === 'NO_RECOVERY_DEVICE')!).high).toBe(true);
    const ground = result.events.find(event => event.type === 'GROUND_HIT')!;
    const events = result.events.filter(event => event.type !== 'TUMBLE');
    // Dec21:BX-20: identical launch-time warning, different descent events.
    for (const tumbles of [false, true]) {
      const flown = buildSimRun({
        result: { ...result, events: tumbles ? [...events, { type: 'TUMBLE', time: ground.time - 1 }] : events },
        info: rocket.staticInfo(), motor: C6, launch: DEFAULT_CONDITIONS, rocketName: 'No chute', execMs: 1,
      });
      expect(formatWarning(flown.simWarnings!.find(x => x.key === 'NO_RECOVERY_DEVICE')!).label)
        .toContain(tumbles ? 'tumbled' : 'came down ballistic');
    }
    // A recording that stops in the air: only a tumble in a flight past its apogee says how it came down.
    for (const past of [false, true]) {
      const flown = buildSimRun({
        result: { ...result, events: [...events.filter(event => event.type !== 'GROUND_HIT' && (past || event.type !== 'APOGEE')), { type: 'TUMBLE', time: 1 }] },
        info: rocket.staticInfo(), motor: C6, launch: DEFAULT_CONDITIONS, rocketName: 'Stopped', execMs: 1,
      });
      const label = formatWarning(flown.simWarnings!.find(x => x.key === 'NO_RECOVERY_DEVICE')!).label;
      if (past) expect(label).toContain('tumbled during descent'); else expect(label).not.toMatch(/tumbled|ballistic/);
    }
    // …and it reaches the run-table CSV's Sim warnings column.
    expect(runsToCsv([run])).toContain('NO_RECOVERY_DEVICE');
  }, 30000);

  it('wind > 0 → real downwind drift; wind = 0 → drift ≈ 0', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    resetEngine();

    const fly = (windAverage: number) => {
      const rocket = OrkRocket.buildTree(tree(true));
      rocket.setMotorById('mount', C6);
      const result = rocket.simulate({
        launchRodLength: 1.0, timeStep: 0.05, windAverage, randomSeed: 42,
      });
      return buildSimRun({
        result, info: rocket.staticInfo(), motor: C6, meta: { label: 'C6-5' },
        launch: { ...DEFAULT_CONDITIONS, windAverage }, rocketName: 'Chuted', execMs: 1,
      });
    };

    const calm = fly(0);
    const windy = fly(4);

    // Calm + straight-up rod: essentially no lateral travel.
    expect(calm.landingDistanceM).not.toBeNull();
    expect(calm.landingDistanceM!).toBeLessThan(2);

    // 4 m/s wind for a minute-plus under canopy: tens of meters, downwind.
    // The kernel's wind is a fixed EAST wind (PinkNoiseWindModel direction
    // π/2, meteorological "from"; the stepper ADDS the vector to rocket
    // velocity) — so downwind is compass 270° and the rocket lands west.
    expect(windy.landingDistanceM!).toBeGreaterThan(20);
    expect(windy.landingDistanceM!).toBeGreaterThan(calm.landingDistanceM! * 10);
    expect(windy.landingBearingDeg!).toBeGreaterThan(210);
    expect(windy.landingBearingDeg!).toBeLessThan(330);
  }, 30000);

  /**
   * A rocket the kernel refuses to fly comes back as a NORMAL result — no
   * exception, no engine warning — just a truncated series and a SIM_ABORT
   * event. Before this the app showed the resulting apogee-0 "flight" with
   * nothing at all to say why. On the beta test corpus 17 of the 72 flyable
   * imports end this way, so the silent version was not a corner case.
   */
  it('a rocket that cannot fly surfaces SIM_ABORT — with the reason the kernel gave', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    resetEngine();
    // A mount with no motor: the kernel aborts with NO_MOTORS_DEFINED rather
    // than throwing, which is exactly the shape that used to vanish.
    const rocket = OrkRocket.buildTree(tree(true));
    const result = rocket.simulate({ launchRodLength: 1.0, timeStep: 0.05 });

    const abort = result.events.find((e) => e.type === 'SIM_ABORT');
    expect(abort, 'kernel must emit a SIM_ABORT event for an unflyable rocket').toBeTruthy();
    expect(abort!.cause, 'and the bridge must carry its machine-readable cause').toBeTruthy();
    // The NAME, not the kernel's translated sentence — this build has no
    // resource bundle, so that would be a bracketed l10n key.
    expect(abort!.cause).toMatch(/^[A-Z_]+$/);

    const run = buildSimRun({
      result, info: rocket.staticInfo(), motor: C6, meta: { label: 'none' },
      launch: DEFAULT_CONDITIONS, rocketName: 'Unflyable', execMs: 1,
    });
    const w = run.simWarnings?.find((x) => x.key === 'SIM_ABORT');
    expect(w, 'and it must reach the report as a warning').toBeTruthy();
    expect(w!.priority).toBe('HIGH');
    // …worded by the app, not echoed from the kernel.
    expect(w!.message).toMatch(/stopped at T\+/);
    expect(w!.message.length).toBeGreaterThan(60);
    // …and out to the run-table CSV, like every other simulation warning.
    expect(runsToCsv([run])).toContain('SIM_ABORT');
  }, 30000);
});

/**
 * C4 — the launch-rod exit velocity is read at the instant the rocket leaves the
 * guide, not at the end of the step that carried it past.
 *
 * The kernel raises LAUNCHROD at the END of whichever step first crossed the rod tip
 * (BasicEventSimulationEngine.java:246-250) and FlightData interpolates at that time,
 * which is itself a stored sample — so the "interpolation" returned the end-of-step
 * value verbatim. The rocket is under 15-25 g there, so the figure was ALWAYS high.
 * Desktop OpenRocket 24.12 has the identical artifact; this is a deliberate
 * improvement on it, not a parity repair.
 */
describe('launch-rod exit is read at the crossing, not at the end of the step', () => {
  it.each(['launchlug', 'railbutton'] as const)('K9 reads the departure at the kernel-reported effective length when a %s clears before full-rod travel', async (type) => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    resetEngine();
    const design = tree(true);
    design.components[1]!.children!.push({
      type, length: 0.02, outerRadius: 0.003, thickness: 0.0005,
      outerDiameter: 0.01, instanceCount: 2, instanceSeparation: 0.05, position: { method: 'top', offset: 0.02 },
    });
    const rocket = OrkRocket.buildTree(design);
    rocket.setMotorById('mount', C6);
    const launch = { ...DEFAULT_CONDITIONS, launchRodLengthM: 1, launchRodAngleDeg: 5,
      timeStepS: 0.05, windAverage: 0, windStdDev: 0 };
    const result = rocket.simulate(kernelSimOptions(launch));
    const run = buildSimRun({ result, info: rocket.staticInfo(), motor: C6, meta: { label: 'C6-5' },
      launch, rocketName: 'K9', execMs: 1 });
    const eventT = result.events.find((e) => e.type === 'LAUNCHROD')!.time;
    // The bridge reports the guide-aware length the clearance check flew: shorter
    // than the rod, because the guide sits above the aft end.
    const effective = result.effectiveLaunchRodLength!;
    expect(effective).toBeGreaterThan(0);
    expect(effective).toBeLessThan(launch.launchRodLengthM);
    // Full-rod travel is reached only after the kernel's departure, in free flight.
    const fullRodExit = rodExitFromSeries(result.series, launch.launchRodLengthM, launch.timeStepS)!;
    expect(fullRodExit.time).toBeGreaterThan(eventT);
    // The report reads the crossing of the EFFECTIVE length: at or before the
    // kernel's end-of-step event, and no faster than the end-of-step speed.
    const crossing = rodExitFromSeries(result.series, effective, launch.timeStepS)!;
    expect(run.timeToRodDeparture).toBe(crossing.time);
    expect(run.timeToRodDeparture!).toBeLessThanOrEqual(eventT);
    expect(run.rodExitVelocity).toBe(crossing.velocity);
    expect(run.rodExitVelocity!).toBeLessThanOrEqual(result.summary.launchRodVelocity);
  }, 30000);

  it('interpolates across the straddling step, in distance from the pad', () => {
    // Pad distance is hypot(Pl, altitude). Crossing 1.0 m exactly half way between
    // the 0.8 m and 1.2 m samples must give the mid velocity and the mid time.
    const series = {
      time: [0, 0.1, 0.2],
      altitude: [0, 0.8, 1.2],
      velocity: [0, 10, 14],
      Pl: [0, 0, 0],
    } as unknown as FlightSeries;
    const got = rodExitFromSeries(series, 1.0, 0.1)!;
    expect(got.velocity).toBeCloseTo(12, 9);
    expect(got.time).toBeCloseTo(0.15, 9);
  });

  it('measures along a TILTED rod, not up the vertical', () => {
    // Same altitudes, but the rocket is also moving downrange: the pad distance is
    // larger, so the rod is cleared EARLIER and the velocity is lower.
    const series = {
      time: [0, 0.1, 0.2],
      altitude: [0, 0.8, 1.2],
      velocity: [0, 10, 14],
      Pl: [0, 0.6, 0.9],
    } as unknown as FlightSeries;
    const got = rodExitFromSeries(series, 1.0, 0.1)!;
    // hypot(0.6, 0.8) = 1.0 exactly — the rod is cleared AT the first sample.
    expect(got.velocity).toBeCloseTo(10, 9);
    expect(got.time).toBeCloseTo(0.1, 9);
  });

  it('fails closed on a series whose samples are not one integration step apart', () => {
    // A hand-built fixture rather than a flown series. Returning null keeps the
    // kernel's own number instead of inventing one from two far-apart points.
    const series = {
      time: [0, 1.0], altitude: [0, 5], velocity: [0, 40], Pl: [0, 0],
    } as unknown as FlightSeries;
    expect(rodExitFromSeries(series, 1.0, 0.05)).toBeNull();
  });

  it('returns null for a rocket that never clears the rod, and for a nonsense rod', () => {
    const series = {
      time: [0, 0.1], altitude: [0, 0.2], velocity: [0, 3], Pl: [0, 0],
    } as unknown as FlightSeries;
    expect(rodExitFromSeries(series, 1.0, 0.1)).toBeNull();
    expect(rodExitFromSeries(series, 0, 0.1)).toBeNull();
    expect(rodExitFromSeries(series, NaN, 0.1)).toBeNull();
  });

  it('is LOWER than the kernel summary and matches a fine-step flight, end to end', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    resetEngine();
    const rocket = OrkRocket.buildTree(tree(true));
    rocket.setMotorById('mount', C6);
    const coarse = rocket.simulate({ launchRodLength: 1.0, timeStep: 0.05 });

    const run = buildSimRun({
      result: coarse, info: rocket.staticInfo(), motor: C6, meta: { label: 'C6-5' },
      launch: { ...DEFAULT_CONDITIONS, launchRodLengthM: 1.0, timeStepS: 0.05 },
      rocketName: 'Rod', execMs: 1,
    });

    // The kernel's own number is the end-of-step one and reads high.
    const raw = coarse.summary.launchRodVelocity!;
    expect(run.rodExitVelocity!).toBeLessThan(raw);
    // Measured on this design: +3.97 % before the fix.
    expect((raw - run.rodExitVelocity!) / run.rodExitVelocity!).toBeGreaterThan(0.02);

    // And it agrees with what a far finer step converges to. The RAW value at a fine
    // step is still biased (dt[0] floors at MIN_TIME_STEP before the on-rod /5), so
    // the reference is the fine-step run put through the same interpolation.
    resetEngine();
    const fine = OrkRocket.buildTree(tree(true));
    fine.setMotorById('mount', C6);
    const fineRun = buildSimRun({
      result: fine.simulate({ launchRodLength: 1.0, timeStep: 0.0005 }),
      info: fine.staticInfo(), motor: C6, meta: { label: 'C6-5' },
      launch: { ...DEFAULT_CONDITIONS, launchRodLengthM: 1.0, timeStepS: 0.0005 },
      rocketName: 'Rod', execMs: 1,
    });
    expect(run.rodExitVelocity!).toBeCloseTo(fineRun.rodExitVelocity!, 1);
  }, 60000);

  it('reports the departure time from the same instant as the velocity', async () => {
    // Three rod numbers from two different instants is how the panel came to
    // contradict its own arithmetic. The departure time must move with the velocity.
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    resetEngine();
    const rocket = OrkRocket.buildTree(tree(true));
    rocket.setMotorById('mount', C6);
    const result = rocket.simulate({ launchRodLength: 1.0, timeStep: 0.05 });
    const run = buildSimRun({
      result, info: rocket.staticInfo(), motor: C6, meta: { label: 'C6-5' },
      launch: { ...DEFAULT_CONDITIONS, launchRodLengthM: 1.0, timeStepS: 0.05 },
      rocketName: 'Rod', execMs: 1,
    });
    const eventT = result.events!.find((e) => e.type === 'LAUNCHROD')!.time;
    expect(run.timeToRodDeparture!).toBeLessThan(eventT);
  }, 30000);
});

/**
 * DENSITY ALTITUDE against the kernel (weather build, step 1). The readout is
 * computed analytically from `padAir`; the kernel interpolates the same
 * profile on a 500 m grid. So the density the kernel actually flies at the pad
 * must read, through the same inverse, within a few metres of the readout —
 * which is the claim the guide makes ("up to about 16 ft").
 */
describe('the density-altitude readout describes the air the kernel flies', () => {
  it('agrees with the kernel’s own pad density to within 6 m (4,000 ft, 95 °F)', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    resetEngine();
    const launch = { ...DEFAULT_CONDITIONS, launchAltitudeM: 1219.2, temperatureC: 35 };
    const rocket = OrkRocket.buildTree(tree(true));
    rocket.setMotorById('mount', C6);
    const result = rocket.simulate({ ...kernelSimOptions(launch), series: 'full' });
    const rho0 = (result.series as unknown as Record<string, (number | null)[] | undefined>)['ρ']?.[0];
    expect(typeof rho0, 'the full series carries air density').toBe('number');
    expect(Math.abs(isaAltitudeForDensity(rho0!) - densityAltitudeM(launch))).toBeLessThan(6);
  }, 30000);
});

/**
 * LONGITUDE MOVES NO FLIGHT NUMBER (weather build, step 3) — the claim the
 * Longitude field's help and the guide make, held in a script. The kernel
 * places the pad at it (the flight data's λ), and nothing it computes depends
 * on it: gravity and the Coriolis term read latitude only.
 */
describe('longitude moves no flight number', () => {
  it('flies the default, 10° E and Black Rock to one apogee, top speed and flight time; only λ moves', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    resetEngine();
    const fly = (longitudeDeg: number | null) => {
      const rocket = OrkRocket.buildTree(tree(true));
      rocket.setMotorById('mount', C6);
      return rocket.simulate({
        ...kernelSimOptions({
          ...DEFAULT_CONDITIONS, windAverage: 4, windStdDev: 1, launchRodAngleDeg: 5, latitudeDeg: 40.65, longitudeDeg,
        }),
        randomSeed: 42, series: 'full',
      });
    };
    const blank = fly(null);
    const lambda0 = (r: typeof blank) => (r.series as unknown as Record<string, (number | null)[] | undefined>)['λ']?.[0];
    for (const lon of [10, -119.355]) {
      const moved = fly(lon);
      expect(moved.summary.maxAltitude, `${lon}`).toBe(blank.summary.maxAltitude);
      expect(moved.summary.maxVelocity, `${lon}`).toBe(blank.summary.maxVelocity);
      expect(moved.summary.flightTime, `${lon}`).toBe(blank.summary.flightTime);
      expect(lambda0(moved), `${lon}`).toBeCloseTo(lon, 6);
    }
    expect(lambda0(blank)).toBeCloseTo(-80.6, 6);
  }, 60000);
});

/**
 * ROD AIM (weather build, step 2), end to end through `kernelSimOptions` and
 * the real kernel. In calm air a tilted rod is the only thing that moves the
 * rocket sideways, so the landing bearing IS the rod's lean: the aim is
 * measured from straight into the wind, which blows from the east
 * (KERNEL_WIND_FROM_RAD), so 0 leans east (90°), +90 — to your right as you
 * face into the wind — leans south (180°), 180 west, −90 north. That is the
 * sign convention the field's help states, held against the physics.
 */
describe('Rod aim turns a tilted rod’s lean about the wind', () => {
  it('lands a calm-air flight toward the side the rod leans: 0 → E, +90 → S, 180 → W, −90 → N', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    resetEngine();
    const fly = (launchRodAimDeg: number) => {
      const rocket = OrkRocket.buildTree(tree(true));
      rocket.setMotorById('mount', C6);
      return extractLandingDrift(rocket.simulate({
        ...kernelSimOptions({ ...DEFAULT_CONDITIONS, launchRodAngleDeg: 10, launchRodAimDeg }),
        randomSeed: 42,
      }).series);
    };
    const off = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
    const drifts: number[] = [];
    for (const [aim, bearing] of [[0, 90], [90, 180], [180, 270], [-90, 0]] as const) {
      const d = fly(aim);
      expect(d.bearingDeg, `aim ${aim}`).not.toBeNull();
      expect(off(d.bearingDeg!, bearing), `aim ${aim}: bearing ${d.bearingDeg}`).toBeLessThan(15);
      drifts.push(d.distanceM!);
    }
    // One rod, turned: the same distance whichever way it points.
    expect(Math.max(...drifts) - Math.min(...drifts)).toBeLessThan(0.02 * Math.max(...drifts));
  }, 60000);

  // EVERY EXISTING FLIGHT IS UNCHANGED: an aim that does not move the flight
  // (0, a whole turn, or any aim on a vertical rod) flies byte-for-byte the
  // flight of a design saved before the field, full series and all.
  it('flies aim 0, a whole turn, and any aim on a vertical rod as the flight with no aim at all', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    resetEngine();
    const fly = (launch: typeof DEFAULT_CONDITIONS) => {
      const rocket = OrkRocket.buildTree(tree(true));
      rocket.setMotorById('mount', C6);
      return JSON.stringify(rocket.simulate({ ...kernelSimOptions(launch), randomSeed: 42, series: 'full' }));
    };
    const tilted = { ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5, windAverage: 4, windStdDev: 1 };
    const before = fly(tilted);
    expect(fly({ ...tilted, launchRodAimDeg: 0 })).toBe(before);
    expect(fly({ ...tilted, launchRodAimDeg: 360 })).toBe(before);
    const vertical = { ...tilted, launchRodAngleDeg: 0 };
    expect(fly({ ...vertical, launchRodAimDeg: 90 })).toBe(fly(vertical));
    // …while an aim that does move it, does.
    expect(fly({ ...tilted, launchRodAimDeg: 180 })).not.toBe(before);
  }, 60000);

  // THE GUIDE'S FIGURES, held in a script (review of 2026-09-23): they were
  // measured at Wind gusts σ 1 and printed with no σ, so a reader flying the
  // panel's default σ 0 read 321/305 where the guide said 320/303. Flown here
  // at the default, rounded as printed, and found in the guide's own words.
  it('re-measures the Rod aim paragraph’s apogee and drift, at the σ it states', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    resetEngine();
    const fly = (launchRodAimDeg: number) => {
      const rocket = OrkRocket.buildTree(tree(true));
      rocket.setMotorById('mount', C6);
      const r = rocket.simulate({
        ...kernelSimOptions({ ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5, windAverage: 4, launchRodAimDeg }),
        randomSeed: 42,
      });
      return [Math.round(r.summary.maxAltitude), Math.round(extractLandingDrift(r.series).distanceM!)] as const;
    };
    expect(DEFAULT_CONDITIONS.windStdDev).toBe(0);
    const [into, across, acrossLeft, down] = [fly(0), fly(90), fly(-90), fly(180)];
    expect(across).toEqual(acrossLeft);
    const guide = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'user-guide.md'), 'utf8');
    const para = guide.split(/\r?\n/).find((l) => l.startsWith('**Rod aim**'))!;
    expect(para).toContain('in a steady 4 m/s wind (Wind gusts σ 0, the default)');
    expect(para).toContain(`${into[0]} m of apogee and ${into[1]} m of drift aimed into the wind, `
      + `${across[0]} m and ${across[1]} m across it, ${down[0]} m and ${down[1]} m downwind`);
    // And one frame throughout: the wind the aim is measured from always
    // blows from the east. The weather section once said it had no direction.
    expect(guide).not.toMatch(/wind has no (compass )?direction/);
  }, 60000);

  // The aim turns the ROD, never the wind, so the landing label's "downwind"
  // stays the kernel's own: from KERNEL_WIND_FROM_RAD, toward that plus 180°.
  it('keeps the landing label’s "downwind" true: the wind still blows toward 270°', async () => {
    const { KERNEL_WIND_FROM_RAD } = await import('@online-openrocket/engine');
    expect(WIND_BLOWS_TOWARD_DEG).toBe((KERNEL_WIND_FROM_RAD * 180 / Math.PI + 180) % 360);
    expect(WIND_BLOWS_TOWARD_DEG).toBe(270);
  });
});


describe('winds aloft through app launch conditions', () => {
  it('flies uniform steady levels like the surface, one turbulent level exactly, and stronger aloft winds further', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    resetEngine();
    const launch = { ...DEFAULT_CONDITIONS, windAverage: 3, windStdDev: 0, launchRodAngleDeg: 5 };
    const fly = (l: typeof launch) => {
      const rocket = OrkRocket.buildTree(tree(true));
      rocket.setMotorById('mount', C6);
      const result = rocket.simulate({ ...kernelSimOptions(l), randomSeed: 42 });
      return { result, run: buildSimRun({ result, info: rocket.staticInfo(), motor: C6, meta: { label: 'C6-5' },
        launch: l, rocketName: 'Wind test', execMs: 1 }) };
    };
    const single = fly(launch);
    const levels = [10, 80, 500].map((altitude) => ({ altitude, speed: 3, direction: 0, standardDeviation: 0 }));
    const uniform = fly({ ...launch, windLevels: levels });
    for (const k of ['maxAltitude', 'landingDistanceM'] as const) {
      expect(Math.abs(uniform.run[k]! - single.run[k]!) / Math.max(1, Math.abs(single.run[k]!))).toBeLessThan(1e-9);
    }
    const empty = fly({ ...launch, windLevels: [] });
    expect(empty.result.series).toEqual(single.result.series);
    const turbulent = fly({ ...launch, windStdDev: 0.6 });
    const one = fly({ ...launch, windStdDev: 0.6, windLevels: [{ altitude: 10, speed: 3, direction: 0, standardDeviation: 0.6 }] });
    expect(one.result.series).toEqual(turbulent.result.series);
    const stronger = fly({ ...launch, windLevels: [levels[0]!, { ...levels[1]!, speed: 12 }, { ...levels[2]!, speed: 12 }] });
    expect(stronger.run.landingDistanceM!).toBeGreaterThan(single.run.landingDistanceM!);
    expect(uniform.run.windLevels).toEqual(levels);
    expect(uniform.run.windLevels).not.toBe(levels);
    expect(runsToCsv([uniform.run]).split('\n')[0]!.split(',')).toContain('Winds aloft (levels)');
    expect(runsToCsv([uniform.run]).split('\n')[0]!.trim().split(',').slice(74, -4)).toEqual([
      'Hybrid band upper (Mach)', 'Travel for 15.0 m/s (m)', 'Overrides', 'Status',
      'Wind gust setting at pad (m/s)', 'Batch candidate mount', 'Batch other mounts', 'Motor count scope', 'Guide-exit value sources', 'Deployment velocity source',
      'Reported motor', 'First booster branch', 'All booster landings OK',
      'Motor ID', 'Mount path', 'Mount composition', 'Design fingerprint', 'Weather place', 'A barometric altimeter would read (m)', 'Launch guide length (m)', 'Wind profile', 'App version', 'Group delays (s)',
    ]);
    expect(uniform.run.windSigma).toBe(0);
    expect(one.run.windSigma).toBe(0.6);
    expect(runsToCsv([uniform.run]).split('\n')[1]!.trim().split(',').slice(78, 81)).toEqual(['0', '', '']);
    expect(runsToCsv([one.run]).split('\n')[1]!.trim().split(',').slice(78, 81)).toEqual(['0.6', '', '']);
    const again = fly({ ...launch, windLevels: uniform.run.windLevels!.map((l) => ({ ...l, standardDeviation: l.standardDeviation ?? 0 })) });
    expect(again.result.series).toEqual(uniform.result.series);
  }, 60000);
});

it('Amendment 1: a single-button report reads the liftoff LAUNCHROD state without NaN', async () => {
  const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
  resetEngine();
  const design = tree(true);
  design.components[1]!.children!.push({ type: 'railbutton', outerDiameter: 0.01,
    instanceCount: 1, position: { method: 'top', offset: 0.02 } });
  const rocket = OrkRocket.buildTree(design);
  rocket.setMotorById('mount', C6);
  const launch = { ...DEFAULT_CONDITIONS, timeStepS: 0.001 };
  const result = rocket.simulate(kernelSimOptions(launch));
  const run = buildSimRun({ result, info: rocket.staticInfo(), motor: C6, launch,
    rocketName: 'Single button', execMs: 1 });
  expect(result.effectiveLaunchRodLength).toBeCloseTo(0, 12);
  const t = result.events.find(e => e.type === 'LAUNCHROD')!.time;
  const liftoff = result.events.find(e => e.type === 'LIFTOFF')!.time;
  expect(t).toBeGreaterThanOrEqual(liftoff);
  expect(t - liftoff).toBeLessThanOrEqual(2 * launch.timeStepS);
  const i = result.series.time.indexOf(t);
  expect(i).toBeGreaterThan(0);
  expect(run.timeToRodDeparture).toBe(t);
  expect(run.rodExitVelocity).toBe(result.series.velocity[i]);
  expect(run.rodExitAoa).toBe(result.series.aoa[i] ?? null);
  expect(run.thrustToWeightAtRod).toBeCloseTo(result.series.thrust[i]! / (result.series.mass[i]!
    * kernelGravity(launch.latitudeDeg, result.series.altitude[i]!)), 10);
  expect([run.timeToRodDeparture, run.rodExitVelocity, run.rodExitAoa, run.thrustToWeightAtRod]
    .every(v => v === null || Number.isFinite(v))).toBe(true);
}, 60_000);

/**
 * K17 — ONE THRUST : WEIGHT. The report's "Thrust : weight at departure" and the
 * flight data's Twr column are the same quantity, so they must agree. The
 * kernel divides by its own WGS84 gravity at the rocket's latitude and height
 * (AbstractSimulationStepper.storeData: thrust / (mass x gravity)); the report
 * used to divide by standard gravity, 0.3 % low on an equatorial pad at 2 km
 * (and high near a pole, where local g exceeds 9.80665).
 * The report reads the default 'summary' series, which carries no g, so this
 * flies both payloads and holds the summary run's figure to the full run's Twr.
 */
describe('thrust : weight at departure agrees with the flight data’s Twr column', () => {
  it.each([
    ['an equatorial pad at 2,000 m', 0, 2000],
    ['a pad at 60° N, sea level', 60, 0],
  ])('%s', async (_label, latitudeDeg, launchAltitudeM) => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    resetEngine();
    const launch = { ...DEFAULT_CONDITIONS, latitudeDeg, launchAltitudeM, launchRodLengthM: 1 };
    const fly = (series: 'summary' | 'full') => {
      const rocket = OrkRocket.buildTree(tree(true));
      rocket.setMotorById('mount', C6);
      return { rocket, result: rocket.simulate({ ...kernelSimOptions(launch), randomSeed: 42, series }) };
    };
    const { rocket, result } = fly('summary');
    const run = buildSimRun({ result, info: rocket.staticInfo(), motor: C6, launch, rocketName: 'K17', execMs: 0 });
    const full = fly('full').result;
    const twr = (full.series as unknown as Record<string, (number | null)[] | undefined>)['Twr'];
    expect(twr, 'the full series carries Twr').toBeDefined();
    const t = run.timeToRodDeparture!;
    const i = full.series.time.findIndex((x) => x >= t);
    expect(i).toBeGreaterThan(0);
    const t0 = full.series.time[i - 1]!, t1 = full.series.time[i]!;
    const kernelTwr = twr![i - 1]! + (t - t0) / (t1 - t0) * (twr![i]! - twr![i - 1]!);
    expect(run.thrustToWeightAtRod).not.toBeNull();
    // 0.02 %: well inside the 0.3 % standard gravity was off by, and wide of
    // the interpolation difference between a ratio and its parts.
    expect(Math.abs(run.thrustToWeightAtRod! / kernelTwr - 1)).toBeLessThan(2e-4);
    // The full payload carries g, and the report reads it there: same figure.
    const runFull = buildSimRun({ result: full, info: rocket.staticInfo(), motor: C6, launch, rocketName: 'K17', execMs: 0 });
    expect(Math.abs(runFull.thrustToWeightAtRod! / run.thrustToWeightAtRod! - 1)).toBeLessThan(1e-6);
  }, 30000);
});
