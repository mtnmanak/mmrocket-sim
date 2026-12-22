import { describe, expect, it, vi } from 'vitest';
import type { FlightResult, StaticInfo } from '@online-openrocket/engine';
import { DEFAULT_CONDITIONS } from '../components/LaunchPanel.js';
import { buildSimRun, commentsOf, runHasCaution, type SimRun } from './simReport.js';
import { AERO_NAME } from '../prefs/aeroChoice.js';
import { INITIAL_UNITS, IMPERIAL_UNITS } from '../prefs/units.js';

// A changed policy must reach both the condition and the report wording.
vi.mock('./machProbe.js', async (original) => ({
  ...await original<typeof import('./machProbe.js')>(), MACH_AUTO_THRESHOLD: 0.7,
}));

const info: StaticInfo = {
  length: 0.37, lengthAerodynamic: 0.37, mass: 0.051, massEmpty: 0.027, cgEmpty: 0.19, cg: 0.26,
  rotationalInertia: 1.2e-4, longitudinalInertia: 3.4e-3,
  rotationalInertiaEmpty: 1.0e-4, longitudinalInertiaEmpty: 3.0e-3,
  cp: 0.29, cna: 8, stabilityCalibers: 1.3, refDiameter: 0.024,
  warnings: 0, warningTexts: [],
};

/** Minimal but self-consistent flight: rod exit at 0.15 s, burnout 2 s, apogee 6.8 s. */
function fakeResult(): FlightResult {
  const time = [0, 0.15, 1, 2, 6.8, 7.0, 104];
  return {
    summary: {
      maxAltitude: 331.7, maxVelocity: 116.2, maxAcceleration: 227.5,
      maxMachNumber: 0.35, timeToApogee: 6.8, flightTime: 104,
      groundHitVelocity: 3.4, launchRodVelocity: 18.4,
      deploymentVelocity: 4.2, optimumDelay: 4.9,
    },
    events: [
      { type: 'LAUNCH', time: 0 },
      { type: 'LAUNCHROD', time: 0.15 },
      { type: 'BURNOUT', time: 2 },
      { type: 'APOGEE', time: 6.8 },
      { type: 'EJECTION_CHARGE', time: 7.0 },
      { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 7.0 },
      { type: 'GROUND_HIT', time: 104 },
    ],
    series: {
      time,
      altitude: [0, 2, 60, 200, 331.7, 331.0, 0],
      velocity: [0, 18.4, 100, 116.2, 1, 4.2, 3.4],
      acceleration: [0, 120, 30, -9.8, -9.8, -9.8, 0],
      mass: [0.051, 0.050, 0.045, 0.040, 0.040, 0.040, 0.040],
      thrust: [0, 11, 5, 0, 0, 0, 0],
      drag: [0, 0.1, 1, 1.4, 0, 0, 0],
      mach: [0, 0.05, 0.3, 0.35, 0, 0, 0],
      stability: [1.3, 1.3, 1.5, 1.6, 1.6, 1.6, 1.6],
      cpLocation: [0.29, 0.29, 0.29, 0.29, 0.29, 0.29, 0.29],
      cgLocation: [0.26, 0.26, 0.25, 0.25, 0.25, 0.25, 0.25],
      aoa: [0, 0, 0, 0, 0, 0, 0],
    },
  };
}

const motor = {
  designation: 'C6', diameter: 0.018, length: 0.07,
  times: [0, 2], thrusts: [10, 0], masses: [0.024, 0.013],
  cgX: 0.035, ejectionDelay: 5,
};

