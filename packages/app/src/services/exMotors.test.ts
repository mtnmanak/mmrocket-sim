// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EXIT_MAX_FRACTION_OF_CASE, EXIT_MIN_FRACTION_OF_CASE, addExMotors, exToDbEntry, exitDiameterFromRse,
  getExMotor, impulseClassOf, loadExMotorExportLibrary, loadExMotors, parseEng, parseRse, requireListedExMotor, restoreExMotors, exToMotorSpec, validExMotor, validImportedExMotor, type ExMotor,
} from './exMotors.js';
import { defaultDelay, delayOptions, fetchMotorSpec, fileImpulseNs } from './thrustcurve.js';
import { MAX_STATED_MASS_KG } from '../tree/schema.js';

const ENG = `; AeroTech K550W
; converted from TMT test stand data
K550W 54 410 0 0.919744 1.48736 AT
   0.065 604.264
   0.196 642.625
   1.86 682.197
   3.28 563.626
   3.38 449.371
   3.4 0.0
`;

it('round 2 #11 reads a previously saved design-file motor as an ordinary library motor', () => {
  const own = { ...parseEng(ENG)[0]!, origin: 'design-file' };
  const key = 'online-openrocket.ex-motors.v1';
  localStorage.setItem(key, JSON.stringify([own]));
  try {
    expect(getExMotor(own.motorId)).not.toHaveProperty('origin');
    expect(loadExMotorExportLibrary()[0]).not.toHaveProperty('origin');
  } finally {
    localStorage.removeItem(key);
  }
});

it('Dec21:S3a-2 accepts a re-imported EX motor with a new timestamp and rejects a changed exit', () => {
  const listed = { ...parseEng(ENG)[0]!, source: 'rse' as const, exitDiameterM: 0.02, addedAt: 1 };
  const reimported = { ...listed, addedAt: 2 };
  expect(requireListedExMotor(listed.designation, listed, reimported)).toBe(reimported);
  expect(() => requireListedExMotor(listed.designation, listed, { ...reimported, exitDiameterM: 0.021 }))
    .toThrow('changed after it was listed');
  expect(() => requireListedExMotor(listed.designation, listed, { ...reimported, source: 'snapshot' }))
    .toThrow('changed after it was listed');
});

it('J4 r3 does not call different slug-colliding names duplicates in one selection', () => {
  const motors = ['X+1', 'X-1'].map(name => parseEng(`${name} 29 100 5 0.05 0.1 Home\n0 0\n0.5 40\n1 0`)[0]!);
  expect(addExMotors(motors).duplicates).toEqual([]);
  expect(loadExMotors().map(m => m.designation)).toEqual(['X+1', 'X-1']);
});

it('J4 S1c-1 retains different raw identities across separate slug-colliding imports', () => {
  localStorage.clear();
  const one = parseEng('X+1 29 100 5 0.05 0.1 Home\n0 0\n0.5 20\n1 0')[0]!;
  const two = parseEng('X-1 29 100 5 0.05 0.1 Home\n0 0\n0.5 40\n1 0')[0]!;
  addExMotors([one]);
  expect(addExMotors([two]).replaced).toEqual([]);
  const motors = loadExMotors();
  expect(motors.map(m => m.designation).sort()).toEqual(['X+1', 'X-1']);
  expect(new Set(motors.map(m => m.motorId)).size).toBe(2);
  expect(addExMotors([two]).replaced).toEqual(['X-1']);
  expect(loadExMotors()).toHaveLength(2);
  localStorage.clear();
});

const ENG_MULTI = `; two little motors
A8 18 70 3-5-7 0.00312 0.01624 Estes
0.05 8.2
0.3 3.5
0.7 0.0
; next
B6 18 70 0-4-6 0.00624 0.01935 Estes
0.05 11.0
0.8 4.0
1.1 0.0
`;

describe('ENG-NOMAKER-1 makerless RASP headers', () => {
  it.each(['P', 'p', '0-4-6', '3.5-7-P'])('imports a six-field OpenMotor header with delays %s', delays => {
    const text = `J510Expanded 38.100076 584.000508 ${delays} 0.675628 0.750628 \n0 0\n0.5 10\n1 0\n`;
    const notes: string[] = [];
    const [motor] = parseEng(text, notes);
    expect(motor).toMatchObject({
      motorId: 'ex:ex-j510expanded', designation: 'J510Expanded', realManufacturer: 'EX',
      diameter: 38.100076, length: 584.000508, source: 'eng', delays: delays.replaceAll('-', ','),
    });
    expect(exToDbEntry(motor!).manufacturerAbbrev).toBe('EX');
    expect(notes).toEqual([]);
  });

  it('starts another block after a standard header and continues to a later motor', () => {
    const text = ENG + 'X99 18 70 P 0.01 0.02\n0.1 12\n1 0\n' + ENG_MULTI;
    expect(parseEng(text).map(m => m.designation)).toEqual(['K550W', 'X99', 'A8', 'B6']);
  });

  it.each(['This folder stores my motor files', 'Name 18 70 delay 0.01 0.02',
    'Name 18 70 5-unknown 0.01 0.02', 'Name 18 70 P low 0.02',
    'Name 18 70 P 0.01 high', 'Name wide 70 P 0.01 0.02', 'Name 18 long P 0.01 0.02', 'Name 18 70 - 0.01 0.02',
    '0.5 18 70 4 0.01 0.02', '0.1 12'])('continues to refuse %s as the first header', line => {
    expect(() => parseEng(line + '\n0.1 12\n1 0\n')).toThrow(/^Not a RASP header line/);
  });

  it('keeps a row of six numbers inside a motor a bad data line, not another motor', () => {
    expect(() => parseEng('X99 18 70 P 0.01 0.02 Test\n0.1 12\n0.5 18 70 4 0.01 0.02\n1 0\n')).toThrow(/^Bad data line/);
  });
});

const RSE = `<engine-database>
 <engine-list>
  <engine mfg="EX Labs" code="M1234-EX" Type="single-use" dia="75" len="620"
    initWt="4200" propWt="2400" delays="10,14,18" auto-calc-mass="0" auto-calc-cg="0">
   <comments>test motor</comments>
   <data>
     <eng-data t="0" f="0" m="4200" cg="310"/>
     <eng-data t="0.1" f="1400" m="4100" cg="310"/>
     <eng-data t="2.0" f="1300" m="2500" cg="310"/>
     <eng-data t="2.4" f="0" m="1800" cg="310"/>
   </data>
  </engine>
 </engine-list>
</engine-database>`;

describe('W4L post-cap: a file is RASP only once a header parses', () => {
  it('refuses a prose README with one header error, as before', () => {
    const prose = Array.from({ length: 50 }, (_, i) => `This folder holds my motor files and line ${i} says more about them`).join('\n');
    expect(() => parseEng(prose)).toThrow(/^Not a RASP header line: “This folder holds my motor files/);
  });
  it('still skips a malformed header after a valid motor', () => {
    const notes: string[] = [];
    const text = ['A8 18 70 3-5 0.0033 0.0164 Estes', '0.1 5', '0.5 0', 'B4 18 bad P 0.1 0.2 Maker', '0.1 4', '0.4 0'].join('\n');
    expect(parseEng(text, notes).map(m => m.designation)).toEqual(['A8']);
    expect(notes.join(' ')).toMatch(/skipped 1 motor/);
  });
});

describe('R10 accepted mass residue round trips', () => {
  afterEach(() => localStorage.clear());

  it.each(['eng', 'rse', 'rse-auto'])('normalizes %s header masses before library admission and conversion', format => {
    const notes: string[] = [];
    const parsed = format === 'eng'
      ? parseEng('R10 29 100 P 0.1000000000000001 0.1 Home\n0 0\n0.5 10\n1 0\n', notes)
      : parseRse('<engine-database><engine code="R10" mfg="Home" dia="29" len="100"'
        + ' initWt="100" propWt="100.0000000000001" auto-calc-mass="' + (format === 'rse' ? '0' : '1') + '"><data>'
        + '<eng-data t="0" f="0" m="100.0000000000001"/>'
        + '<eng-data t="0.5" f="10" m="50"/><eng-data t="1" f="0" m="0"/>'
        + '</data></engine></engine-database>', notes);
    expect(parsed).toHaveLength(1);
    const importedSpec = exToMotorSpec(parsed[0]!, Infinity);
    expect(importedSpec.masses.every(m => m >= 0)).toBe(true);
    const write = addExMotors(parsed);
    expect(write.stored).toBe(true);
    const reloaded = loadExMotors();
    expect(reloaded).toHaveLength(1);
    expect(reloaded).toEqual(parsed);
    const motor = reloaded[0]!;
    expect(validExMotor(motor)).toBe(true);
    expect(motor.propWeightG).toBe(motor.totalWeightG);
    expect(notes).toEqual([]);
    const spec = exToMotorSpec(motor, Infinity);
    expect(spec.masses.at(-1)).toBe(0);
    expect(spec.masses.every(m => m >= 0)).toBe(true);
  });
});

