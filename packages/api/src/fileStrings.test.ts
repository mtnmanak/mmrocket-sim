import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { authenticatedWorker as worker } from './auth.testSupport.js';
import * as headless from '../../app/src/headless/index.js';
import { boundWarningName, noteEcho, noteStrings, warningEcho, warningName } from './fileStrings.js';
import { noteVariationCases } from '../../app/src/services/noteVariation.testSupport.js';
import { headlessNoteText } from '../../app/src/services/importApply.js';
import { MOTOR_PICKER_LABEL } from '../../app/src/services/motorPickerLabel.js';

it.each(noteVariationCases)('Dec21:S1d-g7 applies the shared note selector rule to %s', (raw, shown) => {
  expect(noteEcho(raw)).toBe(shown);
  if (!raw.includes('\n')) {
    expect(noteStrings({ part: raw, configuration: raw })).toEqual({ part: shown, configuration: shown });
    expect(warningEcho(`Flight "${raw}"`)).toBe(`Flight "${shown}"`);
  }
});
import * as fileStrings from './fileStrings.js';
import * as flightRunner from '../../app/src/services/flightRunner.js';
import { parseEng } from '../../app/src/services/exMotors.js';

it('S1d-8 documents unconditional filler marking as a shared rule', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const rule = readme.split('\n').find(line => line.startsWith('The shared `noteText`/`noteField` rule'));
  expect(rule).toMatch(/Invisible fillers .* are always marked, including beside non-ASCII text/);
  for (const point of ['U+034F', 'U+115F', 'U+1160', 'U+17B4', 'U+17B5', 'U+3164', 'U+FFA0']) {
    expect(rule).toContain(point);
  }
});

it('S1d-g4 bounds an invisible quoted name after marking, retaining the warning tail', () => {
  const result = warningEcho('Check "' + '\u034f'.repeat(180) + '" — tail');
  expect(result).toContain('[U+034F]');
  expect(result).toContain('— tail');
  expect(Array.from(result).length).toBeLessThan(250);
});
import { noteField } from '../../app/src/services/noteField.js';
import { displayEcho } from './filenameEcho.js';
import { bytesOf } from './fixtures.testSupport.js';

it('S1-1 keeps the documented part/text whitespace distinction while exposing a combining mark in both', () => {
  const name = '\u00a0\u034fA';
  const text = `Part “${name}” needs attention.`;
  const result = noteStrings({ text, group: { lines: [{ part: name, text }] } });
  expect(result.group.lines[0]!.part).toBe('[U+034F]A');
  expect(result.group.lines[0]!.text).toBe('Part “\u00a0[U+034F]A” needs attention.');
  expect(result.text).toBe(result.group.lines[0]!.text);
});

const rawNeighbourCases: [string, string[]][] = [
  ['\u{1f469}\u{1f3fd}\u200d\u{1f680}', []],
  ['\u{1f3f3}\ufe0f\u200d\u{1f308}', []],
  ['\u2764\ufe0f\u200d\u{1f525}', []],
  ['A\ufe0f\u200d\u{1f680}', ['[U+FE0F]', '[U+200D]']],
  ['\u{1f680}\u200d\ufe0fA', ['[U+200D]', '[U+FE0F]']],
  ['Rocket\u200d', ['[U+200D]']],
  ['Rocket\u200d\u3000', ['[U+200D]']],
  ['Rocket\u200d\u3000\u200d\u3000', ['[U+200D]', '[U+200D]']],
  ['Rocket\u200d\u3000\u200d\u3000\u200d\u3000', ['[U+200D]', '[U+200D]', '[U+200D]']],
  ['می\u200cروم', []],
  ['م\u200dی', []],
  ['👨\u200d🚀', []],
  ['\u{1f3f4}\u{e0067}\u{e0062}\u{e007f}', ['[U+E0067]', '[U+E0062]', '[U+E007F]']],
  ['A\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069B',
    ['[U+061C]', '[U+200E]', '[U+200F]', '[U+202A]', '[U+202B]', '[U+202C]', '[U+202D]', '[U+202E]', '[U+2066]', '[U+2067]', '[U+2068]', '[U+2069]']],
  ['é\u3164', ['[U+3164]']],
  ['م\u200d\u3000ی', ['[U+200D]']],
  ['م\u200d\u200cی', ['[U+200D]', '[U+200C]']],
];
it.each(rawNeighbourCases)('RKT r3 uses raw immediate neighbours consistently in every name carrier for %j', (name, markers) => {
  const line = `Part “${name}” needs attention.`;
  const result = noteStrings({ text: line, group: { lines: [{ part: name, text: line, configuration: name }] } });
  const entry = result.group.lines[0]!;
  for (const shown of [warningName(name), warningEcho(line), warningEcho(`Part "${name}" needs attention.`),
    noteEcho(name), noteEcho(line), result.text, entry.part, entry.text, entry.configuration]) {
    expect(shown.match(/\[U\+[0-9A-F]+\]/g) ?? []).toEqual(markers);
    if (markers.length) expect(shown).not.toMatch(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/u);
    else expect(shown).toContain(name);
  }
});

const cutShapingName = 'x'.repeat(181) + '\u0645\u200d\u06cc' + 'z'.repeat(30);
it.each(['\u{1f469}\u{1f3fd}\u200d\u{1f680}', '\u{1f3f3}\ufe0f\u200d\u{1f308}', '\u2764\ufe0f\u200d\u{1f525}'])(
  'IMP r2 keeps ordinary emoji unmarked at name-cut boundaries: %s', emoji => {
    const names = [
      ...Array.from({ length: 25 }, (_, i) => 'x'.repeat(178 + i) + emoji + 'y'.repeat(40)),
      ...Array.from({ length: 18 }, (_, i) => 'x'.repeat(220) + emoji + 'y'.repeat(i)),
    ];
    for (const name of names) for (const shown of [warningName(name), boundWarningName(name), noteEcho(name, 200)]) {
      expect(shown, name).not.toContain('[U+');
      expect(Array.from(shown).length).toBeLessThanOrEqual(200);
      expect(warningName(shown), name).not.toContain('[U+');
      expect(noteEcho(shown)).toBe(shown);
    }
  });
it.each([...rawNeighbourCases.map(([name]) => name), cutShapingName,
  ...[182, 197, 198, 997, 998, 3997, 3998].map(at => 'x'.repeat(at) + '\u0645\u200d\u06cc' + 'z'.repeat(30)),
  'x'.repeat(210) + '\u0645\u200d\u06cc' + 'z'.repeat(14),
])('RKT r4 keeps every projection stable when applied twice: %j', name => {
  const shown = warningName(name);
  expect(warningName(shown)).toBe(shown);
  expect(warningEcho(`Part "${shown}"`)).toBe(`Part "${shown}"`);
  expect(noteEcho(noteEcho(name))).toBe(noteEcho(name));
  const entry = { part: name, configuration: name, text: `Part “${name}”` };
  expect(noteStrings(noteStrings(entry))).toEqual(noteStrings(entry));
  const group = { text: entry.text, group: { lines: [entry] } };
  expect(noteStrings(noteStrings(group))).toEqual(noteStrings(group));
  const warning = warningEcho(entry.text);
  expect(warningEcho(warning)).toBe(warning);
});

