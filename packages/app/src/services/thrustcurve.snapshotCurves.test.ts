// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PREFERRED_CURVE_FILES, QUARANTINED_CURVE_FILES, curveQuarantineVersion, isPreferredFlightCurve, withholdsPublishedCurve } from './curveCuration.mjs';
import type { TcMotor } from './thrustcurve.js';
import type { CatalogueOverlay, MotorDbEntry } from './motorDb.js';
import { CATALOGUE_BASE, CURATED_CHECK_SINCE } from './catalogueClient.js';
import { catalogueFetch, daysAfter, manifestOf, publication, type Publication } from './catalogueFixture.testSupport.js';

/**
 * Curves for motors the app shipped no curve for (row 110 ruling 3, D.7): the
 * curated snapshot's curves file, read on first use for an ADDED motor and
 * for a SHIPPED motor the bundle has no curve for — never for a shipped motor
 * the bundle has, whose curve is never replaced. Motors are picked from the
 * shipped data at run time; shas are computed here.
 */

type Client = typeof import('./thrustcurve.js');
let tc: Client;
let db: typeof import('./motorDb.js');
let bundle: Record<string, unknown[]>;
let curveless: MotorDbEntry;
let bundled: MotorDbEntry;
let addedMotor: MotorDbEntry;
let tcRequests: string[];
let catalogueRequests: string[];
const NO_CURVE_KEY = 'online-openrocket.no-curve.v3';
const file = (peak: number, over: Record<string, unknown> = {}) => ({
  simfileId: `sf-${peak}`, source: 'cert', format: 'RASP',
  samples: [[0, 0], [0.1, peak], [0.5, peak / 2], [1, 0]], masses: { totalWeightG: 30, propWeightG: 12 }, ...over,
});

beforeEach(async () => {
  vi.resetModules();
  localStorage.clear();
  tc = await import('./thrustcurve.js');
  db = await import('./motorDb.js');
  const { default: b } = await import('../data/motorCurves.json');
  bundle = b.curves as unknown as Record<string, unknown[]>;
  curveless = db.MOTOR_DB.find((m) => !Object.hasOwn(bundle, m.motorId))!;
  let withCurve: MotorDbEntry | undefined;
  for (const row of db.MOTOR_DB) {
    if (tc.pickSampleFile(await tc.bundledFiles(row.motorId), row)) {
      withCurve = row;
      break;
    }
  }
  expect(curveless, 'a shipped motor with no bundled curve').toBeDefined();
  expect(withCurve, 'a shipped motor with a usable bundled curve').toBeDefined();
  bundled = withCurve!;
  addedMotor = { ...bundled, motorId: 'snapshot-added', designation: 'C7', commonName: 'C7' };
  await tc.bundledSimFiles('warm');
  tcRequests = [];
  catalogueRequests = [];
});
afterEach(() => {
  vi.unstubAllGlobals(); vi.restoreAllMocks();
  vi.doUnmock('../data/motorCurves.json'); vi.doUnmock('./curveCuration.mjs');
  localStorage.clear();
});

/** A snapshot whose curves file holds `curves`, installed as the active overlay; fetch serves it, and refuses thrustcurve.org with `tcAnswer`. */
async function install(curves: Record<string, unknown[]>, opts: {
  added?: MotorDbEntry[]; changed?: CatalogueOverlay['changed']; fetchedAt?: string; curvesDoc?: unknown;
  curvesAnswer?: () => Response | Promise<Response>; tcAnswer?: () => Response | Promise<Response>; generated?: string; revision?: number;
} = {}): Promise<{ pub: Publication; overlay: CatalogueOverlay }> {
  const generated = opts.generated ?? daysAfter(db.MOTOR_DB_DATE, 2);
  const pub = await publication(`${generated}.${opts.revision ?? 2}`, db.MOTOR_DB, curves, opts.curvesDoc !== undefined ? { curvesDoc: opts.curvesDoc } : {});
  const serve = catalogueFetch(manifestOf(pub), [pub], opts.curvesAnswer ? { [pub.entry.curves.path]: opts.curvesAnswer } : {});
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(CATALOGUE_BASE)) { catalogueRequests.push(url); return serve(input, init); }
    tcRequests.push(url);
    return opts.tcAnswer ? opts.tcAnswer() : new Response(JSON.stringify({ results: [] }));
  }));
  const overlay: CatalogueOverlay = {
    baseGenerated: db.MOTOR_DB_DATE, fetchedAt: opts.fetchedAt ?? new Date().toISOString(), liveCount: db.MOTOR_DB.length,
    added: opts.added ?? [], changed: opts.changed ?? [], removed: [], rejected: [],
    snapshot: { id: pub.id, generated, motorsSha256: pub.entry.motors.sha256,
      curves: { path: pub.entry.curves.path, bytes: pub.entry.curves.bytes, sha256: pub.entry.curves.sha256 } },
  };
  db.setCatalogueOverlay(overlay);
  return { pub, overlay };
}
const legacy = (fetchedAt: string, added: MotorDbEntry[] = []) => db.setCatalogueOverlay({
  baseGenerated: db.MOTOR_DB_DATE, fetchedAt, liveCount: 0, added, changed: [], removed: [], rejected: [] });
const miss = (p: Promise<unknown>): Promise<Error> => p.then(() => { throw new Error('expected rejection'); }, (e: unknown) => e as Error);
const thrusts = async (m: TcMotor, opts?: Parameters<Client['fetchMotorSpec']>[3]) => (await tc.fetchMotorSpec(m, 5, undefined, opts)).thrusts;
/** E: the failure for a curves file that could not be read — never "none exists". */
const unreadable = (err: Error): boolean => !(err instanceof tc.NoPublishedCurveError)
  && /^The curated catalogue's curves file, the only source of a curve for .+, could not be read\./.test(err.message);

async function installPreferredSnapshot() {
  const { motorId, simfileId } = PREFERRED_CURVE_FILES.find(f => isPreferredFlightCurve(f.motorId, f.simfileId))!;
  const motor: MotorDbEntry = { motorId, designation: 'CuratedFixture', commonName: 'CuratedFixture', manufacturerAbbrev: 'Fixture',
    diameter: 18, length: 70, type: 'SU', impulseClass: 'C', availability: 'regular', delays: '5',
    avgThrustN: 20, totImpulseNs: 0, burnTimeS: 1, totalWeightG: 30, propWeightG: 12 };
  const digest = 'c'.repeat(32);
  const correctedDigest = 'd'.repeat(32);
  const curated = file(35, { simfileId, source: 'user', digests: [digest, correctedDigest] });
  const alias = file(40, { digests: [digest], masses: { totalWeightG: 40, propWeightG: 15 } });
  vi.resetModules();
  vi.doMock('../data/motorCurves.json', () => ({ default: { complete: true, curves: {} } }));
  tc = await import('./thrustcurve.js');
  db = await import('./motorDb.js');
  const { pub } = await install({ [motorId]: [alias, curated] }, { added: [motor] });
  return { motor, digest, correctedDigest, curated, alias, source: pub.entry.curves.sha256 };
}

const snapshotSamples = (f: ReturnType<typeof file>) => f.samples.map(([time, thrust]) => ({ time, thrust }));
const snapshotCacheKey = (motor: TcMotor, sha: string) => `tc:samples:v8:${encodeURIComponent(motor.motorId)}:${sha}`;
const downloadResponse = (motor: TcMotor, ...files: ReturnType<typeof file>[]) => new Response(JSON.stringify({
  results: files.map(f => ({ ...f, motorId: motor.motorId, samples: snapshotSamples(f) })),
}));

it('flies a preferred snapshot file by ID, without a preferred flag', async () => {
  const { motor, curated } = await installPreferredSnapshot();
  expect(await tc.curveFiles(motor)).toMatchObject({ origin: 'snapshot', usual: { simfileId: curated.simfileId },
    flown: { simfileId: curated.simfileId } });
  expect(tcRequests).toEqual([]);
});

it.each(['cold', 'warm'])('ranks digest aliases as before with a %s snapshot cache', async cache => {
  const { motor, digest, curated, alias, source } = await installPreferredSnapshot();
  if (cache === 'warm') await tc.curveFiles(motor);
  const key = snapshotCacheKey(motor, source);
  const before = localStorage.getItem(key);
  if (cache === 'cold') expect(before).toBeNull();
  else expect(before).not.toBeNull();
  expect(await tc.curveFiles(motor, { digest })).toMatchObject({ origin: 'snapshot',
    usual: { simfileId: curated.simfileId }, flown: { simfileId: alias.simfileId }, digest: { named: 'flown' } });
  expect(localStorage.getItem(key)).toBe(before);
  expect(tcRequests).toEqual([]);
});

it('caches the usual correction and filtered digests on a cold snapshot digest read', async () => {
  const { motor, digest, correctedDigest, curated, source } = await installPreferredSnapshot();
  const key = snapshotCacheKey(motor, source);
  expect(localStorage.getItem(key)).toBeNull();
  expect(await tc.curveFiles(motor, { digest: correctedDigest })).toMatchObject({ origin: 'snapshot',
    usual: { simfileId: curated.simfileId }, flown: { simfileId: curated.simfileId }, digest: { named: 'flown' } });
  const stored = localStorage.getItem(key);
  expect(stored).not.toBeNull();
  expect(JSON.parse(stored!)).toEqual({
    samples: snapshotSamples(curated), masses: curated.masses, curveEvidence: 2, t: expect.any(Number),
    origin: 'snapshot', source, digests: [correctedDigest], motorDigests: [digest, correctedDigest],
    motorDigestsSource: 'v4:' + source,
    fileInfo: { simfileId: curated.simfileId, source: curated.source, format: curated.format },
  });
  expect(tcRequests).toEqual([]);
});

describe('v0.236 cache parity for motors whose usual pick was unchanged', () => {
  const digest = 'b'.repeat(32);
  const alternateDigest = 'c'.repeat(32);
  const usual = file(40, { digests: [digest] });
  const alternative = file(35, { source: 'user', digests: [alternateDigest] });

  it('keeps a matching cached digest across a snapshot switch while refreshing a plain load', async () => {
    const motor = { ...addedMotor, totImpulseNs: 0, burnTimeS: 1 };
    const { pub } = await install({ [motor.motorId]: [usual, alternative] }, { added: [motor] });
    const key = snapshotCacheKey(motor, pub.entry.curves.sha256);
    expect(await tc.curveFiles(motor, { digest: alternateDigest })).toMatchObject({ origin: 'snapshot',
      flown: { simfileId: alternative.simfileId }, usual: { simfileId: usual.simfileId }, digest: { named: 'flown' } });
    expect(Object.keys(localStorage).filter(k => k.startsWith(key))).toEqual([]);
    expect(await tc.curveFiles(motor)).toMatchObject({ origin: 'snapshot', flown: { simfileId: usual.simfileId } });
    const original = localStorage.getItem(key)!;
    expect(JSON.parse(original)).toEqual({
      samples: snapshotSamples(usual), masses: usual.masses, curveEvidence: 2, t: expect.any(Number),
      origin: 'snapshot', source: pub.entry.curves.sha256, digests: [digest], motorDigests: [digest, alternateDigest],
      motorDigestsSource: 'v4:' + pub.entry.curves.sha256,
      fileInfo: { simfileId: usual.simfileId, source: usual.source, format: usual.format },
    });
    expect(Object.keys(localStorage).filter(k => k.startsWith(key))).toEqual([key]);

    const next = file(41, { digests: [digest] });
    const { pub: newer } = await install({ [motor.motorId]: [next] }, { added: [motor], revision: 3 });
    for (const label of [digest, 'non-desktop-digest']) {
      const read = await tc.curveFiles(motor, { digest: label });
      expect(read).toMatchObject({ origin: 'cache', flown: { samples: snapshotSamples(usual) },
        cachedFileInfo: { simfileId: usual.simfileId, source: usual.source, format: usual.format },
        digest: { named: label === digest ? 'flown' : 'absent' } });
      expect(read.cacheFallback).toBeUndefined();
    }
    expect(localStorage.getItem(key)).toBe(original);
    expect(catalogueRequests).toHaveLength(1);
    expect(await tc.curveFiles(motor)).toMatchObject({ origin: 'snapshot', flown: { simfileId: next.simfileId } });
    expect(JSON.parse(localStorage.getItem(snapshotCacheKey(motor, newer.entry.curves.sha256))!)).toMatchObject({ samples: snapshotSamples(next) });
    expect(localStorage.getItem(key)).toBe(original);
    expect(catalogueRequests).toHaveLength(2);
    expect(tcRequests).toEqual([]);
  });

  it.each([false, true])('uses a verified older entry with no active snapshot (offline: %s)', async offline => {
    const motor = { ...addedMotor, totImpulseNs: 0, burnTimeS: 1 };
    const { pub } = await install({ [motor.motorId]: [usual] }, { added: [motor] });
    const key = snapshotCacheKey(motor, pub.entry.curves.sha256);
    await tc.curveFiles(motor);
    const original = localStorage.getItem(key);
    legacy(daysAfter(db.MOTOR_DB_DATE, 3), [motor]);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(!offline);
    for (const saved of [undefined, digest]) {
      const read = await tc.curveFiles(motor, { digest: saved });
      expect(read).toMatchObject({ origin: 'cache', cachedFrom: 'snapshot', flown: { samples: snapshotSamples(usual) } });
      expect(read.digest?.named).toBe(saved ? 'flown' : undefined);
      expect(read.cacheFallback).toBeUndefined();
    }
    expect(localStorage.getItem(key)).toBe(original);
    expect(catalogueRequests).toHaveLength(1);
    expect(tcRequests).toEqual([]);
  });

  it.each([false, true])('preserves the failed-bundle and cacheOnly order (offline: %s)', async offline => {
    const motor = db.MOTOR_DB.find(m => !PREFERRED_CURVE_FILES.some(f => f.motorId === m.motorId)
      && !QUARANTINED_CURVE_FILES.some(f => f.motorId === m.motorId))!;
    const key = 'tc:samples:v8:' + motor.motorId;
    vi.resetModules();
    vi.doMock('../data/motorCurves.json', () => { throw new Error('chunk failed'); });
    tc = await import('./thrustcurve.js');
    db = await import('./motorDb.js');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(!offline);
    const older = await install({});
    const active = await install({ [motor.motorId]: [file(41)] }, { revision: 3 });
    const record = (source: string) => JSON.stringify({ samples: snapshotSamples(usual), masses: usual.masses,
      origin: 'snapshot', source, curveEvidence: 2, digests: [digest], motorDigests: [digest], motorDigestsSource: 'v4:' + source });
    const original = record(older.pub.entry.curves.sha256);
    localStorage.setItem(key, original);
    expect(await tc.curveFiles(motor)).toMatchObject({ origin: 'cache', cacheFallback: 'failed',
      flown: { samples: snapshotSamples(usual) } });
    const saved = await tc.curveFiles(motor, { digest });
    expect(saved).toMatchObject({ origin: 'cache', digest: { named: 'flown' } });
    expect(saved.cacheFallback).toBeUndefined();
    expect(localStorage.getItem(key)).toBe(original);
    const current = record(active.pub.entry.curves.sha256);
    localStorage.setItem(key, current);
    for (const saved of [digest, alternateDigest, undefined]) {
      const read = await tc.curveFiles(motor, { cacheOnly: true, digest: saved });
      expect(read).toMatchObject({ origin: 'cache', cacheFallback: offline ? 'offline' : 'failed',
        flown: { samples: snapshotSamples(usual) } });
      expect(read.digest?.named).toBe(saved ? 'unknown' : undefined);
    }
    expect(localStorage.getItem(key)).toBe(current);
    expect(catalogueRequests).toEqual([]);
    expect(tcRequests).toEqual([]);
  });
});

