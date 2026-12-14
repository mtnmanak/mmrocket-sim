import { describe, expect, it } from 'vitest';
import { OrkRocket, type FlightResult, type FlightSeries, type FlightSummary } from '@online-openrocket/engine';
import { IMPERIAL_UNITS } from '../prefs/units.js';
import { flightDataCsv, seriesColumns } from './flightDataCsv.js';
import { isaPressurePa } from './atmosphere.js';

const summary: FlightSummary = {
  maxAltitude: 100, maxVelocity: 50, maxAcceleration: 100, maxMachNumber: 0.2,
  timeToApogee: 4, flightTime: 20, groundHitVelocity: 4, launchRodVelocity: 15,
  deploymentVelocity: 5, optimumDelay: 4,
};

/** 3-sample series: the friendly dozen + symbol extras + duplicate symbols. */
function fakeSeries(): FlightSeries {
  const s: FlightSeries = {
    time: [0, 0.05, 0.1],
    altitude: [0, 1, 3],
    velocity: [0, 10, 20],
    acceleration: [0, 100, 90],
    mass: [0.05, 0.049, 0.048],
    thrust: [0, 10, 9],
    drag: [0, 0.1, 0.2],
    mach: [0, 0.03, 0.06],
    stability: [1.3, 1.3, 1.4],
    cpLocation: [0.29, 0.29, 0.29],
    cgLocation: [0.26, 0.26, 0.26],
    aoa: [0, 0, 0],
  };
  // Wire duplicates of friendly arrays — must be SKIPPED.
  s['t'] = [0, 0.05, 0.1];
  s['h'] = [0, 1, 3];
  s['Vt'] = [0, 10, 20];
  // Real extras (one with a null = kernel NaN), plus an unknown future symbol.
  s['Vz'] = [0, 9.8, 19.5];
  s['dΦ'] = [0, null, 0.2];
  s['ρ'] = [1.225, 1.225, 1.224];
  s['zz'] = [1, 2, 3];
  return s;
}

describe('seriesColumns', () => {
  it('N052 exports raw signed corrective moment and slope in fixed SI units', () => {
    const series = { ...fakeSeries(), 'CNα': [null, 3, 2], Ccm: [0, 0.4, -0.1] };
    const before = structuredClone(series);
    const columns = seriesColumns(series, '', IMPERIAL_UNITS);
    expect(columns.find(c => c.header === 'CNα — Normal force slope (/rad)')!.values).toEqual([null, 3, 2]);
    expect(columns.find(c => c.header === 'Ccm — Corrective moment coefficient (N·m/rad)')!.values).toEqual([0, 0.4, -0.1]);
    expect(series).toEqual(before);
  });
  it('N032 separates AGL and ASL altitude from horizontal columns without changing SI samples', () => {
    const input = { ...fakeSeries(), ha: [304.8, 609.6, null], Px: [1000, 2000, null], Py: [1000, 2000, null], Pl: [1000, 2000, null] };
    const before = structuredClone(input);
    const columns = seriesColumns(input, '', { ...IMPERIAL_UNITS, altitude: 'ft', distance: 'km' });
    const column = (name: string) => columns.find(c => c.header.startsWith(name))!;
    expect(column('Altitude').header).toBe('Altitude (ft)');
    expect(column('Altitude').values[1]).toBeCloseTo(1 / 0.3048, 12); // conversion arithmetic only
    expect(column('ha').header).toContain('(ft)');
    expect(column('ha').values).toEqual([1000, 2000, null]);
    for (const key of ['Px', 'Py', 'Pl']) {
      expect(column(key).header).toContain('(km)');
      expect(column(key).values).toEqual([1, 2, null]);
    }
    expect(input).toEqual(before);
    expect(seriesColumns(input).find(c => c.header === 'Altitude (m)')!.values).toEqual(input.altitude);
  });
  it('labels recorded active aerodynamic length and converts it with rocket dimensions', () => {
    const input = { ...fakeSeries(), activeLength: [0.49, 0.37, null] };
    const before = structuredClone(input);
    const col = seriesColumns(input, '', IMPERIAL_UNITS).find(c => c.header === 'Active aerodynamic length (in)');
    expect(col).toBeDefined();
    expect(col!.values[0]).toBeCloseTo(0.49 / 0.0254, 12);
    expect(col!.values[1]).toBeCloseTo(0.37 / 0.0254, 12);
    expect(col!.values[2]).toBeNull();
    expect(input).toEqual(before);
  });
  it('keeps the friendly dozen (time first) plus non-duplicate extras', () => {
    const cols = seriesColumns(fakeSeries());
    // 12 friendly + Vz, dΦ, ρ, zz — the t/h/Vt duplicates are dropped.
    expect(cols.length).toBe(16);
    expect(cols[0]!.header).toBe('Time (s)');
    const headers = cols.map((c) => c.header);
    expect(headers).toContain('Vz — Vertical velocity (m/s)');
    expect(headers).toContain('dΦ — Roll rate (rad/s)');
    expect(headers).toContain('ρ — Air density (kg/m³)');
    // Unknown symbol still exports, header = symbol alone.
    expect(headers).toContain('zz');
    expect(headers.filter((h) => h === 'Time (s)' || h === 't')).toEqual(['Time (s)']);
  });

  it('tolerates an old-engine series with no symbol keys at all', () => {
    const s = fakeSeries();
    for (const k of ['t', 'h', 'Vt', 'Vz', 'dΦ', 'ρ', 'zz']) delete s[k];
    expect(seriesColumns(s).length).toBe(12);
  });
});

