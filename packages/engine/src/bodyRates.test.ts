import { describe, expect, it } from 'vitest';
import { OrkRocket, type FlightResult, type MotorSpec, type RocketTree } from './orkEngine.js';

/**
 * RATE-FLIP-1 (engine-java/patches/LEDGER.md): the recorded pitch and yaw rates are the rates about the
 * rocket's OWN axes, as a gyro on board measures them. 24.12 recorded them in the airflow plane, whose axes
 * turn over whenever the sideways airflow reverses, so the lines jumped between plus and minus; and it wrote
 * zero whenever that airflow passed through zero.
 */
const PITCH = 'dθ', YAW = 'dΨ', ROLL = 'dΦ', ELEVATION = 'Θ', BEARING = 'Φ';
const times = [0, 0.1, 0.3, 0.5, 1, 1.5, 1.85, 2];
const motor: MotorSpec = {
  designation: 'T2', diameter: 0.018, length: 0.07, times,
  thrusts: [0, 12, 6, 5.1, 4.9, 4.8, 4.5, 0],
  masses: times.map(t => 0.024 - 0.0108 * t / 2), cgX: 0.035, ejectionDelay: 1000,
};
const tree = (cant: number, chute = false): RocketTree => ({ name: 'Body rates', components: [
  { type: 'nosecone', shape: 'ogive', length: 0.07, aftRadius: 0.012, thickness: 0.002, overrideMass: 0.03 },
  { type: 'bodytube', length: 0.30, outerRadius: 0.012, thickness: 0.0003, density: 950, children: [
    { type: 'trapezoidfinset', finCount: 3, rootChord: 0.05, tipChord: 0.03, sweep: 0.02, height: 0.03,
      thickness: 0.003, crossSection: 'rounded', cant },
    { type: 'innertube', id: 'mount', length: 0.07, outerRadius: 0.0095, thickness: 0.0005,
      motorMount: true, position: { method: 'bottom', offset: 0 } },
    ...(chute ? [{ type: 'parachute' as const, diameter: 0.3, deployEvent: 'apogee' as const }] : []),
  ] },
] });
const models: Record<string, (r: OrkRocket) => void> = {
  Classic: () => {},
  'Rogers Kbf': r => r.setRogersModifiedBarrowman(true),
};
function fly(cant: number, configure: (r: OrkRocket) => void, extra: Record<string, number> = {}, chute = false): FlightResult {
  const r = OrkRocket.buildTree(tree(cant, chute));
  configure(r);
  r.setMotorById('mount', motor);
  return r.simulate({ launchRodLength: 1, guideAllowance: false, windAverage: 5, windStdDeviation: 0,
    randomSeed: 0x278, timeStep: 0.005, maxTime: 3, series: 'full', ...extra });
}
type V = [number, number, number];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mix = (a: V, p: number, b: V, q: number): V => [a[0] * p + b[0] * q, a[1] * p + b[1] * q, a[2] * p + b[2] * q];
const unit = (a: V): V => mix(a, 1 / Math.sqrt(dot(a, a)), a, 0);

/**
 * The same rates from the recorded nose direction and roll rate alone: turn the nose from one sample to the
 * next, carry the rocket's x axis along, add the roll. Each entry is the mean over one step.
 */