describe('quarantined curve files', () => {
  it('says "withheld" only while ThrustCurve still lists the file', () => {
    const entry = QUARANTINED_CURVE_FILES[0]!;
    expect(withholdsPublishedCurve(entry.motorId, [{ ...entry, removedOn: undefined }])).toBe(true);
    expect(withholdsPublishedCurve(entry.motorId, [entry])).toBe(false);
    expect(withholdsPublishedCurve('other', [{ ...entry, removedOn: undefined }])).toBe(false);
    // The wrong curve itself stays out, whoever still holds a copy.
    expect(curveQuarantineVersion(entry.motorId)).toBe(entry.simfileId);
  });

  const { motorId, simfileId } = QUARANTINED_CURVE_FILES[0]!;
  const digest = 'b'.repeat(32);
  const validDigest = 'c'.repeat(32);
  const bad = file(91, { simfileId, digests: [digest] });
  const good = file(40, { digests: [validDigest] });
  const ratt = () => db.MOTOR_DB.find(m => m.motorId === motorId)!;

  it('keeps the withheld file and its digest out of an old app bundle', async () => {
    vi.resetModules();
    const old = { curves: { [motorId]: [bad] }, complete: true, catalogueGenerated: db.MOTOR_DB_DATE };
    vi.doMock('../data/motorCurves.json', () => ({ default: old }));
    tc = await import('./thrustcurve.js');
    expect(await tc.bundledDigestOwners(digest)).toEqual([]);
    await expect(tc.bundledOnlyFetchSpec(ratt(), 5, digest)).rejects.toThrow(/not among the curves bundled/);
    expect(await tc.knownNoPublishedCurve(motorId)).toBe(true);
  });

  it('accepts optional snapshot curve metadata and screens malformed values', async () => {
    const valid = file(40, { simfileId: '5f4294d20002e90000000001', fileCreated: '2020-08-23', preferred: true,
      digests: [validDigest] });
    const malformed = file(90, { preferred: false, digests: [digest] });
    await install({ [motorId]: [valid, malformed] });
    const read = await tc.curveFiles(ratt(), { digest });
    expect(read.flown.simfileId).toBe(valid.simfileId);
    expect(read.digest?.named).toBe('unusable');
  });

  it('reports a quarantined sole file in an older snapshot', async () => {
    await install({ [motorId]: [bad] });
    await expect(tc.fetchMotorSpec(ratt(), 5)).rejects.toThrow('No sample data available for K600TR-P');
    expect(tcRequests).toEqual([]);
  });

  it('Dec21:S1e-b1 refuses a curated record whose ID cannot be checked against the quarantine', async () => {
    await install({ [motorId]: [file(91, { simfileId: ' ' })] });
    const error = await tc.curveFiles(ratt()).catch((err: unknown) => err);
    expect(tcRequests).toEqual([]);
    expect((error as Error).message).toMatch(/unusable thrust curve records/);
  });

  it('rules out a quarantined snapshot digest and loads a usable replacement', async () => {
    await install({ [motorId]: [bad, good] });
    const read = await tc.curveFiles(ratt(), { digest });
    expect(read.digest?.named).toBe('absent');
    expect(read.flown.simfileId).toBe(good.simfileId);
    const cached = await tc.curveFiles(ratt(), { cacheOnly: true, digest: validDigest });
    expect(cached.origin).toBe('cache');
  });

  it('drops a legacy cache entry before following a saved digest or a cache-only request', async () => {
    const key = `tc:samples:v8:${motorId}`;
    const entry = JSON.stringify({ samples: bad.samples.map(([time, thrust]) => ({ time, thrust })),
      curveEvidence: 2, origin: 'snapshot', digests: [digest] });
    localStorage.setItem(key, entry);
    await expect(tc.curveFiles(ratt(), { cacheOnly: true })).rejects.toThrow(/No cached thrust curve/);
    expect(localStorage.getItem(key)).toBeNull();
    localStorage.setItem(key, entry);
    await expect(tc.curveFiles(ratt(), { digest })).rejects.toThrow('No sample data available for K600TR-P');
  });

  it('Dec21:S1e-b1 refuses an ID-less cache entry with the current quarantine stamp', async () => {
    const key = `tc:samples:v8:${motorId}`;
    localStorage.setItem(key, JSON.stringify({ samples: snapshotSamples(bad), origin: 'download',
      curveEvidence: 2, downloadIdentityChecked: true, digests: [digest],
      quarantineVersion: curveQuarantineVersion(motorId), fileInfo: { source: 'cert', format: 'RASP' } }));
    await expect(tc.curveFiles(ratt(), { cacheOnly: true, digest })).rejects.toThrow(/No cached thrust curve/);
    expect(localStorage.getItem(key)).toBeNull();
    expect(tcRequests).toEqual([]);
  });

  it('drops a quarantined live file before considering its digest', async () => {
    vi.resetModules();
    vi.doMock('../data/motorCurves.json', () => { throw new Error('chunk failed'); });
    tc = await import('./thrustcurve.js');
    const live = (file: typeof bad) => ({ ...file, motorId, samples: file.samples.map(([time, thrust]) => ({ time, thrust })) });
    const answer = (results: unknown[]) => new Response(JSON.stringify({ results }));
    const fetcher = vi.fn().mockImplementationOnce(() => answer([live(bad)]))
      .mockImplementationOnce(() => answer([live(bad), live(good)]));
    vi.stubGlobal('fetch', fetcher);
    await expect(tc.curveFiles(ratt(), { digest })).rejects.toThrow(/another motor's data/);
    expect((await tc.curveFiles(ratt(), { digest })).flown.simfileId).toBe(good.simfileId);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe('an added motor', () => {
  describe('Dec21:S1e-1 publication pick table', () => {
    const digest = 'd'.repeat(32);
    const different = 'e'.repeat(32);
    const liveFile = file(33, { digests: [digest] });
    async function reload(overlay: CatalogueOverlay | null) {
      vi.resetModules();
      tc = await import('./thrustcurve.js');
      db = await import('./motorDb.js');
      db.setCatalogueOverlay(overlay);
    }

    it('rows 2 and 7: a direct download after a complete empty read survives repeat, reload and reconnect', async () => {
      const start = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
      const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
      const { overlay } = await install({}, { added: [addedMotor], tcAnswer: () => downloadResponse(addedMotor, liveFile) });
      const first = await tc.curveFiles(addedMotor);
      const later = [await tc.curveFiles(addedMotor)];
      clock.mockReturnValue(start + 11 * 60_000);
      later.push(await tc.curveFiles(addedMotor, { digest: different }));
      clock.mockReturnValue(start + 24 * 60 * 60_000);
      await reload(overlay);
      online.mockReturnValue(false);
      later.push(await tc.curveFiles(addedMotor));
      online.mockReturnValue(true);
      later.push(await tc.curveFiles(addedMotor));
      expect(tcRequests).toHaveLength(1);
      expect(catalogueRequests).toHaveLength(1);
      expect(first.origin).toBe('download');
      expect(later[1]?.digest?.named).toBe('absent');
      for (const read of later) {
        expect(read.origin).toBe('cache');
        expect(read.cacheFallback).toBeUndefined();
      }
    });

    it.each(['absent', 'present'] as const)('rows 1, 3–5, 7: an hour-long outage, recovery %s, and two reloads', async recovery => {
      const start = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
      const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
      let up = false;
      let reads = 0;
      const { overlay, pub } = await install(recovery === 'present' ? { [addedMotor.motorId]: [file(60)] } : {}, {
        added: [addedMotor], tcAnswer: () => downloadResponse(addedMotor, liveFile),
        curvesAnswer: () => {
          if (!up) return new Response('down', { status: 503 });
          reads++;
          return new Response(pub.curvesBytes as Uint8Array<ArrayBuffer>);
        },
      });
      const first = await tc.curveFiles(addedMotor);
      const named = [];
      for (let i = 0; i < 4; i++) named.push(await tc.curveFiles(addedMotor, { digest }));
      const repeat = await tc.curveFiles(addedMotor);
      clock.mockReturnValue(start + 11 * 60_000);
      const stillDown = await tc.curveFiles(addedMotor);
      offline.mockReturnValue(false);
      const disconnected = await tc.curveFiles(addedMotor);
      offline.mockReturnValue(true);
      clock.mockReturnValue(start + 60 * 60_000);
      up = true;
      const recovered = await tc.curveFiles(addedMotor);
      const reopened = [];
      for (const elapsed of [61 * 60_000, 24 * 60 * 60_000]) {
        clock.mockReturnValue(start + elapsed);
        await reload(overlay);
        reopened.push(await tc.curveFiles(addedMotor, recovery === 'absent' ? { digest: different } : {}));
      }
      expect(tcRequests).toHaveLength(1);
      expect(catalogueRequests).toHaveLength(3);
      expect(reads).toBe(1);
      expect(first.origin).toBe('download');
      for (const read of named) {
        expect(read.digest?.named).toBe('flown');
        expect(read.cacheFallback).toBeUndefined();
      }
      expect([repeat.cacheFallback, stillDown.cacheFallback, disconnected.cacheFallback]).toEqual(['failed', 'failed', 'offline']);
      const expected = recovery === 'present' ? file(60) : liveFile;
      expect(recovered.flown.samples).toEqual(snapshotSamples(expected));
      for (const read of [recovered, ...reopened]) {
        expect(read.flown.samples).toEqual(snapshotSamples(expected));
        expect(read.cacheFallback).toBeUndefined();
      }
      if (recovery === 'absent') expect(reopened.map(read => read.digest?.named)).toEqual(['absent', 'absent']);
    });

    it.each(['snapshot', 'download'] as const)('rows 2 and 4: reads a v0.257 %s entry', async origin => {
      const { pub, overlay } = await install({}, { added: [addedMotor] });
      const sha = pub.entry.curves.sha256;
      localStorage.setItem(`tc:samples:v8:${addedMotor.motorId}`, JSON.stringify({
        samples: snapshotSamples(liveFile), origin, source: sha, curveEvidence: 2, downloadIdentityChecked: true,
        digests: [digest], motorDigests: [digest], motorDigestsSource: (origin === 'snapshot' ? 'v4:' : 'v5:') + sha,
      }));
      const first = await tc.curveFiles(addedMotor, { digest: different });
      await reload(overlay);
      const second = await tc.curveFiles(addedMotor, { digest: different });
      expect(tcRequests).toEqual([]);
      expect(catalogueRequests).toHaveLength(origin === 'snapshot' ? 0 : 1);
      for (const read of [first, second]) {
        expect(read.digest?.named).toBe('absent');
        expect(read.cacheFallback).toBeUndefined();
      }
    });

    it('rows 1, 2 and 6: finds a sibling digest and uses the newest entry without a publication', async () => {
      const a = await install({}, { added: [addedMotor], curvesAnswer: () => new Response('down', { status: 503 }),
        tcAnswer: () => downloadResponse(addedMotor, liveFile) });
      const start = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
      await tc.curveFiles(addedMotor);
      clock.mockReturnValue(start + 1);
      const b = await install({ [addedMotor.motorId]: [file(60, { digests: [different] })] }, { added: [addedMotor], revision: 3 });
      await tc.curveFiles(addedMotor);
      await reload(a.overlay);
      const sibling = await tc.curveFiles(addedMotor, { digest: different });
      await reload(b.overlay);
      const confirmed = await tc.curveFiles(addedMotor);
      db.setCatalogueOverlay(null);
      const withoutPublication = [await tc.curveFiles(addedMotor), await tc.curveFiles(addedMotor)];
      expect(tcRequests).toHaveLength(1);
      expect(catalogueRequests).toHaveLength(2);
      expect(sibling.digest?.named).toBe('flown');
      for (const read of [sibling, confirmed, ...withoutPublication]) {
        expect(read.flown.samples).toEqual(snapshotSamples(file(60)));
        expect(read.cacheFallback).toBeUndefined();
      }
    });

    it('row 6: a newer provisional entry beats an older motor-only entry when the publication goes away', async () => {
      const installed = await install({}, { added: [addedMotor], curvesAnswer: () => new Response('down', { status: 503 }),
        tcAnswer: () => downloadResponse(addedMotor, liveFile) });
      await tc.curveFiles(addedMotor);
      localStorage.setItem(`tc:samples:v8:${addedMotor.motorId}`, JSON.stringify({
        t: 1, samples: snapshotSamples(file(22)), source: installed.pub.entry.curves.sha256,
        origin: 'download', curveEvidence: 2, downloadIdentityChecked: true,
      }));
      await reload(null);
      const reads = [await tc.curveFiles(addedMotor), await tc.curveFiles(addedMotor)];
      expect(tcRequests).toHaveLength(1);
      expect(catalogueRequests).toHaveLength(1);
      for (const read of reads) {
        expect(read.flown.samples).toEqual(snapshotSamples(liveFile));
        expect(read.cacheFallback).toBeUndefined();
      }
    });

    it.each(['curated read', 'direct download', 'same-SHA revision'] as const)('rows 1, 2, 4 and 7: publication changes during %s, then three opens', async when => {
      let start!: () => void;
      let finish!: (reply: Response) => void;
      const started = new Promise<void>(resolve => { start = resolve; });
      const held = new Promise<Response>(resolve => { finish = resolve; });
      const hold = () => { start(); return held; };
      const reading = when === 'curated read';
      const a = await install({}, { added: [addedMotor], curvesAnswer: reading ? hold : undefined, tcAnswer: hold });
      const pending = tc.curveFiles(addedMotor, { digest: different });
      await started;
      const b = await install(when === 'same-SHA revision' ? {} : { unrelated: [file(22)] }, {
        added: [addedMotor], revision: 3, tcAnswer: () => downloadResponse(addedMotor, liveFile),
      });
      finish(reading ? new Response(a.pub.curvesBytes as Uint8Array<ArrayBuffer>) : downloadResponse(addedMotor, liveFile));
      const first = await pending;
      const exact = await tc.curveFiles(addedMotor, { digest });
      const absent = await tc.curveFiles(addedMotor, { digest: different });
      await reload(b.overlay);
      const repeat = await tc.curveFiles(addedMotor, { digest: different });
      expect(tcRequests).toHaveLength(1);
      expect(catalogueRequests).toHaveLength(when === 'same-SHA revision' ? 1 : 2);
      // The same curves file answers for the revision too.
      expect(first.digest?.named).toBe(when === 'same-SHA revision' ? 'absent' : 'unknown');
      expect([exact, absent, repeat].map(read => read.digest?.named)).toEqual(['flown', 'absent', 'absent']);
      for (const read of [exact, absent, repeat]) expect(read.cacheFallback).toBeUndefined();
    });

    it.each(['curated read', 'direct download'] as const)('row 7: an empty reply after a swap during %s asks for a retry', async when => {
      let start!: () => void;
      let finish!: (reply: Response) => void;
      const started = new Promise<void>(resolve => { start = resolve; });
      const held = new Promise<Response>(resolve => { finish = resolve; });
      const hold = () => { start(); return held; };
      const reading = when === 'curated read';
      const { pub } = await install({}, { added: [addedMotor], curvesAnswer: reading ? hold : undefined, tcAnswer: hold });
      const first = miss(tc.curveFiles(addedMotor, { openingDesign: true }));
      await started;
      await install({ [addedMotor.motorId]: [file(60)] }, { added: [addedMotor], revision: 3 });
      finish(reading ? new Response(pub.curvesBytes as Uint8Array<ArrayBuffer>) : new Response(JSON.stringify({ results: [] })));
      const err = await first;
      const receipt = localStorage.getItem(NO_CURVE_KEY);
      const recovered = await tc.curveFiles(addedMotor);
      expect(tcRequests).toHaveLength(1);
      expect(catalogueRequests).toHaveLength(2);
      expect(err.message).toMatch(/catalogue changed.*Open the design again later/);
      const receipts = Object.keys(JSON.parse(receipt!));
      expect(receipts).toHaveLength(1);
      expect(receipts[0]?.endsWith(`|${addedMotor.motorId}`)).toBe(true); // blocks a second download, not the curated file
      expect(recovered.origin).toBe('snapshot');
    });

    it.each(['own', 'elsewhere', 'none'] as const)('row 5: the curated wait is limited to ten seconds only if a curve can fly without a request (stored: %s)', async kept => {
      let start!: () => void;
      let finish!: (reply: Response) => void;
      const started = new Promise<void>(resolve => { start = resolve; });
      const held = new Promise<Response>(resolve => { finish = resolve; });
      const { pub } = await install({ [addedMotor.motorId]: [file(60)] }, {
        added: [addedMotor], curvesAnswer: () => { start(); return held; },
      });
      if (kept !== 'none') {
        localStorage.setItem(`tc:samples:v8:${addedMotor.motorId}`, JSON.stringify({ samples: snapshotSamples(liveFile),
          source: kept === 'own' ? pub.entry.curves.sha256 : 'old', origin: 'download', curveEvidence: 2, downloadIdentityChecked: true }));
      }
      vi.useFakeTimers();
      try {
        let settled: Awaited<ReturnType<Client['curveFiles']>> | undefined;
        const picking = tc.curveFiles(addedMotor).then(read => { settled = read; return read; });
        await started;
        await vi.advanceTimersByTimeAsync(9_999);
        const early = settled;
        await vi.advanceTimersByTimeAsync(1);
        const onDeadline = settled;
        finish(new Response(pub.curvesBytes as Uint8Array<ArrayBuffer>));
        await picking;
        const next = await tc.curveFiles(addedMotor);
        expect(tcRequests).toEqual([]);
        expect(catalogueRequests).toHaveLength(1);
        expect(early).toBeUndefined();
        expect(onDeadline?.cacheFallback).toBe(kept === 'own' ? 'failed' : undefined);
        expect(next.flown.samples).toEqual(snapshotSamples(file(60)));
      } finally {
        vi.useRealTimers();
      }
    });

    it.each(['absent', 'unreachable', 'refused'] as const)('row 7: %s results across repeated empty or failed loads', async kind => {
      const failing = kind === 'unreachable';
      const refused = kind === 'refused';
      await install({}, { added: [addedMotor],
        ...(failing ? { curvesAnswer: () => new Response('down', { status: 503 }) } : {}),
        ...(refused ? { curvesDoc: { complete: false } } : {}),
        tcAnswer: () => failing ? new Response('down', { status: 503 }) : new Response(JSON.stringify({ results: [] })),
      });
      const reads = [];
      for (let i = 0; i < 4; i++) reads.push(await miss(tc.curveFiles(addedMotor)));
      expect(catalogueRequests).toHaveLength(1);
      expect(tcRequests).toHaveLength(1);
      if (refused) {
        for (const err of reads) {
          expect(err.message).toMatch(/did not pass its check.*is not the one its snapshot names.*Reload the page later/);
        }
      } else {
        for (const err of reads) expect(err instanceof tc.NoPublishedCurveError).toBe(!failing);
      }
    });

    it('row 2: the curated file has no say over a motor that is neither added nor shipped', async () => {
      const { overlay } = await install({}, { tcAnswer: () => downloadResponse(addedMotor, liveFile) });
      await tc.curveFiles(addedMotor);
      const confirmed = await tc.curveFiles(addedMotor);
      await reload(overlay);
      const repeat = await tc.curveFiles(addedMotor);
      expect(tcRequests).toHaveLength(1);
      expect(catalogueRequests).toEqual([]);
      expect(confirmed.cacheFallback).toBeUndefined();
      expect(repeat.cacheFallback).toBeUndefined();
    });

    it('row 1: a named curve flies from an older slot too', async () => {
      const start = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
      await install({ [addedMotor.motorId]: [file(40, { digests: [digest] })] }, { added: [addedMotor] });
      await tc.curveFiles(addedMotor);
      clock.mockReturnValue(start + 1);
      await install({ [addedMotor.motorId]: [file(60, { digests: [different] })] }, { added: [addedMotor], revision: 3 });
      await tc.curveFiles(addedMotor);
      const read = await tc.curveFiles(addedMotor, { digest });
      expect(tcRequests).toEqual([]);
      expect(read.flown.samples).toEqual(snapshotSamples(file(40)));
      expect(read.digest?.named).toBe('flown');
      expect(read.cacheFallback).toBeUndefined();
    });

    it.each([false, true])('rows 2, 4 and 7: looks up a digest that names the other file of the motor (curated file down at first: %s)', async outage => {
      const start = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
      let up = !outage;
      const both = [liveFile, file(55, { source: 'user', digests: [different] })];
      const { pub } = await install({}, { added: [addedMotor], tcAnswer: () => downloadResponse(addedMotor, ...both),
        curvesAnswer: () => up ? new Response(pub.curvesBytes as Uint8Array<ArrayBuffer>) : new Response('down', { status: 503 }) });
      const plain = await tc.curveFiles(addedMotor);
      const other = both.find(f => f.simfileId !== plain.flown.simfileId)!;
      const named = other === liveFile ? digest : different;
      const unlisted = 'f'.repeat(32);
      if (outage) {
        expect((await tc.curveFiles(addedMotor, { digest: named })).flown.simfileId).toBe(other.simfileId);
        // thrustcurve.org has already said that it has no such file; the curated one has not been read.
        expect(await tc.curveFiles(addedMotor, { digest: unlisted })).toMatchObject({ cacheFallback: 'failed', digest: { named: 'unknown' } });
        expect(tcRequests).toHaveLength(2);
        up = true;
        clock.mockReturnValue(start + 11 * 60_000);
      }
      const absent = await tc.curveFiles(addedMotor, { digest: unlisted });
      const before = tcRequests.length;
      const found = await tc.curveFiles(addedMotor, { digest: named });
      expect(before).toBe(outage ? 2 : 1);
      expect(tcRequests).toHaveLength(before + 1);
      expect(absent.digest?.named).toBe('absent');
      expect(absent.cacheFallback).toBeUndefined();
      expect(found.flown.simfileId).toBe(other.simfileId);
      expect(found.digest?.named).toBe('flown');
    });

    it.each([false, true])('row 7: replaces a stored curve without verified weights, and lets it stand in when the download fails (%s)', async fails => {
      const { pub } = await install({}, { added: [addedMotor],
        tcAnswer: () => fails ? new Response('down', { status: 503 }) : downloadResponse(addedMotor, liveFile) });
      // As stored before the app recorded where a curve's weights came from.
      localStorage.setItem(`tc:samples:v8:${addedMotor.motorId}`, JSON.stringify({ samples: snapshotSamples(file(22)),
        masses: { totalWeightG: 50, propWeightG: 20 }, source: pub.entry.curves.sha256, origin: 'download' }));
      const spec = await tc.fetchMotorSpec(addedMotor, 5);
      expect(tcRequests).toHaveLength(1);
      expect(Math.max(...spec.thrusts)).toBeCloseTo(fails ? 22 : 33, 9);
      expect(spec.cachedCurveFallback).toBe(fails ? 'failed' : undefined);
      expect(Boolean(spec.cachedCurveUsedCatalogueWeights)).toBe(fails);
    });

    it.each(['read', 'unreadable'] as const)('row 7: a download from an older catalogue is made again once under a newer one (curated file %s)', async state => {
      await install({}, { added: [addedMotor], tcAnswer: () => downloadResponse(addedMotor, file(22)) });
      await tc.curveFiles(addedMotor);
      await install({ unrelated: [file(12)] }, { added: [addedMotor], revision: 3, tcAnswer: () => downloadResponse(addedMotor, liveFile),
        ...(state === 'unreadable' ? { curvesAnswer: () => new Response('down', { status: 503 }) } : {}) });
      const fresh = await tc.curveFiles(addedMotor);
      const repeat = await tc.curveFiles(addedMotor);
      expect(tcRequests).toHaveLength(2);
      expect(fresh.origin).toBe('download');
      for (const read of [fresh, repeat]) expect(read.flown.samples).toEqual(snapshotSamples(liveFile));
      expect(repeat.cacheFallback).toBe(state === 'unreadable' ? 'failed' : undefined);
    });

    it('row 1: a download made beside a confirmed curve is found again by the digest that names it', async () => {
      const { overlay } = await install({ [addedMotor.motorId]: [file(60)] }, { added: [addedMotor] });
      await tc.curveFiles(addedMotor);
      await reload(overlay);
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).startsWith(CATALOGUE_BASE)) return new Response('down', { status: 503 });
        tcRequests.push(String(input));
        return downloadResponse(addedMotor, liveFile);
      }));
      const named = [];
      for (let i = 0; i < 4; i++) named.push(await tc.curveFiles(addedMotor, { digest }));
      const plain = await tc.curveFiles(addedMotor);
      expect(tcRequests).toHaveLength(1);
      for (const read of named) expect(read).toMatchObject({ digest: { named: 'flown' }, flown: { samples: snapshotSamples(liveFile) } });
      expect(plain.flown.samples).toEqual(snapshotSamples(file(60)));
      expect(plain.cacheFallback).toBeUndefined();
    });

    it.each([false, true])('row 2: offline, the caution is only for a motor that the curated file can answer for (added: %s)', async added => {
      const { pub } = await install({}, { added: added ? [addedMotor] : [] });
      localStorage.setItem(`tc:samples:v8:${addedMotor.motorId}`, JSON.stringify({ samples: snapshotSamples(liveFile),
        source: pub.entry.curves.sha256, origin: 'download', curveEvidence: 2, downloadIdentityChecked: true }));
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      const read = await tc.curveFiles(addedMotor);
      expect(read.flown.samples).toEqual(snapshotSamples(liveFile));
      expect(read.cacheFallback).toBe(added ? 'offline' : undefined);
      expect([...tcRequests, ...catalogueRequests]).toEqual([]);
    });

    it('row 7: a curve withdrawn everywhere stands in with a caution', async () => {
      await install({ [addedMotor.motorId]: [file(40)] }, { added: [addedMotor] });
      await tc.curveFiles(addedMotor);
      await install({}, { added: [addedMotor], revision: 3 });
      const reads = [await tc.curveFiles(addedMotor), await tc.curveFiles(addedMotor)];
      expect(tcRequests).toHaveLength(1);
      for (const read of reads) expect(read).toMatchObject({ origin: 'cache', cacheFallback: 'failed', flown: { samples: snapshotSamples(file(40)) } });
    });

    it('rows 2 and 3: a catalogue that comes and goes during the download is not confirmed by it', async () => {
      let start!: () => void;
      let finish!: (reply: Response) => void;
      const started = new Promise<void>(resolve => { start = resolve; });
      const held = new Promise<Response>(resolve => { finish = resolve; });
      const a = await install({}, { added: [addedMotor], tcAnswer: () => { start(); return held; } });
      const pending = tc.curveFiles(addedMotor);
      await started;
      const b = await install({ [addedMotor.motorId]: [file(60)] }, { added: [addedMotor], revision: 3 });
      db.setCatalogueOverlay(a.overlay);
      finish(downloadResponse(addedMotor, liveFile));
      await pending;
      const underA = await tc.curveFiles(addedMotor);
      db.setCatalogueOverlay(b.overlay);
      const underB = await tc.curveFiles(addedMotor);
      expect(tcRequests).toHaveLength(1);
      expect(underA.flown.samples).toEqual(snapshotSamples(liveFile));
      expect(underA.cacheFallback).toBeUndefined();
      expect(underB).toMatchObject({ origin: 'snapshot', flown: { samples: snapshotSamples(file(60)) } });
    });

    it('row 7: a download that ends under a newer catalogue serves a tab on the older one too', async () => {
      let start!: () => void;
      let finish!: (reply: Response) => void;
      const started = new Promise<void>(resolve => { start = resolve; });
      const held = new Promise<Response>(resolve => { finish = resolve; });
      const a = await install({}, { added: [addedMotor], tcAnswer: () => { start(); return held; } });
      const pending = tc.curveFiles(addedMotor);
      await started;
      const b = await install({ unrelated: [file(12)] }, { added: [addedMotor], revision: 3 });
      finish(downloadResponse(addedMotor, liveFile));
      await pending;
      const reads = [];
      for (const overlay of [a.overlay, b.overlay, a.overlay]) { await reload(overlay); reads.push(await tc.curveFiles(addedMotor)); }
      expect(tcRequests).toHaveLength(1);
      for (const read of reads) {
        expect(read.flown.samples).toEqual(snapshotSamples(liveFile));
        expect(read.cacheFallback).toBeUndefined();
      }
    });

    it.each([false, true])('row 7: "no curve" counts for the catalogue that is active when the answer comes (recorded by another tab: %s)', async recorded => {
      let start!: () => void;
      let finish!: (reply: Response) => void;
      const started = new Promise<void>(resolve => { start = resolve; });
      const held = new Promise<Response>(resolve => { finish = resolve; });
      const a = await install({}, { added: [addedMotor], curvesAnswer: () => { start(); return held; } });
      const pending = miss(tc.curveFiles(addedMotor));
      await started;
      const b = await install({ unrelated: [file(12)] }, { added: [addedMotor], revision: 3 });
      const source = `${b.pub.id}:${b.pub.entry.curves.sha256}`;
      if (recorded) localStorage.setItem(NO_CURVE_KEY, JSON.stringify({ [`${source}|${addedMotor.motorId}`]: source }));
      finish(new Response(a.pub.curvesBytes as Uint8Array<ArrayBuffer>));
      const first = await pending;
      const second = await miss(tc.curveFiles(addedMotor));
      expect(tcRequests).toHaveLength(recorded ? 0 : 1);
      expect(first.message).toMatch(/catalogue changed.*Try again later/);
      expect(second).toBeInstanceOf(tc.NoPublishedCurveError);
    });
  });

  it('Dec21:S1e-1 retries the curated file after a download on a host outage', async () => {
    const when = vi.spyOn(Date, 'now');
    const start = Date.now();
    let answer = () => new Response('offline', { status: 503 });
    const { pub } = await install({ [addedMotor.motorId]: [file(40)] }, {
      added: [addedMotor], curvesAnswer: () => answer(), tcAnswer: () => downloadResponse(addedMotor, file(33)),
    });
    expect(Math.max(...await thrusts(addedMotor))).toBeCloseTo(33, 9);
    const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const offlineRead = await tc.curveFiles(addedMotor);
    offline.mockReturnValue(true);
    const cooldownRead = await tc.curveFiles(addedMotor);
    const catalogueDuringCooldown = catalogueRequests.length;
    answer = () => new Response(pub.curvesBytes as Uint8Array<ArrayBuffer>);
    when.mockReturnValue(start + 11 * 60_000);
    const recovered = await tc.curveFiles(addedMotor);
    expect(tcRequests).toHaveLength(1);
    expect(recovered).toMatchObject({ origin: 'snapshot', flown: { simfileId: 'sf-40' } });
    expect(offlineRead).toMatchObject({ origin: 'cache', cacheFallback: 'offline' });
    expect(cooldownRead).toMatchObject({ origin: 'cache', cacheFallback: 'failed' });
    expect(catalogueDuringCooldown).toBe(1);
    expect(catalogueRequests).toHaveLength(2);
  });

  it('Dec21:S1e-b6 keeps a download provisional when the publication changes during a curated read', async () => {
    let started!: () => void;
    let finish!: (response: Response) => void;
    const startedRead = new Promise<void>(resolve => { started = resolve; });
    const response = new Promise<Response>(resolve => { finish = resolve; });
    const { pub } = await install({}, { added: [addedMotor], curvesAnswer: () => { started(); return response; } });
    const pending = tc.curveFiles(addedMotor);
    await startedRead;
    await install({ [addedMotor.motorId]: [file(60)] }, {
      added: [addedMotor], revision: 3, tcAnswer: () => downloadResponse(addedMotor, file(33)),
    });
    finish(new Response(pub.curvesBytes as Uint8Array<ArrayBuffer>));
    expect(await pending).toMatchObject({ origin: 'download', flown: { simfileId: 'sf-33' } });
    const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const offlineRead = await tc.curveFiles(addedMotor);
    offline.mockReturnValue(true);
    const next = await tc.curveFiles(addedMotor);
    expect(tcRequests).toHaveLength(1);
    expect(next).toMatchObject({ origin: 'snapshot', flown: { simfileId: 'sf-60' } });
    expect(offlineRead).toMatchObject({ origin: 'cache', cacheFallback: 'offline' });
    expect(catalogueRequests).toHaveLength(2);
  });

  it('Dec21:S1e-b9 keeps both publications when the older one writes last', async () => {
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    for (let i = 0; i < 299; i++) localStorage.setItem(`tc:samples:v8:seed${i}`, JSON.stringify({ t: start + i + 1 }));
    const { overlay: newer } = await install({ [addedMotor.motorId]: [file(60)] }, { added: [addedMotor], revision: 3 });
    await thrusts(addedMotor);
    clock.mockReturnValue(start + 300);
    await install({ [addedMotor.motorId]: [file(40)] }, { added: [addedMotor] });
    expect(Math.max(...await thrusts(addedMotor))).toBeCloseTo(40, 9);
    db.setCatalogueOverlay(newer);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const spec = await tc.fetchMotorSpec(addedMotor, 5);
    expect(tcRequests).toEqual([]);
    expect(Math.max(...spec.thrusts)).toBeCloseTo(60, 9);
    expect(spec.cachedCurveFallback).toBeUndefined();
    expect(localStorage.length).toBe(241);
  });

  it('Dec21:S1e-b9 keeps a motor-only entry as a fallback even when its source claims the current SHA', async () => {
    const { pub } = await install({ [addedMotor.motorId]: [file(40)] }, { added: [addedMotor] });
    const key = `tc:samples:v8:${addedMotor.motorId}`;
    const original = JSON.stringify({ samples: snapshotSamples(file(33)), source: pub.entry.curves.sha256,
      origin: 'download', curveEvidence: 2, downloadIdentityChecked: true });
    localStorage.setItem(key, original);
    const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const first = await tc.curveFiles(addedMotor);
    offline.mockReturnValue(true);
    const second = await tc.curveFiles(addedMotor);
    expect(tcRequests).toEqual([]);
    expect(first).toMatchObject({ origin: 'cache', cacheFallback: 'offline' });
    expect(second).toMatchObject({ origin: 'snapshot', flown: { simfileId: 'sf-40' } });
    expect(localStorage.getItem(key)).toBe(original);
  });

  it('Dec21:S1e-3 explains an unread curated file after an empty download', async () => {
    await install({ [addedMotor.motorId]: [file(40)] }, { added: [addedMotor],
      curvesAnswer: () => new Response('offline', { status: 503 }) });
    const { matchImportedMotor } = await import('./motorMatch.js');
    const ref = { designation: addedMotor.designation, manufacturer: addedMotor.manufacturerAbbrev,
      diameter: addedMotor.diameter / 1000, length: addedMotor.length / 1000, delay: 5 };
    const result = await matchImportedMotor(ref, { findDb: () => addedMotor });
    expect(tcRequests).toHaveLength(1);
    expect(result.note).toMatch(/curated catalogue's curves file could not be read.*Open the design again later/);
    expect(result.note).not.toMatch(/has no thrust curve|import its/i);
    expect((await matchImportedMotor(ref, { findDb: () => addedMotor })).note).toBe(result.note);
    expect((await miss(tc.fetchMotorSpec(addedMotor, 5))).message).toMatch(/could not be read.*Try again later/);
    expect(tcRequests).toHaveLength(1);
  });

  it('Dec21:S7d-6 evicts expired transient failures when a different snapshot fails', async () => {
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    const unavailable = () => new Response('offline', { status: 503 });
    const first = await install({ [addedMotor.motorId]: [file(40)] }, { added: [addedMotor], curvesAnswer: unavailable });
    await miss(tc.fetchMotorSpec(addedMotor, 5));
    clock.mockReturnValue(start + 11 * 60_000);
    const remove = vi.spyOn(Map.prototype, 'delete');
    try {
      await install({ [addedMotor.motorId]: [file(41)] }, { added: [addedMotor], revision: 3, curvesAnswer: unavailable });
      await miss(tc.fetchMotorSpec(addedMotor, 5));
      expect(remove).toHaveBeenCalledWith(first.pub.entry.curves.sha256);
    } finally { remove.mockRestore(); clock.mockRestore(); }
  });
  it('S7c-b2 loads a retained motor for the first time from its previous snapshot after restore', async () => {
    const { checkForCatalogueUpdates, restoreCatalogueOverlay } = await import('./catalogueOverlay.js');
    const firstDate = daysAfter(db.MOTOR_DB_DATE, 1);
    const first = await publication(firstDate, [...db.MOTOR_DB, addedMotor], { [addedMotor.motorId]: [file(40)] });
    const silent = db.MOTOR_DB.filter(m => m.manufacturerAbbrev !== addedMotor.manufacturerAbbrev);
    const second = await publication(daysAfter(firstDate, 1), silent);
    await checkForCatalogueUpdates({ force: true, fetchImpl: catalogueFetch(manifestOf(first), [first]) });
    const fetcher = catalogueFetch(manifestOf(second), [first, second]);
    await checkForCatalogueUpdates({ force: true, fetchImpl: fetcher });
    db.setCatalogueOverlay(null);
    expect(restoreCatalogueOverlay()?.added).toContainEqual(addedMotor);
    vi.stubGlobal('fetch', fetcher);
    expect(Math.max(...await thrusts(addedMotor))).toBeCloseTo(40, 9);
    expect(fetcher.seen.map(r => new URL(r.url).pathname)).toContain('/' + first.entry.curves.path);
  });
  it('rechecks snapshot eligibility after the bundle recovers without downloading again', async () => {
    const shipped = await vi.importActual<typeof import('../data/motorCurves.json')>('../data/motorCurves.json');
    vi.resetModules();
    vi.doMock('../data/motorCurves.json', () => { throw new Error('chunk failed'); });
    tc = await import('./thrustcurve.js');
    db = await import('./motorDb.js');
    const other = { ...addedMotor, motorId: 'snapshot-other' };
    await install({ [addedMotor.motorId]: [file(40)], [other.motorId]: [file(50)],
      [curveless.motorId]: [file(60)] }, { added: [addedMotor, other] });
    for (const motor of [addedMotor, other]) await thrusts(motor);
    expect(catalogueRequests).toHaveLength(1);
    vi.doMock('../data/motorCurves.json', () => shipped);
    // A recovered chunk is retried after the shared failure cooldown, not per candidate.
    await expect(tc.requireCurveBundle()).rejects.toThrow();
    const retryTime = Date.now() + 30_000;
    vi.spyOn(Date, 'now').mockReturnValue(retryTime);
    await tc.requireCurveBundle();
    expect(await tc.knownNoPublishedCurve(curveless.motorId)).toBe(false);
    expect(Math.max(...await thrusts(curveless))).toBeCloseTo(60, 9);
    expect(catalogueRequests).toHaveLength(1);
    expect(tcRequests).toEqual([]);
  });

  it.each([[29_999, false], [30_000, true], [-1, true]])(
    'retries a failed curve bundle only after the cooldown or a clock rollback (%s ms later: %s)', async (elapsed, retried) => {
      const shipped = await vi.importActual<typeof import('../data/motorCurves.json')>('../data/motorCurves.json');
      vi.resetModules();
      vi.doMock('../data/motorCurves.json', () => { throw new Error('chunk failed'); });
      tc = await import('./thrustcurve.js');
      const failedAt = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(failedAt);
      await expect(tc.requireCurveBundle()).rejects.toThrow();
      vi.doMock('../data/motorCurves.json', () => shipped);
      clock.mockReturnValue(failedAt + elapsed);
      if (retried) await expect(tc.requireCurveBundle()).resolves.toBe(false);
      else await expect(tc.requireCurveBundle()).rejects.toThrow();
    });

  it.each([false, true])('memoizes snapshot parsing with a failed bundle (host fails: %s)', async hostFails => {
    vi.resetModules();
    vi.doMock('../data/motorCurves.json', () => { throw new Error('chunk failed'); });
    tc = await import('./thrustcurve.js');
    db = await import('./motorDb.js');
    const other = { ...addedMotor, motorId: 'snapshot-other' };
    await install({ [addedMotor.motorId]: [file(40)], [other.motorId]: [file(50)] }, {
      added: [addedMotor, other], ...(hostFails ? { curvesAnswer: () => new Response('down', { status: 503 }) } : {}),
    });
    for (const motor of [addedMotor, other]) {
      if (hostFails) await miss(tc.fetchMotorSpec(motor, 5));
      else expect(Math.max(...await thrusts(motor))).toBeCloseTo(motor === other ? 50 : 40, 9);
    }
    expect(catalogueRequests).toHaveLength(1);
  });

  it.each([600_000, -3_600_000])('retries a failed snapshot after expiry or clock rollback (%s ms)', async elapsed => {
    await install({ [curveless.motorId]: [file(40)] });
    await thrusts(curveless);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    await install({ [curveless.motorId]: [file(60)] }, { revision: 3, curvesAnswer: () => new Response('down', { status: 503 }) });
    catalogueRequests.length = 0;
    for (let i = 0; i < 3; i++) expect(Math.max(...await thrusts(curveless))).toBeCloseTo(40, 9);
    expect(catalogueRequests).toHaveLength(1);
    expect(tc.lastCurveFiles(curveless.motorId)?.cacheFallback).toBe('failed');
    clock.mockReturnValue(now + elapsed);
    await thrusts(curveless);
    expect(catalogueRequests).toHaveLength(2);
    await install({ [curveless.motorId]: [file(70)] }, { revision: 4 });
    expect(Math.max(...await thrusts(curveless))).toBeCloseTo(70, 9);
    expect(catalogueRequests).toHaveLength(3);
  });

  it.each([[false, false], [true, false], [false, true]])('checks a shipped cache digest before failed-bundle fallback (matches: %s, current: %s)', async (matches, current) => {
    const digest = 'b'.repeat(32);
    localStorage.setItem(`tc:samples:v8:${bundled.motorId}`, JSON.stringify({
      samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 40 }, { time: 2, thrust: 0 }],
      digests: [matches ? digest : 'a'.repeat(32)], source: 'old', origin: 'download', curveEvidence: 2, downloadIdentityChecked: true,
    }));
    vi.resetModules();
    vi.doMock('../data/motorCurves.json', () => { throw new Error('chunk failed'); });
    tc = await import('./thrustcurve.js');
    db = await import('./motorDb.js');
    const { overlay } = await install({}, { tcAnswer: () => new Response('down', { status: 503 }) });
    if (current) {
      const key = `tc:samples:v8:${bundled.motorId}`;
      const sha = overlay.snapshot!.curves.sha256;
      localStorage.setItem(snapshotCacheKey(bundled, sha), JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!),
        origin: 'snapshot', source: sha, motorDigestsSource: `v4:${sha}`, motorDigests: ['a'.repeat(32)] }));
    }
    await thrusts(bundled, { digest });
    expect(tc.lastCurveFiles(bundled.motorId)?.digest?.named).toBe(matches ? 'flown' : current ? 'absent' : 'unknown');
    expect(tcRequests).toHaveLength(matches || current ? 0 : 1);
    expect(catalogueRequests).toEqual([]);
  });

  it.each([false, true])('keeps the no-request shortcut for a non-desktop digest (bundle fails: %s)', async bundleFails => {
    await install({ [addedMotor.motorId]: [file(40)] }, { added: [addedMotor] });
    await thrusts(addedMotor);
    if (bundleFails) {
      vi.resetModules();
      vi.doMock('../data/motorCurves.json', () => { throw new Error('chunk failed'); });
      tc = await import('./thrustcurve.js');
      db = await import('./motorDb.js');
    }
    await install({ [addedMotor.motorId]: [file(60)] }, { added: [addedMotor], revision: 3 });
    catalogueRequests.length = 0;
    expect(Math.max(...await thrusts(addedMotor, { digest: 'non-desktop-digest' }))).toBeCloseTo(40, 9);
    expect(tc.lastCurveFiles(addedMotor.motorId)).toMatchObject({ origin: 'cache', digest: { named: 'absent' } });
    expect(catalogueRequests).toEqual([]);
    expect(tcRequests).toEqual([]);
  });

  it('uses shipped motors cached curves without network when the bundle chunk fails under a snapshot', async () => {
    await install({});
    const motors = db.MOTOR_DB.slice(0, 3);
    for (const motor of motors) localStorage.setItem(`tc:samples:v8:${motor.motorId}`, JSON.stringify({
      samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 40 }, { time: 2, thrust: 0 }],
      source: 'old', origin: 'download', curveEvidence: 2, downloadIdentityChecked: true,
    }));
    vi.resetModules();
    vi.doMock('../data/motorCurves.json', () => { throw new Error('chunk failed'); });
    tc = await import('./thrustcurve.js');
    db = await import('./motorDb.js');
    await install({});
    for (const motor of motors) {
      expect(Math.max(...await thrusts(motor))).toBeCloseTo(40, 9);
      expect(tc.lastCurveFiles(motor.motorId)?.origin).toBe('cache');
    }
    expect(tcRequests).toEqual([]);
    expect(catalogueRequests).toEqual([]);
  });
  it('retries a remembered empty download when the curves snapshot changes on the same day', async () => {
    await install({}, { added: [addedMotor] });
    expect(await miss(tc.fetchMotorSpec(addedMotor, 5))).toBeInstanceOf(tc.NoPublishedCurveError);
    await miss(tc.fetchMotorSpec(addedMotor, 5));
    expect(tcRequests).toHaveLength(1);
    await install({ [bundled.motorId]: [file(12)] }, { added: [addedMotor], revision: 3,
      tcAnswer: () => new Response(JSON.stringify({ results: [{ motorId: addedMotor.motorId, format: 'RASP', source: 'cert',
        samples: [{ time: 0, thrust: 0 }, { time: 0.1, thrust: 80 }, { time: 1, thrust: 0 }] }] })) });
    expect(Math.max(...await thrusts(addedMotor))).toBeCloseTo(80, 9);
    expect(tcRequests).toHaveLength(2);
  });
  it.each(['snapshot', 'download', 'legacy'] as const)('refreshes a digest-less %s cache when the active snapshot changes', async origin => {
    const { pub } = await install({ [addedMotor.motorId]: [file(40)] }, { added: [addedMotor] });
    await thrusts(addedMotor);
    const key = snapshotCacheKey(addedMotor, pub.entry.curves.sha256);
    const entry = JSON.parse(localStorage.getItem(key)!);
    if (origin === 'legacy') {
      delete entry.origin; delete entry.source; delete entry.motorDigestsSource;
    } else entry.origin = origin;
    localStorage.removeItem(key);
    localStorage.setItem(`tc:samples:v8:${addedMotor.motorId}`, JSON.stringify(entry));
    catalogueRequests.length = 0;
    await install({ [addedMotor.motorId]: [file(60)] }, { added: [addedMotor], revision: 3 });
    expect(Math.max(...await thrusts(addedMotor))).toBeCloseTo(60, 9);
    expect(tc.lastCurveFiles(addedMotor.motorId)?.origin).toBe('snapshot');
    expect(catalogueRequests).toHaveLength(1);
    await thrusts(addedMotor);
    expect(tc.lastCurveFiles(addedMotor.motorId)?.origin).toBe('cache');
    expect(catalogueRequests).toHaveLength(1);
  });
  it('flies the snapshot file\'s curve, with no thrustcurve.org request, and the file is read once', async () => {
    await install({ [addedMotor.motorId]: [file(40)] }, { added: [addedMotor] });
    expect(Math.max(...await thrusts(addedMotor))).toBeCloseTo(40, 9);
    expect(tcRequests).toEqual([]);
    expect(catalogueRequests).toHaveLength(1);
    localStorage.clear();
    await thrusts(addedMotor);
    expect(catalogueRequests).toHaveLength(1);
  });

  it('caches the curve the way a download does', async () => {
    const { pub } = await install({ [addedMotor.motorId]: [file(40)] }, { added: [addedMotor] });
    await thrusts(addedMotor);
    const cached = JSON.parse(localStorage.getItem(snapshotCacheKey(addedMotor, pub.entry.curves.sha256))!) as { samples: unknown[]; masses: unknown };
    expect(cached.samples).toHaveLength(4);
    expect(cached.masses).toEqual({ totalWeightG: 30, propWeightG: 12 });
  });

  it('falls through to today\'s download when the file lacks it', async () => {
    await install({}, { added: [addedMotor] });
    await miss(tc.fetchMotorSpec(addedMotor, 5));
    expect(catalogueRequests).toHaveLength(1);
    expect(tcRequests).toEqual(['https://www.thrustcurve.org/api/v1/download.json']);
  });

  it('a motor id that is not in the overlay\'s added list never reads the file', async () => {
    await install({ [addedMotor.motorId]: [file(40)] }, { added: [] });
    await miss(tc.fetchMotorSpec(addedMotor, 5));
    expect(catalogueRequests).toEqual([]);
    expect(tcRequests).toHaveLength(1);
  });

  it('bundleOnly makes zero requests with a snapshot overlay installed', async () => {
    await install({ [addedMotor.motorId]: [file(40)] }, { added: [addedMotor] });
    expect(await miss(tc.fetchMotorSpec(addedMotor, 5, undefined, { bundleOnly: true }))).toBeInstanceOf(tc.OfflineCurveError);
    expect(await miss(tc.fetchMotorSpec(curveless, 5, undefined, { bundleOnly: true }))).toBeInstanceOf(tc.OfflineCurveError);
    expect([...catalogueRequests, ...tcRequests]).toEqual([]);
    // Positive control: the same call without bundleOnly reads the file.
    await thrusts(addedMotor);
    expect(catalogueRequests).toHaveLength(1);
  });
});

