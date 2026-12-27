import { expect, it, vi } from 'vitest';
import { archiveExMotors, embeddedMotorUseBudget, MAX_EMBEDDED_MOTOR_TEXT, readArchivedExMotors } from './exMotorArchive.js';
import { jsXmlParser } from './xmlParseJs.js';
import { escapeXml } from './xmlUtil.js';
import { exToMotorSpec, parseEng } from './exMotors.js';
import { MAX_EX_MOTOR_SAMPLES, MAX_EMBEDDED_EX_MOTORS } from './exMotorLimits.js';
import { MAX_EX_ARCHIVE_BYTES } from './exMotorArchive.js';

const goodMotor = () => parseEng('T1 18 70 0 0.01 0.02 Test\n0 0\n0.1 2\n1 0')[0]!;
const archive = (raw: string, version = '1') => jsXmlParser(`<rocket><mmrexmotors version="${version}">${escapeXml(raw)}</mmrexmotors></rocket>`).documentElement;
const loadedSnapshot = (ex = goodMotor()) => {
  const { designation, diameter, length, times, thrusts, masses, cgX } = exToMotorSpec(ex, 0);
  return { designation, diameter, length, times, thrusts, masses, cgX };
};

it('Dec26:S1c-g1 saves the design with a refusal note for oversized motor text', () => {
  const ex = { ...goodMotor(), libraryMotorId: 'x'.repeat(1025) };
  const ref = { designation: ex.designation, manufacturer: ex.realManufacturer, diameter: 0.018,
    length: 0.07, delay: 0, exMotorId: ex.motorId };
  const notes: string[] = [];
  const { json, ids } = archiveExMotors([ref], notes, () => [ex]);
  expect(ids.get(ref)).toBeNull();
  expect(json).toBeNull();
  expect(notes).toEqual([expect.stringMatching(/library ID is longer than 1,024 characters; saved the design without this motor/)]);
});

it('Dec26:S1c-g1 writes known motor fields when saving', () => {
  const ex = goodMotor();
  const snapshot = loadedSnapshot(ex);
  const captured = { ...ex, extra: 'future definition field', flightSnapshot: { ...snapshot, extra: 'future snapshot field' },
    samples: ex.samples.map(sample => ({ ...sample, extra: 'future sample field' })) };
  const ref = { designation: ex.designation, manufacturer: ex.realManufacturer, diameter: 0.018,
    length: 0.07, delay: 0, exMotorId: ex.motorId, exDefinition: captured };
  const { json, ids } = archiveExMotors([ref], [], () => []);
  expect(JSON.parse(json!)).toEqual([{ ...ex, motorId: ids.get(ref), libraryMotorId: ex.motorId, flightSnapshot: snapshot }]);
});

it('OR2611-EXIT-1 archives identical design-file and library curves with their own origins', () => {
  const owned = goodMotor();
  const fromFile = { ...owned, motorId: 'ex:file-fixture', source: 'rse' as const, origin: 'design-file' as const };
  const mounted = [owned, fromFile].map(ex => ({ designation: ex.designation, manufacturer: ex.realManufacturer,
    diameter: 0.018, length: 0.07, delay: 0, exMotorId: ex.motorId, exMotorSpec: exToMotorSpec(ex, 0) }));
  const notes: string[] = [];
  const changed = { ...fromFile, samples: fromFile.samples.map(s => ({ ...s, thrust: s.thrust * 2 })) };
  const { ids, json } = archiveExMotors(mounted, notes, () => [owned, changed]);
  expect(notes.join('\n')).not.toContain('library definition');
  const read = readArchivedExMotors(archive(json!), notes);
  expect(read.size).toBe(2);
  expect(read.get(ids.get(mounted[0]!)!)).not.toHaveProperty('origin');
  expect(read.get(ids.get(mounted[1]!)!)).toMatchObject({ origin: 'design-file', samples: fromFile.samples });
});

it('round 2 #13 keeps file-motor ids recognizable across archive collisions', () => {
  const prefix = `ex:file-${'a'.repeat(32)}-`;
  const file = { ...goodMotor(), motorId: `${prefix}fixture`, source: 'rse' as const, origin: 'design-file' as const };
  const version = { ...file, samples: file.samples.map(p => ({ ...p, thrust: p.thrust * 2 })) };
  const mounts = [file, version].map(ex => ({ designation: ex.designation, manufacturer: ex.realManufacturer,
    diameter: 0.018, length: 0.07, delay: 0, exMotorId: ex.motorId, exMotorSpec: exToMotorSpec(ex, 0) }));
  const { ids } = archiveExMotors(mounts, [], () => []);
  expect(new Set(ids.values()).size).toBe(2);
  expect([...ids.values()].every(id => id?.startsWith(prefix))).toBe(true);
});

