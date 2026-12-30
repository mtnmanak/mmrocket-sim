import { expect, it } from 'vitest';
import type { BlueRavenFlight } from './blueRaven.js';
import { binEdge, BIN_COUNT, G0, GAS_R, MIN_SECONDS } from './coastMath.js';
import { reduceCoast } from './coastReduction.js';

const DEG = Math.PI / 180;
const STEP = .002;
const BURN_S = 2.8;
const PAD_K = 292;
const PAD_PA = 96500;

function random(seed: number) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

// Integrate a point mass in two dimensions with wind and a lagged barometer.
// Its true CdA/m is prescribed independently of the pressure fit.
function recording(seed: number, railDeg: number, peakG: number, disturbance?: 'weak thrust' | 'separation' | 'rising drag', spin = false) {
  const rng = random(seed);
  const uniform = (low: number, high: number) => low + rng() * (high - low);
  const wind = uniform(-7, 7);
  const tilt = railDeg * DEG;
  const cant = uniform(-2.5, 2.5) * DEG + (spin ? 4 * DEG : 0);
  const gain = uniform(.99, 1.01);
  const humidity = uniform(.1, .9);
  const lag = uniform(.005, .05);
  const port = uniform(-.015, .015);
  const tail = uniform(.015, .04) * G0;
  const padTemperatureK = PAD_K + uniform(-2, 2);
  const virtualPadK = PAD_K / (1 - .378 * humidity * 2190 / PAD_PA);
  const cdaPerMass = uniform(.0012, .0025);
  const trueDrag = (mach: number) => cdaPerMass * (1 + .15 * mach ** 2 + 1.8 * Math.max(0, mach - .8) ** 2);
  const h = { t: [] as number[], ax: [] as number[], az: [] as number[], qw: [] as number[], qx: [] as number[], qy: [] as number[], qz: [] as number[] };
  const l = { t: [] as number[], p: [] as number[], z: [] as number[], vx: [] as number[], vz: [] as number[],
    tilt: [] as number[], flags: [] as number[] };
  const truth = Array.from({ length: BIN_COUNT }, () => ({ drag: 0, seconds: 0 }));
  let xSpeed = 0, zSpeed = 0, height = 0, pressure = PAD_PA;
  let apogee: number | undefined;
  for (let i = -1080; i < 40000; i++) {
    const t = i * STEP;
    const sinceIgnition = t + .12;
    const active = sinceIgnition >= 0;
    const airX = xSpeed - wind * (1 - Math.exp(-height / 120));
    const speed = Math.hypot(airX, zSpeed);
    const yaw = active && zSpeed > 20 ? Math.atan2(airX, zSpeed) : tilt;
    const temperature = virtualPadK - .0065 * height;
    const staticPressure = PAD_PA * (temperature / virtualPadK) ** (G0 / (GAS_R * .0065));
    const q = .5 * staticPressure / (GAS_R * temperature) * speed ** 2;
    const mach = speed / Math.sqrt(1.4 * GAS_R * temperature);
    const boost = active && sinceIgnition < BURN_S ? peakG * G0
      * (1.08 - .20 * sinceIgnition / BURN_S) * Math.min(1, sinceIgnition / .06, (BURN_S - sinceIgnition) / .16) : 0;
    const smoulder = sinceIgnition >= BURN_S ? tail * Math.exp(-(sinceIgnition - BURN_S) / .3) : 0;
    const weakThrust = disturbance === 'weak thrust' && sinceIgnition > BURN_S + 1.4 && sinceIgnition < BURN_S + 3.4 ? .6 * G0 : 0;
    const dragStep = disturbance === 'separation' && sinceIgnition > BURN_S + 1.5 ? .48
      : disturbance === 'rising drag' && sinceIgnition > BURN_S + 3.25 ? 1.8 : 1;
    const force = boost + smoulder + weakThrust - q * trueDrag(mach) * dragStep;
    const tiltSensor = (active ? yaw : tilt) + cant;
    const axial = active ? force / G0 * Math.cos(cant) : Math.cos(tiltSensor);
    const side = active ? force / G0 * Math.sin(cant) : Math.sin(tiltSensor);
    const quantiseG = (value: number) => Math.round(100 * value) / 100;
    h.t.push(t);
    h.ax.push(quantiseG(axial * gain + (boost > 0 ? uniform(-.09, .09) : uniform(-.009, .009))));
    h.az.push(quantiseG(side));
    const roll = spin && active ? 2 * Math.PI * sinceIgnition : 0;
    h.qw.push(Math.cos(roll) * Math.cos(tiltSensor / 2));
    h.qx.push(Math.sin(roll) * Math.cos((yaw - cant) / 2));
    h.qy.push(Math.cos(roll) * Math.sin(tiltSensor / 2));
    h.qz.push(-Math.sin(roll) * Math.sin((yaw - cant) / 2));
    pressure += (staticPressure + port * q - pressure) * (1 - Math.exp(-STEP / lag));
    if (i % 10 === 0) {
      l.t.push(t);
      l.p.push(Math.round(pressure / 10.1325) * 10.1325);
      l.z.push(height);
      l.vx.push(xSpeed);
      l.vz.push(zSpeed);
      l.tilt.push(Math.abs(yaw));
      l.flags.push(+(apogee !== undefined && t > apogee + .8));
    }
    if (sinceIgnition >= BURN_S + .4 && zSpeed > 0) {
      const bin = truth[Math.floor((mach - .20) / .05)];
      if (bin) { bin.drag += trueDrag(mach) * STEP; bin.seconds += STEP; }
    }
    if (active) {
      xSpeed += force * Math.sin(yaw) * STEP;
      const nextZ = zSpeed + (force * Math.cos(yaw) - G0) * STEP;
      if (apogee === undefined && sinceIgnition > BURN_S && zSpeed > 0 && nextZ <= 0) apogee = t;
      zSpeed = nextZ;
      height = Math.max(0, height + zSpeed * STEP);
    }
    if (apogee !== undefined && t > apogee + 1) break;
  }
  const array = (values: number[]) => Float64Array.from(values);
  const blankHigh = new Float64Array(h.t.length);
  const blankLow = new Float64Array(l.t.length);
  const metadata = { startClock: { ms: 0, resolutionS: .001, minuteOnly: false }, droppedPartialLine: false, droppedTimeSteps: 0 };
  const flight: BlueRavenFlight = {
    high: { ...metadata, timeS: array(h.t), accelG: [array(h.ax), new Float64Array(h.t.length), array(h.az)],
      gyroRadS: [array(h.t.map(t => spin && t >= -.12 ? 4 * Math.PI * Math.cos(cant) : 0)), blankHigh,
        array(h.t.map(t => spin && t >= -.12 ? 4 * Math.PI * Math.sin(cant) : 0))],
      quaternion: [array(h.qw), array(h.qx), array(h.qy), array(h.qz)] },
    low: { ...metadata, timeS: array(l.t), pressurePa: array(l.p), baroAltitudeM: array(l.z), boardTemperatureK: blankLow,
      velocityMs: [array(l.vz), array(l.vx), blankLow], tiltRad: array(l.tilt), fired: Uint8Array.from(l.flags), events: new Uint8Array(l.t.length) },
    notes: [],
  };
  const conditions = { gravityMs2: G0, padAirTemperatureK: padTemperatureK, coastingMassKg: 2 };
  return { flight, conditions, truth };
}