it.each(['unchanged', 'changed'] as const)('W2-f first loads a retained %s shipped motor using its earlier curve source after restore', async kind => {
  const { checkForCatalogueUpdates, restoreCatalogueOverlay } = await import('./catalogueOverlay.js');
  const currentMotor = db.MOTOR_DB.find(m => m.manufacturerAbbrev !== curveless.manufacturerAbbrev
    && !Object.hasOwn(bundle, m.motorId))!;
  const firstDate = daysAfter(db.MOTOR_DB_DATE, 1);
  const retained = kind === 'changed' ? { ...curveless, length: curveless.length + 1 } : curveless;
  const first = await publication(firstDate, db.MOTOR_DB.map(m => m.motorId === retained.motorId ? retained : m),
    { [retained.motorId]: [file(40)] });
  const silent = db.MOTOR_DB.filter(m => m.manufacturerAbbrev !== curveless.manufacturerAbbrev);
  const second = await publication(daysAfter(firstDate, 1), silent, { [currentMotor.motorId]: [file(50)] });
  await checkForCatalogueUpdates({ force: true, fetchImpl: catalogueFetch(manifestOf(first), [first]) });
  const fetcher = catalogueFetch(manifestOf(second), [first, second]);
  await checkForCatalogueUpdates({ force: true, fetchImpl: fetcher });
  db.setCatalogueOverlay(null);
  expect(restoreCatalogueOverlay()?.added.some(m => m.motorId === curveless.motorId)).toBe(false);
  expect(db.getCatalogue().find(m => m.motorId === retained.motorId)).toEqual(retained);
  vi.stubGlobal('fetch', fetcher);
  expect(Math.max(...await thrusts(currentMotor))).toBeCloseTo(50, 9);
  expect(await tc.knownNoPublishedCurve(curveless.motorId)).toBe(false);
  expect(Math.max(...await thrusts(retained))).toBeCloseTo(40, 9);
  expect(fetcher.seen.map(r => new URL(r.url).pathname)).toContain('/' + first.entry.curves.path);
});

