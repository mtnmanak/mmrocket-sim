import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inToM, round6 } from './nozzle-db-helpers.mjs';
import { projectNozzleRow } from '../src/services/nozzleProjection.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * build-nozzle-db.mjs, the builder itself, on SYNTHETIC documents. Until
 * 2026-09-23 its work ran at module top level: importing it ran the Python
 * extractor over `docs/RCS Schematics`, read motors.json, wrote nozzles.json,
 * and exited when the folder was missing, which it is on CI. So the body that
 * turns the tested helpers (nozzle-db.test.mjs) into rows had no test at all
 * (AUDIT row 480). It now runs only as the entry point and exports the
 * composition, which is what these tests drive.
 *
 * The part numbers, sizes and filenames below are made up to exercise the
 * rules, not AeroTech's or Loki's data; the shipped file is screened by
 * nozzle-db.test.mjs.
 */

// Every call into node:fs and node:child_process, recorded. While `block` is
// set (everywhere but the main() tests, which need a scratch folder) any such
// call throws instead of happening, so a module that still did its work at
// import (the old one) fails here without reading docs/ or touching
// nozzles.json.
const { io, recorded } = vi.hoisted(() => {
  const io = { calls: [], block: true };
  const recorded = (prefix) => async (importOriginal) => {
    const real = await importOriginal();
    const wrap = (name, fn) => new Proxy(fn, {
      apply(target, self, args) {
        io.calls.push(`${prefix}.${name}(${String(args[0])})`);
        if (io.block) throw new Error(`${prefix}.${name} called while the test forbids it`);
        return Reflect.apply(target, self, args);
      },
    });
    const mocked = Object.fromEntries(Object.entries(real)
      .map(([k, v]) => [k, typeof v === 'function' ? wrap(k, v) : v]));
    return { ...mocked, default: mocked };
  };
  return { io, recorded };
});
vi.mock('node:fs', recorded('fs'));
vi.mock('node:child_process', recorded('child_process'));

const builder = () => import('./build-nozzle-db.mjs');

describe('drawing catalogue raw designation precedence', () => {
  it('S10a-2 never splits a thrust number or chooses between tied common names', async () => {
    const { findMotor } = await builder();
    const g125 = { motorId: 'g125', designation: 'G125T', commonName: 'G125', diameter: 29 };
    const g12 = { motorId: 'g12', designation: 'G12ST', commonName: 'G12', diameter: 29 };
    expect.soft(findMotor([g125], 'G12', 29)).toBeNull();
    expect.soft(findMotor([g125, g12], 'G12', 29)?.entry).toBe(g12);
    expect(findMotor([g12, { ...g12, commonName: 'G12S', designation: 'G12W' }], 'G12', 29)).toBeNull();
  });
  const raw = {
    motorId: 'plain', designation: 'I999W', commonName: 'I999', diameter: 54,
    caseInfo: 'RMS-54/852', type: 'reload', availability: 'OOP',
  };
  const display = { ...raw, motorId: 'display', designation: 'HP-I999W', availability: 'regular' };

  it.each(['I999W', 'i999w'])('prefers raw %s over an available display-only match', async (designation) => {
    const { findMotor } = await builder();
    for (const catalogue of [[display, raw], [raw, display]]) {
      expect(findMotor(catalogue, designation, 54, 'RMS-54-852 High Power')).toMatchObject({
        entry: { motorId: 'plain' }, caseAgrees: true, ambiguous: false,
      });
    }
  });

  it('keeps single-use type and case agreement ahead of raw spelling', async () => {
    const { findMotor } = await builder();
    expect(findMotor([raw, { ...display, type: 'SU' }], 'I999W', 54, '54mm', true))
      .toMatchObject({ entry: { motorId: 'display' }, ambiguous: false });
    expect(findMotor([{ ...raw, caseInfo: 'RMS-54/1706' }, display], 'I999W', 54, 'RMS-54-852 High Power'))
      .toMatchObject({ entry: { motorId: 'display' }, caseAgrees: true, ambiguous: false });
    expect(findMotor([{ ...raw, diameter: 56 }, display], 'I999W', 54, 'RMS-54-852 High Power'))
      .toMatchObject({ entry: { motorId: 'display' }, ambiguous: false });
  });

  it('retains availability and ambiguity for otherwise equal raw matches', async () => {
    const { findMotor } = await builder();
    expect(findMotor([raw, { ...raw, motorId: 'available', availability: 'regular' }], 'I999W', 54, 'RMS-54/852'))
      .toMatchObject({ entry: { motorId: 'available' }, ambiguous: true });
    expect(findMotor([raw, display], 'I999', 54, 'RMS-54/852'))
      .toMatchObject({ entry: { motorId: 'display' }, ambiguous: true });
    expect(findMotor([raw, display], 'I999W-L', 54, 'RMS-54/852'))
      .toMatchObject({ entry: { motorId: 'display' }, ambiguous: true });
    expect(findMotor([raw, display], 'HP-I999W', 54, 'RMS-54/852'))
      .toMatchObject({ entry: { motorId: 'display' }, ambiguous: false });
  });
});

it('S10a-1 reports changed, downgraded, and missing published exits by motor ID', async () => {
  const { verifyPublishedExits } = await builder();
  const row = { motorId: 'id', manufacturer: 'AeroTech', designation: 'K1100', exitDiameterIn: 1.25,
    exitConfidence: 'high', alternatives: [{ nozzlePartNo: 'alt', exitDiameterIn: 1.046 }] };
  const published = { motors: [row] };
  const changed = { motors: [{ ...row, exitDiameterIn: 1.1, exitConfidence: 'medium', alternatives: [] }] };
  expect(() => verifyPublishedExits(published, published)).not.toThrow();
  expect(() => verifyPublishedExits(published, changed)).toThrow(/\(id\).*exitDiameterIn.*1\.1[\s\S]*exitConfidence.*medium[\s\S]*alternatives.*\[\]/);
  expect(() => verifyPublishedExits(published, { motors: [] })).toThrow(/exitDiameterIn.*\(absent\)/);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(() => verifyPublishedExits(published, changed, true)).not.toThrow();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('exitDiameterIn'));
  } finally { warn.mockRestore(); }
});

