import { describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DENSITY_UNITS, LENGTH_UNITS, MASS_UNITS, byNtfsName, convertDensity, convertLength, convertMass,
  main, parseMaterials, parseOrc, round, fetchWithRetry, stripComments,
} from './fetch-component-presets.mjs';

/**
 * fetch-component-presets.mjs: the conversion that turns every .orc dimension,
 * mass and density into the SI presets.json ships, and the decision not to
 * write a short catalogue. Until 2026-09-22 the script ran main() at import,
 * so none of this could be tested, and a slipped factor would have shipped on
 * the next regeneration: preset-density.test.mjs screens BULK densities for
 * values no material can have, and cannot see a length or mass factor at all
 * (audit 2026-09-22, Tests rows 480 and 523). Never touches the network.
 */

// The definitions, stated independently of the tables: the inch is 25.4 mm
// exactly, the foot twelve of them, and the avoirdupois pound 0.45359237 kg
// exactly, sixteen ounces to it.
const IN = 0.0254;
const FT = 12 * IN;
const LB = 0.45359237;
const OZ = LB / 16;
const tubeDiameters = '<InsideDiameter>0.017</InsideDiameter><OutsideDiameter>0.018</OutsideDiameter>';
const tubeGeometry = `${tubeDiameters}<Length>0.1</Length>`;

it.each([
  ['OutsideDiameter', '18,5'], ['Length', '100junk'], ['Mass', '25g'],
  ['Thickness', '1/16'], ['LineCount', '3oops'], ['Length', ''],
  ['Length', '1 2'], ['Length', '0x10'], ['Mystery', '1 2'],
])('rejects the whole malformed numeric token <%s>%s', (tag, value) => {
  const unit = ['Mass', 'LineCount'].includes(tag) ? '' : ` Unit="${tag === 'Thickness' ? 'in' : 'mm'}"`;
  const result = parseOrc(`<Components><BodyTube><Manufacturer>Test</Manufacturer><PartNumber>T</PartNumber>`
    + `<${tag}${unit}>${value}</${tag}></BodyTube></Components>`, 'bad.orc', new Map());
  expect(result.presets).toEqual([]);
  expect(result.skippedComponents).toBe(1);
  expect(result.warnings.join('\n')).toContain(`bad ${tag}`);
});

it('keeps a bare unknown multi-token value as text rather than its numeric prefix', () => {
  const result = parseOrc('<Components><BodyTube><Manufacturer>Home</Manufacturer><PartNumber>T</PartNumber>'
    + `${tubeGeometry}<Mystery>1 2</Mystery></BodyTube></Components>`, 'text.orc', new Map());
  expect(result.presets[0].mystery).toBe('1 2');
});

it.each([' +18.5 ', '1.85e1', '.185e2'])('accepts a complete decimal/scientific token %s', value => {
  const result = parseOrc('<Components><BodyTube><Manufacturer>Home</Manufacturer><PartNumber>T</PartNumber>'
    + `${tubeDiameters}<Length Unit="mm">${value}</Length></BodyTube></Components>`, 'valid.orc', new Map());
  expect(result.presets[0].length).toBeCloseTo(0.0185, 12);
});

it('rejects comma density rather than accepting its numeric prefix', () => {
  const warnings = [];
  expect(parseMaterials('<Materials><Material><Name>Test</Name><Type>BULK</Type>'
    + '<Density>0,067</Density></Material></Materials>', 'bad.orc', warnings).size).toBe(0);
  expect(warnings.join('\n')).toContain('bad density');
});

it('refuses an unclosed comment without rescanning later openers', () => {
  expect(stripComments('<r><!-- closed --><x/></r>')).toBe('<r><x/></r>');
  expect(() => stripComments('<r>' + '<!--'.repeat(20_000))).toThrow(/unclosed.*comment/i);
});

it('preserves literal comment openers in CDATA', () => {
  const xml = '<Components><BodyTube><Manufacturer>Home</Manufacturer><PartNumber>T</PartNumber>'
    + `${tubeGeometry}<Description><![CDATA[Use <!-- as literal text]]></Description></BodyTube></Components>`;
  expect(stripComments(`<!-- discard -->${xml}<!-- after -->`)).toBe(xml);
  expect(parseOrc(stripComments(xml), 'cdata.orc', new Map()).presets[0].description).toBe('Use <!-- as literal text');
});

it.each([
  ['İstanbul', 'İstanbul'],
  ['<![CDATA[see </Description> &amp; <BodyTube>]]> &amp; text', 'see </Description> &amp; <BodyTube> & text'],
  ['before<!-- </Description> -->after<?example </Description>?>', 'beforeafter'],
])('reads preset text without treating its contents as markup: %s', (body, expected) => {
  const xml = '<Components><BodyTube><Manufacturer>Home</Manufacturer><PartNumber>T</PartNumber>'
    + `${tubeGeometry}<Description>${body}</Description></BodyTube></Components>`;
  expect(parseOrc(xml, 'text.orc', new Map()).presets[0].description).toBe(expected);
});

it.each(['"', "'"])('keeps quoted > characters in material start tags (%s)', quote => {
  const xml = `<Materials><Material Notes=${quote}d > 0.9${quote} UnitsOfMeasure="g/cm3">`
    + '<Name>Kraft</Name><Density>0.95</Density><Type>BULK</Type></Material></Materials>';
  const warnings = [];
  expect(parseMaterials(xml, 'quoted.orc', warnings).get('Kraft')).toEqual({ BULK: 950 });
  expect(warnings).toEqual([]);
});

it('refuses duplicate XML attributes on a material instead of taking the last unit', () => {
  const xml = '<Materials><Material UnitsOfMeasure="g/cm3" UnitsOfMeasure="kg/m3">'
    + '<Name>Paper</Name><Type>BULK</Type><Density>1</Density></Material></Materials>';
  expect(() => parseMaterials(xml, 'duplicate.orc', [])).toThrow(/duplicate attribute UnitsOfMeasure/);
});

it.each(['Components', 'BodyTube', 'Manufacturer'])('refuses unclosed %s elements without rescanning later openers', tag => {
  const repeated = `<${tag}>`.repeat(20_000);
  const xml = tag === 'Components' ? repeated
    : `<Components>${tag === 'BodyTube' ? repeated : `<BodyTube>${repeated}</BodyTube>`}</Components>`;
  expect(() => parseOrc(xml, 'unclosed.orc', new Map())).toThrow(/unclosed.*element/i);
});

it('refuses unclosed material elements without rescanning later openers', () => {
  expect(() => parseMaterials(`<Materials>${'<Material>'.repeat(20_000)}</Materials>`, 'unclosed.orc', []))
    .toThrow(/unclosed.*element/i);
});