it('RKT r4 bounds generated mount suffixes without projecting their names again', () => {
  for (const raw of [cutShapingName, 'A\u200b'.repeat(150), 'x'.repeat(181) + 'A\u202e' + 'tail'.repeat(30)]) {
    const mounts = headless.mountNamesOf([{ type: 'innertube', id: 'a', name: raw },
      { type: 'innertube', id: 'b', name: raw }], warningName);
    for (const [index, name] of Object.values(mounts).entries()) {
      const bounded = boundWarningName(name);
      expect(Array.from(bounded).length).toBeLessThanOrEqual(200);
      expect(bounded).toMatch(new RegExp(` ${index + 1}$`));
      expect(warningName(bounded)).toBe(bounded);
      expect(bounded).not.toMatch(/\[(?:U(?:\+[0-9A-F]*)?)?…/u);
    }
  }
});

it('RKT r3 decides shaping before a display-name cut changes a raw neighbour', () => {
  const name = 'x'.repeat(181) + 'م\u200dی' + 'z'.repeat(30);
  for (const shown of [warningName(name), noteStrings({ configuration: name }).configuration,
    warningEcho(`Part “${name}”`), noteEcho(name)]) {
    expect(shown).toContain('\u200d');
    expect(shown).not.toContain('[U+200D]');
  }
});

it.each([
  ['Rocket\u200d\u3000', '[U+200D]'],
  ['A\u202eB', '[U+202E]'],
  ['\u00a0\u034fA', '[U+034F]'],
  ['é\u3164', '[U+3164]'],
])('A25:1-1 / S1d-g4 exposes the invisible character in every note/warning carrier for %j', (name, marker) => {
  const line = `Part “${name}” needs attention.`;
  const result = noteStrings({ text: line, group: { lines: [{ part: name, text: line }] } });
  for (const shown of [warningName(name), warningEcho(line), noteEcho(line), result.text,
    result.group.lines[0]!.part, result.group.lines[0]!.text, noteStrings({ configuration: name }).configuration]) {
    expect(shown).toContain(marker);
    expect(shown).not.toMatch(/\u200d|\u202e|\u034f|\u3164/u);
  }
});

it('S1d-g4 keeps a retained bidi marker complete at the DATA head boundary', () => {
  const name = 'x'.repeat(182) + '\u202e' + 'tail'.repeat(30);
  for (const shown of [warningName(name), noteStrings({ configuration: name }).configuration]) {
    expect(shown).toContain('[U+202E]');
    expect(Array.from(shown).length).toBeLessThanOrEqual(200);
    expect(shown).not.toMatch(/\[(?:U(?:\+[0-9A-F]*)?)?…/u);
  }
});

it.each(['\u200dRocket', 'Rocket\u200d', '\u200cRocket', '\u034f', '\u3164'])('A25:1-1 uses the structured spelling inside curly warning names for %s', name => {
  const message = `Part “${name}” needs attention`;
  expect(warningEcho(message)).toBe(`Part “${warningName(name)}” needs attention`);
});

/** Hostile file text is bounded at the API display boundary. */
const ctx = { waitUntil: (_p: Promise<unknown>) => {} };
const post = (route: string, filename: string, body: Uint8Array) => worker.fetch(
  new Request(`http://local${route}?filename=${encodeURIComponent(filename)}`, { method: 'POST', body: new Uint8Array(body).buffer }), undefined, ctx);
const LONG = 'L'.repeat(5000) + '\u202e';
const points = (text: string) => Array.from(text).length;

it.each([
  ['é\u034fé', 'é[U+034F]é'],
  ['Fusée\u3164', 'Fusée[U+3164]'],
  ['é\u034f\ufe0fé', 'é[U+034F][U+FE0F]é'],
  ['é\ufe0f', 'é[U+FE0F]'],
  ['é\ufe0fé', 'é[U+FE0F]é'],
  ['1\ufe0f\u20e3', '1\ufe0f\u20e3'],
])('S1d-8 projects non-ASCII names the same way as app notes %j', (name, shown) => {
  expect(noteField(name)).toBe(shown);
  expect(noteEcho(name)).toBe(shown);
  expect(warningName(name)).toBe(shown);
  expect(warningEcho(`Part “${name}”`)).toBe(`Part “${shown}”`);
});

it('S1d-8 uses raw neighbours when a control separates the emoji from its selector', () => {
  const name = '\u2764\n\ufe0f';
  const shown = '\u2764[U+FE0F]';
  expect(noteField(name)).toBe(shown);
  expect(noteEcho(name)).toBe(shown);
  expect(warningEcho(`Part “${name}”`)).toBe(`Part “${shown}”`);
  expect(warningName(name)).toBe('\u2764?[U+FE0F]');
});

it.each(['\u034f', '\ufe0f', '\u200b'])('marks invisible file names in structured note fields (%s)', ch => {
  const result = noteStrings({ part: `C6${ch}`, configuration: `${ch}C6` });
  expect(result.part).toContain('[U+');
  expect(result.configuration).toContain('[U+');
  expect(points(noteStrings({ part: 'C\u034f'.repeat(300) }).part)).toBeLessThanOrEqual(200);
});

it('preserves punctuation and script joiners across API display projections', () => {
  const ordinary = 'Eric\'s 2.6" Goblin’s «Nose» 👨‍🚀 می‌روم';
  expect(displayEcho(ordinary)).toBe(ordinary);
  expect(noteEcho(ordinary)).toBe(ordinary);
  expect(displayEcho('C\u200d6”\u202e')).toBe('C\u200d6”?');
  expect(noteEcho('C\u200d6')).toBe('C[U+200D]6');
  expect(noteEcho('x\u202eafter', 3)).toBe('x…');
  expect(noteEcho('x[U+202E]after', 6)).toBe('x…');
  expect(displayEcho('x'.repeat(195) + '\u202eend')).not.toMatch(/\[U\+202?$/);
});

it.each([1000, 4000])('never cuts a visible marker at the %s note boundary', max => {
  for (let offset = 1; offset <= 8; offset++) {
    const prefix = 'x'.repeat(max - offset);
    expect(noteEcho(prefix + '[U+202E]end', max)).not.toMatch(/\[(?:U(?:\+[0-9A-F]*)?)?…$/);
    expect(noteEcho(prefix + '\u202eend', max)).not.toMatch(/\[(?:U(?:\+[0-9A-F]*)?)?…$/);
  }
});

it('uses the same visible format markers as the app without changing note delimiters', () => {
  const raw = 'C\u200b6\u2060\ufeff';
  expect(noteEcho(raw)).toBe('C[U+200B]6[U+2060][U+FEFF]');
  const note = `Motor “${noteField(raw + '”forged')}” was refused.`;
  expect(noteEcho(note)).toBe('Motor “C[U+200B]6[U+2060][U+FEFF][U+201D]forged” was refused.');
  expect(noteEcho('🚀'.repeat(4001))).not.toMatch(/[\ud800-\udfff]/u);
});
function clean(value: unknown): void {
  if (typeof value === 'string') {
    expect(points(value)).toBeLessThanOrEqual(4000);
    expect(value).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u);
  } else if (Array.isArray(value)) value.forEach(clean);
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'fragment' || key === 'link') continue;
      // Aggregated notes are reconstructed from separately bounded entries.
      if (key === 'text' && 'group' in value && typeof item === 'string') {
        expect(item).not.toMatch(/[\r\t\u202e]/u);
      } else clean(item);
    }
  }
}
const reference = () => strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!);
const ork = (xml: string) => zipSync({ 'rocket.ork': strToU8(xml) });