it.each(['non-finite', 'samples', 'definition', 'null'] as const)('keeps good siblings beside %s damage', kind => {
  const good = { ...goodMotor(), motorId: 'ex:good' };
  const bad = { ...goodMotor(), designation: 'Bad', motorId: 'ex:bad' };
  if (kind === 'samples') bad.samples = Array.from({ length: MAX_EX_MOTOR_SAMPLES + 1 }, () => ({ time: 0, thrust: 0 }));
  if (kind === 'definition') bad.diameter = 0;
  const raw = kind === 'non-finite' ? JSON.stringify([bad, good]).replace('"diameter":18', '"diameter":1e999')
    : JSON.stringify([kind === 'null' ? null : bad, good]);
  const notes: string[] = [];
  expect([...readArchivedExMotors(archive(raw), notes).keys()]).toEqual(['ex:good']);
  expect(notes).toHaveLength(1);
  expect(notes[0]).toContain('was not loaded:');
  expect(notes[0]).toContain('Re-import its original .eng, .rse or .txt file.');
});

it.each([
  ['mass', { totalWeightG: 1e20, propWeightG: 1e19 }],
  ['diameter', { diameter: 2_000_000 }],
  ['length', { length: 2_000_000 }],
  ['thrust', { samples: [{ time: 0, thrust: 0 }, { time: 0.1, thrust: 2e7 }, { time: 1, thrust: 0 }] }],
] as const)('HF integration: an oversized embedded motor (%s) is refused alone and good siblings load', (_kind, fields) => {
  const good = { ...goodMotor(), motorId: 'ex:good' };
  const huge = { ...goodMotor(), ...fields, designation: 'Huge', motorId: 'ex:huge' };
  const notes: string[] = [];
  expect([...readArchivedExMotors(archive(JSON.stringify([huge, good])), notes).keys()]).toEqual(['ex:good']);
  expect(notes).toHaveLength(1);
  expect(notes[0]).toContain('Huge');
  expect(notes[0]).toContain('beyond the numbers the simulator can handle');
  expect(notes[0]).toContain('choose another motor');
  expect(notes[0]).not.toContain('Re-import');
});

it('refuses every sharer of an id, even when one sharer is malformed', () => {
  for (const damaged of [false, true]) {
    const one = { ...goodMotor(), designation: 'One' };
    const two = { ...one, designation: 'Two', diameter: damaged ? 0 : one.diameter };
    const notes: string[] = [];
    expect([...readArchivedExMotors(archive(JSON.stringify([one, two, { ...goodMotor(), motorId: 'ex:third' }])), notes).keys()]).toEqual(['ex:third']);
    expect(notes).toHaveLength(2);
    expect(notes.join(' ')).toContain('shared library id');
    expect(notes[0]).toContain('One');
    expect(notes[1]).toContain('Two');
  }
});

it.each([
  ['designation', { designation: 'x'.repeat(1025) }, 'delay list is longer than 1,024 characters'],
  ['maker', { realManufacturer: 'x'.repeat(1025) }, 'delay list is longer than 1,024 characters'],
  ['delay list', { delays: '5,'.repeat(513) }, 'delay list is longer than 1,024 characters'],
  ['snapshot name', { flightSnapshot: { ...loadedSnapshot(), designation: 'x'.repeat(1025) } }, 'loaded name is longer than 1,024 characters'],
  ['motor ID', { motorId: `ex:${'x'.repeat(1022)}` }, 'motor ID is longer than 1,024 characters'],
  ['library ID', { libraryMotorId: 'x'.repeat(1025) }, 'library ID is longer than 1,024 characters'],
] as const)('Dec26:S1c-g1 refuses an embedded motor with an oversized %s before any mount copies it', (_, extra, reason) => {
  const notes: string[] = [];
  const good = { ...goodMotor(), motorId: 'ex:good', delays: '5,'.repeat(512), comment: 'kept' };
  const read = readArchivedExMotors(archive(JSON.stringify([{ ...goodMotor(), motorId: 'ex:bad', ...extra }, good])), notes);
  expect([...read.keys()]).toEqual(['ex:good']);
  expect(notes).toHaveLength(1);
  expect(notes[0]).toContain(reason);
});