describe('importing the builder', () => {
  it('reads no data, writes nothing and runs nothing: no docs/, no motors.json, no nozzles.json', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit(${code}) at import`);
    });
    try {
      vi.resetModules(); // evaluate it afresh, whatever an earlier test loaded
      io.calls.length = 0;
      const mod = await builder();
      // Entry-point guards may probe the runner identity; every data read and
      // child process remains blocked. The blocked probe is caught by isMain.
      expect(io.calls.filter(call => call !== `fs.realpathSync(${process.argv[1]})`)).toEqual([]);
      expect(exit).not.toHaveBeenCalled();
      expect(typeof mod.main).toBe('function');
      expect(typeof mod.buildNozzleDb).toBe('function');
    } finally {
      exit.mockRestore();
    }
  });
});

// ------------------------------------------------------------ the documents

/** An assembly drawing as extract-nozzle-pdfs.py reports it. */
const assembly = (file, lomRows, extra = {}) => ({
  file,
  docFamily: 'reloadable',
  caseFolder: file.split('/')[0],
  atFamilyRoot: false,
  designationFromFile: file.split('/')[1].replace(/ Assembly.*$/, ''),
  foundLomHeader: true,
  designationOnSheet: true,
  designationStemOnSheet: true,
  revisions: [],
  lomRows: [{ part: '04580', desc: 'NOZZLE CAP' }, ...lomRows],
  ...extra,
});
const specPage = (code, summary) => ({
  file: `Nozzles/${code}.mhtml`, productCode: code, title: `Nozzle ${code}`, summary, readOn: '2026-09-08',
});
/** A nozzle drawing that prints AeroTech's dash-number rule. */
const drawing = (part, dashRows = []) => ({
  file: `Nozzles/rcs_${part}_nozzle_dwg.pdf`,
  titlePartNo: part,
  text: `DASH NUMBERS INDICATE IN-HOUSE MACHINING OF THROAT DIAMETER ${part} SCALE 1 / 1`,
  statesDashNumberRule: true,
  callouts: [],
  dashRows,
  revisions: [],
});

const NEW_SHEET = 'RMS-54-1706 High Power/K1100T-L Assembly (New Single-Throat Nozzle).pdf';
const OLD_SHEET = 'RMS-54-1706 High Power/K1100T-M Assembly (Original Nozzle).pdf';
const M_SHEET = 'RMS-98-10240 High Power/M1000W-L Assembly.pdf';

const RAW = () => ({
  specPages: [
    specPage('01670', 'Nozzle for 54mm motors. Dimensions: 1.600" O.D. 0.455" diameter throat 1.250" diameter exit Weight = 60 grams'),
    specPage('01650', 'Nozzle for 54mm motors. Dimensions: 1.600" O.D. 0.600" diameter throat 0.812" diameter exit Weight = 55 grams'),
    specPage('01880', 'Nozzle for 98mm motors. Dimensions: 3.619" O.D. 1.000" diameter throat 1.750" diameter exit Weight = 549 grams'),
  ],
  nozzleDrawings: [drawing('01670'), drawing('01880', [['01880-4', '1.219']])],
  assemblies: [
    assembly(NEW_SHEET, [{ part: '01670-3', desc: 'NOZZLE (54MM) (.615" DT DRILLED)' }]),
    assembly(OLD_SHEET, [{ part: '01650', desc: 'NOZZLE (54MM) (.615" DT DRILLED)' }]),
    assembly(M_SHEET, [{ part: '01880-4', desc: 'NOZZLE (98MM) (1.219" DT DRILLED)' }]),
  ],
  certNozzles: [],
});

const CATALOGUE = () => ({
  generated: '2026-09-19',
  motors: [
    { motorId: 'at-k1100', manufacturerAbbrev: 'AeroTech', designation: 'K1100T', commonName: 'K1100', diameter: 54, caseInfo: 'RMS-54/1706', type: 'reload', availability: 'regular' },
    { motorId: 'at-m1000', manufacturerAbbrev: 'AeroTech', designation: 'M1000W', commonName: 'M1000', diameter: 98, caseInfo: 'RMS-98/10240', type: 'reload', availability: 'regular' },
    { motorId: 'loki-h90', manufacturerAbbrev: 'Loki', designation: 'H90-LR', commonName: 'H90', diameter: 38, caseInfo: '38/240', type: 'reload', availability: 'regular' },
    { motorId: 'loki-n5500', manufacturerAbbrev: 'Loki', designation: 'N5500LW', commonName: 'N5500', diameter: 98, caseInfo: null, type: 'reload', availability: 'regular' },
  ],
});
const aerotechOf = (db) => db.motors.filter((m) => m.manufacturerAbbrev === 'AeroTech');
const lokiOf = (db) => db.motors.filter((m) => m.manufacturerAbbrev === 'Loki');

/** The full composition on the synthetic set, without the shipped tables that name real motors. */
const build = async (over = {}) => (await builder()).buildNozzleDb({
  raw: RAW(), motorsDb: CATALOGUE(),
  lokiSheets: [], lokiReloadList: [], observations: [], measured: [], sheetJoins: [], instructionRows: [], storePages: [], sheetExits: [],
  ...over,
});

describe('Tripoli Motor Testing workbooks', () => {
  it('keeps the source sheets, row numbers, designations, dimensions and test dates', async () => {
    const { TMT_READINGS } = await builder();
    expect(TMT_READINGS.map(r => [r.file, r.sheet, r.row, r.sheetDesignation, r.manufacturer,
      r.designation, r.casingDiameterMm, r.throatIn, r.exitIn, r.impulseNs, r.propellantG, r.testDate])).toEqual([
      ['TMT99AECerts2NAR.xls', 'Certified AeroTech 11-99', 4, 'H55W-SML', 'AeroTech', 'H55W', 29, .169, .330, 162.3, 99.7, '1998-10-10'],
      ['TMT99AECerts2NAR.xls', 'Certified AeroTech 11-99', 14, 'I65W-Plug', 'AeroTech', 'I65W', 54, .265, .500, 665.2, 410, '1997-10-11'],
      ['TMT99AECerts2NAR.xls', 'Certified AeroTech 11-99', 15, 'I132W-ML', 'AeroTech', 'I132W', 38, .375, .563, 610.7, 376.4, '1998-04-19'],
      ['TMT99AECerts2NAR.xls', 'Certified AeroTech 11-99', 26, 'J145H-2J', 'AeroTech', 'J145H_2JET_STD', 54, .300, .800, 825.7, 409.5, '1999-10-23'],
      ['TMT99AECerts2NAR.xls', 'Certified AeroTech 11-99', 28, 'J350W-SML', 'AeroTech', 'J350W-OLD', 38, .292, .689, 697.4, 381.1, '1998-07-19'],
      ['TMT99AECerts2NAR.xls', 'Certified AeroTech 11-99', 35, 'K485HW-3J', 'AeroTech', 'K485H-3JET', 54, .562, 1.125, 1686.8, 923.4, '1999-09-12'],
      ['TMT99AECerts2NAR.xls', 'In Process 11-99', 11, 'H45W-10/15', 'AeroTech', 'H45W', 38, .228, .369, 289.3, 197.4, '1998-05-31'],
      ['TMT99AECerts2NAR.xls', 'In Process 11-99', 12, 'H70W-6/10/14', 'AeroTech', 'H70W', 29, .202, .444, 214.8, 126, '1998-07-18'],
      ['TMT99AECerts2NAR.xls', 'In Process 11-99', 15, 'H125W-SML', 'AeroTech', 'H125W', 29, .265, .45, 321.8, 185.7, '1997-10-11'],
      ['CT_20Jun2000.xls', 'Data To Cert List', 7, '540I240-15A', 'Cesaroni', 'I240', 38, .323, .743, 555.8, 279, '2000-06-17'],
      ['CT_20Jun2000.xls', 'Data To Cert List', 8, '670J300-15A', 'Cesaroni', 'J300', 38, .368, .750, 693.8, 345.4, '2000-06-18'],
      ['CT_20Jun2000.xls', 'Data To Cert List', 9, '800J360-15A', 'Cesaroni', 'J360', 38, .397, .750, 825.7, 413.1, '2000-06-18'],
      ['RW_2000.xls', 'Data To Cert List', 5, 'I80H', 'RATT', 'I80', 29, .265, .55, 367.9, 221.8, '2000-06-03'],
      ['RW_2000.xls', 'Data To Cert List', 6, 'I90LH', 'RATT', 'I90L', 29, .265, .55, 485.2, 289.3, '2000-06-03'],
      ['RW_2000.xls', 'Data To Cert List', 7, 'K240H', 'RATT', 'K240H', 64, .46, 1.0, 1844.7, 1291.956, '2000-06-03'],
    ]);
  });

  const motor = { motorId: 'retired', manufacturerAbbrev: 'Cesaroni', designation: 'I240', commonName: 'I240',
    availability: 'OOP', diameter: 38, type: 'reload' };
  const reading = { file: 'fixture.xls', sheet: 'Fixture', row: 7, year: 2000, motorId: 'retired', manufacturer: 'Cesaroni',
    designation: 'I240', casingDiameterMm: 38, exitIn: .743, throatIn: .323 };
  const withTripoli = (catalogueMotor = motor, tmtReadings = [reading], other = {}) => {
    const motorsDb = CATALOGUE();
    motorsDb.motors.push(catalogueMotor, { ...motor, motorId: 'live', designation: 'I241', availability: 'available' });
    return build({ motorsDb, tmtReadings, ...other });
  };

  it('adds an identified retired motor, with provenance and no nozzle part number', async () => {
    const { db } = await withTripoli();
    const row = db.motors.find(r => r.motorId === motor.motorId);
    expect(row).toMatchObject({ manufacturer: 'Cesaroni', casingDiameterMm: 38, exitDiameterIn: .743, throatDiameterIn: .323,
      exitSource: 'tripoli-sheet', exitConfidence: 'medium', provenance: { exitFrom: expect.stringMatching(/Tripoli Motor Testing.*2000.*Sue McMurray/) } });
    expect(row.exitDiameterM).toBeCloseTo(.0188722, 6);
    expect(row.throatDiameterM).toBeCloseTo(.0082042, 6);
    expect(row).not.toHaveProperty('nozzlePartNo');
    expect(db.counts.tripoliSheetRows).toBe(1);
    expect(db.coverage.byManufacturer.Cesaroni.byCasingDiameterMm[38])
      .toEqual({ inProduction: 1, withNozzleRow: 0, withExitDiameter: 0, missing: ['I241'] });
    expect(Object.values(db.uncovered).flat()).toContain('I241');
    expect(Object.values(db.uncovered).flat()).not.toContain('I240');
  });

  it.each([
    [{ motorId: 'another' }, /unknown motorId/],
    [{ manufacturerAbbrev: 'RATT' }, /catalogue manufacturer/],
    [{ designation: 'I241' }, /catalogue designation/],
    [{ availability: 'available' }, /not out of production/],
    [{ diameter: 54 }, /workbook casing/],
  ])('refuses a mismatched catalogue record %o', async (change, error) => {
    await expect(withTripoli({ ...motor, ...change })).rejects.toMatchObject({ name: 'BuildRefused', message: expect.stringMatching(error) });
  });

  it('refuses a motor that already has a measured row', async () => {
    const measured = [{ manufacturer: 'Cesaroni', partNo: 'test', exitDiameterIn: .7, measuredBy: 'Fixture', measuredOn: '2026-01-01',
      appliesTo: [{ motorId: 'retired', designation: 'I240' }] }];
    await expect(withTripoli(motor, [reading], { measured })).rejects.toThrow(/already has a nozzle row/);
  });

  it('refuses a second reading for the same motor', async () => {
    await expect(withTripoli(motor, [reading, { ...reading, row: 8 }])).rejects.toThrow(/duplicate Tripoli transcription/);
  });

  it.each([{ exitIn: NaN }, { exitIn: Infinity }, { exitIn: '.743' }, { throatIn: 0 },
    { throatIn: -1 }, { exitIn: .25 }, { exitIn: 2 }])('refuses unusable dimensions %o', async change => {
    await expect(withTripoli(motor, [{ ...reading, ...change }])).rejects.toThrow(/unusable nozzle dimensions/);
  });
});

// ------------------------------------------------------------ the AeroTech rows

describe('the AeroTech rows, one per drawing and then one per motor', () => {
  it('S10a-g5 refuses duplicate nozzle drawings with different exits', async () => {
    const raw = RAW();
    raw.nozzleDrawings.push({ ...raw.nozzleDrawings[0], file: 'Nozzles/revision.pdf', titleExitIn: '.5' });
    await expect(build({ raw })).rejects.toThrow(/01670.*rcs_01670_nozzle_dwg.pdf.*revision.pdf/);
  });

  it('S10a-b8 carries the known reason for a blank exit through the public projection', async () => {
    const raw = RAW();
    raw.assemblies = [assembly('54mm/J615ST-20A', [{ part: '01680', desc: 'NOZZLE AEROSPIKE' }], { docFamily: 'dms' })];
    const motorsDb = { ...CATALOGUE(), motors: [{ motorId: 'j615', manufacturerAbbrev: 'AeroTech',
      designation: 'J615ST', commonName: 'J615', diameter: 54, type: 'SU', availability: 'regular' }] };
    const { db } = await build({ raw, motorsDb });
    expect(projectNozzleRow(db.motors.find(row => row.motorId === 'j615'))).toMatchObject({
      exitConfidence: 'none', confidenceNote: expect.stringMatching(/^Aerospike.*Deliberately blank\.$/),
    });
  });

  it('S10a-b2 names both throats and the selected one when the exits agree', async () => {
    const raw = RAW();
    raw.assemblies[0].lomRows[1].desc = 'NOZZLE 54MM .172" DT DRILLED';
    raw.assemblies[1].lomRows[1] = { part: '01670-3', desc: 'NOZZLE 54MM .156" DT DRILLED' };
    const { db } = await build({ raw });
    expect(db.motors.find(row => row.motorId === 'at-k1100')).toMatchObject({
      throatVariants: [0.156, 0.172], confidenceNote: expect.stringMatching(/0\.156, 0\.172 in.*uses 0\.172 in/),
    });
  });
  it.each(['1.2.3', '0,25', '.2e-3', '1/2', '1 / 2'])('omits malformed title and dash diameters: %s', async token => {
    const raw = RAW();
    raw.nozzleDrawings.push({ ...drawing('01670-3'), titleExitIn: token, titleThroatIn: token });
    raw.nozzleDrawings[0].dashRows.push(['01670-3', token, token]);
    raw.assemblies[0].lomRows[1].desc = 'NOZZLE';
    raw.specPages = raw.specPages.filter(page => page.productCode !== '01670');
    const { aerotechDrawingRows } = await builder();
    const { parts } = aerotechDrawingRows(raw, aerotechOf(CATALOGUE()));
    const part = parts.get('01670-3');
    expect(part).toBeDefined();
    expect(part.exitDiameterIn).toBeUndefined();
    expect(part.throatDiameterIn).toBeUndefined();
  });
  it('carries the base part\'s exit across a dash number, and reads the throat off the motor\'s own sheet', async () => {
    const { aerotechDrawingRows, oneRowPerMotor } = await builder();
    const raw = RAW();
    const { rows, perDrawing, unmatched, unresolved } = aerotechDrawingRows(raw, aerotechOf(CATALOGUE()));
    expect(perDrawing).toHaveLength(3);
    expect(unmatched).toEqual([]);
    expect(unresolved).toEqual([]);
    const m = oneRowPerMotor(rows, raw.assemblies).find((r) => r.motorId === 'at-m1000');
    expect(m).toMatchObject({
      manufacturer: 'AeroTech',
      designation: 'M1000W-L',
      catalogDesignation: 'M1000W',
      caseFamily: 'RMS-98-10240 High Power',
      docFamily: 'reloadable',
      casingDiameterMm: 98,
      nozzlePartNo: '01880-4',
      // 01880-4 has no page of its own: the base part's moulded exit, under the
      // rule the base drawing prints, so graded high.
      exitDiameterIn: 1.75,
      exitDiameterM: round6(inToM(1.75)),
      exitSource: 'base-spec-page',
      exitConfidence: 'high',
      // The throat is this motor's, from its own LIST OF MATERIAL row, not the base part's 1.000.
      throatDiameterIn: 1.219,
      throatDiameterM: round6(inToM(1.219)),
    });
    expect(m.exitAmbiguous).toBeUndefined();
    expect(m.confidenceNote).toBeUndefined();
    expect(m.provenance).toMatchObject({
      exitFrom: 'Nozzles/01880.mhtml',
      assemblyDrawings: [M_SHEET],
      caseAgrees: true,
    });
  });

  it('keeps both of two published nozzles, picks the one the sheet names as newer, and says so', async () => {
    const { aerotechDrawingRows, oneRowPerMotor } = await builder();
    const raw = RAW();
    const { rows } = aerotechDrawingRows(raw, aerotechOf(CATALOGUE()));
    const k = oneRowPerMotor(rows, raw.assemblies).find((r) => r.motorId === 'at-k1100');
    expect(k).toMatchObject({
      designation: 'K1100T-L',
      nozzlePartNo: '01670-3',
      exitDiameterIn: 1.25,
      exitAmbiguous: true,
      exitPickedBy: 'sheet-label',
      // "high" off its own sheet, but never high while two sheets disagree.
      exitConfidence: 'medium',
    });
    expect(k.alternatives).toEqual([{
      nozzlePartNo: '01650',
      exitDiameterM: round6(inToM(0.812)),
      exitDiameterIn: 0.812,
      throatDiameterM: round6(inToM(0.615)),
      assemblyDrawing: OLD_SHEET,
      lomDescription: 'NOZZLE (54MM) (.615" DT DRILLED)',
    }]);
    expect(k.confidenceNote).toBe('AeroTech publish two nozzles for this motor (01670-3 1.25 in against 01650 0.812 in). '
      + "The one used here is the one AeroTech's own sheet name calls the newer; "
      + 'check which nozzle is in your reload kit before trusting the exit area.');
    expect(k.provenance.assemblyDrawings).toEqual([NEW_SHEET, OLD_SHEET].sort());
  });

  it('retains three exits when two alternatives share a part number', async () => {
    const { aerotechDrawingRows, oneRowPerMotor } = await builder();
    const raw = RAW();
    const { rows } = aerotechDrawingRows(raw, aerotechOf(CATALOGUE()));
    const group = rows.filter(r => r.motorId === 'at-k1100');
    const alternative = group.find(r => r.nozzlePartNo === '01650');
    const third = { ...alternative, exitDiameterIn: 1.0458, exitDiameterM: round6(inToM(1.0458)) };
    const k = oneRowPerMotor([...group, third, third], raw.assemblies)[0];
    expect(k.alternatives.map(a => a.exitDiameterIn)).toEqual([0.812, 1.0458]);
    expect(k.confidenceNote).toContain('01650 0.812 in, 01650 1.0458 in');
    expect(k.confidenceNote).toContain('three nozzles');
  });

  it('Dec21:S10a-b9 keeps geometry for a multi-exit or assumed centre-only Medusa alternative', async () => {
    const { aerotechDrawingRows, oneRowPerMotor } = await builder();
    const raw = RAW();
    raw.specPages.push(specPage('01700', 'Medusa nozzle for 54mm motors. 0.192" diameter center throat '
      + '0.500" diameter center exit 0.125" diameter plugged outer throats x 6 '
      + '0.375" diameter outer exits x 6 Weight = 80 grams'));
    raw.assemblies[1].lomRows[1] = { part: '01700-10', desc: 'MEDUSA NOZZLE (1C .359" + 3M .297" DT DRILLED)' };
    const collapse = () => oneRowPerMotor(aerotechDrawingRows(raw, aerotechOf(CATALOGUE())).rows, raw.assemblies)[0];
    const motor = collapse();
    expect(motor.exitDiameterIn).toBe(1.25);
    expect(motor.alternatives).toMatchObject([{
      nozzlePartNo: '01700-10', exitDiameterIn: 0.8197,
      medusa: { openOuterThroats: 3, outerCountAssumed: false, centerExitIn: 0.5, outerExitIn: 0.375,
        centerThroatIn: 0.359, outerThroatIn: 0.297 },
    }]);
    raw.assemblies[1].lomRows[1].desc = 'MEDUSA NOZZLE CENTER DRILL TO .266"';
    const assumed = collapse();
    expect(assumed.alternatives[0].medusa).toMatchObject({ openOuterThroats: 0, outerCountAssumed: true });
    expect(assumed.confidenceNote).toContain('assumed to have only its centre throat open');
    raw.assemblies[1].lomRows[1].desc = 'MEDUSA NOZZLE 1 X .266C';
    expect(collapse().alternatives[0]).not.toHaveProperty('medusa');
  });

  it.each([0.812, 1.250])('Dec21:S10a-b7 lets the dated revision determine the first citation for a %s in exit', async exit => {
    const { aerotechDrawingRows, oneRowPerMotor } = await builder();
    const raw = RAW();
    raw.specPages[1].summary = raw.specPages[1].summary.replace('0.812" diameter exit', `${exit}" diameter exit`);
    raw.assemblies[1].revisions = [
      { letter: 'C', text: 'PER EO C, NEW NOZZLE', date: '8 / 19 / 04', isoDate: '2004-08-19', mentionsNozzle: true },
    ];
    const { rows } = aerotechDrawingRows(raw, aerotechOf(CATALOGUE()));
    const k = oneRowPerMotor(rows, raw.assemblies).find((r) => r.motorId === 'at-k1100');
    expect(k).toMatchObject({ nozzlePartNo: '01650', exitDiameterIn: exit });
    expect(k.provenance.assemblyDrawings).toEqual([OLD_SHEET, NEW_SHEET]);
    if (exit === 0.812) {
      expect(k.exitPickedBy).toBe('dated-revision');
      expect(k.alternatives.map((a) => a.nozzlePartNo)).toEqual(['01670-3']);
      expect(k.confidenceNote).toContain('dated revision block calls current (2004-08-19)');
    }
  });

  it('Dec21:S10a-b7 leads with the picked sheet when one part has two stated exits', async () => {
    const raw = RAW();
    raw.assemblies[0].lomRows[1] = { part: '01690', desc: 'NOZZLE .500" DT 1.250" EXIT' };
    raw.assemblies[1].lomRows[1] = { part: '01690', desc: 'NOZZLE .500" DT .812" EXIT' };
    raw.assemblies[1].revisions = [{ letter: 'C', mentionsNozzle: true, isoDate: '2004-08-19' }];
    const row = (await build({ raw })).db.motors.find(m => m.motorId === 'at-k1100');
    expect(row).toMatchObject({ nozzlePartNo: '01690', exitDiameterIn: 0.812 });
    expect(row.provenance.assemblyDrawings).toEqual([OLD_SHEET, NEW_SHEET]);
  });

  it('uses each sheet’s stated exit when drawings naming one part disagree', async () => {
    const { aerotechDrawingRows } = await builder();
    const raw = RAW();
    const catalogue = ['K900W', 'K901W', 'K902W'].map(designation => ({
      ...CATALOGUE().motors[0], motorId: designation, designation, commonName: designation,
    }));
    raw.assemblies = ['.800" EXIT', '.900" EXIT', 'UNDIMENSIONED'].map((desc, i) =>
      assembly(`RMS-54-1706 High Power/${catalogue[i].designation}-L Assembly.pdf`, [{ part: '01670-3', desc: `NOZZLE ${desc}` }]));
    const { rows, parts } = aerotechDrawingRows(raw, catalogue);
    expect(rows.map(r => r.motorId)).toEqual(catalogue.map(m => m.motorId));
    expect(rows.map(r => r.exitDiameterIn)).toEqual([0.8, 0.9, undefined]);
    expect(rows.slice(0, 2).map(r => r.provenance.exitFrom)).toEqual(raw.assemblies.slice(0, 2).map(a => a.file));
    expect(parts.get('01670-3')).toMatchObject({ exitSource: 'none', exitVariesAcrossSheets: [0.8, 0.9] });
    expect(parts.get('01670-3').exitDiameterIn).toBeUndefined();
    expect(rows[2].confidenceNote).toMatch(/disagree.*exit/i);
  });

  it.each([1, 2])('lets a silent sheet use an exact dash exit with %i other stated exits', async statedCount => {
    const { aerotechDrawingRows } = await builder();
    const raw = RAW();
    const catalogue = ['K900W', 'K901W', 'K902W'].map(designation => ({
      ...CATALOGUE().motors[0], motorId: designation, designation, commonName: designation,
    }));
    raw.nozzleDrawings = [drawing('01670', [['01670-3', '.615', '.850']])];
    raw.assemblies = ['.800" EXIT', '.900" EXIT'].slice(0, statedCount).concat('UNDIMENSIONED').map((desc, i) =>
      assembly(`RMS-54-1706 High Power/${catalogue[i].designation}-L Assembly.pdf`, [{ part: '01670-3', desc: `NOZZLE ${desc}` }]));
    const { rows, parts } = aerotechDrawingRows(raw, catalogue);
    expect(new Set(rows.map(r => r.motorId)).size).toBe(statedCount + 1);
    expect(rows.slice(0, statedCount).map(r => r.exitDiameterIn)).toEqual([0.8, 0.9].slice(0, statedCount));
    expect(parts.get('01670-3')).toMatchObject({ exitDiameterIn: 0.85, exitSource: 'drawing-dash-table' });
    expect(rows.at(-1)).toMatchObject({ exitDiameterIn: 0.85, exitSource: 'drawing-dash-table',
      provenance: { exitFrom: raw.nozzleDrawings[0].file } });
  });

  it.each(['spec-page', 'drawing-title'])('records conflicting assembly descriptions alongside %s evidence', async source => {
    const { aerotechDrawingRows } = await builder();
    const raw = RAW();
    raw.assemblies = ['.800" EXIT', '.900" EXIT'].map((desc, i) =>
      assembly(`RMS-54-1706 High Power/Drawing ${i}.pdf`, [{ part: '01670-3', desc: `NOZZLE ${desc}` }]));
    if (source === 'spec-page') {
      raw.specPages.push(specPage('01670-3', 'Nozzle for 54mm motors. 0.850" diameter exit Weight = 55 grams'));
    } else {
      raw.nozzleDrawings.push({ ...drawing('01670-3'), titleExitIn: 0.85 });
    }
    const { rows, parts } = aerotechDrawingRows(raw, aerotechOf(CATALOGUE()));
    expect(parts.get('01670-3')).toMatchObject({
      exitSource: source, exitDiameterIn: 0.85, exitVariesAcrossSheets: [0.8, 0.9],
    });
    expect(rows.map(r => r.exitDiameterIn)).toEqual([0.85, 0.85]);
  });

  it('binds a dimensioned dash-table exit only to that dash part', async () => {
    const { aerotechDrawingRows } = await builder();
    const raw = RAW();
    raw.specPages = [];
    raw.nozzleDrawings = [{ ...drawing('01600', [['01600-1', '.228', '.375']]),
      text: '01600-1 NOZZLE DRILLED .228" Dt, .375" EXIT DIA. 01600 SCALE 1 / 1' }];
    raw.assemblies = ['01600', '01600-1'].map((part, i) =>
      assembly(`38mm/Drawing ${i}.pdf`, [{ part, desc: 'NOZZLE (38MM)' }]));
    const { rows, parts } = aerotechDrawingRows(raw, aerotechOf(CATALOGUE()));
    expect(parts.get('01600').exitDiameterIn).toBeUndefined();
    expect(rows[0].exitDiameterIn).toBeUndefined();
    expect(rows[1]).toMatchObject({
      exitDiameterIn: 0.375, throatDiameterIn: 0.228, exitSource: 'drawing-dash-table',
      provenance: { exitFrom: raw.nozzleDrawings[0].file },
    });
  });

  it('cites the dash table’s base drawing even when the dash part has its own drawing', async () => {
    const { aerotechDrawingRows } = await builder();
    const raw = RAW();
    const base = drawing('01600', [['01600-1', '.228', '.375']]);
    raw.nozzleDrawings = [base, drawing('01600-1')];
    raw.assemblies = [assembly('38mm/I900N-P.pdf', [{ part: '01600-1', desc: 'NOZZLE (38MM)' }])];
    const { rows, parts } = aerotechDrawingRows(raw, aerotechOf(CATALOGUE()));
    expect(parts.get('01600-1')).toMatchObject({ exitDiameterIn: 0.375, exitSource: 'drawing-dash-table',
      provenance: { drawing: base.file } });
    expect(rows[0]).toMatchObject({ exitDiameterIn: 0.375, provenance: { exitFrom: base.file } });
  });

  it('reports an alphabetical default for equal evidence and a tally only when it decides', async () => {
    const { aerotechDrawingRows, oneRowPerMotor } = await builder();
    const raw = RAW();
    raw.assemblies = raw.assemblies.slice(0, 2);
    raw.assemblies.forEach((a, i) => {
      a.file = i ? 'RMS-54-1706 High Power/Same/B.pdf' : 'RMS-54-1706 High Power/Old/A.pdf';
      a.revisions = [{ isoDate: '2004-08-19', mentionsNozzle: true }];
    });
    const { rows } = aerotechDrawingRows(raw, aerotechOf(CATALOGUE()));
    const [tied] = oneRowPerMotor(rows, raw.assemblies);
    expect(tied).toMatchObject({ nozzlePartNo: '01670-3', exitPickedBy: 'alphabetical' });
    expect(tied.confidenceNote).toMatch(/equally supported.*provisional.*alphabetical/i);
    const third = { ...raw.assemblies[1], file: 'RMS-54-1706 High Power/C.pdf' };
    const [counted] = oneRowPerMotor([...rows, { ...rows[1], provenance: {
      ...rows[1].provenance, assemblyDrawing: third.file,
    } }], [...raw.assemblies, third]);
    expect(counted).toMatchObject({ nozzlePartNo: '01650', exitPickedBy: 'majority-of-sheets' });
    expect(counted.confidenceNote).toContain('more sheets show');
  });

  it('uses the revision from the winning sheet’s own document family', async () => {
    const { aerotechDrawingRows, oneRowPerMotor } = await builder();
    const raw = RAW();
    const revision = isoDate => [{ isoDate, mentionsNozzle: true }];
    raw.assemblies[0].revisions = revision('2004-08-19');
    raw.assemblies[1].revisions = revision('2003-08-19');
    const { rows } = aerotechDrawingRows(raw, aerotechOf(CATALOGUE()));
    const otherFamily = { ...raw.assemblies[0], docFamily: 'dms', revisions: revision('2002-08-19') };
    const k = oneRowPerMotor(rows, [...raw.assemblies, otherFamily]).find(r => r.motorId === 'at-k1100');
    expect(k).toMatchObject({ nozzlePartNo: '01670-3', exitPickedBy: 'dated-revision' });
    expect(k.confidenceNote).toContain('dated revision block calls current (2004-08-19)');
  });

  it('qualifies serialized references that share a path across admitted families', async () => {
    const { aerotechDrawingRows, oneRowPerMotor } = await builder();
    const raw = RAW();
    const [reloadable, alternative] = raw.assemblies;
    raw.specPages.push(specPage('01700', 'Medusa nozzle for 54mm motors. 0.192" diameter center throat '
      + '0.500" diameter center exit 0.125" diameter plugged outer throats x 6 '
      + '0.375" diameter outer exits x 6 Weight = 80 grams'));
    reloadable.lomRows[1] = { part: '01700-1', desc: 'MEDUSA NOZZLE CENTER DRILL TO .266"' };
    reloadable.revisions = [{ isoDate: '2004-08-19', mentionsNozzle: true }];
    const instructions = { ...alternative, file: reloadable.file, docFamily: 'instructions', revisions: [] };
    raw.assemblies = [reloadable, instructions];
    const { rows } = aerotechDrawingRows(raw, aerotechOf(CATALOGUE()));
    const [row] = JSON.parse(JSON.stringify(oneRowPerMotor(rows, raw.assemblies)));
    expect(row).toMatchObject({
      motorId: 'at-k1100',
      provenance: {
        assemblyDrawings: [`reloadable/${reloadable.file}`, `instructions/${instructions.file}`],
        exitFrom: `Nozzles/01700.mhtml (geometry) + reloadable/${reloadable.file} (throats opened)`,
      },
      alternatives: [{ assemblyDrawing: `instructions/${instructions.file}` }],
    });
  });

  it('Dec21:S10a-g10 qualifies a drawing even when its same-path peer has no nozzle row', async () => {
    const raw = RAW();
    const [selected, alternative] = raw.assemblies;
    for (const { file } of [selected, alternative]) {
      raw.assemblies.push(assembly(file, [], { docFamily: 'dms', caseFolder: '54mm' }));
    }
    const { db } = await build({ raw });
    const row = db.motors.find(m => m.motorId === 'at-k1100');
    expect(row.provenance.assemblyDrawings[0]).toBe(`reloadable/${selected.file}`);
    expect(row.alternatives[0].assemblyDrawing).toBe(`reloadable/${alternative.file}`);
  });

  it('Dec21:S10a-1 retains the family of every assembly cited by a mixed-family row', async () => {
    const raw = RAW();
    const [selected, alternative] = raw.assemblies;
    alternative.docFamily = 'instructions';
    const { db } = await build({ raw });
    const row = db.motors.find(m => m.motorId === 'at-k1100');
    expect(row.provenance.assemblyDrawings).toEqual([
      `reloadable/${selected.file}`, `instructions/${alternative.file}`,
    ]);
  });

  it('Dec21:S10a-b8 keeps throat readings whose endpoints exceed the tolerance', async () => {
    const raw = RAW();
    raw.assemblies[0].lomRows[1].desc = 'NOZZLE .2000" DT';
    raw.assemblies[1].lomRows[1].desc = 'NOZZLE .2015" DT';
    raw.assemblies.push(assembly('RMS-54-1706 High Power/K1100T-S Assembly.pdf',
      [{ part: '01650', desc: 'NOZZLE .2030" DT' }]));
    const { db } = await build({ raw });
    expect(db.motors.find(m => m.motorId === 'at-k1100').throatVariants).toEqual([0.2, 0.203]);
  });

  it('takes a Medusa\'s exit from the throats its own sheet opens, and grades an assumed count medium', async () => {
    const { aerotechDrawingRows, oneRowPerMotor } = await builder();
    const FAMILY = 'RMS-54-852 High Power';
    const raw = {
      // One centre throat and six outers moulded shut: the geometry is the
      // part's, how many are opened is each motor's own sheet.
      specPages: [specPage('01700', 'Medusa nozzle for 54mm motors. 0.192" diameter center throat '
        + '0.500" diameter center exit 0.125" diameter plugged outer throats x 6 '
        + '0.375" diameter outer exits x 6 Weight = 80 grams')],
      nozzleDrawings: [],
      assemblies: [
        // "DRILL TO", no count: only the centre is taken as open, and said so.
        assembly(`${FAMILY}/J99W-L Assembly.pdf`, [{ part: '01700-1', desc: 'MEDUSA NOZZLE CENTER DRILL TO .266"' }]),
        // The count stated outright: centre plus three outers.
        assembly(`${FAMILY}/K199T-L Assembly.pdf`, [{ part: '01700-10', desc: 'MEDUSA NOZZLE (1C .359" + 3M .297" DT DRILLED)' }]),
        // Nothing this build can read: no exit, and the reason in the row.
        assembly(`${FAMILY}/K299W-L Assembly.pdf`, [{ part: '01700-12', desc: 'MEDUSA NOZZLE' }]),
      ],
      certNozzles: [],
    };
    const motor = (id, designation) => ({
      motorId: id, manufacturerAbbrev: 'AeroTech', designation, commonName: designation.slice(0, -1),
      diameter: 54, caseInfo: 'RMS-54/852', type: 'reload', availability: 'regular',
    });
    const catalogue = [motor('at-j99w', 'J99W'), motor('at-k199t', 'K199T'), motor('at-k299w', 'K299W')];
    const { rows, parts } = aerotechDrawingRows(raw, catalogue);
    // The part itself has no one exit: it is resolved per motor.
    expect(parts.get('01700-1')).toMatchObject({ exitSource: 'medusa', exitConfidence: 'per-motor' });
    expect(parts.get('01700-1').exitDiameterIn).toBeUndefined();
    const byId = new Map(oneRowPerMotor(rows, raw.assemblies).map((r) => [r.motorId, r]));

    expect(byId.get('at-j99w')).toMatchObject({
      nozzlePartNo: '01700-1',
      exitDiameterIn: 0.5, // the centre exit alone
      exitDiameterM: round6(inToM(0.5)),
      throatDiameterIn: 0.266,
      exitSource: 'medusa-open-throats',
      exitConfidence: 'medium',
      medusa: { openOuterThroats: 0, outerCountAssumed: true, centerExitIn: 0.5, outerExitIn: 0.375, centerThroatIn: 0.266 },
      confidenceNote: 'The sheet gives a drilled throat with no count, so only the centre throat is taken as open — '
        + 'the moulded state. If outer throats were also opened the exit area is larger.',
    });
    expect(byId.get('at-j99w').provenance.exitFrom)
      .toBe(`Nozzles/01700.mhtml (geometry) + ${FAMILY}/J99W-L Assembly.pdf (throats opened)`);

    // sqrt(0.500² + 3 x 0.375²) = 0.81968 and sqrt(0.359² + 3 x 0.297²) = 0.62730,
    // each to four decimals.
    expect(byId.get('at-k199t')).toMatchObject({
      exitDiameterIn: 0.8197,
      throatDiameterIn: 0.6273,
      exitSource: 'medusa-open-throats',
      exitConfidence: 'high',
      medusa: { openOuterThroats: 3, outerCountAssumed: false, centerThroatIn: 0.359, outerThroatIn: 0.297 },
    });
    expect(byId.get('at-k199t').confidenceNote).toBeUndefined();

    expect(byId.get('at-k299w')).toMatchObject({ exitSource: 'none', exitConfidence: 'none' });
    expect(byId.get('at-k299w').exitDiameterIn).toBeUndefined();
    expect(byId.get('at-k299w').confidenceNote).toContain('does not state which throats are opened');
  });

  it('joins a DMS sheet to the single-use motor of its own casing size', async () => {
    const { aerotechDrawingRows, oneRowPerMotor } = await builder();
    const dms = (file) => assembly(file, [{ part: '01999', desc: 'NOZZLE (DMS) DRILLED TO .209"' }], { docFamily: 'dms' });
    const raw = {
      specPages: [specPage('01999', 'Nozzle for DMS motors. Dimensions: 0.900" O.D. 0.150" diameter throat 0.400" diameter exit Weight = 9 grams')],
      nozzleDrawings: [],
      assemblies: [dms('38mm/H99ST-14A Assembly.pdf'), dms('29mm/G99T-14A Assembly.pdf')],
      certNozzles: [],
    };
    const motor = (id, designation, diameter, caseInfo, type) => ({
      motorId: id, manufacturerAbbrev: 'AeroTech', designation, commonName: designation.replace(/^HP-/, '').slice(0, 3),
      diameter, caseInfo, type, availability: 'regular',
    });
    // Each pair ties on name and case, and the one listed FIRST is the wrong
    // one, so only the rule under test can pick the other.
    const catalogue = [
      // The same motor as a reload and as a DMS: a DMS sheet is of the single-use one.
      motor('at-h99st', 'H99ST', 38, 'RMS-38/360', 'reload'),
      motor('at-hp-h99st', 'HP-H99ST', 38, null, 'SU'),
      // One name in two casing sizes: the DMS folder ("29mm") says which.
      motor('at-g99t-38', 'G99T', 38, null, 'SU'),
      motor('at-g99t-29', 'G99T', 29, null, 'SU'),
    ];
    const { rows, unmatched } = aerotechDrawingRows(raw, catalogue);
    expect(unmatched).toEqual([]);
    const byDesignation = new Map(oneRowPerMotor(rows, raw.assemblies).map((r) => [r.designation, r]));
    expect(byDesignation.get('H99ST-14A')).toMatchObject({
      motorId: 'at-hp-h99st',
      catalogDesignation: 'HP-H99ST',
      caseFamily: '38mm DMS (single-use)',
      docFamily: 'dms',
      casingDiameterMm: 38,
      exitDiameterIn: 0.4,
      throatDiameterIn: 0.209,
      exitSource: 'spec-page',
    });
    expect(byDesignation.get('G99T-14A')).toMatchObject({
      motorId: 'at-g99t-29',
      caseFamily: '29mm DMS (single-use)',
      casingDiameterMm: 29,
    });
    // And the whole build takes them: no DMS row sits on a reloadable motor.
    const { db } = await build({ raw, motorsDb: { generated: '2026-09-19', motors: catalogue } });
    expect(db.counts).toMatchObject({ dmsDrawings: 2, dmsRows: 2, dmsRowsWithExit: 2, reloadableDrawings: 0 });
  });

  it('refuses a sheet whose casing size cannot be read', async () => {
    const { aerotechDrawingRows, BuildRefused } = await builder();
    const raw = RAW();
    raw.assemblies[2].atFamilyRoot = true;
    let err;
    try { aerotechDrawingRows(raw, aerotechOf(CATALOGUE())); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(BuildRefused);
    expect(err.lines).toEqual([`${M_SHEET}: casing size is missing. Put it in a folder named for the casing size directly under the document family.`]);
  });

  it.each([
    ['dms', 'unsorted'],
    ['reloadable', 'unsorted'],
    ['reloadable', 'Batch 54 Archive'],
    ['reloadable', '2004-08 scans'],
  ])('Dec21:S10a-2 refuses a %s sheet filed under %s', async (docFamily, caseFolder) => {
    const raw = RAW();
    const file = `${caseFolder}/nested/K1100T-L Assembly.pdf`;
    Object.assign(raw.assemblies[0], { file, docFamily, caseFolder });
    await expect(build({ raw })).rejects.toThrow(`${file}: casing size is missing.`);
  });

  it('Dec21:S10a-b2 refuses a reload drawing matched to single-use, and permits an evidenced LMS sheet', async () => {
    const raw = RAW();
    raw.assemblies = [raw.assemblies[0]];
    const motorsDb = CATALOGUE();
    Object.assign(motorsDb.motors[0], { type: 'SU', caseInfo: null });
    await expect(build({ raw, motorsDb })).rejects.toThrow(/K1100T-L Assembly.*single-use/);
    Object.assign(raw.assemblies[0], {
      file: 'RMS & LMS 54-2800 High Power/K1100T-L LMS Assembly.pdf',
      caseFolder: 'RMS & LMS 54-2800 High Power',
    });
    await expect(build({ raw, motorsDb })).rejects.toThrow(/LMS Assembly.*single-use/);
    raw.assemblies[0].lmsTitleDesignations = ['K250W-P'];
    await expect(build({ raw, motorsDb })).rejects.toThrow(/LMS Assembly.*single-use/);
    raw.assemblies[0].lmsTitleDesignations = ['K1100T-L'];
    expect((await build({ raw, motorsDb })).db.motors.find(m => m.motorId === 'at-k1100')).toBeDefined();
  });

  it('Dec21:S10a-b3 refuses conflicting captures and cites the first equal capture', async () => {
    const raw = RAW();
    const original = raw.specPages[0];
    const copy = { ...original, file: 'Nozzles/copy.mhtml', summary: '' };
    raw.specPages.push(copy);
    await expect(build({ raw })).rejects.toThrow(/01670\.mhtml.*copy\.mhtml.*review/i);
    copy.summary = original.summary.replace('0.455" diameter throat', '0.500" diameter throat');
    await expect(build({ raw })).rejects.toThrow(/01670\.mhtml.*copy\.mhtml.*review/i);
    for (const [from, to] of [['1.600" O.D.', '1.610" O.D.'], ['60 grams', '61 grams']]) {
      copy.summary = original.summary.replace(from, to);
      await expect(build({ raw })).rejects.toThrow(/01670\.mhtml.*copy\.mhtml.*review/i);
    }
    copy.summary = original.summary;
    const { db } = await build({ raw });
    expect(db.motors.find(m => m.motorId === 'at-k1100').provenance.exitFrom).toBe(original.file);
  });

  it('Dec21:S10a-b6 cites the base page when the exact page has no exit', async () => {
    const raw = RAW();
    raw.specPages.push(specPage('01880-4', '1.219" diameter throat'));
    const { db } = await build({ raw });
    expect(db.motors.find(m => m.motorId === 'at-m1000')).toMatchObject({
      exitSource: 'base-spec-page', provenance: { exitFrom: 'Nozzles/01880.mhtml' },
    });
  });

  it('Dec21:S10a-b6 cites the assembly that stated the surviving base exit', async () => {
    const raw = RAW();
    const baseSheet = 'RMS-98-10240 High Power/N1000W-PS Assembly.pdf';
    raw.specPages = raw.specPages.filter(page => page.productCode !== '01880');
    raw.assemblies[2].lomRows[1].desc = 'NOZZLE (98MM) (.500" DT DRILLED)';
    raw.assemblies.push(assembly(baseSheet, [{ part: '01880', desc: 'NOZZLE .900" EXIT' }]));
    raw.nozzleDrawings.push({ ...drawing('01880-4'), titleExitIn: 1.750, titleThroatIn: 0.734 });
    const { db } = await build({ raw });
    expect(db.motors.find(m => m.motorId === 'at-m1000')).toMatchObject({
      exitSource: 'base-spec-page', exitDiameterIn: 0.900, provenance: { exitFrom: baseSheet },
    });
  });

  it('Dec21:S10a-b6 cites the Medusa geometry page when the dash page states only the throat', async () => {
    const raw = RAW();
    raw.specPages.push(
      specPage('01700', 'Medusa nozzle. 0.192" diameter center throat 0.500" diameter center exit '
        + '0.125" diameter plugged outer throats x 6 0.375" diameter outer exits x 6'),
      specPage('01700-1', '0.266" diameter throat'),
    );
    raw.assemblies = [raw.assemblies[0]];
    raw.assemblies[0].lomRows[1] = { part: '01700-1', desc: 'MEDUSA NOZZLE CENTER DRILL TO .266"' };
    const { db } = await build({ raw });
    expect(db.motors.find(m => m.motorId === 'at-k1100')).toMatchObject({
      exitSource: 'medusa-open-throats',
      provenance: { exitFrom: `Nozzles/01700.mhtml (geometry) + ${NEW_SHEET} (throats opened)` },
    });
  });
});