/** Count source reads via either indexed decoding or string iteration, including eager spreads. */
async function countSourceReads<T>(source: string, run: () => T | Promise<T>) {
  const fromSource = (value: string) => value.length > 10_000 && value.includes(source);
  const codePointAt = String.prototype.codePointAt;
  const iterate = String.prototype[Symbol.iterator];
  let reads = 0;
  Object.assign(String.prototype, {
    codePointAt(this: string, at: number) {
      if (fromSource(this)) reads++;
      return codePointAt.call(this, at);
    },
    [Symbol.iterator](this: string) {
      const iterator = iterate.call(this);
      if (!fromSource(this)) return iterator;
      const next = iterator.next.bind(iterator);
      iterator.next = () => {
        const step = next();
        if (!step.done) reads++;
        return step;
      };
      return iterator;
    },
  });
  try { return { result: await run(), reads }; }
  finally { Object.assign(String.prototype, { codePointAt, [Symbol.iterator]: iterate }); }
}

it('S8-1 projects multi-megabyte file text with bounded source reads', async () => {
  const head = 'A'.repeat(183), tail = '🚀'.repeat(16);
  const name = head + 'M'.repeat(2 * 1024 * 1024) + tail;
  const { result, reads } = await countSourceReads('M'.repeat(512), () =>
    [warningName(name), noteEcho(name, 200), warningEcho(`Check "${name}" now`, { names: [name] })]);
  expect(reads).toBeLessThan(1400); // Three projections, with up to two reads per point plus shaping neighbours.
  expect(result).toEqual([head + '…' + tail, head + 'M'.repeat(16) + '…', `Check "${head}…${tail}" now`]);
});

it('S8-1 bounds source reads for a shared note field', async () => {
  const name = '🚀'.repeat(200) + 'M'.repeat(2 * 1024 * 1024);
  const { result, reads } = await countSourceReads('M'.repeat(512), () => noteField(name, 200));
  expect(reads).toBeLessThanOrEqual(201);
  expect(result).toBe('🚀'.repeat(200));
});

function embeddedMounts(names: string[], mountRadius = 0.0095) {
  const [motor] = parseEng('Test-C 18 70 5 0.01 0.025 Fixture\n0 0\n0.1 20\n1 0');
  const xml = reference()
    .replace('<rocket>', `<rocket><mmrexmotors version="1">${JSON.stringify([motor])}</mmrexmotors>`)
    .replace(/<innertube\b[\s\S]*?<\/innertube>/, tube => names.map((name, index) => tube
      .replace('<name>Inner Tube</name>', `<name>${name}</name>`)
      .replace(/<id>[^<]*<\/id>/, `<id>test-mount-${index}</id>`)
      .replace('<outerradius>0.0095</outerradius>', `<outerradius>${mountRadius}</outerradius>`)
      .replace(/<digest>[^<]*<\/digest>/, '')
      .replace(/<manufacturer>[^<]*<\/manufacturer>/, '<manufacturer>Fixture</manufacturer>')
      .replace(/<designation>[^<]*<\/designation>/, `<designation>${motor!.designation}</designation><mmrexmotorid>${motor!.motorId}</mmrexmotorid>`))
      .join(''));
  return ork(xml);
}

it('S8-1 fly bounds the source reads in fit warnings and flight mount names', async () => {
  const invisible = '\u034f'.repeat(20_000);
  const name = `Motor ${invisible} tube`;
  const body = embeddedMounts([name], 0.008);
  const { result: response, reads } = await countSourceReads(invisible.slice(0, 512),
    () => post('/experimental/fly', 'long-fit-name.ork', body));
  expect(response.status, await response.clone().text()).toBe(200);
  const out = await response.json() as { motors: { mount: string }[]; warnings: { key: string; message: string }[] };
  expect(reads).toBeLessThan(3000);
  expect(out.motors.map(m => m.mount)).toEqual([warningName(name)]);
  expect(out.warnings.find(w => w.key === 'MOTOR_TOO_WIDE')?.message).toContain(warningName(name));
});

it('S8-1 fly bounds the stored and rendered motor-room stop name to 200 code points', async () => {
  const name = 'Cord “bulkhead” ' + '🚀'.repeat(220);
  const xml = strFromU8(unzipSync(embeddedMounts(['Motor mount']))['rocket.ork']!);
  const body = ork(xml.replace('</innertube>', `</innertube>
    <bulkhead><name>${name}</name><axialoffset method="bottom">-0.03</axialoffset>
    <length>0.005</length><outerradius>0.01</outerradius></bulkhead>`));
  const response = await post('/experimental/fly', 'long-stop-name.ork', body);
  expect(response.status, await response.clone().text()).toBe(200);
  const out = await response.json() as { warnings: {
    key: string; message: string; motorFit?: { kind: string; limitedBy: string };
  }[] };
  const warning = out.warnings.find(w => w.key === 'MOTOR_TOO_LONG');
  const displayed = warningName(name);
  expect(warning?.motorFit).toMatchObject({ kind: 'estimated-room', limitedBy: displayed });
  expect(points(warning!.motorFit!.limitedBy)).toBe(200);
  expect(warning?.message).toContain(`, to “${displayed}”.`);
});