describe('storage hardening: EX motors', () => {
  it.each(['{broken', '{}', ''])('S1c-12 reports unreadable library bytes without replacing them (%j)', raw => {
    const key = 'online-openrocket.ex-motors.v1';
    localStorage.clear();
    localStorage.setItem(key, raw);
    try {
      const notes: string[] = [];
      expect(loadExMotors(notes)).toEqual([]);
      expect(notes.join(' ')).toMatch(/motor library could not be read/i);
      expect(localStorage.getItem(key)).toBe(raw);
      expect(localStorage.length).toBe(1);
    } finally { localStorage.clear(); }
    const notes: string[] = [];
    expect(loadExMotors(notes)).toEqual([]);
    expect(notes).toEqual([]);
  });
  afterEach(() => { localStorage.clear(); });
  it('keeps usable motors beside malformed entries and samples', () => {
    const good = parseEng(ENG)[0]!;
    const bad = [null, 1, [], {}, { ...good, motorId: 1 }, { ...good, designation: {} },
      { ...good, samples: undefined }, { ...good, samples: [null] },
      { ...good, samples: [{ time: '0', thrust: 1 }] },
      { ...good, samples: [{ time: 0, thrust: Infinity }] }];
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([...bad, good]));
    const loaded = loadExMotors();
    expect(loaded).toEqual([good]);
    expect(loaded.map(exToDbEntry)[0]?.designation).toBe(good.designation);
  });
  it.each(['{}', 'null', '"motors"'])('ignores non-array libraries (%s)', (raw) => {
    localStorage.setItem('online-openrocket.ex-motors.v1', raw);
    expect(loadExMotors()).toEqual([]);
  });
});

describe('B5b EX motor regressions', () => {
  afterEach(() => localStorage.clear());
  const xml = (masses: number[], times = [0, 0.5, 1], auto = '0') =>
    `<engine-database><engine-list><engine code="B5B" mfg="Home" dia="29" len="100"
      initWt="100" propWt="50" auto-calc-mass="${auto}"><data>`
    + times.map((t, i) => `<eng-data t="${t}" f="${i === times.length - 1 ? 0 : 10}" m="${masses[i]}"/>`).join('')
    + '</data></engine></engine-list></engine-database>';

  it('S1c-4 skips non-positive RASP dimensions and retains valid siblings', () => {
    for (const dims of ['0 100', '29 0', '-29 100', '29 -100']) {
      const bad = `BAD ${dims} P 0.01 0.02 Home\n0 0\n0.5 10\n1 0\n`;
      const notes: string[] = [];
      expect(parseEng(bad + ENG, notes).map((m) => m.designation)).toEqual(['K550W']);
      expect(notes.join(' ')).toContain('BAD: diameter/length missing or not a positive number');
      expect(() => parseEng(bad)).toThrow(/diameter\/length/);
    }
  });

  it('S1c-5 rejects later masses outside the stated case and loaded mass bounds', () => {
    for (const masses of [[100, 75, 1], [100, 110, 50], [50, 60, 0]]) {
      const notes: string[] = [];
      expect(parseRse(xml(masses), notes)[0]!.sampleMassesKg).toBeUndefined();
      expect(notes.join(' ')).toMatch(/B5B: .*contradicting.*in proportion to impulse/);
    }
    // The stated 1% rounding tolerance still accepts a rounded case mass.
    expect(parseRse(xml([100, 75, 49.6]))[0]!.sampleMassesKg).toEqual([0.1, 0.075, 0.0496]);
  });

  it.each([9.9, 9.8505])('keeps total masses at a rounded dry-case boundary (%s g)', (last) => {
    const notes: string[] = [];
    const m = parseRse(xml([100, 95, last]).replace('propWt="50"', 'propWt="90.1"'), notes)[0]!;
    [0.1, 0.095, last / 1000].forEach((mass, i) => expect(m.sampleMassesKg?.[i]).toBeCloseTo(mass, 12));
    expect(notes).toEqual([]);
  });

  it('formats the dry-case boundary without subtraction noise when rejecting masses', () => {
    const notes: string[] = [];
    expect(parseRse(xml([100, 95, 1]).replace('propWt="50"', 'propWt="90.1"'), notes)[0]!.sampleMassesKg).toBeUndefined();
    expect(notes.join(' ')).toContain('9.9 g (0.349 oz)–100 g (3.53 oz)');
    expect(notes.join(' ')).not.toContain('9.900000000000006');
  });

  it('S1c-6 lists the same impulse and class that a repaired late-start curve flies', async () => {
    for (const auto of ['0', '1']) {
      for (const times of [[1, 2], [2, 1, 3]]) {
        // Each curve is an independent fixture, with its own library import.
        localStorage.clear();
        const [m] = parseRse(xml(times.map((_, i) => 100 - i * 25), times, auto));
        addExMotors([m!]);
        const row = exToDbEntry(m!);
        const spec = await fetchMotorSpec(row, 0);
        const impulse = fileImpulseNs({ samples: spec.times.map((time, i) => ({ time, thrust: spec.thrusts[i]! })) });
        expect(row.totImpulseNs).toBeCloseTo(impulse, 12);
        expect(row.impulseClass).toBe(impulseClassOf(impulse));
        expect(row.avgThrustN).toBeCloseTo(impulse / spec.times.at(-1)!, 12);
        if (times.length === 2) expect(row.impulseClass).toBe('C');
      }
    }
  });
});

describe('parseEng (RASP)', () => {
  it('parses a single motor with header metadata', () => {
    const [m] = parseEng(ENG);
    expect(m!.designation).toBe('K550W');
    expect(m!.realManufacturer).toBe('AT');
    expect(m!.diameter).toBe(54);
    expect(m!.length).toBe(410);
    expect(m!.totalWeightG).toBeCloseTo(1487.36);
    expect(m!.propWeightG).toBeCloseTo(919.744);
    expect(m!.delays).toBe('0');
    // Leading 0,0 point is added.
    expect(m!.samples[0]).toEqual({ time: 0, thrust: 0 });
    expect(m!.samples[m!.samples.length - 1]!.thrust).toBe(0);
  });

  it('parses multiple motors from one file and dash delays', () => {
    const motors = parseEng(ENG_MULTI);
    expect(motors.map((m) => m.designation)).toEqual(['A8', 'B6']);
    expect(motors[0]!.delays).toBe('3,5,7');
  });

  it('rejects garbage', () => {
    expect(() => parseEng('hello world')).toThrow(/RASP header/);
  });

  it('S13a-14-4 accepts numeric motor designations with ordinary delay fields', () => {
    for (const delay of ['0', 'P']) {
      const motor = parseEng(ENG + `\n0.25 29 100 ${delay} 0.05 0.1 Maker\n0 0\n1 20\n2 0`).at(-1);
      expect(motor?.designation).toBe('0.25');
      expect(motor?.delays).toBe(delay);
    }
  });

  const later = 'Later 29 100 P 0.05 0.1 Maker\n0 0\n1 20\n2 0';

  it('S13a-14-4 keeps an unfamiliar delay field without prescribing a delay', () => {
    const notes: string[] = [];
    const motors = parseEng(`${ENG}\n0.25 29 100 S,M,L 0.05 0.1 Maker\n0 0\n1 20\n2 0\n${later}`, notes);
    expect(motors.map(motor => motor.designation)).toEqual(['K550W', '0.25', 'Later']);
    expect(delayOptions(exToDbEntry(motors[1]!))).toEqual([]);
    expect(notes).toEqual([]);
  });

  it.each([
    ['0.25 12.5 0 0, 0.1 0.2 Maker', /0\.25: diameter\/length/],
    ['0.25 12.5 bad P 0.1 0.2 Maker', /0\.25: diameter\/length/],
    ['0.25 12.5 0 0- 0.1 0.2 Maker', /0\.25: diameter\/length/],
    ['0.25 12.5 0 0 0.1 0.2 Maker', /0\.25: diameter\/length/],
    ['0.25 12.5 1 0 bad 0.2 Maker', /mass must be numbers in “0\.25/],
    ['0.25 29 0 P 0.05 0.1 Maker', /0\.25: diameter\/length/],
  ])('S13a-14-4 skips only the malformed header block (%s)', (header, reason) => {
    const notes: string[] = [];
    const motors = parseEng(`${ENG}\n${header}\nbroken sample\n${later}`, notes);
    expect(motors.map(motor => motor.designation)).toEqual(['K550W', 'Later']);
    expect(notes).toEqual([expect.stringMatching(reason)]);
  });

  it('sorts the data by time before determining the final sample', () => {
    const [m] = parseEng('OOO 18 70 0 0.01 0.02 Test\n1.0 5\n1.5 0\n1.2 0\n');
    expect(m!.samples.map(p => p.time)).toEqual([0, 1.0, 1.2, 1.5]);
  });

  it('a file already in time order reads exactly as before, and its shuffle reads the same', () => {
    const [inOrder] = parseEng(ENG);
    expect(inOrder!.samples).toEqual([{ time: 0, thrust: 0 }, { time: 0.065, thrust: 604.264 },
      { time: 0.196, thrust: 642.625 }, { time: 1.86, thrust: 682.197 }, { time: 3.28, thrust: 563.626 },
      { time: 3.38, thrust: 449.371 }, { time: 3.4, thrust: 0 }]);
    const lines = ENG.split('\n');
    const data = lines.slice(3, 9);
    const shuffled = [...lines.slice(0, 3), data[3], data[0], data[5], data[1], data[4], data[2], ''].join('\n');
    const [again] = parseEng(shuffled);
    expect({ ...again!, addedAt: 0 }).toEqual({ ...inOrder!, addedAt: 0 });
  });
});