it.each(['Wed, 21 Oct 2099 07:28:00 GMT', 'invalid', '-1', 'Infinity'])('backs off on Retry-After %s', async retryAfter => {
  const delays = [];
  await expect(fetchWithRetry('https://example.invalid', {
    fetchImpl: async () => ({ status: 429, headers: new Headers({ 'retry-after': retryAfter }) }),
    sleep: async ms => { delays.push(ms); },
  })).rejects.toThrow();
  expect(delays).toHaveLength(4);
  expect(delays.every(ms => Number.isFinite(ms) && ms > 0 && ms <= 90_000)).toBe(true);
  expect(delays).toEqual(retryAfter.includes('2099') ? [90_000, 90_000, 90_000, 90_000]
    : [10_000, 20_000, 30_000, 40_000]);
});

it.each(['headers', 'body'])('times out each preset request that stalls at %s', async phase => {
  const signals = [];
  await expect(fetchWithRetry('https://example.invalid', {
    timeoutMs: 10,
    fetchImpl: async (_url, { signal }) => {
      if (!signal) throw new Error('missing deadline');
      signals.push(signal);
      const stall = () => new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      return phase === 'headers' ? stall() : { ok: true, text: stall };
    },
    sleep: async () => {},
  }, 2)).rejects.toMatchObject({ name: 'TimeoutError' });
  expect(signals).toHaveLength(2);
  expect(signals[0]).not.toBe(signals[1]);
  expect(signals.every(signal => signal.aborted)).toBe(true);
});

/** Relative agreement to 1e-12: the tables are products of exact definitions. */
const same = (actual, want) => Math.abs(actual - want) <= 1e-12 * Math.abs(want);

describe('the unit tables, against the definitions', () => {
  it('lengths', () => {
    const want = { m: 1, meter: 1, meters: 1, cm: 0.01, mm: 0.001, in: IN, inch: IN, 'in/64': IN, ft: FT };
    expect(Object.keys(LENGTH_UNITS).sort()).toEqual(Object.keys(want).sort());
    for (const [u, f] of Object.entries(want)) expect(same(LENGTH_UNITS[u], f), `${u}`).toBe(true);
  });

  it('masses', () => {
    const want = { kg: 1, g: 0.001, oz: OZ, lb: LB };
    expect(Object.keys(MASS_UNITS).sort()).toEqual(Object.keys(want).sort());
    for (const [u, f] of Object.entries(want)) expect(same(MASS_UNITS[u], f), `${u}`).toBe(true);
  });

  it('densities, bulk, surface and line', () => {
    const want = {
      BULK: { 'kg/m3': 1, 'kg/dm3': 1000, 'g/cm3': 1000,
        'lb/ft3': LB / FT ** 3, 'oz/in3': OZ / IN ** 3 },
      SURFACE: { 'kg/m2': 1, 'kg/dm2': 100, 'kg/cm2': 10_000, 'g/cm2': 10, 'g/m2': 0.001,
        'oz/in2': OZ / IN ** 2, 'oz/ft2': OZ / FT ** 2, 'lb/ft2': LB / FT ** 2 },
      LINE: { 'kg/m': 1, 'kg/dm': 10, 'kg/cm': 100, 'g/m': 0.001, 'g/cm': 0.1,
        'oz/in': OZ / IN, 'oz/ft': OZ / FT, 'lb/ft': LB / FT },
    };
    for (const [type, units] of Object.entries(want)) {
      for (const [u, f] of Object.entries(units)) {
        expect(same(DENSITY_UNITS[type][u], f), `${type} ${u}`).toBe(true);
        // Every "x3"/"x2" spelling has its "x^3"/"x^2" twin, at the same factor.
        const caret = u.replace(/([23])$/, '^$1');
        if (caret !== u) expect(DENSITY_UNITS[type][caret], `${type} ${caret}`).toBe(DENSITY_UNITS[type][u]);
      }
    }
    // Sanity on the two a reader can check by heart: water-ish 1 g/cm3, 62.4 lb/ft3.
    expect(convertDensity(62.43, 'lb/ft3', 'BULK', 't')).toBeCloseTo(1000, 0);
  });

  it.each(['kg/cm3', 'kg/cm^3', 'kg/cm³'])('does not infer a bulk conversion for %s', unit => {
    expect(() => convertDensity(1, unit, 'BULK', 't')).toThrow(/unknown.*density/i);
  });
});

describe('the converters', () => {
  it('treat a value with no unit as SI already', () => {
    expect(convertLength(0.5, undefined, 't')).toBe(0.5);
    expect(convertMass(0.5, '', 't')).toBe(0.5);
    expect(convertDensity(1200, undefined, 'BULK', 't')).toBe(1200);
  });

  it('read unit spellings the .orc files use', () => {
    expect(convertLength(2, ' in ', 't')).toBe(2 * IN);
    expect(convertMass(1, 'OZ', 't')).toBe(OZ);
    expect(convertDensity(1, ' G / CM3 ', 'BULK', 't')).toBe(1000);
  });

  it('refuse an unknown unit or material type rather than guess', () => {
    expect(() => convertLength(1, 'furlong', 'ctx')).toThrow(/unknown length unit "furlong" \(ctx\)/);
    expect(() => convertMass(1, 'stone', 'ctx')).toThrow(/unknown mass unit/);
    expect(() => convertDensity(1, 'kg/m3', 'VOLUME', 'ctx')).toThrow(/unknown material type/);
    expect(() => convertDensity(1, 'kg/m2', 'BULK', 'ctx')).toThrow(/unknown density unit/);
  });

  it('trims float noise to twelve significant figures', () => {
    expect(round(3 * IN)).toBe(0.0762);
    expect(round(1 / 3)).toBe(0.333333333333);
  });
});