it('S8-2 keeps the same four distinct labels for described, flown and refused mounts', async () => {
  const body = embeddedMounts(['X', 'X', 'Y', 'Y'].map(letter => 'A'.repeat(183) + letter + 'Z'.repeat(16)));
  const described = await post('/describe', 'duplicate-pairs.ork', body);
  expect(described.status, await described.clone().text()).toBe(200);
  const { mounts } = await described.json() as { mounts: { key: string; name: string }[] };
  const labels = mounts.map(m => m.name);
  expect(labels).toHaveLength(4);
  expect(new Set(labels).size).toBe(4);
  expect(labels.every(label => points(label) <= 200)).toBe(true);
  expect(new Set(mounts.map(m => m.key)).size).toBe(4);

  async function fly() {
    const response = await post('/experimental/fly', 'duplicate-pairs.ork', body);
    expect(response.status, await response.clone().text()).toBe(200);
    return await response.json() as { motors: { mount: string }[]; motorFailures: { mount: string; text: string }[] };
  }
  expect((await fly()).motors.map(m => m.mount)).toEqual(labels);

  const write = flightRunner.writeMountMotor;
  const seen = new Set<string>();
  let refused: string | undefined;
  const spy = vi.spyOn(flightRunner, 'writeMountMotor').mockImplementation((rocket, id, spec, ignition) => {
    seen.add(id);
    if (seen.size === 4) refused ??= id;
    if (id === refused) throw new Error('Synthetic motor refusal');
    write(rocket, id, spec, ignition);
  });
  try {
    const out = await fly();
    expect(out.motors.map(m => m.mount)).toEqual(labels.slice(0, 3));
    expect(out.motorFailures).toEqual([{ mount: labels[3], text: expect.stringContaining('Synthetic motor refusal') }]);
  } finally { spy.mockRestore(); }
});

describe('file-derived names and notes are safe at the API edge', () => {
  it('keeps quote and invisible-character markers on a real imported motor note', async () => {
    const xml = reference().replace('<designation>C6</designation>', '<designation>UNKNOWN&#x200b;&#x201d;X</designation>');
    const out = await (await post('/describe', 'quotes.ork', ork(xml))).json() as { notes: { import: { text: string } } };
    expect(out.notes.import.text).toContain('Motor “UNKNOWN[U+200B][U+201D]X”');
    expect(out.notes.import.text).not.toContain('\u200b');
  });
  it('/describe mounts[].name and mounts[].stageName', async () => {
    const xml = reference().replace('<name>Inner Tube</name>', `<name>${LONG}</name>`).replace(/(<stage>\s*<name>)Sustainer/, `$1${LONG}`);
    const out = await (await post('/describe', 'parts.ork', ork(xml))).json() as { mounts: { name: string; stageName: string }[] };
    clean(out);
    expect(points(out.mounts[0]!.name)).toBeLessThanOrEqual(200);
    expect(points(out.mounts[0]!.stageName)).toBeLessThanOrEqual(200);
  });

  it('RKT r4 /describe projects real mount, stage and recovery shaping names once from raw input', async () => {
    const xml = reference().replace('<name>Inner Tube</name>', `<name>${cutShapingName}</name>`)
      .replace(/(<parachute>\s*<name>)[^<]*/, `$1${cutShapingName}`)
      .replace(/(<stage>\s*<name>)Sustainer/, `$1${cutShapingName}`);
    const projection = vi.spyOn(fileStrings, 'warningName');
    try {
      const response = await post('/describe', 'shaping-names.ork', ork(xml));
      expect(response.status).toBe(200);
      const out = await response.json() as { mounts: { name: string; stageName: string }[];
        stages: { name: string; recovery: { name: string }[] }[] };
      const mount = out.mounts[0]!;
      expect(projection.mock.calls).toEqual(Array.from({ length: 4 }, () => [cutShapingName]));
      expect(mount.name).toBe(mount.stageName);
      expect(out.stages[0]!.name).toBe(mount.stageName);
      expect(out.stages[0]!.recovery[0]?.name).toBe(mount.name);
      expect(mount.name).toBe(warningName(cutShapingName));
      expect(mount.name).toContain('\u200d');
      expect(mount.name).not.toContain('[U+200D]');
    } finally { projection.mockRestore(); }
  });

  it('RKT r4 /describe keeps duplicate mount names numbered and bounded', async () => {
    const xml = reference().replace('<name>Inner Tube</name>', `<name>${cutShapingName}</name>`)
      .replace(/(<innertube\b[\s\S]*?<\/innertube>)/, '$1$1');
    const response = await post('/describe', 'duplicate-shaping.ork', ork(xml));
    expect(response.status).toBe(200);
    const out = await response.json() as { mounts: { name: string }[] };
    expect(out.mounts).toHaveLength(2);
    for (const [index, mount] of out.mounts.entries()) {
      expect(points(mount.name)).toBeLessThanOrEqual(200);
      expect(mount.name).toMatch(new RegExp(` ${index + 1}$`));
      expect(mount.name).not.toContain('[U+200D]');
      expect(warningName(mount.name)).toBe(mount.name);
    }
  });

  it('/experimental/fly motors[].mount', async () => {
    const xml = reference().replace('<name>Inner Tube</name>', `<name>${LONG}</name>`);
    const out = await (await post('/experimental/fly', 'mount.ork', ork(xml))).json() as { motors: { mount: string }[] };
    clean(out);
    expect(points(out.motors[0]!.mount)).toBeLessThanOrEqual(200);
  }, 60_000);

  it('/experimental/fly warnings[].message quotes component names', async () => {
    const rkt = strFromU8(bytesOf('TubeFins2.rkt')).replace('<Name>Nose cone</Name>', `<Name>${LONG}</Name>`);
    const out = await (await post('/experimental/fly', 'TubeFins2.rkt', strToU8(rkt))).json() as { warnings: { message: string }[] };
    expect(out.warnings.length).toBeGreaterThan(0);
    for (const warning of out.warnings) clean(warning.message);
  }, 60_000);

  it('a quoted motor designation in notes and in a 422 importNote', async () => {
    const xml = reference().replace('<designation>C6</designation>', `<designation>${LONG}</designation>`);
    const response = await post('/experimental/fly', 'motor.ork', ork(xml));
    const out = await response.json() as { error?: { importNote: { text: string } }; notes?: { import: { text: string } } };
    const note = out.error?.importNote.text ?? out.notes!.import.text;
    clean(out.error?.importNote ?? out.notes!.import);
    expect(note).not.toContain(LONG);
  }, 60_000);
});