describe('parseRse (RockSim)', () => {
  it('S1c-b5 classifies masses by the first retained point in time order', () => {
    const xml = '<engine code="Mass" dia="29" len="120" initWt="100" propWt="50" auto-calc-mass="0"><data>'
      + '<eng-data t="1" f="20" m="35"/><eng-data t="0" f="0" m="50"/><eng-data t="2" f="0" m="0"/></data></engine>';
    const notes: string[] = [];
    const spec = exToMotorSpec(parseRse(xml, notes)[0]!, 5);
    expect(spec.times).toEqual([0, 1, 2]);
    expect(spec.masses[1]).toBeCloseTo(0.085, 12);
    expect(notes).toEqual([]);
  });

  it.each(['', ' m="-1"', ' m="999"', ' m="1e25"'])('W2-o ignores a discarded duplicate mass (%s)', duplicateMass => {
    const xml = '<engine code="Mass" dia="29" len="120" initWt="100" propWt="50" auto-calc-mass="0"><data>'
      + '<eng-data t="1" f="12" m="25"/><eng-data t="0" f="0" m="50"/>'
      + '<eng-data t="1.5" f="22" m="10"/><eng-data t="2" f="0" m="0"/>'
      + `<eng-data t="2" f="0"${duplicateMass}/></data></engine>`;
    const notes: string[] = [];
    const motor = parseRse(xml, notes)[0]!;
    expect(validImportedExMotor(motor)).toBe(true);
    const spec = exToMotorSpec(motor, 5);
    expect(spec.times).toEqual([0, 1, 1.5, 2]);
    expect(spec.masses[1]).toBeCloseTo(0.075, 12);
    expect(spec.curveRepairs).toContain('dropped 1 duplicate data point');
    expect(notes).toEqual([]);
    parseRse(xml.replace(' m="25"', ''), notes);
    expect(notes[0]).toContain('point 1 of 5 has no m');
  });

  it('W2-o stores an in-bounds placeholder for a discarded duplicate within the mass tolerance', () => {
    localStorage.clear();
    const loadedG = MAX_STATED_MASS_KG * 1000;
    const xml = `<engine code="Ceiling" dia="29" len="120" initWt="${loadedG}" propWt="${loadedG}" auto-calc-mass="0"><data>`
      + `<eng-data t="0" f="0" m="${loadedG}"/><eng-data t="1" f="20" m="${loadedG / 2}"/>`
      + `<eng-data t="2" f="0" m="0"/><eng-data t="2" f="0" m="${loadedG * 1.005}"/></data></engine>`;
    const notes: string[] = [];
    const [motor] = parseRse(xml, notes);
    const valid = validImportedExMotor(motor);
    expect(addExMotors([motor!]).imported).toEqual(['Ceiling']);
    expect(valid).toBe(true);
    expect(motor!.sampleMassesKg?.at(-1)).toBe(MAX_STATED_MASS_KG);
    expect(notes).toEqual([]);
    localStorage.clear();
  });

  it('W2-o restores an older embedded definition using the ID of the matching import', () => {
    localStorage.clear();
    const [motor] = parseRse('<engine code="Mass" dia="29" len="120" initWt="100" propWt="50" auto-calc-mass="0"><data>'
      + '<eng-data t="0" f="0" m="50"/><eng-data t="1" f="20" m="25"/>'
      + '<eng-data t="2" f="0" m="0"/><eng-data t="2" f="0" m="0"/></data></engine>');
    const [start, middle, end] = motor!.sampleMassesKg!;
    const old = { ...motor!, sampleMassesKg: [start!, middle!, end!, end!] };
    const distinct = { ...old, sampleMassesKg: [start!, 0.08, end!, end!] };
    expect(old.sampleMassesKg.at(-1)).not.toBe(motor!.sampleMassesKg?.at(-1));
    addExMotors([motor!, distinct]);
    const notes: string[] = [];
    expect(restoreExMotors([old], notes).get(old.motorId)).toBe(motor!.motorId);
    expect(loadExMotors()).toHaveLength(2);
    expect(notes).toEqual([]);
    localStorage.clear();
  });

  it.each(['0', '1'])('S1c-b7 flies constant manual CG with auto-calc-mass=%s', autoMass => {
    const xml = RSE.replace('auto-calc-mass="0"', `auto-calc-mass="${autoMass}"`).replaceAll('cg="310"', 'cg="155"');
    localStorage.clear();
    try {
      const [motor] = parseRse(xml);
      addExMotors([motor!]);
      const reloaded = getExMotor(motor!.motorId)!;
      expect(exToMotorSpec(reloaded, 5).cgX).toBeCloseTo(0.155, 12);
    } finally { localStorage.clear(); }
  });

  it('S1c-b7 names a motor whose varying manual CG uses the midpoint', () => {
    const notes: string[] = [];
    const [motor] = parseRse(RSE.replace('cg="310"', 'cg="155"'), notes);
    expect(exToMotorSpec(motor!, 5).cgX).toBeCloseTo(0.31, 12);
    expect(notes.join(' ')).toMatch(/M1234-EX.*varies.*midpoint/i);
  });
  it('parses engine attributes and per-sample masses', () => {
    const [m] = parseRse(RSE);
    expect(m!.designation).toBe('M1234-EX');
    expect(m!.realManufacturer).toBe('EX Labs');
    expect(m!.diameter).toBe(75);
    expect(m!.delays).toBe('10,14,18');
    expect(m!.sampleMassesKg).toEqual([4.2, 4.1, 2.5, 1.8]);
    expect(m!.samples).toHaveLength(4);
  });

  it('rejects non-XML', () => {
    expect(() => parseRse('K550W 54 410 ...')).toThrow();
  });
});

describe('exToDbEntry', () => {
  it.each(['eng', 'rse', 'snapshot'] as const)('EXF carries %s into browser metadata', source => {
    const original = parseEng(ENG)[0]!;
    const motor = { ...original, source,
      ...(source === 'snapshot' ? { flightSnapshot: exToMotorSpec(original, 0) } : {}) };
    expect(exToDbEntry(motor).exSource).toBe(source);
  });

  it('computes impulse, class, burn time; manufacturer shows EX', () => {
    const [m] = parseRse(RSE);
    const entry = exToDbEntry(m!);
    expect(entry.manufacturerAbbrev).toBe('EX');
    expect(entry.motorId).toMatch(/^ex:/);
    // ~ (0.05*1400) + (1.9*1350) + (0.2*650) ≈ 2765 Ns → L class (2560–5120)
    expect(entry.totImpulseNs).toBeGreaterThan(2500);
    expect(entry.totImpulseNs).toBeLessThan(3000);
    expect(entry.impulseClass).toBe('L');
    expect(entry.burnTimeS).toBeCloseTo(2.4);
  });
});

describe('impulseClassOf', () => {
  it('maps total impulse to NAR letters', () => {
    expect(impulseClassOf(2.4)).toBe('A');
    expect(impulseClassOf(4.9)).toBe('B');
    expect(impulseClassOf(10)).toBe('C');
    expect(impulseClassOf(640)).toBe('I');
    expect(impulseClassOf(641)).toBe('J');
  });
});