it.each([false, true])('W2-f recovers the verified predecessor curve at first install with a policy change=%s', async changedPolicy => {
  const { checkForCatalogueUpdates, restoreCatalogueOverlay } = await import('./catalogueOverlay.js');
  const firstDate = daysAfter(db.MOTOR_DB_DATE, 1);
  const priorRows = db.MOTOR_DB.map(m => changedPolicy && m.motorId === curveless.motorId
    ? { ...m, delayAdjustable: !m.delayAdjustable } : m);
  const first = await publication(firstDate, priorRows, { [curveless.motorId]: [file(40)] });
  const silent = db.MOTOR_DB.filter(m => m.manufacturerAbbrev !== curveless.manufacturerAbbrev);
  const second = await publication(daysAfter(firstDate, 1), silent);
  const fetcher = catalogueFetch(manifestOf(second, [first]), [first, second]);
  const installed = await checkForCatalogueUpdates({ force: true, fetchImpl: fetcher });
  expect(installed.overlay.snapshot?.id).toBe(second.id);
  db.setCatalogueOverlay(null);
  restoreCatalogueOverlay();
  vi.stubGlobal('fetch', fetcher);
  expect(Math.max(...await thrusts(curveless))).toBeCloseTo(40, 9);
  expect(restoreCatalogueOverlay()?.carriedCurveSnapshots?.[curveless.motorId]?.id).toBe(first.id);
});