describe('parseOrc', () => {
  it.each(['BodyTube', 'TubeCoupler', 'LaunchLug', 'EngineBlock', 'CenteringRing'])(
    'S10b-g5 refuses a zero bore on a hollow %s', kind => {
      const part = bore => `<${kind}><Manufacturer>Test</Manufacturer><PartNumber>P</PartNumber><Length>0.3</Length>`
        + `<OutsideDiameter>0.03</OutsideDiameter>${bore}</${kind}>`;
      const result = parseOrc(`<Components>${part('<InsideDiameter>0</InsideDiameter><Thickness>0.002</Thickness>')}
        ${part('<InnerDiameter>0</InnerDiameter>')}${part('')}${part('<Thickness>0.002</Thickness>')}</Components>`,
      'bore.orc', new Map());
      expect(result.skippedComponents).toBe(3);
      expect(result.presets).toMatchObject([{ insideDiameter: 0.026, thickness: 0.002 }]);
    });

  it('S10b-g5 emits picker dimensions from diameter aliases and tube walls', () => {
    const identity = '<Manufacturer>Test</Manufacturer><PartNumber>P</PartNumber><Length>0.3</Length>';
    const result = parseOrc(`<Components>
      <BodyTube>${identity}<OuterDiameter>0.04</OuterDiameter><Thickness>0.002</Thickness></BodyTube>
      <BodyTube>${identity}<OutsideDiameter>0.04</OutsideDiameter><InsideDiameter>0.04</InsideDiameter></BodyTube>
      <Transition>${identity}<ForeOuterDiameter>0.02</ForeOuterDiameter><AftOuterDiameter>0.04</AftOuterDiameter></Transition>
    </Components>`, 'alias.orc', new Map());
    expect(result.skippedComponents).toBe(1);
    expect(result.presets).toMatchObject([
      { outsideDiameter: 0.04, insideDiameter: 0.036 }, { foreOutsideDiameter: 0.02, aftOutsideDiameter: 0.04 },
    ]);
  });

  it('S10b-g3 warns on repeated counts and refuses negative or fractional counts', () => {
    const part = number => `<Parachute><Manufacturer>Test</Manufacturer><PartNumber>P</PartNumber><Diameter>0.5</Diameter>${number}</Parachute>`;
    const result = parseOrc(`<Components>${part('<LineCount>3</LineCount><LineCount>4</LineCount>')}
      ${part('<Sides>-1</Sides>')}${part('<LineCount>2.5</LineCount>')}${part('<CD>-0.1</CD>')}</Components>`, 'counts.orc', new Map());
    expect(result.skippedComponents).toBe(3);
    expect(result.presets).toMatchObject([{ lineCount: 4 }]);
    expect(result.warnings).toContain('counts.orc: Parachute "P": conflicting <LineCount> values 3 and 4; using the last');
  });

  it('S10b-g3 normalizes CD and checks mixed drag coefficient tags for conflicts', () => {
    const chute = drag => `<Parachute><Manufacturer>Test</Manufacturer><PartNumber>P</PartNumber><Diameter>0.5</Diameter>${drag}</Parachute>`;
    const result = parseOrc(`<Components>${chute('<CD>1.5</CD>')}
      ${chute('<DragCoefficient>0.8</DragCoefficient><CD>1.5</CD>')}</Components>`, 'drag.orc', new Map());
    expect(result.presets).toMatchObject([{ dragCoefficient: 1.5 }, { dragCoefficient: 1.5 }]);
    expect(result.presets.every(preset => !Object.hasOwn(preset, 'cD'))).toBe(true);
    expect(result.warnings).toContain('drag.orc: Parachute "P": conflicting <DragCoefficient> values 0.8 and 1.5; using the last');
  });
  const ORC = `<?xml version="1.0"?>
<OpenRocketComponent>
  <Materials>
    <Material UnitsOfMeasure="g/cm3"><Name>Kraft</Name><Density>0.95</Density><Type>BULK</Type></Material>
  </Materials>
  <Components>
    <BodyTube>
      <Manufacturer>Estes</Manufacturer><PartNumber>BT-20</PartNumber><Description>tube</Description>
      <Material Type="BULK">Kraft</Material>
      <InsideDiameter Unit="in">0.710</InsideDiameter>
      <OutsideDiameter Unit="mm">18.7</OutsideDiameter>
      <Length Unit="ft">1</Length>
      <Mass Unit="oz">0.5</Mass>
    </BodyTube>
    <BodyTube>
      <Manufacturer>Estes</Manufacturer><PartNumber>BAD</PartNumber>
      <Length Unit="furlong">1</Length>
    </BodyTube>
  </Components>
</OpenRocketComponent>`;

  it('converts every field of a component to SI, and resolves its material density', () => {
    const { presets, skippedComponents, warnings } = parseOrc(ORC, 't.orc', new Map());
    expect(skippedComponents).toBe(1);
    expect(warnings.join('\n')).toMatch(/SKIPPED BodyTube: unknown length unit "furlong"/);
    expect(presets).toHaveLength(1);
    const [bt] = presets;
    expect(bt).toMatchObject({ kind: 'BodyTube', manufacturer: 'Estes', partNo: 'BT-20' });
    expect(bt.insideDiameter).toBe(round(0.71 * IN));
    expect(bt.outsideDiameter).toBe(0.0187);
    expect(bt.length).toBe(round(FT));
    expect(bt.mass).toBe(round(0.5 * OZ));
    expect(bt.material).toEqual({ name: 'Kraft', type: 'BULK', density: 950 });
  });

  it('reads a fractional-display inch unit as stored whole inches', () => {
    const xml = ORC.replace('<Length Unit="ft">1</Length>', '<Length Unit="in/64">2</Length>');
    expect(parseOrc(xml, 'fractional.orc', new Map()).presets[0].length).toBe(0.0508);
  });

  it.each(['kg/dm3', 'kg/dm^3', 'kg/dm³'])('resolves a massless tube material declared in %s', unit => {
    const xml = ORC.replace('UnitsOfMeasure="g/cm3"', `UnitsOfMeasure="${unit}"`)
      .replace('<Density>0.95</Density>', '<Density>0.9</Density>').replace('<Mass Unit="oz">0.5</Mass>', '');
    const [tube] = parseOrc(xml, 'density.orc', new Map()).presets;
    expect(tube.material).toEqual({ name: 'Kraft', type: 'BULK', density: 900 });
    expect(tube).not.toHaveProperty('mass');
  });
});

describe('byNtfsName', () => {
  it('orders names case-insensitively, the way the committed presets.json was generated', () => {
    // The order `readdirSync` returned on the owner's Windows machine for the
    // 24.12 desktop files; a plain `.sort()` would put every capital first.
    const ntfs = ['b2_Rocketry_Parachutes..orc', 'bluetube-legacy.orc', 'bms-legacy.orc', 'Estes-legacy.orc',
      'fliskits-legacy.orc', 'Front_Range_Rocket_Recovery.orc', 'Fruity_Chutes_Enhanced.orc',
      'giantleaprocketry-legacy.orc', 'LocPrecision-legacy.orc', 'publicmissiles-legacy.orc', 'Quest-legacy.orc',
      'RailButton_Database.orc', 'Rocketman.orc', 'semroc-legacy.orc', 'Spherachutes_Parachutes.orc'];
    expect([...ntfs].reverse().sort(byNtfsName)).toEqual(ntfs);
  });
});

