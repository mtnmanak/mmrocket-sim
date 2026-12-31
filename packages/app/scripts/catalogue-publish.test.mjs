import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contentHash, dataConflicts, freezeInputs, joinCatalogueNozzles, main, nozzleCasingDiffers, planPublication, publicationSummary, readPublication, stagePublication,
  uploadPublication, validateCheckUpdate, validateInputs, validatePreviousManifest, verifyPublication } from './catalogue-publish.mjs';
import { QUARANTINED_CURVE_FILES } from '../src/services/curveCuration.mjs';
import { catalogueIdHash, FULL_FIELDS } from './fetch-motor-db.mjs';
import { expectReviewedNozzleFields } from './nozzle-census.testSupport.ts';
import { MOTORS_MAX_BYTES, CURVES_MAX_BYTES, validateCatalogueManifest } from '../src/services/catalogueClient.ts';

it('Dec21:S10c-b5 detects a resized nozzle casing only when both diameters are known', () => {
  expect(nozzleCasingDiffers({ diameter: 38 }, { casingDiameterMm: 54 })).toBe(true);
  expect(nozzleCasingDiffers({ diameter: 38 }, { casingDiameterMm: 38 })).toBe(false);
  expect(nozzleCasingDiffers({ diameter: 38 }, {})).toBe(false);
});