it('W2-f keeps first-install recovery when the stored overlay has no snapshot (agy MED / Codex LOW, W3E r3)', async () => {
  // The older-than-bundle branch stores an overlay with no snapshot field, so
  // every browser holds one right after a release. Its commit re-reads an
  // equal but separately parsed copy; that copy must not discard recovery.
  const { OVERLAY_KEY, checkForCatalogueUpdates, restoreCatalogueOverlay } = await import('./catalogueOverlay.js');
  localStorage.setItem(OVERLAY_KEY, JSON.stringify({ baseGenerated: db.MOTOR_DB_DATE, added: [], changed: [], removed: [],
    rejected: [], fetchedAt: new Date(Date.parse(db.MOTOR_DB_DATE) - 86_400_000).toISOString(), liveCount: db.MOTOR_DB.length }));
  expect(restoreCatalogueOverlay()?.snapshot).toBeUndefined();
  const firstDate = daysAfter(db.MOTOR_DB_DATE, 1);
  const first = await publication(firstDate, db.MOTOR_DB, { [curveless.motorId]: [file(40)] });
  const silent = db.MOTOR_DB.filter(m => m.manufacturerAbbrev !== curveless.manufacturerAbbrev);
  const second = await publication(daysAfter(firstDate, 1), silent);
  const fetcher = catalogueFetch(manifestOf(second, [first]), [first, second]);
  await checkForCatalogueUpdates({ force: true, fetchImpl: fetcher });
  expect(restoreCatalogueOverlay()?.carriedCurveSnapshots?.[curveless.motorId]?.id).toBe(first.id);
  vi.stubGlobal('fetch', fetcher);
  expect(Math.max(...await thrusts(curveless))).toBeCloseTo(40, 9);
});

it('W2-f can retry first-install recovery when the predecessor is temporarily unavailable', async () => {
  const { checkForCatalogueUpdates, restoreCatalogueOverlay } = await import('./catalogueOverlay.js');
  const firstDate = daysAfter(db.MOTOR_DB_DATE, 1);
  const first = await publication(firstDate, db.MOTOR_DB, { [curveless.motorId]: [file(40)] });
  const silent = db.MOTOR_DB.filter(m => m.manufacturerAbbrev !== curveless.manufacturerAbbrev);
  const second = await publication(daysAfter(firstDate, 1), silent);
  const manifest = manifestOf(second, [first]);
  const unavailable = catalogueFetch(manifest, [second], {
    [first.entry.motors.path]: () => new Response(null, { status: 503 }),
  });
  await checkForCatalogueUpdates({ force: true, fetchImpl: unavailable });
  expect(restoreCatalogueOverlay()?.carriedShippedCurveSourcesChecked).toBeUndefined();
  const fetcher = catalogueFetch(manifest, [first, second]);
  await checkForCatalogueUpdates({ force: true, fetchImpl: fetcher });
  vi.stubGlobal('fetch', fetcher);
  expect(Math.max(...await thrusts(curveless))).toBeCloseTo(40, 9);
});

it.each(['matching', 'changed row', 'bad hash'] as const)('W2-f checks a %s predecessor for a v0.228 overlay', async kind => {
  const { OVERLAY_KEY, checkForCatalogueUpdates, restoreCatalogueOverlay } = await import('./catalogueOverlay.js');
  const firstDate = daysAfter(db.MOTOR_DB_DATE, 1);
  const earlier = kind === 'changed row' ? db.MOTOR_DB.map(m => m.motorId === curveless.motorId ? { ...m, length: m.length + 1 } : m)
    : db.MOTOR_DB;
  const first = await publication(firstDate, earlier, { [curveless.motorId]: [file(40)] });
  const silent = db.MOTOR_DB.filter(m => m.manufacturerAbbrev !== curveless.manufacturerAbbrev);
  const second = await publication(daysAfter(firstDate, 1), silent);
  localStorage.setItem(OVERLAY_KEY, JSON.stringify({ baseGenerated: db.MOTOR_DB_DATE, fetchedAt: new Date().toISOString(),
    liveCount: silent.length, added: [], changed: [], removed: [], rejected: [], snapshot: {
      id: second.id, generated: second.generated, motorsSha256: second.entry.motors.sha256, curves: second.entry.curves,
    } }));
  expect(restoreCatalogueOverlay()?.carriedCurveSnapshots).toBeUndefined();
  const fetcher = catalogueFetch(manifestOf(second, [first]), [first, second], kind === 'bad hash'
    ? { [first.entry.motors.path]: () => new Response(new Uint8Array(first.motorsBytes.length)) } : {});
  await checkForCatalogueUpdates({ force: true, fetchImpl: fetcher });
  if (kind !== 'matching') {
    expect(restoreCatalogueOverlay()?.carriedCurveSnapshots?.[curveless.motorId]).toBeUndefined();
    expect(fetcher.seen.map(r => r.url)).toContain(`${CATALOGUE_BASE}${first.entry.motors.path}`);
    return;
  }
  vi.stubGlobal('fetch', fetcher);
  expect(Math.max(...await thrusts(curveless))).toBeCloseTo(40, 9);
  expect(restoreCatalogueOverlay()?.carriedCurveSnapshots?.[curveless.motorId]?.id).toBe(first.id);
  fetcher.seen.length = 0;
  await checkForCatalogueUpdates({ force: true, fetchImpl: fetcher });
  expect(fetcher.seen.map(r => r.url)).toEqual([`${CATALOGUE_BASE}manifest.json`]);
});

describe('a shipped motor with no bundled curve (D.7)', () => {
  it('refreshes its cached curve after a correction in another snapshot', async () => {
    await install({ [curveless.motorId]: [file(40)] });
    await thrusts(curveless);
    await install({ [curveless.motorId]: [file(60)] }, { revision: 3 });
    expect(Math.max(...await thrusts(curveless))).toBeCloseTo(60, 9);
    expect(tc.lastCurveFiles(curveless.motorId)?.origin).toBe('snapshot');
  });

  it.each(['offline', 'failed'] as const)('keeps an older digest-less curve as a recorded %s fallback', async kind => {
    await install({ [curveless.motorId]: [file(40)] });
    await thrusts(curveless);
    await install({ [curveless.motorId]: [file(60)] }, { revision: 3,
      curvesAnswer: () => new Response('down', { status: 503 }) });
    if (kind === 'offline') vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const spec = await tc.fetchMotorSpec(curveless, 5);
    expect(Math.max(...spec.thrusts)).toBeCloseTo(40, 9);
    expect(tc.lastCurveFiles(curveless.motorId)).toMatchObject({ origin: 'cache', cacheFallback: kind });
    const { curveNotes } = await import('./notices.js');
    expect(curveNotes([['mount', { spec } as Parameters<typeof curveNotes>[0][number][1]]]))
      .toContainEqual({ id: 'curve-cache:mount', text: expect.stringContaining('cached thrust curve') });
  });
  it('S1c-7 distinguishes unusable snapshot records from an absent motor', async () => {
    await install({ [curveless.motorId]: [file(40, { samples: 'corrupt' })] });
    const error = await miss(tc.fetchMotorSpec(curveless, 5));
    expect(error).not.toBeInstanceOf(tc.NoPublishedCurveError);
    expect(error.message).toContain('unusable');
    expect(await tc.knownNoPublishedCurve(curveless.motorId)).toBe(false);
    expect(tcRequests).toEqual([]);
  });
  it('flies the file\'s curve when the file has one — adding a curve where none ships replaces nothing', async () => {
    await install({ [curveless.motorId]: [file(55)] });
    expect(Math.max(...await thrusts(curveless))).toBeCloseTo(55, 9);
    expect(tcRequests).toEqual([]);
    expect(catalogueRequests).toHaveLength(1);
  });

  it('is "no published curve" with zero thrustcurve.org requests when the file lacks it', async () => {
    await install({});
    expect(await miss(tc.fetchMotorSpec(curveless, 5))).toBeInstanceOf(tc.NoPublishedCurveError);
    expect(await miss(tc.fetchMotorSpec(curveless, 5))).toBeInstanceOf(tc.NoPublishedCurveError);
    expect(tcRequests).toEqual([]);
    expect(catalogueRequests).toHaveLength(1);
  });

  it('positive control: the same motor under a legacy overlay still reaches today\'s download', async () => {
    await install({});
    legacy(`${daysAfter(CURATED_CHECK_SINCE, -2)}T00:00:00.000Z`);
    await miss(tc.fetchMotorSpec(curveless, 5));
    expect(tcRequests).toEqual(daysAfter(CURATED_CHECK_SINCE, -2) > db.MOTOR_DB_DATE
      ? ['https://www.thrustcurve.org/api/v1/download.json'] : []);
    expect(catalogueRequests).toEqual([]);
  });

  // E (audit S5-1): a file that could not be read says nothing about the
  // motor. Until the fix this was NoPublishedCurveError, "publishes none".
  it('is "could not be read", not "no published curve", when fetching fails, and retries after the cooldown', async () => {
    let up = false;
    await install({ [curveless.motorId]: [file(55)] }, { curvesAnswer: () => up ? fetchedCurves() : Promise.reject(new TypeError('Failed to fetch')) });
    let fetchedCurves!: () => Response;
    expect(unreadable(await miss(tc.fetchMotorSpec(curveless, 5)))).toBe(true);
    expect(await tc.knownNoPublishedCurve(curveless.motorId)).toBe(false);
    expect(tcRequests).toEqual([]);
    expect(catalogueRequests).toHaveLength(1);
    // Transient failure backs off without becoming proof of absence.
    const pub = await publication(`${daysAfter(db.MOTOR_DB_DATE, 2)}.2`, db.MOTOR_DB, { [curveless.motorId]: [file(55)] });
    fetchedCurves = () => new Response(pub.curvesBytes as Uint8Array<ArrayBuffer>);
    up = true;
    expect(unreadable(await miss(tc.fetchMotorSpec(curveless, 5)))).toBe(true);
    expect(catalogueRequests).toHaveLength(1);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * 60_000);
    expect(Math.max(...await thrusts(curveless))).toBeCloseTo(55, 9);
    expect(catalogueRequests).toHaveLength(2);
  });

  it('knownNoPublishedCurve is unknown until the file is read, then the file\'s answer', async () => {
    await install({});
    expect(await tc.knownNoPublishedCurve(curveless.motorId)).toBe(false);
    expect(catalogueRequests).toEqual([]);
    await miss(tc.fetchMotorSpec(curveless, 5));
    expect(await tc.knownNoPublishedCurve(curveless.motorId)).toBe(true);
    // A shipped motor WITH a bundled curve, and an added one, are never "known absent".
    expect(await tc.knownNoPublishedCurve(bundled.motorId)).toBe(false);
    expect(await tc.knownNoPublishedCurve(addedMotor.motorId)).toBe(false);
  });

  it('a file that lists it with a curve answers knownNoPublishedCurve false', async () => {
    await install({ [curveless.motorId]: [file(55)] });
    await thrusts(curveless);
    expect(await tc.knownNoPublishedCurve(curveless.motorId)).toBe(false);
  });
});