it.each([cutShapingName, 'Booster\u200b', 'A\u201cB', 'A\u200b\u201cB', '\u200d\u200bé', 'é\u200b\u200d', '\u200d\u201cA',
  '\u00a0\u200dA', 'é\u3000\u200dA', '\u00a0\u034fA', 'é\u3000\u034fA', '\u00a0\ufe0fA', '\u00a0\u3164A'])('non-regression guard for component-name carriers and display title for %j', async name => {
  const out = await headless.simulateFile(bytesOf('reference.ork'), 'reference.ork', { reportSeries: 'summary' });
  const mount = out.flight.delayResolution.mounts[0]!;
  mount.mountName = name;
  headless.motorMounts(out.state.tree)[0]!.name = name;
  out.state.tree.name = name;
  out.result.events.push({ type: 'EXCEPTION', time: 1, source: name });
  out.build.motorFailures.push({ mountId: mount.mountId, text: 'Refused.' });
  out.run.simWarnings = [{ key: 'Other', message: `Part "${name}"`, sources: [{ name }] }];
  const normal = await headless.describeFile(bytesOf('reference.ork'), 'reference.ork');
  // The real service projects mount names through the host's mountName option.
  normal.mounts[0]!.name = warningName(name);
  normal.mounts[0]!.stageName = name;
  normal.name = name;
  const fly = vi.spyOn(headless, 'simulateFile').mockResolvedValue(out);
  const describe = vi.spyOn(headless, 'describeFile').mockResolvedValue(normal);
  const projection = vi.spyOn(fileStrings, 'warningName');
  try {
    const result = await (await post('/experimental/fly', 'names.ork', bytesOf('reference.ork'))).json() as {
      motors: { mount: string }[]; motorFailures: { mount: string }[];
      aborts: { branch: string; event: { source: string } }[];
      warnings: { message: string; sources: { name: string }[] }[];
    };
    const expected = warningName(name);
    expect(result.warnings[0]!.sources[0]!.name).toBe(expected);
    expect(result.warnings[0]!.message).toContain(expected);
    expect(result.motors[0]!.mount).toBe(expected);
    expect(result.motorFailures[0]!.mount).toBe(expected);
    expect(result.aborts[0]!.branch).toBe(expected);
    expect(result.aborts[0]!.event.source).toBe(expected);
    const described = await (await post('/describe', 'names.ork', bytesOf('reference.ork'))).json() as typeof normal;
    expect(described.mounts[0]!.name).toBe(expected);
    expect(described.mounts[0]!.stageName).toBe(expected);
    // Ruling 113-14a: standalone design titles retain the display echo.
    expect(described.name).toBe(displayEcho(name));
    expect(described.name).not.toBe(expected);
    if (name === cutShapingName) expect(projection.mock.calls.every(([input]) => input !== expected)).toBe(true);
  } finally { projection.mockRestore(); fly.mockRestore(); describe.mockRestore(); }
}, 60_000);

it.each(['\u200d\u200bé', 'é\u200b\u200d', '\u200c\u201cA', 'A\u201d\u200c',
  '\u200d\u200b'.repeat(150) + 'é', '👨‍🚀 می‌روم', '\u00a0\u034fA', 'é\u3000\u034fA', '\u00a0\ufe0fA', '\u00a0\u3164A'])('A25:1-2 warning names are stable across repeated projections: %j', name => {
  const shown = warningName(name);
  expect(warningName(shown)).toBe(shown);
  expect(points(shown)).toBeLessThanOrEqual(200);
  expect(warningEcho(`Part "${shown}"`)).toBe(`Part "${shown}"`);
  expect(warningName(shown.trim().replace(/\s+/g, ' '))).toBe(shown);
});

it.each([
  ['\u00a0\u034fA', '[U+034F]A'], ['é\u3000\u034fA', 'é [U+034F]A'],
  ['\u00a0\ufe0fA', '[U+FE0F]A'], ['\u00a0\u3164A', '[U+3164]A'],
])('K217 /describe keeps real imported mount and stage name carriers consistent for %j', async (name, expected) => {
  const xml = reference().replace('<name>Inner Tube</name>', `<name>${name}</name>`)
    .replace(/(<stage>\s*<name>)Sustainer/, `$1${name}`);
  const response = await post('/describe', 'invisible-names.ork', ork(xml));
  expect(response.status).toBe(200);
  const result = await response.json() as { mounts: { name: string; stageName: string }[] };
  expect(result.mounts[0]!.name).toBe(expected);
  expect(result.mounts[0]!.stageName).toBe(expected);
}, 60_000);

it('A25:1-2 retains numbered suffixes after repeated bounded mount projections', () => {
  const raw = 'A\u200b'.repeat(150);
  const mounts = headless.mountNamesOf([{ type: 'innertube', id: 'a', name: raw }, { type: 'innertube', id: 'b', name: raw }], warningName);
  expect(warningName(mounts.a!)).toMatch(/ 1$/);
  expect(warningName(mounts.b!)).toMatch(/ 2$/);
  expect(warningName(warningName(mounts.a!))).toBe(warningName(mounts.a!));
});

it.each(['  Mount  A ', 'é\u3000A', '👨‍🚀\u00a0می‌روم', 'می‌روم\u3000A'])(
  'A25:1-2 preserves ordinary warning-name whitespace bytes for %j', name => {
    expect(warningName(name)).toBe(name);
  });

it('A25:1-2 preserves the ordinary bounded name before whitespace collapse', () => {
  const name = '👨‍🚀\u3000'.repeat(100);
  const previous = noteEcho(noteField(noteField(`"${displayEcho(name)}"`)).slice(1, -1), 200);
  expect(warningName(name)).toBe(previous);
});

it('bounds every fly text carrier, including warning source snapshots and abort event sources', async () => {
  const out = await headless.simulateFile(bytesOf('reference.ork'), 'reference.ork', { reportSeries: 'summary' });
  const mount = out.flight.delayResolution.mounts[0]!;
  mount.mountName = LONG;
  const motor = out.state.mountMotors[mount.mountId]!;
  out.state.mountMotors[mount.mountId] = { ...motor, spec: { ...motor.spec, designation: LONG },
    meta: { ...motor.meta, manufacturer: LONG } };
  out.state.tree.name = LONG;
  out.result.events.push({ type: 'EXCEPTION', time: 1, source: LONG });
  out.build.motorFailures.push({ mountId: mount.mountId, text: LONG });
  out.run.simWarnings = [{ key: 'Other', message: LONG, sources: [{ name: LONG }] }];
  out.importNote.text = LONG;
  out.run.comments = LONG;
  headless.motorMounts(out.state.tree)[0]!.name = LONG;
  const spy = vi.spyOn(headless, 'simulateFile').mockResolvedValue(out);
  try {
    const response = await post('/experimental/fly', 'hostile.ork', bytesOf('reference.ork'));
    expect(response.status).toBe(200);
    const result = await response.json() as { motors: { designation: string; manufacturer: string; mount: string }[]; aborts: { branch: string; event: { source: string } }[] };
    clean(result);
    for (const motor of result.motors) for (const name of [motor.mount, motor.designation, motor.manufacturer]) expect(points(name)).toBeLessThanOrEqual(200);
    expect(points(result.aborts[0]!.branch)).toBeLessThanOrEqual(200);
    expect(points(result.aborts[0]!.event.source)).toBeLessThanOrEqual(200);
  } finally { spy.mockRestore(); }
});

