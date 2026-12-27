import { describe, expect, it } from 'vitest';
import { CSV_BOM, GLB_MIME, fileTime, runTableName, safeName, stampedName, timedName } from './fileName.js';

/**
 * The download-filename convention had no test of any kind: `safeName`,
 * `stampedName` and `CSV_BOM` had zero references in the suite, and
 * `stampedName`'s guard — the one that stops a design named entirely in
 * non-ASCII collapsing to underscores and colliding with every other such
 * design's exports — was entirely unpinned.
 */
describe('safeName', () => {
  it('keeps word characters and hyphens, folds everything else to one underscore', () => {
    expect(safeName('WM Goblin')).toBe('WM_Goblin');
    expect(safeName('4in WM Extreme')).toBe('4in_WM_Extreme');
    expect(safeName('Level-3 / cert packet')).toBe('Level-3_cert_packet');
    // A RUN of unsafe characters is one underscore, not one each.
    expect(safeName('a   b')).toBe('a_b');
    expect(safeName('  Plastic  ')).toBe('Plastic'); // Dec21:BX-15
    expect(safeName('a.b.c')).toBe('a_b_c');
  });

  it('leaves an already-safe name byte for byte', () => {
    expect(safeName('BT-50_v2')).toBe('BT-50_v2');
  });

  it('falls back when NOTHING ASCII survives, rather than shipping "_.ork"', () => {
    // `\w` does not match Cyrillic, Greek, Japanese or Arabic, so a name written
    // in any of them survives as nothing but separators. This test used to pin
    // that '_' (audit 2026-09-22): only stampedName and the print pack applied
    // a fallback, and the design save, the batch export and the fin template,
    // DXF and STL buttons all shipped '_' — every such design colliding on one
    // filename.
    expect(safeName('Ракета')).toBe('rocket');
    expect(safeName('ロケット')).toBe('rocket');
    expect(safeName('')).toBe('rocket');
    expect(safeName('!!!')).toBe('rocket');
    // A caller names its own fallback: a part is not a rocket.
    expect(safeName('Стабилизатор', 'fin')).toBe('fin');
    // ONE ASCII alphanumeric is enough to keep the name's own stem.
    expect(safeName('Ракета 2')).toBe('_2');
  });
});

describe('stampedName — the design leads, and never silently collides', () => {
  it('names the design first and what the file holds second', () => {
    expect(stampedName('WM Goblin', 'flight-data', 'csv')).toBe('WM_Goblin-flight-data.csv');
    expect(stampedName('WM Goblin', 'drag-analysis', 'csv')).toBe('WM_Goblin-drag-analysis.csv');
  });

  it('falls back to "rocket" when the design has no usable name', () => {
    expect(stampedName(undefined, 'sim', 'csv')).toBe('Rocket-sim.csv');
    expect(stampedName(null, 'sim', 'csv')).toBe('Rocket-sim.csv');
    expect(stampedName('', 'sim', 'csv')).toBe('Rocket-sim.csv');
    expect(stampedName('   ', 'sim', 'csv')).toBe('Rocket-sim.csv');
  });

  it('falls back when NOTHING ASCII survives, rather than shipping "_-sim.csv"', () => {
    // Every design named only in Cyrillic would otherwise export to the same
    // filename, silently overwriting the last one in the Downloads folder.
    expect(stampedName('Ракета', 'sim', 'csv')).toBe('rocket-sim.csv');
    expect(stampedName('ロケット', 'sim', 'csv')).toBe('rocket-sim.csv');
    expect(stampedName('!!!', 'sim', 'csv')).toBe('rocket-sim.csv');
    // ONE ASCII alphanumeric is enough to keep the design's own name.
    expect(stampedName('Ракета 2', 'sim', 'csv')).toBe('_2-sim.csv');
  });

  it('trims the design name before sanitising it', () => {
    expect(stampedName('  WM Goblin  ', 'sim', 'csv')).toBe('WM_Goblin-sim.csv');
  });
});