describe('.rse files with missing mass data', () => {
  const rse = (engAttrs: string, dataPoints: string) =>
    `<engine-database><engine-list><engine ${engAttrs}><data>${dataPoints}</data></engine></engine-list></engine-database>`;

  it('S1c-b11 flies the same manual masses when time zero is not the first XML point', () => {
    const attrs = 'code="Manual" mfg="Test" dia="29" len="120" initWt="100" propWt="50" auto-calc-mass="0"';
    const zero = '<eng-data t="0" f="0" m="50"/>';
    const mid = '<eng-data t="0.5" f="40" m="40"/>';
    const last = '<eng-data t="1" f="0" m="0"/>';
    const ordered = exToMotorSpec(parseRse(rse(attrs, zero + mid + last))[0]!, 5);
    const shuffled = exToMotorSpec(parseRse(rse(attrs, mid + last + zero))[0]!, 5);
    expect(shuffled.times).toEqual(ordered.times);
    expect(shuffled.masses).toEqual(ordered.masses);
    expect(shuffled.masses[1]).toBeCloseTo(0.09, 10);
  });

  it('does not treat an absent m attribute as a zero mass', () => {
    // Number(null) === 0 and 0 is finite, so this used to yield an all-zero
    // mass curve that was PREFERRED over the impulse-proportional fallback —
    // the motor then flew weighing nothing, silently, and the flight came out
    // optimistic with no warning anywhere.
    const xml = rse(
      'code="EX-NOMASS" mfg="Home" dia="29" len="120" initWt="100" propWt="50" delays="5"',
      '<eng-data t="0" f="0"/><eng-data t="0.5" f="60"/><eng-data t="1" f="0"/>',
    );
    const [m] = parseRse(xml);
    expect(m).toBeDefined();
    expect(m!.sampleMassesKg).toBeUndefined(); // falls back to impulse-proportional
  });

  it('keeps per-sample masses when the file turns RockSim’s mass model off and they are all there', () => {
    const xml = rse(
      'code="EX-MASS" mfg="Home" dia="29" len="120" initWt="100" propWt="50" delays="5" auto-calc-mass="0"',
      '<eng-data t="0" f="0" m="100"/><eng-data t="0.5" f="60" m="75"/><eng-data t="1" f="0" m="50"/>',
    );
    const [m] = parseRse(xml);
    expect(m!.sampleMassesKg).toEqual([0.1, 0.075, 0.05]);
  });

  /**
   * RockSim's `m` is the PROPELLANT aboard (the first point equals propWt in
   * 1,239 of the 1,275 corpus records, initWt in none), and auto-calc-mass —
   * on in every one of them, and on unless a file says "0" — tells desktop to
   * rebuild the curve from initWt/propWt instead (audit 2026-09-22). Read as
   * the motor's total mass, the points put it in the air lighter by its case.
   */
  it('flies the mass model, not the points, when auto-calc-mass is on or absent', () => {
    const pts = '<eng-data t="0" f="0" m="50"/><eng-data t="0.5" f="60" m="25"/><eng-data t="1" f="0" m="1"/>';
    const attrs = 'code="EX-AUTO" mfg="Home" dia="29" len="120" initWt="100" propWt="50" delays="5"';
    expect(parseRse(rse(attrs, pts))[0]!.sampleMassesKg).toBeUndefined();
    expect(parseRse(rse(`${attrs} auto-calc-mass="1"`, pts))[0]!.sampleMassesKg).toBeUndefined();
  });

  it('reads points that start at propWt as propellant aboard, and adds the case', () => {
    const [m] = parseRse(rse(
      'code="EX-PROP" mfg="Home" dia="29" len="120" initWt="100" propWt="50" delays="5" auto-calc-mass="0"',
      '<eng-data t="0" f="0" m="50"/><eng-data t="0.5" f="60" m="25"/><eng-data t="1" f="0" m="0"/>',
    ));
    expect(m!.sampleMassesKg).toEqual([0.1, 0.075, 0.05]); // 50 g of case under each
  });

  it('flies the model, and says so, when the points match neither mass', () => {
    const notes: string[] = [];
    const [m] = parseRse(rse(
      'code="EX-ODD" mfg="Home" dia="29" len="120" initWt="100" propWt="50" delays="5" auto-calc-mass="0"',
      '<eng-data t="0" f="0" m="80"/><eng-data t="0.5" f="60" m="40"/><eng-data t="1" f="0" m="20"/>',
    ), notes);
    expect(m!.sampleMassesKg).toBeUndefined();
    expect(notes[0]).toMatch(/EX-ODD: .*neither its loaded mass/);
  });

  /**
   * K18: with the model off, points whose masses cannot fly used to fall back
   * to the impulse-proportional model with nothing said. The fallback stays;
   * the import note now names the motor and the point.
   */
  describe('says so when auto-calc-mass="0" points carry masses it cannot fly (K18)', () => {
    const attrs = 'code="EX-BADM" mfg="Home" dia="29" len="120" initWt="100" propWt="50" delays="5" auto-calc-mass="0"';
    const fallsBack = (pts: string) => {
      const notes: string[] = [];
      const [m] = parseRse(rse(attrs, pts), notes);
      expect(m!.sampleMassesKg).toBeUndefined();
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatch(/^EX-BADM: its per-point masses could not be used .*burn-off is spread in proportion to impulse instead\.$/);
      return notes[0]!;
    };
    it('names a point with no m', () => {
      expect(fallsBack('<eng-data t="0" f="0" m="50"/><eng-data t="0.5" f="60"/><eng-data t="1" f="0" m="0"/>'))
        .toContain('point 2 of 3 has no m');
    });
    it('names a file whose points carry no m at all', () => {
      expect(fallsBack('<eng-data t="0" f="0"/><eng-data t="0.5" f="60"/><eng-data t="1" f="0"/>'))
        .toContain('no point has an m');
    });
    it('names a blank m', () => {
      expect(fallsBack('<eng-data t="0" f="0" m="50"/><eng-data t="0.5" f="60" m=" "/><eng-data t="1" f="0" m="0"/>'))
        .toContain('point 2 of 3 has a blank m');
    });
    it('names a negative m', () => {
      expect(fallsBack('<eng-data t="0" f="0" m="50"/><eng-data t="0.5" f="60" m="25"/><eng-data t="1" f="0" m="-2"/>'))
        .toContain('point 3 of 3 has m=“-2”');
    });
    it('names an m that is not a number', () => {
      expect(fallsBack('<eng-data t="0" f="0" m="50"/><eng-data t="0.5" f="60" m="abc"/><eng-data t="1" f="0" m="0"/>'))
        .toContain('point 2 of 3 has m=“abc”');
    });
    it('says nothing when the model is on, whatever the points carry', () => {
      const notes: string[] = [];
      parseRse(rse(attrs.replace('auto-calc-mass="0"', ''),
        '<eng-data t="0" f="0"/><eng-data t="0.5" f="60" m="-1"/><eng-data t="1" f="0"/>'), notes);
      expect(notes).toEqual([]);
    });
    it('never misaligns the masses: a thrust point it cannot read skips the motor, named', () => {
      const notes: string[] = [];
      const good = '<engine code="OK" mfg="Home" dia="29" len="120" initWt="100" propWt="50" delays="5">'
        + '<data><eng-data t="0" f="0"/><eng-data t="0.5" f="60"/><eng-data t="1" f="0"/></data></engine>';
      const bad = `<engine ${attrs}><data><eng-data t="0" f="0" m="50"/><eng-data t="0.5" f="NaN" m="25"/>`
        + '<eng-data t="1" f="0" m="0"/></data></engine>';
      const motors = parseRse(`<engine-database><engine-list>${good}${bad}</engine-list></engine-database>`, notes);
      expect(motors.map((m) => m.designation)).toEqual(['OK']);
      expect(notes.join(' ')).toMatch(/EX-BADM: data point 2 of 3 cannot be read/);
    });
  });

  it('refuses a file with no initial mass instead of importing a 0 g motor', () => {
    const xml = rse(
      'code="EX-NOINIT" mfg="Home" dia="29" len="120" propWt="50" delays="5"',
      '<eng-data t="0" f="0"/><eng-data t="1" f="0"/>',
    );
    expect(() => parseRse(xml)).toThrow(/initial mass/i);
  });

  it('skips only the bad engine in a multi-engine file, and names it (audit 2026-09-22)', () => {
    const good = '<engine code="OK1" mfg="Home" dia="29" len="120" initWt="100" propWt="50" delays="5">'
      + '<data><eng-data t="0" f="0"/><eng-data t="0.5" f="60"/><eng-data t="1" f="0"/></data></engine>';
    const heavy = '<engine code="HEAVY" mfg="Home" dia="29" len="120" initWt="100" propWt="150" delays="5">'
      + '<data><eng-data t="0" f="0"/><eng-data t="0.5" f="60"/><eng-data t="1" f="0"/></data></engine>';
    const notes: string[] = [];
    const motors = parseRse(`<engine-database><engine-list>${heavy}${good}</engine-list></engine-database>`, notes);
    expect(motors.map((m) => m.designation)).toEqual(['OK1']);
    expect(notes).toEqual([expect.stringMatching(/skipped 1 motor — Motor HEAVY: more propellant \(150 g \[5\.29 oz\]\)/)]);
  });
});

/**
 * Audit 2026-09-30: parseRse read `dia`, `len` and each point's `t`/`f` with
 * bare `Number()`, so an ABSENT or blank attribute was 0 and `0x10` was 16.
 * Desktop's RockSimMotorLoader refuses each ("Diameter missing", "Length
 * missing", "Illegal motor data point encountered"). A motor with no `len`
 * imported at 0 mm (its CG at the top face); with no `dia`, diameterClass(0)
 * is 0 and it was offered for every mount; a point with no `f` was a silent
 * zero-thrust dip in the curve.
 */