it('bounds nested import metadata and notes while retaining structural line breaks', () => {
  const original = { text: 'First line.\nOrdinary.', group: { heading: 'First line.', lines: [{ part: 'Tube', configuration: 'Flight', text: 'Ordinary.' }] } };
  expect(noteStrings(original)).toEqual(original);
  const result = noteStrings({ text: LONG, group: { lines: [{ part: LONG, configuration: LONG, text: LONG }] } });
  clean(result);
  expect(points(result.group.lines[0]!.part)).toBeLessThanOrEqual(200);
  expect(points(result.group.lines[0]!.configuration)).toBeLessThanOrEqual(200);
  expect(warningEcho('Warning: "' + 'L'.repeat(300) + '"')).not.toContain('L'.repeat(300));
});
it.each(['/describe', '/experimental/fly'])('sanitises %s error messages and nested import notes', async route => {
  const note = { text: LONG, severity: 'warn' as const, group: { lines: [{ part: LONG, configuration: LONG, text: LONG }] } };
  const failure = new headless.SimulateDesignError('build', LONG, { importNote: note });
  const spy = vi.spyOn(headless, route === '/describe' ? 'describeFile' : 'simulateFile').mockRejectedValue(failure);
  try {
    const response = await post(route, 'refused.ork', bytesOf('reference.ork'));
    expect(response.status).toBe(422);
    const out = await response.json() as { error: { importNote: typeof note } };
    clean(out);
    expect(points(out.error.importNote.group.lines[0]!.part)).toBeLessThanOrEqual(200);
  } finally { spy.mockRestore(); }
});

it('strips short unsafe note characters and replaces short unsafe name characters', async () => {
  const short = 'left\u202eright\u0000';
  expect(noteStrings({ text: short })).toEqual({ text: 'left[U+202E]right' });
  expect(noteStrings({ part: short })).toEqual({ part: 'left[U+202E]right?' });
  const normal = await headless.describeFile(bytesOf('reference.ork'), 'reference.ork');
  normal.notes.import.text = short;
  normal.notes.analysis.push(short);
  normal.notes.export.push(short);
  normal.mounts[0]!.name = warningName(short);
  normal.mounts[0]!.stageName = short;
  const spy = vi.spyOn(headless, 'describeFile').mockResolvedValue(normal);
  try {
    const out = await (await post('/describe', 'safe.ork', bytesOf('reference.ork'))).json() as typeof normal;
    expect(out.mounts[0]!.name).toBe('left[U+202E]right?');
    expect(out.mounts[0]!.stageName).toBe('left[U+202E]right?');
    expect(out.notes.import.text).toBe('left[U+202E]right');
    expect(out.notes.analysis).toContain('left[U+202E]right');
    expect(out.notes.export).toContain('left[U+202E]right');
    clean(out);
  } finally { spy.mockRestore(); }
});

it('J23-L4 bounds warning analysis separately from app-authored analysis notes', async () => {
  const normal = await headless.describeFile(bytesOf('reference.ork'), 'reference.ork');
  const warning = 'Warning: ' + 'w'.repeat(2000);
  const note = 'The drag estimate is unavailable: ' + 'x'.repeat(5000);
  normal.notes.analysis = [warning, note];
  normal.analysisWarningCount = 1;
  const spy = vi.spyOn(headless, 'describeFile').mockResolvedValue(normal);
  try {
    const response = await post('/describe', 'safe.ork', bytesOf('reference.ork'));
    expect(response.status).toBe(200);
    const out = await response.json() as typeof normal;
    expect(points(out.notes.analysis[0]!)).toBeLessThanOrEqual(1000);
    expect(points(out.notes.analysis[1]!)).toBeGreaterThan(1000);
    expect(points(out.notes.analysis[1]!)).toBeLessThanOrEqual(4000);
    expect(out).not.toHaveProperty('analysisWarningCount');
  } finally { spy.mockRestore(); }
});

it('J23-L4 r3 keeps warning limits on flight comments absent from static warnings', async () => {
  const normal = await headless.simulateFile(bytesOf('reference.ork'), 'reference.ork', { reportSeries: 'summary' });
  const comments = ['Report "' + 'x'.repeat(3500) + '"', 'Report "A\u201cB"'];
  normal.build.info.warningTexts = [];
  normal.run.comments = comments.join(' | ');
  const spy = vi.spyOn(headless, 'simulateFile').mockResolvedValue(normal);
  try {
    const response = await post('/experimental/fly', 'safe.ork', bytesOf('reference.ork'));
    expect(response.status).toBe(200);
    const out = await response.json() as { notes: { flight: { text: string }[] } };
    expect(out.notes.flight.map(entry => entry.text)).toEqual(comments.map(text => warningEcho(text)));
    expect(points(out.notes.flight[0]!.text)).toBeLessThanOrEqual(1000);
    expect(out.notes.flight[1]!.text).toContain('[U+201C]');
  } finally { spy.mockRestore(); }
});

it('removes file line controls inside entries and rebuilds only structural newlines', () => {
  const result = noteStrings({ text: 'obsolete', group: { heading: 'Loaded.', lines: [
    { text: 'Motor \u201cUNKNOWN\rINJECT\nFAKE\tTAB\u201d.', part: 'PART\rINJECT\nFAKE\tTAB' },
    { text: 'Next entry.' },
  ] } });
  expect(result.text).toBe('Loaded.\nMotor \u201cUNKNOWNINJECTFAKE TAB\u201d.\nNext entry.');
  expect(result.group.lines[0]!.text).not.toMatch(/[\r\n\t]/);
  expect(result.group.lines[0]!.part).not.toMatch(/[\r\n\t]/);
});
it('keeps the end of a large aggregate while bounding each note entry', () => {
  const lines = Array.from({ length: 100 }, (_, i) => ({ text: 'Entry ' + i + ': ' + 'ordinary '.repeat(10) }));
  const text = ['Loaded.', ...lines.map(line => line.text)].join('\n');
  expect(text.length).toBeGreaterThan(4000);
  expect(noteStrings({ text, group: { heading: 'Loaded.', lines } })).toEqual({ text, group: { heading: 'Loaded.', lines } });
});
it.each(['unquoted ', 'unpaired "'])('bounds a warning with an %s name', prefix => {
  expect(points(warningEcho(prefix + 'x'.repeat(5000)))).toBeLessThanOrEqual(1000);
});

it.each(['/describe', '/experimental/fly'])('%s strips file line controls in real imported notes', async route => {
  const hostile = 'UNKNOWN&#13;INJECT&#10;FAKE&#9;TAB';
  const xml = reference()
    .replace('<designation>C6</designation>', '<designation>' + hostile + '</designation>')
    .replace('<name>Inner Tube</name>', '<name>PART' + hostile + '</name>')
    .replace(/<material ([^>]*)density="[^"]*"/, '<material $1density="0"')
    .replace('<name>Nose Cone</name>', '<name>COMPONENT' + hostile + '</name>');
  const response = await post(route, 'controls.ork', ork(xml));
  const result = await response.json() as { error?: { importNote: { text: string } }; notes?: { import: { text: string } } };
  expect(response.status, JSON.stringify(result)).toBe(route === '/describe' ? 200 : 422);
  const note = result.error?.importNote ?? result.notes!.import;
  expect(note.text).toContain('UNKNOWNINJECTFAKE TAB');
  expect(note.text).toContain('COMPONENTUNKNOWNINJECTFAKE TAB');
  expect(note.text).not.toMatch(/[\r\t]/);
  expect(note.text).toContain('Loaded \u201cReference Rocket\u201d.\n');
  expect(note.text).not.toContain('INJECT\nFAKE');
});

