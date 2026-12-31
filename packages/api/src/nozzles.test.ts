import { afterEach, expect, it, vi } from 'vitest';
import { expectReviewedNozzleFields } from '../../app/scripts/nozzle-census.testSupport.js';
import data from '../../app/src/data/nozzles.json';
import { nozzleData } from '../../app/src/services/nozzleData.js';
import { projectNozzleRow } from '../../app/src/services/nozzleProjection.mjs';
import * as headless from '../../app/src/headless/index.js';
import * as admission from './admission.js';
import { TEST_KEY, testEnv } from './auth.testSupport.js';
import * as upload from './body.js';
import { noteEcho } from './fileStrings.js';
import { worker } from './index.js';

const keyedRows = data.motors.filter(row => row.motorId);
const firstId = keyedRows[0]!.motorId!;
const secondId = keyedRows.find(row => row.motorId !== firstId)!.motorId!;
const currentIds = new Set(keyedRows.map(row => row.motorId));
let unusedId = 0;
while (currentIds.has(unusedId.toString(16).padStart(24, '0'))) unusedId++;
const unknownId = unusedId.toString(16).padStart(24, '0');
const ctx = { waitUntil: vi.fn() };

function fetchNozzles(ids: readonly string[] = [], env = testEnv, authorization = `Bearer ${TEST_KEY}`) {
  const url = new URL('http://local/nozzles');
  for (const id of ids) url.searchParams.append('motorId', id);
  return worker.fetch(new Request(url, { headers: authorization ? { Authorization: authorization } : {} }), env, ctx);
}

afterEach(() => { vi.restoreAllMocks(); ctx.waitUntil.mockClear(); });

it('projects and serves a Tripoli row with its motor maker, public credit and no part number', async () => {
  const publicRow = { motorId: unknownId, manufacturer: 'RATT', designation: 'I80', casingDiameterMm: 29,
    exitDiameterIn: .55, exitDiameterM: .01397, throatDiameterIn: .265, throatDiameterM: .006731,
    exitSource: 'tripoli-sheet', exitConfidence: 'medium', confidenceNote: 'Tripoli Motor Testing data kept by Sue McMurray.' };
  const row = { ...publicRow, provenance: { exitFrom: 'Tripoli Motor Testing, 2000, Sue McMurray' } };
  expect(projectNozzleRow(row as (typeof data.motors)[number])).toEqual(publicRow);
  const fixture = { ...data, motors: [row] };
  vi.spyOn(nozzleData, 'load').mockResolvedValue({ ...fixture, default: fixture } as unknown as Awaited<ReturnType<typeof nozzleData.load>>);
  const response = await fetchNozzles([unknownId]);
  expect(response.status).toBe(200);
  expect((await response.json()).nozzles.motors).toEqual([publicRow]);
});

it('serves all keyed rows, preserving their fields and units while stripping private source paths', async () => {
  const response = await fetchNozzles();
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('private, max-age=3600');
  expect(response.headers.get('Vary')).toBe('Authorization');
  const raw = await response.text();
  expect(raw).not.toMatch(/"(?:provenance|assemblyDrawings?|exitFrom)"|\.(?:pdf|mhtml)\b|[a-z]:[\\/]/i);
  const health = await worker.fetch(new Request('http://local/health'), undefined, ctx);
  const { ok: _ok, api: _api, ...healthStamp } = await health.json();
  const { generated, catalogueGenerated, source, rule } = data;
  const motors = keyedRows.map(({ provenance: _provenance, alternatives, ...row }) => ({ ...row,
    ...(alternatives === undefined ? {} : { alternatives: alternatives.map(({ assemblyDrawing: _drawing, ...alternative }) => alternative) }),
  }));
  const body = JSON.parse(raw);
  expect(Object.keys(body)).toEqual(['api', 'nozzles', 'appVersion', 'engine', 'catalogue']);
  expect(body).toEqual({ api: '1', nozzles: { generated, catalogueGenerated, source, rule, motors }, ...healthStamp });
});

it('requires explicit review of every bundled row and nested field', async () => {
  // The equality test above catches omissions. This census also catches an unreviewed field that leaks through.
  expect((await fetchNozzles()).status).toBe(200);
  expectReviewedNozzleFields(data.motors);
});

it.each([
  ['one ID', [firstId]],
  ['several IDs', [secondId, firstId]],
  ['repeated IDs', [firstId, firstId, secondId]],
  ['an unknown ID', [unknownId]],
  ['known and unknown IDs', [unknownId, firstId]],
  ['the occurrence limit', Array.from({ length: 200 }, () => firstId)],
] as const)('filters by %s without duplicating rows or changing snapshot order', async (_label, ids) => {
  const response = await fetchNozzles(ids);
  expect(response.status).toBe(200);
  const { nozzles } = await response.json() as { nozzles: { motors: { motorId: string }[] } };
  expect(nozzles.motors.map(row => row.motorId)).toEqual(keyedRows.filter(row => ids.includes(row.motorId!)).map(row => row.motorId));
});

