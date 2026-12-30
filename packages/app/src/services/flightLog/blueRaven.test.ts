import { expect, it } from 'vitest';
import {
  BLUE_RAVEN_HIGH_HEADER, BLUE_RAVEN_LOW_HEADER, BLUE_RAVEN_MAX_BYTES,
  BLUE_RAVEN_CLOCK_NOTE, BLUE_RAVEN_SUMMARY_DATE_NOTE, BLUE_RAVEN_SUMMARY_NOTE,
  blueRavenBoostMismatch, readBlueRaven, readBlueRavenHigh, readBlueRavenLow,
} from './blueRaven.js';
import { reduceRealFlightLog } from '../realFlightLog.js';

const highRow = (t: number, g = 1) => `2026,12,29,12:34:56,${t},0,0,0,0,${g},0,0,1,0,0,0,0,0`;
const lowRow = (t: number, p: number, v: number, apogee = 0) => {
  const row = Array<string | number>(101).fill(0);
  row.splice(0, 10, 2026, 12, 29, '12:34:56', t, 0, 68, p, 0, 100);
  row[15] = v;
  row[21] = 0;
  row[28] = '00';
  row[33] = apogee;
  return row.join(',');
};
const hr = [BLUE_RAVEN_HIGH_HEADER, highRow(-1), highRow(0, 9), highRow(1, -2),
  highRow(2.7, 0), highRow(2.9, 0), highRow(3.2, 0)].join('\n');
const lr = [BLUE_RAVEN_LOW_HEADER, lowRow(-1, 1, 0), lowRow(0, 1, 0), lowRow(1, .98, 180),
  lowRow(3, .95, 0, 1), lowRow(3.2, .96, 0, 1)].join('\n');

it.each(['', BLUE_RAVEN_HIGH_HEADER, BLUE_RAVEN_HIGH_HEADER + '\n' + highRow(0)])(
  'refuses an empty or insufficient recording %#', (input) => expect(() => readBlueRavenHigh(input)).toThrow(),
);
it.each(['NaN', 'Infinity', '1e999', '1000000', '0x10', ''])(
  'refuses invalid sensor numeric input %s', (a) =>
    expect(() => readBlueRavenHigh(hr.replace(',9,0,0,1', `,${a},0,0,1`))).toThrow(/numeric/),
);
it('refuses a record with a million columns or an unterminated quote', () => {
  expect(() => readBlueRavenHigh(BLUE_RAVEN_HIGH_HEADER + '\n' + ','.repeat(1_000_000))).toThrow(/64 KiB/);
  expect(() => readBlueRavenHigh(hr + '\n' + '0,'.repeat(150))).toThrow(/columns/);
  expect(() => readBlueRavenHigh(hr + '\n"never closes""')).toThrow(/never closes/);
});
it('applies UTF-8 byte and row limits even to blank records', () => {
  expect(() => readBlueRavenHigh('x'.repeat(BLUE_RAVEN_MAX_BYTES + 1))).toThrow(/64 MiB/);
  expect(() => readBlueRavenHigh('é'.repeat(BLUE_RAVEN_MAX_BYTES / 2 + 1))).toThrow(/64 MiB/);
  expect(() => readBlueRavenHigh(hr + '\n'.repeat(2_000_002))).toThrow(/2,000,000/);
});
it('refuses wrong schemas, clocks, coverage and acceleration events', () => {
  expect(() => readBlueRavenLow(hr)).toThrow(/low-rate header/);
  expect(readBlueRaven(hr, lr.replaceAll('2026,12,29', '2026,12,27')))
    .toMatchObject({ ok: false, reason: expect.stringMatching(/launch dates/) });
  expect(readBlueRaven(hr.replace(highRow(2.9, 0), highRow(2.79, 0)).replace('\n' + highRow(3.2, 0), ''), lr))
    .toMatchObject({ ok: false, reason: expect.stringMatching(/overlapping/) });
  expect(readBlueRaven(hr.replace(highRow(0, 9), highRow(0)), lr))
    .toMatchObject({ ok: false, reason: expect.stringMatching(/disagree/) });
  expect(readBlueRaven(hr.replace(highRow(2.7, 0), highRow(2.7, 5)).replace(highRow(2.9, 0), highRow(2.9, 5)), lr))
    .toMatchObject({ ok: false, reason: expect.stringMatching(/pressure apogee/) });
});

const denseHigh = [BLUE_RAVEN_HIGH_HEADER, ...Array.from({ length: 901 }, (_, i) => {
  const t = (i - 200) / 200;
  return highRow(t, t < -.1 ? 1 : t < .65 ? 9 : t < 2 ? -2 : 0);
})].join('\n');