describe('flightDataCsv', () => {
  it('S7c-b1 exports kernel Θ as elevation for vertical and level rod orientations', () => {
    const rocket = OrkRocket.buildTree({ components: [
      { type: 'bodytube', length: 0.4, outerRadius: 0.012, thickness: 0.001, children: [
        { type: 'innertube', id: 'mount', length: 0.1, outerRadius: 0.01, thickness: 0.001, motorMount: true },
      ] },
    ] });
    rocket.setMotorById('mount', { designation: 'Fixture', diameter: 0.018, length: 0.07, cgX: 0.035,
      times: [0, 0.1, 1], thrusts: [0, 12, 0], masses: [0.024, 0.023, 0.012], ejectionDelay: Infinity });
    for (const [launchRodAngle, expected] of [[0, 90], [Math.PI / 2, 0]] as const) {
      const flight = rocket.simulate({ launchRodAngle, launchRodLength: 1, windAverage: 0,
        windStdDeviation: 0, randomSeed: 42, maxTime: 0.2, series: 'full' });
      const [head, row] = flightDataCsv(flight, IMPERIAL_UNITS).split('\n');
      const i = head!.split(',').indexOf('Θ — Elevation above horizon (°)');
      expect(i).toBeGreaterThanOrEqual(0);
      expect(row!.split(',')[i]).not.toBe('');
      expect(Number(row!.split(',')[i])).toBeCloseTo(expected, 6);
    }
  });

  it('S7c-b6 distinguishes repeated stage names and preserves an existing suffixed name', () => {
    const result: FlightResult = { summary, events: [], series: fakeSeries(), branches:
      ['Sustainer', 'Booster', 'Booster', 'Booster_2'].map((name, i) => ({
        name, events: [], series: { ...fakeSeries(), altitude: [i, 1, 2] },
      })) };
    const [head, row] = flightDataCsv(result).split('\n').map(line => line.split(','));
    expect(head!.filter(h => h.endsWith('Time (s)'))).toEqual([
      'Time (s)', 'Booster — Time (s)', 'Booster_3 — Time (s)', 'Booster_2 — Time (s)',
    ]);
    expect(row![head!.indexOf('Booster_3 — Altitude (m)')]).toBe('2');
  });
  it('header count matches every data row; null becomes an empty cell', () => {
    const csv = flightDataCsv({ summary, events: [], series: fakeSeries() });
    const lines = csv.split('\n');
    expect(lines.length).toBe(1 + 3); // header + 3 samples
    const headerCount = lines[0]!.split(',').length;
    expect(headerCount).toBe(16);
    for (const line of lines.slice(1)) {
      expect(line.split(',').length).toBe(headerCount);
    }
    // dΦ sample 1 is null (kernel NaN) → empty cell, not "null"/"NaN".
    expect(lines[2]!).not.toContain('null');
    expect(lines[2]!).not.toContain('NaN');
    const dPhiIdx = lines[0]!.split(',').findIndex((h) => h.startsWith('dΦ'));
    expect(lines[2]!.split(',')[dPhiIdx]).toBe('');
  });

  it('appends booster branches as name-prefixed column groups with their own time', () => {
    const boosterSeries = fakeSeries();
    boosterSeries.time = [0, 0.05, 0.1, 0.15]; // longer than the sustainer
    boosterSeries.altitude = [0, 1, 2, 1];
    const result: FlightResult = {
      summary,
      events: [],
      series: fakeSeries(),
      branches: [
        { name: 'Sustainer', events: [], series: fakeSeries() }, // branch 0 = top-level, skipped
        { name: 'Booster', events: [], series: boosterSeries },
      ],
    };
    const csv = flightDataCsv(result);
    const lines = csv.split('\n');
    const headers = lines[0]!.split(',');
    // Sustainer columns unprefixed, booster group prefixed, own time column.
    expect(headers[0]).toBe('Time (s)');
    expect(headers).toContain('Booster — Time (s)');
    expect(headers).toContain('Booster — Altitude (m)');
    expect(headers.filter((h) => h.startsWith('Booster — ')).length).toBe(16);
    // Rows run to the LONGEST branch; the shorter sustainer trails empty.
    expect(lines.length).toBe(1 + 4);
    const last = lines[4]!.split(',');
    expect(last[0]).toBe(''); // sustainer has no 4th sample
    expect(last[headers.indexOf('Booster — Time (s)')]).toBe('0.15');
  });
});

