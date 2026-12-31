import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadNozzleDb, nozzleDbRevision, nozzleForMotorId, nozzleForMountedEx, publishedExitSync, publishedThroatSync, resetNozzleDbCache, subscribeNozzleDb } from './nozzleDb.js';
import { addExMotors, deleteExMotor, exToMotorSpec, parseEng } from './exMotors.js';
import nozzles from '../data/nozzles.json';
import { nozzleData } from './nozzleData.js';
import { MOTOR_DB, MOTOR_DB_DATE, setCatalogueOverlay } from './motorDb.js';

it('J23N r5 live EX entry wins over every mounted snapshot, even when it has no exit', () => {
  const ex = { ...parseEng('G100 18 70 5 0.01 0.025 Home\n0 0\n0.1 100\n1 0\n')[0]!, exitDiameterM: 0.008 };
  const mounted = { spec: exToMotorSpec(ex, 5), label: 'EX', meta: { label: 'EX', exMotorId: ex.motorId }, ignition: { event: 'launch' as const, delay: 0 } };
  addExMotors([{ ...ex, exitDiameterM: 0.009 }]);
  expect(nozzleForMountedEx(ex.motorId, [mounted])?.exitDiameterM).toBe(0.009);
  addExMotors([{ ...ex, exitDiameterM: undefined }]);
  expect(nozzleForMountedEx(ex.motorId, [mounted])).toBeNull();
  deleteExMotor(ex.motorId);
  expect(nozzleForMountedEx(ex.motorId, [mounted])).toMatchObject({ exitDiameterM: ex.exitDiameterM, fromImportedFile: true });
  expect(nozzleForMountedEx(ex.motorId, [])).toBeNull();
});

it.each([NaN, Infinity, -0.01, 0, 0.001, 10])('J23N r5 refuses deleted-library mounted EX exit %s', exitDiameterM => {
  const ex = { ...parseEng('G100 18 70 5 0.01 0.025 Invalid\n0 0\n0.1 100\n1 0\n')[0]!, exitDiameterM };
  deleteExMotor(ex.motorId);
  const mounted = { spec: exToMotorSpec(ex, 5), label: 'EX', meta: { label: 'EX', exMotorId: ex.motorId }, ignition: { event: 'launch' as const, delay: 0 } };
  expect(nozzleForMountedEx(ex.motorId, [mounted])).toBeNull();
});

/**
 * Runs against the SHIPPED `src/data/nozzles.json`, the way
 * `preset-density.test.mjs` runs against the shipped presets — the point is to
 * fail the deploy on bad DATA, not only on bad code. Only one machine can
 * rebuild this file (it is derived from a 1,074-file local document set), so it
 * is a committed artifact and nothing else would notice if it regressed.
 */