function denseLow(burnout = .68, speedScale = 1, flatten = false) {
  return [BLUE_RAVEN_LOW_HEADER, ...Array.from({ length: 226 }, (_, i) => {
    const t = (i - 50) / 50;
    const rise = Math.min(.75, Math.max(0, t + .1));
    const v = speedScale * (8 * (flatten ? rise ** 2 / .75 : rise) - 3 * Math.max(0, t - .65)) * 9.80665;
    const row = lowRow(t, .95 + .005 * (3 - Math.max(0, t)) ** 2, Math.max(0, v) / .3048).split(',');
    row[35] = t >= burnout ? '1' : '0';
    return row.join(',');
  })].join('\n');
}

it.each(['2026,12,29,13:12:56', '2026,12,30,00:12:56'])('matches the boost despite the clock stamp %s', (clock) => {
  expect(readBlueRaven(denseHigh, denseLow().replaceAll('2026,12,29,12:34:56', clock))).toMatchObject({
    ok: true, flight: { notes: [BLUE_RAVEN_CLOCK_NOTE] },
  });
});

it('refuses an otherwise matching boost when the civil dates are more than one day apart', () => {
  expect(readBlueRaven(denseHigh, denseLow().replaceAll('2026,12,29', '2026,12,27')))
    .toMatchObject({ ok: false, reason: 'The two files have different launch dates.' });
});

it.each([
  ['peak speed', denseLow(.68, 1.13)],
  ['speed shape', denseLow(.68, 1, true)],
  ['burnout time', denseLow(1.4)],
  ['missing burnout flag', denseLow(Infinity)],
] as const)('refuses a shifted clock with mismatched %s', (_, low) => {
  expect(readBlueRaven(denseHigh, low.replaceAll('12:34:56', '13:12:56'))).toMatchObject({
    ok: false, reason: expect.stringMatching(/boost records|out of step/),
  });
});

it.each([
  { peakFraction: .061 }, { peakTimeS: .251 }, { rmsFraction: .061 }, { burnoutTimeS: .601 },
])('rejects a boost fingerprint beyond each independent limit %j', (mismatch) => {
  expect(blueRavenBoostMismatch({ peakFraction: 0, peakTimeS: 0, rmsFraction: 0, burnoutTimeS: 0, ...mismatch }))
    .toBeGreaterThan(1);
});

const realLayout = 'Rocket Name,"Test, ""quoted"""\nMax Altitude,5976.68 feet\nMax velocity,1066.53 feet/sec'
  + '\nLaunch date,29-Dec-26\nLaunch time,12:34:57.000\nTime to first burnout,1.3 sec'
  + '\nLaunch rod angle,0.8 deg\nThrust tilt efficiency,97.28%';

it('recognizes the rate schemas in either order and converts a real-layout summary to SI', () => {
  const legacy = denseLow().replace('Year,', '"Year",').replace('Apo_FER_Hex', 'Apo_FER_H  ex')
    .replace('90deg,Reserved', '90deg,ECI_Alt_LT_500ft').split('\n').join(',\r\n');
  const result = readBlueRaven('\uFEFF' + legacy + ',\r\n2026,12,29', denseHigh, realLayout);
  expect(result).toMatchObject({ ok: true, flight: { summary: {
    maxVelocityMs: 1066.53 * .3048, maxAltitudeM: 5976.68 * .3048, firstBurnoutS: 1.3, launchDate: '2026-12-29',
  }, notes: ['Low-rate: dropped an incomplete final line.'] } });
  if (!result.ok) return;
  expect(result.flight.low.pressurePa[0]).toBeCloseTo(.995 * 101325);
  expect(result.flight.low.boardTemperatureK[0]).toBeCloseTo(293.15);
  expect(result.flight.low.baroAltitudeM[0]).toBeCloseTo(30.48);
});

it('ignores a summary from another date with one note and uses the rate files’ date', () => {
  const result = readBlueRaven(denseHigh, denseLow(), realLayout.replace('29-Dec-26', '12-Sep-26') + '\nMax velocity,bad');
  expect(result).toMatchObject({ ok: true, flight: { notes: [BLUE_RAVEN_SUMMARY_DATE_NOTE] } });
  if (!result.ok) return;
  expect(result.flight.summary).toBeUndefined();
  expect(reduceRealFlightLog(result.flight, { gravityMs2: 9.8, padAirTemperatureK: 290, coastingMassKg: 1 }).launchDate)
    .toBe('2026-12-29');
});

