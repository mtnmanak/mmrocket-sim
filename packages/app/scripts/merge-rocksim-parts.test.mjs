// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FILES, IN, LB, MM, OZ, dim, displayFor, lengthFactor, main, mapShape, massFactor, massOf, round7,
} from './merge-rocksim-parts.mjs';
import { importRkt } from '../src/services/rocksimFile.ts';

/**
 * merge-rocksim-parts.mjs: the unit codes that turn RockSim's CSV cells into
 * the SI lengths and masses presets.json ships, and the merge rules. Until
 * 2026-09-22 the merge ran at module top level, so none of this could be
 * tested (audit 2026-09-22, Tests rows 480, 531 and 581). The real CSVs are
 * third-party and not in the repo; these tests use synthetic ones.
 */

describe('the unit tables', () => {
  it('are the exact definitions', () => {
    expect(IN).toBe(0.0254);
    expect(MM).toBe(0.001);
    expect(LB).toBe(0.45359237);
    expect(OZ * 16).toBeCloseTo(LB, 15);
  });

  it('read the "Units" cell the way OpenRocket\'s loader does', () => {
    // 0 / "in." / blank / "?" = inches (OpenRocket's assumption), 1 / "mm" = millimetres.
    for (const u of ['0', 'in', 'in.', 'IN', '', '?', undefined]) expect(lengthFactor(u), `${u}`).toBe(IN);
    for (const u of ['1', 'mm', ' MM ']) expect(lengthFactor(u), `${u}`).toBe(MM);
    for (const u of ['cm', 'invalid', 'mm/s']) expect(lengthFactor(u), u).toBeNull();
  });

  it('read the "Mass Units" cell by RockSim\'s mass-unit codes', () => {
    const want = [['0', OZ], ['oz.', OZ], ['1', LB], ['lb', LB], ['2', 0.001], ['g', 0.001], ['3', 1], ['kg', 1]];
    for (const [u, f] of want) expect(massFactor(u), u).toBe(f);
    expect(massFactor('stone')).toBeNull();
    expect(massFactor('')).toBeNull();
  });

  it('turn a cell into SI, and "not catalogued" into nothing', () => {
    expect(dim('0.71', IN)).toBe(round7(0.71 * 0.0254));
    expect(dim('18.7', MM)).toBe(0.0187);
    expect(dim('0', IN)).toBeUndefined();
    expect(dim('?', IN)).toBeUndefined();
    expect(dim('-0.4', IN)).toBeUndefined(); // Dec21:S10b-g5
    expect(massOf('-5', 'g')).toBeUndefined();
    expect(massOf('5', '2')).toBe(0.005);
    expect(massOf('0.13', '0')).toBe(round7(0.13 * OZ));
    for (const m of ['0', '', '?']) expect(massOf(m, '2'), `mass "${m}"`).toBeUndefined();
    expect(massOf('5', 'stone')).toBeUndefined();
  });

  it('round to seven decimals, the name it now has', () => {
    expect(round7(0.123456789)).toBe(0.1234568);
  });

  it('map RockSim\'s nose-shape codes', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((c) => mapShape(String(c))))
      .toEqual(['CONICAL', 'OGIVE', 'ELLIPSOID', 'ELLIPSOID', 'POWER', 'PARABOLIC', 'HAACK']);
    expect(mapShape('')).toBe('CONICAL');
    expect(mapShape('sears-haack')).toBe('HAACK');
    expect(mapShape('bulbous')).toBeUndefined();
    for (const name of ['constructor', '__proto__', 'toString']) expect(mapShape(name)).toBeUndefined();
  });
});

describe('displayFor', () => {
  const catalogue = new Map([['apogeecomponents', 'Apogee Components']]);
  it('prefers a ruled DISPLAY spelling', () => {
    expect(displayFor('SEMROC Astronautics', catalogue)).toBe('SEMROC');
  });
  it('then the catalogue\'s own spelling of the same maker', () => {
    // Unreachable before 2026-09-22: `mfrDisplay` returned the CSV spelling first.
    expect(displayFor('APOGEE components', catalogue)).toBe('Apogee Components');
  });
  it('then the CSV\'s spelling', () => {
    expect(displayFor('Acme Rockets', catalogue)).toBe('Acme Rockets');
  });
});