describe('U: report notification units', () => {
  it('Dec21:BX-18 describes a rounded tie below the default thrust-to-weight minimum', () => {
    const result = fakeResult();
    result.series.g = result.series.time.map(() => 10);
    result.series.thrust[1] = 4.98 * result.series.mass[1]! * 10;
    const run = buildSimRun({ result, info, motor, launch: DEFAULT_CONDITIONS, rocketName: 'Near guidance', execMs: 0 });
    expect(run.safeThrustToWeight).toBe(false);
    expect(run.comments).toContain('Thrust:weight at rod exit is just below 5:1.');
  });

  it('Dec21:S7a-b6 reads the active airframe at the first CP sample', () => {
    const result = fakeResult();
    result.events.splice(1, 0, { type: 'STAGE_SEPARATION', time: 0 });
    result.series.cpLocation[0] = NaN;
    result.series.cpLocation[1] = 0.28;
    result.series.cgLocation[1] = 0.24;
    result.series.stability[1] = 2;
    result.series.activeLength = result.series.time.map(() => 0.4);
    const run = buildSimRun({ result, info: { ...info, refDiameter: 0.06, lengthAerodynamic: 0.8 },
      motor, launch: DEFAULT_CONDITIONS, rocketName: 'Wide booster', execMs: 0 });
    expect(run.launchStaticMarginCal).toBe(2);
    expect(run.launchStaticMarginPct).toBeCloseTo(10);
  });

  it.each([14.85, 14.9, 14.95])('R12 names rod guidance once when %s m/s rounds to the same primary feet', velocity => {
    const result = fakeResult();
    result.summary.launchRodVelocity = velocity;
    result.series.velocity[1] = velocity;
    const run = buildSimRun({ result, info, motor, units: IMPERIAL_UNITS,
      launch: DEFAULT_CONDITIONS, rocketName: 'Units', execMs: 0 });
    expect(run.comments).toContain('Rod-exit speed just below 49 ft/s (15 m/s) guidance.');
    expect(run.comments).not.toContain('49 ft/s (14.9 m/s) <');
  });
  it('R12 names the landing target once when the primary display coincides', () => {
    const result = fakeResult();
    result.summary.groundHitVelocity = 6.15;
    result.series.velocity[result.series.velocity.length - 1] = 6.15;
    result.series.Vz = [0, 18.4, 100, 116.2, 0, -4.2, -6.15];
    result.series.altitude[result.series.altitude.length - 2] = 1000;
    const run = buildSimRun({ result, info, motor, units: IMPERIAL_UNITS,
      launch: DEFAULT_CONDITIONS, rocketName: 'Units', execMs: 0 });
    expect(run.comments).toContain('just above the 20 ft/s (6.1 m/s) landing target');
    expect(run.comments).not.toContain('20 ft/s (6.2 m/s) of descent');
  });
  it('retains the defining rod guidance near the limit with km/h selected', () => {
    const result = fakeResult();
    result.summary.launchRodVelocity = 14.99999;
    result.series.velocity[1] = 14.99999;
    const run = buildSimRun({ result, info, motor, meta: { label: 'C6' }, units: { ...INITIAL_UNITS, velocity: 'km/h' },
      launch: DEFAULT_CONDITIONS, rocketName: 'Units', execMs: 0 });
    expect(run.comments).toContain('Rod-exit speed just below 54 km/h (49 ft/s) (defined as 15 m/s) guidance.');
  });
  it('keeps the defining landing target when velocity is displayed in mph', () => {
    const result = fakeResult();
    result.series.altitude[result.series.altitude.length - 2] = 1000;
    const run = buildSimRun({ result, info, motor, meta: { label: 'C6' }, units: { ...IMPERIAL_UNITS, velocity: 'mph' },
      launch: DEFAULT_CONDITIONS, rocketName: 'Units', execMs: 0 });
    expect(run.comments).toContain('13.65 mph (6.1 m/s) (defined as 20 ft/s) landing target');
  });
  it.each([INITIAL_UNITS, IMPERIAL_UNITS])('does not display a near-limit rod exit as equal to guidance (%j)', units => {
    const result = fakeResult();
    result.summary.launchRodVelocity = 14.99999;
    result.series.velocity[1] = 14.99999;
    const run = buildSimRun({ result, info, motor, meta: { label: 'C6' }, units,
      launch: DEFAULT_CONDITIONS, rocketName: 'Units', execMs: 0 });
    expect(run.comments).toContain(units.velocity === 'm/s'
      ? 'Rod-exit speed just below 15 m/s (49 ft/s) guidance.'
      : 'Rod-exit speed just below 49 ft/s (15 m/s) guidance.');
  });
  it.each([
    [INITIAL_UNITS, '10.6 m/s (35 ft/s)', '15 m/s (49 ft/s)', '6.1 m/s (20 ft/s)'],
    [IMPERIAL_UNITS, '35 ft/s (10.6 m/s)', '49 ft/s (15 m/s)', '20 ft/s (6.1 m/s)'],
  ] as const)('uses both systems with the selected unit first (%j)', (units, speed, guidance, landing) => {
    const result = fakeResult();
    result.summary.launchRodVelocity = 10.6;
    result.series.velocity[1] = 10.6;
    result.series.altitude[result.series.altitude.length - 2] = 1000;
    const run = buildSimRun({ result, info, motor, meta: { label: 'C6' }, units,
      launch: DEFAULT_CONDITIONS, rocketName: 'Units', execMs: 0 });
    expect(run.comments).toContain(`Rod-exit speed ${speed} < ${guidance} guidance.`);
    expect(run.comments).toContain(`${landing} landing target`);
  });
});

