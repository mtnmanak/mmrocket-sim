import { expect, it, vi } from 'vitest';
import { noteField, noteText } from './noteField.js';
import { matchImportedMotor } from './motorMatch.js';
import { noteVariationCases } from './noteVariation.testSupport.js';

it.each(noteVariationCases)('Dec21:S1d-g7 applies the shared note selector rule to %s', (raw, shown) => {
  expect(noteField(raw)).toBe(shown);
  expect(noteText(`“${raw}”`)).toBe(`“${shown}”`);
});

it.each(['\u3164', '\u034f'])('S1d-g4 exposes an otherwise invisible name %s', ch => {
  const mark = `[U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`;
  expect(noteField(ch)).toBe(mark);
  expect(noteText(`Loaded “${ch}”`)).toBe(`Loaded “${mark}”`);
});

it.each([
  ['é\u034fé', 'é[U+034F]é'],
  ['Fusée\u3164', 'Fusée[U+3164]'],
  ['é\u034f\ufe0fé', 'é[U+034F][U+FE0F]é'],
  ['é\ufe0f', 'é[U+FE0F]'],
  ['\u2764\n\ufe0f', '\u2764[U+FE0F]'],
])('S1d-8 exposes invisible characters in non-ASCII names %j', (name, shown) => {
  expect(noteField(name)).toBe(shown);
  expect(noteText(`Loaded “${name}”`)).toBe(`Loaded “${shown}”`);
});

it('cleans the same unsafe set as API notes before file spans acquire note separators', () => {
  const unsafe = [...Array.from({ length: 32 }, (_, i) => i), ...Array.from({ length: 33 }, (_, i) => i + 0x7f),
    0x061c, 0x200e, 0x200f, 0x2028, 0x2029, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0xd800, 0xdfff];
  for (const code of unsafe) {
    const ch = String.fromCodePoint(code);
    const expected = /\p{Cf}/u.test(ch) ? `a[U+${code.toString(16).toUpperCase().padStart(4, '0')}]b` : code === 9 ? 'a b' : 'ab';
    expect(noteField('a' + ch + 'b'), code.toString(16)).toBe(expected);
  }
});
it('keeps ordinary Unicode and long spans verbatim without changing matching or file identities', () => {
  const text = 'Motor C6 \u00e9 \ud83d\ude80 ' + 'x'.repeat(5000);
  expect(noteField(text)).toBe(text);
});

it('S8-1 stops reading a 20,005-point name at the default field bound', () => {
  const run = '\u200b'.repeat(20_000);
  const name = 'Mount' + run;
  const iterate = String.prototype[Symbol.iterator];
  let reads = 0;
  const spy = vi.spyOn(String.prototype, Symbol.iterator).mockImplementation(function (this: string) {
    const iterator = iterate.call(this);
    if (this !== name && this !== run) return iterator;
    const next = iterator.next.bind(iterator);
    iterator.next = () => {
      const step = next();
      if (!step.done) reads++;
      return step;
    };
    return iterator;
  });
  let cleaned: string;
  try { cleaned = noteField(name); }
  finally { spy.mockRestore(); }
  expect(reads).toBeGreaterThan(0);
  expect(reads).toBeLessThanOrEqual(8192);
  expect(cleaned).toBe('Mount' + '[U+200B]'.repeat(8191));
});

it('S8-1 keeps supplementary characters whole at the default display limit', () => {
  const prefix = 'x'.repeat(65534);
  expect(noteField(prefix + '🚀tail')).toBe(prefix + '🚀');
  expect(noteField(prefix + 'x🚀')).toBe(prefix + 'x');
});

it('marks invisible format characters and quotes so names cannot forge delimiters', () => {
  expect(noteField('C\u200b6\u00ad\u2060\ufeff')).toBe('C[U+200B]6[U+00AD][U+2060][U+FEFF]');
  expect(noteField('F32” (3 mounts)X“"\'')).toBe('F32[U+201D] (3 mounts)X[U+201C]"\'');
});