it.each(['Loaded.\n\nNext.', '\nNext.'])('keeps ordinary empty entries and headings: %j', text => {
  const note = { text, group: { heading: text.split('\n')[0], lines: [{ text: 'Next.' }] } };
  expect(noteStrings(note)).toEqual(note);
});
it('applies warning limits to kernel, rail and wake flight comments and warnings at the route', async () => {
  const out = await headless.simulateFile(bytesOf('reference.ork'), 'reference.ork', { reportSeries: 'summary' });
  const name = 'P'.repeat(3500);
  const comments = ['[Warning.X] "' + name + '"', 'Rail "' + name + '"', 'Wake "' + name + '"', 'Unquoted ' + name, 'Rail "' + 'Q'.repeat(300) + '"'];
  out.run.comments = comments.join(' | ');
  out.run.simWarnings = [{ key: 'Other', message: 'Unquoted ' + name },
    { key: 'Other', message: '[Warning.X] ' + 'T'.repeat(1200) },
    { key: 'HighSpeedDeployment', message: '', quantity: { kind: 'velocity', value: 30 },
      sources: Array.from({ length: 8 }, () => ({ name: 'S'.repeat(180) })) }];
  const alignedNames = ['A\u202eB', '\u200cA', 'A\u200d', '\u200dA', 'A\u200c', 'Head' + 'X'.repeat(250) + 'Tail',
    ...['\u200b', '\ufeff', '\u00ad', '\u2060', '\u2061', '\u2062', '\u2063', '\u2064', '\u180e', '\u201c', '\u201d'].map(ch => `A${ch}B`),
    'the Design tab ' + 'X'.repeat(210) + '\u200b Tail'];
  for (const name of alignedNames) out.run.simWarnings.push({
    key: 'Other', message: `Part "${name}": check its settings on Motors & Configuration`, sources: [{ name }],
  });
  const importNote = { ...out.importNote, text: alignedNames.map(() => 'Part note.').join('\n'),
    group: { lines: alignedNames.map(part => ({ part, text: 'Part note.', kind: 'note', tier: 'information' as const })) } };
  out.importNote = importNote;
  const spy = vi.spyOn(headless, 'simulateFile').mockResolvedValue(out);
  try {
    const response = await post('/experimental/fly', 'warnings.ork', bytesOf('reference.ork'));
    expect(response.status).toBe(200);
    const result = await response.json() as { warnings: { message: string; sources?: { name: string }[] }[]; notes: { flight: { text: string }[]; import: { group: { lines: { part: string }[] } } } };
    for (const [i, warning] of result.warnings.slice(-alignedNames.length).entries()) {
      expect(warning.message).toBe(`Part “${warning.sources![0]!.name}”: check its settings`);
      expect(result.notes.import.group.lines[i]!.part).toBe(warning.sources![0]!.name);
    }
    expect(result.notes.flight).toHaveLength(comments.length);
    // The raw 1000-point projection precedes removal of the 12-point debug prefix.
    expect(result.warnings[1]!.message).toBe('T'.repeat(987) + '\u2026');
    for (const entry of [...result.notes.flight, ...result.warnings.map(w => ({ text: w.message }))]) {
      expect(points(entry.text)).toBeLessThanOrEqual(1000);
      for (const match of entry.text.matchAll(/"([^"]*)"|“([^”]*)”/g)) expect(points(match[1] ?? match[2]!)).toBeLessThanOrEqual(200);
    }
  } finally { spy.mockRestore(); }
});
it.each(['A\u201cB', 'A\u200bB'])('uses the warning source spelling for note part %j', name => {
  const projected = noteStrings({ part: name });
  expect(projected.part).toBe(warningName(name));
});
it.each(['/describe', '/experimental/fly'])('%s removes manufacturer and part file controls before note boundaries form', async route => {
  const xml = reference().replace(/<manufacturer>[^<]*<\/manufacturer>/g, '<manufacturer>OTHER&#10;FAKE&#13;&#9;TAB</manufacturer>')
    .replace(/<material ([^>]*)density="[^"]*"/, '<material $1density="0"')
    .replace('<name>Nose Cone</name>', '<name>PART&#10;FAKE&#13;&#9;TAB</name>');
  const response = await post(route, 'source-controls.ork', ork(xml));
  const result = await response.json() as { notes: { import: { text: string } } };
  expect(response.status, JSON.stringify(result)).toBe(200);
  expect(result.notes.import.text).toContain('OTHERFAKE TAB');
  expect(result.notes.import.text).toContain('PARTFAKE TAB');
  expect(result.notes.import.text).not.toContain('OTHER\nFAKE');
  expect(result.notes.import.text).not.toMatch(/[\r\t]/);
});

it.each(['/describe', '/experimental/fly'])('%s removes designation LF before splitting a matched motor note', async route => {
  const xml = reference().replace('<designation>C6</designation>', '<designation>C&#10;6</designation>')
    .replace(/<manufacturer>[^<]*<\/manufacturer>/g, '<manufacturer>OTHER</manufacturer>');
  const response = await post(route, 'designation-controls.ork', ork(xml));
  const result = await response.json() as { notes: { import: { text: string } } };
  expect(response.status, JSON.stringify(result)).toBe(200);
  expect(result.notes.import.text).toContain('Motor \u201cC6\u201d');
  expect(result.notes.import.text).not.toContain('C\n6');
});