it.each([false, true])('covers independent drag estimates at every Mach step, including tilted flights (noisy pad: %s)', noisyPad => {
  const report: string[] = [];
  for (const [group, tilt] of [['low rail tilt', 2], ['medium rail tilt', 8], ['high rail tilt', 15]] as const) {
    const table = Array.from({ length: BIN_COUNT }, () => ({ n: 0, bias: 0, one: 0, two: 0 }));
    let accepted = 0;
    let minAngle = Infinity;
    let maxAngle = 0;
    const refusals: Record<string, number> = {};
    for (let i = 0; i < 24; i++) {
      const { flight, conditions, truth } = recording(20261229 + 719 * i, tilt, [8, 11, 15, 19, 23, 26, 29, 31][i % 8]!);
      if (noisyPad) {
        const rng = random(76281 + 719 * i);
        for (const axis of flight.high.accelG) {
          for (let j = 0; flight.high.timeS[j]! < -.6; j++)
            axis[j]! += .05 * Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
        }
      }
      const reduced = reduceCoast(flight, conditions);
      if (!reduced.usable) {
        for (const reason of reduced.reasons) refusals[reason] = (refusals[reason] ?? 0) + 1;
        continue;
      }
      accepted++;
      minAngle = Math.min(minAngle, reduced.coastTiltRad! / DEG);
      maxAngle = Math.max(maxAngle, reduced.coastTiltRad! / DEG);
      for (const bin of reduced.bins) {
        const index = Math.round((bin.machLow - .2) / .05);
        const reference = truth[index]!;
        if (reference.seconds + 1e-9 < MIN_SECONDS) continue;
        const expected = reference.drag / reference.seconds;
        const error = bin.cdaPerMassM2Kg - expected;
        const row = table[index]!;
        row.n++;
        row.bias += error / expected;
        if (Math.abs(error) <= bin.uncertaintyM2Kg) row.one++;
        if (Math.abs(error) <= 2 * bin.uncertaintyM2Kg) row.two++;
      }
    }
    for (const [index, row] of table.entries()) {
      const label = group + ' Mach ' + binEdge(index).toFixed(2);
      report.push(label + ' | ' + row.n + ' | ' + (100 * row.bias / row.n).toFixed(2) + ' | ' + row.one + ' | ' + row.two);
      expect.soft(row.n, label).toBeGreaterThan(0);
      expect.soft(row.one, label).toBeGreaterThanOrEqual(.68 * row.n);
      expect.soft(row.two, label).toBeGreaterThanOrEqual(.95 * row.n);
    }
    report.push(group + ' accepted ' + accepted + '/24, angle ' + minAngle.toFixed(1) + '–' + maxAngle.toFixed(1) + '° ' + JSON.stringify(refusals));
    expect.soft(accepted, group).toBeGreaterThanOrEqual(9);
  }
  console.info('Tilt and Mach | Bins | Bias (%) | Within one | Within two\n' + report.join('\n'));
}, 30000);

