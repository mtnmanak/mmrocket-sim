// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import type { FlightResult } from '@online-openrocket/engine';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_CONDITIONS } from '../launchConditions.js';
import { MOTOR_DB } from '../motorDb.js';
import { openHeadlessDesign, planHeadlessImport } from '../simulateFile.js';
import { simulateDesign } from '../simulateDesign.js';
import { bundledOnlyFetchSpec } from '../thrustcurve.js';
import { BLUE_RAVEN_HIGH_HEADER, BLUE_RAVEN_LOW_HEADER, readBlueRaven } from './blueRaven.js';
import { coastFromSim, compareCoastBins } from './coastFromSim.js';
import { boundedLeastSquares, medianFilter } from './coastMath.js';
import { reduceCoast, type CoastConditions } from './coastReduction.js';

const BOARD_DELAY = .15;
const FT = .3048;
const ATM = 101325;
const G0 = 9.80665;
function sample(time: number[], series: (number | null)[], x: number) {
  const next = time.findIndex(t => t >= x);
  if (next <= 0) return series[next < 0 ? series.length - 1 : 0]!;
  if (time[next] === x) return series[next]!;
  return series[next - 1]! + (series[next]! - series[next - 1]!) * (x - time[next - 1]!) / (time[next]! - time[next - 1]!);
}

type Change = 'quiet' | 'clip' | 'second burn' | 'port' | 'short' | 'backward';
function makeCsv(flight: FlightResult, scale = 1, invert = false, change?: Change) {
  const s = flight.series;
  const read = (key: string, t: number) => sample(s.time, s[key]!, t);
  const apo = flight.events.find(e => e.type === 'APOGEE')!.time;
  const burnout = flight.events.find(e => e.type === 'BURNOUT')!.time;
  const end = apo + 1;
  const deployment = flight.events.find(e => e.type === 'RECOVERY_DEVICE_DEPLOYMENT')?.time ?? Infinity;
  const sign = invert ? -1 : 1;
  const g = read('g', 0);
  const padTilt = Math.PI / 2 - read('\u0398', 0);
  const high = [BLUE_RAVEN_HIGH_HEADER];
  const low = [BLUE_RAVEN_LOW_HEADER];
  for (let i = -1075; i <= (end - BOARD_DELAY) * 500; i++) {
    const clock = i / 500;
    const t = clock + BOARD_DELAY;
    const tilt = t < 0 ? padTilt : Math.PI / 2 - read('\u0398', t);
    const orientation = tilt + (invert ? Math.PI : 0);
    const ax = t < 0 ? g : (read('Az', t) + read('g', t)) / Math.max(.3, Math.cos(tilt));
    const noise = .001 * (Math.sin(i * 2.35) + Math.cos(i * .623));
    let accel = sign * (scale * ax / G0 * (t < 0 ? Math.cos(padTilt) : 1) + .03 + noise);
    const lateral = t < 0 ? g / G0 * Math.sin(orientation) : 0;
    if (change === 'quiet' && t < 0) accel += .35 * Math.sin(i * 1.23);
    if (change === 'clip' && t > .2 && t < .3) accel = 120;
    if (change === 'second burn' && t > burnout + .7 && t < burnout + .98) accel = 8 + noise;
    // Alternating quaternion signs are physically equivalent.
    const qsign = i % 2 ? -1 : 1;
    const seconds = 54 + clock;
    const minute = 34 + Math.floor(seconds / 60);
    const stamp = [2026, 12, 29, `12:${minute}:${(seconds % 60).toFixed(3).padStart(6, '0')}`, clock, i & 255];
    high.push([...stamp, 0, 0, 0, accel.toFixed(7), 0, lateral.toFixed(7),
      (qsign * Math.cos(orientation / 2)).toFixed(8), 0, (qsign * Math.sin(orientation / 2)).toFixed(8), 0, 0, 0].join(','));
    if (i % 10 !== 0) continue;
    const row = Array<string | number>(101).fill(0);
    row.splice(0, 6, ...stamp);
    row[6] = 112; // Deliberately unrelated to the ambient air.
    let pressure = read('P', Math.max(0, t));
    if (change === 'backward' && t > apo - 3 && t < apo + .25)
      pressure *= 1 + .0018 * (t - apo + 3);
    if (change === 'port' && t > burnout && t < deployment) pressure += .45 * read('dynamicPressure', t);
    row[7] = (pressure / ATM).toFixed(9);
    row[9] = (read('altitude', t) / FT).toFixed(6);
    row[15] = (t < 0 ? 0 : read('Vz', t) / FT).toFixed(6);
    row[16] = (t < 0 ? 0 : read('Vl', t) / FT).toFixed(6);
    row[21] = (tilt * 180 / Math.PI).toFixed(6);
    row[32] = +(clock >= 0);
    row[33] = +(t >= apo);
    row[35] = +(t >= burnout);
    row[36] = +(t >= (change === 'short' ? burnout + .55 : deployment));
    low.push(row.join(','));
  }
  return { csv: [high.join('\n'), low.join('\n')] as const, options: {
    gravityMs2: g, padAirTemperatureK: read('T', 0), coastingMassKg: read('mass', burnout + .1),
  } satisfies CoastConditions };
}