function fastResult(peak = 2.01, margin = 0.75): FlightResult {
  const result = fakeResult();
  result.summary.maxMachNumber = peak;
  result.series.mach[2] = 2;
  result.series.mach[3] = peak;
  result.series.stability[2] = margin;
  return result;
}

function barrowmanRun(result: FlightResult, aeroModel: SimRun['aeroModel'], rogersKbf: boolean, stabilityFloorCal?: number) {
  const run = buildSimRun({ result, info: stabilityFloorCal === undefined ? info : { ...info, stabilityFloorCal },
    motor, launch: DEFAULT_CONDITIONS, rocketName: 'Fast flight', execMs: 0, aeroModel, rogersKbf });
  return { run, note: commentsOf(run).find(c => c.text.includes('Above about Mach 2')) };
}

describe('193(b): supersonic margin advice', () => {
  const cases = [false, true].flatMap(rogersKbf => [2, 2.01].flatMap(peak =>
    [0.75, 1.25].flatMap(margin => [false, true].map(tumble => ({ rogersKbf, peak, margin, tumble })))));
  it.each(cases)('Kbf=$rogersKbf at Mach $peak, margin $margin cal, tumble=$tumble', ({ rogersKbf, peak, margin, tumble }) => {
    const result = fastResult(peak, margin);
    if (tumble) result.events.splice(3, 0, { type: 'TUMBLE', time: 2 });
    const { run, note } = barrowmanRun(result, 'classic', rogersKbf);
    const comments = commentsOf(run);
    const transonic = comments.findIndex(c => c.text.includes('Near Mach 1 it can show too much stability margin'));
    expect(transonic).toBeGreaterThanOrEqual(0);
    expect(comments[transonic]).toMatchObject({ level: 'info', text: expect.stringContaining('approximate past ~Mach 0.7') });
    expect(comments[transonic]?.text).toContain('changes the model for the entire flight');
    if (peak === 2) {
      expect(note).toBeUndefined();
      return;
    }

    expect(comments[transonic + 1]).toEqual(note);
    expect(note?.text).toContain(`the ${AERO_NAME[rogersKbf ? 'kbf' : 'eb']} model`);
    expect(note?.text).toContain('placed the centre of pressure too far forward on four of the five configurations measured');
    expect(note?.text).toContain('Kbf showed 0.4–2.4 calibers less margin than measured on those four');
    expect(note?.text).toContain('Classic 0.8–4.3 calibers less');
    // The fifth rocket (AEDC-TR-76-58 Modified Basic Finner) reverses Kbf's sign; Classic stays close.
    expect(note?.text).toContain('On the fifth, a long body with small swept fins');
    expect(note?.text).toContain('the Supersonic model');
    if (rogersKbf) {
      expect(note?.text).toContain('Kbf showed 0.2–0.5 caliber more margin than measured');
      expect(note?.text).not.toContain('Classic was within about 0.4 caliber');
    } else {
      expect(note?.text).toContain('Classic was within about 0.4 caliber of the measurement');
      expect(note?.text).not.toContain('Kbf showed 0.2–0.5 caliber more margin');
    }
    expect(note?.text).not.toContain('every rocket measured');
    expect(note?.text).toContain('Measured rockets also tend to lose stability margin');
    expect(note?.text).toContain('Supersonic model (Preferences → Aerodynamics)');
    const caution = tumble || margin < 1;
    expect(note?.level).toBe(caution ? 'caution' : 'info');
    expect(runHasCaution(run)).toBe(caution);
    if (tumble) expect(note?.text).toMatch(/^The simulated rocket lost stability at Mach 2\.01/);
    else if (caution) expect(note?.text).toMatch(/^Stability margin fell to 0\.75 cal at Mach 2\.00/);
    else expect(note?.text).toContain('(lowest 1.25 cal, at Mach 2.00)');
  });

  it.each(['supersonic', 'auto-supersonic', 'hybrid', undefined] as const)('omits the fast margin note for stamp %s', stamp => {
    const { note, run } = barrowmanRun(fastResult(), stamp, true);
    expect(note).toBeUndefined();
    // An unstamped run keeps the Mach-0.9 note it carried before the Mach-2 note existed.
    expect(run.comments?.includes('Near Mach 1 it can show too much stability margin') ?? false).toBe(stamp === undefined);
  });

  it.each([undefined, 0.75, 0.8] as const)('compares 0.75 cal with the report floor %s', floor => {
    const { note } = barrowmanRun(fastResult(), 'classic', true, floor);
    expect(note?.level).toBe(floor === 0.75 ? 'info' : 'caution');
  });

  it('Dec21:S7a-3 uses the active floor at each Mach-2 sample', () => {
    const result = fastResult(2.2, 0.75);
    result.series.stability[3] = 0.8;
    const split = { type: 'STAGE_SEPARATION', time: 1.5 };
    result.events.splice(2, 0, split);
    expect(barrowmanRun(result, 'classic', true, 0.7).note).toMatchObject({
      level: 'caution', text: expect.stringContaining('fell to 0.80 cal at Mach 2.20'),
    });
    split.time = 2.1;
    expect(barrowmanRun(result, 'classic', true, 0.7).note?.level).toBe('info');
  });

  it.each(['APOGEE', 'RECOVERY_DEVICE_DEPLOYMENT', 'TUMBLE', 'SIM_ABORT'] as const)(
    'stops before %s, and ignores values before guide exit and below Mach 2', type => {
      const result = fastResult(2.01, 1.25);
      result.events.splice(3, 0, { type, time: 1.75 });
      result.series.mach[0] = 2;
      result.series.stability[0] = -3;
      result.series.mach[1] = 1.99;
      result.series.stability[1] = -2;
      // A below-threshold tumble between the two recorded samples. The next
      // sample is ineligible even though the summary reached Mach 2.01.
      if (type === 'TUMBLE') {
        result.series.mach[3] = 1.98;
        result.series.mach[4] = 2.01;
      }
      result.series.stability[3] = -1;
      const { note } = barrowmanRun(result, 'classic', true);
      expect(note).toMatchObject({ level: 'info', text: expect.stringContaining('(lowest 1.25 cal, at Mach 2.00)') });
    },
  );

  it('counts a tumble at Mach 2.00, even if it aborted under thrust and the last margin was above the floor', () => {
    const result = fastResult(2.01, 1.25);
    result.events.splice(3, 0, { type: 'SIM_ABORT', time: 1, cause: 'TUMBLE_UNDER_THRUST' });
    const { note } = barrowmanRun(result, 'classic', true);
    expect(note).toMatchObject({ level: 'caution', text: expect.stringContaining('lost stability at Mach 2.00') });
  });

  it('reads the tumble Mach from the last finite sample when the abort point carries no Mach (kernel TUMBLE_UNDER_THRUST)', () => {
    const result = fastResult(2.45, 1.25);
    const keep = 5;
    for (const key of Object.keys(result.series) as (keyof FlightResult['series'])[]) {
      (result.series[key] as unknown[]).length = keep;
    }
    result.series.time[4] = 2.5;
    result.series.mach[3] = 2.45;
    (result.series.mach as (number | null)[])[4] = null;
    (result.series.stability as (number | null)[])[4] = null;
    result.events = [
      { type: 'LAUNCH', time: 0 }, { type: 'LAUNCHROD', time: 0.15 },
      { type: 'SIM_ABORT', time: 2.5, cause: 'TUMBLE_UNDER_THRUST' },
    ];
    const { note } = barrowmanRun(result, 'classic', false);
    expect(note).toMatchObject({ level: 'caution', text: expect.stringContaining('lost stability at Mach 2.45') });
  });

  it('ends the margin window at a tumble below Mach 2, so a later supersonic sample does not count', () => {
    const result = fastResult(2.01, 1.25);
    result.series.mach[2] = 1.9;
    result.series.mach[3] = 2.01;
    result.series.stability[3] = -1;
    result.events.splice(2, 0, { type: 'TUMBLE', time: 1.5 });
    const { note } = barrowmanRun(result, 'classic', true);
    expect(note?.level).toBe('info');
    expect(note?.text).not.toContain('fell to');
    expect(note?.text).not.toContain('lost stability');
  });

  it('excludes a sample that sits exactly on the stopping event', () => {
    const result = fastResult(2.01, 1.25);
    result.series.stability[3] = -1;
    result.events.splice(2, 0, { type: 'RECOVERY_DEVICE_DEPLOYMENT', time: 2 });
    const { note } = barrowmanRun(result, 'classic', true);
    expect(note).toMatchObject({ level: 'info', text: expect.stringContaining('(lowest 1.25 cal, at Mach 2.00)') });
  });

  it('leaves the margin unquantified when the flight has no guide-exit event', () => {
    const result = fastResult(2.01, 0.75);
    result.events = result.events.filter(e => e.type !== 'LAUNCHROD');
    const { note } = barrowmanRun(result, 'classic', true);
    expect(note?.level).toBe('info');
    expect(note?.text).not.toContain('fell to');
  });

  it('uses the lowest eligible sample even when a later eligible sample is higher', () => {
    const result = fastResult(2.5, 1.25);
    result.series.mach[1] = 2.2;
    result.series.stability[2] = 0.5;
    const { note } = barrowmanRun(result, 'classic', true);
    expect(note).toMatchObject({ level: 'caution', text: expect.stringContaining('fell to 0.50 cal at Mach 2.00') });
  });

  it('does not treat a supersonic tumble after apogee as the ascent outcome', () => {
    const result = fastResult(2.01, 1.25);
    result.events.splice(5, 0, { type: 'TUMBLE', time: 6.9 });
    result.series.mach[4] = 2.01;
    result.series.mach[5] = 2;
    const { note } = barrowmanRun(result, 'classic', true);
    expect(note).toMatchObject({ level: 'info', text: expect.stringContaining('(lowest 1.25 cal, at Mach 2.00)') });
  });

  it('leaves the margin unquantified when the Mach window has no finite margin sample', () => {
    const result = fastResult(2.01, NaN);
    result.series.stability[3] = NaN;
    const { note } = barrowmanRun(result, 'classic', false);
    expect(note).toMatchObject({ level: 'info', text: expect.stringContaining('four of the five configurations measured') });
    expect(note?.text).not.toMatch(/lowest|NaN/);
  });
});