describe('a shipped curve is never replaced', () => {
  it('a shipped motor whose curve differs in the file still flies its bundled curve, and never reads the file — in overlay.changed too', async () => {
    const shippedSpec = tc.samplesToMotorSpec(bundled, tc.pickSampleFile(await tc.bundledFiles(bundled.motorId), bundled)!.samples!, 5,
      tc.headerMasses(tc.pickSampleFile(await tc.bundledFiles(bundled.motorId), bundled)!));
    await install({ [bundled.motorId]: [file(999)] }, {
      changed: [{ motorId: bundled.motorId, before: bundled, after: { ...bundled, totImpulseNs: bundled.totImpulseNs + 1 }, fields: ['totImpulseNs'] }],
    });
    const flown = await tc.fetchMotorSpec(bundled, 5);
    expect(flown.thrusts).toEqual(shippedSpec.thrusts);
    expect(flown.times).toEqual(shippedSpec.times);
    expect(catalogueRequests).toEqual([]);
    expect(tcRequests).toEqual([]);
  });
});

describe('the curves file is checked before anything flies from it', () => {
  it('a sha mismatch rejects the whole file, remembered for the session: added falls through, curveless is no published curve', async () => {
    const other = await publication(`${daysAfter(db.MOTOR_DB_DATE, 2)}.9`, db.MOTOR_DB, { [addedMotor.motorId]: [file(41)], [curveless.motorId]: [file(42)] });
    const { pub } = await install({ [addedMotor.motorId]: [file(40)], [curveless.motorId]: [file(55)] }, {
      added: [addedMotor],
      // Same size, other bytes: the sha is what refuses it.
      curvesAnswer: () => new Response(other.curvesBytes.slice(0, pub.curvesBytes.length) as Uint8Array<ArrayBuffer>),
    });
    expect(other.curvesBytes.length).toBe(pub.curvesBytes.length);
    const err = await miss(tc.fetchMotorSpec(curveless, 5));
    expect(unreadable(err)).toBe(true);
    expect(err.message).toContain('does not match its manifest');
    await miss(tc.fetchMotorSpec(addedMotor, 5));
    expect(tcRequests).toEqual(['https://www.thrustcurve.org/api/v1/download.json']);
    expect(catalogueRequests).toHaveLength(1);
    // A refusal alone is not "none exists" (E).
    expect(await tc.knownNoPublishedCurve(curveless.motorId)).toBe(false);
  });

  it.each([
    ['a catalogueGenerated that is not the snapshot\'s', { catalogueGenerated: '2001-01-01', curves: 'GOOD' }],
    ['a curves array', { catalogueGenerated: 'SNAP', curves: [] }],
    ['no curves', { catalogueGenerated: 'SNAP' }],
    ['a JSON array', []],
  ])('refuses a file with %s — even its good curves fly nothing — and asks for it no more this session', async (_name, doc) => {
    const generated = daysAfter(db.MOTOR_DB_DATE, 2);
    const good = { [addedMotor.motorId]: [file(40)], [curveless.motorId]: [file(55)] };
    const curvesDoc = Array.isArray(doc) ? doc : { ...doc,
      catalogueGenerated: doc.catalogueGenerated === 'SNAP' ? generated : doc.catalogueGenerated,
      ...('curves' in doc && doc.curves === 'GOOD' ? { curves: good } : {}) };
    await install({}, { added: [addedMotor], curvesDoc });
    await miss(tc.fetchMotorSpec(addedMotor, 5));
    expect(unreadable(await miss(tc.fetchMotorSpec(curveless, 5)))).toBe(true);
    expect(await tc.knownNoPublishedCurve(curveless.motorId)).toBe(false);
    expect(tcRequests).toEqual(['https://www.thrustcurve.org/api/v1/download.json']);
    expect(catalogueRequests).toHaveLength(1);
  });

  it.each([
    ['empty samples', { samples: [] }], ['a non-finite sample', { samples: [[0, 0], [0.1, null], [1, 0]] }],
    ['a three-element sample', { samples: [[0, 0, 1], [1, 0, 1]] }], ['samples that are not pairs', { samples: 'x' }],
    ['a numeric format', { format: 7 }], ['no source', { source: undefined }],
    ['masses with text', { masses: { totalWeightG: '30', propWeightG: 12 } }], ['masses as an array', { masses: [30, 12] }],
    ['a numeric simfileId', { simfileId: 7 }],
  ])('drops a file with %s; with no file left, an added motor falls through and a curveless one reports unusable records', async (_name, over) => {
    await install({ [addedMotor.motorId]: [file(40, over)], [curveless.motorId]: [file(55, over)] }, { added: [addedMotor] });
    expect((await miss(tc.fetchMotorSpec(curveless, 5))).message).toContain('unusable thrust curve records');
    await miss(tc.fetchMotorSpec(addedMotor, 5));
    expect(tcRequests).toHaveLength(1);
  });

  // H1: planPublication publishes only a complete curves file.
  it.each([false, undefined])('refuses a curves file whose complete is %s: an added motor flies nothing from it', async (complete) => {
    const generated = daysAfter(db.MOTOR_DB_DATE, 2);
    const curves = { [addedMotor.motorId]: [file(40)] };
    const curvesDoc = { generated, catalogueGenerated: generated, ...(complete === undefined ? {} : { complete }), motors: 1, files: 1, curves };
    await install({}, { added: [addedMotor], curvesDoc });
    await miss(tc.fetchMotorSpec(addedMotor, 5));
    expect(tcRequests).toEqual(['https://www.thrustcurve.org/api/v1/download.json']);
    expect(catalogueRequests).toHaveLength(1);
    // Positive control: the same file, complete, flies.
    vi.resetModules();
    tc = await import('./thrustcurve.js');
    db = await import('./motorDb.js');
    await install({}, { added: [addedMotor], curvesDoc: { ...curvesDoc, complete: true } });
    expect(Math.max(...await thrusts(addedMotor))).toBeCloseTo(40, 9);
  });

  it('keeps the good file of a motor beside a bad one', async () => {
    await install({ [addedMotor.motorId]: [file(40, { samples: 'bad' }), file(44)] }, { added: [addedMotor] });
    expect(Math.max(...await thrusts(addedMotor))).toBeCloseTo(44, 9);
  });

  it('S1c-5 flies usable shipped-motor samples with malformed optional digest metadata', async () => {
    const digest = 'a'.repeat(32);
    await install({ [curveless.motorId]: [file(55, { digests: [digest, 7] })] });
    expect(Math.max(...await thrusts(curveless, { digest }))).toBeCloseTo(55, 9);
    expect(tc.lastCurveFiles(curveless.motorId)).toMatchObject({ origin: 'snapshot', digest: { named: 'unknown' } });
    expect(tcRequests).toEqual([]);
  });

  it('a curves map with __proto__ and constructor keys flies nothing from them', async () => {
    const proto = { ...addedMotor, motorId: '__proto__' };
    const ctor = { ...addedMotor, motorId: 'constructor' };
    const generated = daysAfter(db.MOTOR_DB_DATE, 2);
    const curvesDoc = JSON.parse(`{"generated":"${generated}","catalogueGenerated":"${generated}","complete":true,"motors":2,"files":2,
      "curves":{"__proto__":[${JSON.stringify(file(66))}],"constructor":[${JSON.stringify(file(67))}]}}`) as unknown;
    await install({}, { added: [addedMotor, ctor], curvesDoc });
    // A motor the file does not list gets no curve through a prototype key…
    await miss(tc.fetchMotorSpec(addedMotor, 5));
    expect(tcRequests).toHaveLength(1);
    // …and 'constructor', listed as an own key, flies only its own file.
    expect(Math.max(...await thrusts(ctor))).toBeCloseTo(67, 9);
    // '__proto__' is not in the overlay's added list, so it reads nothing.
    await miss(tc.fetchMotorSpec(proto, 5));
    expect(tcRequests).toHaveLength(2);
    expect(({} as Record<string, unknown>)['samples']).toBeUndefined();
  });
});

describe('D.7: the no-curve date does not churn under a snapshot', () => {
  it.each(['next-day', 'same-day'] as const)('S7c-b2 retries the download on a %s publication for a carried motor', async (edition) => {
    const { checkForCatalogueUpdates, restoreCatalogueOverlay } = await import('./catalogueOverlay.js');
    const firstDate = daysAfter(db.MOTOR_DB_DATE, 1);
    const first = await publication(firstDate, [...db.MOTOR_DB, addedMotor]);
    const silent = db.MOTOR_DB.filter(m => m.manufacturerAbbrev !== addedMotor.manufacturerAbbrev);
    const second = await publication(edition === 'same-day' ? `${firstDate}.2` : daysAfter(firstDate, 1), silent);
    if (edition === 'same-day') {
      expect(second.generated).toBe(first.generated);
      expect(second.curvesBytes).toEqual(first.curvesBytes);
      expect(second.entry.motors.sha256).not.toBe(first.entry.motors.sha256);
    }
    const firstFetcher = catalogueFetch(manifestOf(first), [first]);
    await checkForCatalogueUpdates({ force: true, fetchImpl: firstFetcher });
    const download = vi.fn()
      .mockImplementationOnce(() => new Response(JSON.stringify({ results: [] })))
      .mockImplementationOnce(() => new Response(JSON.stringify({ results: [{
        motorId: addedMotor.motorId, format: 'RASP', source: 'cert',
        samples: [{ time: 0, thrust: 0 }, { time: 0.1, thrust: 44 }, { time: 1, thrust: 0 }],
      }] })));
    const fetchWithDownload = (fetcher: typeof fetch): typeof fetch => (input, init) =>
      String(input).startsWith(CATALOGUE_BASE) ? fetcher(input, init) : download(input, init);
    vi.stubGlobal('fetch', fetchWithDownload(firstFetcher));
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(tc.fetchMotorSpec(addedMotor, 5)).rejects.toBeInstanceOf(tc.NoPublishedCurveError);
    }
    expect(download).toHaveBeenCalledTimes(1);

    const secondFetcher = catalogueFetch(manifestOf(second), [first, second]);
    await checkForCatalogueUpdates({ force: true, fetchImpl: secondFetcher });
    db.setCatalogueOverlay(null);
    expect(restoreCatalogueOverlay()?.added).toContainEqual(addedMotor);
    vi.stubGlobal('fetch', fetchWithDownload(secondFetcher));
    expect(Math.max(...await thrusts(addedMotor))).toBeCloseTo(44, 9);
    expect(Math.max(...await thrusts(addedMotor))).toBeCloseTo(44, 9);
    expect(download).toHaveBeenCalledTimes(2);
    expect(secondFetcher.seen.some(r => r.url.endsWith(second.entry.curves.path))).toBe(false);
    expect(JSON.parse(localStorage.getItem(snapshotCacheKey(addedMotor, first.entry.curves.sha256))!))
      .toMatchObject({ origin: 'download', source: first.entry.curves.sha256 });
  });

  it('rewrites of fetchedAt by the automatic check allow no new thrustcurve.org request', async () => {
    // An added motor the file lacks and thrustcurve.org has no curve for.
    const { overlay } = await install({}, { added: [addedMotor] });
    await miss(tc.fetchMotorSpec(addedMotor, 5));
    expect(tcRequests).toHaveLength(1);
    for (const hours of [6, 12, 18]) {
      db.setCatalogueOverlay({ ...overlay, fetchedAt: new Date(Date.now() + hours * 3_600_000).toISOString() });
      expect(await miss(tc.fetchMotorSpec(addedMotor, 5))).toBeInstanceOf(tc.NoPublishedCurveError);
      expect(await miss(tc.fetchMotorSpec(curveless, 5))).toBeInstanceOf(tc.NoPublishedCurveError);
    }
    expect(tcRequests).toHaveLength(1);
    const source = `${overlay.snapshot!.id}:${overlay.snapshot!.curves.sha256}`;
    expect(JSON.parse(localStorage.getItem(NO_CURVE_KEY)!)).toEqual({ [`${source}|${addedMotor.motorId}`]: source });
  });

  it('Dec21:S1e-5 a newer snapshot allows another try and the older tab keeps its receipt', async () => {
    const { overlay } = await install({}, { added: [addedMotor] });
    await miss(tc.fetchMotorSpec(addedMotor, 5));
    await install({}, { added: [addedMotor], generated: daysAfter(db.MOTOR_DB_DATE, 3) });
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(tc.fetchMotorSpec(addedMotor, 5)).rejects.toBeInstanceOf(tc.NoPublishedCurveError);
    }
    expect(tcRequests).toHaveLength(2);
    db.setCatalogueOverlay(overlay);
    await expect(tc.fetchMotorSpec(addedMotor, 5)).rejects.toBeInstanceOf(tc.NoPublishedCurveError);
    expect(tcRequests).toHaveLength(2);
  });

  it('a legacy overlay still keys on its check date, as before', async () => {
    legacy(`${daysAfter(CURATED_CHECK_SINCE, -2)}T00:00:00.000Z`, [addedMotor]);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => { tcRequests.push(String(input)); return new Response(JSON.stringify({ results: [] })); }));
    await miss(tc.fetchMotorSpec(addedMotor, 5));
    legacy(`${daysAfter(CURATED_CHECK_SINCE, -1)}T00:00:00.000Z`, [addedMotor]);
    await miss(tc.fetchMotorSpec(addedMotor, 5));
    expect(tcRequests).toHaveLength(2);
  });
});

/**
 * The shipped-curve rule, where nothing else would hold it: a mocked bundle
 * LISTS the shipped motor with a file it cannot fly (one sample), so the
 * bundle answers nothing and the snapshot step is reached. The motor has a
 * bundled curve entry, so the snapshot's file is never read for it — not as a
 * "shipped motor with no bundled curve" (case b), and not as an "added" row a
 * hand-edited overlay gives a shipped id (case a). Today's download stands.
 */
describe('a shipped motor the bundle lists never reads the snapshot file, even when the bundle cannot fly it', () => {
  it.each([false, true])('in overlay.added: %s', async (inAdded) => {
    const { default: real } = await vi.importActual<{ default: { curves: Record<string, unknown[]> } }>('../data/motorCurves.json');
    const listed = db.MOTOR_DB.find((m) => m.motorId === bundled.motorId)!;
    vi.resetModules();
    vi.doMock('../data/motorCurves.json', () => ({ default: { ...real,
      curves: { ...real.curves, [listed.motorId]: [{ simfileId: 'one', source: 'cert', format: 'RASP', samples: [[0.1, 5]] }] } } }));
    tc = await import('./thrustcurve.js');
    db = await import('./motorDb.js');
    expect(await tc.bundleHasCurve(listed.motorId)).toBe(true);
    await install({ [listed.motorId]: [file(77)] }, { added: inAdded ? [listed] : [] });
    await miss(tc.fetchMotorSpec(listed, 5));
    expect(catalogueRequests).toEqual([]);
    expect(tcRequests).toEqual(['https://www.thrustcurve.org/api/v1/download.json']);
  });
});