describe('timedName — an export that is made again and again from one design (Tier 0 row 220)', () => {
  const at = new Date(2026, 0, 5, 7, 8, 59);
  it('names the rocket, what the file holds and the local minute', () => {
    expect(timedName('Falcon 98', 'flight-data', 'csv', at)).toBe('Falcon_98-flight-data-2026-01-05_0708.csv');
    expect(timedName(undefined, 'drag-table', 'csv', at)).toBe('Rocket-drag-table-2026-01-05_0708.csv');
    expect(timedName('Falcon 98', 'batch', 'xlsx', at, '-partial')).toBe('Falcon_98-batch-2026-01-05_0708-partial.xlsx');
  });
  it('takes the present minute by default and stays within what a file system accepts', () => {
    const before = fileTime(new Date()), name = timedName('x'.repeat(400), 'flight-data-bundle', 'zip'), after = fileTime(new Date());
    expect([before, after]).toContain(/bundle-(.*)\.zip$/.exec(name)![1]);
    expect(name.length).toBeLessThanOrEqual(200);
  });
});

describe('runTableName — the rocket and the moment of the export', () => {
  const at = new Date(2026, 0, 5, 7, 8, 59);
  const name = (rockets: unknown[], open?: string) => runTableName(rockets, open, at, 'xlsx');

  it('writes the local date and time so that a folder sorts by them', () => {
    expect(fileTime(at)).toBe('2026-01-05_0708');
    expect(fileTime(new Date(2026, 11, 27, 23, 59))).toBe('2026-12-27_2359');
    // CI runs in UTC, where local time and UTC read the same: hold the getters themselves to local time.
    const local = new Proxy(at, { get: (date, key) => {
      if (/UTC|ISO|JSON/.test(String(key))) throw new Error(`${String(key)} is not local time`);
      const value: unknown = Reflect.get(date, key); return typeof value === 'function' ? (value as () => unknown).bind(date) : value;
    } });
    expect(fileTime(local)).toBe('2026-01-05_0708');
  });

  it.each([
    ['one rocket', ['Falcon 98', ' Falcon 98 '], undefined, 'Falcon_98'],
    ['one rocket, while another is open', ['Falcon 98'], 'Mongoose 38', 'Falcon_98'],
    ['several: the open one leads', ['Mongoose 38', 'Falcon 98', 'Weasel', 'Falcon 98'], ' Falcon 98', 'Falcon_98_and_2_more'],
    ['several, none of them open: the first row leads', ['Mongoose 38', 'Falcon 98'], 'Weasel', 'Mongoose_38_and_1_more'],
    ['the open design has no name', ['Mongoose 38', 'Rocket'], ' ', 'Rocket_and_1_more'],
    ['a name of one invisible character', ['\u200b'], undefined, 'rocket'],
    ['runs without a readable name beside a named one', [undefined, '', 12345, 'Falcon 98'], undefined, 'Falcon_98'],
    ['no name at all', [undefined, '  ', null], 'Weasel', 'history'],
    ['a name that a file cannot keep', ['Ракета', 'Falcon 98'], 'Ракета', 'rocket_and_1_more'],
  ])('%s', (_case, rockets, open, stem) => {
    expect(name(rockets, open)).toBe(`${stem}-run-table-2026-01-05_0708.xlsx`);
  });

  it('stays within what a file system takes, count and time included', () => {
    const long = name(['x'.repeat(400), ...Array.from({ length: 499 }, (_, i) => `Rocket ${i}`)]);
    expect(long).toBe(`${'x'.repeat(120)}_and_499_more-run-table-2026-01-05_0708.xlsx`);
    expect(long.length).toBeLessThan(255);
  });
});

describe('CSV_BOM', () => {
  it('is the UTF-8 BOM, one character, so Excel does not read the headers as ANSI', () => {
    // Without it Excel's double-click import garbles the Greek and typographic
    // characters in the headers (θl, dΦ, ρ, —); every other reader ignores it.
    expect(CSV_BOM).toBe('﻿');
    expect(CSV_BOM.length).toBe(1);
    expect(CSV_BOM.charCodeAt(0)).toBe(0xFEFF);
  });
});

describe('GLB_MIME', () => {
  it('is the registered glTF binary type, the one App offers a .glb export under', () => {
    // App's Save-As table reads this constant. It used to hard-code the string,
    // while this pin sat on a copy in gltfExport.ts that nothing shipped.
    expect(GLB_MIME).toBe('model/gltf-binary');
  });
});