describe('main, on synthetic CSVs', () => {
  const HEADER = 'Mfg.,Part No.,Desc.,Units,ID,OD,Length,Material,Engine,MassUnits,Mass';
  const tube = '0,1,1.1,4,Paper,,2,5';
  const fixtures = {
    'NoseconeDATA.CSV': ['Length,Outer Dia,L/D Ratio,Insert Length,Insert OD,Thickness,Shape,Config,Material,CG Loc,Mass Units,Mass,Base Ext. Len',
      '0,10,2,5,0,0,0,conical,,,,,'],
    'TransitionDATA.CSV': ['Front Insert Len,Front Insert OD,Front OD,Length,Rear OD,Core Dia.,Rear Insert Len,Rear Insert OD,Thickness,Config,Material,CG Loc,Mass Units,Mass,Shape',
      '0,0,0,2,10,3,0,0,0,0,,,,,,conical'],
    'ParachuteDATA.CSV': ['n sides,OD,ID,Shroud Count,Shroud Len,Shroud Material,Chute Thickness,Chute Material,Mass Units,Mass',
      '0,8,18,0,8,24,,,,2,5'],
    'StreamerDATA.CSV': ['Length,Width,Thickness,Count,Material', '0,20,2,0.01,1,Mylar'],
  };

  function csv(dir, file, rows) {
    const heading = fixtures[file] ? `Mfg.,Part No.,Desc.,Units,${fixtures[file][0]}` : HEADER;
    writeFileSync(join(dir, file), [heading, ...rows].join('\n'));
  }

  function world(bodyTubeRows, presets) {
    const dir = mkdtempSync(join(tmpdir(), 'rocksim-'));
    for (const { file } of FILES) {
      csv(dir, file, [`Fixture Company,Fixture Part,fixture,${fixtures[file]?.[1] ?? tube}`]);
    }
    if (bodyTubeRows.length) csv(dir, 'Body_tubeDATA.CSV', bodyTubeRows);
    const presetsPath = join(dir, 'presets.json');
    writeFileSync(presetsPath, JSON.stringify({ count: presets.length, presets }, null, 1) + '\n');
    const jsonOut = join(dir, 'report.json');
    return {
      dir,
      run: () => main({ argv: [], csvDir: dir, presetsPath, dryRun: false, jsonOut }),
      presets: () => JSON.parse(readFileSync(presetsPath, 'utf8')).presets.filter(p => p.manufacturer !== 'Fixture Company'),
      report: () => JSON.parse(readFileSync(jsonOut, 'utf8')),
    };
  }
  const bt205 = { kind: 'BodyTube', manufacturer: 'Estes', partNo: 'BT205', insideDiameter: 0.018034,
    outsideDiameter: 0.0186944, length: 0.4572 };

  it('S10b-b1 skips couplers with bores at least as wide as their outside diameter', () => {
    const w = world([], []);
    try {
      csv(w.dir, 'TubeCouplerDATA.CSV', ['Example,Equal,equal,0,2,2,4,Paper', 'Example,Wide,wide,0,3,2,4,Paper', 'Example,Good,good,0,1,2,4,Paper']);
      expect(w.run()).toBe(0);
      expect(w.presets().map(p => p.partNo)).toEqual(['Good']);
      expect(w.report().badRows.filter(row => row.includes('inside diameter'))).toHaveLength(2);
    } finally {
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it.each(['Body_tubeDATA.CSV', 'FinsDATA.CSV'])('S10b-g7 refuses a report over %s even on dry run', (file) => {
    const w = world([], []);
    try {
      const jsonOut = join(w.dir, file);
      writeFileSync(jsonOut, 'keep this source');
      expect(main({ argv: [], csvDir: w.dir, presetsPath: join(w.dir, 'presets.json'), dryRun: true, jsonOut })).toBe(4);
      expect(readFileSync(jsonOut, 'utf8')).toBe('keep this source');
    } finally {
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it('Dec21:S10b-9 reports an invalid unit only for positive mass', () => {
    const w = world(['', 'Example,A,a,0,1,1.1,4,Paper,,grm,5', 'Example,B,b,0,1,1.1,5,Paper,,grm,0'], []);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(w.run()).toBe(0);
      expect(warn.mock.calls.filter(([message]) => message.includes('grm'))).toEqual([[expect.stringContaining('grm')]]);
      expect(w.report().badRows).toEqual(['Body_tubeDATA.CSV line 3: invalid mass unit "grm" for listed mass 5']);
      expect(w.presets()[0]).not.toHaveProperty('mass');
    } finally {
      warn.mockRestore();
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it.each([['--dry-run'], ['--dryrun'], ['--json=']])('Dec21:S10b-2 and S10b-g10 protect catalogue bytes with %s', flag => {
    const w = world([], []);
    const presetsPath = join(w.dir, 'presets.json');
    const before = readFileSync(presetsPath, 'utf8');
    try {
      const argv = flag === '--dry-run' ? [flag, '--json', presetsPath] : [flag];
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        expect(main({ argv: ['node', 'script', ...argv], csvDir: w.dir, presetsPath })).toBe(4);
        if (flag === '--dryrun') expect(error).toHaveBeenCalledWith(expect.stringContaining("Unknown option '--dryrun'"));
      } finally { error.mockRestore(); }
      expect(readFileSync(presetsPath, 'utf8')).toBe(before);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it('Dec21:S10b-2 protects catalogue bytes through a directory junction', () => {
    const w = world([], []);
    const presetsPath = join(w.dir, 'presets.json');
    const before = readFileSync(presetsPath, 'utf8');
    const alias = join(w.dir, 'alias');
    try {
      symlinkSync(w.dir, alias, 'junction');
      const argv = ['node', 'script', '--dry-run', '--json', join(alias, 'presets.json')];
      expect(main({ argv, csvDir: w.dir, presetsPath })).toBe(4);
      expect(readFileSync(presetsPath, 'utf8')).toBe(before);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it.each([
    ['NoseconeDATA.CSV', '0,10,2,5,0,0,-1,conical,,,,,'],
    ['TransitionDATA.CSV', '0,0,0,2,10,3,0,0,0,-1,,,,,,conical'],
    ['Body_tubeDATA.CSV', '0,-1,1.1,4,Paper,,2,5'],
  ])('Dec21:S10b-g5 skips a negative measurement in %s', (file, cells) => {
    const w = world([], []);
    try {
      csv(w.dir, file, [
        `Example,NEGATIVE,negative dimension,${cells}`,
        `Fixture Company,Fixture Part,fixture,${fixtures[file]?.[1] ?? tube}`,
      ]);
      expect(w.run()).toBe(0);
      expect(w.presets()).toEqual([]);
      expect(w.report().badRows).toContainEqual(expect.stringContaining(`${file} line 2: Example NEGATIVE (negative value`));
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it('maps textual parabolic to the same ellipsoid as RockSim code 2', () => {
    expect(mapShape('parabolic')).toBe('ELLIPSOID');
    expect(mapShape('parabolic')).toBe(mapShape('2'));
    expect(mapShape('5')).toBe('PARABOLIC');
    const nose = FILES.find(s => s.kind === 'NoseCone');
    expect(nose.parse(['Acme', 'N', 'nose', '0', '10', '2', '', '', '', '0', 'parabolic'], IN).shape).toBe('ELLIPSOID');
  });

  it.each(['different shape', 'different construction', 'different parameter', 'unknown shape'])('keeps a nose with %s despite matching dimensions', difference => {
    const existing = { kind: 'NoseCone', manufacturer: 'Madcow', partNo: 'HAACK-N',
      outsideDiameter: 2 * IN, length: 10 * IN, shape: 'HAACK', filled: true };
    if (difference === 'different parameter') existing.shapeParameter = 0.25;
    const w = world([], [existing]);
    try {
      const shape = difference === 'different shape' ? 'conical' : difference === 'unknown shape' ? 'mystery' : 'sears-haack';
      const thickness = difference === 'different construction' ? '0.1' : '0';
      csv(w.dir, 'NoseconeDATA.CSV', [`Madcow,NEW-N,nose,0,10,2,5,0,0,${thickness},${shape},,,,,`]);
      expect(w.run()).toBe(0);
      expect(w.presets()).toHaveLength(2);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it('reports a shape conflict for the same part number', () => {
    const w = world([], [{ kind: 'NoseCone', manufacturer: 'Madcow', partNo: 'NEW-N',
      outsideDiameter: 2 * IN, length: 10 * IN, shape: 'HAACK', filled: true }]);
    try {
      csv(w.dir, 'NoseconeDATA.CSV', ['Madcow,NEW-N,nose,0,10,2,5,0,0,0,conical,,,,,']);
      expect(w.run()).toBe(0);
      expect(w.presets()).toHaveLength(1);
      expect(w.report().conflicts[0].fields).toContainEqual({ dim: 'shape', openrocket: 'HAACK', rocksim: 'CONICAL' });
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it('keeps different shapes within one CSV and deduplicates identical profiles', () => {
    const w = world([], []);
    try {
      csv(w.dir, 'NoseconeDATA.CSV', [
        'Madcow,N,nose,0,10,2,5,0,0,0,conical,,,,,',
        'Madcow,N,nose,0,10,2,5,0,0,0,sears-haack,,,,,',
        'Madcow,N,nose,0,10,2,5,0,0,0,conical,,,,,',
      ]);
      expect(w.run()).toBe(0);
      expect(w.presets().map(p => p.shape)).toEqual(['CONICAL', 'HAACK']);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it('also preserves a transition with a different profile', () => {
    const w = world([], [{ kind: 'Transition', manufacturer: 'Madcow', partNo: 'OLD',
      foreOutsideDiameter: 2 * IN, aftOutsideDiameter: 3 * IN, length: 10 * IN, shape: 'HAACK', filled: true }]);
    try {
      const row = ['Madcow', 'NEW', 'transition', '0', '0', '0', '2', '10', '3', '0', '0', '0', '0', '', '', '', '', '', 'conical'];
      csv(w.dir, 'TransitionDATA.CSV', [row.join(',')]);
      expect(w.run()).toBe(0);
      expect(w.presets()).toHaveLength(2);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it('keeps two transitions that differ only in shoulder geometry', () => {
    const w = world([], []);
    try {
      csv(w.dir, 'TransitionDATA.CSV', [
        'Madcow,TR-1,transition,mm,25,50,54,100,75,0,20,71,0,,,,,,conical',
        'Madcow,TR-2,transition,mm,46,50,54,100,75,0,20,71,0,,,,,,conical',
      ]);
      expect(w.run()).toBe(0);
      expect(w.presets()).toMatchObject([
        { kind: 'Transition', partNo: 'TR-1', foreShoulderLength: 0.025 },
        { kind: 'Transition', partNo: 'TR-2', foreShoulderLength: 0.046 },
      ]);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it('omits and reports inherited material names from CSV cells', () => {
    const w = world(['constructor', 'toString', '__proto__'].map((material, i) =>
      `Estes,TEST-${i},tube,0,1,1.1,${12 + i},${material},,2,20`), []);
    try {
      expect(w.run()).toBe(0);
      expect(w.presets()).toHaveLength(3);
      for (const p of w.presets()) expect(p).not.toHaveProperty('material');
      for (const name of ['constructor', 'toString', '__proto__']) {
        expect(w.report().unmapped).toContainEqual([name, 1]);
      }
    } finally {
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it('appends a new part in SI, marked as RockSim\'s', () => {
    const w = world(['Estes,BT-60,tube,0,1.595,1.637,18,Kraft phenolic,,2,20'], [bt205]);
    try {
      expect(w.run()).toBe(0);
      const added = w.presets().find((p) => p.partNo === 'BT-60');
      expect(added).toMatchObject({ source: 'rocksim', insideDiameter: round7(1.595 * IN), length: round7(18 * IN),
        mass: 0.02, material: { name: 'Kraft phenolic', type: 'BULK', density: 950 } });
    } finally {
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it('meets a catalogue part under the SHARED part-number key, not a private one', () => {
    // "BT-20.5" and "BT205" are one part to presetKey. The private key kept the
    // dot, so with dimensions over 2 % apart this row was appended as a second
    // part; now it is the same part, and a logged conflict (OpenRocket wins).
    const w = world(['Estes,BT-20.5,tube,0,0.71,0.736,24,Kraft phenolic,,2,5'], [bt205]);
    try {
      expect(w.run()).toBe(0);
      expect(w.presets().map((p) => p.partNo)).toEqual(['BT205']);
      expect(w.report().conflicts.map((c) => c.partNo)).toEqual(['BT-20.5']);
    } finally {
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it('refuses to write two spellings of one maker', () => {
    // Neither spelling is in DISPLAY or the catalogue, so each row keeps its own.
    const w = world([
      'Acme Rockets,A-1,tube,0,1,1.1,12,Kraft phenolic,,2,5',
      'ACME ROCKETS,A-2,tube,0,2,2.1,12,Kraft phenolic,,2,9',
    ], [bt205]);
    try {
      expect(w.run()).toBe(1);
      expect(w.presets().map((p) => p.partNo)).toEqual(['BT205']);
    } finally {
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it('files a row under the catalogue\'s spelling of its maker', () => {
    const cat = { ...bt205, manufacturer: 'Apogee Components', partNo: 'X1' };
    const w = world(['APOGEE components,X-2,tube,0,1,1.1,12,Kraft phenolic,,2,5'], [cat]);
    try {
      expect(w.run()).toBe(0);
      expect(w.presets().find((p) => p.partNo === 'X-2').manufacturer).toBe('Apogee Components');
    } finally {
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it('says where the CSVs are expected when none are configured, and writes nothing', () => {
    const w = world([], [bt205]);
    try {
      const before = readFileSync(join(w.dir, 'presets.json'), 'utf8');
      expect(main({ argv: [], csvDir: '', presetsPath: join(w.dir, 'presets.json') })).toBe(1);
      expect(readFileSync(join(w.dir, 'presets.json'), 'utf8')).toBe(before);
    } finally {
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it.each(['', `${HEADER}\n`, 'bad header\nApogee,13057,lug,mm,7,8,76,Paper,,g,1', `${HEADER}\n,,,,,,`])(
    'refuses an incomplete required lug CSV %j before writing either output', contents => {
      const w = world([], [bt205]);
      try {
        writeFileSync(join(w.dir, 'LaunchLugDATA.CSV'), contents);
        const presetsPath = join(w.dir, 'presets.json');
        const before = readFileSync(presetsPath, 'utf8');
        expect(w.run()).toBe(1);
        expect(readFileSync(presetsPath, 'utf8')).toBe(before);
        expect(() => w.report()).toThrow(/ENOENT/);
      } finally { rmSync(w.dir, { recursive: true, force: true }); }
    },
  );

  it.each([
    ['missing length', 'Apogee,TRUNC,tube,mm,,9,'],
    ['missing OD', 'Apogee,TRUNC,tube,mm,7,,76'],
    ['ID equal to OD', 'Apogee,TRUNC,tube,mm,9,9,76'],
    ['ID greater than OD', 'Apogee,TRUNC,tube,mm,10,9,76'],
    ['negative ID', 'Apogee,TRUNC,tube,mm,-1,9,76'],
  ])('refuses a lug population with %s without writing either output', (_case, row) => {
    const w = world([], [bt205]);
    try {
      csv(w.dir, 'LaunchLugDATA.CSV', [row]);
      const presetsPath = join(w.dir, 'presets.json');
      const before = readFileSync(presetsPath, 'utf8');
      expect(w.run()).toBe(1);
      expect(readFileSync(presetsPath, 'utf8')).toBe(before);
      expect(() => w.report()).toThrow(/ENOENT/);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it('counts a lug with positive OD and length when ID is omitted', () => {
    const w = world([], []);
    try {
      csv(w.dir, 'LaunchLugDATA.CSV', ['Apogee,LUG,lug,mm,,9,76']);
      expect(w.run()).toBe(0);
      expect(w.presets()).toMatchObject([{ kind: 'LaunchLug', partNo: 'LUG', outsideDiameter: 0.009, length: 0.076 }]);
      expect(w.presets()[0]).not.toHaveProperty('insideDiameter');
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it.each([
    ['missing', null],
    ['has swapped mass columns', HEADER.replace('MassUnits,Mass', 'Mass,Mass Units')],
    ['has the wrong material column', HEADER.replace('Length,Material', 'Length,Description')],
  ])('refuses a required lug CSV that is missing or malformed (%s) without writing either output', (_case, header) => {
    const w = world([], [bt205]);
    try {
      const lug = join(w.dir, 'LaunchLugDATA.CSV');
      if (header === null) rmSync(lug);
      else writeFileSync(lug, `${header}\nApogee,13057,lug,mm,7,8,76,Paper,,g,1`);
      const presetsPath = join(w.dir, 'presets.json');
      const before = readFileSync(presetsPath, 'utf8');
      expect(w.run()).toBe(1);
      expect(readFileSync(presetsPath, 'utf8')).toBe(before);
      expect(() => w.report()).toThrow(/ENOENT/);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it('does not admit otherwise valid parts with invalid length-unit prefixes', () => {
    const w = world(['Estes,GOOD,tube,mm,20,22,100,Paper,,g,5',
      'Estes,BAD-IN,tube,invalid,20,22,100,Paper,,g,5', 'Estes,BAD-MM,tube,mm/s,20,22,100,Paper,,g,5'], []);
    try {
      expect(w.run()).toBe(0);
      expect(w.presets()).toMatchObject([{ partNo: 'GOOD', length: 0.1 }]);
      expect(w.report().perFile['Body_tubeDATA.CSV'].skipped).toBe(2);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it('excludes the two Apogee rail buttons while keeping real launch lugs', () => {
    const w = world([], []);
    try {
      csv(w.dir, 'LaunchLugDATA.CSV', [
        'Apogee,13057,1/4in X 3in Launch Lug,mm,7.264400,8.331200,76.200000,Paper,38.100000,g,1.300000',
        'Apogee,13060,Rail  Button 1010 with screw and flange,mm,0.000000,9.677400,9.677400,Delrin Plastic,4.826000,g,1.900000',
        'Apogee,13063,Large Rail Button 1515 with screw and flange,mm,0,16.002,11.176,Delrin Plastic,8.001,g,6.7',
      ]);
      expect(w.run()).toBe(0);
      expect(w.presets().map(p => p.partNo)).toEqual(['13057']);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  function openNose(manufacturer, partNo, presets) {
    const { tree } = importRkt(`<RockSimDocument><DesignInformation><RocketDesign>
      <Name>Test rocket</Name><StageCount>1</StageCount><Stage3Parts><NoseCone><Name>Nose</Name>
      <PartMfg>${manufacturer}</PartMfg><PartNo>${partNo}</PartNo><Len>241.3</Len><BaseDia>58.42</BaseDia>
      </NoseCone></Stage3Parts></RocketDesign></DesignInformation></RockSimDocument>`, { presets });
    return tree.components[0].children.find(part => part.type === 'nosecone');
  }

  const madcowDescription = '5.5" Fiberglass 5:1 Conical Nose Cone';
  const madcowNose = partNo =>
    `Madcow Rocketry,${partNo},"5.5"" Fiberglass 5:1 Conical Nose Cone",0,30,5.5,0,5.75,5.28,0,0,1,Fiberglass,0,2,494.3,0`;

  it.each([
    ['description first', ['', '20541']],
    ['stock number first', ['20541', '']],
  ])('links a Madcow nose by both identifiers after a fresh merge (%s)', (_order, numbers) => {
    const w = world([], []);
    try {
      csv(w.dir, 'NoseconeDATA.CSV', numbers.map(madcowNose));
      expect(w.run()).toBe(0);
      const presets = w.presets();
      expect(presets).toMatchObject([{ partNo: madcowDescription, altPartNos: ['20541'] }]);
      expect(w.report().added).toContain(`NoseCone Madcow ${madcowDescription}`);
      for (const partNo of [madcowDescription, '20541']) {
        expect(openNose('Madcow', partNo, presets).presetPartNo).toBe(madcowDescription);
      }
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it('backfills the stock number on an existing Madcow nose whose only key is its description', () => {
    const w = world([], [{ kind: 'NoseCone', manufacturer: 'Madcow', partNo: madcowDescription,
      description: madcowDescription, source: 'rocksim', shape: 'CONICAL', filled: true,
      length: 0.762, outsideDiameter: 0.1397, shoulderLength: 0.14605, shoulderDiameter: 0.134112 }]);
    try {
      csv(w.dir, 'NoseconeDATA.CSV', [madcowNose('20541')]);
      expect(w.run()).toBe(0);
      expect(w.presets()).toMatchObject([{ partNo: madcowDescription, altPartNos: ['20541'] }]);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it('uses the PML nose shoulder to reject the Intellicone match and link the stock number', () => {
    const cone = { kind: 'NoseCone', manufacturer: 'Public Missiles', shape: 'OGIVE',
      length: 0.2413, outsideDiameter: 0.05842, shoulderDiameter: 0.055245, thickness: 0.003175 };
    const intellicone = { ...cone, partNo: 'PML IC-2.1-1.1', shoulderLength: 0.0762 };
    const pml = { ...cone, partNo: 'PML PNC-2.15', shoulderLength: 0.04445 };
    const w = world([], [intellicone, pml]);
    try {
      csv(w.dir, 'NoseconeDATA.CSV', ['Public Missiles,PNC-2.15,Plastic nose cone,0,9.5,2.3,4.2,1.75,2.17,0.125,1,1,Polystyrene PS,7.5,0,3.5,0']);
      expect(w.run()).toBe(0);
      const presets = w.presets();
      expect(presets).toEqual([intellicone, { ...pml, altPartNos: ['PNC-2.15'] }]);
      expect(w.report().duplicatesByDims).toEqual([expect.stringContaining('== existing Public Missiles PML PNC-2.15')]);
      expect(openNose('Public Missiles', 'PNC-2.15', presets).presetPartNo).toBe(pml.partNo);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it('prefers the PML PNC-2.56 row when a matching Intellicone appears first', () => {
    const cone = { kind: 'NoseCone', manufacturer: 'Public Missiles', shape: 'OGIVE',
      length: 0.28448, outsideDiameter: 0.06858, shoulderLength: 0.0508, shoulderDiameter: 0.065532, thickness: 0.003175 };
    const intellicone = { ...cone, partNo: 'PML IC-2.6-1.5' };
    const pml = { ...cone, partNo: 'PML PNC-2.56' };
    const w = world([], [intellicone, pml]);
    try {
      csv(w.dir, 'NoseconeDATA.CSV', ['Public Missiles,PNC-2.56,Plastic nose cone,0,11.2,2.7,4.2,2,2.58,0.125,1,1,Polystyrene PS,9,0,5.4,0']);
      expect(w.run()).toBe(0);
      const presets = w.presets();
      expect(presets).toEqual([intellicone, { ...pml, altPartNos: ['PNC-2.56'] }]);
      expect(openNose('Public Missiles', 'PNC-2.56', presets).presetPartNo).toBe(pml.partNo);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it.each([{ shoulderLength: 0.0762 }, { shoulderDiameter: 0.052 }])(
    'keeps a PML CSV nose distinct when the only candidate has a mismatched %j', difference => {
      const intellicone = { kind: 'NoseCone', manufacturer: 'Public Missiles', partNo: 'PML IC-2.1-1.1',
        shape: 'OGIVE', length: 0.2413, outsideDiameter: 0.05842, shoulderLength: 0.04445,
        shoulderDiameter: 0.055118, thickness: 0.003175, ...difference };
      const w = world([], [intellicone]);
      try {
        csv(w.dir, 'NoseconeDATA.CSV', ['Public Missiles,PNC-2.15,Plastic nose cone,0,9.5,2.3,4.2,1.75,2.17,0.125,1,1,Polystyrene PS,7.5,0,3.5,0']);
        expect(w.run()).toBe(0);
        expect(w.presets()).toMatchObject([intellicone, { partNo: 'PNC-2.15', source: 'rocksim' }]);
      } finally { rmSync(w.dir, { recursive: true, force: true }); }
    },
  );

  it('keeps the two identified Quest desktop noses when the CSV puts the model in Description', () => {
    const cone = { kind: 'NoseCone', manufacturer: 'Quest', source: 'desktop-24.12', shape: 'OGIVE', thickness: 0.003175 };
    const desktop = [
      { ...cone, partNo: 'PNC15', length: 0.0254, outsideDiameter: 0.014986, shoulderLength: 0.00635, shoulderDiameter: 0.013716 },
      { ...cone, partNo: 'PNC20', length: 0.064262, outsideDiameter: 0.0199898, shoulderLength: 0.0127, shoulderDiameter: 0.01905 },
    ];
    const w = world([], desktop);
    try {
      csv(w.dir, 'NoseconeDATA.CSV', [
        'Quest,Quest,PNC15,0,1,0.59,0,0.25,0.465,0.125,1,1,Polystyrene PS,0.625,0,0.08,0',
        'Quest,Quest,PNC20,0,2.53,0.787,0,0.5,0.662,0.125,1,1,Polystyrene PS,1.51,0,0.1,0',
      ]);
      expect(w.run()).toBe(0);
      const presets = w.presets();
      expect(presets).toEqual(desktop);
      expect(w.report().conflicts).toMatchObject(desktop.map(({ partNo }) =>
        ({ partNo, fields: [{ dim: 'shoulderDiameter' }] })));
      for (const { partNo } of desktop) expect(openNose('Quest', partNo, presets).presetPartNo).toBe(partNo);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });
});