it.each([
  ['catalogue-publish', ['freeze', '--motors= ', '--curves=unused.json', '--out=unused-out'], 1, /--motors requires a value/],
  ['digest-census', ['--dropbox', 'unused', '--no-dropbox', '--list', 'unused-census-list.txt'], 1, /Use only one of --dropbox and --no-dropbox/],
  ['motor-diff-summary', ['--before= ', '--after=unused'], 2, /--before requires a value/],
  ['cdFromFlight', ['unused.csv', '--csv', ' '], 1, /R9:.*--csv was given with no value/],
])('Dec21:S10c-g9 %s refuses invalid options before opening inputs', (script, args, exitCode, message) => {
  const path = fileURLToPath(new URL(`./${script}.mjs`, import.meta.url));
  const result = spawnSync(process.execPath, [path, ...args], { encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(exitCode);
  expect(result.stderr).toMatch(message);
  expect(result.stdout).toBe('');
});

it('Dec21:S10a-7 flags contradictions on fixtures and clears them when the source is fixed', () => {
  const row = { motorId: 'a', avgThrustN: 10, maxThrustN: 8 };
  const original = inputs({ motors: [row], force: 25 });
  const flags = ({ motorsBytes, curvesBytes }) =>
    JSON.parse(joinCatalogueNozzles(motorsBytes, nozzleSnapshot, curvesBytes).motorsBytes).motors[0].dataConflicts;
  expect(flags(original)).toEqual([
    expect.objectContaining({ code: 'AVG_ABOVE_MAX' }),
    expect.objectContaining({ code: 'CURVE_PEAK_ABOVE_MAX', simfileId: 'file-a' }),
  ]);
  expect(flags(inputs({ motors: [{ ...row, maxThrustN: 12 }], force: 24 }))).toBeUndefined();
  expect(flags(inputs({ motors: [{ ...row, avgThrustN: 8 }], force: 24 }))).toBeUndefined();
  for (const file of QUARANTINED_CURVE_FILES) {
    const { motorId, simfileId } = file;
    // Reported while ThrustCurve lists the file; once it is deleted there, the motor has no published curve.
    expect(dataConflicts({ motorId }, [], [{ ...file, removedOn: undefined }])).toEqual([
      expect.objectContaining({ code: 'CURVE_QUARANTINED', simfileId }),
    ]);
    expect(dataConflicts({ motorId }, [], [{ ...file, removedOn: '2026-12-30' }])).toEqual([]);
  }
});

it('does not say that the deleted RATT K600TR-P file is withheld', () => {
  expect(flagsOf('5f4294d2000231000000038c')).toBeUndefined();
});
const flagsOf = motorId => {
  const { motorsBytes, curvesBytes } = inputs({ motors: [{ motorId }] });
  return JSON.parse(joinCatalogueNozzles(motorsBytes, nozzleSnapshot, curvesBytes).motorsBytes).motors[0].dataConflicts;
};

const bundledDate = JSON.parse(readFileSync(new URL('../src/data/motors.json', import.meta.url))).generated;
const checkedDay = days => new Date(Date.parse(bundledDate) + days * 86_400_000).toISOString().slice(0, 10);

const dirs = [];
const tmp = () => { const dir = mkdtempSync(join(tmpdir(), 'catalogue-publish-')); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const bytes = (doc) => Buffer.from(JSON.stringify(doc));
const sha = (data) => createHash('sha256').update(data).digest('hex');
const now = '2026-10-25T12:34:56.000Z';
const commit = 'a'.repeat(40);
const nozzlePath = 'packages/app/src/data/nozzles.json';
const nozzleSnapshot = {
  generated: bundledDate, catalogueGenerated: checkedDay(-1), source: 'Manufacturer drawings', rule: 'Test rule', motors: [],
};
const committedNozzles = (data = nozzleSnapshot) => ({ status: 0, stdout: JSON.stringify(data) });
const readTestNozzles = () => committedNozzles();
const joinedInput = input => ({ ...input, ...joinCatalogueNozzles(input.motorsBytes, nozzleSnapshot) });
const env = { CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), AWS_ACCESS_KEY_ID: 'secret-id', AWS_SECRET_ACCESS_KEY: 'secret-key' };

it('joins Tripoli provenance and withholds it when the casing differs', () => {
  const row = { motorId: 'a', designation: 'I240', manufacturer: 'Cesaroni', casingDiameterMm: 38,
    exitSource: 'tripoli-sheet', exitConfidence: 'medium', confidenceNote: 'Tripoli Motor Testing data kept by Sue McMurray.',
    exitDiameterIn: .743, exitDiameterM: .018872, throatDiameterIn: .323, throatDiameterM: .008204 };
  const nozzles = { ...nozzleSnapshot, motors: [{ ...row, provenance: { exitFrom: 'Tripoli Motor Testing, 2000, Sue McMurray' } }] };
  const join = (availability, diameter) => {
    const input = inputs({ motors: [{ motorId: 'a', availability, diameter }] });
    return JSON.parse(joinCatalogueNozzles(input.motorsBytes, nozzles).motorsBytes);
  };
  const joined = join('OOP', 38);
  const { motorId: _id, ...publicRow } = row;
  expect(joined.motors[0].nozzle).toEqual(publicRow);
  expect(joined.nozzleData.count).toBe(1);
  expect(joined.source).toMatch(/Tripoli Motor Testing.*exitSource "tripoli-sheet"/);
  // The figure belongs to the motor record, so its availability does not matter.
  expect(join('regular', 38).motors[0].nozzle).toEqual(publicRow);
  expect(join('OOP', 54).motors[0]).not.toHaveProperty('nozzle');
});

it('Dec21:S10a-3 withholds and names a same-ID nozzle with a different casing diameter', () => {
  const input = inputs({ motors: [{ motorId: 'a', designation: 'F1', manufacturer: 'Maker', manufacturerAbbrev: 'Maker', diameter: 38 }] });
  const nozzles = { ...nozzleSnapshot, motors: [{ motorId: 'a', casingDiameterMm: 54 }] };
  const renamed = joinCatalogueNozzles(input.motorsBytes, { ...nozzles, motors: [{ motorId: 'a', manufacturer: 'Other', casingDiameterMm: 38 }] });
  expect(JSON.parse(renamed.motorsBytes).motors[0].nozzle).toMatchObject({ casingDiameterMm: 38 });
  const joined = joinCatalogueNozzles(input.motorsBytes, nozzles);
  expect(JSON.parse(joined.motorsBytes).motors[0]).not.toHaveProperty('nozzle');
  const plan = planPublication({ ...input, ...joined });
  expect(publicationSummary(plan, { ...input, ...joined,
    nozzleJoin: { ...joined, rawMotorsBytes: input.motorsBytes } })).toMatch(/Maker F1.*38 mm.*54 mm/);
  const second = { ...nozzles, motors: [...nozzles.motors, { motorId: 'b', casingDiameterMm: 54 }] };
  const twoMotors = inputs({ motors: [{ motorId: 'a', diameter: 38 }, { motorId: 'b', diameter: 38 }] });
  expect(() => joinCatalogueNozzles(twoMotors.motorsBytes, second)).toThrow(/2.*casing diameter/i);
});

it('S10a-b3 withholds an exit from a stale Loki case table row at the same diameter', () => {
  const nozzles = { ...nozzleSnapshot, motors: [{ motorId: 'a', caseFamily: '54/1200', casingDiameterMm: 54,
    exitSource: 'loki-case-table', exitDiameterIn: 1 }] };
  const joinCase = caseInfo => {
    const input = inputs({ motors: [{ motorId: 'a', designation: 'J300LR', diameter: 54, caseInfo }] });
    return { input, joined: joinCatalogueNozzles(input.motorsBytes, nozzles) };
  };
  expect(JSON.parse(joinCase('54 / 1200').joined.motorsBytes).motors[0]).toHaveProperty('nozzle.exitDiameterIn', 1);
  for (const caseInfo of ['54/2000', null]) {
    const { input, joined } = joinCase(caseInfo);
    expect(JSON.parse(joined.motorsBytes).motors[0]).not.toHaveProperty('nozzle');
    const plan = planPublication({ ...input, ...joined });
    expect(publicationSummary(plan, { ...input, ...joined, nozzleJoin: { ...joined, rawMotorsBytes: input.motorsBytes } }))
      .toMatch(/Nozzle withheld: .*J300LR.*54\/1200/);
  }
});

function inputs({ fetchedAt = '2026-10-25T00:00:00.000Z', sourceRunId = '123', generated = '2026-10-22', motors = [{ motorId: 'a', designation: 'F1', manufacturer: 'Maker' }], force = 1 } = {}) {
  return { motorsBytes: bytes({ generated, source: 'thrustcurve.org API v1', count: motors.length, fields: FULL_FIELDS, motors }),
    curvesBytes: bytes({ generated, catalogueGenerated: generated, complete: true, motors: 1, files: 1,
      curves: { a: [{ simfileId: 'file-a', format: 'RASP', source: 'cert', samples: [[0, 0], [1, force]] }] } }), commit, fetchedAt, sourceRunId };
}

it.each([{ format: undefined }, { source: 2 }, { simfileId: null }, { preferred: false }, { preferred: 'true' },
  { fileCreated: 20261022 }, { fileCreated: '2026-10-22' }])('refuses malformed simulator-file metadata %j before publishing', patch => {
  const input = inputs();
  const curves = JSON.parse(input.curvesBytes);
  Object.assign(curves.curves.a[0], patch);
  expect(() => planPublication({ ...input, curvesBytes: bytes(curves) })).toThrow(/simulator-file metadata/);
});
it('can flag legacy curve files without simulator-file IDs', () => {
  const input = inputs({ motors: [{ motorId: 'a', avgThrustN: 5, maxThrustN: 8 }] });
  const doc = JSON.parse(input.curvesBytes);
  doc.curves.a = [undefined, 'file-b'].map(simfileId =>
    ({ simfileId, source: 'cert', format: 'RASP', samples: [[0, 0], [1, 25]] }));
  doc.files = 2;
  const curvesBytes = bytes(doc);
  const { motorsBytes } = joinCatalogueNozzles(input.motorsBytes, nozzleSnapshot, curvesBytes);
  expect(JSON.parse(motorsBytes).motors[0].dataConflicts).toEqual([
    { code: 'CURVE_PEAK_ABOVE_MAX', text: "The curve peaks at 25 N against the record's 8 N maximum thrust." },
    { code: 'CURVE_PEAK_ABOVE_MAX', text: "The curve peaks at 25 N against the record's 8 N maximum thrust.", simfileId: 'file-b' },
  ]);
  expect(() => planPublication({ ...input, motorsBytes, curvesBytes })).not.toThrow();
});

it('refuses a stale bundle that includes a quarantined file', () => {
  const input = inputs();
  const curves = JSON.parse(input.curvesBytes);
  curves.curves.a[0].simfileId = QUARANTINED_CURVE_FILES[0].simfileId;
  expect(() => planPublication({ ...input, curvesBytes: bytes(curves) })).toThrow(/Quarantined simulator file/);
});

it('Dec21:S1e-b1 refuses publication of an id-less curve for a motor with a withheld file', () => {
  const { motorId } = QUARANTINED_CURVE_FILES[0];
  const input = inputs({ motors: [{ motorId }] });
  const doc = JSON.parse(input.curvesBytes);
  doc.curves = { [motorId]: [{ ...doc.curves.a[0], simfileId: undefined }] };
  const fetcher = vi.spyOn(globalThis, 'fetch');
  try {
    expect(() => planPublication({ ...input, curvesBytes: bytes(doc) })).toThrow(/simulator-file metadata/);
  } finally {
    const requestCount = fetcher.mock.calls.length;
    fetcher.mockRestore();
    expect(requestCount).toBe(0);
  }
});

it.each(['preferred', 'fileCreated', 'dataConflicts'])('publishes a change in %s alone', field => {
  const input = inputs();
  const curves = JSON.parse(input.curvesBytes);
  curves.curves.a[0].simfileId = '5f4294d20002e90000000001';
  input.curvesBytes = bytes(curves);
  const old = planPublication(input);
  const motors = JSON.parse(input.motorsBytes);
  if (field === 'dataConflicts') motors.motors[0].dataConflicts = [{ code: 'AVG_ABOVE_MAX', text: 'A conflict' }];
  else curves.curves.a[0][field] = field === 'preferred' ? true : '2020-08-23';
  const next = planPublication({ ...input, motorsBytes: bytes(motors), curvesBytes: bytes(curves),
    previousManifest: manifest(old), previousMotorsBytes: input.motorsBytes, previousCurvesBytes: input.curvesBytes });
  expect(next.changed).toBe(true);
  expect(next.uploads[0].bytes).toEqual(bytes(motors));
  expect(next.uploads[1].bytes).toEqual(bytes(curves));
});

it('preserves optional delay adjustability through the publication inputs', () => {
  const motors = [{ motorId: 'a', delayAdjustable: true }, { motorId: 'b', delayAdjustable: false }, { motorId: 'c' }];
  const joined = joinedInput(inputs({ motors }));
  expect(JSON.parse(joined.motorsBytes).motors).toEqual(motors);
  expect(() => planPublication(joined)).not.toThrow();
  for (const delayAdjustable of [null, 'false']) {
    const invalid = inputs({ motors: [{ motorId: 'a', delayAdjustable }] });
    expect(() => planPublication(invalid)).toThrow(/delayAdjustable/);
  }
});
const first = () => planPublication(inputs());
function manifest(plan = first(), publishedAt = '2026-10-22T12:00:00.000Z', history = []) {
  return { schema: 1, current: plan.snapshotId, publishedAt, commit, source: 'thrustcurve.org API v1, curated by MMRocket Sim (github.com/mtnmanak/mmrocket-sim)',
    snapshots: [{ ...plan.entry, fetchedAt: '2026-10-22T00:00:00.000Z', publishedAt }, ...history] };
}
function staged(plan = first()) { const dir = tmp(); stagePublication(plan, dir); return dir; }
const missing = (operation) => ({ status: 254, stderr: operation === 'get-object'
  ? 'An error occurred (NoSuchKey) when calling the GetObject operation: The specified key does not exist.'
  : 'An error occurred (404) when calling the HeadObject operation: Not Found' });
const ok = { status: 0, stdout: '{}', stderr: '' };
const response = (body, status = 200) => {
  const manifest = Buffer.from(body ?? '').toString('utf8').includes('"current"');
  const headers = new Headers({ 'Access-Control-Allow-Origin': '*',
    'Cache-Control': manifest ? 'public, max-age=300' : 'public, max-age=31536000, immutable' });
  return { ok: status === 200, status, headers, arrayBuffer: async () => Buffer.from(body) };
};
function streamed(chunks) {
  const cancel = vi.fn(async () => {});
  const read = vi.fn(async () => chunks.length ? { value: chunks.shift(), done: false } : { done: true });
  return { ...response(''), body: { getReader: () => ({ read, cancel }) }, read, cancel };
}

// Real command arguments drive this offline bucket: GET writes the requested local
// file and conditional PUTs enforce ETags/absence. No aws process or network runs.
function bucket(initial = [], intercept = () => undefined) {
  const objects = new Map(initial), calls = [];
  const etag = (key) => `"${sha(objects.get(key))}"`;
  const runCommand = vi.fn(async (cmd, args, options) => {
    calls.push([cmd, args, options]);
    const key = args[args.indexOf('--key') + 1], operation = args[1];
    const overridden = intercept({ key, operation, args, objects });
    if (overridden) return overridden;
    if (operation === 'head-object') return objects.has(key) ? { ...ok, stdout: JSON.stringify({
      ContentType: 'application/json; charset=utf-8', CacheControl: 'public, max-age=31536000, immutable' }) } : missing(operation);
    if (operation === 'get-object') {
      if (!objects.has(key)) return missing(operation);
      writeFileSync(args.at(-1), objects.get(key));
      return { ...ok, stdout: JSON.stringify({ ETag: etag(key) }) };
    }
    if (operation === 'put-object') {
      const match = args.indexOf('--if-match');
      if ((args.includes('--if-none-match') && objects.has(key)) || (match >= 0 && (!objects.has(key) || args[match + 1] !== etag(key)))) {
        return { status: 254, stderr: 'An error occurred (PreconditionFailed) when calling the PutObject operation: At least one precondition failed.' };
      }
      objects.set(key, readFileSync(args[args.indexOf('--body') + 1]));
      return ok;
    }
    throw new Error(`Unexpected command ${operation}`);
  });
  return { objects, calls, runCommand };
}
const puts = (b) => b.calls.filter(([, args]) => args[1] === 'put-object').map(([, args]) => args[args.indexOf('--key') + 1]);

describe('CAT-CHECKED', () => {
  function fixture() {
    const priorInput = inputs({ generated: bundledDate, fetchedAt: `${bundledDate}T00:00:00Z` });
    const prior = planPublication(priorInput);
    const live = { schema: 1, current: prior.snapshotId, snapshots: [{ ...prior.entry, publishedAt: `${bundledDate}T01:00:00Z` }], extension: { keep: true } };
    const next = { ...inputs({ generated: checkedDay(7), fetchedAt: `${checkedDay(7)}T12:00:00Z`, sourceRunId: '456' }),
      previousManifest: live, previousManifestBytes: bytes(live),
      previousMotorsBytes: priorInput.motorsBytes, previousCurvesBytes: priorInput.curvesBytes };
    return { live, next, plan: planPublication(next), now: `${checkedDay(8)}T00:00:00Z` };
  }
  it('Dec21:S10c-b5 does not list refresh bookkeeping as changed content for the approver', () => {
    const { next } = fixture();
    const motors = JSON.parse(next.motorsBytes), curves = JSON.parse(next.curvesBytes);
    const catalogueIdSha256 = catalogueIdHash(motors.motors);
    const input = { ...next, motorsBytes: bytes({ ...motors, catalogueIdSha256, advertisedSimulatorFiles: { a: 1 } }),
      curvesBytes: bytes({ ...curves, catalogueIdSha256 }) };
    const plan = planPublication(input);
    expect(plan.changed).toBe(false);
    expect(publicationSummary(plan, { ...input, hasPrevious: true })).toContain('Other content changes: none identified.');
  });
  it('Dec21:S10a-g14 preserves the checked PUT failure when its confirmation GET fails', async () => {
    const { live, plan, now } = fixture();
    let failed = false;
    const b = bucket([['manifest.json', bytes(live)]], ({ operation }) => {
      if (operation === 'put-object') {
        failed = true;
        return { status: 1, stderr: 'original checked PUT diagnostic' };
      }
      if (failed && operation === 'get-object') return { status: 1, stderr: 'confirmation GET diagnostic' };
    });
    await expect(uploadPublication(staged(plan), { env, now, runCommand: b.runCommand }))
      .rejects.toThrow('original checked PUT diagnostic');
  });
  it('records a no-change check in one conditional manifest PUT and verifies the retained objects', async () => {
    const { live, next, plan, now } = fixture();
    expect(plan.changed).toBe(false);
    expect(plan.checkedUpdate).toBe(true);
    expect(plan.uploads).toEqual([]);
    const b = bucket([['manifest.json', bytes(live)]]), dir = staged(plan);
    expect(await uploadPublication(dir, { env, now, runCommand: b.runCommand })).toBe('checked');
    expect(puts(b)).toEqual(['manifest.json']);
    const final = JSON.parse(b.objects.get('manifest.json'));
    expect(final).toEqual({ ...live, checkedAt: plan.input.fetchedAt, checkedRunId: '456' });
    const put = b.calls.find(([, args]) => args[1] === 'put-object')[1];
    expect(put[put.indexOf('--if-match') + 1]).toBe(`"${sha(bytes(live))}"`);
    const files = new Map([[plan.entry.motors.path, next.previousMotorsBytes], [plan.entry.curves.path, next.previousCurvesBytes]]);
    const fetchImpl = vi.fn(async url => {
      const key = new URL(url).pathname.slice(1);
      return response(files.get(key) ?? b.objects.get(key));
    });
    await verifyPublication(dir, { base: 'https://catalogue.example.invalid', fetchImpl });
    expect(fetchImpl.mock.calls.map(([url]) => new URL(url).pathname.slice(1)))
      .toEqual(['manifest.json', plan.entry.motors.path, plan.entry.curves.path]);
    expect(await uploadPublication(dir, { env, now, runCommand: b.runCommand })).toBe('already checked');
    expect(puts(b)).toEqual(['manifest.json']);
  });
  it('a real publication carries the same refresh provenance', async () => {
    const { next, live, now } = fixture();
    const plan = planPublication({ ...next, ...inputs({ generated: checkedDay(7), fetchedAt: next.fetchedAt, sourceRunId: '456', force: 2 }) });
    const b = bucket([['manifest.json', bytes(live)]]);
    await uploadPublication(staged(plan), { env, now, runCommand: b.runCommand });
    const final = JSON.parse(b.objects.get('manifest.json'));
    expect(final.checkedAt).toBe(next.fetchedAt);
    expect(final.checkedRunId).toBe('456');
  });
  it.each(['current', 'snapshots', 'extension', 'publishedAt'])('rejects checked-only changes to %s', key => {
    const { live, next, now } = fixture();
    expect(() => validateCheckUpdate(live, { ...live, checkedAt: next.fetchedAt, checkedRunId: '456', [key]: null }, now)).toThrow(/more than checked/);
  });
  it.each(['bad', 'old', 'future', 'run', 'stale'])('rejects %s check provenance before any PUT', async kind => {
    const { live, plan, now } = fixture();
    if (kind === 'bad') plan.input.fetchedAt = 'unreadable';
    if (kind === 'old') plan.input.fetchedAt = `${checkedDay(-1)}T00:00:00Z`;
    if (kind === 'future') plan.input.fetchedAt = `${checkedDay(9)}T00:00:00Z`;
    if (kind === 'run') plan.input.sourceRunId = 'oops';
    if (kind === 'stale') plan.input.fetchedAt = live.snapshots[0].fetchedAt;
    const b = bucket([['manifest.json', bytes(live)]]);
    await expect(uploadPublication(staged(plan), { env, now, runCommand: b.runCommand })).rejects.toThrow();
    expect(puts(b)).toEqual([]);
  });
  it('rejects a non-boolean staged checked-update verdict', () => {
    const { plan } = fixture();
    expect(() => readPublication(staged({ ...plan, checkedUpdate: 'true' }))).toThrow(/verdict/);
  });
  it.each(['moved', 'entry', 'etag', 'race'])('refuses %s live state without overwriting it', async kind => {
    const { live, plan, now } = fixture();
    if (kind === 'entry') plan.entry = { ...plan.entry, commit: 'b'.repeat(40) };
    const b = bucket([['manifest.json', bytes(kind === 'moved' ? { ...live, extension: false } : live)]], ({ operation, key, args, objects }) => {
      if (kind === 'etag' && operation === 'get-object') {
        writeFileSync(args.at(-1), objects.get(key)); return { ...ok, stdout: '{}' };
      }
      if (kind === 'race' && operation === 'put-object') {
        objects.set(key, bytes({ ...live, extension: 'raced' }));
        return { status: 254, stderr: 'PreconditionFailed' };
      }
    });
    await expect(uploadPublication(staged(plan), { env, now, runCommand: b.runCommand })).rejects.toThrow();
    if (kind !== 'race') expect(puts(b)).toEqual([]);
  });
  it('does not regress a newer checked date or publish stale changed data', () => {
    const { live, next } = fixture();
    live.checkedAt = `${checkedDay(8)}T00:00:00Z`; live.checkedRunId = '789';
    expect(planPublication({ ...next, previousManifestBytes: undefined }).checkedUpdate).toBe(false);
    expect(() => planPublication({ ...next, ...inputs({ generated: checkedDay(7), fetchedAt: next.fetchedAt, force: 2 }),
      previousManifestBytes: undefined })).toThrow(/not newer/);
  });
  it('accepts legacy snapshots with no fetchedAt', async () => {
    const { live, next, now } = fixture();
    delete live.snapshots[0].fetchedAt;
    const plan = planPublication({ ...next, previousManifestBytes: bytes(live) });
    const b = bucket([['manifest.json', bytes(live)]]);
    await expect(uploadPublication(staged(plan), { env, now, runCommand: b.runCommand })).resolves.toBe('checked');
    expect(puts(b)).toEqual(['manifest.json']);
  });
  it.each(['offset', 'zone-less', 'predates'])('R2-7 refuses %s timestamps at plan and staged upload', async kind => {
    const { next, now, live } = fixture();
    const fetchedAt = kind === 'offset' ? `${checkedDay(7)}T22:00:00-05:00`
      : kind === 'zone-less' ? `${checkedDay(7)}T12:00:00` : `${checkedDay(6)}T23:59:59Z`;
    const changedInput = { ...next, ...inputs({ generated: checkedDay(7), fetchedAt, force: 2 }) };
    expect(() => planPublication(changedInput)).toThrow(/UTC|predates/);
    const good = planPublication({ ...changedInput, fetchedAt: next.fetchedAt });
    const dir = staged(good);
    const raw = JSON.parse(readFileSync(join(dir, 'plan.json')));
    raw.entry.fetchedAt = fetchedAt;
    writeFileSync(join(dir, 'plan.json'), bytes(raw));
    const b = bucket([['manifest.json', bytes(live)]]);
    await expect(uploadPublication(dir, { env, now, runCommand: b.runCommand })).rejects.toThrow(/UTC|predates|checked date/);
    expect(puts(b)).toEqual([]);
  });
  it.each(['offset', 'zone-less', 'predates', 'future'])('R2-7 refuses %s checked-only timestamps', async kind => {
    const { live, next, now } = fixture();
    const checkedAt = kind === 'offset' ? `${checkedDay(7)}T22:00:00-05:00`
      : kind === 'zone-less' ? `${checkedDay(7)}T12:00:00`
        : `${checkedDay(kind === 'future' ? 9 : -1)}T00:00:00Z`;
    expect(() => validateCheckUpdate(live, { ...live, checkedAt, checkedRunId: next.sourceRunId }, now)).toThrow(/Invalid checked date/);
  });
  it('R2-7 refuses future changed-publication timestamps before writing any object', async () => {
    const { next, live, now } = fixture();
    const plan = planPublication({ ...next, ...inputs({ generated: checkedDay(7), fetchedAt: `${checkedDay(9)}T00:00:00Z`, force: 2 }) });
    const b = bucket([['manifest.json', bytes(live)]]);
    await expect(uploadPublication(staged(plan), { env, now, runCommand: b.runCommand })).rejects.toThrow(/Invalid checked date/);
    expect(puts(b)).toEqual([]);
  });
  it.each(['offset', 'zone-less', 'predates'])('R2-7 public verification refuses a %s checked receipt', async kind => {
    const { live, plan, now } = fixture();
    const dir = staged(plan), b = bucket([['manifest.json', bytes(live)]]);
    await uploadPublication(dir, { env, now, runCommand: b.runCommand });
    const final = JSON.parse(readFileSync(join(dir, 'uploaded-manifest.json')));
    final.checkedAt = kind === 'offset' ? `${checkedDay(7)}T22:00:00-05:00`
      : kind === 'zone-less' ? `${checkedDay(7)}T12:00:00` : `${checkedDay(-1)}T00:00:00Z`;
    const body = bytes(final);
    writeFileSync(join(dir, 'uploaded-manifest.json'), body);
    writeFileSync(join(dir, 'uploaded.json'), bytes({ snapshotId: final.current, sha256: sha(body) }));
    const fetchImpl = vi.fn();
    await expect(verifyPublication(dir, { base: 'https://example.invalid', fetchImpl })).rejects.toThrow(/Invalid uploaded checked-date receipt/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

it('prunes unneeded manifest history but retains explicit reader pins and the previous current', async () => {
  const previous = manifest();
  const copy = id => ({ ...previous.snapshots[0], id,
    motors: { ...previous.snapshots[0].motors, path: `v1/${id}/motors.json` },
    curves: { ...previous.snapshots[0].curves, path: `v1/${id}/motorCurves.json` } });
  previous.snapshots.push(copy('2026-10-20'), copy('2026-10-19'));
  for (let i = 2; i < 400; i++) previous.snapshots.push(copy(`2026-10-18.${i}`));
  previous.retainedSnapshotIds = ['2026-10-19'];
  const plan = planPublication({ ...inputs({ generated: '2026-10-23', force: 2 }), previousManifest: previous, previousManifestBytes: bytes(previous) });
  const b = bucket([['manifest.json', bytes(previous)]]);
  const { final } = await uploaded(plan, b);
  expect(JSON.parse(final).snapshots.map(s => s.id)).toEqual(['2026-10-23', '2026-10-22', '2026-10-19']);
  expect(JSON.parse(final).retainedSnapshotIds).toEqual(['2026-10-19']);
  expect(final.length).toBeLessThan(256 * 1024);
  expect(b.calls.every(([, args]) => args[1] !== 'delete-object')).toBe(true);
});

it('refuses missing reader pins instead of silently discarding them', () => {
  const previous = manifest();
  previous.retainedSnapshotIds = ['2020-01-01'];
  expect(() => validatePreviousManifest(previous)).toThrow(/retained snapshot ids/);
});

it('refuses an oversized retained manifest before any object PUT', async () => {
  const pin = planPublication(inputs({ generated: '2026-10-21' })).entry;
  const previous = { ...manifest(first(), undefined, [pin]), retainedSnapshotIds: [pin.id], notice: '' };
  previous.notice = 'x'.repeat(256 * 1024 - bytes(previous).length - 1);
  expect(bytes(previous).length).toBeLessThan(256 * 1024);
  const plan = planPublication({ ...inputs({ force: 2 }), previousManifest: previous, previousManifestBytes: bytes(previous) });
  const b = bucket([['manifest.json', bytes(previous)]]);
  await expect(uploadPublication(staged(plan), { env, now, runCommand: b.runCommand })).rejects.toThrow(/256 KiB/);
  expect(puts(b)).toEqual([]);
  expect(b.objects.get('manifest.json')).toEqual(bytes(previous));
});
async function uploaded(plan = first(), b = bucket()) {
  const dir = staged(plan);
  await uploadPublication(dir, { env, now, runCommand: b.runCommand });
  return { dir, b, final: readFileSync(join(dir, 'uploaded-manifest.json')) };
}

it('plans beyond pruned same-day IDs and publishes the ID named in the summary', async () => {
  const base = first();
  const old = manifest();
  old.current = `${base.snapshotId}.3`;
  old.snapshots[0] = { ...old.snapshots[0], id: old.current,
    motors: { ...old.snapshots[0].motors, path: `v1/${old.current}/motors.json` },
    curves: { ...old.snapshots[0].curves, path: `v1/${old.current}/motorCurves.json` } };
  const args = inputs({ force: 2 });
  const plan = planPublication({ ...args, previousManifest: old, previousManifestBytes: bytes(old) });
  const b = bucket([['manifest.json', bytes(old)], ...base.uploads.map(u => [u.key, u.bytes])]);
  const { final } = await uploaded(plan, b);
  expect(plan.snapshotId).toBe(`${base.snapshotId}.4`);
  expect(JSON.parse(final).current).toBe(plan.snapshotId);
  expect(publicationSummary(plan, args)).toContain(`NEW snapshot: ${plan.snapshotId};`);
});

it('explains how to recover an incomplete bundle before publication', () => {
  const args = inputs();
  const curves = JSON.parse(args.curvesBytes);
  delete curves.complete;
  expect(() => planPublication({ ...args, curvesBytes: bytes(curves) }))
    .toThrow(/Run again WITHOUT --allow-partial before publishing/);
});

describe('planPublication and contentHash', () => {
  it('Dec21:S10c-b5 refuses a stamped catalogue paired with a different bundle stamp', () => {
    const input = inputs();
    const motors = JSON.parse(input.motorsBytes);
    const curves = JSON.parse(input.curvesBytes);
    expect(() => planPublication({ ...input,
      motorsBytes: bytes({ ...motors, catalogueIdSha256: catalogueIdHash(motors.motors) }),
      curvesBytes: bytes({ ...curves, catalogueIdSha256: catalogueIdHash([{ motorId: 'different' }]) }),
    })).toThrow(/Pair mismatch/);
  });

  it.each(['catalogueIdSha256', 'advertisedSimulatorFiles'])('Dec21:S10c-b5 excludes root %s from publication content', field => {
    const base = { generated: 'fixture date', motors: [{ motorId: 'a' }] };
    const bookkeeping = { catalogueIdSha256: 'a'.repeat(64), advertisedSimulatorFiles: { a: 1 } };
    expect(contentHash(bytes({ ...base, [field]: bookkeeping[field] }))).toBe(contentHash(bytes(base)));
  });

  function curveInputs(filesByMotor) {
    const input = inputs({ motors: Object.keys(filesByMotor).map(motorId => ({ motorId, designation: 'F1' })) });
    const curves = JSON.parse(input.curvesBytes);
    return { ...input, curvesBytes: bytes({ ...curves, curves: filesByMotor,
      motors: Object.keys(filesByMotor).length, files: Object.values(filesByMotor).reduce((n, files) => n + files.length, 0) }) };
  }
  const fileA = { simfileId: 'file-a', source: 'cert', format: 'RASP', samples: [[0, 0], [1, 1]] };
  const fileB = { ...fileA, simfileId: 'file-b', samples: [[0, 0], [1, 2]] };
  function compareCurves(before, after, extra = {}) {
    return planPublication({ ...after, previousManifest: manifest(planPublication(before)),
      previousMotorsBytes: before.motorsBytes, previousCurvesBytes: before.curvesBytes, ...extra });
  }

  it.each([false, true])('CAT-ORDER: ignores only file order and counts affected motors (anonymous files: %s)', anonymous => {
    const files = anonymous ? [fileA, fileB].map(({ simfileId: _id, ...file }) => file) : [fileA, fileB];
    const before = curveInputs({ a: files, b: files, c: files });
    const after = curveInputs({ a: [...files].reverse(), b: [...files].reverse(), c: files });
    // Generation clocks still do not count as a data change.
    const curves = JSON.parse(after.curvesBytes);
    after.curvesBytes = bytes({ ...curves, generated: '2026-10-23' });
    const plan = compareCurves(before, after);
    expect(plan.changed).toBe(false);
    expect(plan.checkedUpdate).toBe(true);
    expect(plan.uploads).toEqual([]);
    expect(readPublication(staged(plan)).changed).toBe(false);
    expect(contentHash(before.curvesBytes)).not.toBe(contentHash(after.curvesBytes));
    const summary = publicationSummary(plan, { ...after, previousMotorsBytes: before.motorsBytes,
      previousCurvesBytes: before.curvesBytes, hasPrevious: true });
    expect(summary).toContain('Only curve file order changed for 2 motors; nothing is published.');
    expect(summary).toContain('Curves: 0 motors changed');
    expect(summary).toContain('Other content changes: none identified.');
  });

  it.each([
    ['sample revised', [fileB, { ...fileA, samples: [[0, 0], [1, 3]] }]],
    ['metadata revised', [fileB, { ...fileA, source: 'user' }]],
    ['file added', [fileB, fileA, { ...fileA, simfileId: 'file-c' }]],
    ['file removed', [fileB]],
    ['file identity revised', [fileB, { ...fileA, simfileId: 'file-c' }]],
    ['duplicate identity revised', [fileB, { ...fileB, source: 'user' }]],
  ])('CAT-ORDER: publishes fetched bytes when order changes with %s', (_reason, files) => {
    const before = curveInputs({ a: [fileA, fileB] }), after = curveInputs({ a: files });
    const plan = compareCurves(before, after);
    expect(plan.changed).toBe(true);
    expect(plan.uploads[1].bytes).toEqual(after.curvesBytes);
    expect(plan.entry.curves.contentSha256).toBe(contentHash(after.curvesBytes));
    expect(publicationSummary(plan, { ...after, previousCurvesBytes: before.curvesBytes, hasPrevious: true }))
      .not.toContain('nothing is published');
  });

  it('CAT-ORDER: keeps identical inputs unchanged and motor order, roots, and nested arrays strict', () => {
    const before = curveInputs({ a: [fileA, fileB], b: [fileA, fileB] });
    expect(compareCurves(before, before).changed).toBe(false);
    const after = curveInputs({ a: [fileB, fileA], b: [fileA, fileB] });
    const motorDoc = JSON.parse(after.motorsBytes), curveDoc = JSON.parse(after.curvesBytes);
    for (const patch of [
      { motorsBytes: bytes({ ...motorDoc, motors: [...motorDoc.motors].reverse() }) },
      { curvesBytes: bytes({ ...curveDoc, future: 'new field' }) },
      { curvesBytes: bytes({ ...curveDoc, curves: { ...curveDoc.curves,
        a: [fileB, { ...fileA, samples: [...fileA.samples].reverse() }] } }) },
    ]) expect(compareCurves(before, { ...after, ...patch }).changed).toBe(true);
    for (const files of [[fileA, fileB], [fileB, fileA]]) {
      const changedMotors = curveInputs({ a: files });
      expect(compareCurves(before, changedMotors).changed).toBe(true);
      expect(compareCurves(changedMotors, before).changed).toBe(true);
    }
    expect(compareCurves(before, after, { previousSnapshotUnavailable: true }).changed).toBe(true);
    expect(compareCurves(before, after, { previousCurvesBytes: undefined }).changed).toBe(true);
    expect(() => compareCurves(before, after, { previousCurvesBytes: bytes({}) })).toThrow(/sha256 mismatch/);
  });

  it.each([undefined, ''])('R2-2 CAT-ORDER: compares every anonymous file and repeated identity in full (anonymous id %s)', anonymousId => {
    const anonymous = [fileA, fileB].map(file => ({ ...file, simfileId: anonymousId }));
    const before = curveInputs({ a: anonymous });
    const swapped = curveInputs({ a: [...anonymous].reverse() });
    const unchanged = compareCurves(before, swapped);
    expect(unchanged.changed).toBe(false);
    const summary = publicationSummary(unchanged, { ...swapped, previousMotorsBytes: before.motorsBytes,
      previousCurvesBytes: before.curvesBytes, hasPrevious: true });
    expect(summary).toContain('Only curve file order changed for 1 motor; nothing is published.');
    expect(summary).toContain('Curves: 0 motors changed');
    expect(summary).toContain('Other content changes: none identified.');
    for (const files of [
      [anonymous[1], { ...anonymous[0], source: 'user' }],
      [anonymous[1]],
      [anonymous[1], anonymous[0], { ...anonymous[0], source: 'user' }],
    ]) {
      const revised = curveInputs({ a: files });
      const plan = compareCurves(before, revised);
      expect(plan.changed).toBe(true);
      const text = publicationSummary(plan, { ...revised, previousMotorsBytes: before.motorsBytes,
        previousCurvesBytes: before.curvesBytes, hasPrevious: true });
      expect(text).toContain('Curves: 1 motors changed');
      expect(text).toContain('Motors with simfile ids added/removed: 1;');
    }
    const duplicate = { ...fileB, simfileId: fileA.simfileId };
    const repeated = curveInputs({ a: [fileA, duplicate] });
    const reversed = curveInputs({ a: [duplicate, fileA] });
    const reordered = compareCurves(repeated, reversed);
    expect(reordered.changed).toBe(false);
    const reorderedSummary = publicationSummary(reordered, { ...reversed, previousMotorsBytes: repeated.motorsBytes,
      previousCurvesBytes: repeated.curvesBytes, hasPrevious: true });
    expect(reorderedSummary).toContain('Only curve file order changed for 1 motor; nothing is published.');
    expect(reorderedSummary).toContain('Curves: 0 motors changed');
    expect(reorderedSummary).toContain('Other content changes: none identified.');
    for (const [files, sampleChanges] of [
      [[{ ...fileA, source: 'user' }, duplicate], 0],
      [[fileA, { ...duplicate, source: 'user' }], 0],
      [[{ ...fileA, samples: [[0, 0], [1, 3]] }, duplicate], 1],
    ]) {
      const revised = curveInputs({ a: files });
      const plan = compareCurves(repeated, revised);
      expect(plan.changed).toBe(true);
      const text = publicationSummary(plan, { ...revised, previousMotorsBytes: repeated.motorsBytes,
        previousCurvesBytes: repeated.curvesBytes, hasPrevious: true });
      expect(text).toContain('Curves: 1 motors changed');
      expect(text).toContain(`Motors with existing simfile samples changed: ${sampleChanges};`);
      expect(text).toContain(`Motors with other file metadata changed: ${1 - sampleChanges};`);
    }
    for (const [oldFiles, files] of [[[fileA], [fileA, fileA]], [[fileA, fileA], [fileA]]]) {
      const old = curveInputs({ a: oldFiles }), next = curveInputs({ a: files });
      const plan = compareCurves(old, next);
      expect(plan.changed).toBe(true);
      const text = publicationSummary(plan, { ...next, previousMotorsBytes: old.motorsBytes,
        previousCurvesBytes: old.curvesBytes, hasPrevious: true });
      expect(text).toContain('Curves: 1 motors changed');
      expect(text).toContain('Motors with simfile ids added/removed: 1;');
      expect(text).toContain('Motors with existing simfile samples changed: 0;');
    }
  });

  it('CAT-ORDER: emits changed=false and the file-order summary through the plan CLI', async () => {
    const before = joinedInput(curveInputs({ a: [fileA, fileB] })), after = curveInputs({ a: [fileB, fileA] });
    const dir = tmp(), out = join(dir, 'plan'), summary = join(dir, 'summary.md');
    const documents = { motors: after.motorsBytes, curves: after.curvesBytes,
      previous: bytes(manifest(planPublication(before))), 'previous-motors': before.motorsBytes,
      'previous-curves': before.curvesBytes };
    const fileArgs = Object.entries(documents).flatMap(([key, data]) => {
      const file = join(dir, `${key}.json`); writeFileSync(file, data); return [`--${key}`, file];
    });
    const stdout = vi.fn(), stderr = vi.fn(), fetchImpl = vi.fn();
    expect(await main(['plan', ...fileArgs, '--out', out, '--summary', summary, '--commit', commit,
      '--source-run-id', after.sourceRunId, '--fetched-at', after.fetchedAt], {
      env: {}, stdout, stderr, fetchImpl, runCommand: readTestNozzles,
    })).toBe(0);
    expect(stdout).toHaveBeenCalledWith(`changed=false\nsnapshot=${JSON.parse(documents.previous).current}\nupdate=true\nreview=false\n`);
    expect(readPublication(out).uploads).toEqual([]);
    expect(readFileSync(summary, 'utf8')).toContain('Only curve file order changed for 1 motor; nothing is published.');
    expect(stderr).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([['motorsBytes', MOTORS_MAX_BYTES], ['curvesBytes', CURVES_MAX_BYTES]])(
    'enforces the browser byte boundary for %s during planning and staged validation', (kind, limit) => {
      const args = inputs();
      const padded = Buffer.concat([args[kind], Buffer.alloc(limit - args[kind].length, 32)]);
      expect(() => planPublication({ ...args, [kind]: padded })).not.toThrow();
      const oversized = Buffer.concat([padded, Buffer.from(' ')]);
      expect(() => planPublication({ ...args, [kind]: oversized })).toThrow(/size limit/);
      const plan = first();
      const index = kind === 'motorsBytes' ? 0 : 1;
      plan.uploads[index].bytes = oversized;
      plan.entry[index === 0 ? 'motors' : 'curves'].bytes = oversized.length;
      plan.entry[index === 0 ? 'motors' : 'curves'].sha256 = sha(oversized);
      expect(() => readPublication(staged(plan))).toThrow(/size limit/);
      const unchanged = { ...first(), changed: false, uploads: [] };
      unchanged.entry[index === 0 ? 'motors' : 'curves'].bytes = oversized.length;
      expect(() => readPublication(staged(unchanged))).toThrow(/size limit/);
    });
  it('forwards verify retry count and delay through the CLI', async () => {
    const { dir } = await uploaded();
    const fetchImpl = vi.fn(async () => response('', 503));
    const sleep = vi.fn();
    expect(await main(['verify', '--plan', dir, '--base', 'https://example.test'], {
      fetchImpl, sleep, attempts: 2, delayMs: 17, stderr: () => {},
    })).toBe(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep.mock.calls).toEqual([[17]]);
  });
  it.each(['constructor', 'toString', '__proto__'])('diffs own curve keys safely: %s', id => {
    const args = inputs();
    const one = bytes({ curves: { [id]: [{ simfileId: 'f', samples: [[0, 0], [1, 1]] }] } });
    const empty = bytes({ curves: {} });
    for (const [previousCurvesBytes, curvesBytes] of [[empty, one], [one, empty]]) {
      expect(publicationSummary(first(), { ...args, curvesBytes, previousCurvesBytes })).toContain(id);
    }
  });
  it('R2: refuses older/equal fetch times at PLAN and UPLOAD, including legacy generated dates', async () => {
    const previousManifest = manifest();
    previousManifest.snapshots[0].fetchedAt = '2026-10-25T00:00:00.000Z';
    for (const fetchedAt of ['2026-10-24T23:59:59Z', '2026-10-25T00:00:00.000Z']) {
      expect(() => planPublication({ ...inputs({ force: 2, fetchedAt }), previousManifest })).toThrow(/not newer/);
      // A tampered/replayed plan with an accurate live base must also refuse.
      const plan = first(); plan.baseManifestSha256 = sha(bytes(previousManifest)); plan.entry.fetchedAt = fetchedAt;
      const b = bucket([['manifest.json', bytes(previousManifest)]]);
      await expect(uploadPublication(staged(plan), { env, runCommand: b.runCommand })).rejects.toThrow(/not newer/);
      expect(puts(b)).toEqual([]);
    }
    delete previousManifest.snapshots[0].fetchedAt;
    expect(() => planPublication({ ...inputs({ force: 2, fetchedAt: '2026-10-21T12:00:00Z' }), previousManifest })).toThrow(/not newer/);
    expect(() => planPublication({ ...inputs({ force: 2, fetchedAt: '2026-10-26T12:00:00Z' }), previousManifest })).toThrow(/not newer/);
    expect(planPublication({ ...inputs({ generated: '2026-10-23', force: 2, fetchedAt: '2026-10-23T12:00:00Z' }), previousManifest }).changed).toBe(true);
    const legacyPlan = first(); legacyPlan.baseManifestSha256 = sha(bytes(previousManifest));
    const legacyBucket = bucket([['manifest.json', bytes(previousManifest)]]);
    await expect(uploadPublication(staged(legacyPlan), { env, runCommand: legacyBucket.runCommand })).rejects.toThrow(/not newer/);
    expect(puts(legacyBucket)).toEqual([]);
    for (const patch of [{ sourceRunId: undefined }, { sourceRunId: '../2' }, { fetchedAt: 'invalid' }, { fetchedAt: undefined }]) {
      expect(() => planPublication({ ...inputs(), ...patch })).toThrow(/sourceRunId and fetchedAt/);
    }
  });

  it('K14: excludes root run dates, retaining other content fields and nested dates', () => {
    const doc = { generated: 'old', catalogueGenerated: 'old', source: 'src', fields: ['x'], count: 1,
      complete: true, files: 1, future: 'keep', motors: [{ generated: 'nested' }] };
    expect(contentHash(bytes(doc))).toBe(contentHash(bytes({ ...doc, generated: 'new', catalogueGenerated: 'new' })));
    for (const key of ['source', 'fields', 'count', 'complete', 'files', 'future']) {
      const changed = { ...doc }; delete changed[key];
      expect(contentHash(bytes(changed))).not.toBe(contentHash(bytes(doc)));
    }
    expect(contentHash(bytes({ ...doc, motors: [{ generated: 'changed' }] }))).not.toBe(contentHash(bytes(doc)));
    const previousManifest = manifest();
    for (const [kind, patch] of [['motors', { source: 'new' }], ['motors', { fields: [...FULL_FIELDS].reverse() }], ['curves', { source: 'new' }]]) {
      const input = inputs(), key = `${kind}Bytes`;
      input[key] = bytes({ ...JSON.parse(input[key]), ...patch });
      expect(planPublication({ ...input, previousManifest }).changed).toBe(true);
    }
  });
  it('stages only immutable exact bytes, one entry and the base, without a future manifest or publication time', () => {
    const input = inputs(), plan = planPublication(input);
    expect(plan).toMatchObject({ changed: true, snapshotId: '2026-10-22', baseManifestSha256: 'absent', entry: { commit } });
    expect(plan).not.toHaveProperty('manifest');
    expect(plan.entry).not.toHaveProperty('publishedAt');
    expect(plan.uploads.map((u) => u.key)).toEqual(['v1/2026-10-22/motors.json', 'v1/2026-10-22/motorCurves.json']);
    expect(plan.uploads.every((u) => u.contentType === 'application/json; charset=utf-8'
      && u.cacheControl === 'public, max-age=31536000, immutable')).toBe(true);
    expect(plan.uploads.map((u) => u.bytes)).toEqual([input.motorsBytes, input.curvesBytes]);
    expect(plan.entry.motors).toEqual({ path: plan.uploads[0].key, bytes: input.motorsBytes.length, sha256: sha(input.motorsBytes),
      contentSha256: contentHash(input.motorsBytes), count: 1, generated: '2026-10-22' });
    expect(plan.entry.curves).toEqual({ path: plan.uploads[1].key, bytes: input.curvesBytes.length, sha256: sha(input.curvesBytes),
      contentSha256: contentHash(input.curvesBytes), motors: 1, files: 1, generated: '2026-10-22', catalogueGenerated: '2026-10-22' });
  });

  it('F5: dates/formatting only do not request publication, while rows and existing samples do', () => {
    const previousManifest = manifest();
    for (const input of [inputs(), inputs({ generated: '2026-10-29', fetchedAt: '2026-10-29T12:00:00Z' }), { ...inputs(), motorsBytes: Buffer.concat([inputs().motorsBytes, Buffer.from('\n')]) }]) {
      const plan = planPublication({ ...input, previousManifest });
      expect(plan.changed).toBe(false);
      expect(plan.uploads).toEqual([]);
    }
    expect(planPublication({ ...inputs({ force: 2 }), previousManifest }).changed).toBe(true);
    expect(planPublication({ ...inputs({ motors: [{ motorId: 'a', designation: 'F2' }] }), previousManifest }).changed).toBe(true);
    const withUpdate = inputs({ motors: [{ motorId: 'a', updatedOn: '2026-10-22' }] });
    expect(planPublication({ ...withUpdate, previousManifest }).changed).toBe(true);
    expect(contentHash(bytes({ generated: 'one', catalogueGenerated: 'two', data: { b: 2, a: 1 } })))
      .toBe(contentHash(bytes({ data: { a: 1, b: 2 }, generated: 'three', catalogueGenerated: 'four' })));
  });

  it('compares legacy manifests with verified prior bytes and records the EXACT base bytes', () => {
    const previousManifest = manifest();
    delete previousManifest.snapshots[0].motors.contentSha256;
    delete previousManifest.snapshots[0].curves.contentSha256;
    const previousManifestBytes = Buffer.from(`${JSON.stringify(previousManifest)}\n\n`);
    const plan = planPublication({ ...inputs({ generated: '2026-10-29', fetchedAt: '2026-10-29T12:00:00Z' }), previousManifest, previousManifestBytes,
      previousMotorsBytes: inputs().motorsBytes, previousCurvesBytes: inputs().curvesBytes });
    expect(plan.changed).toBe(false);
    expect(plan.baseManifestSha256).toBe(sha(previousManifestBytes));
    expect(planPublication({ ...inputs({ generated: '2026-10-29', fetchedAt: '2026-10-29T12:00:00Z' }), previousManifest }).changed).toBe(true);
    expect(() => planPublication({ ...inputs(), previousManifest, previousManifestBytes: bytes({}) })).toThrow(/bytes differ/);
    expect(() => planPublication({ ...inputs(), previousManifest, previousMotorsBytes: bytes({}) })).toThrow(/sha256/);
  });

  it('never reuses historical ids and never mutates the base', () => {
    let previousManifest = manifest();
    for (let n = 2; n <= 12; n++) {
      const original = structuredClone(previousManifest);
      const plan = planPublication({ ...inputs({ force: n }), previousManifest });
      expect(plan.snapshotId).toBe(`2026-10-22.${n}`);
      expect(previousManifest).toEqual(original);
      previousManifest = manifest(plan, now, previousManifest.snapshots);
    }
    expect(planPublication({ ...inputs({ generated: '2026-10-23', force: 20 }), previousManifest }).snapshotId).toBe('2026-10-23');
  });

  it('K25: refuses alien curve motor ids, motor/file counts, mismatched dates and incomplete pairs', () => {
    const input = inputs(), curves = JSON.parse(input.curvesBytes);
    for (const patch of [{ catalogueGenerated: '2026-10-21' }, { generated: 'invalid' }, { complete: false },
      { motors: 2 }, { files: 2 }, { curves: { a: {} } }, { curves: { alien: curves.curves.a } }]) {
      expect(() => planPublication({ ...input, curvesBytes: bytes({ ...curves, ...patch }) })).toThrow();
    }
    expect(() => planPublication(inputs({ generated: '2026-02-30' }))).toThrow(/Invalid/);
    const motors = JSON.parse(input.motorsBytes);
    expect(() => planPublication({ ...input, motorsBytes: bytes({ ...motors, count: 5 }) })).toThrow(/Invalid/);
    expect(() => planPublication({ ...input, commit: '' })).toThrow(/commit/);
    expect(() => planPublication({ ...input, sourceAttempt: '../1' })).toThrow(/Invalid source attempt/);
  });
});

describe('Round 3 replay, summary and PUT recovery', () => {
  it('T6/T7: whole-workflow replay is green and says already published; no-change input provenance remains visible', () => {
    const input = { ...inputs(), sourceAttempt: '1' }, old = planPublication(input);
    const previousManifest = { schema: 1, current: old.snapshotId, snapshots: [{ ...old.entry, publishedAt: now }] };
    const plan = planPublication({ ...input, previousManifest });
    expect(plan).toMatchObject({ changed: false, alreadyPublished: true });
    const summary = publicationSummary(plan, { ...input, hasPrevious: true });
    expect(summary).toContain('already published as 2026-10-22');
    expect(summary).not.toContain('NEW snapshot');
    expect(summary).toContain('https://github.com/mtnmanak/mmrocket-sim/actions/runs/123');
    expect(summary).toContain('artifact attempt 1');
    expect(summary).toContain('https://github.com/mtnmanak/mmrocket-sim/commit/' + commit);
    expect(summary).toContain('Artifact created_at: 2026-10-25T00:00:00.000Z');
    const noChange = planPublication({ ...input, sourceRunId: '999', sourceAttempt: '2', fetchedAt: '2026-10-26T00:00:00Z', previousManifest });
    const text = publicationSummary(noChange, { ...input, hasPrevious: true });
    expect(text).toContain('actions/runs/999'); expect(text).toContain('artifact attempt 2');
    expect(text).not.toContain('NEW snapshot');
    const firstSummary = publicationSummary(old, input);
    expect(firstSummary).toContain('Catalogue rows: 1 added');
    expect(firstSummary).toContain('final snapshot id may gain a suffix');
    expect(firstSummary).toContain(`Input sha256: motors ${sha(input.motorsBytes)}; curves ${sha(input.curvesBytes)}`);
  });

  it('T6: snapshot PUT lost replies (exit failure or throw) re-check bytes AND headers before continuing', async () => {
    for (const thrown of [false, true]) for (const index of [0, 1]) {
      const plan = first(), target = plan.uploads[index];
      const b = bucket([], ({ operation, key, args, objects }) => {
        if (operation === 'put-object' && key === target.key) {
          objects.set(key, readFileSync(args[args.indexOf('--body') + 1]));
          if (thrown) throw new Error('lost PUT reply');
          return { status: 254, stderr: '(412) PreconditionFailed' };
        }
      });
      await uploaded(plan, b);
      expect(puts(b).at(-1)).toBe('manifest.json');
      const at = b.calls.findIndex(([, args]) => args[1] === 'put-object' && args.includes(target.key));
      expect(b.calls.slice(at + 1, at + 3).map(([, args]) => args[1])).toEqual(['head-object', 'get-object']);
    }
    for (const mismatch of ['bytes', 'headers', 'get-failure']) {
      const plan = first(), key = plan.uploads[0].key; let failed = false;
      const b = bucket([], ({ operation, key: target, args, objects }) => {
        if (target !== key) return;
        if (operation === 'put-object') {
          failed = true; objects.set(key, mismatch === 'bytes' ? bytes({ wrong: true }) : readFileSync(args[args.indexOf('--body') + 1]));
          return { status: 1, stderr: 'original PUT failed' };
        }
        if (failed && operation === 'head-object' && mismatch === 'headers') return { ...ok, stdout: '{"ContentType":"text/plain"}' };
        if (failed && operation === 'get-object' && mismatch === 'get-failure') throw new Error('GET failed');
      });
      await expect(uploadPublication(staged(plan), { env, runCommand: b.runCommand })).rejects.toThrow('original PUT failed');
      expect(b.objects.has('manifest.json')).toBe(false);
    }
  });

  it('T6: preserves the manifest PUT diagnostic if its confirmation GET also fails', async () => {
    let failed = false;
    const b = bucket([], ({ operation, key }) => {
      if (key !== 'manifest.json') return;
      if (operation === 'put-object') { failed = true; return { status: 1, stderr: 'original manifest PUT diagnostic' }; }
      if (failed && operation === 'get-object') throw new Error('confirmation GET failed');
    });
    await expect(uploadPublication(staged(), { env, runCommand: b.runCommand })).rejects.toThrow('original manifest PUT diagnostic');
  });
});

describe('validatePreviousManifest', () => {
  it('K17: only undefined means absent; null, primitives, unknown schemas and malformed history refuse', () => {
    expect(validatePreviousManifest(undefined)).toBeUndefined();
    expect(validatePreviousManifest(manifest())).toBeUndefined();
    for (const value of [null, 0, 1, false, 'text', []]) expect(() => validatePreviousManifest(value)).toThrow(/object/);
    for (const schema of [0, 2, undefined]) expect(() => validatePreviousManifest({ schema })).toThrow(/Unknown previous manifest schema/);
    const badCurrent = manifest(); badCurrent.current = '2026-10-23';
    expect(() => validatePreviousManifest(badCurrent)).toThrow(/missing/);
    const badPath = manifest(); badPath.snapshots[0].motors.path = '../secret';
    expect(() => validatePreviousManifest(badPath)).toThrow(/metadata/);
    const duplicate = manifest(); duplicate.snapshots.push(duplicate.snapshots[0]);
    expect(() => validatePreviousManifest(duplicate)).toThrow(/duplicate/);
  });
});

describe('freezeInputs, publicationSummary, stagePublication and readPublication', () => {
  it('R7: pins curves-only samples, metadata-only changes and unavailable row/curve verdicts', () => {
    const old = inputs(), prior = manifest();
    const summary = (input, evidence = { previousMotorsBytes: old.motorsBytes, previousCurvesBytes: old.curvesBytes }) =>
      publicationSummary(planPublication({ ...input, previousManifest: prior, previousSnapshotUnavailable: true }),
        { ...input, ...evidence, hasPrevious: true });
    const changed = inputs({ force: 2 });
    expect(summary(changed)).toContain('Catalogue rows: 0 changed · Curves: 1 motors changed · Dates only: no');
    const metadata = JSON.parse(old.curvesBytes); metadata.curves.a[0].digests = ['changed'];
    const text = summary({ ...old, curvesBytes: bytes(metadata) });
    expect(text).toContain('Curves: 1 motors changed · Dates only: no');
    expect(text).toContain('Motors with other file metadata changed: 1; first 20 ids: a.');
    // Legacy evidence really is unknown without either bytes or content hashes.
    const plan = first();
    expect(publicationSummary(plan, { ...changed, hasPrevious: true })).toContain(
      'Catalogue rows: UNAVAILABLE changed · Curves: UNAVAILABLE motors changed · Dates only: unknown');
    expect(publicationSummary(plan, { ...changed, previousMotorsBytes: old.motorsBytes, hasPrevious: true })).toContain(
      'Catalogue rows: 0 changed · Curves: UNAVAILABLE motors changed · Dates only: unknown');
    expect(summary(old, {})).toContain('Content vs recorded hash: motors unchanged, curves unchanged (identical content)');
    expect(summary(old, {})).toContain('Dates only: n/a (identical bytes)');
    const lines = summary(changed).trim().split('\n').filter(Boolean);
    expect(lines).toContain('- LIVE snapshot: 2026-10-22; fetched: 2026-10-22T00:00:00.000Z.');
    expect(lines).toContain('- NEW snapshot: 2026-10-22.2; fetched: 2026-10-25T00:00:00.000Z.');
    expect(lines.every((line) => line.startsWith('- ') || line.startsWith('#'))).toBe(true);
  });

  it('R7: names root metadata changes, excluding within-motor file order', () => {
    const old = inputs(), oldCurves = JSON.parse(old.curvesBytes);
    oldCurves.curves.a.push({ ...oldCurves.curves.a[0], simfileId: 'second', samples: [[0, 0]] }); oldCurves.files++;
    for (const [kind, inputDoc, patch, expected] of [
      ['motors', JSON.parse(old.motorsBytes), (doc) => { doc.fields.reverse(); }, 'motors root fields: fields'],
      ['curves', oldCurves, (doc) => { doc.source = 'changed'; }, 'curves root fields: source'],
      ['curves', oldCurves, (doc) => { doc.curves.a.reverse(); }, 'none identified'],
    ]) {
      const next = structuredClone(inputDoc); patch(next);
      const input = { ...old, curvesBytes: bytes(oldCurves), [`${kind}Bytes`]: bytes(next) };
      const text = publicationSummary(planPublication(input), { ...input, hasPrevious: true,
        previousMotorsBytes: old.motorsBytes, previousCurvesBytes: bytes(oldCurves) });
      expect(text).toContain(`Other content changes: ${expected}`);
      expect(text).toContain('Dates only: no');
    }
  });
  it('freezes exactly two files with sha256 and detects input artifact corruption', () => {
    const dir = tmp(), input = inputs();
    freezeInputs(input, dir);
    expect(readFileSync(join(dir, 'motors-full.json'))).toEqual(input.motorsBytes);
    expect(readFileSync(join(dir, 'motorCurves.json'))).toEqual(input.curvesBytes);
    expect(JSON.parse(readFileSync(join(dir, 'inputs.json')))).toEqual({ schema: 1, motors: sha(input.motorsBytes), curves: sha(input.curvesBytes) });
    expect(validateInputs(join(dir, 'inputs.json'), input)).toBeUndefined();
    writeFileSync(join(dir, 'inputs.json'), bytes({ motors: sha(input.motorsBytes), curves: sha(input.curvesBytes) }));
    expect(() => validateInputs(join(dir, 'inputs.json'), input)).toThrow(/sha256 mismatch/);
    expect(() => validateInputs(join(dir, 'inputs.json'), { ...input, curvesBytes: bytes({}) })).toThrow(/input artifact sha256/);
  });

  it('F7: shows full-row changes, added/removed simfiles and existing sample changes with bounded ids', () => {
    const previous = inputs({ motors: [{ motorId: 'a', manufacturer: 'Old' }, { motorId: 'removed' }] });
    const input = inputs({ motors: [{ motorId: 'a', manufacturer: 'New' }, { motorId: 'added' }], force: 2 });
    const curves = JSON.parse(input.curvesBytes);
    curves.curves.a.push({ simfileId: 'new', samples: [[0, 0]] }); curves.files++;
    const priorCurves = JSON.parse(previous.curvesBytes);
    priorCurves.curves.a.push({ simfileId: 'old', samples: [[0, 0]] });
    const summary = publicationSummary(planPublication(input), { ...input, previousMotorsBytes: previous.motorsBytes,
      previousCurvesBytes: bytes(priorCurves), curvesBytes: bytes(curves), hasPrevious: true });
    expect(summary).toMatch(/Catalogue rows: 3 changed · Curves: 1 motors changed · Dates only: no/);
    expect(summary).toContain('1 added, 1 removed, 1 changed');
    expect(summary).toContain('Motors with simfile ids added/removed: 1; first 20 ids: a');
    expect(summary).toContain('Simfile ids added (motor/file): 1; first 20 ids: a/new');
    expect(summary).toContain('Simfile ids removed (motor/file): 1; first 20 ids: a/old');
    expect(summary).toContain('Motors with existing simfile samples changed: 1; first 20 ids: a');
    const many = inputs({ motors: Array.from({ length: 25 }, (_, i) => ({ motorId: i ? `motor-${i}` : 'a' })) });
    const line = publicationSummary(planPublication(many), many).split('\n').find((s) => s.startsWith('- Rows added:'));
    expect(line).toContain('25;'); expect(line).toContain('motor-19'); expect(line).not.toContain('motor-20');
    const dated = inputs({ generated: '2026-10-29', fetchedAt: '2026-10-29T12:00:00Z' });
    expect(publicationSummary(planPublication(dated), { ...dated, previousMotorsBytes: inputs().motorsBytes,
      previousCurvesBytes: inputs().curvesBytes, hasPrevious: true })).toContain('Dates only: yes');
    expect(publicationSummary(first(), inputs())).toContain('First publication');
    expect(publicationSummary(first(), { ...inputs(), unavailable: ['previous rows HTTP 503'], hasPrevious: true }))
      .toContain('**UNAVAILABLE: previous rows HTTP 503**');
  });

  it('round-trips only entry/base/files and refuses damaged bytes, metadata, order and headers', () => {
    const plan = first(), dir = staged(plan), read = readPublication(dir);
    expect(read.entry).toEqual(plan.entry);
    expect(read.uploads.map((u) => u.bytes)).toEqual(plan.uploads.map((u) => u.bytes));
    expect(readFileSync(join(dir, 'plan.json'), 'utf8')).not.toContain(dir);
    expect(existsSync(join(dir, 'manifest.json'))).toBe(false);
    writeFileSync(join(dir, 'v1/2026-10-22/motors.json'), 'broken');
    expect(() => readPublication(dir)).toThrow(/Staged bytes/);
    for (const mutate of [
      (p) => { p.uploads[0].contentType = 'text/html'; }, (p) => { p.uploads.reverse(); }, (p) => { p.uploads[0].cacheControl = 'public'; },
      (p) => { p.entry.motors.sha256 = '0'.repeat(64); }, (p) => { p.baseManifestSha256 = 'invalid'; },
      (p) => { p.entry.curves.contentSha256 = '0'.repeat(64); },
    ]) {
      const dir = staged(), file = join(dir, 'plan.json'), p = JSON.parse(readFileSync(file));
      mutate(p); writeFileSync(file, bytes(p)); expect(() => readPublication(dir)).toThrow();
    }
    const noop = staged(planPublication({ ...inputs(), previousManifest: manifest() }));
    expect(readPublication(noop).uploads).toEqual([]);
  });
});

describe('uploadPublication', () => {
  it('R3: retries its own publication and a lost PUT response; rejects an entry that differs beyond publishedAt', async () => {
    const plan = first(), b = bucket(), { final } = await uploaded(plan, b);
    b.calls.length = 0;
    const dir = staged(plan);
    expect(await uploadPublication(dir, { env, now: '2026-10-30', runCommand: b.runCommand })).toBe('already live');
    expect(puts(b)).toEqual([]); expect(readFileSync(join(dir, 'uploaded-manifest.json'))).toEqual(final);
    const changed = JSON.parse(final); changed.snapshots[0].commit = 'external'; b.objects.set('manifest.json', bytes(changed));
    await expect(uploadPublication(staged(plan), { env, runCommand: b.runCommand })).rejects.toThrow(/moved on to 2026-10-22/);
    for (const throws of [false, true]) {
      const lost = bucket([], ({ operation, key, args, objects }) => {
        if (operation !== 'put-object' || key !== 'manifest.json') return;
        objects.set(key, readFileSync(args[args.indexOf('--body') + 1]));
        if (throws) throw new Error('response lost secret-key');
        return { status: 254, stderr: 'An error occurred (PreconditionFailed) when calling the PutObject operation: response lost' };
      });
      const retryDir = staged(plan);
      expect(await uploadPublication(retryDir, { env, runCommand: lost.runCommand })).toBe('already live');
      expect(readFileSync(join(retryDir, 'uploaded-manifest.json'))).toEqual(lost.objects.get('manifest.json'));
    }
  });

  it('R4/K26: fails closed on operation-specific unknown errors, malformed account and thrown secret-bearing commands', async () => {
    for (const operation of ['get-object', 'head-object']) {
      for (const stderr of ['(NoSuchBucket)', '(AccessDenied)', '403',
        operation === 'get-object' ? missing('head-object').stderr : missing('get-object').stderr]) {
        const b = bucket([], ({ operation: op }) => op === operation ? { status: 254, stderr } : undefined);
        await expect(uploadPublication(staged(), { env, runCommand: b.runCommand })).rejects.toThrow(/GET failed|HEAD failed/);
        expect(puts(b)).toEqual([]);
      }
    }
    const runCommand = vi.fn();
    await expect(uploadPublication(staged(), { env: { ...env, CLOUDFLARE_ACCOUNT_ID: 'bad-id' }, runCommand })).rejects.toThrow(/invalid/);
    expect(runCommand).not.toHaveBeenCalled();
    runCommand.mockRejectedValue(new Error('secret-id secret-key transport'));
    await expect(uploadPublication(staged(), { env, runCommand })).rejects.toThrow('AWS get-object manifest.json: [REDACTED] [REDACTED] transport');
  });

  it('T6: skips incorrect resume headers and stops after 20 occupied candidates without writes', async () => {
    const plan = first();
    for (const [field, value] of [['ContentType', 'text/plain'], ['CacheControl', 'public']]) {
      const b = bucket(plan.uploads.map((u) => [u.key, u.bytes]), ({ operation, key }) => operation === 'head-object' && plan.uploads.some((u) => u.key === key)
        ? { ...ok, stdout: JSON.stringify({ ContentType: 'application/json; charset=utf-8', CacheControl: 'public, max-age=31536000, immutable', [field]: value }) } : undefined);
      const dir = staged(plan);
      await uploadPublication(dir, { env, runCommand: b.runCommand });
      expect(JSON.parse(readFileSync(join(dir, 'uploaded.json'))).snapshotId).toBe('2026-10-22.2');
      expect(puts(b)).toEqual(['v1/2026-10-22.2/motors.json', 'v1/2026-10-22.2/motorCurves.json', 'manifest.json']);
    }
    const b = bucket(Array.from({ length: 20 }, (_, i) => [`v1/2026-10-22${i ? `.${i + 1}` : ''}/motors.json`, bytes({ wrong: true })]));
    await expect(uploadPublication(staged(plan), { env, runCommand: b.runCommand })).rejects.toThrow(/after 20 tries/);
    expect(b.calls.filter(([, args]) => args[1] === 'head-object')).toHaveLength(20);
    expect(puts(b)).toEqual([]);
  });

  it('R6: preserves unknown manifest root fields and complete history verbatim', async () => {
    const prior = { ...manifest(), notice: { withdrawn: ['motor-a'], future: true } };
    const plan = planPublication({ ...inputs({ force: 2 }), previousManifest: prior });
    const { final } = await uploaded(plan, bucket([['manifest.json', Buffer.from(`${JSON.stringify(prior, null, 2)}\n`)]]));
    expect(JSON.parse(final).notice).toEqual(prior.notice);
    expect(JSON.parse(final).snapshots.slice(1)).toEqual(prior.snapshots);
  });
  it('F1: exact happy-path AWS sequence, conditional pointer LAST, live history preserved, upload-time timestamps', async () => {
    const prior = manifest(), priorBytes = Buffer.from(`${JSON.stringify(prior)}\n\n`);
    const plan = planPublication({ ...inputs({ force: 2 }), previousManifest: prior, previousManifestBytes: priorBytes });
    const b = bucket([['manifest.json', priorBytes]]), { dir, final } = await uploaded(plan, b);
    const common = ['--bucket', 'mmr-motor-catalogue', '--region', 'auto', '--endpoint-url', `https://${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`];
    const liveFile = b.calls[0][1].at(-1), finalFile = b.calls.at(-1)[1][b.calls.at(-1)[1].indexOf('--body') + 1];
    expect(b.calls.map((c) => c.slice(0, 2))).toEqual([
      ['aws', ['s3api', 'get-object', ...common, '--key', 'manifest.json', liveFile]],
      ...plan.uploads.map((u) => ['aws', ['s3api', 'head-object', ...common, '--key', u.key]]),
      ...plan.uploads.map((u) => ['aws', ['s3api', 'put-object', ...common, '--key', u.key, '--body', resolve(dir, u.key),
        '--content-type', u.contentType, '--cache-control', u.cacheControl, '--if-none-match', '*']]),
      ['aws', ['s3api', 'put-object', ...common, '--key', 'manifest.json', '--body', finalFile,
        '--content-type', 'application/json; charset=utf-8', '--cache-control', 'public, max-age=300', '--if-match', `"${sha(priorBytes)}"`]],
    ]);
    for (const call of b.calls) expect(call[2].env).toEqual({ ...env, AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required', AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required' });
    const published = JSON.parse(final);
    expect(published.publishedAt).toBe(now);
    expect(published.snapshots[0].publishedAt).toBe(now);
    expect(published.snapshots.slice(1)).toEqual(prior.snapshots);
    expect(b.objects.get('manifest.json')).toEqual(final);
    expect(JSON.parse(readFileSync(join(dir, 'uploaded.json')))).toEqual({ snapshotId: plan.snapshotId, sha256: sha(final) });
    expect(existsSync(liveFile)).toBe(false);
  });

  it('F1: stale base, absent-now-existing, or deleted live base refuse BEFORE any writes', async () => {
    const prior = manifest(), priorBytes = bytes(prior);
    const plan = planPublication({ ...inputs({ force: 2 }), previousManifest: prior, previousManifestBytes: priorBytes });
    const newer = bytes(manifest(planPublication({ ...inputs({ generated: '2026-10-23', force: 3 }), previousManifest: prior }), now, prior.snapshots));
    for (const [p, initial] of [[plan, [['manifest.json', newer]]], [first(), [['manifest.json', bytes({ ...prior, notice: 'external' })]]], [plan, []]]) {
      const b = bucket(initial);
      await expect(uploadPublication(staged(p), { env, runCommand: b.runCommand })).rejects.toThrow(/live catalogue moved on to.*re-run the refresh/);
      expect(puts(b)).toEqual([]);
      expect(b.calls).toHaveLength(1);
      expect([...b.objects]).toEqual(initial);
    }
  });

  it('F1: first publication conditionally creates the pointer and a 412 race refuses', async () => {
    const { b } = await uploaded();
    expect(b.calls.at(-1)[1].slice(-2)).toEqual(['--if-none-match', '*']);
    const prior = manifest(), priorBytes = bytes(prior);
    const next = planPublication({ ...inputs({ force: 2 }), previousManifest: prior, previousManifestBytes: priorBytes });
    for (const [plan, initial] of [[first(), []], [next, [['manifest.json', priorBytes]]]]) {
      const racing = bucket(initial, ({ operation, key, objects }) => {
        if (operation === 'put-object' && key === 'manifest.json') objects.set(key, bytes(manifest(planPublication(inputs({ force: 9 })))) );
      });
      const dir = staged(plan);
      await expect(uploadPublication(dir, { env, runCommand: racing.runCommand })).rejects.toThrow(/live catalogue moved on to.*re-run the refresh/);
      expect(JSON.parse(racing.objects.get('manifest.json')).snapshots[0].curves.sha256).toBe(sha(inputs({ force: 9 }).curvesBytes));
      expect(existsSync(join(dir, 'uploaded.json'))).toBe(false);
    }
  });

  it('R5/K21: resumes identical bytes or skips different orphan bytes for EACH file before writing', async () => {
    const plan = first();
    const matching = bucket(plan.uploads.map((u) => [u.key, u.bytes]));
    await uploaded(plan, matching);
    expect(matching.calls.map(([, a]) => a[1])).toEqual(['get-object', 'head-object', 'get-object', 'head-object', 'get-object', 'put-object']);
    expect(puts(matching)).toEqual(['manifest.json']);
    for (const index of [0, 1]) {
      const initial = plan.uploads.slice(0, index + 1).map((u, i) => [u.key, i === index ? bytes({ wrong: true }) : u.bytes]);
      const different = bucket(initial), { dir, final } = await uploaded(plan, different);
      const entry = JSON.parse(final).snapshots[0];
      expect(entry.id).toBe('2026-10-22.2');
      expect(puts(different)).toEqual(['v1/2026-10-22.2/motors.json', 'v1/2026-10-22.2/motorCurves.json', 'manifest.json']);
      for (const [key, value] of initial) expect(different.objects.get(key)).toEqual(value);
      await verifyPublication(dir, { base: 'https://example.invalid', fetchImpl: async (url) => response(different.objects.get(new URL(url).pathname.slice(1))) });
      // Re-staging loses the local receipt; the live final suffix still identifies this plan.
      expect(await uploadPublication(staged(plan), { env, runCommand: different.runCommand })).toBe('already live');
    }
  });

  it('F6: retries the same staged plan after the second snapshot PUT fails', async () => {
    let fail = true;
    const plan = first(), dir = staged(plan), b = bucket([], ({ operation, key }) => {
      if (fail && operation === 'put-object' && key.endsWith('motorCurves.json')) return { status: 1, stderr: 'transient' };
    });
    await expect(uploadPublication(dir, { env, runCommand: b.runCommand })).rejects.toThrow(/Upload failed/);
    expect(b.objects.has('manifest.json')).toBe(false);
    fail = false; b.calls.length = 0;
    await uploadPublication(dir, { env, now, runCommand: b.runCommand });
    expect(puts(b)).toEqual([plan.uploads[1].key, 'manifest.json']);
  });

  it('F6: retries after a failed manifest PUT with both snapshots already present', async () => {
    let fail = true;
    const dir = staged(), b = bucket([], ({ operation, key }) => fail && operation === 'put-object' && key === 'manifest.json'
      ? { status: 1, stderr: '(503) ServiceUnavailable' } : undefined);
    await expect(uploadPublication(dir, { env, runCommand: b.runCommand })).rejects.toThrow(/503.*ServiceUnavailable/);
    expect(b.objects.size).toBe(2);
    expect(b.objects.has('manifest.json')).toBe(false);
    fail = false; b.calls.length = 0;
    await uploadPublication(dir, { env, now, runCommand: b.runCommand });
    expect(puts(b)).toEqual(['manifest.json']);
    expect(JSON.parse(b.objects.get('manifest.json')).publishedAt).toBe(now);
  });

  it('fails closed on auth, transport, missing CLI/ETag and existing-object GET failures; stderr is scrubbed', async () => {
    for (const error of [{ status: 254, stderr: '(403) Forbidden secret-id secret-key' }, { status: 1, stderr: 'network' },
      { status: null, error: new Error('missing aws'), stderr: '(404)' }]) {
      const runCommand = vi.fn().mockResolvedValue(error);
      await expect(uploadPublication(staged(), { env, runCommand })).rejects.toThrow(/Live manifest GET failed/);
      expect(runCommand).toHaveBeenCalledTimes(1);
    }
    const plan = first();
    for (const operation of ['head-object', 'get-object']) {
      const b = bucket([[plan.uploads[0].key, plan.uploads[0].bytes]], ({ operation: op, key }) => op === operation && key !== 'manifest.json'
        ? { status: 254, stderr: '(403) AccessDenied secret-id secret-key' } : undefined);
      await expect(uploadPublication(staged(), { env, runCommand: b.runCommand })).rejects.toThrow(/AccessDenied \[REDACTED\] \[REDACTED\]/);
      expect(puts(b)).toEqual([]);
    }
    const prior = manifest(), data = bytes(prior), next = planPublication({ ...inputs({ force: 2 }), previousManifest: prior, previousManifestBytes: data });
    const b = bucket([['manifest.json', data]], ({ operation, key, args }) => {
      if (operation === 'get-object' && key === 'manifest.json') { writeFileSync(args.at(-1), data); return ok; }
    });
    await expect(uploadPublication(staged(next), { env, runCommand: b.runCommand })).rejects.toThrow(/no ETag/);
    expect(puts(b)).toEqual([]);
  });

  it('does no AWS work for no change or invalid account configuration', async () => {
    const runCommand = vi.fn(), noOp = planPublication({ ...inputs(), previousManifest: { ...manifest(), snapshots: [first().entry] } });
    await uploadPublication(staged(noOp), { runCommand, env: {} });
    await expect(uploadPublication(staged(), { runCommand, env: {} })).rejects.toThrow(/CLOUDFLARE_ACCOUNT_ID/);
    expect(runCommand).not.toHaveBeenCalled();
  });
});

describe('verifyPublication', () => {
  const base = 'https://catalogue.example.invalid';
  it.each(['manifest.json', 'motors.json', 'motorCurves.json'])('S10a-b4 checks both public headers for %s', async file => {
    const { dir, final } = await uploaded();
    const data = { 'manifest.json': final, 'motors.json': inputs().motorsBytes, 'motorCurves.json': inputs().curvesBytes };
    for (const header of ['access-control-allow-origin', 'cache-control']) {
      const fetchImpl = vi.fn(async url => {
        const leaf = new URL(url).pathname.split('/').pop();
        const result = response(data[leaf]);
        if (leaf === file) result.headers.delete(header);
        return result;
      });
      await expect(verifyPublication(dir, { base, fetchImpl, attempts: 1 })).rejects.toThrow(new RegExp(header, 'i'));
      expect(fetchImpl.mock.calls.every(([, init]) => init.headers.Origin === 'https://mmrsim.mountainmanrockets.com')).toBe(true);
    }
  });
  it.each(['manifest', 'snapshot'])('rejects byte-identical redirected %s responses', async kind => {
    const { dir, final } = await uploaded();
    const { motorsBytes, curvesBytes } = inputs();
    const data = kind === 'manifest' ? final : motorsBytes;
    const cancel = vi.fn(async () => {});
    const redirected = { ...response(data), redirected: true, body: { cancel } };
    const fetchImpl = vi.fn().mockResolvedValueOnce(kind === 'manifest' ? redirected : response(final));
    if (kind === 'snapshot') fetchImpl.mockResolvedValueOnce(redirected);
    else fetchImpl.mockResolvedValueOnce(response(motorsBytes));
    fetchImpl.mockResolvedValueOnce(response(curvesBytes));
    await expect(verifyPublication(dir, { base, fetchImpl, attempts: 1 })).rejects.toThrow(/did not converge/);
    expect(cancel).toHaveBeenCalledOnce();
    for (const [, init] of fetchImpl.mock.calls) expect(init).toMatchObject({ redirect: 'error', credentials: 'omit' });
  });

  it.each(['manifest', 'snapshot'])('stops streaming oversized public %s responses at the reader limit', async kind => {
    const { dir, final } = await uploaded();
    const limit = kind === 'manifest' ? 256 * 1024 : inputs().motorsBytes.length;
    const cancel = vi.fn(async () => {});
    const read = vi.fn()
      .mockResolvedValueOnce({ value: new Uint8Array(limit), done: false })
      .mockResolvedValueOnce({ value: new Uint8Array(1), done: false });
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(limit + 1));
    const large = { ...response(''), body: { getReader: () => ({ read, cancel }) }, arrayBuffer };
    const fetchImpl = vi.fn().mockResolvedValue(large);
    if (kind === 'snapshot') fetchImpl.mockResolvedValueOnce(response(final));
    await expect(verifyPublication(dir, { base, fetchImpl, attempts: 1 })).rejects.toThrow(/did not converge/);
    expect(read).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledOnce();
    expect(arrayBuffer).not.toHaveBeenCalled();
  });
  it.each(['manifest', 'snapshot'])('cancels refused public %s bodies before retrying', async kind => {
    const { dir, final } = await uploaded();
    const cancel = vi.fn(async () => { throw new Error('cleanup failed'); });
    const bad = { ...response('', 503), body: { cancel } };
    const fetchImpl = vi.fn().mockResolvedValue(bad);
    if (kind === 'snapshot') fetchImpl.mockResolvedValueOnce(response(final));
    const sleep = vi.fn(async () => { expect(cancel).toHaveBeenCalled(); });
    await expect(verifyPublication(dir, { base, fetchImpl, sleep, attempts: 2, delayMs: 0 }))
      .rejects.toThrow(/did not converge/);
    expect(cancel).toHaveBeenCalledTimes(2);
  });
  it('R3/K26: retries HTTP, transport and hash failures for EACH snapshot and validates the receipt hash', async () => {
    const { dir, final } = await uploaded();
    const sleep = vi.fn(), fetchImpl = vi.fn().mockResolvedValueOnce(response(final));
    for (const data of [inputs().motorsBytes, inputs().curvesBytes]) {
      fetchImpl.mockResolvedValueOnce(response('', 502)).mockRejectedValueOnce(new Error('network'))
        .mockResolvedValueOnce(response('wrong hash')).mockResolvedValueOnce(response(data));
    }
    await verifyPublication(dir, { base, fetchImpl, sleep, attempts: 4, delayMs: 0 });
    expect(sleep.mock.calls).toEqual(Array.from({ length: 6 }, () => [0]));
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([`${base}/manifest.json`,
      ...Array(4).fill(`${base}/v1/2026-10-22/motors.json`), ...Array(4).fill(`${base}/v1/2026-10-22/motorCurves.json`)]);
    writeFileSync(join(dir, 'uploaded-manifest.json'), bytes({ ...JSON.parse(final), publishedAt: 'tampered' }));
    fetchImpl.mockClear();
    await expect(verifyPublication(dir, { base, fetchImpl, sleep: vi.fn(), attempts: 1 })).rejects.toThrow(/Invalid uploaded manifest receipt/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('F1: verifies upload-time manifest bytes, retries cache failures, then checks both immutable files', async () => {
    const { dir, final } = await uploaded(), sleep = vi.fn();
    const fetchImpl = vi.fn().mockResolvedValueOnce(response('{}', 503)).mockResolvedValueOnce(response('{"current":"old"}'));
    for (const data of [final, inputs().motorsBytes, inputs().curvesBytes]) fetchImpl.mockResolvedValueOnce(response(data));
    await verifyPublication(dir, { base, fetchImpl, sleep, delayMs: 0 });
    expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual([`${base}/manifest.json`, `${base}/manifest.json`, `${base}/manifest.json`,
      `${base}/v1/2026-10-22/motors.json`, `${base}/v1/2026-10-22/motorCurves.json`]);
    expect(sleep.mock.calls).toEqual([[0], [0]]);
    for (const [, options] of fetchImpl.mock.calls) expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  it('refuses wrong manifest bytes even with matching current, missing receipts, and corrupt/missing snapshots', async () => {
    const { dir, final } = await uploaded();
    for (const body of ['{}', '{"current":"2026-10-22"}', bytes({ ...JSON.parse(final), publishedAt: 'changed' })]) {
      const fetchImpl = vi.fn().mockResolvedValue(response(body));
      await expect(verifyPublication(dir, { base, fetchImpl, sleep: vi.fn(), attempts: 3, delayMs: 0 })).rejects.toThrow(/did not converge/);
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    }
    for (const bad of [response('corrupt'), response('', 404)]) {
      const fetchImpl = vi.fn().mockResolvedValueOnce(response(final)).mockResolvedValueOnce(bad);
      await expect(verifyPublication(dir, { base, fetchImpl, attempts: 2, sleep: vi.fn(), delayMs: 0 })).rejects.toThrow(/snapshot/);
    }
    const fetchImpl = vi.fn();
    await expect(verifyPublication(staged(), { base, fetchImpl })).rejects.toThrow(/Missing or unreadable uploaded.json.*receipt/);
    const unchanged = planPublication({ ...inputs(), previousManifest: manifest() });
    expect(unchanged.checkedUpdate).toBe(true);
    await expect(verifyPublication(staged(unchanged), { base, fetchImpl })).rejects.toThrow(/Missing or unreadable uploaded.json.*receipt/);
    const unreadable = staged();
    writeFileSync(join(unreadable, 'uploaded.json'), 'not JSON');
    await expect(verifyPublication(unreadable, { base, fetchImpl })).rejects.toThrow(/Missing or unreadable uploaded.json.*receipt/);
    const missingManifest = staged();
    writeFileSync(join(missingManifest, 'uploaded.json'), bytes({ snapshotId: first().snapshotId, sha256: 'a'.repeat(64) }));
    await expect(verifyPublication(missingManifest, { base, fetchImpl })).rejects.toThrow(/Missing or unreadable uploaded.json.*receipt/);
    const noUpdate = planPublication({ ...inputs(), previousManifest: { ...manifest(),
      checkedAt: inputs().fetchedAt, checkedRunId: inputs().sourceRunId } });
    expect(noUpdate.checkedUpdate).toBe(false);
    await verifyPublication(staged(noUpdate), { base, fetchImpl });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('fetch-previous CLI', () => {
  const base = 'https://catalogue.example.invalid';

  it('writes exact manifest bytes or reports an initial 404 as none', async () => {
    const out = join(tmp(), 'previous.json'), stdout = vi.fn(), stderr = vi.fn();
    const args = ['fetch-previous', '--base', base, '--out', out];
    const data = bytes(manifest());
    const initial = { ...response('', 404), body: { cancel: vi.fn(async () => {}) } };
    const fetchImpl = vi.fn().mockResolvedValueOnce(initial).mockResolvedValueOnce(streamed([data]));
    expect(await main(args, { fetchImpl, stdout, stderr })).toBe(0);
    expect(stdout).toHaveBeenLastCalledWith('none\n');
    expect(initial.body.cancel).toHaveBeenCalledOnce();
    expect(existsSync(out)).toBe(false);
    expect(await main(args, { fetchImpl, stdout, stderr })).toBe(0);
    expect(stdout).toHaveBeenLastCalledWith(`${out}\n`);
    expect(readFileSync(out)).toEqual(data);
    expect(fetchImpl).toHaveBeenLastCalledWith(`${base}/manifest.json`, expect.objectContaining({ redirect: 'error', cache: 'no-cache' }));
    expect(stderr).not.toHaveBeenCalled();
  });

  it('refuses redirects and oversized streaming manifests before writing a file', async () => {
    const out = join(tmp(), 'previous.json'), stdout = vi.fn(), stderr = vi.fn();
    const args = ['fetch-previous', '--base', base, '--out', out];
    const cancel = vi.fn(async () => {});
    const redirected = { ...response('', 404), redirected: true, body: { cancel } };
    const oversized = streamed([new Uint8Array(256 * 1024), new Uint8Array(1), new Uint8Array(1)]);
    const fetchImpl = vi.fn().mockResolvedValueOnce(redirected).mockResolvedValueOnce(oversized)
      .mockResolvedValueOnce(response('', 503));
    for (const message of [/came from somewhere else/, /ran past 256 KB/, /HTTP 503/]) {
      expect(await main(args, { fetchImpl, stdout, stderr })).toBe(1);
      expect(stderr.mock.calls.at(-1)[0]).toMatch(message);
      expect(existsSync(out)).toBe(false);
    }
    expect(stdout).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
    expect(oversized.read).toHaveBeenCalledTimes(2);
    expect(oversized.cancel).toHaveBeenCalledOnce();
  });
});

describe('CLI main (all external dependencies faked)', () => {
  function files(input = inputs()) {
    const dir = tmp(), motors = join(dir, 'motors.json'), curves = join(dir, 'curves.json');
    writeFileSync(motors, input.motorsBytes); writeFileSync(curves, input.curvesBytes);
    return { dir, motors, curves };
  }
  it('keeps the reviewed nozzle data and derives coverage and size from the shipped files', () => {
    const motorsBytes = readFileSync(new URL('../src/data/motors.json', import.meta.url));
    const nozzles = JSON.parse(readFileSync(new URL('../src/data/nozzles.json', import.meta.url)));
    expectReviewedNozzleFields(nozzles.motors);
    const originals = JSON.parse(motorsBytes).motors;
    const byId = new Map(originals.map(row => [row.motorId, row]));
    const matching = nozzles.motors.filter(row => row.motorId && byId.has(row.motorId));
    const conflicts = matching.filter(row => byId.get(row.motorId).diameter !== row.casingDiameterMm);
    const expected = new Map(matching.filter(row => byId.get(row.motorId).diameter === row.casingDiameterMm)
      .map(({ motorId, provenance: _provenance, alternatives, ...row }) => [motorId, { ...row,
        ...(alternatives ? { alternatives: alternatives.map(({ assemblyDrawing: _drawing, ...alternative }) => alternative) } : {}),
      }]));

    const joined = joinCatalogueNozzles(motorsBytes, nozzles);
    const { nozzleData, motors } = JSON.parse(joined.motorsBytes);
    expect(nozzleData.count).toBe(expected.size);
    expect(joined.unusedNozzleRows).toBe(nozzles.motors.filter(row => row.motorId && !byId.has(row.motorId)).length);
    expect(joined.nozzleDiameterConflicts).toHaveLength(conflicts.length);
    expect(joined.motorsBytes.length).toBeLessThanOrEqual(MOTORS_MAX_BYTES);
    expect(motors.map(({ dataConflicts: _conflicts, ...row }) => row)).toEqual(originals.map(row => expected.has(row.motorId) ? { ...row, nozzle: expected.get(row.motorId) } : row));
  });

  it('joins only reviewed nozzle fields from the source commit and verifies their published bytes', async () => {
    const generated = checkedDay(1), fetchedAt = `${generated}T12:00:00Z`;
    const input = inputs({ generated, fetchedAt, motors: [
      { motorId: 'a', manufacturer: 'Catalogue maker', designation: 'Catalogue name' }, { motorId: 'b' },
    ] });
    const { dir, motors, curves } = files(input);
    const out = join(dir, 'staged'), summary = join(dir, 'summary.md'), frozen = join(dir, 'frozen');
    freezeInputs(input, frozen);
    const frozenInputs = join(frozen, 'inputs.json');
    const sourcePath = 'C:\\private\\drawing.pdf';
    const alternative = { nozzlePartNo: 'N2', exitDiameterIn: 0.5, lomDescription: 'Alternate',
      medusa: { openOuterThroats: 3, centerExitIn: 0.25 } };
    const medusa = { openOuterThroats: 2, centerExitIn: 0.3 };
    const nozzle = {
      manufacturer: 'Nozzle maker', designation: 'Nozzle name', catalogDesignation: 'Listed name',
      throatDiameterM: 0.01, alternatives: [alternative], medusa,
    };
    const unreviewed = { unreviewedField: sourcePath };
    const { motors: _motors, ...metadata } = nozzleSnapshot;
    const runCommand = vi.fn().mockResolvedValue(committedNozzles({ ...metadata, sourceNote: sourcePath, motors: [
      { motorId: 'a', ...nozzle, ...unreviewed, provenance: { assemblyDrawings: [sourcePath] },
        alternatives: [{ ...alternative, ...unreviewed, assemblyDrawing: sourcePath,
          medusa: { ...alternative.medusa, ...unreviewed } }], medusa: { ...medusa, ...unreviewed } },
      { motorId: 'unknown', designation: 'Unmatched nozzle' }, { designation: 'Unkeyed nozzle' },
    ] }));
    const stdout = vi.fn(), stderr = vi.fn();
    const args = ['plan', '--motors', motors, '--curves', curves, '--previous', 'none', '--out', out,
      '--inputs', frozenInputs, '--summary', summary, '--source-run-id', input.sourceRunId, '--fetched-at', fetchedAt, '--commit', commit];
    expect(await main(args, { stdout, stderr, runCommand, env: { GITHUB_SHA: 'b'.repeat(40) } })).toBe(0);
    const planned = readPublication(out), [motorUpload, curveUpload] = planned.uploads;
    const raw = JSON.parse(input.motorsBytes), joined = JSON.parse(motorUpload.bytes);
    expect(joined).toEqual({ ...raw, source: expect.stringMatching(/manufacturer documents/),
      fields: [...raw.fields, 'nozzle', 'dataConflicts'], nozzleData: { ...metadata, count: 1 },
      motors: [{ ...raw.motors[0], nozzle }, raw.motors[1]],
    });
    expect(joined.source).toContain(raw.source);
    expect(runCommand.mock.calls.map(([, argv]) => argv)).toEqual([['show', `${commit}:${nozzlePath}`]]);
    expect(motorUpload.bytes.toString('utf8')).not.toMatch(/private|\.pdf|provenance|assemblyDrawings?|unreviewedField/);
    const summaryText = readFileSync(summary, 'utf8');
    const frozenHashes = JSON.parse(readFileSync(frozenInputs, 'utf8'));
    expect(summaryText).toMatch(/1 keyed nozzle row had no catalogue match/);
    expect(summaryText).toContain(`Frozen input sha256: motors ${frozenHashes.motors}; curves ${frozenHashes.curves}.`);
    expect(summaryText).toContain(`Joined candidate sha256: motors ${sha(motorUpload.bytes)}.`);
    expect(planned.entry.motors).toMatchObject({ generated, bytes: motorUpload.bytes.length,
      sha256: sha(motorUpload.bytes), contentSha256: contentHash(motorUpload.bytes) });
    expect(curveUpload.bytes.equals(input.curvesBytes)).toBe(true);
    expect(validateCatalogueManifest(manifest(planned)).id).toBe(generated);

    const b = bucket();
    await uploadPublication(out, { env, now: `${generated}T13:00:00Z`, runCommand: b.runCommand });
    const base = 'https://example.invalid';
    const publicFetch = (wrongMotors) => async url => {
      const key = new URL(url).pathname.slice(1);
      return response(key === motorUpload.key && wrongMotors ? wrongMotors : b.objects.get(key));
    };
    await expect(verifyPublication(out, { base, fetchImpl: publicFetch() })).resolves.toBeUndefined();
    const tampered = bytes({ ...joined, motors: [{ ...joined.motors[0], nozzle: { ...nozzle, throatDiameterM: 0.02 } }, joined.motors[1]] });
    expect(tampered.length).toBe(motorUpload.bytes.length);
    await expect(verifyPublication(out, { base, fetchImpl: publicFetch(tampered), attempts: 1 })).rejects.toThrow(/sha256: .*motors.json/);
  });

  it('uses the next same-day suffix for a nozzle-only change and keeps an unchanged join', async () => {
    const generated = checkedDay(1), fetchedAt = `${generated}T09:00:00Z`;
    const input = inputs({ generated, fetchedAt });
    const { dir, motors, curves } = files(input);
    const prior = join(dir, 'previous.json'), firstOut = join(dir, 'first'), secondOut = join(dir, 'second');
    const priorMotors = join(dir, 'previous-motors.json');
    const args = ['plan', '--motors', motors, '--curves', curves];
    const originalSource = ['--commit', commit, '--source-run-id', input.sourceRunId];
    const changedSource = ['--commit', 'b'.repeat(40), '--source-run-id', '125'];
    const stdout = vi.fn(), stderr = vi.fn();
    const options = diameter => ({ stdout, stderr, env: {}, runCommand: vi.fn().mockResolvedValue(committedNozzles({
      ...nozzleSnapshot, motors: [{ motorId: 'a', exitDiameterM: diameter }],
    })) });
    expect(await main([...args, ...originalSource, '--out', firstOut, '--previous', 'none', '--fetched-at', fetchedAt], options(0.01))).toBe(0);
    const firstPlan = readPublication(firstOut);
    writeFileSync(prior, bytes({ schema: 1, current: firstPlan.snapshotId, snapshots: [firstPlan.entry] }));
    writeFileSync(priorMotors, firstPlan.uploads[0].bytes);
    const next = [...args, '--out', secondOut, '--previous', prior, '--previous-motors', priorMotors, '--previous-curves', curves];
    const later = [...next, '--fetched-at', `${generated}T10:00:00Z`];
    expect(await main([...later, '--commit', commit, '--source-run-id', '124'], options(0.01))).toBe(0);
    expect(readPublication(secondOut)).toMatchObject({ changed: false, checkedUpdate: true, snapshotId: generated, uploads: [] });
    expect(await main([...next, ...changedSource, '--fetched-at', fetchedAt], options(0.02))).toBe(1);
    expect(stderr.mock.calls.at(-1)[0]).toContain('is not newer');
    expect(await main([...later, ...changedSource], options(0.02))).toBe(0);
    const changed = readPublication(secondOut);
    expect(changed).toMatchObject({ changed: true, snapshotId: `${generated}.2` });
    expect(changed.entry.motors.contentSha256).not.toBe(firstPlan.entry.motors.contentSha256);
    expect(changed.entry.curves.sha256).toBe(firstPlan.entry.curves.sha256);
    expect(changed.entry.curves.catalogueGenerated).toBe(changed.entry.motors.generated);
    expect(JSON.parse(changed.uploads[0].bytes).generated).toBe(generated);
    expect(validateCatalogueManifest(manifest(changed)).id).toBe(`${generated}.2`);
  });

  it('plans a new snapshot when only nozzleData.rule changes', () => {
    const generated = checkedDay(1);
    const input = inputs({ generated, fetchedAt: `${generated}T09:00:00Z` });
    const nozzles = { ...nozzleSnapshot, motors: [{ motorId: 'a', exitDiameterM: 0.01 }] };
    const previous = joinCatalogueNozzles(input.motorsBytes, nozzles);
    const prior = planPublication({ ...input, motorsBytes: previous.motorsBytes });
    const revised = joinCatalogueNozzles(input.motorsBytes, { ...nozzles, rule: 'Revised rule' });
    const next = planPublication({ ...input, motorsBytes: revised.motorsBytes, fetchedAt: `${generated}T10:00:00Z`,
      sourceRunId: '124', previousManifest: { schema: 1, current: prior.snapshotId, snapshots: [prior.entry] },
      previousMotorsBytes: previous.motorsBytes, previousCurvesBytes: input.curvesBytes });

    expect(next).toMatchObject({ changed: true, snapshotId: `${generated}.2` });
    expect(next.entry.motors.contentSha256).not.toBe(prior.entry.motors.contentSha256);
    expect(next.entry.curves.sha256).toBe(prior.entry.curves.sha256);
  });

  it('applies the motors byte cap after adding nozzle data', async () => {
    const emptyName = inputs({ motors: [{ motorId: 'a', designation: '' }] });
    const designation = 'x'.repeat(MOTORS_MAX_BYTES - emptyName.motorsBytes.length);
    const input = inputs({ motors: [{ motorId: 'a', designation }] });
    expect(input.motorsBytes.length).toBe(MOTORS_MAX_BYTES);
    const { dir, motors, curves } = files(input);
    const out = join(dir, 'plan'), stderr = vi.fn();
    const runCommand = vi.fn().mockResolvedValue(committedNozzles({ ...nozzleSnapshot, motors: [{ motorId: 'a', exitDiameterM: 0.01 }] }));
    expect(await main(['plan', '--motors', motors, '--curves', curves, '--previous', 'none', '--out', out,
      '--source-run-id', input.sourceRunId, '--fetched-at', input.fetchedAt, '--commit', commit], { env: {}, runCommand, stderr })).toBe(1);
    expect(stderr.mock.calls.at(-1)[0]).toContain(`motors snapshot exceeds browser size limit (${MOTORS_MAX_BYTES} bytes)`);
    expect(existsSync(out)).toBe(false);
  });
  it('freezes, plans, emits scalars/summary, uploads and verifies through fake AWS and public fetches', async () => {
    const { dir, motors, curves } = files(), out = join(dir, 'staged'), summary = join(dir, 'summary.md'), frozen = join(dir, 'frozen');
    const stdout = vi.fn(), stderr = vi.fn(), options = { env: { GITHUB_SHA: commit }, stdout, stderr, runCommand: readTestNozzles };
    expect(await main(['freeze', '--motors', motors, '--curves', curves, '--out', frozen], options)).toBe(0);
    const args = ['plan', '--source-run-id', '123', '--fetched-at', '2026-10-25T00:00:00.000Z', '--motors', motors, '--curves', curves, '--previous', 'none', '--out', out, '--summary', summary,
      '--inputs', join(frozen, 'inputs.json')];
    expect(await main(args, options)).toBe(0);
    expect(stdout).toHaveBeenCalledWith('changed=true\nsnapshot=2026-10-22\nupdate=true\nreview=true\n');
    expect(readFileSync(summary, 'utf8')).toContain('Motors: 1');
    // What the owner reads comes first.
    expect(readFileSync(summary, 'utf8')).toMatch(/^### Your approval is needed\n/);
    const b = bucket();
    expect(await main(['upload', '--plan', out], { env, now, runCommand: b.runCommand, stdout, stderr })).toBe(0);
    const published = JSON.parse(b.objects.get('manifest.json'));
    expect(published.source).toBe(`${manifest().source}; nozzle data curated by MMRocket Sim uses Mountain Man Rockets' caliper measurements for blocks with exitSource "measured", Tripoli Motor Testing certification data kept by Sue McMurray for blocks with exitSource "tripoli-sheet", and manufacturer documents for other blocks`);
    const fetchImpl = vi.fn(async (url) => response(b.objects.get(new URL(url).pathname.slice(1))));
    expect(await main(['verify', '--base', 'https://example.invalid', '--plan', out], { fetchImpl, stdout, stderr })).toBe(0);
    expect(stderr).not.toHaveBeenCalled();
    writeFileSync(curves, bytes({ changed: true }));
    expect(await main(args, options)).toBe(1);
    expect(stderr.mock.calls.at(-1)[0]).toContain('input artifact sha256');
  });

  it('reads prior rows AND curves, checks exact hashes, and reports unavailable diffs without blocking repair', async () => {
    const { dir, motors, curves } = files(inputs({ force: 2 })), prior = join(dir, 'previous.json'), summary = join(dir, 'summary.md');
    const old = inputs(); writeFileSync(prior, bytes(manifest()));
    const stdout = vi.fn(), stderr = vi.fn(), out = join(dir, 'staged');
    const options = { stdout, stderr, env: { GITHUB_SHA: commit }, sleep: vi.fn(), delayMs: 0, runCommand: readTestNozzles };
    const args = ['plan', '--source-run-id', '123', '--fetched-at', '2026-10-25T00:00:00.000Z', '--motors', motors, '--curves', curves, '--previous', prior, '--out', out, '--summary', summary];
    const fetchImpl = vi.fn().mockResolvedValueOnce(response(old.motorsBytes)).mockResolvedValueOnce(response(old.curvesBytes));
    expect(await main(args, { ...options, fetchImpl })).toBe(0);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(['https://catalogue.mountainmanrockets.com/v1/2026-10-22/motors.json',
      'https://catalogue.mountainmanrockets.com/v1/2026-10-22/motorCurves.json']);
    expect(readFileSync(summary, 'utf8')).toContain('Curves: 1 motors changed');
    const cancel = vi.fn(async () => { throw new Error('cleanup failed'); });
    for (const bad of [{ ...response('', 503), body: { cancel } }, response('wrong hash')]) {
      expect(await main(args, { ...options, fetchImpl: vi.fn().mockResolvedValue(bad) })).toBe(0);
      const text = readFileSync(summary, 'utf8');
      expect(text).toContain('**UNAVAILABLE: previous motors diff');
      expect(text).toContain('**UNAVAILABLE: previous curves diff');
      expect(readPublication(out).changed).toBe(true);
    }
    // Both prior snapshots exhaust the default seven attempts without leaking bodies.
    expect(cancel).toHaveBeenCalledTimes(14);
    // Same content must still repair an unreadable current snapshot; its recorded
    // content hashes alone must not suppress the approval for replacement files.
    writeFileSync(curves, old.curvesBytes);
    expect(await main(args, { ...options, fetchImpl: vi.fn().mockResolvedValue(response('', 404)) })).toBe(0);
    expect(readPublication(out)).toMatchObject({ changed: true, snapshotId: '2026-10-22.2' });
    expect(readFileSync(summary, 'utf8')).toContain('**UNAVAILABLE:');
    const oldMotors = join(dir, 'old-motors.json'), oldCurves = join(dir, 'old-curves.json');
    writeFileSync(oldMotors, old.motorsBytes); writeFileSync(oldCurves, old.curvesBytes);
    expect(await main([...args, '--previous-motors', oldMotors, '--previous-curves', oldCurves], { ...options, fetchImpl: () => { throw new Error('unexpected network'); } })).toBe(0);
    expect(readFileSync(summary, 'utf8')).not.toContain('UNAVAILABLE');
  });

  it('stops a planning snapshot at its byte cap and rejects shorter snapshots even with matching hashes', async () => {
    const { dir, motors, curves } = files(inputs({ force: 2 }));
    const prior = join(dir, 'previous.json'), summary = join(dir, 'summary.md');
    const old = inputs();
    const previous = manifest();
    const args = ['plan', '--source-run-id', old.sourceRunId, '--fetched-at', old.fetchedAt, '--motors', motors,
      '--curves', curves, '--previous', prior, '--out', join(dir, 'stage'), '--summary', summary, '--commit', commit];
    const options = { env: {}, stdout: vi.fn(), stderr: vi.fn(), attempts: 1, runCommand: readTestNozzles };
    writeFileSync(prior, bytes(previous));
    const oversized = streamed([old.motorsBytes, new Uint8Array(1), new Uint8Array(1)]);
    const fetchImpl = vi.fn().mockResolvedValueOnce(oversized).mockResolvedValueOnce(response(old.curvesBytes));
    expect(await main(args, { ...options, fetchImpl })).toBe(0);
    expect(oversized.read).toHaveBeenCalledTimes(2);
    expect(oversized.cancel).toHaveBeenCalledOnce();
    expect(fetchImpl.mock.calls[0][1]).toMatchObject({ redirect: 'error' });
    expect(readFileSync(summary, 'utf8')).toMatch(/previous motors diff.*ran past/);

    previous.snapshots[0].motors.bytes++;
    writeFileSync(prior, bytes(previous));
    const oldMotors = join(dir, 'old-motors.json');
    writeFileSync(oldMotors, old.motorsBytes);
    for (const inputs of [[], ['--previous-motors', oldMotors]]) {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(response(inputs.length ? old.curvesBytes : old.motorsBytes))
        .mockResolvedValueOnce(response(old.curvesBytes));
      expect(await main([...args, ...inputs], { ...options, fetchImpl })).toBe(0);
      expect(readFileSync(summary, 'utf8')).toMatch(/previous motors diff.*snapshot byte count mismatch/);
    }
  });

  it('K17/K18: refuses JSON null/unknown schemas/options; prints AWS diagnostics while redacting both secret values', async () => {
    const { dir, motors, curves } = files(), prior = join(dir, 'previous.json'), stderr = vi.fn();
    const args = ['plan', '--source-run-id', '123', '--fetched-at', '2026-10-25T00:00:00.000Z', '--motors', motors, '--curves', curves, '--previous', prior, '--out', join(dir, 'staged')];
    for (const body of ['null', '[]', '42', 'true', '"text"', '{"schema":2}']) {
      writeFileSync(prior, body); expect(await main(args, { stderr })).toBe(1);
      expect(existsSync(join(dir, 'staged'))).toBe(false);
    }
    for (const args of [[], ['oops'], ['upload'], ['verify', '--unknown', 'a']]) expect(await main(args, { stderr })).toBe(1);
    const runCommand = vi.fn().mockResolvedValue({ status: 1, stderr: '(403) AccessDenied secret-key secret-id' });
    expect(await main(['upload', '--plan', staged()], { env, runCommand, stderr })).toBe(1);
    expect(stderr.mock.calls.at(-1)[0]).toContain('(403) AccessDenied [REDACTED] [REDACTED]');
    expect(stderr.mock.calls.flat().join('\n')).not.toMatch(/secret-key|secret-id/);
  });

  it('R4 #5: appends the scrubbed failure line to GITHUB_STEP_SUMMARY for plan and upload failures', async () => {
    const { dir, motors, curves } = files(), prior = join(dir, 'previous.json'), summary = join(dir, 'summary.md'), stderr = vi.fn();
    writeFileSync(prior, '{"schema":2}');
    const args = ['plan', '--source-run-id', '123', '--fetched-at', '2026-10-25T00:00:00.000Z', '--motors', motors, '--curves', curves,
      '--previous', prior, '--out', join(dir, 'staged'), '--commit', commit];
    expect(await main(args, { env: { GITHUB_STEP_SUMMARY: summary }, stdout: vi.fn(), stderr })).toBe(1);
    const planned = readFileSync(summary, 'utf8');
    expect(planned.startsWith('Catalogue publication: ')).toBe(true);
    expect(planned).toBe(`${stderr.mock.calls.at(-1)[0]}\n`);
    const runCommand = vi.fn().mockResolvedValue({ status: 1, stderr: '(403) AccessDenied secret-key secret-id' });
    expect(await main(['upload', '--plan', staged()], { env: { ...env, GITHUB_STEP_SUMMARY: summary }, runCommand, stdout: vi.fn(), stderr })).toBe(1);
    const uploaded = readFileSync(summary, 'utf8').slice(planned.length);
    expect(uploaded).toContain('Catalogue publication: ');
    expect(uploaded).toContain('(403) AccessDenied [REDACTED] [REDACTED]');
    expect(readFileSync(summary, 'utf8')).not.toMatch(/secret-key|secret-id/);
    // main's own scrub: a raw path holding a secret-shaped value never reaches the summary.
    const leaky = args.map((a) => (a === prior ? join(dir, 'secret-key.json') : a));
    expect(await main(leaky, { env: { ...env, GITHUB_STEP_SUMMARY: summary }, stdout: vi.fn(), stderr })).toBe(1);
    expect(readFileSync(summary, 'utf8')).toContain('[REDACTED].json');
    expect(readFileSync(summary, 'utf8')).not.toMatch(/secret-key|secret-id/);
    // No summary file named: stderr only, as before.
    expect(await main(args, { env: {}, stdout: vi.fn(), stderr })).toBe(1);
  });

  it('T1: --commit overrides a different runner GITHUB_SHA and validates exact lower-case SHA', async () => {
    const { dir, motors, curves } = files(), stderr = vi.fn(), runCommand = vi.fn().mockResolvedValue(committedNozzles());
    const args = ['plan', '--source-run-id', '123', '--source-attempt', '2', '--fetched-at', '2026-10-25T00:00:00Z',
      '--motors', motors, '--curves', curves, '--previous', 'none', '--out', join(dir, 'out'), '--commit', commit];
    expect(await main(args, { env: { GITHUB_SHA: 'b'.repeat(40) }, runCommand, stdout: vi.fn(), stderr })).toBe(0);
    expect(runCommand.mock.calls.map(([, argv]) => argv)).toEqual([['show', `${commit}:${nozzlePath}`]]);
    expect(readPublication(join(dir, 'out')).entry).toMatchObject({ commit, sourceAttempt: '2' });
    for (const bad of ['abc123', 'A'.repeat(40), 'a'.repeat(39), 'a'.repeat(41), '../main', '']) {
      expect(await main([...args.slice(0, -1), bad], { env: { GITHUB_SHA: commit }, stderr })).toBe(1);
    }
    runCommand.mockResolvedValueOnce({ status: 128 });
    expect(await main(args, { env: {}, runCommand, stderr })).toBe(1);
    expect(stderr.mock.calls.at(-1)[0]).toContain('Cannot read committed nozzle snapshot');
  });

  it('T6: retries previous snapshot transport/HTTP/hash failures with bounded fetch signals before UNAVAILABLE', async () => {
    const old = joinedInput(inputs()), { dir, motors, curves } = files(), prior = join(dir, 'prior.json'), summary = join(dir, 'summary.md');
    writeFileSync(prior, bytes(manifest(planPublication(old))));
    const args = ['plan', '--source-run-id', '124', '--source-attempt', '1', '--fetched-at', '2026-10-26T00:00:00Z',
      '--motors', motors, '--curves', curves, '--previous', prior, '--out', join(dir, 'out'), '--summary', summary, '--commit', commit];
    const fetchImpl = vi.fn().mockRejectedValueOnce(new Error('transport')).mockResolvedValueOnce(response('', 503))
      .mockResolvedValueOnce(response(old.motorsBytes)).mockResolvedValueOnce(response(old.curvesBytes));
    const sleep = vi.fn(), stderr = vi.fn(), stdout = vi.fn();
    const options = { env: {}, sleep, delayMs: 0, attempts: 3, stderr, stdout, runCommand: readTestNozzles };
    expect(await main(args, { ...options, fetchImpl })).toBe(0);
    expect(sleep.mock.calls).toEqual([[0], [0]]);
    expect(readPublication(join(dir, 'out')).changed).toBe(false);
    expect(readFileSync(summary, 'utf8')).not.toContain('UNAVAILABLE');
    for (const [, options] of fetchImpl.mock.calls) expect(options.signal).toBeInstanceOf(AbortSignal);
    const fail = vi.fn().mockResolvedValue(response('', 503)); sleep.mockClear();
    expect(await main(args, { ...options, fetchImpl: fail })).toBe(0);
    expect(fail).toHaveBeenCalledTimes(6); expect(sleep).toHaveBeenCalledTimes(4);
    expect(readFileSync(summary, 'utf8')).toContain('UNAVAILABLE');
  });

  it('T6/T7: CLI replay says already published and upload summary records the final suffix', async () => {
    const input = { ...inputs(), sourceAttempt: '1' }, joined = joinedInput(input), plan = planPublication(joined);
    const { dir, motors, curves } = files(input), prior = join(dir, 'prior.json'), summary = join(dir, 'summary.md');
    const priorMotors = join(dir, 'prior-motors.json');
    writeFileSync(priorMotors, joined.motorsBytes);
    writeFileSync(prior, bytes({ schema: 1, current: plan.snapshotId, snapshots: [plan.entry] }));
    const args = ['plan', '--source-run-id', input.sourceRunId, '--source-attempt', '1', '--fetched-at', input.fetchedAt,
      '--commit', commit, '--motors', motors, '--curves', curves, '--previous', prior, '--out', join(dir, 'replay'),
      '--previous-motors', priorMotors, '--previous-curves', curves];
    const stdout = vi.fn(), stderr = vi.fn();
    expect(await main(args, { env: {}, stdout, stderr, runCommand: readTestNozzles })).toBe(0);
    expect(stderr).toHaveBeenCalledWith('already published as 2026-10-22');
    expect(stdout).toHaveBeenCalledWith('changed=false\nsnapshot=2026-10-22\nupdate=false\nreview=false\n');
    const b = bucket([[plan.uploads[0].key, bytes({ orphan: true })]]);
    expect(await main(['upload', '--plan', staged(plan)], { env: { ...env, GITHUB_STEP_SUMMARY: summary },
      stdout, stderr, runCommand: b.runCommand })).toBe(0);
    expect(readFileSync(summary, 'utf8')).toBe('Catalogue publication: published as 2026-10-22.2\n');
  });

  it('113-13c: a finished upload stays green when its summary line cannot be written', async () => {
    const plan = planPublication({ ...inputs(), sourceAttempt: '1' }), summary = join(tmp(), 'summary-dir');
    mkdirSync(summary);
    const b = bucket(), stdout = vi.fn(), stderr = vi.fn();
    expect(await main(['upload', '--plan', staged(plan)], { env: { ...env, GITHUB_STEP_SUMMARY: summary },
      stdout, stderr, runCommand: b.runCommand })).toBe(0);
    expect(stdout.mock.calls).toEqual([['published as 2026-10-22\n']]);
    expect(stderr.mock.calls.flat().join('\n')).toMatch(/^Catalogue publication: the step summary could not be written: EISDIR/);
    expect(stderr.mock.calls.flat().join('\n')).not.toMatch(/secret-key|secret-id/);
    expect(puts(b)).toContain(plan.uploads.at(-1).key);
  });

  it('can determine commit via injected read-only git, and returns failure when it cannot', async () => {
    const { dir, motors, curves } = files(), stderr = vi.fn();
    const args = ['plan', '--source-run-id', '123', '--fetched-at', '2026-10-25T00:00:00.000Z', '--motors', motors, '--curves', curves, '--previous', 'none', '--out', join(dir, 'plan')];
    const runCommand = vi.fn().mockResolvedValueOnce({ status: 0, stdout: `${commit}\n` }).mockResolvedValueOnce(committedNozzles());
    expect(await main(args, { env: {}, runCommand, stdout: vi.fn(), stderr })).toBe(0);
    expect(runCommand).toHaveBeenCalledWith('git', ['rev-parse', 'HEAD'], { env: {} });
    expect(runCommand.mock.calls[1][1]).toEqual(['show', `${commit}:${nozzlePath}`]);
    expect(readPublication(join(dir, 'plan')).entry.commit).toBe(commit);
    expect(await main(args, { env: {}, runCommand: vi.fn().mockResolvedValue({ status: 1 }), stderr })).toBe(1);
    expect(stderr.mock.calls.at(-1)[0]).toContain('Cannot determine commit');
  });
});