describe('E: a curves file that was not read is "could not be read", never "none exists" (audit S5-1)', () => {
  it.each([
    ['an HTTP 503', () => new Response('down', { status: 503 })],
    ['a dropped connection', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('%s: the unreadable error, zero thrustcurve.org requests, knownNoPublishedCurve false', async (_name, answer) => {
    await install({ [curveless.motorId]: [file(55)] }, { curvesAnswer: answer });
    const err = await miss(tc.fetchMotorSpec(curveless, 5));
    expect(unreadable(err)).toBe(true);
    expect(await tc.knownNoPublishedCurve(curveless.motorId)).toBe(false);
    expect(tcRequests).toEqual([]);
  });

  it('a browser with no crypto.subtle: the unreadable error, no download at all, and not remembered as refused', async () => {
    await install({ [curveless.motorId]: [file(55)] });
    // An own property over the prototype's getter, removed again below.
    const own = Object.getOwnPropertyDescriptor(globalThis.crypto, 'subtle');
    Object.defineProperty(globalThis.crypto, 'subtle', { value: undefined, configurable: true });
    try {
      const err = await miss(tc.fetchMotorSpec(curveless, 5));
      expect(unreadable(err)).toBe(true);
      expect(await tc.knownNoPublishedCurve(curveless.motorId)).toBe(false);
      // Checked before the download: no file is fetched only to fail at the hash.
      expect(catalogueRequests).toEqual([]);
      expect(tcRequests).toEqual([]);
    } finally {
      if (own) Object.defineProperty(globalThis.crypto, 'subtle', own);
      else delete (globalThis.crypto as { subtle?: unknown }).subtle;
    }
    expect(globalThis.crypto.subtle).toBeDefined();
    // Not refused for the session: with the hash back, the next use reads the file.
    expect(Math.max(...await thrusts(curveless))).toBeCloseTo(55, 9);
    expect(catalogueRequests).toHaveLength(1);
  });

  it('a file that was read and lacks the motor is still "no published curve" (positive control)', async () => {
    await install({});
    expect(await miss(tc.fetchMotorSpec(curveless, 5))).toBeInstanceOf(tc.NoPublishedCurveError);
    expect(await tc.knownNoPublishedCurve(curveless.motorId)).toBe(true);
  });

  it('an added motor whose file cannot be read still falls through to the download', async () => {
    await install({ [addedMotor.motorId]: [file(40)] }, { added: [addedMotor], curvesAnswer: () => new Response('down', { status: 503 }),
      tcAnswer: () => new Response(JSON.stringify({ results: [{ motorId: addedMotor.motorId, format: 'RASP', source: 'cert', samples: [{ time: 0, thrust: 0 }, { time: 0.1, thrust: 33 }, { time: 1, thrust: 0 }] }] })) });
    expect(Math.max(...await thrusts(addedMotor))).toBeCloseTo(33, 9);
    expect(tcRequests).toEqual(['https://www.thrustcurve.org/api/v1/download.json']);
  });

  it('the open\'s note is the "could not be loaded" form, never "publishes none"', async () => {
    await install({ [curveless.motorId]: [file(55)] }, { curvesAnswer: () => new Response('down', { status: 503 }) });
    const { matchImportedMotor } = await import('./motorMatch.js');
    const result = await matchImportedMotor({ designation: curveless.designation, manufacturer: curveless.manufacturerAbbrev,
      diameter: curveless.diameter / 1000, length: curveless.length / 1000, delay: 5 }, { findDb: () => curveless });
    expect(result.note).toContain('its thrust curve could not be loaded');
    expect(result.note).not.toContain('publishes none');
    expect(result.missing).toBeUndefined();
    expect(tcRequests).toEqual([]);
  });
});

describe('C: a snapshot older than the build is never active (audit S5-2)', () => {
  it('an older stored ref reads no curves file: a curveless shipped motor is the bundle\'s "none", an added one downloads', async () => {
    await install({ [curveless.motorId]: [file(55)], [addedMotor.motorId]: [file(40)] },
      { added: [addedMotor], generated: daysAfter(db.MOTOR_DB_DATE, -3) });
    expect(await miss(tc.fetchMotorSpec(curveless, 5))).toBeInstanceOf(tc.NoPublishedCurveError);
    expect(await tc.knownNoPublishedCurve(curveless.motorId)).toBe(true);
    await miss(tc.fetchMotorSpec(addedMotor, 5));
    expect(catalogueRequests).toEqual([]);
    expect(tcRequests).toEqual(['https://www.thrustcurve.org/api/v1/download.json']);
  });

  it('positive control: a snapshot dated the shipped catalogue\'s day is active', async () => {
    await install({ [curveless.motorId]: [file(55)] }, { generated: db.MOTOR_DB_DATE });
    expect(Math.max(...await thrusts(curveless))).toBeCloseTo(55, 9);
    expect(catalogueRequests).toHaveLength(1);
  });

  /**
   * The trap: with no active snapshot an overlay looks like a pre-row-110
   * thrustcurve.org pull, whose date is its check time — and the automatic
   * check rewrites that every six hours. Two real checks against an older
   * snapshot, an added motor kept from before, and a curveless shipped motor.
   */
  it('two checks against an older snapshot: zero requests for a curveless shipped motor, and the no-curve date does not move', async () => {
    const catalogue = await import('./catalogueOverlay.js');
    const older = daysAfter(db.MOTOR_DB_DATE, -3);
    const pub = await publication(`${older}.2`, db.MOTOR_DB.slice(0, 1), { [curveless.motorId]: [file(55)], [addedMotor.motorId]: [file(40)] });
    const serve = catalogueFetch(manifestOf(pub), [pub]);
    const fetchImpl = vi.fn(serve);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith(CATALOGUE_BASE)) { catalogueRequests.push(String(input)); return serve(input, init); }
      tcRequests.push(String(input));
      return new Response(JSON.stringify({ results: [] }));
    }));
    // What an earlier check learned: a motor it added.
    localStorage.setItem(catalogue.OVERLAY_KEY, JSON.stringify({ baseGenerated: db.MOTOR_DB_DATE,
      fetchedAt: new Date().toISOString(), liveCount: 1, added: [addedMotor], changed: [], removed: [], rejected: [] }));
    let now = Date.now() + 7 * 3_600_000;
    const dates: string[] = [];
    for (let check = 0; check < 2; check++) {
      const { overlay } = await catalogue.checkForCatalogueUpdates({ fetchImpl, now: () => now });
      expect(Object.hasOwn(overlay, 'snapshot')).toBe(false);
      expect(overlay.added.map(m => m.motorId)).toEqual([addedMotor.motorId]);
      expect(await miss(tc.fetchMotorSpec(curveless, 5))).toBeInstanceOf(tc.NoPublishedCurveError);
      await miss(tc.fetchMotorSpec(addedMotor, 5));
      dates.push((JSON.parse(localStorage.getItem(NO_CURVE_KEY)!) as Record<string, string>)[`${db.MOTOR_DB_DATE}|${addedMotor.motorId}`]!);
      now += 7 * 3_600_000;
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(dates).toEqual([db.MOTOR_DB_DATE, db.MOTOR_DB_DATE]);
    // The added motor asked thrustcurve.org once, the curveless one never.
    expect(tcRequests).toEqual(['https://www.thrustcurve.org/api/v1/download.json']);
    expect(catalogueRequests.filter(u => u.endsWith('motorCurves.json'))).toEqual([]);
  });

  it('an added motor whose snapshot is gone flies its cached curve, offline too', async () => {
    const { overlay } = await install({ [addedMotor.motorId]: [file(40)] }, { added: [addedMotor] });
    expect(Math.max(...await thrusts(addedMotor))).toBeCloseTo(40, 9);
    db.setCatalogueOverlay({ ...overlay, snapshot: { ...overlay.snapshot!, generated: daysAfter(db.MOTOR_DB_DATE, -1) } });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    expect(Math.max(...await thrusts(addedMotor))).toBeCloseTo(40, 9);
  });
});