describe('main', () => {
  it.each(['', '<Components/>', '<Components></Components>'])('S2-1 refuses an emptied component source with its own materials (%j)', async section => {
    const dir = mkdtempSync(join(tmpdir(), 'presets-emptied-'));
    const outPath = join(dir, 'presets.json');
    const held = '{"presets":["previous unique parts"]}\n';
    writeFileSync(outPath, held);
    try {
      const code = await main({ outPath, desktopDir: '', fetchImpl: async url => url.includes('api.github.com')
        ? { ok: true, json: async () => ['a', 'b'].map(name => ({ type: 'file', name: `${name}.orc`, download_url: `https://raw/${name}.orc` })) }
        : { ok: true, text: async () => url.endsWith('/a.orc')
          ? `<OpenRocketComponent><Materials><Material><Name>paper</Name><Type>BULK</Type><Density>950</Density></Material></Materials>${section}</OpenRocketComponent>`
          : orc('test') } });
      expect(code).toBe(2);
      expect(readFileSync(outPath, 'utf8')).toBe(held);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('preserves output when legitimate materials-only sources yield no component population', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'presets-materials-only-'));
    const outPath = join(dir, 'presets.json');
    const held = '{"presets":["previous"]}\n';
    writeFileSync(outPath, held);
    try {
      const code = await main({ outPath, desktopDir: '', fetchImpl: async url => url.includes('api.github.com')
        ? { ok: true, json: async () => [{ type: 'file', name: 'materials.orc', download_url: 'https://raw/materials.orc' }] }
        : { ok: true, text: async () => '<OpenRocketComponent><Materials><Material><Name>paper</Name><Type>BULK</Type><Density>950</Density></Material></Materials></OpenRocketComponent>' } });
      expect(code).toBe(2);
      expect(readFileSync(outPath, 'utf8')).toBe(held);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it.each([[], [{ type: 'file', name: 'a.orc', download_url: 'https://raw/a.orc' }]].map(listing => [listing]))(
    'preserves the previous output for an empty source population %j', async listing => {
      const dir = mkdtempSync(join(tmpdir(), 'presets-empty-'));
      const outPath = join(dir, 'presets.json');
      const held = '{"presets":["previous"]}\n';
      writeFileSync(outPath, held);
      try {
        const code = await main({ outPath, desktopDir: '', sleep: async () => {}, fetchImpl: async url =>
          url.includes('api.github.com') ? { ok: true, json: async () => listing }
            : { ok: true, text: async () => '<OpenRocketComponent><Components/></OpenRocketComponent>' } });
        expect(code).toBe(2);
        expect(readFileSync(outPath, 'utf8')).toBe(held);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });
  it('accepts a materials-only file whose <Components> section is empty (generic_materials.orc)', () => {
    const result = parseOrc('<OpenRocketComponent><Materials><Material><Name>paper</Name><Type>BULK</Type><Density>950</Density></Material></Materials><Components/></OpenRocketComponent>', 'generic_materials.orc', new Map());
    expect(result.skippedFiles ?? 0).toBe(0);
  });
  it('accepts materials-only files without treating them as missing components', () => {
    const result = parseOrc('<OpenRocketComponent><Materials><Material><Name>paper</Name><Type>BULK</Type><Density>950</Density></Material></Materials></OpenRocketComponent>', 'materials.orc', new Map());
    expect(result.skippedFiles ?? 0).toBe(0);
  });
  it.each(['', '<html>error</html>', '<OpenRocketComponent><Materials></Materials>',
    '<OpenRocketComponent><Materials/></OpenRocketComponent>',
    '<OpenRocketComponent><Materials></Materials></OpenRocketComponent>'])('refuses a successful non-ORC response: %j', async xml => {
    const dir = mkdtempSync(join(tmpdir(), 'presets-invalid-'));
    const outPath = join(dir, 'presets.json');
    const held = '{"presets": ["previous"]}\n';
    writeFileSync(outPath, held);
    try {
      const code = await main({ outPath, desktopDir: '', sleep: async () => {}, fetchImpl: async url =>
        url.includes('api.github.com') ? { ok: true, json: async () => ['a', 'b'].map(name => ({ type: 'file', name: `${name}.orc`, download_url: `https://raw/${name}.orc` })) }
          : { ok: true, text: async () => url.endsWith('/a.orc') ? xml
            : orc('test') } });
      expect(code).toBe(2);
      expect(readFileSync(outPath, 'utf8')).toBe(held);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.each(['constructor', '__proto__', 'toString'])('skips components with inherited unit %s', unit => {
    for (const tag of ['OutsideDiameter', 'Mass']) {
      const parsed = parseOrc(`<Components><BodyTube><${tag} Unit="${unit}">1</${tag}></BodyTube></Components>`, 'bad.orc', new Map());
      expect(parsed.skippedComponents).toBe(1);
      expect(parsed.presets).toEqual([]);
    }
    expect(() => convertDensity(1, unit, 'BULK', 'test')).toThrow(/unknown density/);
    expect(() => convertDensity(1, 'kg/m3', unit, 'test')).toThrow(/unknown material type/);
  });

  it('refuses non-finite converted values', () => {
    expect(() => convertLength(Number.MAX_VALUE, 'ft', 'test')).not.toThrow();
    expect(() => convertMass(Number.MAX_VALUE, 'lb', 'test')).not.toThrow();
    expect(() => convertDensity(Number.MAX_VALUE, 'g/cm3', 'BULK', 'test')).toThrow(/non-finite density/);
  });

  it('counts prototype-named manufacturers accurately in the report', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const xml = '<Components>' + ['constructor', '__proto__', 'toString'].map(maker =>
      `<BodyTube><Manufacturer>${maker}</Manufacturer><PartNumber>T</PartNumber>${tubeGeometry}</BodyTube>`).join('') + '</Components>';
    try {
      const result = await run({ fetchImpl: async url => url.includes('api.github.com')
        ? { ok: true, json: async () => [{ type: 'file', name: 'a.orc', download_url: 'https://raw/a.orc' }] }
        : { ok: true, text: async () => xml } });
      expect(result.code).toBe(0);
      const output = log.mock.calls.flat().join('\n');
      for (const maker of ['constructor', '__proto__', 'toString']) expect(output).toContain(`  ${maker}: 1`);
    } finally { log.mockRestore(); }
  });
  const tube = part => `<BodyTube><Manufacturer>Estes</Manufacturer><PartNumber>${part}</PartNumber>`
    + `${tubeDiameters}<Length Unit="mm">100</Length></BodyTube>`;
  const components = rows => `<OpenRocketComponent><Components>${rows.join('')}</Components></OpenRocketComponent>`;
  const orc = part => components([tube(part)]);

  it('Dec21:S10b-b1 refuses two component sections', () => {
    const xml = `<OpenRocketComponent><Components>${tube('A')}</Components><Components>${tube('B')}</Components></OpenRocketComponent>`;
    expect(parseOrc(xml, 'duplicate.orc', new Map())).toMatchObject({
      presets: [], skippedFiles: 1, warnings: [expect.stringMatching(/multiple.*Components/i)],
    });
  });

  it('Dec21:S10b-8 warns on conflicting dimensions or mass, but not descriptions or equal SI values', () => {
    const xml = orc('A').replace('</BodyTube>', '<Description>a</Description><Description>b</Description>'
      + '<Length Unit="m">0.1</Length><Length Unit="mm">200</Length><Mass>0</Mass><Mass>0.001</Mass></BodyTube>');
    const result = parseOrc(xml, 'repeated.orc', new Map());
    expect(result.presets[0]).toMatchObject({ length: 0.2, mass: 0.001, description: 'b' });
    expect(result.warnings.filter(w => w.includes('conflicting'))).toEqual([
      expect.stringMatching(/A.*Length/), expect.stringMatching(/A.*Mass/),
    ]);
  });

  it.each(['PackedLength', 'SpillHoleDiameter'])('Dec21:S10b-8 names the part when %s values precede PartNumber', tag => {
    const xml = components([`<Parachute><${tag} Unit="mm">40</${tag}>`
      + `<${tag} Unit="mm">50</${tag}><Manufacturer>Test</Manufacturer>`
      + '<PartNumber>PACK-1</PartNumber><Diameter>0.4</Diameter></Parachute>']);
    const result = parseOrc(xml, 'packed.orc', new Map());
    const key = tag[0].toLowerCase() + tag.slice(1);
    expect(result.presets).toMatchObject([{ [key]: 0.05 }]);
    expect(result.warnings).toEqual([expect.stringContaining(`"PACK-1": conflicting <${tag}>`)]);
  });

  it.each(['PackedLength', 'PackedDiameter', 'SpillHoleDiameter'])('Dec21:S10b-g5 validates optional ORC %s as a length', tag => {
    const xml = value => components([part('Parachute', `<Diameter>0.4</Diameter><${tag} Unit="mm">${value}</${tag}>`)]);
    expect(parseOrc(xml(-1), 'packed.orc', new Map())).toMatchObject({
      presets: [], skippedComponents: 1, warnings: [expect.stringContaining(`${tag} must be nonnegative`)],
    });
    const key = tag[0].toLowerCase() + tag.slice(1);
    expect(parseOrc(xml(50), 'packed.orc', new Map())).toMatchObject({ warnings: [], presets: [{ [key]: 0.05 }] });
  });

  it.each(['Mass', 'ScrewMass', 'NutMass'])('Dec21:S10b-b6 rejects negative %s and accepts zero', tag => {
    const xml = value => components([part('RailButton', `<Height>1</Height><OuterDiameter>1</OuterDiameter><${tag}>${value}</${tag}>`)]);
    expect(parseOrc(xml(-1), 'mass.orc', new Map())).toMatchObject({ presets: [], skippedComponents: 1 });
    expect(parseOrc(xml(0), 'mass.orc', new Map()).presets[0][tag[0].toLowerCase() + tag.slice(1)]).toBe(0);
  });

  it('Dec21:S10b-g5 skips an ORC row with a negative optional length', () => {
    const xml = orc('A').replace('</BodyTube>', '<Thickness Unit="mm">-1</Thickness></BodyTube>');
    expect(parseOrc(xml, 'thickness.orc', new Map())).toMatchObject({
      presets: [], skippedComponents: 1, warnings: [expect.stringContaining('Thickness must be nonnegative')],
    });
  });

  it('Dec21:S10b-g4 recognizes both rail-button diameter tags and rejects a malformed bare bore', () => {
    const xml = bore => components([part('RailButton', `<Height>1</Height><OuterDiameter>2</OuterDiameter><InnerDiameter>${bore}</InnerDiameter>`)]);
    expect(parseOrc(xml(1), 'button.orc', new Map())).toMatchObject({ warnings: [], presets: [{ outerDiameter: 2, innerDiameter: 1 }] });
    expect(parseOrc(xml('1junk'), 'button.orc', new Map())).toMatchObject({ presets: [], skippedComponents: 1 });
  });
  const materials = '<Materials><Material UnitsOfMeasure="kg/m3"><Name>Delrin</Name>'
    + '<Density>1420</Density><Type>BULK</Type></Material></Materials>';
  const part = (kind, geometry) => `<${kind}><Manufacturer>Test</Manufacturer><PartNumber>P</PartNumber>`
    + `${geometry}</${kind}>`;

  it.each([
    ['Parachute', '<Diameter>0</Diameter>'],
    ['Streamer', '<Length>0</Length><Width>0.01</Width>'],
    ['Streamer', '<Length>0.1</Length><Width>-0.01</Width>'],
    ['RailButton', '<Height>0</Height><OuterDiameter>0.01</OuterDiameter>'],
    ['RailButton', '<Height>0.01</Height><OuterDiameter>-0.01</OuterDiameter>'],
    ['Transition', '<Length>0</Length><ForeOutsideDiameter>0.01</ForeOutsideDiameter><AftOutsideDiameter>0.02</AftOutsideDiameter>'],
    ['Transition', '<Length>0.1</Length><ForeOutsideDiameter>0</ForeOutsideDiameter><AftOutsideDiameter>0</AftOutsideDiameter>'],
    ['Transition', '<Length>0.1</Length><ForeOutsideDiameter>-0.01</ForeOutsideDiameter><AftOutsideDiameter>0.02</AftOutsideDiameter>'],
    ['Transition', '<Length>0.1</Length><ForeOuterDiameter>0.01</ForeOuterDiameter><AftOuterDiameter>-0.02</AftOuterDiameter>'],
    ['BodyTube', '<Length>0.1</Length><OutsideDiameter>0.02</OutsideDiameter>'],
    ['BodyTube', '<Length>0.1</Length><OutsideDiameter>0.02</OutsideDiameter><InsideDiameter>0</InsideDiameter><Filled>false</Filled>'],
  ])('skips %s with unusable dimensions %s', (kind, geometry) => {
    const result = parseOrc(components([part(kind, geometry)]), 'dimensions.orc', new Map());
    expect(result).toMatchObject({ skippedFiles: 1, skippedComponents: 1, presets: [] });
  });

  it.each([
    ['Transition', '<Length>0.1</Length><ForeOutsideDiameter>0</ForeOutsideDiameter><AftOutsideDiameter>0.02</AftOutsideDiameter>'],
    ['Transition', '<Length>0.1</Length><ForeOuterDiameter>0.01</ForeOuterDiameter><AftOuterDiameter>0</AftOuterDiameter>'],
    ['BodyTube', '<Length>0.1</Length><OutsideDiameter>0.02</OutsideDiameter><InsideDiameter>0.018</InsideDiameter>'],
    ['BodyTube', '<Length>0.1</Length><OutsideDiameter>0.02</OutsideDiameter><Thickness>0.001</Thickness>'],
    ['BodyTube', '<Length>0.1</Length><OutsideDiameter>0.02</OutsideDiameter><Filled>true</Filled>'],
  ])('accepts %s with usable dimensions %s', (kind, geometry) => {
    const result = parseOrc(components([part(kind, geometry)]), 'dimensions.orc', new Map());
    expect(result).toMatchObject({ skippedFiles: 0, skippedComponents: 0, presets: [{ kind, partNo: 'P' }] });
  });

  /** GitHub's contents listing and raw files, with `missing` answering 404 every time. */
  function github({ missing = [], files = { 'a.orc': orc('BT-5'), 'b.orc': orc('BT-20') } } = {}) {
    return async (url) => {
      if (url.includes('api.github.com')) {
        return {
          ok: true, status: 200, headers: new Map(),
          json: async () => Object.keys(files).map((name) => ({ type: 'file', name, download_url: `https://raw/${name}` })),
        };
      }
      const name = url.split('/').pop();
      if (missing.includes(name)) return { ok: false, status: 404, headers: new Map() };
      return { ok: true, status: 200, headers: new Map(), text: async () => files[name] };
    };
  }

  async function run(opts) {
    const dir = mkdtempSync(join(tmpdir(), 'presets-'));
    const outPath = join(dir, 'presets.json');
    try {
      const code = await main({ outPath, sleep: async () => {}, desktopDir: '', ...opts });
      return { code, written: existsSync(outPath) ? JSON.parse(readFileSync(outPath, 'utf8')) : null };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('Dec21:S10b-b1 refuses to write a refresh containing two Components sections', async () => {
    const bad = `<OpenRocketComponent><Components>${tube('A')}</Components><Components>${tube('B')}</Components></OpenRocketComponent>`;
    expect(await run({ fetchImpl: github({ files: { 'good.orc': orc('GOOD'), 'bad.orc': bad } }) }))
      .toEqual({ code: 2, written: null });
  });

  it.each([undefined, true])('Dec21:S10b-3 handles a damaged prior catalogue with allowLoss=%s', async allowLoss => {
    const dir = mkdtempSync(join(tmpdir(), 'presets-damaged-'));
    const outPath = join(dir, 'presets.json');
    const before = Buffer.from('{"presets":[');
    const fetchImpl = github({ files: { 'a.orc': orc('A') } });
    try {
      writeFileSync(outPath, before);
      const code = await main({ outPath, desktopDir: '', fetchImpl, allowLoss });
      if (allowLoss) {
        expect(code).toBe(0);
        expect(JSON.parse(readFileSync(outPath, 'utf8')).count).toBe(1);
      } else {
        expect(code).toBe(2);
        expect(readFileSync(outPath)).toEqual(before);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.each(['{}', '[]'])('S10b-g6 refuses a prior catalogue shaped like %s', async before => {
    const dir = mkdtempSync(join(tmpdir(), 'presets-shape-'));
    const outPath = join(dir, 'presets.json');
    try {
      writeFileSync(outPath, before);
      expect(await main({ outPath, desktopDir: '', fetchImpl: github() })).toBe(2);
      expect(readFileSync(outPath, 'utf8')).toBe(before);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('S10b-b9 pools sorted files and warns only when a part borrows a disputed density', async () => {
    const material = density => `<Materials><Material UnitsOfMeasure="kg/m3"><Name>Paper</Name><Type>BULK</Type><Density>${density}</Density></Material></Materials>`;
    const doc = (id, density) => `<OpenRocketComponent>${density ? material(density) : ''}
      <Components>${tube(id).replace('</BodyTube>', '<Material>Paper</Material></BodyTube>')}</Components></OpenRocketComponent>`;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { written } = await run({ fetchImpl: github({ files: { 'z.orc': doc('Z', 800), 'b.orc': doc('B'), 'a.orc': doc('A', 600) } }) });
      expect(written.presets.find(p => p.partNo === 'B').material.density).toBe(600);
      expect(log.mock.calls.flat().join('\n')).toMatch(/b\.orc.*B.*pooled.*Paper.*600.*800/);
      expect(log.mock.calls.flat().join('\n')).not.toMatch(/[az]\.orc.*pooled/);
    } finally { log.mockRestore(); }
  });

  it('S10b-b10 treats a failed download as source loss even with --allow-partial', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'presets-source-loss-'));
    const outPath = join(dir, 'presets.json');
    const files = { 'a.orc': orc('A'), 'b.orc': orc('A') };
    const refresh = (missing, allowLoss = false) => main({ outPath, desktopDir: '', sleep: async () => {},
      fetchImpl: github({ files, missing }), allowPartial: true, allowLoss });
    try {
      expect(await refresh([])).toBe(0);
      const before = readFileSync(outPath, 'utf8');
      expect(await refresh(['b.orc'])).toBe(2);
      expect(readFileSync(outPath, 'utf8')).toBe(before);
      expect(await refresh(['b.orc'], true)).toBe(0);
      expect(JSON.parse(readFileSync(outPath, 'utf8')).sources.github.files).toEqual(['a.orc']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.each(['duplicate section', 'no usable parts'])('S10b-b10 excludes a refused source with %s from the material pool', async reason => {
    const material = '<Materials><Material UnitsOfMeasure="kg/m3"><Name>Paper</Name><Type>BULK</Type><Density>900</Density></Material></Materials>';
    const bad = reason === 'duplicate section'
      ? `<OpenRocketComponent>${material}<Components>${tube('BAD')}</Components><Components/></OpenRocketComponent>`
      : `<OpenRocketComponent>${material}<Components>${tube('BAD').replace(/<Length[^>]*>[^<]+<\/Length>/, '')}</Components></OpenRocketComponent>`;
    const good = orc('BORROW').replace('</BodyTube>', '<Material>Paper</Material></BodyTube>');
    const { code, written } = await run({ fetchImpl: github({ files: { 'a.orc': bad, 'b.orc': good } }), allowPartial: true });
    expect(code).toBe(0);
    expect(written.sources.github.files).toEqual(['b.orc']);
    expect(written.presets[0].material).toEqual({ name: 'Paper', type: 'BULK' });
  });

  it('Dec21:S10b-3 refuses loss of the desktop feed when its rows were all duplicates', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'presets-feed-'));
    const outPath = join(dir, 'presets.json');
    const fetchImpl = github({ files: { 'a.orc': orc('DUP') } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      writeFileSync(join(dir, 'duplicate.orc'), orc('DUP'));
      expect(await main({ outPath, desktopDir: dir, fetchImpl })).toBe(0);
      const before = readFileSync(outPath, 'utf8');
      expect(JSON.parse(before).sources.desktop).toMatchObject({ parsed: 1, retained: 0 });
      expect(await main({ outPath, desktopDir: '', fetchImpl })).toBe(2);
      expect(warn).toHaveBeenCalledWith('Previously present source is missing: desktop');
      expect(readFileSync(outPath, 'utf8')).toBe(before);
    } finally {
      warn.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(['listed source', 'maker rows', 'legacy catalogue', 'five percent', 'replaced parts'])('Dec21:S10b-3 checks loss of %s', async scenario => {
    const dir = mkdtempSync(join(tmpdir(), 'presets-loss-'));
    const outPath = join(dir, 'presets.json');
    const refresh = (files, allowLoss = false) => main({ outPath, desktopDir: '', fetchImpl: github({ files }), allowLoss });
    const parts = Array.from({ length: 20 }, (_, i) => tube(`P${i}`));
    const other = tube('OTHER').replace('Estes', 'Another Maker');
    try {
      expect(await refresh({ 'main.orc': components(parts), 'second.orc': components([other]) })).toBe(0);
      if (scenario === 'legacy catalogue') {
        const legacy = JSON.parse(readFileSync(outPath, 'utf8'));
        delete legacy.sources;
        writeFileSync(outPath, JSON.stringify(legacy));
      }
      const before = readFileSync(outPath, 'utf8');
      const kept = parts.slice(scenario === 'five percent' ? 1 : 2);
      if (scenario === 'replaced parts') kept.push(tube('NEW-1'), tube('NEW-2'));
      const files = scenario === 'listed source'
        ? { 'main.orc': components([...parts, other]) }
        : { 'main.orc': components(kept), 'second.orc': components([other]) };
      if (scenario === 'five percent') {
        expect(await refresh(files)).toBe(0);
      } else {
        expect(await refresh(files)).toBe(2);
        expect(readFileSync(outPath, 'utf8')).toBe(before);
        expect(await refresh(files, true)).toBe(0);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.each([null, 42, [], {}, { type: 'file', name: null }, { type: 'file', name: 'a.orc', download_url: null }].map(entry => [entry]))(
    'refuses a malformed listing entry before requesting files: %j', async entry => {
      let requests = 0;
      await expect(run({ fetchImpl: async () => {
        requests++;
        return { ok: true, json: async () => [entry] };
      } })).rejects.toThrow(/unexpected GitHub API.*entry/i);
      expect(requests).toBe(1);
    });

  it('writes the catalogue when every file arrives', async () => {
    const { code, written } = await run({ fetchImpl: github() });
    expect(code).toBe(0);
    expect(written.presets.map((p) => p.partNo)).toEqual(['BT-20', 'BT-5']);
    expect(written.presets[0].length).toBe(0.1);
    expect(written.source).toBe('github.com/openrocket/openrocket-database');
    expect(written.sources).toEqual({ github: { available: true, parsed: 2, retained: 2, files: ['a.orc', 'b.orc'] },
      desktop: { available: false, parsed: 0, retained: 0, files: [] } });
  });

  it.each([
    ['a self-closing component', '<BodyTube/>'],
    ['only an identity', '<BodyTube><Manufacturer>Estes</Manufacturer><PartNumber>T</PartNumber></BodyTube>'],
    ['geometry without a part number', tube('T').replace('<PartNumber>T</PartNumber>', '')],
    ['zero length', tube('T').replace('100</Length>', '0</Length>')],
    ['zero outside diameter', tube('T').replace('0.018</OutsideDiameter>', '0</OutsideDiameter>')],
    ['a placeholder in a materials-only source', '<BodyTube/>', 'generic_materials.orc'],
  ])('preserves output when one source contains %s', async (_label, placeholder, file = 'a.orc') => {
      const dir = mkdtempSync(join(tmpdir(), 'presets-placeholder-'));
      const outPath = join(dir, 'presets.json');
      const held = '{"presets":["previous unique parts"]}\n';
      writeFileSync(outPath, held);
      try {
        const valid = Array.from({ length: 50 }, (_, i) => tube(`VALID-${i}`));
        const code = await main({ outPath, desktopDir: '', fetchImpl: github({ files: {
          [file]: components([placeholder]).replace('<Components>', `${materials}<Components>`),
          'b.orc': components(valid),
        } }) });
        expect(code).toBe(2);
        expect(readFileSync(outPath, 'utf8')).toBe(held);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });

  it('accepts desktop rail buttons and omits blank and nonblank DragCoefficient values', async () => {
    const desktopDir = mkdtempSync(join(tmpdir(), 'presets-rail-buttons-'));
    const partNos = Array.from({ length: 8 }, (_, i) => `RB-${i + 1}`);
    const buttons = partNos.map((part, i) => `<RailButton><Manufacturer>Test</Manufacturer><PartNumber>${part}</PartNumber>`
      + '<Material Type="BULK">Delrin</Material><Finish>Polished</Finish>'
      + '<OuterDiameter Unit="in">0.4375</OuterDiameter><InnerDiameter Unit="in">0.2285</InnerDiameter>'
      + '<Height Unit="in">0.2975</Height><BaseHeight Unit="in">0.0730</BaseHeight>'
      + '<FlangeHeight Unit="in">0.0730</FlangeHeight><ScrewHeight Unit="in">0.0000</ScrewHeight>'
      + `<DragCoefficient>${i === 7 ? '0.75' : ''}</DragCoefficient><Mass Unit="g">0.445</Mass>`
      + `<ScrewMass Unit="g">1.395</ScrewMass><NutMass Unit="g">${i < 5 ? '' : '1.025'}</NutMass></RailButton>`);
    try {
      writeFileSync(join(desktopDir, 'RailButton_Database.orc'),
        components(buttons).replace('<Components>', `${materials}<Components>`));
      const { code, written } = await run({ desktopDir, fetchImpl: github() });
      expect(code).toBe(0);
      const railButtons = written.presets.filter(p => p.kind === 'RailButton');
      expect(railButtons.map(p => p.partNo)).toEqual(partNos);
      expect(railButtons.map(p => p.nutMass)).toEqual([0, 0, 0, 0, 0, 0.001025, 0.001025, 0.001025]);
      expect(railButtons.every(p => !Object.hasOwn(p, 'dragCoefficient'))).toBe(true);
      expect(written.sources.desktop).toEqual({ available: true, parsed: 8, retained: 8, files: ['RailButton_Database.orc'] });
    } finally { rmSync(desktopDir, { recursive: true, force: true }); }
  });

  it('still rejects an invalid DragCoefficient on a parachute', () => {
    const parsed = parseOrc(components(['<Parachute><Manufacturer>Test</Manufacturer><PartNumber>P</PartNumber>'
      + '<Diameter>0.4</Diameter><DragCoefficient></DragCoefficient></Parachute>']), 'parachute.orc', new Map());
    expect(parsed).toMatchObject({ skippedFiles: 1, skippedComponents: 1, presets: [] });
    expect(parsed.warnings.join('\n')).toContain('bad DragCoefficient');
  });

  it('counts successfully parsed desktop duplicates in the denominator before deduping', async () => {
    const desktopDir = mkdtempSync(join(tmpdir(), 'presets-desktop-'));
    const valid = Array.from({ length: 50 }, (_, i) => tube(`VALID-${i}`));
    const bad = Array.from({ length: 4 }, (_, i) => tube(`BAD-${i}`).replace('100</Length>', 'oops</Length>'));
    writeFileSync(join(desktopDir, 'desktop.orc'), components([...valid, ...bad]));
    try {
      const { code, written } = await run({ desktopDir, fetchImpl: github({ files: { 'a.orc': components(valid) } }) });
      expect(code).toBe(0);
      expect(written.count).toBe(50);
      expect(written.source).toBe('github.com/openrocket/openrocket-database');
      expect(written.sources.desktop).toEqual({ available: true, parsed: 50, retained: 0, files: ['desktop.orc'] });
    } finally { rmSync(desktopDir, { recursive: true, force: true }); }
  });

  it('preserves output above the component skip threshold even with no skipped files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'presets-skip-rate-'));
    const outPath = join(dir, 'presets.json');
    const held = '{"presets":["previous catalogue"]}\n';
    const xml = components([tube('GOOD'), tube('BAD').replace('100</Length>', 'oops</Length>')]);
    expect(parseOrc(xml, 'a.orc', new Map())).toMatchObject({ skippedFiles: 0, skippedComponents: 1 });
    try {
      writeFileSync(outPath, held);
      const code = await main({ outPath, desktopDir: '', fetchImpl: github({ files: { 'a.orc': xml } }) });
      expect(code).toBe(2);
      expect(readFileSync(outPath, 'utf8')).toBe(held);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('identifies the desktop reference when it contributed rows', async () => {
    const desktopDir = mkdtempSync(join(tmpdir(), 'presets-desktop-'));
    writeFileSync(join(desktopDir, 'desktop.orc'), orc('DESKTOP'));
    try {
      const { code, written } = await run({ desktopDir, fetchImpl: github() });
      expect(code).toBe(0);
      expect(written.source).toBe('github.com/openrocket/openrocket-database + OpenRocket 24.12 datafiles/components/internal');
      expect(written.sources.desktop).toEqual({ available: true, parsed: 1, retained: 1, files: ['desktop.orc'] });
    } finally { rmSync(desktopDir, { recursive: true, force: true }); }
  });

  it('retries a failed listing body and .orc body before evaluating completeness', async () => {
    const attempts = new Map();
    const fetchImpl = async url => {
      const attempt = (attempts.get(url) ?? 0) + 1;
      attempts.set(url, attempt);
      if (attempt > 1) return github()(url);
      const fail = async () => { throw new Error('interrupted response body'); };
      return { ok: true, json: fail, text: fail };
    };
    const { code, written } = await run({ fetchImpl });
    expect(code).toBe(0);
    expect(written.count).toBe(2);
    expect([...attempts.values()]).toEqual([2, 2, 2]);
  });

  it('counts malformed numeric rows toward the partial-output refusal', async () => {
    const result = await run({ fetchImpl: async url => url.includes('api.github.com')
      ? { ok: true, json: async () => [{ type: 'file', name: 'a.orc', download_url: 'https://raw/a.orc' }] }
      : { ok: true, text: async () => orc('BT-5').replace('100</Length>', '100junk</Length>') } });
    expect(result.code).toBe(2);
    expect(result.written).toBeNull();
  });

  it('writes NOTHING and exits 2 when a file fails to download', async () => {
    const { code, written } = await run({ fetchImpl: github({ missing: ['b.orc'] }) });
    expect(code).toBe(2);
    expect(written).toBeNull();
  });

  it('writes the short catalogue when --allow-partial asks for it', async () => {
    const { code, written } = await run({ fetchImpl: github({ missing: ['b.orc'] }), allowPartial: true });
    expect(code).toBe(0);
    expect(written.presets.map((p) => p.partNo)).toEqual(['BT-5']);
  });
});

it.each(['local', 'global'])('r4 finds the first folded material with the requested type (%s)', scope => {
  const declarations = '<Materials><Material UnitsOfMeasure="kg/m3"><Name>Paper</Name>'
    + '<Density>680</Density><Type>BULK</Type></Material>'
    + '<Material UnitsOfMeasure="kg/m2"><Name>paper</Name><Density>0.08</Density><Type>SURFACE</Type></Material></Materials>';
  const xml = '<OpenRocketComponent>' + (scope === 'local' ? declarations : '')
    + '<Components><Parachute><Manufacturer>Test</Manufacturer><PartNumber>P</PartNumber>'
    + '<Diameter>0.4</Diameter><Material Type="SURFACE">PAPER</Material></Parachute></Components></OpenRocketComponent>';
  const global = scope === 'global' ? new Map([['Paper', { BULK: 680 }], ['paper', { SURFACE: 0.08 }]]) : new Map();
  const result = parseOrc(xml, 'paper.orc', global);
  expect(result.presets[0].material.density).toBe(0.08);
  expect(result.presets[0].material.type).toBe('SURFACE');
});

it("prefers the file's own case-folded material over another file's exact one for a doubly wrapped reference", () => {
  // LocPrecision-legacy.orc (desktop 24.12) declares "[material:Polystyrene PS]" at 1049.2093527 kg/m³ and names it from
  // its parts as "[material:[material:polystyrene PS]]". Once the shared database declared a "polystyrene PS" of its own,
  // the peeled name matched that before LOC's own entry (2026-11-27 regeneration).
  const xml = '<OpenRocketComponent><Materials><Material UnitsOfMeasure="kg/m3"><Name>[material:Polystyrene PS]</Name>'
    + '<Density>1049.2093527</Density><Type>BULK</Type></Material></Materials><Components><NoseCone>'
    + '<Manufacturer>LOC Precision</Manufacturer><PartNumber>PNC-T</PartNumber><Length>0.1</Length><OutsideDiameter>0.02</OutsideDiameter>'
    + '<Material Type="BULK">[material:[material:polystyrene PS]]</Material></NoseCone></Components></OpenRocketComponent>';
  const global = new Map([['polystyrene PS', { BULK: 1049 }]]);
  const result = parseOrc(xml, 'LocPrecision-legacy.orc', global);
  expect(result.presets[0].material.density).toBe(1049.2093527);
  // With nothing of its own to match, the shared database still answers.
  const bare = xml.replace(/<Materials>.*<\/Materials>/, '');
  expect(parseOrc(bare, 'other.orc', global).presets[0].material.density).toBe(1049);
});