function ratesFromAttitude(s: FlightResult['series']) {
  const nose = (i: number): V => {
    const e = s[ELEVATION]![i]!, b = s[BEARING]![i]!;
    return [Math.cos(e) * Math.sin(b), Math.cos(e) * Math.cos(b), Math.sin(e)]; // a compass bearing: x is east
  };
  let x: V = [1, 0, 0]; // a vertical guide: the rocket's x axis starts along the world's
  const out: { t: number; pitch: number; yaw: number; recordedPitch: number; recordedYaw: number; roll: number }[] = [];
  for (let i = 0; i + 1 < s.time.length; i++) {
    const dt = s.time[i + 1]! - s.time[i]!, a = nose(i), b = nose(i + 1);
    if (!(dt > 0) || s.time[i + 1]! >= 2.9) continue;
    const turn = cross(a, b), roll = (s[ROLL]![i]! + s[ROLL]![i + 1]!) / 2;
    const half = roll * dt / 2;
    const spin = (v: V, axis: V, angle: number): V => mix(v, Math.cos(angle), cross(axis, v), Math.sin(angle));
    const middle = unit(mix(a, 0.5, b, 0.5));
    x = unit(mix(x, 1, middle, -dot(x, middle)));
    x = spin(x, middle, half);
    out.push({ t: s.time[i]!, yaw: dot(turn, x) / dt, pitch: dot(turn, cross(middle, x)) / dt, roll,
      recordedPitch: (s[PITCH]![i]! + s[PITCH]![i + 1]!) / 2, recordedYaw: (s[YAW]![i]! + s[YAW]![i + 1]!) / 2 });
    x = spin(x, middle, half);
    x = unit(mix(x, 1, b, -dot(x, b)));
  }
  return out;
}
const rms = (values: number[]) => Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / values.length);

describe('recorded pitch and yaw rates are about the rocket\'s own axes', () => {
  for (const [name, configure] of Object.entries(models)) {
    it.each([['without roll', 0], ['rolling on canted fins', 0.02]])(
      `${name}, %s: they are the turning of the recorded nose direction`, (_label, cant) => {
        const rows = ratesFromAttitude(fly(cant as number, configure).series);
        expect(rows.length).toBeGreaterThan(200);
        const size = rms(rows.map(r => Math.hypot(r.recordedPitch, r.recordedYaw)));
        const miss = rms(rows.map(r => Math.hypot(r.recordedPitch - r.pitch, r.recordedYaw - r.yaw)));
        expect(size).toBeGreaterThan(0.1);
        expect(miss / size).toBeLessThan(0.02);
        const turns = rows.reduce((sum, r, i) => sum + (i ? r.roll * (r.t - rows[i - 1]!.t) : 0), 0) / (2 * Math.PI);
        if (cant) {
          expect(Math.abs(turns)).toBeGreaterThan(3); // the axes really went round
          expect(rms(rows.map(r => r.recordedYaw)) / size).toBeGreaterThan(0.3); // and both lines carry the turning
        } else expect(rms(rows.map(r => r.recordedYaw)) / size).toBeLessThan(0.05); // wind along x turns it about y
      }, 60_000);
  }

  it('is zero on the guide, blank under the parachute and zero after landing', () => {
    const { series: s, events } = fly(0.02, models.Classic!, { maxTime: 600 }, true);
    const when = (type: string) => events.find(e => e.type === type)!.time;
    const rows = (keep: (t: number) => boolean) => s.time.map((t, i) => ({ t, i })).filter(({ t }) => keep(t));
    const open = when('RECOVERY_DEVICE_DEPLOYMENT'), landed = when('GROUND_HIT');
    const guide = rows(t => t < when('LAUNCHROD')), under = rows(t => t > open && t <= landed), ground = rows(t => t > landed);
    expect(guide.length).toBeGreaterThan(3);
    expect(under.length).toBeGreaterThan(20);
    expect(ground.length).toBeGreaterThan(0);
    for (const key of [PITCH, YAW]) {
      expect(guide.map(({ i }) => s[key]![i])).toEqual(guide.map(() => 0));
      expect(under.map(({ i }) => s[key]![i])).toEqual(under.map(() => null));
      expect(ground.map(({ i }) => s[key]![i])).toEqual(ground.map(() => 0));
    }
  }, 60_000);

  it('records the rates of the impact itself when nothing opens', () => {
    const { series: s, events } = fly(0, models.Classic!, { maxTime: 600 });
    const hit = events.find(e => e.type === 'GROUND_HIT')!.time;
    const i = s.time.findIndex(t => t >= hit);
    expect(s.time[i]! - s.time[i - 1]!).toBeGreaterThan(0);
    for (const key of [PITCH, YAW]) {
      expect(Number.isFinite(s[key]![i])).toBe(true);
      expect(s[key]![i]).not.toBe(s[key]![i - 1]); // a value left over from the step before
    }
  }, 60_000);
});