describe('.rse numbers are read as desktop reads them', () => {
  const PTS = '<eng-data t="0" f="0"/><eng-data t="0.5" f="60"/><eng-data t="1" f="0"/>';
  const engine = (attrs: string, pts = PTS) =>
    `<engine code="BAD" mfg="Home" initWt="100" propWt="50" delays="5" ${attrs}><data>${pts}</data></engine>`;
  const GOOD = engine('dia="29" len="120"').replace('code="BAD"', 'code="GOOD"');
  /** The motors a two-engine file yields with `bad` first, and what the import said. */
  const read = (bad: string): { names: string[]; notes: string[] } => {
    const notes: string[] = [];
    const names = parseRse(`<engine-database><engine-list>${bad}${GOOD}</engine-list></engine-database>`, notes)
      .map((m) => m.designation);
    return { names, notes };
  };

  it('skips a motor with no length instead of importing it at 0 mm, and says so', () => {
    expect(read(engine('dia="29"'))).toEqual({
      names: ['GOOD'],
      notes: ['skipped 1 motor — Motor BAD: length (len) missing or not a positive number'],
    });
  });

  it('skips a motor with no diameter, which was offered for every mount', () => {
    expect(read(engine('len="120"'))).toEqual({
      names: ['GOOD'],
      notes: ['skipped 1 motor — Motor BAD: diameter (dia) missing or not a positive number'],
    });
  });

  it('refuses a blank, zero, negative, overflowing or hex dimension', () => {
    for (const attrs of ['dia="" len="120"', 'dia="0" len="120"', 'dia="0x1d" len="120"',
      'dia="29" len="-5"', 'dia="29" len="1e999"', 'dia="29" len="0x78"']) {
      expect(read(engine(attrs)).names, attrs).toEqual(['GOOD']);
    }
    expect(parseRse(`<engine-database><engine-list>${GOOD}</engine-list></engine-database>`)[0])
      .toMatchObject({ diameter: 29, length: 120 });
  });

  it('skips a motor whose data point has no thrust, instead of flying a zero-thrust dip', () => {
    const { names, notes } = read(engine('dia="29" len="120"',
      '<eng-data t="0" f="0"/><eng-data t="0.5"/><eng-data t="1" f="0"/>'));
    expect(names).toEqual(['GOOD']);
    expect(notes).toEqual(['skipped 1 motor — Motor BAD: data point 2 of 3 cannot be read (no f)']);
  });

  it('reads no hex, blank or missing time or thrust', () => {
    for (const [pts, why] of [
      ['<eng-data t="0x1" f="60"/>', 't=“0x1”'], ['<eng-data t="" f="60"/>', 't=“”'],
      ['<eng-data f="60"/>', 'no t'], ['<eng-data t="0.5" f="abc"/>', 'f=“abc”'],
    ] as const) {
      const { names, notes } = read(engine('dia="29" len="120"', `<eng-data t="0" f="0"/>${pts}<eng-data t="1" f="0"/>`));
      expect(names, pts).toEqual(['GOOD']);
      expect(notes, pts).toEqual([`skipped 1 motor — Motor BAD: data point 2 of 3 cannot be read (${why})`]);
    }
  });

  it('reads no hex mass or nozzle exit either', () => {
    expect(read(engine('dia="29" len="120"').replace('initWt="100"', 'initWt="0x64"')).names).toEqual(['GOOD']);
    const [m] = parseRse(`<engine-database><engine-list>${engine(
      'dia="18" len="70" exitDia="0x5" auto-calc-mass="0"',
      '<eng-data t="0" f="0" m="0x32"/><eng-data t="0.5" f="60" m="25"/><eng-data t="1" f="0" m="0"/>',
    )}</engine-list></engine-database>`);
    expect(m!.exitDiameterM).toBeUndefined(); // Number('0x5') was a 5 mm exit
    expect(m!.sampleMassesKg).toBeUndefined(); // Number('0x32') was 50 g aboard
  });
});

describe('.eng header mass columns', () => {
  // The header check tested only the two DIMENSION columns (diameter, length)
  // and left the two MASS columns to `Number()`, which returns NaN for junk.
  // A motor then imported with propWeightG: NaN, survived to fly time, and
  // failed there with "thrustcurve.org publishes no loaded/propellant weight
  // for M1297" — naming a remote service for a file read off the user's own
  // disk. Found by the 2026-09-08 audit.
  const bad = (propKg: string, totKg: string) => `; experimental
M1297 75 1000 P ${propKg} ${totKg} Loki
  0.05 1200.0
  1.50 1250.0
  1.55 0.0
`;

  it('refuses an unparseable propellant mass rather than importing NaN', () => {
    expect(() => parseEng(bad('notanum', '3.5'))).toThrow(/mass must be numbers/i);
  });

  it('refuses an unparseable total mass', () => {
    expect(() => parseEng(bad('1.8', 'oops'))).toThrow(/mass must be numbers/i);
  });

  it('still accepts a well-formed header', () => {
    const [m] = parseEng(bad('1.8', '3.5'));
    expect(m!.propWeightG).toBeCloseTo(1800, 6);
    expect(m!.totalWeightG).toBeCloseTo(3500, 6);
  });

  // Audit 2026-09-22: masses checked for finiteness only, so a motor with more
  // propellant than it weighs imported and failed at fly time — and a bad
  // header sank every other motor in the file with it.
  it('refuses a header with more propellant than loaded mass', () => {
    expect(() => parseEng(bad('3.9', '3.5'))).toThrow(/more propellant \(3900 g \[8\.6 lb\]\) than loaded mass \(3500 g \[7\.72 lb\]\)/);
  });

  it('skips only the bad motor in a multi-motor file, and names it', () => {
    const notes: string[] = [];
    const motors = parseEng(`${ENG_MULTI.replace('0.00624 0.01935', '0.02 0.01935')}\n${bad('notanum', '3.5')}`, notes);
    expect(motors.map((m) => m.designation)).toEqual(['A8']);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/skipped 2 motors .*B6: more propellant.*mass must be numbers/);
  });
});

describe('.eng motor boundaries', () => {
  // Audit 2026-09-22: a motor ended at its FIRST zero-thrust sample, so a
  // two-pulse curve was cut at the gap and its second pulse then read as a
  // header — refusing the whole file. It ends at the next header now.
  const DUAL = `; two-pulse research motor
DP-54 54 600 P 1.2 2.6 EX
0.05 900
1.00 850
1.05 0
2.00 0
2.05 700
3.00 650
3.05 0
`;

  it('reads a two-pulse motor as one motor, both pulses', () => {
    const [m, ...rest] = parseEng(DUAL);
    expect(rest).toEqual([]);
    expect(m!.samples.map((s) => s.thrust)).toEqual([0, 900, 850, 0, 0, 700, 650, 0]);
    expect(m!.samples[m!.samples.length - 1]!.time).toBe(3.05);
  });

  it('still ends a motor at the next header, with or without a comment between', () => {
    const noComment = ENG_MULTI.replace('; next\n', '');
    expect(parseEng(noComment).map((m) => m.designation)).toEqual(['A8', 'B6']);
    expect(parseEng(noComment)[0]!.samples.at(-1)).toEqual({ time: 0.7, thrust: 0 });
  });

  it('S1c-b8 uses the final zero-thrust time in both formats', () => {
    const eng = parseEng('Tail 29 120 P 0.05 0.1 Home\n0 0\n1 20\n1.6 0\n2 0')[0]!;
    const xml = '<engine code="Tail" dia="29" len="120" initWt="100" propWt="50"><data>'
      + '<eng-data t="0" f="0"/><eng-data t="1" f="20"/><eng-data t="1.6" f="0"/><eng-data t="2" f="0"/></data></engine>';
    for (const motor of [eng, parseRse(xml)[0]!]) {
      expect(exToDbEntry(motor).burnTimeS).toBe(2);
      expect(exToMotorSpec(motor, 5).times).toEqual([0, 1, 1.6, 2]);
    }
  });

  it('S1c-b8 discloses a repair that moves the final timestamp', () => {
    const notes: string[] = [];
    parseEng('Tail 29 120 P 0.05 0.1 Home\n0 0\n1 20\n2 1\n2 2', notes);
    expect(notes.join(' ')).toMatch(/Tail.*burnout.*ejection/i);
  });

  it('S1c-b8 reports when coincident .rse thrust points change burnout', () => {
    const notes: string[] = [];
    const xml = '<engine code="Tail" dia="29" len="120" initWt="100" propWt="50"><data>'
      + '<eng-data t="0" f="0"/><eng-data t="1" f="20"/><eng-data t="2" f="1"/><eng-data t="2" f="2"/></data></engine>';
    const [motor] = parseRse(xml, notes);
    expect(exToMotorSpec(motor!, 5).times.at(-1)).toBeGreaterThan(2);
    expect(notes.join(' ')).toMatch(/Tail.*changed the burnout time.*shift motor ejection/i);
  });
});

describe('addExMotors — motors that share a maker and name', () => {
  // Audit 2026-09-22: the id is maker + name. Two in one batch both went in and
  // every lookup answered with the first; a tester's rasp.eng lists AMW K475WW
  // twice, with a 0 s and a 100 (no charge) delay.
  const twin = (delay: string) => `K475WW 54 403 ${delay} 0.7286 1.4925 AMW
0.05 600
1.5 500
1.6 0
`;
  afterEach(() => { localStorage.clear(); });

  it('keeps a different motor under a taken id as <id>~2, and says which', () => {
    const w = addExMotors(parseEng(`${twin('0')}${twin('100')}`));
    expect(w.motors.map((m) => m.motorId)).toEqual(['ex:amw-k475ww', 'ex:amw-k475ww~2']);
    expect(w.duplicates).toEqual(['K475WW']);
    expect(getExMotor('ex:amw-k475ww~2')!.delays).toBe('100');
  });

  it('drops an exact repeat, and re-importing lands on the same ids — reported as replaced', () => {
    addExMotors(parseEng(`${twin('0')}${twin('100')}`));
    const again = addExMotors(parseEng(`${twin('0')}${twin('0')}${twin('100')}`));
    expect(again.motors.map((m) => m.motorId)).toEqual(['ex:amw-k475ww', 'ex:amw-k475ww~2']);
    expect(again.duplicates).toEqual(['K475WW']);
    expect(again.replaced).toEqual(['K475WW', 'K475WW']);
  });

  it('S1c-b1 preserves variant ids on partial and reversed re-imports', () => {
    const [zero, plugged] = parseEng(`${twin('0')}${twin('100')}`);
    addExMotors([zero!, plugged!]);
    const check = () => {
      expect(getExMotor('ex:amw-k475ww')?.delays).toBe('0');
      expect(getExMotor('ex:amw-k475ww~2')?.delays).toBe('100');
    };
    addExMotors([plugged!]);
    check();
    addExMotors([plugged!, zero!]);
    check();
    addExMotors(parseEng(twin('5')));
    check();
    expect(getExMotor('ex:amw-k475ww~3')?.delays).toBe('5');
  });
});