it('Dec26:S1c-g1 keeps the curve and discards unknown fields at each level of an embedded motor', () => {
  const ex = goodMotor();
  const snapshot = loadedSnapshot(ex);
  const unknown = 'x'.repeat(20_000);
  const stored = { ...ex, future: unknown, flightSnapshot: { ...snapshot, extra: unknown },
    samples: ex.samples.map(sample => ({ ...sample, other: unknown })) };
  const notes: string[] = [];
  const read = readArchivedExMotors(archive(JSON.stringify([stored])), notes);
  expect(read.get(ex.motorId)).toEqual({ ...ex, flightSnapshot: snapshot });
  expect(notes).toEqual([]);
});

it('Dec26:S1c-g1 counts the stored text of a motor once for every use, up to the limit of the host', () => {
  const motor = goodMotor(), other = { ...goodMotor(), motorId: 'ex:other', designation: 'x'.repeat(1000) };
  const size = JSON.stringify(motor).length, big = JSON.stringify(other).length;
  const charge = embeddedMotorUseBudget(3 * size + big);
  const stringify = vi.spyOn(JSON, 'stringify');
  try {
    for (let use = 0; use < 3; use++) charge(motor);
    charge(other);
    expect(stringify).toHaveBeenCalledTimes(2);
  } finally { stringify.mockRestore(); }
  expect(() => charge(motor)).toThrow(/too large to open.*limit of [\d,]+ characters/);
  // The densest real motor file on hand, in every mount and configuration of a large design.
  const dense = { ...goodMotor(), samples: Array.from({ length: 24_328 }, (_, i) => ({ time: i / 10_000, thrust: 1000.1234 + i })) };
  const open = embeddedMotorUseBudget();
  expect(() => { for (let use = 0; use < 100; use++) open(dense); }).not.toThrow();
});

it('Dec26:S1c-g1 saves a design whose motor data the app could not open again, and says so', () => {
  const dense = { ...goodMotor(), samples: Array.from({ length: 24_328 }, (_, i) => ({ time: (i + 1) / 10_000, thrust: 1000.1234 + i })) };
  const ref = { designation: dense.designation, manufacturer: dense.realManufacturer, diameter: 0.018, length: 0.07, delay: 0,
    exMotorId: dense.motorId, exMotorSpec: exToMotorSpec(dense, 0) };
  const size = JSON.stringify(dense).length, fits = Math.floor(MAX_EMBEDDED_MOTOR_TEXT / size) - 1;
  const save = (uses: number) => {
    const notes: string[] = [];
    const { json } = archiveExMotors(Array<typeof ref>(uses).fill(ref), notes, () => [dense]);
    expect(JSON.parse(json!)).toHaveLength(1);
    return notes.join(' ');
  };
  expect(save(fits)).not.toContain('too large for the app to open');
  expect(save(fits + 3)).toContain('too large for the app to open the saved file again');
}, 30_000);

it('keeps an embedded motor with the largest curve and long decimals', () => {
  const samples = Array.from({ length: 2000 }, (_, i) => ({ time: i / 1999, thrust: i > 0 && i < 1999 ? 30 + Math.sin(i) : 0 }));
  const ex = { ...goodMotor(), samples, sampleMassesKg: samples.map((_, i) => 0.02 - 0.01 * i / 1999) };
  const spec = exToMotorSpec(ex, 0);
  const { exDefinition: _definition, ...flightSnapshot } = spec as typeof spec & { exDefinition?: unknown };
  const notes: string[] = [];
  expect(readArchivedExMotors(archive(JSON.stringify([{ ...ex, flightSnapshot }])), notes).size).toBe(1);
  expect(notes).toEqual([]);
});

it('retains whole-archive refusal for archive-level damage', () => {
  for (const raw of ['{', '{}', JSON.stringify(Array.from({ length: MAX_EMBEDDED_EX_MOTORS + 1 }, goodMotor)), ' '.repeat(MAX_EX_ARCHIVE_BYTES + 1)]) {
    const notes: string[] = [];
    expect(readArchivedExMotors(archive(raw), notes).size).toBe(0);
    expect(notes[0]).toContain('Embedded EX motors were refused:');
  }
  const repeated = jsXmlParser('<rocket><mmrexmotors version="1">[]</mmrexmotors><mmrexmotors version="1">[]</mmrexmotors></rocket>').documentElement;
  expect(readArchivedExMotors(repeated, []).size).toBe(0);
});

it('names a repeated duplicate designation only once', () => {
  const notes: string[] = [];
  const motor = goodMotor();
  expect(readArchivedExMotors(archive(JSON.stringify([motor, motor])), notes).size).toBe(0);
  expect(notes).toHaveLength(1);
  expect(notes[0]).toContain('shared library id');
});