describe('A: a warm cache does not beat the file a desktop digest names (no bundled file)', () => {
  /** Two files of one motor; `named` is the one a desktop .ork's digest names, not the usual pick. */
  const usualFile = () => file(40, { simfileId: 'sf-usual', samples: [[0, 0], [0.1, 40], [0.5, 20], [1, 0], [1.2, 0]], digests: ['a'.repeat(32)] });
  const namedFile = () => file(77, { simfileId: 'sf-named', source: 'user', digests: ['b'.repeat(32)] });
  const NAMED = 'b'.repeat(32);
  it('Dec21:S1e-g5 and J4 S1c-2 disclose the actual cached substitute on offline open', async () => {
    await install({ [addedMotor.motorId]: [usualFile()] }, { added: [addedMotor] });
    await thrusts(addedMotor);
    await install({}, { added: [addedMotor], generated: daysAfter(db.MOTOR_DB_DATE, 3) });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { matchImportedMotor } = await import('./motorMatch.js');
    const result = await matchImportedMotor({ manufacturer: addedMotor.manufacturerAbbrev, designation: addedMotor.designation,
      diameter: addedMotor.diameter / 1000, length: addedMotor.length / 1000, delay: 5, digest: NAMED },
    { findDb: () => addedMotor, exMotors: [] });
    expect(result.motor).toBeDefined();
    expect(result.openNote).toContain('selects the cached curve');
    expect(result.openNote).toContain('offline');
    expect(tcRequests).toEqual([]);
    expect(result.openNote).toMatch(/cert RASP file, .*https:\/\/www\.thrustcurve\.org\/simfiles\/sf-usual\//);
    expect(Math.max(...tc.specFileThrusts(result.motor!.spec))).toBeCloseTo(40, 9);
    expect(tc.motorCurveFiles(result.motor!.spec)?.digest?.named).toBe('unknown');
  });
  const cases = (): [string, MotorDbEntry, { added?: MotorDbEntry[] }][] =>
    [['an added motor', addedMotor, { added: [addedMotor] }], ['a curveless shipped motor', curveless, {}]];

  it.each([0, 1])('%#: plain first, then the digest: the named file flies', async (which) => {
    const [, motor, extra] = cases()[which]!;
    const { pub } = await install({ [motor.motorId]: [usualFile(), namedFile()] }, extra);
    expect(Math.max(...await thrusts(motor))).toBeCloseTo(40, 9);
    expect(localStorage.getItem(snapshotCacheKey(motor, pub.entry.curves.sha256))).not.toBeNull();
    expect(Math.max(...await thrusts(motor, { digest: NAMED }))).toBeCloseTo(77, 9);
    expect(tc.lastCurveFiles(motor.motorId)).toMatchObject({ origin: 'snapshot', digest: { value: NAMED, named: 'flown' } });
    expect(tcRequests).toEqual([]);
  });

  it.each([false, true])('S1c-8 keeps incomplete snapshot digests unverified (old cache: %s)', async oldCache => {
    const motor = curveless;
    const { overlay } = await install({ [motor.motorId]: [usualFile(), file(77, { digests: { bad: true } })] });
    const key = snapshotCacheKey(motor, overlay.snapshot!.curves.sha256);
    if (oldCache) {
      await thrusts(motor);
      // The old reader discarded the second file and trusted the first digest as a complete list.
      const old = JSON.parse(localStorage.getItem(key)!);
      localStorage.setItem(key, JSON.stringify({ ...old, motorDigests: ['a'.repeat(32)],
        motorDigestsSource: overlay.snapshot!.curves.sha256 }));
    }
    const spec = await tc.fetchMotorSpec(motor, 5, undefined, { digest: NAMED });
    const actual = tc.motorCurveFiles(spec);
    expect(actual).toMatchObject({ origin: 'snapshot', digest: { named: 'unknown' } });
    const { digestCurveNote } = await import('./digestCurveNote.js');
    await expect(digestCurveNote({ designation: motor.designation, manufacturer: motor.manufacturerAbbrev,
      diameter: motor.diameter / 1000, length: motor.length / 1000, delay: 5, digest: NAMED }, motor, undefined, actual))
      .resolves.toMatch(/could not be checked.*curated catalogue curve/s);
    expect(JSON.parse(localStorage.getItem(key)!)).not.toHaveProperty('motorDigests');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(Math.max(...await thrusts(motor, { digest: NAMED }))).toBeCloseTo(40, 9);
    expect(tc.lastCurveFiles(motor.motorId)).toMatchObject({ origin: 'cache', digest: { named: 'unknown' } });
    expect(tcRequests).toEqual([]);
  });

  it.each([0, 1])('%#: a newer snapshot can add the digest a cached list lacked', async (which) => {
    const [, motor, extra] = cases()[which]!;
    const { overlay } = await install({ [motor.motorId]: [usualFile()] }, extra);
    await thrusts(motor);
    const key = snapshotCacheKey(motor, overlay.snapshot!.curves.sha256);
    const cached = localStorage.getItem(key)!;
    expect(JSON.parse(cached)).toMatchObject({ motorDigests: ['a'.repeat(32)], motorDigestsSource: `v4:${overlay.snapshot!.curves.sha256}` });
    await thrusts(motor, { digest: NAMED });
    expect(tc.lastCurveFiles(motor.motorId)).toMatchObject({ origin: 'cache', digest: { named: 'absent' } });
    const requests = catalogueRequests.length;
    await install({ [motor.motorId]: [usualFile(), namedFile()] }, { ...extra, revision: 3 });
    expect(Math.max(...await thrusts(motor, { digest: NAMED }))).toBeCloseTo(77, 9);
    expect(tc.lastCurveFiles(motor.motorId)).toMatchObject({ origin: 'snapshot', digest: { named: 'flown' } });
    expect(catalogueRequests).toHaveLength(requests + 1);
    expect(tcRequests).toEqual([]);
    expect(localStorage.getItem(key)).toBe(cached);
  });

  it('S1c-8 r3 retires incomplete v2 coverage and retains a named snapshot file with invalid samples', async () => {
    const motor = curveless;
    const { overlay } = await install({ [motor.motorId]: [usualFile(), file(77, { samples: null, digests: [NAMED] })] });
    const key = snapshotCacheKey(motor, overlay.snapshot!.curves.sha256);
    await thrusts(motor);
    const cached = JSON.parse(localStorage.getItem(key)!);
    delete cached.unusableDigests;
    localStorage.setItem(key, JSON.stringify({ ...cached, motorDigests: ['a'.repeat(32)],
      motorDigestsSource: `v2:${overlay.snapshot!.curves.sha256}` }));
    expect(Math.max(...await thrusts(motor, { digest: NAMED }))).toBeCloseTo(40, 9);
    expect(tc.lastCurveFiles(motor.motorId)).toMatchObject({ origin: 'snapshot', digest: { named: 'unusable' } });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(Math.max(...await thrusts(motor, { digest: NAMED }))).toBeCloseTo(40, 9);
    expect(tc.lastCurveFiles(motor.motorId)).toMatchObject({ origin: 'cache', digest: { named: 'unusable' } });
    expect(tcRequests).toEqual([]);
  });

  it('W2-m keeps an unreadable digestless snapshot sibling in the evidence', async () => {
    await install({ [curveless.motorId]: [usualFile(), file(77, { source: undefined })] });
    expect(await tc.curveFiles(curveless, { digest: NAMED })).toMatchObject({ origin: 'snapshot', digest: { named: 'unknown' } });
  });

  it('S10a-3 refreshes a legacy entry even when its source matches the snapshot', async () => {
    const { overlay } = await install({ [curveless.motorId]: [usualFile()] });
    const key = `tc:samples:v8:${curveless.motorId}`;
    localStorage.setItem(key, JSON.stringify({ samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 2 }, { time: 2, thrust: 0 }],
      origin: 'snapshot', source: overlay.snapshot!.curves.sha256, massParser: 1 }));
    expect(Math.max(...await thrusts(curveless))).toBeCloseTo(40, 9);
    expect(tc.lastCurveFiles(curveless.motorId)?.origin).toBe('snapshot');
    expect(JSON.parse(localStorage.getItem(snapshotCacheKey(curveless, overlay.snapshot!.curves.sha256))!))
      .toMatchObject({ curveEvidence: 2, origin: 'snapshot' });
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ massParser: 1 });
    expect(catalogueRequests).toHaveLength(1);
    expect(tcRequests).toEqual([]);
  });

  it.each(['unknown', 'flown'] as const)('W2-m keeps %s digest status when a failed bundle prevents snapshot lookup', async named => {
    vi.resetModules();
    vi.doMock('../data/motorCurves.json', () => { throw new Error('chunk failed'); });
    tc = await import('./thrustcurve.js');
    db = await import('./motorDb.js');
    const picked = usualFile();
    await install({ [curveless.motorId]: [file(77, { digests: [NAMED] })] }, {
      tcAnswer: () => new Response(JSON.stringify({ results: [{ ...picked, motorId: curveless.motorId,
        digests: [named === 'flown' ? NAMED : 'a'.repeat(32)],
        samples: picked.samples.map(([time, thrust]) => ({ time, thrust })) }] })),
    });
    expect(await tc.curveFiles(curveless, { digest: NAMED })).toMatchObject({ origin: 'download', digest: { named } });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(await tc.curveFiles(curveless, { digest: NAMED })).toMatchObject({ origin: 'cache', digest: { named } });
    expect(catalogueRequests).toEqual([]);
    expect(tcRequests).toHaveLength(1);
  });

  it.each(['unknown', 'unusable', 'flown'] as const)('W2-m preserves %s digest evidence across snapshot fallback', async named => {
    const snapshotFile = file(77, { samples: null, digests: named === 'unusable' ? [NAMED] : undefined });
    await install({ [addedMotor.motorId]: [snapshotFile] }, { added: [addedMotor],
      tcAnswer: () => new Response(JSON.stringify({ results: [{ ...usualFile(), motorId: addedMotor.motorId,
        digests: [named === 'flown' ? NAMED : 'a'.repeat(32)],
        samples: usualFile().samples.map(([time, thrust]) => ({ time, thrust })) }] })) });
    expect(await tc.curveFiles(addedMotor, { digest: NAMED })).toMatchObject({ origin: 'download', digest: { named } });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(await tc.curveFiles(addedMotor, { digest: NAMED })).toMatchObject({ origin: 'cache', digest: { named } });
  });

  it.each(['unknown', 'flown'] as const)('W2-m retains %s digest status after a failed bundle without a snapshot', async named => {
    vi.resetModules();
    vi.doMock('../data/motorCurves.json', () => { throw new Error('chunk failed'); });
    tc = await import('./thrustcurve.js');
    db = await import('./motorDb.js');
    db.setCatalogueOverlay(null);
    const picked = usualFile();
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ results: [{ ...picked, motorId: curveless.motorId,
      digests: [named === 'flown' ? NAMED : 'a'.repeat(32)],
      samples: picked.samples.map(([time, thrust]) => ({ time, thrust })) }] })));
    vi.stubGlobal('fetch', fetcher);
    const first = await tc.curveFiles(curveless, { digest: NAMED });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const offline = await tc.curveFiles(curveless, { digest: NAMED });
    expect([first, offline]).toMatchObject([{ origin: 'download', digest: { named } }, { origin: 'cache', digest: { named } }]);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('W2-m leaves the digest unverified when the curated file cannot be read', async () => {
    const usual = usualFile();
    await install({ [addedMotor.motorId]: [usual] }, { added: [addedMotor],
      curvesAnswer: () => new Response('Unavailable', { status: 503 }),
      tcAnswer: () => new Response(JSON.stringify({ results: [{ ...usual, motorId: addedMotor.motorId,
        samples: usual.samples.map(([time, thrust]) => ({ time, thrust })) }] })) });
    expect(await tc.curveFiles(addedMotor, { digest: NAMED })).toMatchObject({ origin: 'download', digest: { named: 'unknown' } });
    expect(tcRequests).toHaveLength(1);
  });

  it.each(['offline', 'failed', 'untagged'] as const)('a stale digest list keeps its cached stand-in when %s', async kind => {
    const { pub } = await install({ [addedMotor.motorId]: [usualFile()] }, { added: [addedMotor] });
    await thrusts(addedMotor);
    const key = snapshotCacheKey(addedMotor, pub.entry.curves.sha256);
    if (kind === 'untagged') {
      const cached = JSON.parse(localStorage.getItem(key)!);
      delete cached.motorDigestsSource;
      localStorage.setItem(key, JSON.stringify(cached));
    }
    const cached = localStorage.getItem(key);
    await install({}, { added: [addedMotor], generated: daysAfter(db.MOTOR_DB_DATE, 3),
      curvesAnswer: () => new Response('down', { status: 503 }), tcAnswer: () => new Response('down', { status: 503 }) });
    if (kind === 'offline') vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(Math.max(...await thrusts(addedMotor, { digest: NAMED }))).toBeCloseTo(40, 9);
    expect(tc.lastCurveFiles(addedMotor.motorId)).toMatchObject({ origin: 'cache',
      cacheFallback: kind === 'offline' ? 'offline' : 'failed', digest: { named: 'unknown' } });
    expect(localStorage.getItem(key)).toBe(cached);
  });

  it.each([0, 1])('%#: offline (navigator.onLine false) the cached curve flies at once, and the fallback is recorded', async (which) => {
    const [, motor, extra] = cases()[which]!;
    await install({ [motor.motorId]: [usualFile(), namedFile()] }, extra);
    await thrusts(motor);
    // A fresh page load: the file is no longer held in memory.
    vi.resetModules();
    tc = await import('./thrustcurve.js');
    db = await import('./motorDb.js');
    await install({ [motor.motorId]: [usualFile(), namedFile()] }, extra);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(Math.max(...await thrusts(motor, { digest: NAMED }))).toBeCloseTo(40, 9);
    expect(catalogueRequests).toHaveLength(1);
    expect(tc.lastCurveFiles(motor.motorId)).toMatchObject({ origin: 'cache', cacheFallback: 'offline', digest: { value: NAMED, named: 'unknown' } });
  });

  it('a legacy-overlay added motor (the download path): plain first, then the digest: the named file flies', async () => {
    const asDownload = (f: ReturnType<typeof file>) => ({ ...f, motorId: addedMotor.motorId, samples: f.samples.map(([time, thrust]) => ({ time, thrust })) });
    legacy(`${daysAfter(CURATED_CHECK_SINCE, -1)}T00:00:00.000Z`, [addedMotor]);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      tcRequests.push(String(input));
      return new Response(JSON.stringify({ results: [asDownload(usualFile()), asDownload(namedFile())] }));
    }));
    expect(Math.max(...await thrusts(addedMotor))).toBeCloseTo(40, 9);
    expect(Math.max(...await thrusts(addedMotor, { digest: NAMED }))).toBeCloseTo(77, 9);
    expect(tcRequests).toHaveLength(2);
    expect(tc.lastCurveFiles(addedMotor.motorId)).toMatchObject({ origin: 'download', digest: { named: 'flown' } });
  });

  it('a digest the cached file carries flies from the cache with no request', async () => {
    await install({ [addedMotor.motorId]: [usualFile(), namedFile()] }, { added: [addedMotor] });
    await thrusts(addedMotor);
    vi.resetModules();
    tc = await import('./thrustcurve.js');
    db = await import('./motorDb.js');
    await install({ [addedMotor.motorId]: [usualFile(), namedFile()] }, { added: [addedMotor] });
    expect(Math.max(...await thrusts(addedMotor, { digest: 'a'.repeat(32) }))).toBeCloseTo(40, 9);
    expect(catalogueRequests).toHaveLength(1);
    expect(tc.lastCurveFiles(addedMotor.motorId)).toMatchObject({ origin: 'cache', cachedFrom: 'snapshot', digest: { named: 'flown' } });
  });
});

describe('B: a cached curve never beats a curve the loaded bundle has (audit S5-3, 113-9b, 113-16e)', () => {
  const hot = (m: MotorDbEntry, over: Record<string, unknown> = {}) => localStorage.setItem(`tc:samples:v8:${m.motorId}`, JSON.stringify({
    samples: [{ time: 0, thrust: 0 }, { time: 0.1, thrust: 999 }, { time: 1, thrust: 0 }], masses: null, massParser: 1, t: 1, ...over }));
  const shipped = async () => tc.samplesToMotorSpec(bundled, tc.pickSampleFile(await tc.bundledFiles(bundled.motorId), bundled)!.samples!, 5,
    tc.headerMasses(tc.pickSampleFile(await tc.bundledFiles(bundled.motorId), bundled)!));

  it.each([
    ['a snapshot-written entry', { origin: 'snapshot' }], ['a download-written entry', { origin: 'download' }], ['an untagged (v0.196) entry', {}],
  ])('%s for a motor a later release bundles: the bundle flies, with no request and no read of the curves file', async (_name, tag) => {
    await install({ [bundled.motorId]: [file(999)] }, { added: [bundled] });
    hot(bundled, tag);
    const flown = await tc.fetchMotorSpec(bundled, 5);
    expect(flown.thrusts).toEqual((await shipped()).thrusts);
    expect(catalogueRequests).toEqual([]);
    expect(tcRequests).toEqual([]);
    expect(tc.lastCurveFiles(bundled.motorId)).toMatchObject({ origin: 'bundle' });
  });

  it('lane 16\'s case: a bundled motor, a digest that names none of its files, and a cache entry: the bundle\'s pick', async () => {
    hot(bundled);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => { tcRequests.push(String(input)); return new Response('{}'); }));
    const flown = await tc.fetchMotorSpec(bundled, 5, undefined, { digest: 'c'.repeat(32) });
    expect(flown.thrusts).toEqual((await shipped()).thrusts);
    expect(tcRequests).toEqual([]);
    expect(tc.lastCurveFiles(bundled.motorId)).toMatchObject({ origin: 'bundle', digest: { named: 'absent' } });
  });
});

it('S1e-1 refreshes a provisional download after the shipped bundle reloads', async () => {
  const live = file(40);
  const curated = file(70);
  vi.resetModules();
  vi.doMock('../data/motorCurves.json', () => { throw new Error('chunk failed'); });
  tc = await import('./thrustcurve.js');
  db = await import('./motorDb.js');
  await install({ [curveless.motorId]: [curated] }, { tcAnswer: () => downloadResponse(curveless, live) });
  expect(await tc.curveFiles(curveless)).toMatchObject({ origin: 'download', flown: { simfileId: live.simfileId } });
  vi.doUnmock('../data/motorCurves.json');
  vi.resetModules();
  tc = await import('./thrustcurve.js');
  db = await import('./motorDb.js');
  await install({ [curveless.motorId]: [curated] });
  expect(await tc.curveFiles(curveless)).toMatchObject({ origin: 'snapshot', flown: { simfileId: curated.simfileId } });
});

it.each([true, false])('S1e-1 rechecks an old confirmed download once when the curated curve is present=%s', async present => {
  const live = file(40);
  const curated = file(70);
  const { overlay, pub } = await install(present ? { [curveless.motorId]: [curated] } : {});
  const sha = pub.entry.curves.sha256;
  localStorage.setItem(snapshotCacheKey(curveless, sha), JSON.stringify({
    samples: snapshotSamples(live), masses: live.masses, curveEvidence: 2, origin: 'download',
    downloadIdentityChecked: true, source: sha,
  }));
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  expect.soft(await tc.curveFiles(curveless)).toMatchObject({ cacheFallback: 'offline', flown: { samples: snapshotSamples(live) } });
  online.mockReturnValue(true);
  expect((await tc.curveFiles(curveless)).flown.samples).toEqual(snapshotSamples(present ? curated : live));
  vi.resetModules();
  tc = await import('./thrustcurve.js');
  db = await import('./motorDb.js');
  db.setCatalogueOverlay(overlay);
  expect(await tc.curveFiles(curveless)).toMatchObject({ origin: 'cache', flown: { samples: snapshotSamples(present ? curated : live) } });
  expect(catalogueRequests).toHaveLength(1);
  expect(tcRequests).toEqual([]);
});

it('S7c-2 and S7f-b2 re-pick matching mounts across configurations after a curve-only publication', async () => {
  const motor = { ...curveless, totImpulseNs: 0 };
  await install({ [motor.motorId]: [file(40)] });
  const { resolveImportMotors } = await import('./importApply.js');
  const { matchImportedMotor } = await import('./motorMatch.js');
  const ref = { designation: motor.designation, manufacturer: motor.manufacturerAbbrev,
    diameter: motor.diameter / 1000, length: motor.length / 1000, delay: 5 };
  const design = { name: 'Curve snapshot fixture', tree: { components: [] }, notes: [], motors: { m1: ref, m2: ref },
    configs: [{ id: 'other', name: 'Other', isDefault: false, motors: { m1: ref }, deployments: {}, separations: {} }] };
  let matches = 0;
  const resolved = await resolveImportMotors(design, async (lookup, resolveRow) => {
    const result = await matchImportedMotor(lookup, { resolveRow,
      fetchSpec: (row, delay, digest) => tc.fetchMotorSpec(row, delay, undefined, { digest }) });
    if (++matches === 1) await install({ [motor.motorId]: [file(70)] }, { revision: 3 });
    return result;
  });
  const specs = [resolved.working.m1?.motor, resolved.working.m2?.motor, resolved.configs.other?.m1].map(m => m?.spec);
  expect(specs[0]?.thrusts).toEqual(specs[2]?.thrusts);
  expect(specs[1]?.thrusts).toEqual(specs[0]?.thrusts);
  expect(Math.max(...(specs[0]?.thrusts ?? []))).toBeGreaterThan(40);
});

it('S7c-2 and S7f-b2 retry an unmatched mount after a publication carries forward the curve file', async () => {
  const motor = { ...addedMotor, designation: 'CarryFixture', commonName: 'CarryFixture', totImpulseNs: 0 };
  const first = await install({}, { added: [motor] });
  const { resolveImportMotors } = await import('./importApply.js');
  const { matchImportedMotor } = await import('./motorMatch.js');
  const ref = { designation: motor.designation, manufacturer: motor.manufacturerAbbrev,
    diameter: motor.diameter / 1000, length: motor.length / 1000, delay: 5 };
  const design = { name: 'Carried curve fixture', tree: { components: [] }, notes: [], motors: { m1: ref },
    configs: [{ id: 'other', name: 'Other', isDefault: false, motors: { m1: ref }, deployments: {}, separations: {} }] };
  let matches = 0;
  const resolved = await resolveImportMotors(design, async (lookup, resolveRow) => {
    const result = await matchImportedMotor(lookup, { resolveRow,
      fetchSpec: (row, delay, digest) => tc.fetchMotorSpec(row, delay, undefined, { digest }) });
    if (++matches === 1) {
      expect(result.motor).toBeUndefined();
      const { overlay } = await install({}, { added: [motor], revision: 3, tcAnswer: () => downloadResponse(motor, file(44)) });
      db.setCatalogueOverlay({ ...overlay, carriedCurveSnapshots: { [motor.motorId]: first.overlay.snapshot! } });
    }
    return result;
  });
  const later = resolved.configs.other?.m1;
  expect(later).toBeDefined();
  expect(resolved.working.m1?.motor?.spec.thrusts).toEqual(later?.spec.thrusts);
  expect(tcRequests).toHaveLength(2);
});