describe('plugged (-P) .eng motors', () => {
  // The normal header shape for a high-power EX motor: no ejection charge at
  // all. RASP writes 'P' in the delay field.
  const ENG_PLUGGED = `; plugged experimental motor
MyEX-K600 54 410 P 0.900 1.650 EX
  0.05 620.0
  1.50 640.0
  1.55 0.0
`;

  it('keeps the plugged marker instead of emptying the delay field', () => {
    const [m] = parseEng(ENG_PLUGGED);
    expect(m!.delays).toBe('P');
  });

  it('offers plugged — not a bogus 0 s delay — through the motor browser', () => {
    // The failure this pins: an emptied delay string made exToDbEntry emit
    // `delays: undefined`, delayOptions returned [0], and the kernel fired an
    // ejection charge at burnout on a motor that has none.
    const [m] = parseEng(ENG_PLUGGED);
    const entry = exToDbEntry(m!);
    expect(entry.delays).toBe('P');
    expect(delayOptions(entry)).toEqual([Infinity]);
    expect(delayOptions(entry)).not.toContain(0);
  });

  it('still lists the prescribed delays when a motor offers both', () => {
    const engMixed = ENG_PLUGGED.replace(' P 0.900', ' 5-10-P 0.900');
    const [m] = parseEng(engMixed);
    expect(m!.delays).toBe('5,10,P');
    expect(delayOptions(exToDbEntry(m!))).toEqual([5, 10, Infinity]);
  });

  it('a delay list typed out of order still defaults to its longest, not to its last', () => {
    // The tester's rasp.eng lists I115W, I215R and I117FJ as "6-10-14-0"; read
    // in file order the "longest" was 0 s, a charge at burnout.
    const [m] = parseEng(ENG_PLUGGED.replace(' P 0.900', ' 6-10-14-0 0.900'));
    expect(m!.delays).toBe('6,10,14,0');
    const entry = exToDbEntry(m!);
    expect(delayOptions(entry)).toEqual([0, 6, 10, 14]);
    expect(defaultDelay(entry)).toBe(14);
  });
});

/**
 * The nozzle exit an .rse can carry (Eric, 2026-09-21). It is worth almost
 * nothing for catalogue motors and everything for a home-written EX file: of
 * 1,275 engine records in the local .rse corpus, 1,274 state exitDia="0." and
 * the one that does not is the Klima B2 reproduced below, byte for byte from
 * the local Dropbox corpus, Rocksim Engine Files/Klima.rse. An EX motor matches
 * nothing in the nozzle database, so the file is the only source it has.
 */
describe('a .rse nozzle exit diameter', () => {
  const rse = (attrs: string) => `<engine-database><engine-list>
  <engine mfg="Klima" code="B2" Type="single-use" dia="18." len="70." initWt="17."
    propWt="6." delays="0,4" ${attrs}>
   <data>
     <eng-data t="0" f="0" m="17"/>
     <eng-data t="0.5" f="2" m="14"/>
     <eng-data t="2.5" f="0" m="11"/>
   </data>
  </engine>
 </engine-list></engine-database>`;

  it('reads the real Klima B2 value, in MILLIMETRES', () => {
    // 5 mm on an 18 mm case. Inches would be a 5-inch exit on an 18 mm motor
    // and metres would be 5 m; only mm is physical, which is what settles the
    // unit the whole feature waited on.
    const [m] = parseRse(rse('throatDia="3.6" exitDia="5."'));
    expect(m!.exitDiameterM).toBeCloseTo(0.005, 9);
  });

  it('reads NOTHING from the 1,274 files that state zero', () => {
    const notes: string[] = [];
    const [m] = parseRse(rse('throatDia="0." exitDia="0."'), notes);
    expect(m!.exitDiameterM).toBeUndefined();
    expect(notes).toEqual([]);
  });

  it('S13a-14-11 names a negative RSE nozzle exit without dropping the motor', () => {
    const notes: string[] = [];
    const [motor] = parseRse(rse('exitDia="-1"'), notes);
    expect(motor!.exitDiameterM).toBeUndefined();
    expect(notes).toEqual([expect.stringMatching(/^B2: its nozzle exit, exitDia -1 mm.*negative.*was not used\.$/)]);
  });

  it('reads nothing when the attribute is absent, as every .eng is', () => {
    const [m] = parseRse(rse(''));
    expect(m!.exitDiameterM).toBeUndefined();
  });

  it('REFUSES a value too small to be an exit plane — the inches case', () => {
    // A file meaning 1.5 INCHES on a 29 mm motor, read as 1.5 mm, is 1/645th
    // of the true area. It fails safe in the thrust term, but it is still
    // wrong, and a one-sided "smaller than the case" bound would pass it.
    const [m] = parseRse(rse('exitDia="1.5"'));
    expect(m!.exitDiameterM).toBeUndefined();
  });

  it('REFUSES a value that looks like the case diameter — the over-credit case', () => {
    // The only way a wrong number can ADD thrust it should not: the case OD
    // typed into the exit field.
    const [m] = parseRse(rse('exitDia="18."'));
    expect(m!.exitDiameterM).toBeUndefined();
  });

  it('takes the whole measured band and nothing outside it', () => {
    // The band is the shipped nozzle database’s own range, 0.1664 to 0.7094
    // of the case, with a little air either side.
    expect(exitDiameterFromRse(18 * EXIT_MIN_FRACTION_OF_CASE, 18))
      .toEqual({ exitDiameterM: 18 * EXIT_MIN_FRACTION_OF_CASE / 1000 });
    expect(exitDiameterFromRse(18 * EXIT_MAX_FRACTION_OF_CASE, 18))
      .toEqual({ exitDiameterM: 18 * EXIT_MAX_FRACTION_OF_CASE / 1000 });
    expect(exitDiameterFromRse(18 * 0.14, 18)).toHaveProperty('rejected');
    expect(exitDiameterFromRse(18 * 0.76, 18)).toHaveProperty('rejected');
  });

  it('says WHY it refused, so the number is not silently dropped', () => {
    const low = exitDiameterFromRse(1.5, 29) as { rejected: string };
    expect(low.rejected).toContain('too small');
    expect(low.rejected).toContain('inches');
    const high = exitDiameterFromRse(29, 29) as { rejected: string };
    expect(high.rejected).toContain('case diameter');
  });

  it('says so when it refuses one — the note the v0.137 notes and the guide promise', () => {
    // Audit 2026-09-22: the reason was built and thrown away, so an
    // inches-denominated file lost its exit with nothing said.
    const notes: string[] = [];
    const [m] = parseRse(rse('exitDia="1.5"'), notes);
    expect(m!.exitDiameterM).toBeUndefined();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^B2: its nozzle exit, exitDia 1\.5 mm \(only 8% of the 18 mm \[0\.709 in\] case.*inches.*was not used\.$/);
    const high: string[] = [];
    parseRse(rse('exitDia="18."'), high);
    expect(high[0]).toMatch(/exitDia 18 mm .*case diameter/);
    // A believable exit, or none at all, has nothing to say.
    const none: string[] = [];
    parseRse(rse('throatDia="3.6" exitDia="5."'), none);
    parseRse(rse('exitDia="0."'), none);
    expect(none).toEqual([]);
  });

  it('ignores a throat entirely — nothing in the app reads one', () => {
    const [m] = parseRse(rse('throatDia="3.6" exitDia="5."'));
    expect(Object.keys(m!)).not.toContain('throatDiameterM');
    expect(JSON.stringify(m)).not.toMatch(/throat/i);
  });
});

/**
 * A full browser storage (audit 2026-09-22). `persist` swallowed the quota
 * error, the notice promised the motors "survive reloads", and every reader —
 * fetchMotorSpec's getExMotor among them — went back to storage, so the motor
 * could not fly even in the same session. A tester's 891-motor rasp.eng is
 * 753 KB of JSON; a near-full origin refuses it.
 */