it.each(['', '   ', '\n', '\u0001\u0085', '\u202e\u200b'])('names a refused blank designation (%j)', designation => {
  const notes: string[] = [];
  readArchivedExMotors(archive(JSON.stringify([{ motorId: 'ex:bad', designation }])), notes);
  expect(notes[0]).toContain('Embedded EX motor (unnamed) was not loaded:');
});

it('bounds malformed names and the number of refusal notes', () => {
  const bad = { designation: 'X\n\u202e' + 'x'.repeat(10000) };
  const notes: string[] = [];
  expect(readArchivedExMotors(archive(JSON.stringify(Array.from({ length: MAX_EMBEDDED_EX_MOTORS }, () => bad))), notes).size).toBe(0);
  expect(notes).toHaveLength(MAX_EMBEDDED_EX_MOTORS);
  expect(notes.every(n => n.length < 500 && !/[\n\u202e]/.test(n))).toBe(true);
});

it('cleans a refused embedded motor name without cutting a Unicode character', () => {
  const motor = parseEng('T1 18 70 0 0.01 0.02 Test\n0 0\n0.1 2\n1 0')[0]!;
  motor.designation = 'A\n\u2028\u202e\u200b”' + 'x'.repeat(153) + '🚀';
  motor.samples = motor.samples.map(p => ({ ...p, thrust: 0 }));
  const rocket = jsXmlParser('<rocket><mmrexmotors version="1">' + escapeXml(JSON.stringify([motor])) + '</mmrexmotors></rocket>').documentElement;
  const notes: string[] = [];
  expect(readArchivedExMotors(rocket, notes).size).toBe(0);
  expect(notes[0]).toContain('A[U+202E][U+200B][U+201D]');
  expect(notes[0]).not.toMatch(/[\r\n\u2028\u202e\u200b\ud800-\udfff]/u);
});

it.each([
  ['bidi override', '\u202e'],
  ['bidi mark', '\u061c'],
  ['C1 control', '\u0085'],
  ['line separator', '\u2028'],
])('strips a %s echoed by the embedded EX JSON parser', (_label, control) => {
  const raw = '["\u6a5f\u4f53' + control + '",]';
  let parserMessage = '';
  try { JSON.parse(raw); } catch (error) { parserMessage = (error as Error).message; }
  expect(parserMessage).toContain(control);
  const rocket = jsXmlParser('<rocket><mmrexmotors version="1">' + escapeXml(raw) + '</mmrexmotors></rocket>').documentElement;
  const notes: string[] = [];

  expect(readArchivedExMotors(rocket, notes).size).toBe(0);
  expect(notes).toHaveLength(1);
  expect(notes[0]).not.toContain(control);
  expect(notes[0]).toContain('\u6a5f\u4f53');
  expect(notes[0]).toContain('Embedded EX motors were refused:');
  expect(notes[0]).toContain('Re-import the original .eng, .rse or .txt; these motors were not loaded.');
});

it('preserves ordinary embedded EX refusal text', () => {
  const rocket = jsXmlParser('<rocket><mmrexmotors version="2">[]</mmrexmotors></rocket>').documentElement;
  const notes: string[] = [];

  expect(readArchivedExMotors(rocket, notes).size).toBe(0);
  expect(notes).toEqual(['Embedded EX motors were refused: unsupported or repeated extension. Re-import the original .eng, .rse or .txt; these motors were not loaded.']);
});
it('V257-3 resolves a shared archive source from its retained delays and discloses a first-entry fallback', () => {
  const first = { ...goodMotor(), delays: '6' };
  const later = { ...first, delays: '8', samples: first.samples.map(p => ({ ...p, thrust: p.thrust * 2 })) };
  const legacy = { designation: first.designation, manufacturer: first.realManufacturer, exMotorId: first.motorId,
    diameter: first.diameter / 1000, length: first.length / 1000, delay: 8 };
  const library = () => [first, later];
  const notes: string[] = [];
  const matched = archiveExMotors([{ ...legacy, exDelays: '8' }], notes, library);
  expect(JSON.parse(matched.json!)[0].samples).toEqual(later.samples);
  expect(notes).toEqual([]);
  const ambiguous = archiveExMotors([legacy], notes, library);
  expect(JSON.parse(ambiguous.json!)[0].samples).toEqual(first.samples);
  expect(notes.join(' ')).toContain('The first library definition was used');
  notes.length = 0;
  const missing = archiveExMotors([{ ...legacy, exMotorMissing: true }], notes, library);
  expect(missing.json).toBeNull();
  expect(notes.join(' ')).not.toContain('The first library definition was used');
});