it.each(['', 'g'.repeat(24), 'A'.repeat(24), 'a'.repeat(23), 'a'.repeat(25), `${'a'.repeat(24)}\n`, '<private>'])('refuses malformed motorId %j', async id => {
  const response = await fetchNozzles([firstId, id]);
  expect(response.status).toBe(400);
  expect(response.headers.has('Cache-Control')).toBe(false);
  expect(await response.json()).toMatchObject({ error: { code: 'INVALID_MOTOR_ID', message: 'Motor IDs must be 24 lowercase hexadecimal characters.' } });
});

it('counts repeated IDs against the cap and applies the bounded refusal allowance', async () => {
  const limit = vi.fn().mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false });
  const env = { ...testEnv, RATE_LIMITER: { limit } };
  const load = vi.spyOn(nozzleData, 'load');
  const response = await fetchNozzles(Array.from({ length: 201 }, () => firstId), env);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: 'TOO_MANY_MOTOR_IDS' } });
  const limited = await fetchNozzles(['invalid'], env);
  expect(limited.status).toBe(429);
  expect(limited.headers.get('Retry-After')).toBe('60');
  expect(limit.mock.calls).toEqual([[{ key: 'refused:test' }], [{ key: 'refused:test' }]]);
  expect(load).not.toHaveBeenCalled();
});

it.each([['', 'API_KEY_REQUIRED'], ['Bearer wrong', 'API_KEY_INVALID']])('requires a valid key (%s)', async (authorization, code) => {
  const load = vi.spyOn(nozzleData, 'load');
  const limit = vi.fn();
  const response = await fetchNozzles(['invalid'], { ...testEnv, RATE_LIMITER: { limit } }, authorization);
  expect(response.status).toBe(401);
  expect(response.headers.get('WWW-Authenticate')).toBe('Bearer realm="mmrsim-api"');
  expect(await response.json()).toMatchObject({ error: { code } });
  expect(load).not.toHaveBeenCalled();
  expect(limit).not.toHaveBeenCalled();
});