describe('the EX library on a full storage', () => {
  /** A Map-backed localStorage whose setItem refuses the library key `refusals` times. */
  const quotaStorage = (refusals: number) => {
    const map = new Map<string, string>();
    let left = refusals;
    const store = {
      get length() { return map.size; },
      key: (i: number): string | null => [...map.keys()][i] ?? null,
      getItem: (k: string): string | null => map.get(k) ?? null,
      setItem: (k: string, v: string): void => {
        if (k === 'online-openrocket.ex-motors.v1' && left > 0) {
          left--;
          const err = new Error('The quota has been exceeded.');
          err.name = 'QuotaExceededError';
          throw err;
        }
        map.set(k, v);
      },
      removeItem: (k: string): void => { map.delete(k); },
      clear: (): void => map.clear(),
    };
    vi.stubGlobal('localStorage', store);
    return map;
  };
  /** exMotors with its session state fresh — `unstored` is module-level by design. */
  const fresh = async () => { vi.resetModules(); return import('./exMotors.js'); };
  afterEach(() => { vi.unstubAllGlobals(); });

  it('empties the downloaded-curve cache and tries again, and says it stored', async () => {
    const map = quotaStorage(1);
    map.set('tc:samples:v5:abc', '{"samples":[]}');
    map.set('tc:samples:v4:old', '{}');
    map.set('online-openrocket.session.v1', 'the user’s design');
    const ex = await fresh();
    const w = ex.addExMotors(parseEng(ENG));
    expect(w.stored).toBe(true);
    expect([...map.keys()].filter((k) => k.startsWith('tc:'))).toEqual([]);
    expect(map.get('online-openrocket.session.v1')).toBe('the user’s design'); // only the cache goes
    expect(ex.getExMotor(w.motors[0]!.motorId)).toBeDefined();
  });

  it('says stored: false when it still will not fit — and the motor still flies this session', async () => {
    quotaStorage(Infinity);
    const ex = await fresh();
    const w = ex.addExMotors(parseEng(ENG));
    expect(w.stored).toBe(false);
    const id = w.motors[0]!.motorId;
    // What fetchMotorSpec does for an ex: id — it used to find nothing here.
    expect(ex.getExMotor(id)?.designation).toBe('K550W');
    const { fetchMotorSpec } = await import('./thrustcurve.js');
    const spec = await fetchMotorSpec(ex.exToDbEntry(ex.getExMotor(id)!), 0);
    expect(spec.designation).toBe('K550W');
  });

  it('V257-3 retries saving repaired IDs after a session-only import', async () => {
    const map = quotaStorage(3); // repair, then both import writes
    const ex = await fresh();
    const key = 'online-openrocket.ex-motors.v1';
    const first = parseEng(ENG)[0]!;
    map.set(key, JSON.stringify([first, { ...first, delays: '7' }]));
    const imported = { ...first, motorId: 'ex:another', designation: 'Another' };
    expect(ex.addExMotors([imported]).stored).toBe(false);
    expect(ex.loadExMotors().map(m => m.motorId)).toContain(imported.motorId);
    expect(JSON.parse(map.get(key)!).map((m: ExMotor) => m.motorId)).toEqual([first.motorId, `${first.motorId}~2`]);
  });
});

it('fetches current EX masses and geometry even with a stale catalogue row', async () => {
  vi.resetModules();
  const { addExMotors } = await import('./exMotors.js');
  const original = parseEng('H99 29 200 6 0.15 0.3 Home\n0 0\n0.5 120\n1.5 0\n')[0]!;
  const row = exToDbEntry(original);
  addExMotors([original]);
  addExMotors([{ ...original, totalWeightG: 350, propWeightG: 200, diameter: 38, length: 250 }]);
  try {
    const { fetchMotorSpec } = await import('./thrustcurve.js');
    const spec = await fetchMotorSpec(row, 6);
    expect(spec.masses[0]).toBeCloseTo(0.35, 9);
    expect(spec.masses.at(-1)).toBeCloseTo(0.15, 9);
    expect(spec.diameter).toBeCloseTo(0.038, 9);
    expect(spec.length).toBeCloseTo(0.25, 9);
    expect(spec.cgX).toBeCloseTo(0.125, 9);
  } finally { localStorage.clear(); }
});

describe('lane C EX import regressions', () => {
  afterEach(() => localStorage.clear());

  it.each([['0 0', 'no thrust data'], ['0 0\n1 0', 'no positive thrust'], ['0 10', 'no thrust data']])(
    'S1c-6/S1c-9 refuses a degenerate .eng and reloads its valid sibling (%s)', (points, reason) => {
    const notes: string[] = [];
    const parsed = parseEng('E20 29 100 P 0.05 0.1 Home\n' + points + '\n' + ENG, notes);
    expect(parsed.map(m => m.designation)).toEqual(['K550W']);
    expect(notes.join(' ')).toContain(`E20: ${reason}`);
    addExMotors(parsed);
    expect(loadExMotors().map(m => m.designation)).toEqual(['K550W']);
    expect(getExMotor('ex:home-e20')).toBeUndefined();
  });

  it('S1c-6 bounds parser ids and collision suffixes so every imported motor reloads', () => {
    const maker = 'M'.repeat(1100);
    const eng = parseEng('E20 29 100 P 0.05 0.1 ' + maker + '\n0 0\n0.5 40\n1 0')[0]!;
    const rse = parseRse(RSE.replace('EX Labs', maker))[0]!;
    expect(eng.motorId.length).toBeLessThanOrEqual(1024);
    expect(rse.motorId.length).toBeLessThanOrEqual(1024);
  });

  it('S1c-6 bounds collision suffixes on an already maximal id', () => {
    const eng = { ...parseEng(ENG)[0]!, motorId: 'ex:' + 'm'.repeat(1021) };
    const write = addExMotors([eng, { ...eng, delays: '5' }, { ...eng, delays: '10' }]);
    expect(write.motors).toHaveLength(3);
    expect(write.motors.every(m => m.motorId.length <= 1024)).toBe(true);
    expect(new Set(write.motors.map(m => m.motorId)).size).toBe(3);
    expect(loadExMotors()).toEqual(write.motors);
  });

  it.each(['0x1d', '0b11101', '0o35'])('S1c-7/S1c-9 refuses a non-decimal .eng header (%s)', token => {
    expect(() => parseEng('X ' + token + ' 100 P 0.05 0.1 Home\n0 0\n1 10')).toThrow(/^X: diameter\/length/);
    expect(loadExMotors()).toEqual([]);
  });

  it.each(['0.1 0x28', '0b1 40', '0.5 120 0.04'])('S1c-7 refuses a malformed .eng data pair (%s)', pair => {
    expect(() => parseEng('X 29 100 P 0.05 0.1 Home\n0 0\n' + pair)).toThrow(/Bad data line/);
  });

  it.each(['0x1', '0b1', '0o1'])('S1c-7 refuses non-decimal .eng masses (%s)', token => {
    expect(() => parseEng('X 29 100 P ' + token + ' 2 Home\n0 0\n1 10')).toThrow(/mass must be numbers/);
  });

  it('S1c-7 ignores hex/binary/octal delay tokens in both motor formats', () => {
    const eng = parseEng(ENG.replace('410 0 ', '410 0x10-0b10-0o10-5-P '))[0]!;
    const rse = parseRse(RSE.replace('10,14,18', '0x10,0b10,0o10,5,P'))[0]!;
    for (const motor of [eng, rse]) expect(delayOptions(exToDbEntry(motor))).toEqual([5, Infinity]);
  });

  it.each([['-3', []], ['5--3-P', [5, Infinity]], ['1e-1-5', [0.1, 5]]])(
    'S1c-10 preserves signs in RASP delay field %s', (field, expected) => {
      const motor = parseEng(ENG.replace('410 0 ', `410 ${field} `))[0]!;
      expect(delayOptions(exToDbEntry(motor))).toEqual(expected);
    });

  it.each([['-P', [Infinity]], ['0xE-5-P', [5, Infinity]]])(
    'retains usable RASP delays when the field has extra punctuation or an invalid token (%s)', (field, expected) => {
      const motor = parseEng(ENG.replace('410 0 ', `410 ${field} `))[0]!;
      expect(delayOptions(exToDbEntry(motor))).toEqual(expected);
    });

  it('S1c-g3 skips coincident-only .eng curves', () => {
    const notes: string[] = [];
    expect(parseEng('E20 29 100 P 0.05 0.1 Home\n0 10\n0 10\n' + ENG, notes)).toHaveLength(1);
    expect(notes.join(' ')).toContain('E20: fewer than two distinct thrust points');
  });

  it('S1c-g3 skips coincident-only .rse curves', () => {
    const notes: string[] = [];
    const bad = '<engine code="E20" mfg="Home" dia="29" len="100" initWt="100" propWt="50"><data>'
      + '<eng-data t="0" f="10"/><eng-data t="0" f="10"/></data></engine>';
    expect(parseRse(RSE.replace('</engine-list>', bad + '</engine-list>'), notes)).toHaveLength(1);
    expect(notes.join(' ')).toContain('E20: fewer than two distinct thrust points');
  });

  it('S1c-g3 refuses a legacy stored coincident-only curve', () => {
    const source = parseEng(ENG)[0]!;
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([
      { ...source, samples: [{ time: 0, thrust: 10 }, { time: 0, thrust: 10 }] },
    ]));
    expect(loadExMotors()).toEqual([]);
  });

  it('S1c-3 assigns 2,000 same-name twins with a linear number of stringifications', () => {
    const seed = parseEng(ENG)[0]!;
    const motors = Array.from({ length: 2000 }, (_, i) => ({ ...seed, length: 410 + i }));
    const stringify = JSON.stringify;
    const counted = vi.spyOn(JSON, 'stringify').mockImplementation(value => {
      if (counted.mock.calls.length > 8000) throw new Error('superlinear twin comparisons');
      return stringify(value);
    });
    try {
      const write = addExMotors([...motors, motors[100]!]);
      expect(write.motors).toHaveLength(2000);
      expect(write.motors.at(-1)!.motorId).toBe(seed.motorId + '~2000');
      expect(counted.mock.calls.length).toBeLessThan(6000);
    } finally { counted.mockRestore(); }
  });

  it('S1c-b8 compares 120 stored and 120 incoming same-name variants with linear stringifications', () => {
    const seed = parseEng('R99 29 100 0 0.05 0.1 Maker\n0 0\n0.5 20\n1.6 0')[0]!;
    const count = 120;
    const stored = addExMotors(Array.from({ length: count }, (_, i) => ({ ...seed, length: 100 + i }))).motors;
    const incoming = stored.map(m => ({ ...m, motorId: seed.motorId, samples: [...m.samples, { time: 2, thrust: 0 }] }));
    const stringify = JSON.stringify;
    const counted = vi.spyOn(JSON, 'stringify').mockImplementation(value => {
      if (counted.mock.calls.length > 4 * (stored.length + incoming.length)) {
        throw new Error('superlinear re-import comparisons');
      }
      return stringify(value);
    });
    try {
      const write = addExMotors(incoming);
      expect(counted.mock.calls.length).toBeLessThan(4 * (stored.length + incoming.length));
      expect(write.motors).toHaveLength(2 * count);
      expect(write.motors.slice(0, count)).toEqual(stored);
      expect(write.motors.at(-1)!.motorId).toBe(seed.motorId + '~240');
    } finally { counted.mockRestore(); }
  });

  it('S1c-b8 keeps a stored snapshot whose loaded endpoint differs from its source', () => {
    const source = parseEng('R99 29 100 0 0.05 0.1 Maker\n0 0\n0.5 20\n1.6 0')[0]!;
    const { designation, diameter, length, cgX } = exToMotorSpec(source, 0);
    const [stored] = addExMotors([{ ...source, flightSnapshot: {
      designation, diameter, length, cgX, times: [0, 0.5, 2], thrusts: [0, 20, 0], masses: [0.1, 0.08, 0.05],
    } }]).motors;

    const write = addExMotors([source]);
    expect(write.replaced).toEqual([]);
    expect(write.motors).toHaveLength(2);
    expect(getExMotor(stored!.motorId)).toEqual(stored);
    expect(write.motors.map(m => exToMotorSpec(m, 0).times.at(-1))).toEqual([2, 1.6]);
  });

  it('S1c-b8 reuses the matching row without overwriting a different legacy curve sharing its ID', () => {
    const text = 'R99 29 100 0 0.05 0.1 Maker\n0 0\n0.5 20\n1.6 0\n';
    const [first] = parseEng(text);
    const [second] = parseEng(text + '2 0\n');
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([first, second]));

    const write = addExMotors([second!]);
    expect(write.replaced).toEqual(['R99']);
    expect(write.motors).toEqual([first, { ...second, motorId: `${first!.motorId}~2` }]);
    expect(exToMotorSpec(getExMotor(first!.motorId)!, 0).times.at(-1)).toBe(1.6);
  });

  it('round2 parses .eng collections larger than 1,024 motors', () => {
    expect(parseEng(Array(1100).fill(ENG).join(''))).toHaveLength(1100);
  });

  it('round2 parses .rse collections larger than 1,024 motors', () => {
    const engine = RSE.match(/<engine mfg=[\s\S]*?<\/engine>/)![0];
    expect(parseRse('<engine-database>' + engine.repeat(1100) + '</engine-database>')).toHaveLength(1100);
  });
});