describe('unit-preference export', () => {
  it('exports angular natural frequency in rad/s under SI and imperial selections', () => {
    // Mutations: missing omega-n metadata, Hz labeling/conversion, null coerced to zero.
    const series = fakeSeries();
    series['\u03c9n'] = [0, 4 * Math.PI / 10, null];
    const result: FlightResult = { summary, events: [], series };
    for (const units of [undefined, IMPERIAL_UNITS]) {
      const csv = flightDataCsv(result, units).split('\n');
      // Symbol extras retain the exporter's existing symbol-prefixed header convention.
      const header = '\u03c9n — Pitch natural frequency (rad/s)';
      const index = csv[0]!.split(',').indexOf(header);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(csv[1]!.split(',')[index]).toBe('0');
      expect(Number(csv[2]!.split(',')[index])).toBeCloseTo(4 * Math.PI / 10, 12);
      expect(csv[3]!.split(',')[index]).toBe('');
      expect(seriesColumns(series, '', units).find((column) => column.header === header)!.values)
        .toEqual(series['\u03c9n']);
    }
  });

  it('converts headers and values to the selection; force and roll rate stay SI', () => {
    const s = fakeSeries();
    s['T'] = [288.15, 287, 286];
    const cols = seriesColumns(s, '', IMPERIAL_UNITS);
    const byHeader = new Map(cols.map((c) => [c.header, c]));
    const alt = byHeader.get('Altitude (ft)');
    expect(alt).toBeDefined();
    expect(alt!.values[1]).toBeCloseTo(1 / 0.3048, 10); // 1 m
    expect(alt!.values[2]).toBeCloseTo(3 / 0.3048, 10); // 3 m
    // K → °F goes through the offset, not a bare scale: 288.15 K = 59 °F.
    expect(byHeader.get('T — Air temperature (°F)')!.values[0]).toBeCloseTo(59, 6);
    // No FORCE preference group — desktop's imperial force default is N.
    expect(byHeader.get('Thrust (N)')!.values).toEqual(s.thrust);
    // Roll rate has no preference group either: stays rad/s, null passes through.
    expect(byHeader.get('dΦ — Roll rate (rad/s)')!.values).toEqual(s['dΦ']);
    // Angles convert rad → °.
    expect(byHeader.get('Angle of attack (°)')).toBeDefined();
  });

  it('keeps column order identical with and without a selection', () => {
    const strip = (h: string) => h.replace(/ \([^)]*\)$/, '');
    const si = seriesColumns(fakeSeries()).map((c) => strip(c.header));
    const imp = seriesColumns(fakeSeries(), '', IMPERIAL_UNITS).map((c) => strip(c.header));
    expect(imp).toEqual(si);
  });

  it('booster-prefixed headers carry the selected unit symbols', () => {
    const result: FlightResult = {
      summary,
      events: [],
      series: fakeSeries(),
      branches: [
        { name: 'Sustainer', events: [], series: fakeSeries() },
        { name: 'Booster', events: [], series: fakeSeries() },
      ],
    };
    const headers = flightDataCsv(result, IMPERIAL_UNITS).split('\n')[0]!.split(',');
    expect(headers).toContain('Booster — Altitude (ft)');
    expect(headers).toContain('Booster — Vz — Vertical velocity (ft/s)');
  });

  it('without a selection the output is the SI export, byte for byte', () => {
    const s: FlightSeries = {
      time: [0, 0.05], altitude: [0, 1], velocity: [0, 10], acceleration: [0, 100],
      mass: [0.05, 0.049], thrust: [0, 10], drag: [0, 0.1], mach: [0, 0.03],
      stability: [1.3, 1.3], cpLocation: [0.29, 0.29], cgLocation: [0.26, 0.26], aoa: [0, 0],
    };
    s['T'] = [288.15, 287.5];
    const csv = flightDataCsv({ summary, events: [], series: s });
    expect(csv).toBe(
      'Time (s),Altitude (m),Velocity (m/s),Acceleration (m/s²),Mass (kg),Thrust (N),'
      + 'Drag force (N),Mach number,Stability margin (cal),CP location (m),CG location (m),'
      + 'Angle of attack (rad),T — Air temperature (K)\n'
      + '0,0,0,0,0.05,0,0,0,1.3,0.29,0.26,0,288.15\n'
      + '0.05,1,10,100,0.049,10,0.1,0.03,1.3,0.29,0.26,0,287.5',
    );
  });
});