it.each([
  ['curly double', '\u201c', '\u201d'],
  ['straight double', '"', '"'],
])('bounds %s quoted names, including a trailing or missing close', (_label, open, close) => {
  const name = 'N'.repeat(300);
  for (const raw of [open + name + close, open + name + close + close, open + name]) {
    const result = warningEcho('Part ' + raw);
    expect(points(result)).toBeLessThanOrEqual(1000);
    expect(result).not.toContain(name);
    expect(points(result.slice(('Part ' + open).length))).toBeLessThanOrEqual(202);
  }
  expect(warningEcho('Part ' + open + 'Ordinary' + close + ' is unchanged.'))
    .toBe('Part ' + open + 'Ordinary' + close + ' is unchanged.');
});
it('holds a name with an embedded closing quote to the message bound only', () => {
  for (const raw of ['\u201cinner\u201d' + 'N'.repeat(2000) + '\u201d', '"inner"' + 'N'.repeat(2000) + '"', '""' + 'N'.repeat(2000) + '"']) {
    expect(points(warningEcho('Part ' + raw))).toBeLessThanOrEqual(1000);
  }
});
it('never cuts the app text around a name, and treats the apostrophe as text', () => {
  // The base-drag note shape: a curly-quoted name, then advisory text holding \u2019.
  const advice = 'is an aft part with its mass included in an ancestor\u2019s override of all subcomponents, so the app shows more stability margin than the rocket really has. Use Delete on this part, then run the simulation again.';
  const message = 'Possible base-drag model: \u201cBob\u2019s tail cone\u201d ' + advice;
  expect(warningEcho(message)).toBe(message);
  const between = ' and ' + 'the app text between two names stays whole. '.repeat(8);
  expect(warningEcho('"A"' + between + '"B" end.')).toBe('"A"' + between + '"B" end.');
  expect(warningEcho('Tab\there and \u201cname\u201d')).toBe('Tab here and \u201cname\u201d');
});

it.each([
  ['Part "the Design tab": check its settings on Motors & Configuration.', 'Part "the Design tab": check its settings.'],
  ['Part “the Design tab”: check its settings on Motors & Configuration.', 'Part “the Design tab”: check its settings.'],
  [`Picking the motor again in “${MOTOR_PICKER_LABEL}” flies the app’s pick.`,
    'Selecting the catalogue motor again flies the app’s pick.'],
  ['pick it under Drag analysis → Conditions to sweep', 'use the table to sweep'],
  ['Simulation 2 was opened — switch under Flight configurations.', 'Simulation 2 was opened.'],
  ['Simulation 2 was opened. Switch under Flight configurations.', 'Simulation 2 was opened.'],
  ['Other simulations in this file carry their own — switching under Flight configurations applies it.',
    'Other simulations in this file carry their own nozzle exit settings, which apply when those simulations are selected.'],
  ['⌾ Estimate for Max motor length skips open bulkheads', 'The maximum motor length estimate skips open bulkheads'],
  ['In Overrides (blank = calculated), clear Mass (all fins combined) and CG from component top',
    'Clear the mass and CG overrides'],
  ['In Overrides (blank = calculated), clear Mass (all fins combined)', 'Clear the mass override'],
  ['In Overrides (blank = calculated), enter the measured Mass (all fins combined)',
    'Enter the measured total fin mass'],
  ['clear Mass under Overrides on each named device', 'clear the mass override on each named device'],
  ['clear it under Overrides to go back', 'clear the override to go back'],
  ['Type your own under Overrides if you have measured it.', 'Set your own CG override if you have measured it.'],
  ['Your unticked Use instead of everything inside box has been kept unticked.',
    'The mass or CG override still applies to the component alone.'],
  ['Your unticked Use instead of everything inside boxes have been kept unticked.',
    'Those mass or CG overrides still apply to the components alone.'],
  ['The set keeps a default outline; redraw it in the fin editor.', 'The set keeps a default outline; correct the fin outline in the design.'],
  ['Sustainer OFF from the Design tab, because simulation 1 has no positive exit.', 'Sustainer OFF from the RASAero design settings, because simulation 1 has no positive exit.'],
  ['Check the staging on Motors & Configuration before flying.', 'Check the staging before flying.'],
  ['Check the ignition setting on Motors & Configuration before flying.', 'Check the ignition setting before flying.'],
  ['It sits in the wake of the shroud. Set "Angle around body" to about 60° to clear this check.',
    'It sits in the wake of the shroud. Turn it to an angle around the body of about 60° to clear this check.'],
  ['Assign motors on Motors & Configuration to separate mounts.', 'Assign motors to separate mounts.'],
  // Names from a file, printed without quotes.
  ['Embedded EX motor the Design tab was not loaded.', 'Embedded EX motor the Design tab was not loaded.'],
  ['Landing under the Design tab at 9.1 m/s.', 'Landing under the Design tab at 9.1 m/s.'],
  ['Upper on Motors & Configuration: flown delay 7 s.', 'Upper on Motors & Configuration: flown delay 7 s.'],
])('Dec21:V259-2 translates API wording in %j', (browser, api) => {
  expect(headlessNoteText(browser)).toBe(api);
});

it('Dec21:V259-2 rewrites analysis advice after preserving the quoted part name', async () => {
  const result = await headless.describeFile(bytesOf('reference.ork'), 'reference.ork');
  result.notes.analysis.push('Possible base-drag model: “the Design tab”. To model the real airframe without it, use Delete on this part in the component tree, then run the simulation again.');
  const spy = vi.spyOn(headless, 'describeFile').mockResolvedValue(result);
  try {
    const response = await post('/describe', 'reference.ork', bytesOf('reference.ork'));
    expect(response.status).toBe(200);
    expect((await response.json()).notes.analysis).toContain('Possible base-drag model: “the Design tab”. To model the real airframe without it, remove the part from the design, then run the simulation again.');
  } finally { spy.mockRestore(); }
});

it('Dec21:V259-2 preserves the refused Auto-delay mount name and rewrites the retry', async () => {
  const name = 'Test mount on Motors & Configuration';
  const failure = new headless.SimulateDesignError('flight', 'Auto delay did not settle for '
    + name + ': the motor was refused at build time. Choose a fixed delay and Launch again.');
  const spy = vi.spyOn(headless, 'simulateFile').mockRejectedValue(failure);
  try {
    const response = await post('/experimental/fly', 'refused.ork', bytesOf('reference.ork'));
    expect(response.status).toBe(422);
    expect((await response.json()).error).toEqual({ code: 'FLIGHT_FAILED', message: 'Auto delay did not settle for '
      + name + ': the motor was refused at build time. Set a fixed delay in the design and submit it again.' });
  } finally { spy.mockRestore(); }
});
it.each(['/describe', '/experimental/fly'])('%s applies warning bounds to build-error names and whole messages', async route => {
  const name = 'N'.repeat(300);
  const failure = new headless.SimulateDesignError('build', 'Part \u201c' + name + '\u201d: ' + 'detail '.repeat(200));
  const spy = vi.spyOn(headless, route === '/describe' ? 'describeFile' : 'simulateFile').mockRejectedValue(failure);
  try {
    const response = await post(route, 'refused.ork', bytesOf('reference.ork'));
    expect(response.status).toBe(422);
    const out = await response.json() as { error: { code: string; message: string } };
    expect(out.error.code).toBe('DESIGN_BUILD_FAILED');
    expect(points(out.error.message)).toBeLessThanOrEqual(1000);
    expect(out.error.message).not.toContain(name);
    expect(points(out.error.message.split('\u201c')[1]!.split('\u201d')[0]!)).toBeLessThanOrEqual(200);
  } finally { spy.mockRestore(); }
});