it('uses matched summary apogee and otherwise smooths board altitude at the pre-charge pressure apogee', () => {
  const conditions = { gravityMs2: 9.8, padAirTemperatureK: 290, coastingMassKg: 1 };
  const csv = denseLow().split('\n').map((line, i) => {
    if (!i) return line;
    const row = line.split(',');
    const time = Number(row[4]);
    row[9] = String(1000 - 10 * (3 - Math.max(0, time)) ** 2 + (i % 2 ? 40 : -40));
    if (time >= 3.32) row[36] = '1';
    if (time === 3.34) { row[7] = '.80'; row[9] = '1800'; }
    return row.join(',');
  }).join('\n');
  const measurement = (summary?: string) => {
    const result = readBlueRaven(denseHigh, csv, summary);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.reason);
    return reduceRealFlightLog(result.flight, conditions);
  };
  expect(measurement(realLayout)).toMatchObject({ apogeeM: 5976.68 * .3048, apogeeSource: 'summary' });
  const fallback = measurement(realLayout.replace('12:34:57', '12:44:57'));
  expect(fallback.apogeeSource).toBe('log');
  expect(Math.abs(fallback.apogeeM! - 304.8)).toBeLessThan(.6);
  expect(fallback.notes).toEqual([expect.stringContaining('different launch time')]);
});

it('pairs a fading boost whose peak speed precedes burnout by more than a second', () => {
  const high = [BLUE_RAVEN_HIGH_HEADER, ...Array.from({ length: 1201 }, (_, i) => {
    const t = (i - 200) / 200;
    return highRow(t, t < -.1 ? 1 : t < .65 ? 9 : t < 2.2 ? .25 : t < 3 ? -1 : 0);
  })].join('\n');
  const low = [BLUE_RAVEN_LOW_HEADER, ...Array.from({ length: 301 }, (_, i) => {
    const t = (i - 50) / 50;
    const rise = Math.min(.75, Math.max(0, t + .1));
    const tail = Math.max(0, Math.min(1.55, t - .65));
    const speed = 9.80665 * Math.max(0, 8 * rise - .75 * tail - 2 * Math.max(0, t - 2.2));
    const row = lowRow(t, .95 + .003 * (4.6 - Math.max(0, t)) ** 2, speed / .3048).split(',');
    row[35] = t >= 2.2 ? '1' : '0';
    return row.join(',');
  })].join('\n');
  expect(readBlueRaven(high, low)).toMatchObject({ ok: true });
});

it('retains a good pair and good metric values when optional summary rows are invalid', () => {
  expect(readBlueRaven(denseHigh, denseLow(), 'Rocket Name,x\nMax Altitude,30 m\nMax Velocity,bad m/s'
    + '\nTime to first burnout,1.3 milliseconds\nLaunch date,31-Feb-26\nVendor extension,17 z'))
    .toMatchObject({ ok: true, flight: { summary: { maxAltitudeM: 30 }, notes: [BLUE_RAVEN_SUMMARY_NOTE] } });
  expect(readBlueRaven(denseHigh, denseLow(), 'Rocket Name,x\nMax Velocity,16 m/s'))
    .toMatchObject({ ok: true, flight: { summary: { maxVelocityMs: 16 }, notes: [] } });
  expect(readBlueRaven(denseHigh, denseLow(), 'bad header')).toMatchObject({
    ok: true, flight: { notes: [BLUE_RAVEN_SUMMARY_NOTE] },
  });
});

it('drops duplicate or backwards samples without disturbing the pair', () => {
  const duplicate = denseHigh.split('\n').at(-1)!;
  expect(readBlueRaven(denseHigh + '\n' + duplicate + '\n' + duplicate, denseLow())).toMatchObject({
    ok: true, flight: { notes: ['High-rate: dropped 2 duplicate or backwards time steps.'] },
  });
});

it('checks boost and tilt even when the clocks agree', () => {
  expect(readBlueRaven(denseHigh, denseLow(.68, 1.13))).toMatchObject({ ok: false });
  const tilted = denseLow().split('\n').map((line, i) => {
    if (!i) return line;
    const row = line.split(',');
    if (Number(row[4]) > .8) row[21] = '10';
    return row.join(',');
  }).join('\n');
  expect(readBlueRaven(denseHigh, tilted)).toMatchObject({ ok: false, reason: expect.stringMatching(/tilt/) });
});

it.each([0, .04, -.04, .08, -.08, .25])('aligns the 250 ms sync phase only within 0.05 s (%s)', shift => {
  const stamp = (text: string, delta: number) => text.split('\n').map((line, i) => {
    if (!i) return line;
    const row = line.split(',');
    const ms = Math.round(Number(row[4]) * 1000);
    row[5] = String(((ms + 23) % 250 + 250) % 250);
    row[4] = (ms / 1000 + delta).toFixed(3);
    return row.join(',');
  }).join('\n');
  const result = readBlueRaven(stamp(denseHigh, 0), stamp(denseLow(), shift));
  if (Math.abs(shift) > .05) expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/out of step/) });
  else {
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.flight.low.timeS[0]).toBeCloseTo(-1, 8);
  }
});