describe('flightDataCsv — spreadsheet safety', () => {
  it('S7c-b6 distinguishes stage names that collide after formula protection and CSV decoding', () => {
    const result: FlightResult = { summary, events: [], series: fakeSeries(), branches:
      ['Sustainer', '=Booster', "'=Booster", "'=Booster_2"].map((name, i) => ({
        name, events: [], series: { ...fakeSeries(), altitude: [i, 1, 2] },
      })) };
    const [header, firstRow] = flightDataCsv(result).split('\n');
    // These names contain no commas, quotes or line breaks. Decode the field
    // delimiters while retaining the formula guard as part of the cell text.
    const headers = header!.split(',').map(field => field.replace(/^"(.*)"$/, '$1'));
    expect(headers.filter(h => h.endsWith('Time (s)'))).toEqual([
      'Time (s)', "'=Booster — Time (s)", "'=Booster_3 — Time (s)", "'=Booster_2 — Time (s)",
    ]);
    expect(firstRow!.split(',')[headers.indexOf("'=Booster_3 — Altitude (m)")]).toBe('2');
    expect(header).toContain(`"'=Booster — Time (s)"`);
  });

  it('neutralises a formula-shaped booster stage name in the column headers', () => {
    // The only attacker-supplied text in this export: a booster branch's name
    // is the stage's name, straight off an imported .ork/.rkt/.CDX1. Every
    // data cell is String(finite number), so the header is the whole surface.
    const result: FlightResult = {
      summary,
      events: [],
      series: fakeSeries(),
      branches: [
        { name: 'Sustainer', events: [], series: fakeSeries() },
        { name: "=cmd|'/c calc.exe'!A1", events: [], series: fakeSeries() },
      ],
    };
    const headers = flightDataCsv(result).split('\n')[0]!;
    expect(headers).toContain('"\'=cmd|\'/c calc.exe\'!A1 — Time (s)"');
    // The bare, evaluable form must not appear anywhere in the header row.
    expect(headers).not.toContain(",=cmd|'/c calc.exe'!A1");
  });
});

it('appends pressure altitude after all existing branch columns and shares the pad zero', () => {
  const main = { ...fakeSeries(), P: [1500, 1520, 1530].map(height => isaPressurePa(height)) };
  const booster = { ...fakeSeries(), altitude: [40, 55, 57],
    P: [1535, 1540, 1550].map(height => isaPressurePa(height)) };
  const result = { summary, series: main, events: [], branches: [
    { name: 'Sustainer', series: main, events: [] },
    { name: 'Booster', series: booster, events: [] },
  ] };
  const [header, first, second] = flightDataCsv(result, IMPERIAL_UNITS).split('\n').map(line => line.split(','));
  expect(header?.slice(-3)).toEqual(['Booster — P — Air pressure (mbar)', 'A barometric altimeter would read (ft)',
    'Booster — A barometric altimeter would read (ft)']);
  expect(Number(first?.at(-2))).toBe(0);
  expect(Number(first?.at(-1))).toBeCloseTo(35 / 0.3048, 6);
  expect(Number(second?.at(-2))).toBeCloseTo(20 / 0.3048, 6);
});