describe('the published nozzle lookup', () => {
  beforeEach(resetNozzleDbCache);

  it('Dec21:S10a-b1 withholds a published exit when the active casing moves out of tolerance', async () => {
    const row = nozzles.motors.find(m => m.motorId && m.exitDiameterM && m.casingDiameterMm !== undefined
      && MOTOR_DB.some(db => db.motorId === m.motorId))!;
    const before = MOTOR_DB.find(m => m.motorId === row.motorId)!;
    const casingMm = row.casingDiameterMm!;
    await loadNozzleDb();
    const install = (differenceMm: number) => setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: MOTOR_DB_DATE,
      liveCount: MOTOR_DB.length, added: [], changed: [{ motorId: before.motorId, before,
        after: { ...before, diameter: casingMm + differenceMm }, fields: ['diameter'] }], removed: [], rejected: [] });
    try {
      install(1.5);
      expect(publishedExitSync(before.motorId)).toBe(row.exitDiameterM);
      install(1.6);
      expect(publishedExitSync(before.motorId)).toBeNull();
      expect(await nozzleForMotorId(before.motorId)).toBeNull();
    } finally { setCatalogueOverlay(null); }
  });

  it('Dec21:S10a-b1 preserves every shipped motor with a nozzle row', async () => {
    await loadNozzleDb();
    const rows = new Map(nozzles.motors.map(row => [row.motorId, row]));
    const motors = MOTOR_DB.filter(m => rows.has(m.motorId));
    const changed = motors.filter(m => publishedExitSync(m.motorId) !== (rows.get(m.motorId)?.exitDiameterM ?? null));
    expect(motors.length).toBeGreaterThan(0);
    expect(changed.map(m => m.motorId)).toEqual([]);
  });

  it('S10a-b3 checks a case-table exit and throat against the refreshed case family', async () => {
    const row = nozzles.motors.find(m => m.designation === 'J300LR' && m.exitSource === 'loki-case-table')!;
    const before = MOTOR_DB.find(m => m.motorId === row.motorId)!;
    expect(before.caseInfo).toBe('54/1200');
    await loadNozzleDb();
    try {
      for (const [caseInfo, valid] of [['54 - 1200', true], ['54/2000', false], ['', false]] as const) {
        setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: MOTOR_DB_DATE, liveCount: MOTOR_DB.length,
          added: [], changed: [{ motorId: before.motorId, before, after: { ...before, caseInfo }, fields: ['caseInfo'] }],
          removed: [], rejected: [] });
        expect.soft(publishedExitSync(before.motorId)).toBe(valid ? row.exitDiameterM : null);
        expect.soft(publishedThroatSync(before.motorId)).toBe(valid ? row.throatDiameterM : null);
        expect.soft((await nozzleForMotorId(before.motorId))?.exitDiameterM ?? null).toBe(valid ? row.exitDiameterM : null);
      }
    } finally { setCatalogueOverlay(null); }
  });

  it('keeps the exit source for both measured and published catalogue rows', async () => {
    const published = nozzles.motors.find(m => m.motorId && m.exitDiameterM && m.exitSource !== 'measured')!;
    type MotorRow = (typeof nozzles.motors)[number];
    // The measured row has its own shape, absent from the checked-in JSON.
    const measured = { motorId: 'fixture-measured', designation: 'Fixture motor', manufacturer: 'Loki',
      exitSource: 'measured', exitDiameterM: 0.02, exitConfidence: 'high' } as MotorRow;
    const chunk = await nozzleData.load();
    const load = vi.spyOn(nozzleData, 'load').mockResolvedValue({
      ...chunk, default: { ...nozzles, motors: [published, measured] },
    });
    try {
      expect(await nozzleForMotorId(measured.motorId)).toMatchObject({ exitSource: 'measured', exitDiameterM: 0.02 });
      expect(await nozzleForMotorId(published.motorId)).toMatchObject({ exitSource: published.exitSource });
    } finally {
      load.mockRestore();
    }
  });

  it('J23-N distinguishes pending from absent exits and announces readiness', async () => {
    const row = nozzles.motors.find(m => m.motorId && m.exitDiameterM)!;
    expect(publishedExitSync(row.motorId!)).toBeUndefined();
    const before = nozzleDbRevision();
    let changed = 0;
    const unsubscribe = subscribeNozzleDb(() => { changed++; });
    const a = loadNozzleDb();
    expect(loadNozzleDb()).toBe(a);
    expect(await a).toBe('ready');
    expect(nozzleDbRevision()).toBeGreaterThan(before);
    expect(changed).toBeGreaterThan(0);
    expect(publishedExitSync(row.motorId!)).toBeCloseTo(row.exitDiameterM!, 12);
    expect(publishedExitSync('missing-motor')).toBeNull();
    unsubscribe();
  });

  it('finds a motor by its catalogue id and reports where the number came from', async () => {
    // D13W, RMS-18-20, nozzle 01000-1 at 0.188 in = 4.775 mm.
    const e = await nozzleForMotorId('5f4294d20002310000000021');
    expect(e).not.toBeNull();
    expect(e!.designation).toBe('D13-10W');
    expect(e!.exitDiameterM).toBeCloseTo(0.004775, 9);
    expect(e!.nozzlePartNo).toBe('01000-1');
    expect(e!.confidence).toBe('high');
    // Provenance is the whole requirement — a filled field the user cannot
    // trace is worse than an empty one.
    expect(e!.drawings.length).toBeGreaterThan(0);
    expect(e!.drawings[0]).toMatch(/Assembly\.pdf$/);
  });

  it('returns null for a motor with no published drawing', async () => {
    expect(await nozzleForMotorId('not-a-real-motor-id')).toBeNull();
    expect(await nozzleForMotorId(undefined)).toBeNull();
  });

  it('never returns an EX motor — that is the user’s own file, not a catalogue row', async () => {
    expect(await nozzleForMotorId('ex:loki-k627lr')).toBeNull();
  });

  it('carries the alternative-nozzle note on the motors that have two', async () => {
    // Eric's §6(b) ruling: default to the current one, and tell the user the
    // other exists. The DEFAULT is already the current one — picked by the
    // dated revision block on AeroTech's own sheet — so what the app owes is
    // the note.
    const e = await nozzleForMotorId('5f4294d200023100000001e7'); // I115W-M
    expect(e).not.toBeNull();
    expect(e!.note).toMatch(/two nozzles/i);
    expect(e!.note).toMatch(/check which nozzle is in your reload kit/i);
    // And it defaulted to the current one, not the Medusa.
    expect(e!.exitDiameterM).toBeCloseTo(0.011125, 9);
  });

  it('fills the motors whose drawing is filed under another name, or in another folder', async () => {
    // Board Tier 1 row 13 (2026-10-01). All three loaded with a blank nozzle field:
    // H219T's DMS sheet is filed as H218T-14A.pdf, J1265T is AeroTech's J1265ST-14A,
    // and L1365M's nozzle is named only in its reload kit's instruction sheet.
    for (const [motorId, designation, partNo, exitIn] of [
      ['5f4294d2000231000000044e', 'H219T', '01500-5', 0.438],
      ['63bb65281d26f30004b4b07b', 'J1265T', '01670-7', 1.25],
      ['5f4294d200023100000003fc', 'L1365M', '01770', 1.875],
    ] as const) {
      const e = await nozzleForMotorId(motorId);
      expect(e, designation).not.toBeNull();
      expect(e!.nozzlePartNo, designation).toBe(partNo);
      expect(e!.exitDiameterM, designation).toBeCloseTo(exitIn * 0.0254, 6);
      expect(e!.confidence, designation).toBe('high');
      expect(e!.drawings.length, designation).toBeGreaterThan(0);
    }
  });

  it('fills the I40N-P from part 01600’s published exit', async () => {
    // RCS's store page for 01600 states "0.289" diameter exit" (read 2026-10-01); the
    // file said the part had none, so the I40N-P loaded with a blank field.
    const e = await nozzleForMotorId('616e6152763045000425980a'); // I40N-P
    expect(e).not.toBeNull();
    expect(e!.nozzlePartNo).toBe('01600');
    expect(e!.exitDiameterM).toBeCloseTo(0.289 * 0.0254, 6);
    expect(e!.confidence).toBe('high');
  });

  it('ships the database’s own provenance', () => {
    // Read off the file itself: the accessor that carried it (nozzleDbMeta)
    // had no production caller and went (audit 2026-09-22, Dead code row 575).
    const { source, generated } = nozzles as unknown as { source: string; generated: string };
    expect(source).toMatch(/AeroTech/);
    expect(generated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('the shipped nozzle data itself', () => {
  const { motors, counts, coverage } = nozzles as unknown as {
    // `motorId` is optional because the data says so: some rows match no catalogue motor.
    motors: { motorId?: string; manufacturer: string; exitDiameterM?: number; exitConfidence?: string }[];
    counts: {
      motorsWithExit: number;
      motorsLoadableWithExit: number;
      aerotechMatchedInProduction: number;
      lokiMatchedInProduction: number;
    };
    coverage: {
      byManufacturer: Record<string, {
        byCasingDiameterMm: Record<string, { inProduction: number; withNozzleRow: number; withExitDiameter: number }>;
      }>;
    };
  };

  it('never ships an exit diameter that is not a usable length', async () => {
    // The screen that matters: a zero, negative, NaN or absurd exit would be
    // filled into a user's design automatically and silently change apogee.
    for (const m of motors) {
      if (m.exitDiameterM === undefined) continue;
      expect(Number.isFinite(m.exitDiameterM), m.motorId).toBe(true);
      expect(m.exitDiameterM, m.motorId).toBeGreaterThan(0);
      // 98 mm is the largest case AeroTech publish; an exit wider than the
      // casing means the part number resolved to the wrong drawing.
      expect(m.exitDiameterM, m.motorId).toBeLessThan(0.098);
    }
  });

  it('has no duplicate motor ids, so a lookup cannot be ambiguous', () => {
    // ROWS WITHOUT AN ID ARE NOT DUPLICATES OF EACH OTHER (2026-09-13). This
    // read `new Set(motors.map(m => m.motorId)).size === motors.length`, and
    // every row that matched NO catalogue motor carries `motorId: undefined` —
    // so a Set collapsed all of them into one entry and the count came up
    // short. It passed for two months because there was exactly ONE such row
    // (AeroTech I59N-P, which has a drawing and no catalogue entry); adding the
    // DMS drawings took it to ten and the test failed with "expected 288 to be
    // 297", which says nothing at all about duplicate ids.
    //
    // What the check is FOR is the lookup: `nozzleForMotorId` keys a Map by
    // motorId, so two rows sharing one id would make the answer depend on
    // insertion order. Only rows that HAVE an id can do that.
    const ids = motors.map((m) => m.motorId).filter((id): id is string => typeof id === 'string');
    const seen = new Map<string, number>();
    for (const id of ids) seen.set(id, (seen.get(id) ?? 0) + 1);
    const dupes = [...seen.entries()].filter(([, n]) => n > 1).map(([id]) => id);
    expect(dupes, `these motorIds appear on more than one row: ${dupes.join(', ')}`).toEqual([]);
    // And the check is not vacuous: most rows do carry an id.
    expect(ids.length).toBeGreaterThan(motors.length / 2);
  });

  it('still covers the count the record claims', async () => {
    // AGAINST THE FILE'S OWN COUNT, not against a number typed here
    // (2026-09-13). This read `toBe(191)` — the figure on the day it was
    // written — so the first legitimate regeneration broke it: adding Loki's
    // 55 motors took it to 246 and the failure said nothing about whether the
    // data was right, only that it had changed. `counts.motorsWithExit` is
    // computed by the builder from the rows it just wrote, so comparing the
    // two catches the thing a pin cannot: a file whose summary and whose rows
    // disagree, which is what a half-finished hand edit looks like.
    const withExit = motors.filter((m) => typeof m.exitDiameterM === 'number' && m.exitDiameterM > 0);
    expect(withExit.length).toBe(counts.motorsWithExit);
    // And it is not vacuous: the database has to be substantial, or an empty
    // file would agree with its own empty summary.
    expect(withExit.length).toBeGreaterThan(200);
    // A row at confidence "none" has no usable exit and must never reach a
    // caller — filling the field with nothing is the one outcome worse than
    // leaving it blank.
    for (const m of motors) {
      if (m.exitConfidence === 'none') {
        expect(await nozzleForMotorId(m.motorId)).toBeNull();
      }
    }
  });

  it('counts the motors you can load and get a figure for exactly as the lookup serves them', async () => {
    // THE COUNT v0.133 SAID "CANNOT DRIFT AGAIN" (board Tier 1 row 17). The builder
    // writes `counts.motorsLoadableWithExit` - a row a user can reach needs BOTH a
    // catalogue id and an exit - and until this test nothing read it back: the only
    // two places it appeared were the line that writes it and the value it wrote,
    // while the guide typed the same figure by hand. It is held here to the rows the
    // way `motorsWithExit` is held above, and through the app's own lookup rather
    // than a second filter, so it counts what a user actually gets.
    const served = new Set<string>();
    for (const m of motors) {
      if (m.motorId && (await nozzleForMotorId(m.motorId))) served.add(m.motorId);
    }
    expect(served.size).toBe(counts.motorsLoadableWithExit);
    // Rows are not motors: a row with no catalogue id can carry an exit a user can
    // never load, so this figure must stay below the all-rows one.
    expect(counts.motorsLoadableWithExit).toBeLessThan(counts.motorsWithExit);
  });

  it('states coverage that agrees with its own summary counts', () => {
    // `coverage` (per maker, per casing) and `counts` are two summaries of one build
    // against one catalogue, so they cannot legitimately disagree. In-production rows
    // with an exit are a subset of the loadable ones, which also counts the
    // out-of-production motors a user can still load (three today).
    const sum = (maker: string, key: 'withNozzleRow' | 'withExitDiameter') =>
      Object.values(coverage.byManufacturer[maker]!.byCasingDiameterMm).reduce((s, e) => s + e[key], 0);
    expect(sum('AeroTech', 'withNozzleRow')).toBe(counts.aerotechMatchedInProduction);
    expect(sum('Loki', 'withNozzleRow')).toBe(counts.lokiMatchedInProduction);
    const totalExits = Object.keys(coverage.byManufacturer).reduce((total, maker) => total + sum(maker, 'withExitDiameter'), 0);
    expect(totalExits).toBeLessThanOrEqual(counts.motorsLoadableWithExit);
  });
});

it.each([
  ['5f4294d20002310000000076', 'AeroTech', 29, .330, .169],
  ['5f4294d200023100000000c0', 'Cesaroni', 38, .743, .323],
  ['5f4294d2000231000000009f', 'RATT', 29, .550, .265],
])('looks up the shipped Tripoli row %s', async (motorId, maker, diameter, exit, throat) => {
  const retired = { ...MOTOR_DB[0]!, motorId, diameter, availability: 'OOP' };
  const entry = await nozzleForMotorId(motorId, [retired]);
  expect(entry).toMatchObject({ manufacturer: maker, exitSource: 'tripoli-sheet', confidence: 'medium',
    exitFrom: expect.stringMatching(/Tripoli Motor Testing.*Sue McMurray/) });
  expect(entry?.exitDiameterM).toBeCloseTo(exit * .0254, 6);
  expect(entry).not.toHaveProperty('nozzlePartNo');
  expect(publishedThroatSync(motorId, [retired])).toBeCloseTo(throat * .0254, 6);
});

it('row 203 has the throat of a motor whose exit is not published, and none for an imported or unknown one', async () => {
  resetNozzleDbCache();
  expect(publishedThroatSync('5f4294d200023100000002f2')).toBeUndefined();
  expect(await loadNozzleDb()).toBe('ready');
  expect(publishedThroatSync('5f4294d200023100000002f2')).toBeCloseTo(0.0254, 9); // Loki N3800-LW
  expect(publishedExitSync('5f4294d200023100000002f2')).toBeNull();
  expect(publishedThroatSync('ex:own')).toBeNull();
  expect(publishedThroatSync('nothing')).toBeNull();
});