it.each([undefined, 'junk', 'Infinity'])('names an unreadable RSE propellant token (%s)', token => {
  const attr = token === undefined ? '' : ` propWt="${token}"`;
  expect(() => parseRse(`<engine-database><engine code="H100" initWt="20" dia="29" len="100"${attr}/></engine-database>`))
    .toThrow(token === undefined ? 'Motor H100: propellant mass (propWt) missing' : `Motor H100: propellant mass (propWt) “${token}” is not a finite number`);
});

it.each(['', '   ', '\n', '\u0001\u0085', '\u202e\u200b'])('names a refused blank stored designation (%j)', designation => {
  localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([{ designation }]));
  try {
    const notes: string[] = [];
    expect(loadExMotors(notes)).toEqual([]);
    expect(notes[0]).toContain('Stored EX motor (unnamed) was not loaded:');
  } finally { localStorage.clear(); }
});

it('names corrupt stored mass tokens without inventing a physical quantity', () => {
  const good = parseEng(ENG)[0]!;
  localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([
    { ...good, totalWeightG: 'bad' }, { ...good, propWeightG: null },
    { ...good, samples: null },
  ]));
  try {
    const notes: string[] = [];
    expect(loadExMotors(notes)).toEqual([]);
    expect(notes[0]).toContain('loaded mass “bad” is not a finite number');
    expect(notes[1]).toContain('propellant mass “null” is not a finite number');
    expect(notes[2]).toContain('invalid dimensions, curve or motor fields');
  } finally { localStorage.clear(); }
});

/**
 * A WRITE KEEPS WHAT THE READER COULD NOT LOAD (cloud session 20, the S7-3
 * pattern on the EX library). loadExMotors drops entries that fail
 * validExMotor and reads a non-list as empty; add, delete and restore wrote
 * what it returned, so one write erased them.
 */
describe('library writes keep stored entries the loader refuses', () => {
  const KEY = 'online-openrocket.ex-motors.v1';
  const fresh = async () => { vi.resetModules(); return import('./exMotors.js'); };
  const stored = () => JSON.parse(localStorage.getItem(KEY)!) as unknown[];
  const good = () => parseEng(ENG)[0]!;
  const other = () => ({ ...good(), motorId: 'ex:other-k550w', designation: 'K551W' });
  const refused = [null, { motorId: 'ex:newer-build', designation: 'Z1', samples: 'later' }, { ...good(), motorId: 'ex:bad', totalWeightG: 'x' }];
  afterEach(() => localStorage.clear());

  it('keeps refused entries on add, delete and restore when a different backup exists', async () => {
    localStorage.setItem(`${KEY}.unreadable-backup`, 'older');
    localStorage.setItem(`${KEY}.unreadable-backup` + '.2', 'second');
    localStorage.setItem(`${KEY}.unreadable-backup` + '.3', 'third');
    localStorage.setItem(KEY, JSON.stringify([...refused, good()]));
    const ex = await fresh();
    expect(ex.addExMotors([other()]).stored).toBe(true);
    expect(stored().slice(0, 3)).toEqual(refused);
    ex.deleteExMotor(good().motorId);
    expect(stored().slice(0, 3)).toEqual(refused);
    expect(ex.loadExMotors().map(m => m.motorId)).toEqual(['ex:other-k550w']);
    ex.restoreExMotors([{ ...good(), motorId: 'ex:restored' }], []);
    expect(stored().slice(0, 3)).toEqual(refused);
    expect(ex.loadExMotors().map(m => m.motorId)).toEqual(['ex:other-k550w', 'ex:restored']);
  });

  it('lets a re-import replace the refused copy of the same motor, and a delete remove it', async () => {
    const motor = good(), second = other();
    const broken = { ...motor, totalWeightG: 'x' };
    localStorage.setItem(KEY, JSON.stringify([broken]));
    const ex = await fresh();
    ex.addExMotors([motor]);
    expect(stored()).toEqual([motor]);
    localStorage.setItem(KEY, JSON.stringify([broken, second]));
    const again = await fresh();
    again.deleteExMotor(motor.motorId);
    expect(stored()).toEqual([second]);
  });

  it.each(['{broken', '{}', 'null', '"motors"'])('copies an unreadable library %s aside, then stores a new one', async raw => {
    localStorage.setItem(KEY, raw);
    const ex = await fresh();
    const motor = good();
    const write = ex.addExMotors([motor]);
    expect(write.stored).toBe(true);
    expect(write.backedUp).toBe(true);
    expect(localStorage.getItem(`${KEY}.unreadable-backup`)).toBe(raw);
    expect(stored()).toEqual([motor]);
  });

  it('notes the copy when a design file restores its motors over an unreadable library', async () => {
    localStorage.setItem(KEY, '{broken');
    const ex = await fresh();
    const notes: string[] = [];
    ex.restoreExMotors([good()], notes);
    expect(notes).toEqual(['The stored motor library could not be read. The app kept a copy of it in this browser and started a new library.']);
    expect(localStorage.getItem(`${KEY}.unreadable-backup`)).toBe('{broken');
  });

  it('never writes over an unreadable library it cannot copy aside; the motor flies this session', async () => {
    localStorage.setItem(`${KEY}.unreadable-backup`, 'older');
    localStorage.setItem(`${KEY}.unreadable-backup` + '.2', 'second');
    localStorage.setItem(`${KEY}.unreadable-backup` + '.3', 'third');
    localStorage.setItem(KEY, '{broken');
    const ex = await fresh();
    const write = ex.addExMotors([good()]);
    expect(write.stored).toBe(false);
    expect(write.unreadable).toBe(true);
    expect(localStorage.getItem(KEY)).toBe('{broken');
    expect(localStorage.getItem(`${KEY}.unreadable-backup`)).toBe('older');
    expect(ex.getExMotor(good().motorId)?.designation).toBe('K550W');
  });

  it('rewrites a valid library byte for byte', async () => {
    const raw = JSON.stringify([good(), other()]);
    localStorage.setItem(KEY, raw);
    const ex = await fresh();
    ex.deleteExMotor('ex:not-there');
    expect(localStorage.getItem(KEY)).toBe(raw);
  });
});

it('S1c-b5 retains independently stated decimal boundaries of the nozzle range', () => {
  expect(exitDiameterFromRse(2.715, 18.1)).toEqual({ exitDiameterM: 0.002715 });
  expect(exitDiameterFromRse(7.575, 10.1)).toEqual({ exitDiameterM: 0.007575 });
  expect(exitDiameterFromRse(2.7149, 18.1)).toHaveProperty('rejected');
  expect(exitDiameterFromRse(7.5751, 10.1)).toHaveProperty('rejected');
});