describe('S7a-7: reports use the shared Mach threshold', () => {
  it.each([
    { maxMachNumber: 0.69, aeroModel: 'classic', rogersKbf: false, model: null },
    { maxMachNumber: 0.7, aeroModel: 'classic', rogersKbf: true, model: null },
    { maxMachNumber: 0.8, aeroModel: 'classic', rogersKbf: false, model: `the ${AERO_NAME.eb} model` },
    { maxMachNumber: 0.8, aeroModel: 'classic', rogersKbf: true, model: `the ${AERO_NAME.kbf} model` },
    { maxMachNumber: 0.8, aeroModel: undefined, rogersKbf: true, model: 'this aero model' },
  ] as const)('at Mach $maxMachNumber with aeroModel=$aeroModel and Kbf=$rogersKbf', ({ maxMachNumber, aeroModel, rogersKbf, model }) => {
    const result = fakeResult();
    result.summary.maxMachNumber = maxMachNumber;
    const run = buildSimRun({ result, info, motor, meta: { label: 'C6' },
      launch: DEFAULT_CONDITIONS, rocketName: 'Threshold', execMs: 0, aeroModel, rogersKbf });
    const note = commentsOf(run).find(comment => comment.text.startsWith('Flight reaches Mach '));
    if (model === null) {
      expect(note).toBeUndefined();
    } else {
      expect(note).toMatchObject({ level: 'info', text: expect.stringContaining(`Flight reaches Mach 0.80 on ${model}, which is approximate past ~Mach 0.7.`) });
      expect(note?.text).toContain('Preferences → Aerodynamics offers the Supersonic model — switching changes the model for the entire flight');
    }
  });
});