it('refuses a coast beginning more than 25° off vertical', () => {
  const { flight, conditions } = recording(601, 31, 12);
  expect(reduceCoast(flight, conditions)).toMatchObject({ usable: false, reasons: [expect.stringMatching(/more than 25°/)] });
});

it('increases drag and peak-speed uncertainty when the coast is tilted', () => {
  const vertical = recording(601, 2, 12);
  const inclined = recording(601, 15, 12);
  const a = reduceCoast(vertical.flight, vertical.conditions);
  const b = reduceCoast(inclined.flight, inclined.conditions);
  expect(a.usable && b.usable, JSON.stringify([a.usable ? [] : a.reasons, b.usable ? [] : b.reasons])).toBe(true);
  const low = a.bins.find(bin => bin.machLow === .35)!;
  const high = b.bins.find(bin => bin.machLow === .35)!;
  expect(high.uncertaintyM2Kg / high.cdaPerMassM2Kg).toBeGreaterThan(low.uncertaintyM2Kg / low.cdaPerMassM2Kg + .008);
  expect(b.topSpeed!.uncertaintyMs).toBeGreaterThan(a.topSpeed!.uncertaintyMs + 3);
});

it.each(['weak thrust', 'separation', 'rising drag'] as const)('refuses an unflagged coast force step from %s', disturbance => {
  const { flight, conditions } = recording(601, 3, disturbance === 'rising drag' ? 23 : 13, disturbance);
  expect(reduceCoast(flight, conditions)).toMatchObject({ usable: false, reasons: expect.arrayContaining([
    expect.stringMatching(/coast acceleration changed abruptly/),
  ]) });
});

it('withholds a high-uncertainty bin from both curves while retaining usable neighbors', () => {
  const { flight, conditions } = recording(38901, 17, 21);
  const reduced = reduceCoast(flight, { ...conditions, padAirTemperatureK: conditions.padAirTemperatureK - 8 });
  expect(reduced.usable).toBe(true);
  expect(reduced.bins[0]?.machLow).toBe(.25);
  expect(reduced.backward?.bins[0]?.machLow).toBe(.25);
  for (const bin of [...reduced.bins, ...reduced.backward!.bins])
    expect(bin.uncertaintyM2Kg).toBeLessThanOrEqual(.15 * bin.cdaPerMassM2Kg);
});

it('uses a spinning airframe’s axis to remove the board’s mounting cant from the tilt', () => {
  const { flight, conditions } = recording(601, 8, 12, undefined, true);
  const reduced = reduceCoast(flight, conditions);
  expect(reduced.usable).toBe(true);
  const index = flight.low.timeS.findIndex(t => t >= reduced.coastWindow!.startS);
  expect(Math.abs(reduced.coastTiltRad! - flight.low.tiltRad[index]!)).toBeLessThan(.3 * DEG);
  expect(reduced.calibration?.spinAxisCorrectionRad).toBeGreaterThan(DEG);
});

it('carries the 1% scale term into peak speed uncertainty', () => {
  const { flight, conditions } = recording(601, 0, 12);
  const reduced = reduceCoast(flight, conditions);
  expect(reduced.usable).toBe(true);
  expect(reduced.topSpeed!.uncertaintyMs / reduced.topSpeed!.ms).toBeGreaterThan(.015);
});