describe.each(['freeform', 'dual-deploy'])('Blue Raven truth from the %s example', (id) => {
  let flight: FlightResult;
  let lowerPower: FlightResult;
  beforeAll(async () => {
    const name = id + '.ork';
    const example = await openHeadlessDesign(readFileSync(`src/data/examples/${name}`), name);
    const plan = await planHeadlessImport(example);
    const mountMotors = { ...plan.snapshot.mountMotors };
    const launch = { ...DEFAULT_CONDITIONS, windAverage: 0, windStdDev: 0, timeStepS: .008,
      launchRodAngleDeg: id === 'freeform' ? 0 : 3 };
    if (id === 'freeform') {
      // Its supplied C6 leaves too few bins after the settling interval.
      // Fly the same airframe with a shipped 18 mm D21T fixture motor.
      lowerPower = (await simulateDesign({ ...plan.snapshot, launch }, { reportSeries: 'full' })).result;
      const mount = Object.keys(mountMotors)[0]!;
      const motor = MOTOR_DB.find(m => m.designation === 'D21T' && m.diameter === 18)!;
      const spec = await bundledOnlyFetchSpec(motor, 7);
      mountMotors[mount] = { ...mountMotors[mount]!, spec, label: motor.designation };
    }
    const out = await simulateDesign({ ...plan.snapshot, mountMotors, unmatchedRefs: plan.unmatchedRefs, launch },
      { reportSeries: 'full' });
    expect(out.build.motorFailures).toEqual([]);
    flight = out.result;
  }, 30000);

  it.each([[1, false], [1.01, false], [1, true]] as const)(
    'recovers drag and top speed with scale %s and inverted mount %s', (scale, invert) => {
      const { csv, options } = makeCsv(flight, scale, invert);
      const log = readBlueRaven(...csv);
      expect(log.ok, log.ok ? undefined : log.reason).toBe(true);
      if (!log.ok) return;
      const start = performance.now();
      const measured = reduceCoast(log.flight, options);
      expect(performance.now() - start).toBeLessThan(2000);
      expect(measured.usable, measured.usable ? undefined : measured.reasons.join(' ')).toBe(true);
      expect(Math.abs(measured.firstMotionS! + BOARD_DELAY)).toBeLessThan(.07);
      const simulated = coastFromSim(flight);
      const paired = compareCoastBins(measured.bins, simulated.bins, options.coastingMassKg);
      expect(paired.pairs.length).toBeGreaterThanOrEqual(3);
      for (const p of paired.pairs) expect(Math.abs(p.ratio - 1), `Mach ${p.machLow}`).toBeLessThanOrEqual(.02);
      expect(Math.abs(paired.weightedMean!.ratio - 1)).toBeLessThanOrEqual(.01);
      expect(Math.abs(measured.topSpeed!.ms / simulated.topSpeed!.ms - 1)).toBeLessThanOrEqual(.01);
      expect(measured.topSpeed!.uncertaintyMs).toBeGreaterThan(0);
      const changedBoardTemperature = reduceCoast({ ...log.flight, low: {
        ...log.flight.low, boardTemperatureK: log.flight.low.boardTemperatureK.map(() => 200),
      } }, options);
      expect(changedBoardTemperature).toEqual(measured);
    }, 15000,
  );

  if (id === 'dual-deploy') it.each([
    ['quiet', /quiet pad/], ['clip', /clipped/], ['second burn', /more than one burn/],
    ['port', /pressure fit/], ['short', /too little|fewer than three/i], ['backward', /disagree by more than 3%/],
  ] as const)('refuses %s', (change, reason) => {
    const { csv, options } = makeCsv(flight, 1, false, change === 'clip' ? undefined : change);
    const log = readBlueRaven(...csv);
    expect(log.ok, log.ok ? undefined : log.reason).toBe(true);
    if (!log.ok) return;
    if (change === 'clip') {
      const high = log.flight.high;
      high.accelG[0].fill(120, high.timeS.findIndex(t => t >= .05), high.timeS.findIndex(t => t >= .15));
    }
    const measured = reduceCoast(log.flight, options);
    expect(measured.usable).toBe(false);
    if (!measured.usable) expect(measured.reasons.join(' ')).toMatch(reason);
  });

  if (id === 'freeform') it('refuses a full low-power recording with fewer than three bins', () => {
    const { csv, options } = makeCsv(lowerPower);
    const log = readBlueRaven(...csv);
    expect(log.ok, log.ok ? undefined : log.reason).toBe(true);
    if (log.ok) expect(reduceCoast(log.flight, options)).toMatchObject({
      usable: false, reasons: expect.arrayContaining([expect.stringMatching(/fewer than three Mach bins contain/i)]),
    });
  });

  if (id === 'dual-deploy') {
    it('accepts a bounded pressure profile in either order and carries more uncertainty without it', () => {
      const { csv, options } = makeCsv(flight);
      const log = readBlueRaven(...csv);
      expect(log.ok).toBe(true);
      if (!log.ok) return;
      const temperatureK = options.padAirTemperatureK;
      const profile = [{ pressurePa: 110000, temperatureK }, { pressurePa: 70000, temperatureK }];
      const dry = { ...options, lapseKPerM: 0 };
      const withProfile = reduceCoast(log.flight, { ...dry, temperatureProfile: profile });
      const reverse = reduceCoast(log.flight, { ...dry, temperatureProfile: profile.slice().reverse() });
      const withoutProfile = reduceCoast(log.flight, dry);
      const warmer = reduceCoast(log.flight, { ...dry,
        temperatureProfile: [profile[0]!, { pressurePa: 70000, temperatureK: temperatureK + 30 }] });
      expect(withProfile.usable).toBe(true);
      expect(reverse).toEqual(withProfile);
      expect(warmer.pressureApogee!.heightAglM).toBeGreaterThan(withProfile.pressureApogee!.heightAglM + .1);
      for (const bin of withProfile.bins) {
        const dryBin = withoutProfile.bins.find(candidate => candidate.machLow === bin.machLow)!;
        expect(dryBin.uncertaintyM2Kg / bin.uncertaintyM2Kg).toBeGreaterThan(1.0005);
      }
    });

    it('rejects oversized, duplicate and out-of-range weather levels', () => {
      const { csv, options } = makeCsv(flight);
      const log = readBlueRaven(...csv);
      expect(log.ok).toBe(true);
      if (!log.ok) return;
      const pad = { pressurePa: 100000, temperatureK: 293 };
      const upper = { pressurePa: 80000, temperatureK: 280 };
      const invalid = [[], [pad], [pad, pad], [pad, { ...upper, temperatureK: NaN }],
        [pad, { ...upper, pressurePa: -100 }], [pad, { ...upper, relativeHumidity: 1.1 }],
        Array.from({ length: 513 }, (_, i) => ({ ...pad, pressurePa: pad.pressurePa - i }))];
      for (const temperatureProfile of invalid) {
        expect(reduceCoast(log.flight, { ...options, temperatureProfile })).toMatchObject({
          usable: false, reasons: ['Enter a valid pressure and air temperature profile.'],
        });
      }
    });
  }
});

it('fits within its bounds and filters isolated spikes without zero padding', () => {
  const fit = boundedLeastSquares(x => new Float64Array([x[0]! - 10, x[1]! + 2]), [0, 0], [-1, -4], [2, 4], [1, 1]);
  expect(fit.converged).toBe(true);
  expect(fit.x[0]).toBe(2);
  expect(fit.x[1]).toBeCloseTo(-2, 5);
  expect(Array.from(medianFilter([5, 5, 99, 6, 6], 3))).toEqual([5, 5, 6, 6, 6]);
});