it('preserves ordinary punctuation and linguistic joiners, marking ASCII camouflage', () => {
  const names = 'Eric\'s Rocket, BT-80 2.6", Goblin’s Nose «‹‘’›», 👨‍🚀, می‌روم';
  expect(noteField(names)).toBe(names);
  expect(noteField('C\u200c6 C\u200d6')).toBe('C[U+200C]6 C[U+200D]6');
  expect(noteField('\u200dC C\u200d')).toBe('[U+200D]C C[U+200D]');
});

it.each(['\u200c', '\u200d'])('marks edge joiner %s beside ASCII, script and emoji', ch => {
  const mark = `[U+${ch.codePointAt(0)!.toString(16).toUpperCase()}]`;
  for (const name of ['C6', 'می', '🚀']) {
    expect(noteField(ch + name)).toBe(mark + name);
    expect(noteField(name + ch)).toBe(name + mark);
    expect(noteText(`Loaded “${ch}${name}${ch}”`)).toBe(`Loaded “${mark}${name}${mark}”`);
  }
  expect(noteField(`می${ch}روم`)).toBe(`می${ch}روم`);
  expect(noteField(`👨${ch}🚀`)).toBe(`👨${ch}🚀`);
  expect(noteField(ch + ch)).toBe(mark + mark);
  expect(noteField(`می ${ch}روم`)).toBe(`می ${mark}روم`);
  expect(noteField(`می\n${ch}روم`)).toBe(`می${mark}روم`);
  expect(noteField(`می${ch}\nروم`)).toBe(`می${mark}روم`);
  expect(noteField(`می\udc00${ch}روم`)).toBe(`می${mark}روم`);
});

it('11-01 E-3 exposes an edge joiner in the real unmatched-motor note', async () => {
  const result = await matchImportedMotor({ designation: '\u200dC6', manufacturer: '', diameter: 0, length: 0, delay: 0 });
  expect(result.motor).toBeUndefined();
  expect(result.note).toContain('Motor “[U+200D]C6” matched no motor');
});

it.each(['\u{1f469}\u{1f3fd}\u200d\u{1f680}', '\u{1f3f3}\ufe0f\u200d\u{1f308}', '\u2764\ufe0f\u200d\u{1f525}'])(
  '11-01 E-3 r2 preserves ordinary RGI emoji %s', name => {
    expect(noteField(name)).toBe(name);
    expect(noteText(`Loaded “${name}”`)).toBe(`Loaded “${name}”`);
  });

it.each(['\u200c', '\u200d'])('11-01 E-3 r2 rejects unattached selectors beside joiner %s', ch => {
  const mark = ch === '\u200c' ? '[U+200C]' : '[U+200D]';
  expect(noteField(`A\ufe0f${ch}\u{1f680}`)).toBe(`A[U+FE0F]${mark}\u{1f680}`);
  expect(noteField(`\u{1f680}${ch}\ufe0fA`)).toBe(`\u{1f680}${mark}[U+FE0F]A`);
});

it('cuts before escaping so markers are always complete', () => {
  expect(noteField('x\u202eafter', 2)).toBe('x[U+202E]');
  expect(noteField('x”after', 2)).toBe('x[U+201D]');
});

it('marks entire ASCII joiner runs and preserves subdivision flag tags', () => {
  expect(noteField('C\u200d\u200d6 C\u200c\u200d6')).toBe('C[U+200D][U+200D]6 C[U+200C][U+200D]6');
  const flag = '\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}';
  expect(noteField(flag)).toBe(flag);
});

it('bounds a note field by code points, including a supplementary character at the edge', () => {
  expect(noteField('x'.repeat(159) + '🚀after', 160)).toBe('x'.repeat(159) + '🚀');
});

it('marks tags outside complete black-flag sequences', () => {
  expect(noteField('C\u{e0036}6')).toBe('C[U+E0036]6');
  expect(noteField('\u{e007f}')).toBe('[U+E007F]');
  expect(noteField('\u{1f3f4}\u{e0067}')).toBe('\u{1f3f4}[U+E0067]');
  const flag = '\u{1f3f4}\u{e0067}\u{e0062}\u{e007f}';
  expect(noteField('A' + flag + '\u{e0036}6')).toBe('A' + flag + '[U+E0036]6');
  expect(noteField(flag, 3)).toBe('\u{1f3f4}[U+E0067][U+E0062]');
});