/**
 * A STORE PAGE READ LIVE (2026-10-01). Part 01600's page states its exit, and it
 * was never among the pages saved in docs/RCS Schematics/Nozzles, so the I40N-P
 * published none. A page read live goes through the same reader as a saved one.
 */
describe('a store page read live', () => {
  const DMS_38 = '38mm/I99N-P.pdf';
  const liveRaw = (lom = [{ part: '01999', desc: '38MM NOZZLE MACHINED 1.25" O.D. X .156" DT' }]) => ({
    specPages: [],
    nozzleDrawings: [],
    assemblies: [assembly(DMS_38, lom, { docFamily: 'dms', designationFromFile: 'I99N-P' })],
    certNozzles: [],
  });
  const i99 = { motorId: 'at-i99n', manufacturerAbbrev: 'AeroTech', designation: 'I99N-P', commonName: 'I99',
    diameter: 38, caseInfo: null, type: 'SU', availability: 'regular' };
  const PAGE = {
    productCode: '01999', title: '38mm Nozzle, 0.137" Throat',
    url: 'https://example.invalid/01999', readOn: '2026-10-01',
    summary: 'Molded nozzle for 38mm motors. Dimensions: 1.308" O.D. 0.137" diameter throat 0.289" diameter exit Click here for drawing',
  };

  it('resolves a part the way a saved page does, and names the page and the day it was read', async () => {
    const { aerotechDrawingRows } = await builder();
    const { rows, parts } = aerotechDrawingRows(liveRaw(), [i99], { storePages: [PAGE] });
    expect(parts.get('01999')).toMatchObject({
      name: '38mm Nozzle, 0.137" Throat', exitDiameterIn: 0.289, exitSource: 'spec-page', exitConfidence: 'high',
      throatDiameterIn: 0.137, throatSource: 'spec-page',
      provenance: { specPage: 'https://example.invalid/01999 (store page, read 2026-10-01)' },
    });
    expect(rows[0]).toMatchObject({
      motorId: 'at-i99n', exitDiameterIn: 0.289, exitSource: 'spec-page', exitConfidence: 'high',
      throatDiameterIn: 0.156, // the motor's own drilled throat, not the moulded 0.137
      provenance: { exitFrom: 'https://example.invalid/01999 (store page, read 2026-10-01)' },
    });
    // And without it the part has no exit, which is what the file said before.
    expect(aerotechDrawingRows(liveRaw(), [i99]).rows[0].exitSource).toBe('none');
  });

  it('dates the file by the day a live page was read, when that is the newest source', async () => {
    const { db } = await build({ raw: liveRaw(), motorsDb: { generated: '2026-09-30', motors: [i99] }, storePages: [PAGE] });
    expect(db.generated).toBe('2026-10-01');
    expect((await build({ raw: liveRaw(), motorsDb: { generated: '2026-09-30', motors: [i99] } })).db.generated).toBe('2026-09-08');
  });

  it('refuses a live page a saved one now covers, or one that states no exit', async () => {
    const { aerotechDrawingRows, BuildRefused } = await builder();
    const refused = (raw, pages) => {
      try { aerotechDrawingRows(raw, [i99], { storePages: pages }); } catch (e) {
        expect(e).toBeInstanceOf(BuildRefused);
        return e.lines;
      }
      return null;
    };
    const saved = { ...liveRaw(), specPages: [specPage('01999', PAGE.summary)] };
    expect(refused(saved, [PAGE])).toEqual(['A store page in STORE_PAGES_READ_LIVE does not hold:',
      '  01999: the saved page Nozzles/01999.mhtml now covers it — delete the live reading']);
    expect(refused(liveRaw(), [{ ...PAGE, summary: 'Molded nozzle for 38mm motors. Dimensions: 1.308" O.D.' }]))
      .toEqual(['A store page in STORE_PAGES_READ_LIVE does not hold:', '  01999: the page states no exit']);
  });

  it('refuses to carry 01600\'s exit to a dash number its own drawing gives another', async () => {
    // rcs_01600_nozzle_dwg.pdf: "01600-1 NOZZLE DRILLED .228" Dt, .375" EXIT DIA." — the dash
    // rule would have carried the base 0.289 in onto a part whose drawing says 0.375 in.
    const { aerotechDrawingRows, BuildRefused } = await builder();
    const raw = liveRaw([{ part: '01600-1', desc: 'NOZZLE DRILLED .228"' }]);
    let err;
    try { aerotechDrawingRows(raw, [i99], { storePages: [{ ...PAGE, productCode: '01600' }] }); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(BuildRefused);
    expect(err.lines[0]).toBe('01600-1: 01600\'s own drawing gives its dash numbers their own exits, so its 0.289 in '
      + 'may not be carried to 01600-1:');
    expect(err.lines[1]).toMatch(/01600-1 NOZZLE DRILLED \.228" Dt, \.375" EXIT DIA\./);
    // Any other part's dash number still takes the base exit under the rule.
    const other = aerotechDrawingRows(liveRaw([{ part: '01999-1', desc: 'NOZZLE DRILLED .228"' }]), [i99], { storePages: [PAGE] });
    expect(other.rows[0]).toMatchObject({ nozzlePartNo: '01999-1', exitDiameterIn: 0.289, exitSource: 'base-spec-page' });
  });
});

// ------------------------------------------------------------ the Loki rows

describe('the Loki rows', () => {
  it('take the nozzle from Loki\'s case column when no sheet names the motor, and the exit from its band', async () => {
    const { lokiMotorRows } = await builder();
    const { lokiRows, lokiSheetVsTable } = lokiMotorRows(lokiOf(CATALOGUE()), [], []);
    expect(lokiSheetVsTable).toEqual([]);
    // N5500 has no case in Loki's column and no sheet: no row at all.
    expect(lokiRows.map((r) => r.motorId)).toEqual(['loki-h90']);
    expect(lokiRows[0]).toMatchObject({
      nozzlePartNo: '#16',
      throatDiameterIn: 0.25, // 16/64 in, Loki's own definition of the number
      exitDiameterIn: 0.63, // the 38 mm band #16 thru #18
      exitDiameterM: round6(inToM(0.63)),
      exitSource: 'loki-case-table',
      exitConfidence: 'medium',
      // No reload list here, so no overturned motors to quote (the count is computed, never typed).
      confidenceNote: "Loki's case table gives nozzle #16 for the 38/240 case. The figure is unconfirmed for this motor. Check the nozzle in your kit.",
    });
  });

  it('prefer the motor\'s own sheet, and refuse a sheet the catalogue cannot place', async () => {
    const { lokiMotorRows, BuildRefused } = await builder();
    const onSheet = lokiMotorRows(lokiOf(CATALOGUE()), [{ file: 'synthetic.pdf', rows: [['H90', 16, 0.250]] }], [
      { commonName: 'H90', nozzleNo: 16, quote: 'Requires a #16 nozzle.' },
    ]);
    expect(onSheet.lokiRows[0]).toMatchObject({ exitSource: 'loki-sheet', exitConfidence: 'high' });
    expect(onSheet.lokiSheetVsTable).toMatchObject([{ commonName: 'H90', agrees: true }]);

    let err;
    try { lokiMotorRows(lokiOf(CATALOGUE()), [{ file: 'synthetic.pdf', rows: [['J320', 22, 0.344]] }], []); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(BuildRefused);
    expect(err.lines).toEqual([
      'Loki sheet readings do not hold together:',
      '  J320: read off a sheet, but the catalogue has no Loki motor by that name',
    ]);
  });

  it('refuse a sheet that misprints its own throat or disagrees with another sheet', async () => {
    const { lokiMotorRows, BuildRefused } = await builder();
    let err;
    try {
      lokiMotorRows(lokiOf(CATALOGUE()), [
        { file: 'a.pdf', rows: [['H90', 16, 0.300]] }, // #16 is 0.250 in
        { file: 'b.pdf', rows: [['H90', 17, 0.266]] },
      ], []);
    } catch (e) { err = e; }
    expect(err).toBeInstanceOf(BuildRefused);
    expect(err.lines).toEqual([
      'Loki sheet readings do not hold together:',
      '  a.pdf H90: #16 is 0.2500 in, sheet prints 0.3',
      '  H90: a.pdf say #16, b.pdf says #17',
    ]);
  });

  it('refuse a sheet that disagrees with Loki\'s own case column', async () => {
    const { lokiMotorRows, BuildRefused } = await builder();
    let err;
    // #17 reads true against its own printed throat, but the 38/240 case takes #16.
    try { lokiMotorRows(lokiOf(CATALOGUE()), [{ file: 'synthetic.pdf', rows: [['H90', 17, 0.266]] }], []); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(BuildRefused);
    expect(err.lines).toEqual([
      'A Loki instruction sheet disagrees with Loki\'s own commercial-throat column:',
      '  H90 (38/240): sheet #17, table #16',
    ]);
  });

  it('takes the reload list number over the case default and names the source', async () => {
    const { lokiMotorRows } = await builder();
    const quote = 'Requires a #19 nozzle.';
    const { lokiRows: [row] } = lokiMotorRows(lokiOf(CATALOGUE()), [], [{ commonName: 'H90', nozzleNo: 19, quote }]);
    expect(row).toMatchObject({
      nozzlePartNo: '#19', throatDiameterIn: 0.2969, exitDiameterIn: 0.78,
      exitSource: 'loki-reload-list', exitConfidence: 'high',
      provenance: {
        lomDescription: expect.stringContaining(`Reload Kits list (updated 11/17/2026): "${quote}"`),
        exitFrom: expect.stringContaining('#19 thru #24 = 0.780 in'),
      },
    });
    expect(row).not.toHaveProperty('confidenceNote');
  });

  it('refuses a reload list number that disagrees with the instruction sheet', async () => {
    const { lokiMotorRows, BuildRefused } = await builder();
    const sheets = [{ file: 'synthetic.pdf', rows: [['H90', 16, 0.250]] }];
    const reloadList = [{ commonName: 'H90', nozzleNo: 19, quote: 'Requires a #19 nozzle.' }];
    expect(() => lokiMotorRows(lokiOf(CATALOGUE()), sheets, reloadList)).toThrow(BuildRefused);
    expect(() => lokiMotorRows(lokiOf(CATALOGUE()), sheets, reloadList)).toThrow('H90: sheet #16, reload list #19');
  });

  it('refuses a reload list entry with no matching catalogue motor', async () => {
    const { lokiMotorRows, BuildRefused } = await builder();
    const reloadList = [{ commonName: 'J320', nozzleNo: 22, quote: 'Requires a #22 nozzle.' }];
    expect(() => lokiMotorRows(lokiOf(CATALOGUE()), [], reloadList)).toThrow(BuildRefused);
    expect(() => lokiMotorRows(lokiOf(CATALOGUE()), [], reloadList)).toThrow('J320: named on the reload list');
  });

  it('keeps the case nozzle and exit when the reload list identifies a single-use nozzle', async () => {
    const { lokiMotorRows } = await builder();
    const motors = lokiOf(CATALOGUE());
    const { lokiRows: [before] } = lokiMotorRows(motors, [], []);
    const { lokiRows: [row] } = lokiMotorRows(motors, [], [
      { commonName: 'H90', singleUseNozzle: true, quote: 'Uses a single use nozzle.' },
    ]);
    expect(row).toMatchObject({
      nozzlePartNo: before.nozzlePartNo, throatDiameterIn: before.throatDiameterIn,
      exitDiameterIn: before.exitDiameterIn, exitDiameterM: before.exitDiameterM,
      exitSource: 'loki-case-table', exitConfidence: 'low',
      confidenceNote: expect.stringContaining(`The ${before.exitDiameterIn} in exit is from Loki's exit-diameter table`),
    });
    // No retention detail on the entry: the note claims none.
    expect(row.confidenceNote).toMatch(/^Loki's reload list says this kit uses a single-use nozzle\. /);
    expect(row.provenance.assemblyDrawings[0]).toMatch(/Tech Info/);
  });

  it.each([
    ['a duplicate entry', [
      { commonName: 'H90', nozzleNo: 19, quote: 'a' }, { commonName: 'H90', nozzleNo: 22, quote: 'b' },
    ], 'H90: on the reload list twice'],
    ['an entry with no nozzle and no single use', [{ commonName: 'H90', nozzle: 16, quote: 'a' }],
      'H90: the entry names no nozzle number and no single-use nozzle'],
    ['a nozzle number that is not a whole number', [{ commonName: 'H90', nozzleNo: 16.5, quote: 'a' }],
      'H90: nozzle number 16.5 is not a positive whole number'],
    ['an entry naming both', [{ commonName: 'H90', nozzleNo: 19, singleUseNozzle: true, quote: 'a' }],
      'H90: the entry names both a nozzle number and a single-use nozzle'],
  ])('refuses %s on the reload list', async (_what, reloadList, message) => {
    const { lokiMotorRows, BuildRefused } = await builder();
    expect(() => lokiMotorRows(lokiOf(CATALOGUE()), [], reloadList)).toThrow(BuildRefused);
    expect(() => lokiMotorRows(lokiOf(CATALOGUE()), [], reloadList)).toThrow(message);
  });

  it('stop, rather than refuse, when the catalogue\'s join key is not unique', async () => {
    // Not a BuildRefused: the join itself would need changing, not the data.
    const { lokiMotorRows, BuildRefused } = await builder();
    const h90 = lokiOf(CATALOGUE())[0];
    let err;
    try { lokiMotorRows([h90, { ...h90, motorId: 'loki-h90-again' }], [], []); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(BuildRefused);
    expect(err.message).toBe('Loki commonName H90 is not unique in the catalogue — the join key has to change.');
  });
});

describe("the join from a drawing's name to the catalogue", () => {
  // Nothing above exercises these: switching the D13-10W rule off dropped 21
  // small AeroTech motors' catalogue match with every other test green (claim
  // check of the v0.141 notes).
  it("reads each way AeroTech write a designation in a drawing's name", async () => {
    const { designationCandidates } = await builder();
    expect(designationCandidates('N4000W-PS')).toEqual(['N4000W-PS', 'N4000W']);
    expect(designationCandidates('G54W-L')).toEqual(['G54W-L', 'G54W']);
    expect(designationCandidates('D13-10W')).toEqual(['D13-10W', 'D13W', 'D13']);
    expect(designationCandidates('C3.4-PT')).toEqual(['C3.4-PT', 'C3.4T', 'C3.4']);
    expect(designationCandidates('G33-5J')).toEqual(['G33-5J', 'G33J', 'G33']);
  });

  it('finds the catalogue motor a small-motor drawing means, delay or plug inside the name', async () => {
    const { findMotor } = await builder();
    const at = [
      { designation: 'D13W', commonName: 'D13', diameter: 18, caseInfo: null, type: 'SU', availability: 'regular' },
      { designation: 'C3.4T', commonName: 'C3.4', diameter: 18, caseInfo: null, type: 'SU', availability: 'regular' },
      { designation: 'D10W', commonName: 'D10', diameter: 18, caseInfo: null, type: 'SU', availability: 'regular' },
    ];
    expect(findMotor(at, 'D13-10W', 18, '18mm')).toMatchObject({ entry: at[0], via: 'D13W' });
    expect(findMotor(at, 'C3.4-PT', 18, '18mm')).toMatchObject({ entry: at[1], via: 'C3.4T' });
    // The casing size gates it: the same name at 29 mm is no motor here.
    expect(findMotor(at, 'D13-10W', 29, '29mm')).toBeNull();
  });

  /**
   * A SHEET FILED UNDER A NAME THE CATALOGUE DOES NOT USE (board Tier 1 row 13,
   * 2026-10-01). AeroTech's H219T sheet is filed as H218T-14A.pdf and their J1265T
   * is J1265ST-14A, so both rows were built and reached no motor. They are joined
   * by an entry that quotes its evidence, never by guessing from the file name.
   */
  const misnamed = (file, title) => assembly(`38mm/${file}`, [{ part: '01999', desc: 'NOZZLE (DMS) DRILLED .228"' }],
    { docFamily: 'dms', designationOnSheet: false, designationStemOnSheet: false, titleBlockDesignations: [title] });
  const misnamedRaw = () => ({
    specPages: [specPage('01999', 'Nozzle for DMS motors. Dimensions: 0.900" O.D. 0.150" diameter throat 0.400" diameter exit Weight = 9 grams')],
    nozzleDrawings: [],
    assemblies: [misnamed('H998T-14A Assembly.pdf', 'H999T-14A')],
    certNozzles: [],
  });
  const h999t = { motorId: 'at-h999t', manufacturerAbbrev: 'AeroTech', designation: 'H999T', commonName: 'H999',
    diameter: 38, caseInfo: null, type: 'SU', availability: 'regular' };
  const JOIN = { docFamily: 'dms', file: '38mm/H998T-14A Assembly.pdf', titleBlock: 'H999T-14A',
    catalogDesignation: 'H999T', evidence: ['synthetic: the title block reads "H999T-14A"'] };

  it('joins a sheet filed under another name to the motor its entry names, and keeps the evidence', async () => {
    const { aerotechDrawingRows } = await builder();
    const { rows, unmatched } = aerotechDrawingRows(misnamedRaw(), [h999t], { sheetJoins: [JOIN] });
    expect(unmatched).toEqual([]);
    expect(rows[0]).toMatchObject({
      motorId: 'at-h999t',
      designation: 'H998T-14A', // the file's, which is what the drawing is filed as
      catalogDesignation: 'H999T',
      exitDiameterIn: 0.4,
      provenance: {
        designationOnSheet: 'no',
        // What findDbMotor re-resolves, so the shipped-file join check lands on the same motor.
        matchedVia: 'H999T',
        joinEvidence: ['synthetic: the title block reads "H999T-14A"'],
      },
    });
    // Without the entry the file name reaches nothing, which is the gap it closes.
    const bare = aerotechDrawingRows(misnamedRaw(), [h999t]);
    expect(bare.rows[0].motorId).toBeUndefined();
    expect(bare.unmatched).toEqual([{ file: '38mm/H998T-14A Assembly.pdf', designation: 'H998T-14A' }]);
  });

  it('refuses a join its sheet, the catalogue or the file name no longer bears out', async () => {
    const { aerotechDrawingRows, BuildRefused } = await builder();
    const refused = (joins, catalogue = [h999t], raw = misnamedRaw()) => {
      try { aerotechDrawingRows(raw, catalogue, { sheetJoins: joins }); } catch (e) {
        expect(e).toBeInstanceOf(BuildRefused);
        return e.lines;
      }
      return null;
    };
    const head = 'A sheet join in SHEET_CATALOGUE_JOINS does not hold:';
    // The title block says something else: the entry rests on a sheet that is not this one.
    expect(refused([{ ...JOIN, titleBlock: 'H997T-14A' }])).toEqual([head,
      '  dms 38mm/H998T-14A Assembly.pdf: the entry rests on a title block reading "H997T-14A", the sheet\'s reads "H999T-14A"']);
    // The catalogue has no such motor, or two of them.
    expect(refused([JOIN], [])).toEqual([head,
      '  dms 38mm/H998T-14A Assembly.pdf: the catalogue has no AeroTech H999T at 38 mm (found 0)']);
    expect(refused([JOIN], [h999t, { ...h999t, motorId: 'at-h999t-again' }])).toEqual([head,
      '  dms 38mm/H998T-14A Assembly.pdf: the catalogue has no AeroTech H999T at 38 mm (found 2)']);
    // The file name now reaches a motor by itself: the entry is redundant, or it contradicts the catalogue.
    const named = { ...h999t, motorId: 'at-h998t', designation: 'H998T', commonName: 'H998' };
    expect(refused([JOIN], [h999t, named])).toEqual([head,
      '  dms 38mm/H998T-14A Assembly.pdf: its file name reaches H998T by itself now — re-read the sheet, then delete or correct the entry']);
    // An entry for a sheet the set does not hold any more.
    expect(refused([JOIN, { ...JOIN, file: '38mm/H996T-14A Assembly.pdf' }])).toEqual([head,
      '  dms 38mm/H996T-14A Assembly.pdf: no such sheet in this document set — delete the entry, or correct its file']);
    // Two entries for one sheet, and an entry whose sheet no longer names a nozzle.
    expect(refused([JOIN, JOIN])).toEqual([head, '  dms 38mm/H998T-14A Assembly.pdf: named by two entries']);
    const capOnly = { ...misnamedRaw(), assemblies: [{ ...misnamedRaw().assemblies[0], lomRows: [{ part: '04580', desc: 'NOZZLE CAP' }] }] };
    expect(refused([JOIN], [h999t], capOnly)).toEqual([head,
      '  dms 38mm/H998T-14A Assembly.pdf: the sheet names no nozzle, so the entry joins nothing']);
  });

  it('accepts the N1975 owner ruling with lower confidence, and refuses it when any safeguard is removed', async () => {
    const { aerotechDrawingRows, SHEET_CATALOGUE_JOINS } = await builder();
    const entry = SHEET_CATALOGUE_JOINS.find((j) => j.catalogDesignation === 'N1975W-PS');
    const motor = { ...h999t, motorId: 'at-n1975', designation: 'N1975W-PS', commonName: 'N1975', diameter: 98 };
    const raw = {
      ...misnamedRaw(),
      specPages: [specPage('01880', '1.000" diameter throat 2.737" diameter exit')],
      assemblies: [assembly('98mm/N1925W-PS.pdf',
        [{ part: '01880', desc: 'ENLARGED 98MM NOZZLE (1.000" DT UNDRILLED)' }],
        { docFamily: 'dms', designationFromFile: 'N1925W-PS', titleBlockDesignations: ['N1925W-PS'] })],
    };
    const run = (join = entry, motors = [motor], documents = raw) =>
      aerotechDrawingRows(documents, motors, { sheetJoins: [join] });
    const { rows, unmatched } = run();
    expect(unmatched).toEqual([]);
    expect(rows[0]).toMatchObject({
      motorId: 'at-n1975', catalogDesignation: 'N1975W-PS', nozzlePartNo: '01880',
      exitDiameterIn: 2.737, exitDiameterM: round6(inToM(2.737)), exitConfidence: 'medium',
      provenance: { ruledInference: { by: 'Eric', date: '2026-10-02' }, joinEvidence: entry.evidence },
    });
    expect(rows[0].confidenceNote).toMatch(/Owner-ruled inference.*sheet names N1925W-PS, not N1975W-PS/);
    expect(() => run({ ...entry, ruledInference: undefined })).toThrow(/documented owner ruling/);
    for (const field of ['by', 'date', 'reason']) {
      expect(() => run({ ...entry, ruledInference: { ...entry.ruledInference, [field]: '' } }), field)
        .toThrow(/documented owner ruling/);
    }
    expect(() => run({ ...entry, ruledInference: { ...entry.ruledInference, date: '2026-02-30' } }))
      .toThrow(/N1925W-PS\.pdf.*ruled inference.*YYYY-MM-DD/);
    expect(() => run({ ...entry, evidence: [] })).toThrow(/documented owner ruling/);
    expect(() => run(entry, [motor], { ...raw, assemblies: [{ ...raw.assemblies[0], designationFromFile: 'N1924W-PS' }] }))
      .toThrow(/equal to the file designation/);
    expect(() => run(entry, [motor], { ...raw, assemblies: [{ ...raw.assemblies[0], titleBlockDesignations: ['N1975W-PS'] }] }))
      .toThrow(/sheet's reads "N1975W-PS"/);
    expect(() => run(entry, [])).toThrow(/found 0/);
    expect(() => run(entry, [{ ...motor, diameter: 75 }])).toThrow(/found 0/);
    expect(() => run(entry, [motor, { ...motor, motorId: 'duplicate' }])).toThrow(/found 2/);
    expect(() => run(entry, [motor, { ...motor, motorId: 'n1925', designation: 'N1925W', commonName: 'N1925' }]))
      .toThrow(/file name reaches N1925W by itself/);
  });

  /**
   * A NOZZLE NAMED ONLY IN AN INSTRUCTION SHEET (board Tier 1 row 13). L1365M-PS
   * has no assembly drawing; its reload kit's instruction sheet prints the parts
   * list. Two tables sit side by side on that page, so the extractor's row runs
   * both together, and the nozzle line is transcribed in the builder and then
   * checked against the row the extractor read.
   */
  const SHEET = '75mm High-Power Reloadable Motor Instructions/75-9999M (L9999M-PS) Instructions.pdf';
  const INSTRUCTION = {
    file: SHEET, page: 2, designation: 'L9999M-PS', caseFolder: 'RMS-75/5120',
    row: { qty: '1', part: '01770', desc: 'HP 75MM NOZZLE (.685" DT UNDRILLED)', item: '3' },
  };
  const instructionRaw = (rows = ['L9999M-PS Assembly Drawing and Instructions',
    '1 01770 HP 75MM NOZZLE (.685" DT UNDRILLED) 3 1 03287 SMOKE CHARGE(1.305" O.D. X 1.5") 10']) => ({
    specPages: [specPage('01770', 'Nozzle for 75mm motors. Dimensions: 2.730" O.D. 0.685" diameter throat 1.875" diameter exit Weight = 300 grams')],
    nozzleDrawings: [],
    assemblies: [],
    certNozzles: [],
    instructionSheets: [{ file: SHEET, found: true, pages: [{ page: 2, rows }] }],
  });
  const l9999m = { motorId: 'at-l9999m', manufacturerAbbrev: 'AeroTech', designation: 'L9999M', commonName: 'L9999',
    diameter: 75, caseInfo: 'RMS-75/5120', type: 'reload', availability: 'regular' };

  it('takes a nozzle from an instruction sheet\'s parts list once the sheet bears out the transcription', async () => {
    const { db } = await build({ raw: instructionRaw(), motorsDb: { generated: '2026-09-30', motors: [l9999m] },
      instructionRows: [INSTRUCTION] });
    const row = db.motors.find((m) => m.motorId === 'at-l9999m');
    expect(row).toMatchObject({
      designation: 'L9999M-PS',
      catalogDesignation: 'L9999M',
      caseFamily: 'RMS-75/5120',
      docFamily: 'instructions',
      nozzlePartNo: '01770',
      // The exit is the part's store page, as for any drawing: nothing typed here but the parts-list line.
      exitDiameterIn: 1.875,
      exitSource: 'spec-page',
      exitConfidence: 'high',
      throatDiameterIn: 0.685,
      provenance: {
        lomDescription: 'HP 75MM NOZZLE (.685" DT UNDRILLED)',
        lomLocation: 'page 2, item 3',
        designationOnSheet: 'exact',
        matchedVia: 'L9999M-PS',
        caseAgrees: true,
        assemblyDrawings: [SHEET],
      },
    });
    // Counted apart from the drawings, so "resolved N of M drawings" still means drawings.
    expect(db.counts).toMatchObject({ assemblyDrawings: 0, nozzlePartResolved: 0, instructionSheetRows: 1 });
  });

  it('refuses a transcription its sheet does not bear out, or one that reaches no motor in its case', async () => {
    const { BuildRefused } = await builder();
    const refused = async (over) => {
      try {
        await build({ motorsDb: { generated: '2026-09-30', motors: [l9999m] }, instructionRows: [INSTRUCTION], ...over });
      } catch (e) {
        expect(e).toBeInstanceOf(BuildRefused);
        return e.lines;
      }
      return null;
    };
    const head = 'An instruction-sheet nozzle row in INSTRUCTION_SHEET_NOZZLES does not hold:';
    // The item number belongs to the line: "... UNDRILLED) 4" is another row of the table.
    expect(await refused({ raw: instructionRaw(), instructionRows: [{ ...INSTRUCTION, row: { ...INSTRUCTION.row, item: '4' } }] }))
      .toEqual([head, `  ${SHEET} page 2: no row reads "1 01770 HP 75MM NOZZLE (.685" DT UNDRILLED) 4"`]);
    // Whole words at both ends: a row with 11 of the part, or the line of item 31, holds the
    // transcription as a substring and is neither of them.
    const lineThree = `  ${SHEET} page 2: no row reads "1 01770 HP 75MM NOZZLE (.685" DT UNDRILLED) 3"`;
    expect(await refused({ raw: instructionRaw(['L9999M-PS Assembly Drawing and Instructions',
      '11 01770 HP 75MM NOZZLE (.685" DT UNDRILLED) 3 1 03287 SMOKE CHARGE(1.305" O.D. X 1.5") 10']) }))
      .toEqual([head, lineThree]);
    expect(await refused({ raw: instructionRaw(['L9999M-PS Assembly Drawing and Instructions',
      '1 01770 HP 75MM NOZZLE (.685" DT UNDRILLED) 31 1 03287 SMOKE CHARGE(1.305" O.D. X 1.5") 10']) }))
      .toEqual([head, lineThree]);
    expect(await refused({ raw: instructionRaw(['1 01770 HP 75MM NOZZLE (.685" DT UNDRILLED) 3']) }))
      .toEqual([head, `  ${SHEET} page 2: the page never names L9999M-PS`]);
    expect(await refused({ raw: { ...instructionRaw(), instructionSheets: [] } }))
      .toEqual([head, `  ${SHEET}: the extractor did not read it (python extract-nozzle-pdfs.py is given each entry's file)`]);
    expect(await refused({ raw: { ...instructionRaw(), instructionSheets: [{ file: SHEET, found: false, pages: [] }] } }))
      .toEqual([head, `  ${SHEET}: no such file under Instructions`]);
    expect(await refused({ raw: instructionRaw(), instructionRows: [{ ...INSTRUCTION, page: 1 }] }))
      .toEqual([head, `  ${SHEET} page 1: no LIST OF MATERIAL on that page`]);
    // On the page word for word, but not a nozzle: nothing would reach the motor.
    expect(await refused({
      raw: instructionRaw(['L9999M-PS Assembly Drawing and Instructions', '1 75ACC AFT CLOSURE 2']),
      instructionRows: [{ ...INSTRUCTION, row: { qty: '1', part: '75ACC', desc: 'AFT CLOSURE', item: '2' } }],
    })).toEqual([head, `  ${SHEET}: the transcribed line is not a nozzle row (no LIST OF MATERIAL row names a nozzle)`]);
    // Read correctly, but the motor it names is not in the catalogue in that case.
    expect(await refused({ raw: instructionRaw(), motorsDb: { generated: '2026-09-30', motors: [{ ...l9999m, caseInfo: 'RMS-75/3840' }] } }))
      .toEqual([head, `  ${SHEET}: L9999M-PS reaches L9999M, whose case RMS-75/3840 is not the sheet's RMS-75/5120`]);
    expect(await refused({ raw: instructionRaw(), motorsDb: { generated: '2026-09-30', motors: [] } }))
      .toEqual([head, `  ${SHEET}: L9999M-PS reaches no catalogue motor`]);
  });

  it("breaks a tie by the drawing's own case family, and says when it could not", async () => {
    const { findMotor } = await builder();
    const at = [
      { designation: 'H100W', commonName: 'H100', diameter: 29, caseInfo: 'RMS-29/180', type: 'reload', availability: 'regular' },
      { designation: 'H100W', commonName: 'H100', diameter: 29, caseInfo: 'RMS-29/240', type: 'reload', availability: 'regular' },
    ];
    expect(findMotor(at, 'H100W-M', 29, 'RMS-29-240 High Power'))
      .toMatchObject({ entry: at[1], caseAgrees: true, ambiguous: false });
    expect(findMotor(at, 'H100W-M', 29, 'RMS-29-180 High Power'))
      .toMatchObject({ entry: at[0], caseAgrees: true, ambiguous: false });
    expect(findMotor(at, 'H100W-M', 29, 'RMS-29-360 High Power'))
      .toMatchObject({ caseAgrees: false, ambiguous: true });
  });
});

// ------------------------------------------------------------ the whole file

describe('buildNozzleDb, the whole composition', () => {
  it('Dec21:S10a-9 and Dec21:S10a-b10 report alternative exits and distinguish reloads with no case', async () => {
    const { printReport } = await builder();
    const raw = RAW();
    raw.specPages.push(specPage('01651', '.600" diameter throat .950" diameter exit'));
    raw.assemblies.push(assembly('RMS-54-1706 High Power/K1100T-S Assembly.pdf',
      [{ part: '01651', desc: 'NOZZLE .600" DT' }]));
    const motorsDb = CATALOGUE();
    for (const diameter of [18, 24, 29, 38, 54, 75, 98]) {
      const designation = `F${diameter}W`;
      motorsDb.motors.push({ ...motorsDb.motors[0], motorId: designation, designation, commonName: designation,
        diameter, caseInfo: null, type: 'SU' });
    }
    const built = await build({ raw, motorsDb });
    expect(built.db.motors.find(m => m.motorId === 'at-k1100').alternatives).toHaveLength(2);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      printReport(built, { outPath: 'fixture.json', report: true });
      const lines = log.mock.calls.flat().join('\n');
      expect.soft(lines).toMatch(/motors with alternative exits\s+1/);
      expect.soft(lines).toContain('01670-3 1.25 in vs 01650 0.812 in, 01651 0.95 in');
      expect.soft(lines).toMatch(/Loki 98 mm reload \(case unknown\).*N5500LW/);
      expect.soft(lines).not.toContain('two nozzle options published');
    } finally {
      log.mockRestore();
    }
  });

  it('puts both makers in one table in one order, and counts what it holds', async () => {
    const { db } = await build();
    expect(db.generated).toBe('2026-09-13'); // the newest source document, not the clock
    expect(db.source).toMatch(/measured.*Mountain Man Rockets' caliper measurements.*tripoli-sheet.*Tripoli Motor Testing.*manufacturer documents/);
    expect(db.catalogueGenerated).toBe('2026-09-19');
    expect(db.motors.map((m) => `${m.manufacturer} ${m.designation}`))
      .toEqual(['AeroTech K1100T-L', 'AeroTech M1000W-L', 'Loki H90-LR']);
    expect(db.nozzles.map((p) => p.partNo)).toEqual(['01650', '01670', '01670-3', '01880', '01880-4']);
    expect(db.counts).toMatchObject({
      assemblyDrawings: 3,
      nozzlePartResolved: 3,
      distinctNozzleParts: 5,
      motorsWithExit: 3,
      motorsMatchedToCatalogue: 3,
      motorsLoadableWithExit: 3,
      motorsWithTwoNozzleOptions: 1,
      catalogueMotors: 4,
      catalogueAeroTech: 2,
      lokiSheetsRead: 0,
      lokiRows: 1,
      lokiRowsFromReloadList: 0,
      lokiRowsFromCaseTable: 1,
      catalogueLoki: 2,
    });
    expect(db.uncovered).toEqual({ 'Loki 98 mm reload (case unknown)': ['N5500LW'] });
    expect(db.coverage.byManufacturer.Loki.byCasingDiameterMm).toEqual({
      38: { inProduction: 1, withNozzleRow: 1, withExitDiameter: 1, missing: [] },
      98: { inProduction: 1, withNozzleRow: 0, withExitDiameter: 0, missing: ['N5500LW'] },
    });
    expect(db.measured).toEqual([]);
    expect(db.crossCheck.dmsSheetObservations.rows).toEqual([]);
  });

  /**
   * WHAT IS LEFT UNCOVERED, BY THE CATALOGUE'S OWN TYPE (board Tier 1 row 13,
   * 2026-10-01). The gap note said, by hand, that what AeroTech had left was "the
   * older single-use line, which has neither a reload kit nor a DMS sheet", and
   * on the day it was checked 8 of the 40 were reload kits. It is counted now,
   * per type and casing like `missing`, and the note is written from the count.
   */
  it('sorts the motors it has no row for by the catalogue\'s own type, and writes the gap from that', async () => {
    const catalogue = CATALOGUE();
    const motor = (motorId, designation, diameter, type, caseInfo = null, availability = 'regular') => ({
      motorId, manufacturerAbbrev: 'AeroTech', designation, commonName: designation.match(/^[A-Z]\d+/)[0],
      diameter, caseInfo, type, availability,
    });
    catalogue.motors.push(
      motor('at-l9999', 'L9999W', 75, 'reload', 'RMS-75/3840'),
      motor('at-e99', 'E99W', 24, 'SU'),
      motor('at-f99', 'F99T', 29, 'SU'),
      motor('at-o9999', 'O9999W', 152, 'SU'),
      // Out of production, so no part of a coverage claim, as in `missing`.
      motor('at-j99', 'J99H', 54, 'hybrid', 'RMS-54/1280', 'OOP'),
    );
    const { db } = await build({ motorsDb: catalogue });
    expect(db.coverage.byManufacturer.AeroTech.missingByType).toEqual({
      SU: { 24: ['E99W'], 29: ['F99T'], 152: ['O9999W'] },
      reload: { 75: ['L9999W'] },
    });
    expect(db.coverage.byManufacturer.Loki.missingByType).toEqual({ reload: { 98: ['N5500LW'] } });
    const gap = db.gaps.AeroTechSingleUse;
    expect(gap).not.toMatch(/What is STILL not covered is the older single-use line/);
    expect(gap).toMatch(/\b4 in-production AeroTech motors have no row here\b/);
    expect(gap).toMatch(/\breload kits 1 \(L9999W\); single-use 3, 2 of them 29 mm or smaller and 1 larger \(O9999W\)\./);
    // A type the sentence has no words for is still counted, and named with its type.
    catalogue.motors.at(-1).availability = 'regular';
    const withHybrid = (await build({ motorsDb: catalogue })).db;
    expect(withHybrid.coverage.byManufacturer.AeroTech.missingByType.hybrid).toEqual({ 54: ['J99H'] });
    expect(withHybrid.gaps.AeroTechSingleUse).toMatch(/\b5 in-production AeroTech motors\b.*; other 1 \(J99H, hybrid\)\./);
  });

  it('refuses a DMS sheet that joins a reloadable motor', async () => {
    const { BuildRefused } = await builder();
    const raw = RAW();
    raw.assemblies[2].docFamily = 'dms';
    raw.assemblies[2].caseFolder = '98mm';
    let err;
    try { await build({ raw }); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(BuildRefused);
    expect(err.lines).toEqual([
      'A DMS single-use drawing matched a motor the catalogue does not call single-use:',
      '  M1000W-L -> M1000W (type reload)',
    ]);
  });

  it('also refuses a DMS misjoin that would only supply an alternative exit', async () => {
    const raw = RAW();
    raw.assemblies[0].revisions = [{ mentionsNozzle: true, isoDate: '2004-08-19' }];
    Object.assign(raw.assemblies[1], { docFamily: 'dms', caseFolder: '54mm' });
    await expect(build({ raw })).rejects.toMatchObject({
      lines: expect.arrayContaining(['  K1100T-M -> K1100T (type reload)']),
    });
  });

  it('reports incomplete exit coverage even when every motor has a row', async () => {
    const { printReport } = await builder();
    const motorsDb = CATALOGUE();
    motorsDb.motors.push({ ...motorsDb.motors.at(-1), motorId: 'loki-n3800', commonName: 'N3800', designation: 'N3800-LW' });
    const lokiSheets = [{ file: 'fixture.pdf', rows: [['N3800', 64, 1]] }];
    const { db: withoutReading } = await build({ motorsDb, lokiSheets });
    expect(withoutReading.gaps.Loki).toMatch(/N5500LW:.*Historical Information Only.*Not In Production/);
    const built = await build({ motorsDb, lokiSheets, measured: [{
      manufacturer: 'Loki', partNo: 'fixture', exitDiameterIn: 1.2, measuredBy: 'fixture', measuredOn: '2026-12-01',
      appliesTo: [{ motorId: 'loki-n5500', designation: 'N5500LW' }],
    }] });
    expect(built.db.gaps.Loki).not.toContain('N5500LW');
    expect(built.db.coverage.byManufacturer.Loki.byCasingDiameterMm[98]).toMatchObject({
      inProduction: 2, withNozzleRow: 2, withExitDiameter: 1, missing: [],
    });
    expect(built.db.motors.find(r => r.motorId === 'loki-n3800')).toMatchObject({ throatDiameterIn: 1, exitSource: 'none' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      printReport(built, { outPath: 'fixture.json', report: false });
      const lines = log.mock.calls.flat();
      expect(lines.find(s => /98 mm.*1 with an exit.*2 rows/.test(s))).toMatch(/of 2\s+\(2 rows\)$/);
      expect(lines.find(s => s.includes('with NO exit diameter'))).toMatch(/motor or part notes/);
      expect(lines.find(s => /38 mm.*1 with an exit/.test(s))).toMatch(/\(all\)$/);
    } finally {
      log.mockRestore();
    }
  });

  it('checks the shipped DMS observations against the rows it built', async () => {
    // With the shipped table, a set that has none of the motors it describes is
    // refused rather than written.
    const { BuildRefused } = await builder();
    let err;
    try { await build({ observations: undefined }); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(BuildRefused);
    expect(err.lines[0]).toBe('DMS_SHEET_OBSERVATIONS does not describe the rows this build produced:');
    expect(err.lines).toContain('  I40N-P: named in DMS_SHEET_OBSERVATIONS but has no row');
    await expect(build({ sheetExits: undefined })).rejects.toThrow(BuildRefused);
  });

  it('checks DMS observations against the published row even when a measurement replaces it', async () => {
    const raw = RAW();
    const motorsDb = CATALOGUE();
    const motor = motorsDb.motors.find(r => r.motorId === 'at-m1000');
    Object.assign(motor, { type: 'SU', caseInfo: null });
    Object.assign(raw.assemblies[2], { docFamily: 'dms', caseFolder: '98mm' });
    const observation = { motors: ['M1000W-L'], field: 'exit', published: 1.75, onSheet: 1.8, partNo: '01880-4' };
    const measured = [{
      manufacturer: 'AeroTech', partNo: 'fixture', exitDiameterIn: 1.5, measuredBy: 'fixture', measuredOn: '2026-12-01',
      appliesTo: [{ motorId: motor.motorId, designation: motor.designation }],
      replacesPublished: { exitSource: 'base-spec-page', reason: 'Measured the exact part.' },
    }];
    const { db } = await build({ raw, motorsDb, measured, observations: [observation] });
    expect(db.motors.find(r => r.motorId === motor.motorId)).toMatchObject({ exitSource: 'measured', exitDiameterIn: 1.5 });
    expect(db.crossCheck.dmsSheetObservations.rows).toEqual([observation]);
    await expect(build({ raw, motorsDb, measured, observations: [{ ...observation, published: 1.5 }] }))
      .rejects.toMatchObject({ lines: expect.arrayContaining([
        '  M1000W-L: the observation says this file publishes 1.5 for exit, but it publishes 1.75',
      ]) });
  });

  it('credits a measurement with supplying the exit a published DMS row lacks', async () => {
    const raw = RAW();
    const motorsDb = CATALOGUE();
    const motor = motorsDb.motors.find(r => r.motorId === 'at-m1000');
    Object.assign(motor, { type: 'SU', caseInfo: null });
    Object.assign(raw.assemblies[2], { docFamily: 'dms', caseFolder: '98mm' });
    raw.specPages = raw.specPages.filter(page => page.productCode !== '01880');
    const observation = { motors: ['M1000W-L'], field: 'exit', published: null, onSheet: 1.8, partNo: '01880-4' };
    const reason = 'Measured the exact part.';
    const measured = [{
      manufacturer: 'AeroTech', partNo: 'fixture', exitDiameterIn: 1.5, measuredBy: 'fixture', measuredOn: '2026-12-01',
      appliesTo: [{ motorId: motor.motorId, designation: motor.designation }],
      replacesPublished: { exitSource: 'none', reason },
    }];
    const { db } = await build({ raw, motorsDb, measured, observations: [observation] });
    const rows = db.motors.filter(r => r.motorId === motor.motorId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      exitDiameterIn: 1.5, exitSource: 'measured',
      provenance: { replacesPublished: { throatDiameterIn: 1.219, exitSource: 'none', exitConfidence: 'none', reason } },
    });
    expect(rows[0].provenance.replacesPublished).not.toHaveProperty('exitDiameterIn');
    expect(rows[0].confidenceNote).toContain(`supplies the exit diameter missing from the published row. ${reason}`);
    expect(db.crossCheck.dmsSheetObservations.rows).toEqual([observation]);
  });

  it('refuses each way an observation can fail to describe its row, line by line', async () => {
    const { BuildRefused } = await builder();
    // M1000W-L publishes exit 1.75, throat 1.219, source base-spec-page, part 01880-4.
    const holds = { motors: ['M1000W-L'], field: 'exit', published: 1.75, onSheet: 1.8 };
    const observations = [
      holds,
      { motors: ['X1W-P'], field: 'exit', published: null },
      { motors: ['M1000W-L'], field: 'exit', published: 1.5, onSheet: 1.6 },
      { motors: ['M1000W-L'], field: 'colour', published: 'red' },
      { motors: ['M1000W-L'], field: 'throat', published: 1.219, onSheet: -1 },
      { motors: ['M1000W-L'], field: 'throat', published: 1.219, onSheet: 1.219 },
      { motors: ['M1000W-L'], field: 'exitSource', published: 'base-spec-page', onSheet: 1.8, partNo: '01880' },
    ];
    let err;
    try { await build({ observations }); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(BuildRefused);
    expect(err.lines).toEqual([
      'DMS_SHEET_OBSERVATIONS does not describe the rows this build produced:',
      '  X1W-P: named in DMS_SHEET_OBSERVATIONS but has no row',
      '  M1000W-L: the observation says this file publishes 1.5 for exit, but it publishes 1.75',
      '  M1000W-L: unknown observation field "colour"',
      '  M1000W-L: onSheet is -1, which is not a dimension',
      '  M1000W-L: onSheet and published are the same number (1.219), so there is nothing for this observation to observe',
      '  M1000W-L: the observation is about part 01880, but this row\'s nozzle is "01880-4"',
    ]);
    // The one that holds is written into the file as it stands.
    const { db } = await build({ observations: [holds] });
    expect(db.crossCheck.dmsSheetObservations.rows).toEqual([holds]);
  });

  describe('an exit that only the sheet\'s drawing shows', () => {
    const SHEET = '98mm/M1000W-L.pdf';
    /** The synthetic M1000W as a single-use motor whose sheet cuts its nozzle shorter. */
    const cut = (desc = 'NOZZLE (98MM) (1.219" DT DRILLED) CUT TO 1.395" LONG', over = {}) => {
      const raw = RAW();
      raw.assemblies = raw.assemblies.filter(a => a.file !== M_SHEET);
      raw.assemblies.push({ ...assembly(SHEET, [{ part: '01880-4', desc }]), docFamily: 'dms', designationFromFile: 'M1000W-L', ...over });
      return raw;
    };
    const motorsDb = (over = {}) => {
      const db = CATALOGUE();
      Object.assign(db.motors.find(m => m.motorId === 'at-m1000'), { type: 'SU', caseInfo: null, ...over });
      return db;
    };
    const entry = { motor: 'M1000W-L', file: SHEET, partNo: '01880-4', exitIn: 1.5, confidence: 'high', readOn: '2026-12-25', note: 'Read off the drawing.' };

    it('is published with its source, and the row is blank without it', async () => {
      const blank = await build({ raw: cut(), motorsDb: motorsDb() });
      expect(blank.db.motors.find(m => m.motorId === 'at-m1000')).toMatchObject({ exitSource: 'none', confidenceNote: expect.stringContaining('CUT TO') });
      const { db } = await build({ raw: cut(), motorsDb: motorsDb(), sheetExits: [entry] });
      expect(db.motors.find(m => m.motorId === 'at-m1000')).toMatchObject({
        exitDiameterIn: 1.5, exitDiameterM: round6(inToM(1.5)), exitSource: 'assembly-drawing', exitConfidence: 'high',
        confidenceNote: 'Read off the drawing.', provenance: { exitFrom: SHEET },
      });
      expect(db.generated).toBe('2026-12-25');
    });

    it.each([
      ['another part', cut(), { ...entry, partNo: '01880' }, /was read for part 01880, but the sheet names 01880-4/],
      ['an exit in the text', cut('NOZZLE (98MM) (1.219" DT DRILLED)'), entry, /text already gives an exit of 1.75 in/],
      ['an exit no wider than the throat', cut(), { ...entry, exitIn: 1.1 }, /is not wider than the throat/],
      ['an infinite exit', cut(), { ...entry, exitIn: Infinity }, /is not wider than the throat/],
      ['another sheet of that name', cut(undefined, { file: '75mm/M1000W-L.pdf' }), entry, /was read from 98mm\/M1000W-L.pdf, but this sheet is dms 75mm/],
      ['no such sheet', cut(), { ...entry, motor: 'X9Z-P' }, /X9Z-P: named in SHEET_DRAWN_EXITS but has no sheet/],
    ])('is refused for %s', async (_why, raw, bad, message) => {
      const { BuildRefused } = await builder();
      const err = await build({ raw, motorsDb: motorsDb(), sheetExits: [bad] }).then(() => undefined, e => e);
      expect(err).toBeInstanceOf(BuildRefused);
      expect(err.lines.join('\n')).toMatch(message);
    });

    it('is refused twice for one motor, and for a sheet that reaches no catalogue motor', async () => {
      const lines = over => build({ raw: cut(), motorsDb: motorsDb(), sheetExits: [entry], ...over }).then(() => '', e => e.lines.join('\n'));
      expect(await lines({ sheetExits: [entry, { ...entry, exitIn: 1.6 }] })).toContain('M1000W-L: named more than once');
      expect(await lines({ motorsDb: motorsDb({ designation: 'M9999W', commonName: 'M9999' }) })).toContain('matches no catalogue motor');
    });
  });

  it('merges a measured nozzle into a motor with no row, and refuses one that would replace a row', async () => {
    const { BuildRefused } = await builder();
    const measuredBy = { measuredBy: 'synthetic calipers', measuredOn: '2026-09-23' };
    const fills = { manufacturer: 'Loki', partNo: 'synthetic-c', exitDiameterIn: 1.2, throatDiameterIn: 0.9, ...measuredBy,
      appliesTo: [{ motorId: 'loki-n5500', designation: 'N5500LW' }] };
    const { db } = await build({ measured: [fills] });
    expect(db.generated).toBe(measuredBy.measuredOn);
    const later = await build({ measured: [{ ...fills, measuredOn: '2026-12-10' }] });
    expect(later.db.generated).toBe('2026-12-10');
    expect(db.measured).toEqual([fills]);
    expect(db.motors.map((m) => `${m.manufacturer} ${m.designation}`))
      .toEqual(['AeroTech K1100T-L', 'AeroTech M1000W-L', 'Loki H90-LR', 'Loki N5500LW']);
    expect(db.motors.at(-1)).toMatchObject({
      motorId: 'loki-n5500', nozzlePartNo: 'synthetic-c', exitDiameterIn: 1.2, exitSource: 'measured', exitConfidence: 'high',
    });
    expect(db.uncovered).toEqual({});
    expect(db.counts).toMatchObject({ motorsWithExit: 4, motorsLoadableWithExit: 4, lokiRows: 2, lokiRowsWithExit: 2 });
    expect(db.gaps.Loki).toContain('2 of 2 catalogued Loki motors carry an exit');
    expect(db.gaps.Loki).not.toContain('N5500LW');

    let err;
    try {
      await build({
        measured: [
          { ...fills, partNo: 'synthetic-a', appliesTo: [{ motorId: 'loki-h90', designation: 'H90-LR' }] }, // H90-LR has Loki's own row
          { ...fills, partNo: 'synthetic-b', exitDiameterIn: 0 },
        ],
      });
    } catch (e) { err = e; }
    expect(err).toBeInstanceOf(BuildRefused);
    expect(err.lines).toEqual([
      'MEASURED_NOZZLES cannot be merged:',
      '  synthetic-a: H90-LR already has a PUBLISHED row — a measurement must not silently replace one. '
        + 'Decide which source wins and say so here.',
      '  synthetic-b: no usable exitDiameterIn',
    ]);
  });

  it('replaces a published nozzle only with an opt-in for its current source', async () => {
    const { db: baseline } = await build();
    const old = baseline.motors.find(r => r.motorId === 'loki-h90');
    const reason = 'The calipers measured this exact nozzle.';
    const reading = { manufacturer: 'Loki', partNo: 'synthetic replacement', exitDiameterIn: 1.2,
      measuredBy: 'fixture', measuredOn: '2026-12-01', appliesTo: [{ motorId: old.motorId, designation: old.designation }],
      replacesPublished: { exitSource: old.exitSource, reason } };
    const { db } = await build({ measured: [reading] });
    const [row, ...duplicates] = db.motors.filter(r => r.motorId === old.motorId);
    expect(duplicates).toEqual([]);
    expect(db.motors.filter(r => r.motorId !== old.motorId)).toEqual(baseline.motors.filter(r => r.motorId !== old.motorId));
    expect(row).toMatchObject({
      exitDiameterIn: 1.2, exitSource: 'measured', exitConfidence: 'high',
      provenance: { replacesPublished: { exitDiameterIn: old.exitDiameterIn, throatDiameterIn: old.throatDiameterIn,
        exitSource: old.exitSource, exitConfidence: old.exitConfidence, reason } },
    });
    expect(row.confidenceNote).toContain(reason);
    expect(row.confidenceNote).toMatch(/replaces the published figure/);
    expect(row.confidenceNote).not.toMatch(/publish no figure/);
    expect(db.counts).toMatchObject({ lokiRows: 1, lokiRowsWithExit: 1, lokiRowsFromCaseTable: 0 });
    await expect(build({ measured: [{ ...reading, replacesPublished: { ...reading.replacesPublished, exitSource: 'loki-sheet' } }] }))
      .rejects.toThrow(/loki-sheet.*loki-case-table/);
    await expect(build({ measured: [{ ...reading, appliesTo: [{ motorId: 'loki-n5500', designation: 'N5500LW' }] }] }))
      .rejects.toThrow(/no published row/i);
  });

  it('uses a recorded date for a contributing alternative and ignores unused pages and Tripoli comparisons', async () => {
    const raw = RAW();
    const baseline = (await build({ raw })).db;
    expect(baseline.generated).toBe('2026-09-13');
    const unusedPage = { ...specPage('01999', '0.137" diameter throat 0.289" diameter exit'),
      url: 'https://example.invalid/nozzle', readOn: '2026-12-29' };
    raw.certNozzles.push({ file: 'Cert Docs/comparison.pdf', designation: 'K1100T', testDate: '2026-12-30', revisions: [
      { mentionsNozzle: true, isoDate: '2026-12-30' },
    ] });
    expect((await build({ raw, storePages: [unusedPage] })).db.generated).toBe(baseline.generated);
    expect((await build({ raw, storePages: [{ ...unusedPage, readOn: undefined }] })).db.generated).toBe(baseline.generated);
    raw.specPages.find(page => page.productCode === '01650').readOn = '2026-10-10';
    const alternate = (await build({ raw, storePages: [unusedPage] })).db;
    expect(alternate.generated).toBe('2026-10-10');
    expect(alternate.motors).toEqual(baseline.motors);
    raw.assemblies[0].revisions.push({ mentionsNozzle: true, isoDate: '2026-10-20' });
    expect((await build({ raw })).db.generated).toBe('2026-10-20');
  });

  it.each([undefined, '2026-02-30', 'Dec 15, 2026', '12/15/2026'])(
    'refuses a contributing saved page with capture date %s', async readOn => {
      const raw = RAW();
      raw.specPages[0].readOn = readOn;
      const { BuildRefused } = await builder();
      const result = build({ raw });
      await expect(result).rejects.toBeInstanceOf(BuildRefused);
      await expect(result).rejects.toThrow(/01670\.mhtml.*YYYY-MM-DD/);
    },
  );

  it.each([undefined, '2026-02-30'])('refuses the live page supplying an exit with readOn %s', async readOn => {
    const raw = RAW();
    const [page] = raw.specPages.splice(0, 1);
    const live = { ...page, url: 'https://example.invalid/01670', readOn };
    await expect(build({ raw, storePages: [live] })).rejects.toThrow(/example\.invalid\/01670.*YYYY-MM-DD/);
  });

  it.each([null, '2003-02-29'])('ignores an invalid non-nozzle revision date %s on contributing documents', async isoDate => {
    const raw = RAW();
    const invalid = { mentionsNozzle: false, letter: 'B', isoDate };
    const dated = { mentionsNozzle: true, letter: 'A', isoDate: '2026-10-01' };
    raw.assemblies[0].revisions = [dated, invalid];
    raw.nozzleDrawings[0].revisions = [invalid];
    expect((await build({ raw })).db.generated).toBe('2026-10-01');
  });

  it.each(['unmatched assembly', 'unused exitless sibling', 'unused nozzle drawing'])(
    'ignores an invalid nozzle revision on an %s', async source => {
      const raw = RAW();
      const revisions = [{ mentionsNozzle: true, letter: 'B', isoDate: '2003-02-29' }];
      switch (source) {
        case 'unmatched assembly':
          raw.assemblies.push(assembly('RMS-54-1706 High Power/J999T Assembly.pdf',
            [{ part: '01999', desc: 'NOZZLE (54MM) (.615" DT DRILLED)' }], { revisions }));
          break;
        case 'unused exitless sibling':
          raw.assemblies.push(assembly('RMS-54-1706 High Power/K1100T-S Assembly.pdf',
            [{ part: '01999', desc: 'NOZZLE (54MM) (.615" DT DRILLED)' }], { revisions }));
          break;
        default:
          raw.nozzleDrawings.push({ ...drawing('01999'), titleExitIn: '1.25', revisions });
      }
      expect((await build({ raw })).db.generated).toBe('2026-09-13');
    },
  );

  it.each(['assemblies', 'nozzleDrawings'])('refuses an invalid nozzle revision on contributing %s', async set => {
    const raw = RAW();
    if (set === 'nozzleDrawings') raw[set][0] = { ...drawing('01670-3'), titleExitIn: '1.25' };
    raw[set][0].revisions = [
      { mentionsNozzle: true, letter: 'A', isoDate: '2026-10-01' },
      { mentionsNozzle: true, letter: 'B', isoDate: null },
    ];
    const { BuildRefused } = await builder();
    const result = build({ raw });
    await expect(result).rejects.toBeInstanceOf(BuildRefused);
    await expect(result).rejects.toThrow('revision B');
    await expect(result).rejects.toThrow(raw[set][0].file);
  });

  it('Dec21:S10a-g16 ranks duplicate alternatives and refuses an invalid contending revision', async () => {
    const raw = RAW();
    raw.assemblies[0].revisions = [{ mentionsNozzle: true, isoDate: '2026-12-10' }];
    raw.assemblies[1].revisions = [{ mentionsNozzle: true, isoDate: '2026-10-01' }];
    expect((await build({ raw })).db.motors.find(m => m.motorId === 'at-k1100').exitPickedBy).toBe('dated-revision');

    const revisions = [
      { mentionsNozzle: true, letter: 'A', isoDate: '2026-12-10' },
      { mentionsNozzle: true, letter: 'B', isoDate: '2026-11-30' },
    ];
    const betterSheet = 'RMS-54-1706 High Power/K1100T-S Assembly (Original Nozzle).pdf';
    raw.assemblies.push(assembly(betterSheet,
      [{ part: '01650', desc: 'NOZZLE (54MM) (.600" DT DRILLED)' }], { revisions }));
    const tied = (await build({ raw })).db.motors.find(m => m.motorId === 'at-k1100');
    expect(tied).toMatchObject({ exitDiameterIn: 1.25, exitPickedBy: 'sheet-label' });
    expect(tied.alternatives).toMatchObject([{ assemblyDrawing: betterSheet, throatDiameterM: round6(inToM(0.6)) }]);

    revisions[1].isoDate = '2026-12-20';
    const newer = (await build({ raw })).db.motors.find(m => m.motorId === 'at-k1100');
    expect(newer).toMatchObject({ exitDiameterIn: 0.812, exitPickedBy: 'dated-revision' });

    revisions[1].isoDate = null;
    await expect(build({ raw })).rejects.toThrow(/K1100T-S Assembly \(Original Nozzle\)\.pdf revision B.*YYYY-MM-DD/);
  });

  it.each([null, '2026-02-29'])('refuses a deduplicated contender with no valid revision date (%s)', async isoDate => {
    const raw = RAW();
    raw.assemblies[0].revisions = [{ mentionsNozzle: true, isoDate: '2004-08-19' }];
    const revisions = [{ mentionsNozzle: true, letter: 'D', isoDate }];
    raw.assemblies.push(assembly('RMS-54-1706 High Power/K1100T-S Assembly.pdf',
      [{ part: '01650', desc: 'NOZZLE (54MM) (.615" DT DRILLED)' }], { revisions }));

    await expect(build({ raw })).rejects.toThrow(/K1100T-S Assembly\.pdf revision D.*YYYY-MM-DD/);
  });

  it('refuses a recorded measurement on a nonexistent calendar day', async () => {
    const reading = {
      manufacturer: 'Loki', partNo: 'fixture', exitDiameterIn: 1.2, measuredBy: 'fixture', measuredOn: '2026-02-30',
      appliesTo: [{ motorId: 'loki-n5500', designation: 'N5500LW' }],
    };
    await expect(build({ measured: [reading] })).rejects.toThrow(/fixture.*measuredOn.*YYYY-MM-DD/);
  });

  it('leaves generated alone when an unused part shares a published throat', async () => {
    const raw = RAW();
    raw.assemblies[1].lomRows[1].desc = 'NOZZLE (54MM) (.675" DT DRILLED)';
    const baseline = (await build({ raw })).db;
    raw.specPages.push({ ...specPage('01659', '0.455" diameter throat 1.250" diameter exit'), readOn: '2026-12-10' });
    raw.assemblies.push(assembly('RMS-54-1706 High Power/K1100T-S Assembly (Original Nozzle).pdf',
      [{ part: '01659', desc: 'NOZZLE (54MM) (.615" DT DRILLED)' }]));
    const { db } = await build({ raw });
    const motor = db.motors.find(m => m.motorId === 'at-k1100');
    expect(motor.throatVariants).toEqual([0.615, 0.675]);
    expect(motor.alternatives.map(row => row.nozzlePartNo)).toEqual(['01650']);
    expect(db.generated).toBe(baseline.generated);
  });

  it('leaves generated alone for a later revision on an unused exitless row', async () => {
    const raw = RAW();
    raw.assemblies.push(assembly('RMS-54-1706 High Power/K1100T-S Assembly.pdf',
      [{ part: '01659', desc: 'NOZZLE (54MM) (.615" DT DRILLED)' }],
      { revisions: [{ mentionsNozzle: true, isoDate: '2026-12-10' }] }));
    const { db } = await build({ raw });
    expect(db.generated).toBe('2026-09-13');
  });

  it('requires and counts the source date of a published throat variant from a same-exit drawing', async () => {
    const raw = RAW();
    const page = { ...specPage('01659', '0.700" diameter throat 1.250" diameter exit'), readOn: undefined };
    raw.specPages.push(page);
    raw.assemblies.push(assembly('RMS-54-1706 High Power/K1100T-S Assembly (Original Nozzle).pdf',
      [{ part: '01659', desc: 'NOZZLE (54MM)' }]));
    await expect(build({ raw })).rejects.toThrow(/01659\.mhtml.*YYYY-MM-DD/);

    page.readOn = '2026-12-20';
    const { db } = await build({ raw });
    const motor = db.motors.find(m => m.motorId === 'at-k1100');
    expect(motor.nozzlePartNo).toBe('01670-3');
    expect(motor.alternatives.map(row => row.nozzlePartNo)).toEqual(['01650']);
    expect(motor.throatVariants).toEqual([0.615, 0.7]);
    expect(db.generated).toBe('2026-12-20');
  });

  it('counts the sheet date for a throat variant on an exitless drawing', async () => {
    const raw = RAW();
    raw.assemblies.push(assembly('RMS-54-1706 High Power/K1100T-S Assembly.pdf',
      [{ part: '01659', desc: 'NOZZLE (54MM) (.700" DT DRILLED)' }],
      { revisions: [{ mentionsNozzle: true, isoDate: '2026-12-20' }] }));
    const { db } = await build({ raw });
    expect(db.motors.find(m => m.motorId === 'at-k1100').throatVariants).toEqual([0.615, 0.7]);
    expect(db.generated).toBe('2026-12-20');
  });

  it('counts the unmatched assembly that supplies a published throat variant', async () => {
    const raw = RAW();
    raw.specPages.push(specPage('01659', '1.250" diameter exit'));
    raw.assemblies.push(assembly('RMS-54-1706 High Power/K1100T-S Assembly (Original Nozzle).pdf',
      [{ part: '01659', desc: 'NOZZLE (54MM)' }]));
    const revisions = [{ mentionsNozzle: true, letter: 'B', isoDate: '2026-12-28' }];
    const source = assembly('RMS-54-1706 High Power/J999T Assembly.pdf',
      [{ part: '01659', desc: 'NOZZLE (54MM) (.700" DT DRILLED)' }], { revisions });
    raw.assemblies.push(source);

    const { db } = await build({ raw });
    const motor = db.motors.find(m => m.motorId === 'at-k1100');
    expect(motor.nozzlePartNo).toBe('01670-3');
    expect(motor.alternatives.map(row => row.nozzlePartNo)).toEqual(['01650']);
    expect(motor.throatVariants).toEqual([0.615, 0.7]);
    expect(db.generated).toBe('2026-12-28');

    revisions[0].isoDate = null;
    await expect(build({ raw })).rejects.toThrow(/J999T Assembly\.pdf revision B.*YYYY-MM-DD/);
  });

  it.each(['2026-12-28', null])('checks all assemblies agreeing on an inherited throat with revision date %s', async isoDate => {
    const raw = RAW();
    raw.specPages.push(specPage('01659', '1.250" diameter exit'));
    const nozzle = [{ part: '01659', desc: 'NOZZLE (54MM) (.700" DT DRILLED)' }];
    const older = assembly('RMS-54-1706 High Power/J998T Assembly.pdf', nozzle);
    const later = assembly('RMS-54-1706 High Power/J999T Assembly.pdf', nozzle,
      { revisions: [{ mentionsNozzle: true, letter: 'B', isoDate }] });
    raw.assemblies.push(assembly('RMS-54-1706 High Power/K1100T-S Assembly (Original Nozzle).pdf',
      [{ part: '01659', desc: 'NOZZLE (54MM)' }]));

    for (const sources of [[older, later], [later, older]]) {
      const result = build({ raw: { ...raw, assemblies: [...raw.assemblies, ...sources] } });
      if (isoDate === null) {
        await expect(result).rejects.toThrow(/J999T Assembly\.pdf revision B.*YYYY-MM-DD/);
      } else {
        const { db } = await result;
        expect(db.motors.find(m => m.motorId === 'at-k1100').throatVariants).toEqual([0.615, 0.7]);
        expect(db.generated).toBe(isoDate);
      }
    }
  });

  it('allows an undated exit source when only the throat from its drawing is published', async () => {
    const raw = RAW();
    raw.specPages.push({ ...specPage('01659', '1.250" diameter exit'), readOn: undefined });
    raw.assemblies.push(assembly('RMS-54-1706 High Power/K1100T-S Assembly (Original Nozzle).pdf',
      [{ part: '01659', desc: 'NOZZLE (54MM) (.700" DT DRILLED)' }]));
    const { db } = await build({ raw });
    const motor = db.motors.find(m => m.motorId === 'at-k1100');
    expect(motor.throatVariants).toEqual([0.615, 0.7]);
    expect(motor.alternatives.map(row => row.nozzlePartNo)).toEqual(['01650']);
    expect(db.generated).toBe('2026-09-13');
  });

  it('requires and counts the mould exit date when a cut-short note quotes its figure', async () => {
    const raw = RAW();
    raw.assemblies[2].lomRows[1].desc = 'NOZZLE (98MM) (1.219" DT DRILLED) CUT TO 1.395" LONG';
    raw.specPages[2].readOn = undefined;
    await expect(build({ raw })).rejects.toThrow(/01880\.mhtml.*YYYY-MM-DD/);

    raw.specPages[2].readOn = '2026-12-10';
    const { db } = await build({ raw });
    const motor = db.motors.find(m => m.motorId === 'at-m1000');
    expect(motor.exitSource).toBe('none');
    expect(motor.exitDiameterIn).toBeUndefined();
    expect(motor.confidenceNote).toContain('exit of 1.75 in');
    expect(db.generated).toBe('2026-12-10');
  });

  it.each([false, true])('dates the cut-short note from the quoted exit with a base drawing dash rule of %s', async statesDashNumberRule => {
    const raw = RAW();
    raw.specPages[2].readOn = '2026-10-01';
    raw.nozzleDrawings[1] = {
      ...drawing('01880'), statesDashNumberRule,
      revisions: [{ mentionsNozzle: true, isoDate: '2026-12-20' }],
    };

    const fullBell = (await build({ raw })).db;
    expect(fullBell.motors.find(m => m.motorId === 'at-m1000').exitConfidence).toBe(statesDashNumberRule ? 'high' : 'medium');
    expect(fullBell.generated).toBe(statesDashNumberRule ? '2026-12-20' : '2026-10-01');

    raw.assemblies[2].lomRows[1].desc = 'NOZZLE (98MM) (1.219" DT DRILLED) CUT TO 1.395" LONG';
    const { db } = await build({ raw });
    const motor = db.motors.find(m => m.motorId === 'at-m1000');
    expect(motor.exitSource).toBe('none');
    expect(motor.exitDiameterIn).toBeUndefined();
    expect(motor.confidenceNote).toContain('exit of 1.75 in');
    expect(db.generated).toBe('2026-10-01');
  });

  it('dates a bored-through exit without the base drawing dash rule', async () => {
    const raw = RAW();
    raw.specPages[2].readOn = '2026-10-01';
    raw.assemblies[2].lomRows[1].desc = 'NOZZLE (98MM) (1.800" DT SPADED)';
    const baseDrawing = {
      ...drawing('01880'), statesDashNumberRule: false,
      revisions: [{ mentionsNozzle: true, isoDate: '2026-12-20' }],
    };
    raw.nozzleDrawings[1] = baseDrawing;
    const withoutRule = (await build({ raw })).db;
    const motor = withoutRule.motors.find(m => m.motorId === 'at-m1000');
    expect(motor).toMatchObject({ exitSource: 'throat-bored-through', exitDiameterIn: 1.8, exitConfidence: 'medium' });
    expect(motor.confidenceNote).toContain('1.75 in moulded exit');
    expect(withoutRule.generated).toBe('2026-10-01');

    baseDrawing.statesDashNumberRule = true;
    const withRule = (await build({ raw })).db;
    expect(withRule.motors.find(m => m.motorId === 'at-m1000')).toEqual(motor);
    expect(withRule.generated).toBe('2026-10-01');
  });

  it('uses the surviving base exit date when a later mould exit is contradicted', async () => {
    const raw = RAW();
    raw.assemblies[0].lomRows[1].desc = 'NOZZLE (54MM) (.615" DT DRILLED)';
    raw.specPages[0].readOn = '2026-10-01';
    raw.specPages.push({ ...specPage('01670-3', '1.500" diameter exit'), readOn: '2026-12-10' });
    raw.nozzleDrawings.push({ ...drawing('01670-3'), titleThroatIn: '0.734' });
    const { db } = await build({ raw });
    expect(db.motors.find(m => m.motorId === 'at-k1100')).toMatchObject({
      exitSource: 'base-spec-page', exitDiameterIn: 1.25,
    });
    expect(db.generated).toBe('2026-10-01');
  });


  it('counts the Loki reload list reading when it contributes to a row', async () => {
    const lokiReloadList = [{ commonName: 'H90', nozzleNo: 19, quote: 'Requires a #19 nozzle.' }];
    const { db } = await build({ lokiReloadList });
    expect(db.generated).toBe('2026-12-07');
    const { db: withSheet } = await build({
      lokiReloadList: [{ ...lokiReloadList[0], nozzleNo: 16 }],
      lokiSheets: [{ file: 'synthetic.pdf', rows: [['H90', 16, 0.250]] }],
    });
    expect(withSheet.generated).toBe('2026-09-13');
  });
});

// ------------------------------------------------------------ main()

describe('main', () => {
  let dir;
  let errors;
  beforeEach(() => {
    io.block = false;
    dir = mkdtempSync(join(tmpdir(), 'nozzle-db-'));
    errors = [];
    vi.spyOn(console, 'error').mockImplementation((line) => { errors.push(line); });
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
    io.block = true;
  });

  it.each(['missing', 'file'])('S10a-b12 exits before extraction if the RCS source is a %s path', async kind => {
    const { main } = await builder();
    const outPath = join(dir, 'nozzles.json');
    const extract = vi.fn();
    const source = join(dir, kind);
    if (kind === 'file') writeFileSync(source, 'not a directory');
    io.calls.length = 0;
    expect(main({ tmtReadings: [], argv: [], source, outPath, extract })).toBe(1);
    // The recorder does see the builder's own calls, so the empty record the
    // import test asserts is a measurement and not a mock that missed them.
    expect(io.calls).toEqual([`fs.statSync(${source})`]);
    expect(extract).not.toHaveBeenCalled();
    expect(existsSync(outPath)).toBe(false);
    expect(errors[0]).toBe(`No RCS document directory at ${source}.`);
    expect(errors[1]).toMatch(/--source.*RCS_SCHEMATICS/);
  });

  it('publishes the same recorded date after changing a source document mtime', async () => {
    const fixture = join(dir, 'Motor Assembly Drawings', M_SHEET);
    mkdirSync(dirname(fixture), { recursive: true });
    writeFileSync(fixture, 'same document');
    const raw = RAW();
    const source = () => build({ raw, mtimeMs: ({ file }) =>
      file.endsWith(M_SHEET) ? statSync(fixture).mtimeMs : Number.NaN });
    const early = new Date('2026-09-08T12:00:00Z');
    const late = new Date('2026-12-31T12:00:00Z');
    utimesSync(fixture, early, early);
    const before = (await source()).db.generated;
    utimesSync(fixture, late, late);
    const after = (await source()).db.generated;
    expect(statSync(fixture).mtimeMs).toBe(late.getTime());
    expect(after).toBe(before);
  });

  it('keeps source flags and legacy environment overrides ahead of the reference resolver', async () => {
    const { main } = await builder();
    const roots = { flag: join(dir, 'flag'), legacy: join(dir, 'legacy'), reference: join(dir, 'references') };
    for (const root of [roots.flag, roots.legacy, join(roots.reference, 'RCS Schematics')]) mkdirSync(root, { recursive: true });
    vi.stubEnv('MMRSIM_REFERENCE_ROOT', roots.reference);
    vi.stubEnv('MACHINE_PROFILE', join(dir, 'absent.json'));
    vi.stubEnv('RCS_SCHEMATICS', roots.legacy);
    vi.stubEnv('LOKI_DATA', roots.legacy);
    const stop = new Error('stop after discovering the source');
    const extract = vi.fn(() => { throw stop; });
    const check = (argv, expected) => {
      expect(() => main({ tmtReadings: [], argv, extract, lokiSheets: [], sheetExits: [] })).toThrow(stop);
      expect(extract.mock.lastCall[0]).toBe(expected);
    };
    check(['--source', roots.flag], roots.flag);
    check([], roots.legacy);
    vi.stubEnv('RCS_SCHEMATICS', undefined);
    check([], join(roots.reference, 'RCS Schematics'));
    vi.stubEnv('RCS_SCHEMATICS', '');
    check([], join(roots.reference, 'RCS Schematics'));
  });

  it('resolves empty legacy overrides and anchors both defaults at the builder checkout', async () => {
    const { main } = await builder();
    const refs = await import('../../../scripts/reference-docs.mjs');
    const resolve = vi.spyOn(refs, 'referenceDir').mockImplementation(() => dir);
    vi.stubEnv('RCS_SCHEMATICS', '');
    vi.stubEnv('LOKI_DATA', '');
    const stop = new Error('stop before reading data');
    expect(() => main({ tmtReadings: [], argv: [], extract: () => { throw stop; }, lokiSheets: [], sheetExits: [] })).toThrow(stop);
    expect(resolve.mock.calls).toEqual([
      ['RCS Schematics', { repoRoot: join(here, '..', '..', '..') }],
      ['Loki Data', { repoRoot: join(here, '..', '..', '..') }],
    ]);
  });

  it('writes nothing and exits 1 when the build is refused', async () => {
    const { main, INSTRUCTION_SHEET_NOZZLES } = await builder();
    const outPath = join(dir, 'nozzles.json');
    const motorsPath = join(dir, 'motors.json');
    writeFileSync(motorsPath, JSON.stringify(CATALOGUE()));
    const extract = vi.fn(() => RAW());
    // The shipped instruction-sheet entry names a sheet this synthetic set never read.
    expect(main({ tmtReadings: [], argv: [], source: dir, lokiSource: dir, outPath, motorsPath, extract, lokiSheets: [], sheetExits: [],
      publishedPath: motorsPath })).toBe(1);
    expect(existsSync(outPath)).toBe(false);
    // The extractor is handed the instruction sheets the builder transcribes, and only those.
    expect(INSTRUCTION_SHEET_NOZZLES.length).toBeGreaterThan(0);
    expect(extract).toHaveBeenCalledWith(dir, INSTRUCTION_SHEET_NOZZLES.map((e) => e.file));
    expect(errors[0]).toBe('An instruction-sheet nozzle row in INSTRUCTION_SHEET_NOZZLES does not hold:');
    expect(errors[1]).toMatch(/: the extractor did not read it/);
  });

  it('S10a-1 preserves the old bytes on exit drift and writes only with the override', async () => {
    const { main, buildNozzleDb } = await builder();
    const outPath = join(dir, 'nozzles.json');
    const motorsPath = join(dir, 'motors.json');
    const raw = RAW();
    const motorsDb = CATALOGUE();
    const build = input => buildNozzleDb({ ...input, lokiReloadList: [], observations: [], measured: [],
      sheetJoins: [], instructionRows: [], storePages: [] });
    const published = build({ raw, motorsDb, lokiSheets: [], sheetExits: [] }).db;
    const previous = published.motors.find(row => row.motorId === 'at-m1000');
    const nextExitIn = previous.exitDiameterIn;
    previous.exitDiameterIn = 1.5;
    const before = JSON.stringify(published);
    writeFileSync(outPath, before);
    writeFileSync(motorsPath, JSON.stringify(motorsDb));
    const run = argv => main({ tmtReadings: [], argv, source: dir, lokiSource: dir, outPath, publishedPath: outPath, motorsPath,
      extract: () => raw, build, lokiSheets: [], sheetExits: [] });
    const { readFileSync } = await import('node:fs');
    expect(run([])).toBe(1);
    expect(errors).toContainEqual(expect.stringContaining(`exitDiameterIn 1.5 -> ${nextExitIn}`));
    expect(readFileSync(outPath, 'utf8')).toBe(before);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(run(['--allow-exit-changes'])).toBe(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`exitDiameterIn 1.5 -> ${nextExitIn}`));
    expect(JSON.parse(readFileSync(outPath, 'utf8')).motors.find(row => row.motorId === 'at-m1000').exitDiameterIn).toBe(nextExitIn);
  });

  it.each(['wrong family', 'empty LOM'])('Dec21:S10a-1 refuses a cited path with %s', async problem => {
    const { main } = await builder();
    const outPath = join(dir, 'output.json');
    const publishedPath = join(dir, 'published.json');
    const motorsPath = join(dir, 'motors.json');
    const raw = RAW();
    const file = raw.assemblies[0].file;
    if (problem === 'wrong family') raw.assemblies[0].docFamily = 'dms';
    else raw.assemblies[0].lomRows = [];
    writeFileSync(publishedPath, JSON.stringify({
      motors: [{ docFamily: 'reloadable', provenance: { assemblyDrawings: [file] } }],
    }));
    writeFileSync(motorsPath, JSON.stringify(CATALOGUE()));
    writeFileSync(outPath, 'previous output');
    expect(main({ tmtReadings: [], argv: [], source: dir, lokiSource: dir, outPath, publishedPath, motorsPath,
      extract: () => raw, lokiSheets: [], sheetExits: [] })).toBe(1);
    expect(errors).toEqual([expect.stringContaining(`Motor Assembly Drawings/${file}: a published source is missing or has no readable nozzle data.`)]);
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(outPath, 'utf8')).toBe('previous output');
  });

  it.each([
    ['specPage', 'Nozzles/missing.mhtml'],
    ['baseSpecPage', 'Nozzles/unreadable.mhtml'],
    ['drawing', 'Nozzles/missing.pdf'],
  ])('Dec21:S10a-1 refuses a missing or unreadable published %s', async (sourceField, file) => {
    const { main } = await builder();
    const outPath = join(dir, 'output.json');
    const publishedPath = join(dir, 'published.json');
    const motorsPath = join(dir, 'motors.json');
    const raw = RAW();
    raw.specPages.push({ file: 'Nozzles/unreadable.mhtml', productCode: '01699', summary: '' });
    writeFileSync(publishedPath, JSON.stringify({
      motors: [],
      nozzles: [{ provenance: { [sourceField]: file } },
        { provenance: { specPage: 'https://example.com/nozzle' } }],
    }));
    writeFileSync(motorsPath, JSON.stringify(CATALOGUE()));
    expect(main({ tmtReadings: [], argv: [], source: dir, lokiSource: dir, outPath, publishedPath, motorsPath,
      extract: () => raw, lokiSheets: [], sheetExits: [] })).toBe(1);
    expect(errors).toEqual([expect.stringContaining(`${file}: a published source is missing or has no readable nozzle data.`)]);
    expect(existsSync(outPath)).toBe(false);
  });

  it('Dec21:S10a-1 names malformed published JSON and tells the maintainer how to restore it', async () => {
    const { main } = await builder();
    const outPath = join(dir, 'output.json');
    const publishedPath = join(dir, 'published.json');
    writeFileSync(publishedPath, '{"motors":[');
    expect(main({ tmtReadings: [], argv: [], source: dir, lokiSource: dir, outPath, publishedPath,
      extract: () => RAW(), lokiSheets: [], sheetExits: [] })).toBe(1);
    expect(errors).toEqual([expect.stringMatching(/cannot be read .*restore it from git and run again\./)]);
    expect(errors[0]).toContain(publishedPath);
    expect(existsSync(outPath)).toBe(false);
  });

  it.each(['missing', 'file'])('Dec21:S10a-g15 names the Loki path and its overrides when the path is %s', async kind => {
    const { main } = await builder();
    const extract = vi.fn();
    const lokiSource = join(dir, 'Loki source');
    if (kind === 'file') writeFileSync(lokiSource, '');
    expect(main({ tmtReadings: [], argv: ['--loki', lokiSource], source: dir, extract, lokiSheets: [], sheetExits: [] })).toBe(1);
    expect(extract).not.toHaveBeenCalled();
    expect(errors).toEqual([expect.stringContaining(lokiSource)]);
    expect(errors[0]).toMatch(/--loki.*LOKI_DATA/);
  });

  it.each(['replaced', 'missing', 'unrecorded'])('refuses %s Loki transcription sources without replacing output', async (change) => {
    const { main } = await builder();
    const outPath = join(dir, 'nozzles.json');
    const motorsPath = join(dir, 'motors.json');
    const file = 'scan.pdf';
    const baseline = '%PDF synthetic image-only baseline';
    writeFileSync(outPath, 'previous bytes');
    writeFileSync(motorsPath, JSON.stringify(CATALOGUE()));
    if (change !== 'missing') writeFileSync(join(dir, file), change === 'replaced' ? '%PDF revised image-only scan' : baseline);
    const lokiHashes = change === 'unrecorded' ? {} : { [file]: createHash('sha256').update(baseline).digest('hex') };
    expect(main({ tmtReadings: [], argv: [], source: dir, lokiSource: dir, outPath, motorsPath,
      extract: () => RAW(), lokiSheets: [{ file, rows: [['H90', 16, 0.250]] }], lokiHashes, sheetExits: [] })).toBe(1);
    expect(errors.join('\n')).toMatch(/Loki transcription source.*(changed|missing|unrecorded)/);
    if (change === 'missing') expect(errors[0]).toContain(`${dir}. Check --loki or LOKI_DATA`);
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(outPath, 'utf8')).toBe('previous bytes');
  });

  it('stops when a sheet an exit was read from has changed or is gone', async () => {
    const { main, verifySheetExits, SHEET_DRAWN_EXITS } = await builder();
    const outPath = join(dir, 'nozzles.json');
    const folder = join(dir, 'DMS Motor Designs', '98mm');
    mkdirSync(folder, { recursive: true });
    const sheetExits = [{ motor: 'M1000W-L', file: '98mm/M1000W-L.pdf', sha256: createHash('sha256').update('first issue').digest('hex') }];
    const run = () => { errors.length = 0; return main({ tmtReadings: [], argv: [], source: dir, lokiSource: dir, outPath, extract: () => RAW(), lokiSheets: [], sheetExits }); };
    expect(run()).toBe(1);
    expect(errors.join('\n')).toMatch(/is missing: 98mm\/M1000W-L.pdf \(M1000W-L\)/);
    expect(errors[0]).toContain(`${dir}. Check --source or RCS_SCHEMATICS`);
    writeFileSync(join(folder, 'M1000W-L.pdf'), 'revision B');
    expect(run()).toBe(1);
    expect(errors.join('\n')).toMatch(/has changed: 98mm\/M1000W-L.pdf \(M1000W-L\). Read the exit again/);
    writeFileSync(join(folder, 'M1000W-L.pdf'), 'first issue');
    expect(() => verifySheetExits(dir, sheetExits)).not.toThrow();
    expect(existsSync(outPath)).toBe(false);
    expect(SHEET_DRAWN_EXITS.map(e => e.motor).sort()).toEqual(['G125T-14A', 'G72DM-14A', 'G75M-13A', 'G80T-14A', 'K76WN-P']);
    expect(SHEET_DRAWN_EXITS.every(e => /^[0-9a-f]{64}$/.test(e.sha256))).toBe(true);
  });

  it('accepts unchanged Loki source bytes before checking the sheet readings', async () => {
    const { verifyLokiSources } = await builder();
    const file = 'scan.pdf';
    const bytes = '%PDF synthetic image-only baseline';
    writeFileSync(join(dir, file), bytes);
    expect(() => verifyLokiSources(dir, [{ file }], {
      [file]: createHash('sha256').update(bytes).digest('hex'),
    })).not.toThrow();
  });

  it.each(['missing', 'changed', 'unrecorded', 'unchanged'])('checks the %s Tripoli workbook before extraction', async state => {
    const { main } = await builder();
    const file = 'fixture.xls';
    const bytes = 'original workbook bytes';
    if (state !== 'missing') writeFileSync(join(dir, file), state === 'changed' ? 'replacement' : bytes);
    const tmtHashes = state === 'unrecorded' ? {} : { [file]: createHash('sha256').update(bytes).digest('hex') };
    const stop = new Error('stop before reading RCS drawings');
    const extract = vi.fn(() => { throw stop; });
    const run = () => main({ argv: ['--tmt', dir], source: dir, lokiSource: dir, lokiSheets: [], sheetExits: [],
      tmtReadings: [{ file }], tmtHashes, extract });
    if (state === 'unchanged') {
      expect(run).toThrow(stop);
    } else {
      expect(run()).toBe(1);
      expect(extract).not.toHaveBeenCalled();
      expect(errors.join('\n')).toMatch(/Tripoli transcription source (missing|changed or unrecorded)/);
    }
  });
});

// ------------------------------------------------------------ the command line

/**
 * The entry-point guard, the way the header says to run the builder. Every
 * test above imports the module, so a guard that never fired would pass them
 * all while `node build-nozzle-db.mjs --report` exited 0 having done nothing
 * (review of AUDIT row 480). Each run points --source at a folder that does
 * not exist, so the builder stops at its first check: no Python, no docs/,
 * nothing written, and CI can run it.
 */
describe('running the builder as a command', () => {
  let dir;
  beforeEach(() => {
    io.block = false;
    dir = mkdtempSync(join(tmpdir(), 'nozzle-db-cli-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    io.block = true;
  });
  const run = (script) => spawnSync(process.execPath, [script, '--source', join(dir, 'no-such-folder')],
    { encoding: 'utf8' });

  it('runs main() when node is given the file', () => {
    const r = run(join(here, 'build-nozzle-db.mjs'));
    expect(r.stderr).toContain(`No RCS document directory at ${join(dir, 'no-such-folder')}.`);
    expect(r.status).toBe(1);
  });

  it('runs main() when node is given the file through a junction or a symlink', () => {
    // Node loads the entry module from its REAL path, so argv[1] and
    // import.meta.url name one file two ways; a guard comparing only the two
    // strings did nothing and exited 0. The link points at a scratch COPY of
    // the builder and its imported helpers, never at the repo, so removing
    // the scratch folder cannot reach the real scripts whichever way rmSync
    // treats a junction.
    const real = join(dir, 'real', 'packages', 'app', 'scripts');
    mkdirSync(real, { recursive: true });
    mkdirSync(join(real, '../src/services'), { recursive: true });
    copyFileSync(join(here, '../src/services/designationText.ts'), join(real, '../src/services/designationText.ts'));
    mkdirSync(join(dir, 'real', 'scripts'));
    copyFileSync(join(here, '../../../scripts/is-main.mjs'), join(dir, 'real', 'scripts', 'is-main.mjs'));
    copyFileSync(join(here, '../../../scripts/machine-profile.mjs'), join(dir, 'real', 'scripts', 'machine-profile.mjs'));
    copyFileSync(join(here, '../../../scripts/reference-docs.mjs'), join(dir, 'real', 'scripts', 'reference-docs.mjs'));
    for (const f of ['build-nozzle-db.mjs', 'nozzle-db-helpers.mjs', 'nozzle-measurement.json', 'atomic-write.mjs']) {
      copyFileSync(join(here, f), join(real, f));
    }
    const link = join(dir, 'link');
    symlinkSync(real, link, 'junction'); // a junction on Windows; the type is ignored elsewhere
    const r = run(join(link, 'build-nozzle-db.mjs'));
    expect(r.stderr).toContain(`No RCS document directory at ${join(dir, 'no-such-folder')}.`);
    expect(r.status).toBe(1);
  });
});