it('checks the shared work allowance before loading the bundled data', async () => {
  const load = vi.spyOn(nozzleData, 'load');
  const limit = vi.fn().mockResolvedValueOnce({ success: false }).mockRejectedValueOnce(new Error('private limiter detail'));
  const env = { ...testEnv, RATE_LIMITER: { limit } };
  const limited = await fetchNozzles([], env);
  expect(limited.status).toBe(429);
  expect(limited.headers.get('Retry-After')).toBe('60');
  const unavailable = await fetchNozzles([], env);
  expect(unavailable.status).toBe(503);
  expect(unavailable.headers.get('Retry-After')).toBe('5');
  expect(await unavailable.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
  expect(limit.mock.calls).toEqual([[{ key: 'test' }], [{ key: 'test' }]]);
  expect(load).not.toHaveBeenCalled();
});

it('refuses a keyed request with no limiter binding as not configured, before loading the data', async () => {
  const load = vi.spyOn(nozzleData, 'load');
  const response = await fetchNozzles([], { API_KEYS: testEnv.API_KEYS, RATE_LIMITER: undefined } as unknown as typeof testEnv);
  expect(response.status).toBe(503);
  expect(response.headers.get('Retry-After')).toBeNull();
  expect(await response.json()).toMatchObject({ error: { code: 'NOT_CONFIGURED' } });
  expect(load).not.toHaveBeenCalled();
});

it('omits rows that lose an ID and includes newly keyed rows, with safe text', async () => {
  const withoutId = { ...keyedRows[0]! };
  Reflect.deleteProperty(withoutId, 'motorId');
  const designation = 'New\u202e motor';
  const newlyKeyed = { ...withoutId, designation };
  Reflect.set(newlyKeyed, 'motorId', unknownId);
  const fixture = { ...data, motors: [withoutId, newlyKeyed] };
  vi.spyOn(nozzleData, 'load').mockResolvedValue({ ...fixture, default: fixture });
  const response = await fetchNozzles();
  expect(response.status).toBe(200);
  expect((await response.json()).nozzles.motors).toEqual([expect.objectContaining({ motorId: unknownId, designation: noteEcho(designation) })]);
});

it('serves only reviewed fields from a loaded motor, alternative and Medusa record', async () => {
  const alternative = { nozzlePartNo: 'test alternative', exitDiameterM: 0.01, exitDiameterIn: 0.4, throatDiameterM: 0.005, lomDescription: 'Test alternate exit' };
  const medusa = { openOuterThroats: 2, outerCountAssumed: false, centerExitIn: 0.4, outerExitIn: 0.2, centerThroatIn: 0.1 };
  const publicRow = {
    motorId: unknownId, manufacturer: 'Test manufacturer', designation: 'Test motor', caseFamily: 'Test case',
    nozzlePartNo: 'test nozzle', exitSource: 'Test source', exitConfidence: 'Test confidence',
    alternatives: [alternative], medusa,
  };
  const sourcePath = 'C:\\private\\drawing.pdf';
  const unreviewed = { unreviewedField: 'Unreviewed text', sourcePath };
  const fixture = { ...data, motors: [{
    ...publicRow, ...unreviewed, provenance: { assemblyDrawings: [sourcePath] },
    alternatives: [{ ...alternative, ...unreviewed, assemblyDrawing: sourcePath }],
    medusa: { ...medusa, ...unreviewed },
  }] };
  // The JSON import type describes today's rows; this fixture exercises future field additions.
  vi.spyOn(nozzleData, 'load').mockResolvedValue({ ...fixture, default: fixture } as unknown as Awaited<ReturnType<typeof nozzleData.load>>);

  const response = await fetchNozzles();
  expect(response.status).toBe(200);
  const { nozzles } = await response.json();
  expect(nozzles.motors).toEqual([publicRow]);
});

it('serves only reviewed Medusa fields on an alternative (v0.235, CAT-5)', async () => {
  const altMedusa = { openOuterThroats: 3, outerCountAssumed: false, centerExitIn: 0.5, outerExitIn: 0.375, centerThroatIn: 0.266, outerThroatIn: 0.213 };
  const alternative = { nozzlePartNo: 'test alternative', exitDiameterM: 0.02, exitDiameterIn: 0.79, throatDiameterM: 0.006, lomDescription: 'Test Medusa alternative', medusa: altMedusa };
  const publicRow = {
    motorId: unknownId, manufacturer: 'Test manufacturer', designation: 'Test motor', caseFamily: 'Test case',
    nozzlePartNo: 'test nozzle', exitSource: 'Test source', exitConfidence: 'Test confidence', alternatives: [alternative],
  };
  const sourcePath = 'C:\\private\\drawing.pdf';
  const fixture = { ...data, motors: [{
    ...publicRow, provenance: { assemblyDrawings: [sourcePath] },
    alternatives: [{ ...alternative, assemblyDrawing: sourcePath, medusa: { ...altMedusa, unreviewedField: 'Unreviewed text', sourcePath } }],
  }] };
  vi.spyOn(nozzleData, 'load').mockResolvedValue({ ...fixture, default: fixture } as unknown as Awaited<ReturnType<typeof nozzleData.load>>);

  const response = await fetchNozzles();
  expect(response.status).toBe(200);
  expect((await response.json()).nozzles.motors).toEqual([publicRow]);
});

it('serves a keyed GET even when upload and kernel checks would refuse designs', async () => {
  const poisoned = vi.spyOn(headless, 'kernelPoisoned').mockReturnValue(true);
  const busy = vi.spyOn(admission, 'kernelBusy').mockReturnValue(true);
  const kernelJob = vi.spyOn(admission, 'kernelJob');
  const prepare = vi.spyOn(upload.BodyReservation.prototype, 'prepare');
  const release = vi.spyOn(upload.BodyReservation.prototype, 'release');
  const read = vi.spyOn(upload, 'readBody');
  const limit = vi.fn().mockResolvedValue({ success: true });
  expect((await fetchNozzles([firstId], { ...testEnv, RATE_LIMITER: { limit } })).status).toBe(200);
  expect(limit.mock.calls).toEqual([[{ key: 'test' }]]);
  for (const spy of [poisoned, busy, kernelJob, prepare, release, read, ctx.waitUntil]) expect(spy).not.toHaveBeenCalled();
});

it('returns a plain stamped 503 when the lazy load fails', async () => {
  vi.spyOn(nozzleData, 'load').mockRejectedValue(new Error('C:\\private\\drawing.pdf'));
  const response = await fetchNozzles();
  expect(response.status).toBe(503);
  expect(response.headers.has('Cache-Control')).toBe(false);
  expect(await response.json()).toEqual({
    error: { code: 'NOZZLE_DATA_UNAVAILABLE', message: 'The nozzle data could not be loaded. Please try again later.' },
    appVersion: expect.any(String), engine: expect.any(Object), catalogue: expect.any(Object),
  });
});
