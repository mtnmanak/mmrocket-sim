import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDigests as appFileDigests, headerMasses as appHeaderMasses, isSampleList } from '../src/services/thrustcurve.ts';
import { usableMotorMasses } from '../src/services/motorMass.ts';
import { BATCH, addDigests, addDigestsMain, cli, compactFile, curvesDocument, downloadRawFiles, fetchCurves, headerMasses, main, rawDigests, recurate } from './fetch-motor-curves.mjs';
import { hasCurveCurationMetadata, PREFERRED_CURVE_FILES, QUARANTINED_CURVE_FILES } from '../src/services/curveCuration.mjs';
import { digestMotorFile, hasSingleMotorHeader } from './motor-digest.mjs';
import { ThrustcurveChallengeError, ThrustcurveUnavailableError } from './thrustcurve-client.mjs';
import { catalogueIdHash } from './fetch-motor-db.mjs';

/**
 * fetch-motor-curves.mjs against a stand-in for thrustcurve.org — never the
 * network. Until 2026-09-22 its work ran at import, so none of this could be
 * tested, and a failed batch was reported only after the short bundle had been
 * written (audit 2026-09-22, Tests rows 480 and 523).
 */

// Every case injects its download; a reach for the real network fails loudly.
vi.stubGlobal('fetch', async () => { throw new Error('global fetch called'); });
const simFile = { source: 'cert', format: 'RASP' };

it.each([
  ['503', { ok: false, status: 503 }],
  ['challenge', new ThrustcurveChallengeError('https://www.thrustcurve.org/api/v1/download.json', 403)],
  ['unavailable', new ThrustcurveUnavailableError('https://www.thrustcurve.org/api/v1/download.json', 503)],
])('stops a mislabelled batch on an individual retry %s, preserving the reason', async (_kind, outcome) => {
  const reason = outcome instanceof Error ? outcome.message : `HTTP ${outcome.status}`;
  const motors = Array.from({ length: BATCH + 3 }, (_, i) => ({
    motorId: `motor-${i}`, manufacturerAbbrev: 'Test', designation: `motor-${i}`,
  }));
  const good = { ...simFile, motorId: motors[0].motorId, simfileId: 'good', samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 10 }] };
  const calls = [];
  const sleep = vi.fn(async () => {});
  const got = await fetchCurves(motors, {
    fetchImpl: async (_url, opts) => {
      const ids = JSON.parse(opts.body).motorIds;
      calls.push(ids);
      if (calls.length === 1) return { ok: true, status: 200, json: async () => ({ results: [good, { ...good, motorId: 'foreign' }] }) };
      if (outcome instanceof Error) throw outcome;
      return outcome;
    }, sleep, log: () => {},
  });
  expect(calls).toEqual([motors.slice(0, BATCH).map(m => m.motorId), [motors[1].motorId]]);
  expect(got.failed).toEqual(motors.slice(1).map(m => `Test ${m.designation}: ${reason}`));
  expect(Object.keys(got.curves)).toEqual([motors[0].motorId]);
  expect(got.files).toBe(1);
  expect(curvesDocument(got, 'x', 'y').complete).toBeUndefined();
  expect(sleep.mock.calls).toEqual([[250], [250]]);
});

const [preferred] = PREFERRED_CURVE_FILES;
const [quarantined] = QUARANTINED_CURVE_FILES;
const countedFile = ({ simfileId, motorId }) => ({
  ...simFile, simfileId, motorId, samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 10 }],
});

it('Dec21:S1e-b1 keeps an id-less download out of a curated bundle only for the affected motor', async () => {
  const ordinary = { motorId: 'ordinary', designation: 'C6' };
  const rows = [quarantined, ordinary];
  const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({
    results: rows.map(({ motorId }) => countedFile({ motorId })),
  }) }));
  const got = await fetchCurves(rows, { fetchImpl, sleep: async () => {}, log: () => {} });
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(Object.keys(got.curves)).toEqual([ordinary.motorId]);
});

it('validates curation IDs, ownership and separation against the shipped bundle', () => {
  const shipped = JSON.parse(readFileSync(new URL('../src/data/motorCurves.json', import.meta.url)));
  const all = [...PREFERRED_CURVE_FILES, ...QUARANTINED_CURVE_FILES];
  const ids = all.map(entry => entry.simfileId);
  expect(new Set(ids).size).toBe(ids.length);
  for (const entry of all) expect(entry.simfileId).toMatch(/^[0-9a-f]{24}$/);
  for (const { motorId, simfileId } of PREFERRED_CURVE_FILES) {
    expect(shipped.curves[motorId]).toContainEqual(expect.objectContaining({ simfileId, preferred: true }));
  }
  const files = Object.values(shipped.curves).flat();
  expect(files.filter(f => f.preferred === true)).toHaveLength(PREFERRED_CURVE_FILES.length);
  for (const file of files) {
    expect(hasCurveCurationMetadata(file)).toBe(true);
    if (/^[0-9a-f]{24}$/i.test(file.simfileId)) expect(file.fileCreated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  }
  for (const { simfileId } of QUARANTINED_CURVE_FILES) {
    expect(files.some(f => f.simfileId === simfileId)).toBe(false);
  }
});

it('curates a refresh and accepts an owner whose only held file was quarantined', async () => {
  const sibling = { ...preferred, simfileId: '5f4294d20002e90000000001' };
  const anonymousDate = { motorId: preferred.motorId, simfileId: 'legacy-id' };
  const motors = [preferred, quarantined].map(entry => ({ motorId: entry.motorId, designation: entry.motorId }));
  const previous = { curves: { [quarantined.motorId]: [compactFile(countedFile(quarantined))] } };
  const refresh = async results => fetchCurves(motors, {
    fetchImpl: async () => ({ ok: true, json: async () => ({ results: results.map(countedFile) }) }),
    sleep: async () => {}, log: () => {}, previous,
  });
  const output = await refresh([quarantined, preferred, sibling, anonymousDate]);
  expect(output).toMatchObject({ failed: [], files: 3, points: 6 });
  expect(output.curves).not.toHaveProperty(quarantined.motorId);
  const doc = curvesDocument(output, '2026-12-10', '2026-12-11');
  expect(doc.complete).toBe(true);
  expect(doc.curves[preferred.motorId]).toEqual([
    { ...compactFile(countedFile(preferred)), fileCreated: '2026-10-27', preferred: true },
    { ...compactFile(countedFile(sibling)), fileCreated: '2020-08-23' },
    compactFile(countedFile(anonymousDate)),
  ]);
  expect((await refresh([preferred])).failed).toEqual([]);
  previous.curves[quarantined.motorId].push(compactFile(countedFile({ ...quarantined, simfileId: 'other' })));
  expect((await refresh([preferred])).failed).toHaveLength(1);
});

it.each([
  ['owner', 'batch'], ['different motor', 'batch'],
  ['owner', 'retry'], ['different motor', 'retry'],
])('fails a previously curved %s when only a quarantined file is returned in the %s', async (owner, request) => {
  const motorId = owner === 'owner' ? quarantined.motorId : 'm1';
  const motor = { motorId, manufacturerAbbrev: 'Test', designation: 'C6' };
  const previous = { curves: { [motorId]: [compactFile(countedFile({ motorId, simfileId: 'good' }))] } };
  const withheld = countedFile({ ...quarantined, motorId });
  const foreign = countedFile({ motorId: 'foreign', simfileId: 'foreign' });
  const fetchImpl = vi.fn().mockImplementationOnce(async () => ({
    ok: true, json: async () => ({ results: [request === 'retry' ? foreign : withheld] }),
  })).mockImplementationOnce(async () => ({ ok: true, json: async () => ({ results: [withheld] }) }));
  const got = await fetchCurves([motor], { fetchImpl, sleep: async () => {}, log: () => {}, previous });
  expect(fetchImpl).toHaveBeenCalledTimes(request === 'retry' ? 2 : 1);
  expect(got.curves).toEqual({});
  expect(got.failed).toEqual([expect.stringMatching(/Test C6:.*had curves/)]);
  expect(curvesDocument(got, '2026-12-10', '2026-12-11').complete).toBeUndefined();
});

it.each(['batch', 'individual retry'])('rejects a foreign quarantined row in the %s for a new motor', async (request) => {
  const motor = { motorId: 'new', manufacturerAbbrev: 'Test', designation: 'C6' };
  const withheld = countedFile(quarantined);
  const foreign = countedFile({ motorId: 'foreign', simfileId: 'foreign' });
  const answer = file => async () => ({ ok: true, json: async () => ({ results: [file] }) });
  const fetchImpl = vi.fn()
    .mockImplementationOnce(answer(request === 'batch' ? withheld : foreign))
    .mockImplementationOnce(answer(request === 'batch' ? foreign : withheld));
  const got = await fetchCurves([motor], { fetchImpl, sleep: async () => {}, log: () => {} });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(got.curves).toEqual({});
  expect(got.failed).toEqual(['Test C6: download.json returned no usable file for the requested motor after individual retry']);
  expect(curvesDocument(got, '2026-12-10', '2026-12-11').complete).toBeUndefined();
});

it.each([true, false])('S10c-g4 accounts for an advertised quarantined file only for its recorded owner (%s)', async owner => {
  const motorId = owner ? quarantined.motorId : 'different-motor';
  const output = await fetchCurves([{ motorId, designation: 'Fixture', dataFiles: 1 }], {
    fetchImpl: async () => ({ ok: true, json: async () => ({ results: [countedFile({ ...quarantined, motorId })] }) }),
    sleep: async () => {}, log: () => {},
  });
  expect(output.files).toBe(0);
  expect(output.failed).toHaveLength(owner ? 0 : 1);
});

it('recurates offline, preserving record evidence and becoming byte-idempotent', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'recurate-'));
  try {
    const path = join(fixture, 'motorCurves.json');
    const held = { ...compactFile(countedFile(preferred)), masses: { totalWeightG: 89, propWeightG: 42 }, digests: ['a'.repeat(32)] };
    const dates = { generated: '2026-12-11', catalogueGenerated: '2026-12-10' };
    writeFileSync(path, JSON.stringify({ complete: true, ...dates, motors: 2, files: 2,
      curves: { [quarantined.motorId]: [compactFile(countedFile(quarantined))], [preferred.motorId]: [held] } }));
    expect(recurate(path)).toBe(0);
    const result = readFileSync(path);
    expect(JSON.parse(result)).toEqual({ complete: true, ...dates, motors: 1, files: 1,
      curves: { [preferred.motorId]: [{ ...held, fileCreated: '2026-10-27', preferred: true }] } });
    expect(recurate(path)).toBe(0);
    expect(readFileSync(path)).toEqual(result);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

const heldForRecuration = compactFile(countedFile({ motorId: 'm1', simfileId: 'held' }));

it('refuses to recurate the shipped Klima B2 file with only its loaded mass', () => {
  const { curves } = JSON.parse(readFileSync(new URL('../src/data/motorCurves.json', import.meta.url)));
  const motorId = '5f7695bd9503a10004898855';
  expect(curves[motorId]).toHaveLength(1);
  const [file] = curves[motorId];
  expect(file.simfileId).toBe('5f8c7be563ef420004f3dfcc');
  delete file.masses.propWeightG;

  const dir = mkdtempSync(join(tmpdir(), 'recurate-'));
  const path = join(dir, 'motorCurves.json');
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const before = JSON.stringify({
      complete: true, generated: '2026-12-11', catalogueGenerated: '2026-12-10', motors: 1, files: 1,
      curves: { [motorId]: [file] },
    }, null, 2);
    writeFileSync(path, before);
    expect(recurate(path)).toBe(1);
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/5f8c7be563ef420004f3dfcc.*masses/));
    expect(readFileSync(path, 'utf8')).toBe(before);
  } finally {
    error.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each([
  [89, 42], [89, 89], [89, 89 + 5e-10], [89, 89 + 2e-9], [1e18, 1e18 + 1024],
  [1e18 + 1024, 42], [89, 90], [89, 0], [89, -1], [0, 0], [undefined, 42], [null, 42],
])('recurates masses %s g loaded and %s g propellant only when the runtime accepts them', (totalWeightG, propWeightG) => {
  const dir = mkdtempSync(join(tmpdir(), 'recurate-'));
  const path = join(dir, 'motorCurves.json');
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const before = JSON.stringify({
      complete: true, generated: '2026-12-11', catalogueGenerated: '2026-12-10', motors: 1, files: 1,
      curves: { m1: [{ ...heldForRecuration, masses: { totalWeightG, propWeightG } }] },
    });
    writeFileSync(path, before);
    const usable = usableMotorMasses(totalWeightG, propWeightG);
    expect(recurate(path)).toBe(usable ? 0 : 1);
    if (!usable) expect(readFileSync(path, 'utf8')).toBe(before);
  } finally {
    error.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each([
  [{ curves: [] }, /curves.*object/],
  [{ curves: null }, /curves.*object/],
  [{ curves: { m1: null } }, /m1.*array/],
  [{ curves: { m1: [null] } }, /m1.*identity/],
  [{ curves: { m1: [{ ...heldForRecuration, simfileId: 4 }] } }, /m1.*identity/],
  [{ curves: { m1: [{ ...heldForRecuration, samples: 'corrupt' }] } }, /m1.*samples/],
  [{ curves: { m1: [{ ...heldForRecuration, samples: [[0, 0], [1, -1]] }] } }, /m1.*samples/],
  [{ curves: { m1: [{ ...heldForRecuration, masses: 'corrupt' }] } }, /m1.*masses/],
  [{ curves: { m1: [{ ...heldForRecuration, masses: { totalWeightG: '89', propWeightG: 42 } }] } }, /m1.*masses/],
  [{ curves: { m1: [{ ...heldForRecuration, digests: 'a'.repeat(32) }] } }, /m1.*digests/],
  [{ curves: { m1: [{ ...heldForRecuration, digests: [] }] } }, /m1.*digests/],
  [{ curves: { m1: [{ ...heldForRecuration, digests: ['a'.repeat(32), 'corrupt'] }] } }, /m1.*digests/],
  [{ curves: { m1: [{ ...heldForRecuration, fileCreated: '2026-11-01' }] } }, /m1.*fileCreated/],
  [{ curves: { m1: [{ ...heldForRecuration, preferred: false }] } }, /m1.*preferred/],
  [{ complete: false }, /complete/],
  [{ generated: '2026-02-30' }, /generated/],
  [{ catalogueGenerated: 'Dec 15, 2026' }, /catalogueGenerated/],
])('refuses to recurate malformed input %j without changing its bytes', (patch, reason) => {
  const dir = mkdtempSync(join(tmpdir(), 'recurate-'));
  const path = join(dir, 'motorCurves.json');
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const before = JSON.stringify({
      complete: true, generated: '2026-12-11', catalogueGenerated: '2026-12-10', motors: 1, files: 1,
      curves: { m1: [heldForRecuration] }, ...patch,
    });
    writeFileSync(path, before);
    expect(recurate(path)).toBe(1);
    expect(error).toHaveBeenCalledWith(expect.stringMatching(reason));
    expect(readFileSync(path, 'utf8')).toBe(before);
  } finally {
    error.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});

const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');

it.each(['mislabelled', 'unusable'])('classifies a %s first-pull motor beside a good batch-mate', async kind => {
  const got = await fetchCurves(['new', 'good'].map(motorId => ({ motorId, manufacturerAbbrev: 'Test', designation: motorId })), {
    fetchImpl: async () => ({ ok: true, json: async () => ({ results: [
      { motorId: kind === 'mislabelled' ? 'other' : 'new', simfileId: 'bad', samples: [{ time: 0, thrust: 0 }] },
      { ...simFile, motorId: 'good', simfileId: 'good', samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 10 }] },
    ] }) }), sleep: async () => {}, log: () => {},
  });
  expect(got.failed).toHaveLength(kind === 'mislabelled' ? 1 : 0);
  if (kind === 'mislabelled') expect(got.failed[0]).toContain('Test new:');
  expect(got.curves.good).toHaveLength(1);
  expect(curvesDocument(got, 'x', 'y').complete).toBe(kind === 'mislabelled' ? undefined : true);
});

it('does not publish absence from an unrelated first-pull answer', async () => {
  for (const result of [
    { motorId: 'other', simfileId: 'file', samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 10 }] },
  ]) {
    const got = await fetchCurves([{ motorId: 'new', manufacturerAbbrev: 'Test', designation: 'C6' }], {
      fetchImpl: async () => ({ ok: true, json: async () => ({ results: [result] }) }),
      sleep: async () => {}, log: () => {},
    });
    expect(got.failed).toHaveLength(1);
    expect(curvesDocument(got, 'x', 'y').complete).toBeUndefined();
  }
});

it('warns once and completes when own listed files have unusable samples and valid identities', async () => {
  const log = vi.fn();
  const got = await fetchCurves([{ motorId: 'new', manufacturerAbbrev: 'Test', designation: 'C6' }], {
    fetchImpl: async () => ({ ok: true, json: async () => ({ results: [
      { ...simFile, motorId: 'new', simfileId: 'held', samples: [{ time: 0, thrust: 0 }] },
      { ...simFile, motorId: 'new', simfileId: 'other', samples: [] },
    ] }) }), sleep: async () => {}, log,
  });
  expect(got.failed).toEqual([]);
  expect(got.curves).toEqual({});
  expect(curvesDocument(got, 'x', 'y').complete).toBe(true);
  expect(log.mock.calls.flat().filter(s => s.includes('WARNING'))).toEqual([
    expect.stringMatching(/Test C6:.*no usable curve.*samples/),
  ]);
});

it.each([false, true])('retries only unanswered motors of a mixed mislabelled batch once (still unanswered: %s)', async fails => {
  const calls = [];
  const good = motorId => ({ ...simFile, motorId, simfileId: motorId, samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 10 }] });
  const got = await fetchCurves(['good', 'bad', 'missing'].map(motorId => ({ motorId, manufacturerAbbrev: 'Test', designation: motorId })), {
    fetchImpl: async (_url, opts) => {
      const ids = JSON.parse(opts.body).motorIds;
      calls.push(ids);
      return { ok: true, json: async () => ({ results: ids.length > 1
        ? [good('good'), { motorId: 'bad', samples: [] }, good('foreign')]
        : fails ? [good('foreign')] : [good(ids[0])] }) };
    }, sleep: async () => {}, log: () => {},
  });
  expect(calls).toEqual([['good', 'bad', 'missing'], ['missing']]);
  expect(got.failed).toHaveLength(fails ? 1 : 0);
  expect(Object.keys(got.curves)).toEqual(fails ? ['good'] : ['good', 'missing']);
});

// A motor the last bundle had curves for must not lose them to one empty answer (ci-3 / owner Q2), retried or not.
it('fails, not warns, when a previously curved motor comes back empty on its individual retry', async () => {
  const got = await fetchCurves(['good', 'missing'].map(motorId => ({ motorId, manufacturerAbbrev: 'Test', designation: motorId })), {
    fetchImpl: async (_url, opts) => {
      const ids = JSON.parse(opts.body).motorIds;
      return { ok: true, json: async () => ({ results: ids.length > 1
        ? ['good', 'foreign'].map(motorId => ({ ...simFile, motorId, samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 10 }] }))
        : [] }) };
    }, sleep: async () => {}, log: () => {}, previous: { curves: { missing: [{}] } },
  });
  expect(got.failed).toEqual([expect.stringMatching(/Test missing:.*had curves/)]);
  expect(curvesDocument(got, 'x', 'y').complete).toBeUndefined();
});

it.each([null, { curves: {} }])('warns and completes on a clean empty individual retry for a motor with no previous curves (previous: %j)', async previous => {
  const calls = [];
  const log = vi.fn();
  const got = await fetchCurves(['good', 'missing'].map(motorId => ({ motorId, manufacturerAbbrev: 'Test', designation: motorId })), {
    fetchImpl: async (_url, opts) => {
      const ids = JSON.parse(opts.body).motorIds;
      calls.push(ids);
      return { ok: true, json: async () => ({ results: ids.length > 1
        ? ['good', 'foreign'].map(motorId => ({ ...simFile, motorId, samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 10 }] }))
        : [] }) };
    }, sleep: async () => {}, log, previous,
  });
  expect(calls).toEqual([['good', 'missing'], ['missing']]);
  expect(got.failed).toEqual([]);
  expect(Object.keys(got.curves)).toEqual(['good']);
  expect(curvesDocument(got, 'x', 'y').complete).toBe(true);
  expect(log.mock.calls.flat().filter(s => s.includes('WARNING'))).toEqual([
    expect.stringMatching(/Test missing:.*no published curve/),
  ]);
});

it('does not cache unrelated raw files as an empty first-pull answer', async () => {
  await expect(downloadRawFiles(['new'], {
    fetchImpl: async () => ({ ok: true, json: async () => ({ results: [
      { motorId: 'other', simfileId: 'file', format: 'RASP', data: 'cmF3' },
    ] }) }), sleep: async () => {}, log: () => {},
  })).rejects.toThrow(/no usable raw file/);
});

it.each(['mislabelled', 'unusable'])('rejects a %s raw first-pull motor beside a good batch-mate', async kind => {
  await expect(downloadRawFiles(['new', 'good'], {
    fetchImpl: async () => ({ ok: true, json: async () => ({ results: [
      { motorId: kind === 'mislabelled' ? 'other' : 'new', simfileId: 'bad', data: '' },
      { motorId: 'good', simfileId: 'good', data: 'cmF3' },
    ] }) }), sleep: async () => {}, log: () => {},
  })).rejects.toThrow(/no usable raw file/);
});

it.each([null, {}, { results: [null] }, { results: [{ motorId: 42 }] }, 429])('raw census refuses %j and pauses before rejecting without another batch', async body => {
  const events = [];
  const operation = downloadRawFiles(Array.from({ length: BATCH + 1 }, (_, i) => `motor-${i}`), {
    fetchImpl: async () => { events.push('request'); return { ok: body !== 429, status: 429, json: async () => body }; },
    sleep: async ms => { events.push(ms); }, log: () => {},
  });
  await expect(operation).rejects.toThrow(body === 429 ? /HTTP 429/ : /download.json.*shape/);
  expect(events).toEqual(['request', 250]);
});

it('raw census retains prototype-named file IDs as own records', async () => {
  const raw = await downloadRawFiles(['motor'], {
    fetchImpl: async () => ({ ok: true, json: async () => ({ results: ['__proto__', 'constructor', 'toString'].map(simfileId =>
      ({ motorId: 'motor', simfileId, format: 'RASP', data: 'cmF3' })) }) }),
    sleep: async () => {}, log: () => {},
  });
  expect(Object.keys(raw)).toEqual(['__proto__', 'constructor', 'toString']);
  for (const id of Object.keys(raw)) expect(raw[id]).toEqual({ motorId: 'motor', format: 'RASP', source: undefined, data: 'cmF3' });
});

it('raw census refuses to overwrite another requested motor’s simulator-file ID', async () => {
  await expect(downloadRawFiles(['a', 'b'], {
    fetchImpl: async () => ({ ok: true, json: async () => ({ results: ['a', 'b'].map(motorId =>
      ({ ...simFile, motorId, simfileId: 'shared', data: 'cmF3' })) }) }),
    sleep: async () => {}, log: () => {},
  })).rejects.toThrow(/Conflicting raw results/);
});

describe('raw census: a 200 batch with no usable raw file for motors that had curves', () => {
  const raw = (motorId) => ({ motorId, simfileId: `f-${motorId}`, format: 'RASP', data: 'cmF3' });
  const previous = { generated: '2026-09-21', curves: { a: [{ samples: [[0, 0]] }], b: [{ samples: [[0, 0]] }] } };
  const census = (ids, pick, options = { previous }) => {
    const events = [];
    const operation = downloadRawFiles(ids, {
      fetchImpl: async (_url, opts) => {
        events.push('request');
        return { ok: true, status: 200, json: async () => ({ results: pick(JSON.parse(opts.body).motorIds) }) };
      },
      sleep: async (ms) => { events.push(ms); }, log: () => {}, ...options,
    });
    return { operation, events };
  };

  it.each([
    ['{results: []}', () => []],
    ['results only for motors it did not request', (ids) => ids.map((id) => raw(`${id}-other`))],
    ['results without simfileId or data', (ids) => ids.flatMap((id) => [{ ...raw(id), simfileId: undefined }, { ...raw(id), data: '' }])],
    ['results with blank simfileId', (ids) => ids.map(id => ({ ...raw(id), simfileId: ' ' }))],
  ])('rejects %s and pauses before rejecting', async (_what, pick) => {
    const { operation, events } = census(['a', 'b'], pick);
    await expect(operation).rejects.toThrow(/download\.json returned no usable raw file for a batch whose motors had curves/);
    expect(events).toEqual(['request', 250]);
  });

  it('passes motors that never had curves, and any batch without previous', async () => {
    await expect(census(['c', 'd'], () => []).operation).resolves.toEqual({});
    await expect(census(['a', 'b'], () => [], {}).operation).resolves.toEqual({});
    await expect(census(['a', 'b'], () => [raw('a')], {}).operation).resolves.toEqual({ 'f-a': { motorId: 'a', format: 'RASP', source: undefined, data: 'cmF3' } });
    // A motor that had curves and one that never did: only the first needs a file.
    await expect(census(['a', 'c'], () => [raw('a')]).operation).resolves.toEqual({ 'f-a': { motorId: 'a', format: 'RASP', source: undefined, data: 'cmF3' } });
  });

  it('S2-2: rejects a partial batch that drops a motor that had curves, naming it, and pauses before rejecting', async () => {
    const { operation, events } = census(['a', 'b', 'c'], () => [raw('a')]);
    await expect(operation).rejects.toThrow('download.json returned no usable raw file for 1 motor that had curves: b');
    expect(events).toEqual(['request', 250]);
  });

  it('S2-2: keeps no raw file for a motor the batch did not ask for', async () => {
    const got = await census(['a'], (ids) => [...ids.map(raw), raw('b'), raw('elsewhere')]).operation;
    expect(Object.keys(got)).toEqual(['f-a']);
    // An answer holding only un-asked motors is still the empty batch it was.
    await expect(census(['a'], () => [raw('b')]).operation).rejects.toThrow(/no usable raw file for a batch whose motors had curves/);
  });
});

describe('headerMasses, the build-time mirror of thrustcurve.ts', () => {
  // The bundle stores the two numbers instead of the file, and the app then
  // trusts them; a bundled curve must yield exactly the masses a live download
  // of the same file would. So each case runs through BOTH copies.
  const cases = [
    ['BOM-prefixed RockSim masses', '\uFEFF<engine initWt="100" propWt="50"/>',
      { totalWeightG: 100, propWeightG: 50 }],
    ['BOM-prefixed RASP comment', '\uFEFF; comment\nE20 29 100 P 0.01 0.02 Home\n',
      { totalWeightG: 20, propWeightG: 10 }],
    ['S1c-5 single-quoted RockSim attributes', "<engine initWt='100' propWt='50'/>",
      { totalWeightG: 100, propWeightG: 50 }],
    ['padded RockSim masses', '<engine initWt=" 100 " propWt=" 50 "/>',
      { totalWeightG: 100, propWeightG: 50 }],
    ['comment attributes do not override the engine',
      '<!-- initWt="120" propWt="60" --><engine initWt="100" propWt="50"/>',
      { totalWeightG: 100, propWeightG: 50 }],
    ...['0x1 0x2', '0b1 0b10', '0o1 0o2'].map(masses =>
      ['non-decimal RASP masses', `E20 29 100 P ${masses} Home\n`, null]),
    ['a RASP header, kilograms', '; comment\n\nC6 18 70 3-5-7 0.0125 0.025 Estes\n0.1 5\n',
      { totalWeightG: 25, propWeightG: 12.5 }],
    ['RockSim attributes, grams', '<engine code="K480W" initWt="2059" propWt="1232" mfg="AeroTech"/>',
      { totalWeightG: 2059, propWeightG: 1232 }],
    ['an engine tag without its end, as v0.290 read it', '<engine code="K480W" initWt="2059" propWt="1232" mfg="AeroTech">',
      { totalWeightG: 2059, propWeightG: 1232 }],
    ['attributes outside an engine are not motor masses',
      'X initWt="100" propWt="40"\nC6 18 70 3 0.0125 0.025 Estes\n', null],
    ['propellant heavier than the motor', 'C6 18 70 3 0.0300 0.0231 Estes\n', null],
    ['a short header line', 'C6 18 70 3 0.0108\n', null],
    ['a negative mass', 'C6 18 70 3 -0.01 0.0231 Estes\n', null],
  ];
  for (const [what, text, want] of cases) {
    it(what, () => {
      const file = { data: b64(text) };
      expect(headerMasses(file)).toEqual(want);
      expect(appHeaderMasses(file)).toEqual(want);
    });
  }
  it('has nothing to read without the raw file', () => {
    expect(headerMasses({})).toBeNull();
  });
});

describe('compactFile', () => {
  it.each([{ format: undefined }, { source: undefined }, { format: 1 }, { source: null }, { simfileId: 42 }])(
    'rejects simulator-file metadata the browser cannot use: %j', patch => {
      const file = { format: 'RASP', source: 'cert', samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 10 }] };
      expect(compactFile(file)?.samples).toEqual([[0, 0], [1, 10]]);
      expect(compactFile({ ...file, ...patch })).toBeNull();
    },
  );
  it.each([
    [{ time: 0, thrust: 0 }, { time: 1, thrust: 10 }, { time: 2, thrust: -0.004 }],
    [{ time: -0.00001, thrust: 0 }, { time: 1, thrust: 10 }, { time: 2, thrust: 0 }],
  ])('keeps the digest through JSON bundle rounding: %j', (...samples) => {
    const rounded = samples.map(p => ({ time: Number(p.time.toFixed(4)), thrust: Number(p.thrust.toFixed(2)) }));
    expect(isSampleList(rounded)).toBe(true);
    const file = { ...simFile, motorId: 'm', simfileId: '5f4294d20002e90000000001', samples,
      data: b64('C6 18 70 3 .0125 .025 Estes\n0 0\n1 10\n2 0\n') };
    const held = compactFile(file);
    const bundle = JSON.parse(JSON.stringify({ curves: { m: [{ ...held, fileCreated: '2020-08-23', preferred: true }] } }));
    expect(held.digests).toHaveLength(1);
    expect(bundle.curves.m[0].samples).toEqual(rounded.map(p => [p.time || 0, p.thrust || 0]));
    expect(addDigests(bundle, [file])).toEqual({ added: 0, changed: 0, missing: 0, replaced: 0, unverifiable: [] });
    expect(bundle.curves.m[0].digests).toEqual(held.digests);
  });
  it.each([
    [[{ time: 0, thrust: 1 }, { time: 0, thrust: 2 }], true],
    [[{ time: 1, thrust: 1 }, { time: 1, thrust: 1 }], true],
    [[{ time: Number.MAX_VALUE, thrust: 1 }, { time: Number.MAX_VALUE, thrust: 2 }], false],
  ])('checks repairable and overflowing coincident times independently: %j', (samples, usable) => {
    const rounded = samples.map(p => ({ time: Number(p.time.toFixed(4)), thrust: Number(p.thrust.toFixed(2)) }));
    expect(compactFile({ ...simFile, samples }) !== null).toBe(isSampleList(rounded));
    expect(compactFile({ ...simFile, samples }) !== null).toBe(usable);
    expect(isSampleList(rounded)).toBe(usable);
  });
  it.each([
    [[{ time: -1, thrust: 10 }, { time: 1, thrust: 0 }]],
    [[{ time: 0, thrust: 10 }, { time: 1, thrust: -0.1 }]],
    [[{ time: 0, thrust: 10 }, { time: 0, thrust: 10 }]],
    [[{ time: 0.00001, thrust: 10 }, { time: 0.00002, thrust: 10 }]],
    [[{ time: 0, thrust: 10_000_001 }, { time: 1, thrust: 0 }]],
  ])('rejects samples the runtime cannot fly after rounding: %j', samples => {
    expect(compactFile({ ...simFile, samples })).toBeNull();
  });
  it('keeps [t, F] pairs at 4 and 2 decimals, and the header masses', () => {
    const c = compactFile({
      simfileId: 's1', source: 'cert', format: 'RASP',
      samples: [{ time: 0.012345, thrust: 10.126 }, { time: 1.5, thrust: 0 }],
      data: b64('C6 18 70 3 0.0125 0.025 Estes\n'),
    });
    expect(c).toEqual({
      simfileId: 's1', source: 'cert', format: 'RASP',
      samples: [[0.0123, 10.13], [1.5, 0]], masses: { totalWeightG: 25, propWeightG: 12.5 },
    });
  });
  it('drops a file with fewer than two samples or a non-finite one', () => {
    expect(compactFile({ ...simFile, samples: [{ time: 0, thrust: 1 }] })).toBeNull();
    expect(compactFile({ ...simFile, samples: [{ time: 0, thrust: 1 }, { time: NaN, thrust: 2 }] })).toBeNull();
  });
});

describe("desktop OpenRocket's digest, stored per file", () => {
  // thrustcurve.org's Estes C11 RASP file, and the digest desktop wrote for it
  // into a real design (motor-digest.test.mjs pins it).
  const C11 = readFileSync(fileURLToPath(new URL('./fixtures/motor-digest/5f4294d20002e900000004e8.eng', import.meta.url)));
  const raw = { simfileId: 'c11', source: 'user', format: 'RASP', data: C11.toString('base64'),
    samples: [{ time: 0.1, thrust: 5 }, { time: 0.8, thrust: 0 }] };

  it('compactFile stores it, read from the raw text', () => {
    expect(rawDigests(raw)).toEqual(['4f0059c416964ba2528c83551e6a6839']);
    expect(compactFile(raw).digests).toEqual(['4f0059c416964ba2528c83551e6a6839']);
    expect(compactFile({ ...raw, data: undefined }).digests).toBeUndefined();
  });

  it('W4O merge: refuses a digest the browser would refuse (one engine plus an unclosed second)', () => {
    const one = '<engine-database><engine-list><engine code="C1" initWt="20" propWt="10"><data><eng-data t="0" f="0"/><eng-data t="1" f="5"/></data></engine>';
    const twoHeaders = one + '<engine code="C2" initWt="20" propWt="10"><data>';
    const file = { simfileId: 'x', source: 'user', format: 'RockSim', data: Buffer.from(twoHeaders, 'latin1').toString('base64'),
      samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 5 }] };
    expect(digestMotorFile(twoHeaders, 'RockSim')).toEqual([]);
    expect(hasSingleMotorHeader(twoHeaders)).toBe(false);
    expect(rawDigests(file)).toEqual([]);
  });

  const engine = (weight, force) => `<engine initWt="${weight}" propWt="10"><data><eng-data t="0" f="0"/><eng-data t="1" f="${force}"/></data></engine>`;
  it.each([
    ['RASP', 'C6 18 70 3 .0125 .025 Estes\n0 0\n1 5\n; next\nD8 24 70 3 .02 .04 Estes\n0 0\n1 8\n'],
    ['RockSim', `<engine-database><engine-list>${engine(25, 5)}${engine(40, 8)}</engine-list></engine-database>`],
  ])('keeps samples without attaching any engine’s digest or masses from a multi-engine %s download', (format, text) => {
    const file = { ...raw, format, data: b64(text) };
    expect(compactFile(file)).toMatchObject({ samples: [[0.1, 5], [0.8, 0]] });
    expect(compactFile(file).digests).toBeUndefined();
    expect(compactFile(file).masses).toBeUndefined();
    expect(appFileDigests(file)).toEqual([]);
    expect(appHeaderMasses(file)).toBeNull();
  });

  it('addDigests adds it only where the file downloaded now is the file the bundle holds', () => {
    const { digests: _d, ...held } = compactFile(raw);
    const bundle = { curves: {
      a: [{ ...held }],
      b: [{ ...held, simfileId: 'revised' }],
      c: [{ ...held, simfileId: 'gone', digests: ['stale'] }],
    } };
    const revised = { ...raw, simfileId: 'revised', samples: [{ time: 0.1, thrust: 6 }, { time: 0.8, thrust: 0 }] };
    expect(addDigests(bundle, [{ ...raw, motorId: 'a' }, { ...revised, motorId: 'b' }]))
      .toEqual({ added: 1, changed: 1, missing: 1, replaced: 0, unverifiable: [] });
    expect(bundle.curves.a[0].digests).toEqual(['4f0059c416964ba2528c83551e6a6839']);
    expect(bundle.curves.b[0].digests).toBeUndefined();
    expect(bundle.curves.c[0].digests).toBeUndefined();
    // Nothing else about a file moves.
    const { digests: _a, ...after } = bundle.curves.a[0];
    expect(after).toEqual(held);
  });
});

/** A catalogue of `n` motors, and a download.json that answers for them. */
function world(n, { failBatch = -1 } = {}) {
  const motors = Array.from({ length: n }, (_, i) => ({
    motorId: `m${i}`, manufacturerAbbrev: 'Test', designation: `F${i}`, availability: 'regular',
  }));
  let batch = -1;
  const fetchImpl = async (_url, opts) => {
    batch++;
    if (batch === failBatch) return { ok: false, status: 400, json: async () => ({}) };
    const { motorIds } = JSON.parse(opts.body);
    return {
      ok: true, status: 200,
      json: async () => ({
        results: motorIds.map((motorId) => ({
          motorId, simfileId: `f-${motorId}`, source: 'cert', format: 'RASP',
          samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 10 }],
        })),
      }),
    };
  };
  return { motors, fetchImpl };
}

describe('main', () => {
  const quiet = () => {};
  const noSleep = async () => {};

  it.each([null, { results: {} }, { results: [null] }, { results: [{ motorId: 42 }] }])('records malformed download responses as paced batch failures: %j', body => {
    const delays = [];
    return fetchCurves([{ motorId: 'm', designation: 'M', manufacturerAbbrev: 'Home' }], {
      fetchImpl: async () => ({ ok: true, json: async () => body }),
      sleep: async ms => { delays.push(ms); }, log: quiet,
    }).then(got => {
      expect(got.failed).toHaveLength(1);
      expect(got.failed[0]).toMatch(/download.*shape/);
      expect(delays).toEqual([250]);
    });
  });

  it.each(['constructor', 'toString', '__proto__'])('accepts an own motor id %s', async motorId => {
    const got = await fetchCurves([{ motorId }], {
      fetchImpl: async () => ({ ok: true, json: async () => ({ results: [{ ...simFile, motorId,
        samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 1 }] }] }) }),
      sleep: noSleep, log: quiet,
    });
    expect(Object.keys(got.curves)).toEqual([motorId]);
    expect(got.files).toBe(1);
  });

  it('paces failed batches as well as successful batches', async () => {
    const events = [];
    const { motors, fetchImpl } = world(101, { failBatch: 0 });
    await fetchCurves(motors, {
      fetchImpl: (...args) => { events.push('request'); return fetchImpl(...args); },
      sleep: async (ms) => { events.push(ms); }, log: quiet,
    });
    expect(events).toEqual(['request', 250, 'request', 250, 'request', 250]);
  });

  it.each([429, 500, 502, 503, 504, 520, 522, 523, 524])('stops on HTTP %s and records all remaining motors as failed', async status => {
    let requests = 0;
    const { motors } = world(101);
    const got = await fetchCurves(motors, {
      fetchImpl: async () => { requests++; return { ok: false, status }; },
      sleep: noSleep, log: quiet,
    });
    expect(requests).toBe(1);
    expect(got.failed).toHaveLength(motors.length);
  });

  it.each([ThrustcurveChallengeError, ThrustcurveUnavailableError])('stops the batch loop on %s', async ErrorType => {
    const { motors } = world(101);
    const fetchImpl = vi.fn(async () => { throw new ErrorType('https://www.thrustcurve.org/api/v1/download.json', 503); });
    const got = await fetchCurves(motors, { fetchImpl, sleep: noSleep, log: quiet });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(got.failed).toHaveLength(motors.length);
  });

  function run(n, opts) {
    const dir = mkdtempSync(join(tmpdir(), 'motor-curves-'));
    const dbPath = join(dir, 'motors.json');
    const outPath = join(dir, 'motorCurves.json');
    const { motors, fetchImpl } = world(n, opts);
    writeFileSync(dbPath, JSON.stringify({ generated: '2026-09-21', motors }));
    return {
      dir, outPath,
      go: (extra = {}) => main({ dbPath, outPath, fetchImpl, sleep: noSleep, log: quiet, allowPartial: false, ...extra }),
    };
  }

  it('writes every motor\'s curves when every batch arrives', async () => {
    const w = run(BATCH * 2 + 3);
    try {
      expect(await w.go()).toBe(0);
      const doc = JSON.parse(readFileSync(w.outPath, 'utf8'));
      expect(doc.motors).toBe(BATCH * 2 + 3);
      expect(doc.files).toBe(BATCH * 2 + 3);
      expect(doc.catalogueGenerated).toBe('2026-09-21');
    } finally {
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it('Dec21:S10c-5 reminds a local refresh to regenerate nozzle and delay data', async () => {
    const w = run(1);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(await w.go()).toBe(0);
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/build-nozzle-db\.mjs.*extract-aerotech-delays\.py/));
    } finally {
      log.mockRestore();
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it('writes NOTHING and exits 1 when a batch fails', async () => {
    const w = run(BATCH * 2 + 3, { failBatch: 1 });
    try {
      expect(await w.go()).toBe(1);
      expect(existsSync(w.outPath)).toBe(false);
    } finally {
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it('writes the short bundle when --allow-partial asks for it', async () => {
    const w = run(BATCH * 2 + 3, { failBatch: 1 });
    try {
      expect(await w.go({ allowPartial: true })).toBe(0);
      expect(JSON.parse(readFileSync(w.outPath, 'utf8')).motors).toBe(BATCH + 3);
      expect(JSON.parse(readFileSync(w.outPath, 'utf8')).complete).toBeUndefined();
    } finally {
      rmSync(w.dir, { recursive: true, force: true });
    }
  });
});

describe('ci-3: a 200 batch with no usable file for motors that had curves', () => {
  const quiet = () => {};
  const noSleep = async () => {};
  const sample = (motorId) => ({ motorId, simfileId: `f-${motorId}`, source: 'cert', format: 'RASP',
    samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 10 }] });
  const answer = (pick) => async (_url, opts) => {
    const { motorIds } = JSON.parse(opts.body);
    return { ok: true, status: 200, json: async () => ({ results: pick(motorIds) }) };
  };
  const bundleOf = (ids) => ({ generated: '2026-09-21', complete: true, curves: Object.fromEntries(ids.map((id) => [id, [compactFile(sample(id))]])) });

  it('S10c-7 writes a repeated identical simulator file once', async () => {
    const result = await fetchCurves([{ motorId: 'm1', dataFiles: 1 }], {
      fetchImpl: answer(() => [sample('m1'), sample('m1')]), sleep: noSleep, log: quiet,
    });
    const doc = curvesDocument(result, '2026-09-21', '2026-09-22');
    expect(doc).toMatchObject({ files: 1, curves: { m1: [{ simfileId: 'f-m1' }] } });
  });

  it('S10c-g4 does not count simulator files with missing or blank IDs', async () => {
    const malformed = id => ({ ...sample('m1'), simfileId: id });
    const motor = { motorId: 'm1', manufacturerAbbrev: 'Test', designation: 'F1' };
    const lines = [];
    const run = (dataFiles, rows) => fetchCurves([{ ...motor, dataFiles }], {
      fetchImpl: answer(() => rows), sleep: noSleep, log: line => lines.push(line),
    });
    const empty = await run(1, [malformed(undefined)]);
    expect.soft(empty.failed).toEqual([expect.stringContaining('no usable file')]);
    const partial = await run(2, [sample('m1'), malformed(' ')]);
    expect(partial.failed).toEqual([]);
    expect(lines.join('')).toContain('fewer simulator files than the 2 listed');
  });

  it.each([true, false])('Dec21:S10c-b4 retries a new advertised motor alone (curve arrives: %s)', async arrives => {
    const w = prepared(2, bundleOf(['m0']));
    const lines = [];
    try {
      const db = JSON.parse(readFileSync(w.dbPath, 'utf8'));
      writeFileSync(w.dbPath, JSON.stringify({ ...db, advertisedSimulatorFiles: { m1: 2 } }));
      const requested = [];
      const fetchImpl = answer(ids => {
        requested.push(ids);
        if (ids.includes('m0')) return [sample('m0')];
        return arrives ? [sample('m1')] : [];
      });
      expect(await main({ ...w, fetchImpl, sleep: noSleep, log: line => lines.push(line) })).toBe(0);
      const doc = JSON.parse(readFileSync(w.outPath, 'utf8'));
      expect(doc.complete).toBe(true);
      expect(Object.keys(doc.curves)).toEqual(arrives ? ['m0', 'm1'] : ['m0']);
      expect(requested).toEqual([['m0', 'm1'], ['m1']]);
      expect(lines.filter(line => /Test F1.*2 advertised simulator files/.test(line))).toHaveLength(arrives ? 0 : 1);
    } finally {
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it.each([{ state: 'absent', extra: [] }, { state: 'unusable', extra: [{ ...sample('m1'), simfileId: 'unusable', samples: [] }] }])(
    'S10c-g4 warns when one of two advertised files is $state', async ({ extra }) => {
      const lines = [];
      const result = await fetchCurves([{ motorId: 'm1', manufacturerAbbrev: 'Test', designation: 'F1', dataFiles: 2 }], {
        fetchImpl: answer(() => [sample('m1'), ...extra]), sleep: noSleep, log: line => lines.push(line),
      });
      expect(result.failed).toEqual([]);
      expect(curvesDocument(result, '2026-09-21', '2026-09-22').complete).toBe(true);
      expect(lines).toContain('  WARNING Test F1: download.json returned fewer simulator files than the 2 listed\n');
    });

  it.each([1, 2])(
    'S10c-g4 does not satisfy %i advertised files with an unusable return',
    async advertised => {
      const w = prepared(2, bundleOf(['m0']));
      const summary = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const db = JSON.parse(readFileSync(w.dbPath, 'utf8'));
        writeFileSync(w.dbPath, JSON.stringify({ ...db, advertisedSimulatorFiles: { m1: advertised } }));
        const fetchImpl = answer(() => [sample('m0'), { ...sample('m1'), samples: [] }]);
        const refresh = () => main({ ...w, fetchImpl, sleep: noSleep, log: quiet });
        const before = readFileSync(w.outPath, 'utf8');
        expect(await refresh()).toBe(1);
        expect(readFileSync(w.outPath, 'utf8')).toBe(before);
        expect(summary).toHaveBeenCalledWith(expect.stringMatching(/Test F1.*no usable file.*advertised simulator files/));
      } finally {
        summary.mockRestore();
        rmSync(w.dir, { recursive: true, force: true });
      }
    });

  it.each(['writer', 'validation'])('Dec21:S10c-b5 covers catalogue ID stamp %s in main', async kind => {
    const w = prepared(1);
    try {
      const db = JSON.parse(readFileSync(w.dbPath, 'utf8'));
      const stamp = catalogueIdHash(db.motors);
      writeFileSync(w.dbPath, JSON.stringify({ ...db, catalogueIdSha256: kind === 'writer' ? stamp : 'a'.repeat(64) }));
      const fetchImpl = vi.fn(answer(() => [sample('m0')]));
      const run = () => main({ ...w, fetchImpl, sleep: noSleep, log: quiet });
      if (kind === 'validation') {
        await expect(run()).rejects.toThrow(/invalid motor ID stamp/);
        expect(fetchImpl).not.toHaveBeenCalled();
        expect(existsSync(w.outPath)).toBe(false);
      } else {
        expect(await run()).toBe(0);
        expect(JSON.parse(readFileSync(w.outPath, 'utf8')).catalogueIdSha256).toBe(stamp);
      }
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it('Dec21:S10c-3 refuses a rejected held file even when its motor still has a valid sibling', async () => {
    const own = { ...sample('m0'), data: b64('C6 18 70 3 .0125 .025 Estes\n0 0\n1 10\n') };
    const sibling = { ...own, simfileId: 'another-file' };
    const w = prepared(1, { curves: { m0: [compactFile(own), compactFile(sibling)] } });
    try {
      const before = readFileSync(w.outPath, 'utf8');
      const rejected = { ...own, samples: own.samples.slice(0, 1) };
      const fetchImpl = answer(() => [rejected, sibling]);
      expect(() => addDigests(JSON.parse(before), [rejected, sibling])).toThrow(/unusable samples for held simulator file/);
      expect(await addDigestsMain({ ...w, fetchImpl, sleep: noSleep, log: quiet })).toBe(1);
      expect(readFileSync(w.outPath, 'utf8')).toBe(before);
    } finally {
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it('Dec21:S10c-3 refuses a usable sample prefix under the unchanged raw digest in both writers', async () => {
    const own = { ...sample('m0'), data: b64('C6 18 70 3 .0125 .025 Estes\n0 0\n0.5 10\n1 0\n'),
      samples: [{ time: 0, thrust: 0 }, { time: 0.5, thrust: 10 }, { time: 1, thrust: 0 }] };
    const sibling = { ...sample('m0'), simfileId: 'another-file' };
    const w = prepared(1, { curves: { m0: [compactFile(own), compactFile(sibling)] } });
    const log = vi.spyOn(console, 'log').mockImplementation(quiet);
    try {
      const before = readFileSync(w.outPath, 'utf8');
      const prefix = { ...own, samples: own.samples.slice(0, 2) };
      expect(compactFile(own).digests).toHaveLength(1);
      expect(compactFile(prefix).digests).toEqual(compactFile(own).digests);
      const options = { ...w, fetchImpl: answer(() => [prefix, sibling]), sleep: noSleep, log: quiet };
      expect(await main(options)).toBe(1);
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/Test F0: samples changed under an unchanged raw file: f-m0/));
      expect(readFileSync(w.outPath, 'utf8')).toBe(before);
      expect(await addDigestsMain(options)).toBe(1);
      expect(readFileSync(w.outPath, 'utf8')).toBe(before);
    } finally {
      log.mockRestore();
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['S10a-7 replacement', own => ({ ...own, simfileId: 'replacement' }), /held simulator file\(s\) missing: f-m0/],
    ['S10c-3 unusable samples', own => ({ ...own, samples: own.samples.slice(0, 1) }), /unusable samples for held simulator file f-m0/],
    ['S10c-b1 unusable raw evidence', own => ({ ...own, data: b64('C6 18 70 3 .0125 .025 Estes\n') }), /lost usable raw digest evidence: f-m0/],
  ])('Dec21:%s permits confirmed withdrawal and then a complete normal refresh', async (_case, change, diagnostic) => {
    const own = { ...sample('m0'), data: b64('C6 18 70 3 .0125 .025 Estes\n0 0\n1 10\n') };
    const sibling = { ...sample('m0'), simfileId: 'another-file' };
    const w = prepared(1, { curves: { m0: [compactFile(own), compactFile(sibling)] } });
    const log = vi.spyOn(console, 'log').mockImplementation(quiet);
    try {
      const before = readFileSync(w.outPath, 'utf8');
      const refresh = allowPartial => main({ ...w, fetchImpl: answer(() => [change(own), sibling]),
        sleep: noSleep, log: quiet, allowPartial });
      expect(await refresh(false)).toBe(1);
      expect(log).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`Test F0:.*${diagnostic.source}`)));
      expect(readFileSync(w.outPath, 'utf8')).toBe(before);
      expect(await refresh(true)).toBe(0);
      expect(JSON.parse(readFileSync(w.outPath, 'utf8')).complete).toBeUndefined();
      expect(await refresh(false)).toBe(0);
      const complete = JSON.parse(readFileSync(w.outPath, 'utf8'));
      expect(complete.complete).toBe(true);
      expect(complete.curves.m0).toEqual([change(own), sibling].map(compactFile).filter(Boolean));
    } finally {
      log.mockRestore();
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it('Dec21:S10c-b1 and Dec21:S10c-2 report kept and replaced digests in backfill output', async () => {
    const own = { ...sample('m0'), data: b64('C6 18 70 3 .0125 .025 Estes\n0 0\n1 10\n') };
    const sibling = { ...own, simfileId: 'another-file' };
    const w = prepared(1, { curves: { m0: [compactFile(own), { ...compactFile(sibling), digests: ['a'.repeat(32)] }] } });
    const log = vi.spyOn(console, 'log').mockImplementation(quiet);
    const warn = vi.spyOn(console, 'warn').mockImplementation(quiet);
    try {
      const fetchImpl = answer(() => [{ ...own, data: b64('C6 18 70 3 .0125 .025 Estes\n') }, sibling]);
      expect(await addDigestsMain({ ...w, fetchImpl, sleep: noSleep, log: quiet })).toBe(0);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('1 replaced'));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Kept digest for Test F0/f-m0'));
    } finally {
      log.mockRestore();
      warn.mockRestore();
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it('Dec21:S10c-b1 and Dec21:S10c-2 preserve an unverifiable digest and count a replacement separately', () => {
    const own = { ...sample('m0'), data: b64('C6 18 70 3 .0125 .025 Estes\n0 0\n1 10\n') };
    const sibling = { ...own, simfileId: 'another-file' };
    const held = compactFile(own);
    const bundle = { curves: { m0: [held, { ...compactFile(sibling), digests: ['a'.repeat(32)] }] } };
    const old = held.digests;
    expect(addDigests(bundle, [{ ...own, data: b64('C6 18 70 3 .0125 .025 Estes\n') }, sibling]))
      .toMatchObject({ added: 0, replaced: 1, unverifiable: [{ motorId: 'm0', simfileId: 'f-m0' }] });
    expect(bundle.curves.m0[0].digests).toEqual(old);
  });

  it('Dec21:S10c-b1 refuses to refresh away a held digest when raw evidence is truncated', async () => {
    const own = { ...sample('m0'), data: b64('C6 18 70 3 .0125 .025 Estes\n0 0\n1 10\n') };
    const w = prepared(1, { curves: { m0: [compactFile(own)] } });
    try {
      const before = readFileSync(w.outPath, 'utf8');
      const fetchImpl = answer(() => [{ ...own, data: b64('C6 18 70 3 .0125 .025 Estes\n') }]);
      expect(await main({ dbPath: w.dbPath, outPath: w.outPath, fetchImpl, sleep: noSleep, log: quiet })).toBe(1);
      expect(readFileSync(w.outPath, 'utf8')).toBe(before);
    } finally {
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  function prepared(n, previous) {
    const dir = mkdtempSync(join(tmpdir(), 'motor-curves-'));
    const dbPath = join(dir, 'motors.json'), outPath = join(dir, 'motorCurves.json');
    const { motors } = world(n);
    writeFileSync(dbPath, JSON.stringify({ generated: '2026-09-21', motors }));
    if (previous !== undefined) writeFileSync(outPath, typeof previous === 'string' ? previous : JSON.stringify(previous));
    return { dir, dbPath, outPath, motors };
  }

  it('fails a batch answering {results: []} and a batch answering only motors it did not request', async () => {
    const { motors } = world(BATCH + 3), previous = bundleOf(motors.map((m) => m.motorId));
    for (const pick of [() => [], (ids) => ids.map((id) => sample(`${id}-other`))]) {
      const got = await fetchCurves(motors, { fetchImpl: answer(pick), sleep: noSleep, log: quiet, previous });
      expect(got.failed).toHaveLength(motors.length);
      expect(got.failed[0]).toMatch(/no usable file/);
      expect(curvesDocument(got, 'x', 'y').complete).toBeUndefined();
    }
    // An unusable answer also leaves these previously curved motors without a usable file.
    const unusable = await fetchCurves(motors.slice(0, 2), { fetchImpl: answer((ids) => ids.map((id) => ({ ...sample(id), samples: [] }))),
      sleep: noSleep, log: quiet, previous });
    expect(unusable.failed).toHaveLength(2);
  });

  it('passes a batch of motors that never had curves, and any batch with no previous bundle', async () => {
    const { motors } = world(BATCH * 2);
    const previous = bundleOf(motors.slice(0, BATCH).map((m) => m.motorId));
    const curveless = await fetchCurves(motors.slice(BATCH), { fetchImpl: answer(() => []), sleep: noSleep, log: quiet, previous });
    expect(curveless.failed).toEqual([]);
    expect(curvesDocument(curveless, 'x', 'y').complete).toBe(true);
    // A batch mixing both: the motors that had curves are answered, the curveless ones return none.
    const mixed = await fetchCurves(motors.slice(BATCH / 2, BATCH + BATCH / 2), {
      fetchImpl: answer((ids) => ids.filter((id) => Object.hasOwn(previous.curves, id)).map(sample)), sleep: noSleep, log: quiet, previous });
    expect(mixed.failed).toEqual([]);
    expect(curvesDocument(mixed, 'x', 'y').complete).toBe(true);
    for (const none of [undefined, null]) {
      const got = await fetchCurves(motors.slice(0, BATCH), { fetchImpl: answer(() => []), sleep: noSleep, log: quiet, previous: none });
      expect(got.failed).toEqual([]);
    }
  });

  it('S2-2: fails each motor that had curves when a 200 batch answers only 15 of its 50, one line per motor', async () => {
    const { motors } = world(BATCH);
    const previous = bundleOf(motors.map((m) => m.motorId));
    const got = await fetchCurves(motors, { fetchImpl: answer((ids) => ids.slice(0, 15).map(sample)), sleep: noSleep, log: quiet, previous });
    expect(Object.keys(got.curves)).toEqual(motors.slice(0, 15).map((m) => m.motorId));
    expect(got.failed).toEqual(motors.slice(15).map((m) => `${m.manufacturerAbbrev} ${m.designation}: download.json returned `
      + 'no usable file for a motor that had curves'));
    expect(curvesDocument(got, 'x', 'y').complete).toBeUndefined();
    // Only the motor with a usable file can complete.
    const unusable = await fetchCurves(motors.slice(0, 2), {
      fetchImpl: answer((ids) => [sample(ids[0]), { ...sample(ids[1]), samples: [] }]), sleep: noSleep, log: quiet, previous });
    expect(unusable.failed).toHaveLength(1);
  });

  it('S2-2: attaches and counts no file for a motor the batch did not ask for', async () => {
    const { motors } = world(3);
    const got = await fetchCurves(motors.slice(0, 2), {
      fetchImpl: answer((ids) => [...ids.map(sample), sample('m2'), sample('not-in-catalogue')]), sleep: noSleep, log: quiet, previous: null });
    expect(Object.keys(got.curves)).toEqual(['m0', 'm1']);
    expect(got.files).toBe(2);
    expect(got.points).toBe(4);
    expect(got.failed).toEqual([]);
  });

  it('S2-2: main exits 1 and writes nothing on a partial batch, unless --allow-partial', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const w = prepared(BATCH, bundleOf(['m0', 'm1']));
    try {
      const before = readFileSync(w.outPath, 'utf8');
      const fetchImpl = answer((ids) => ids.filter((id) => id !== 'm1').map(sample));
      expect(await main({ dbPath: w.dbPath, outPath: w.outPath, fetchImpl, sleep: noSleep, log: quiet, allowPartial: false })).toBe(1);
      expect(error.mock.calls.flat().join('\n')).toContain('Run again WITHOUT --allow-partial before publishing');
      expect(readFileSync(w.outPath, 'utf8')).toBe(before);
      expect(await main({ dbPath: w.dbPath, outPath: w.outPath, fetchImpl, sleep: noSleep, log: quiet, allowPartial: true })).toBe(0);
      expect(warn.mock.calls.flat().join('\n')).toContain('Run again WITHOUT --allow-partial before publishing');
      const doc = JSON.parse(readFileSync(w.outPath, 'utf8'));
      expect(doc.complete).toBeUndefined();
      expect(Object.hasOwn(doc.curves, 'm1')).toBe(false);
      // B-S2-1: step two accepts the confirmed withdrawal against the new baseline.
      expect(await main({ dbPath: w.dbPath, outPath: w.outPath, fetchImpl, sleep: noSleep, log: quiet, allowPartial: false })).toBe(0);
      expect(JSON.parse(readFileSync(w.outPath, 'utf8')).complete).toBe(true);
      expect(readFileSync(new URL('./fetch-motor-curves.mjs', import.meta.url), 'utf8')).toContain('Run again WITHOUT --allow-partial');
    } finally {
      error.mockRestore();
      warn.mockRestore();
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it('main reads the bundle on disk before writing, exits 1 and leaves it untouched on an empty batch', async () => {
    const w = prepared(BATCH * 2 + 3, bundleOf(['m0', 'm60']));
    try {
      const before = readFileSync(w.outPath, 'utf8');
      const fetchImpl = answer((ids) => (ids.includes('m60') ? [] : ids.map(sample)));
      expect(await main({ dbPath: w.dbPath, outPath: w.outPath, fetchImpl, sleep: noSleep, log: quiet, allowPartial: false })).toBe(1);
      expect(readFileSync(w.outPath, 'utf8')).toBe(before);
      expect(await main({ dbPath: w.dbPath, outPath: w.outPath, fetchImpl, sleep: noSleep, log: quiet, allowPartial: true })).toBe(0);
      const doc = JSON.parse(readFileSync(w.outPath, 'utf8'));
      expect(doc.complete).toBeUndefined();
      expect(doc.motors).toBe(BATCH + 3);
    } finally {
      rmSync(w.dir, { recursive: true, force: true });
    }
  });

  it('main cannot fire the rule without a readable previous bundle, and logs that', async () => {
    for (const previous of [undefined, 'not json', '{"curves":[]}']) {
      const w = prepared(BATCH, previous), lines = [];
      try {
        const fetchImpl = answer(() => []);
        expect(await main({ dbPath: w.dbPath, outPath: w.outPath, fetchImpl, sleep: noSleep, log: (s) => lines.push(s), allowPartial: false })).toBe(0);
        expect(lines.join('')).toMatch(/no readable previous bundle/);
        expect(JSON.parse(readFileSync(w.outPath, 'utf8')).complete).toBe(true);
      } finally {
        rmSync(w.dir, { recursive: true, force: true });
      }
    }
  });

  it('addDigestsMain treats an empty batch for bundled motors as failed and writes nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'motor-curves-')), outPath = join(dir, 'motorCurves.json');
    try {
      writeFileSync(outPath, JSON.stringify(bundleOf(['a', 'b'])));
      const before = readFileSync(outPath, 'utf8');
      expect(await addDigestsMain({ outPath, fetchImpl: answer(() => []), sleep: noSleep, log: quiet })).toBe(1);
      expect(readFileSync(outPath, 'utf8')).toBe(before);
      expect(await addDigestsMain({ outPath, fetchImpl: answer((ids) => ids.map(sample)), sleep: noSleep, log: quiet })).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses only the requested motor’s own file in digest backfill', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'motor-curves-')), outPath = join(dir, 'motorCurves.json');
    try {
      const own = { ...sample('a'), data: b64('C6 18 70 3 .0125 .025 Estes\n0 0\n1 10\n') };
      const foreign = { ...own, motorId: 'foreign', samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 20 }] };
      const bundle = { curves: { a: [compactFile(own)] } };
      expect(bundle.curves.a[0].digests).toHaveLength(1);
      const before = JSON.stringify(bundle);
      writeFileSync(outPath, before);
      const run = results => addDigestsMain({ outPath, fetchImpl: answer(() => results), sleep: noSleep, log: quiet });
      expect(await run([own, foreign])).toBe(0);
      expect(readFileSync(outPath, 'utf8')).toBe(before);
      expect(await run([own, { ...foreign, motorId: 'a' }])).toBe(1);
      expect(readFileSync(outPath, 'utf8')).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps both requested motors’ digests when their simulator-file IDs coincide', async () => {
    const a = { ...sample('a'), data: b64('C6 18 70 3 .0125 .025 Estes\n0 0\n1 10\n') };
    const b = { ...a, motorId: 'b', samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 20 }],
      data: b64('D8 24 70 3 .02 .04 Estes\n0 0\n1 20\n') };
    const w = prepared(2, { curves: { a: [compactFile(a)], b: [compactFile(b)] } });
    try {
      expect(compactFile(a).digests).toHaveLength(1);
      expect(compactFile(b).digests).toHaveLength(1);
      expect(compactFile(a).digests).not.toEqual(compactFile(b).digests);
      const before = readFileSync(w.outPath, 'utf8');
      const options = { outPath: w.outPath, sleep: noSleep, log: quiet,
        fetchImpl: answer(ids => { expect(ids).toEqual(['a', 'b']); return [a, b]; }) };
      expect(await addDigestsMain(options)).toBe(0);
      expect(readFileSync(w.outPath, 'utf8')).toBe(before);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it.each([
    ['missing format', { format: undefined }, false],
    ['missing format on individual retry', { format: undefined }, true],
    ['absent file ID', { simfileId: undefined }, false],
    ['empty file ID on individual retry', { simfileId: '' }, true],
    ['blank file ID', { simfileId: ' ' }, false],
  ])('fails %s for a held file before either writer runs', async (_case, fields, retry) => {
    const own = { ...sample('m0'), data: b64('C6 18 70 3 .0125 .025 Estes\n0 0\n1 10\n') };
    const previous = { curves: { m0: [compactFile(own)] } };
    const w = prepared(1, previous);
    try {
      expect(previous.curves.m0[0].digests).toHaveLength(1);
      const malformed = { ...own, ...fields };
      const download = () => {
        let calls = 0;
        return answer(() => retry && calls++ === 0 ? [{ ...own, motorId: 'foreign' }] : [malformed]);
      };
      const options = { outPath: w.outPath, sleep: noSleep, log: quiet };
      const got = await fetchCurves(w.motors, { ...options, fetchImpl: download(), previous });
      const before = readFileSync(w.outPath, 'utf8');
      expect.soft(got.failed).toEqual([expect.stringContaining('simulator-file identity')]);
      expect.soft(got.indeterminate).toBe(true);
      expect.soft(curvesDocument(got, 'x', 'y').complete).toBeUndefined();
      expect.soft(await addDigestsMain({ ...options, fetchImpl: download() })).toBe(1);
      expect.soft(readFileSync(w.outPath, 'utf8')).toBe(before);
      writeFileSync(w.outPath, before);
      expect.soft(await main({ ...options, dbPath: w.dbPath, fetchImpl: download(), allowPartial: false })).toBe(1);
      expect.soft(await main({ ...options, dbPath: w.dbPath, fetchImpl: download(), allowPartial: true })).toBe(1);
      expect(readFileSync(w.outPath, 'utf8')).toBe(before);
      const held = JSON.parse(before);
      expect(() => addDigests(held, [malformed])).toThrow('simulator-file identity');
      expect(JSON.stringify(held)).toBe(before);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  it('fails both writers when a motor and file ID identify conflicting curves', async () => {
    const own = { ...sample('m0'), data: b64('C6 18 70 3 .0125 .025 Estes\n0 0\n1 10\n') };
    const conflict = { ...own, samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 20 }] };
    const previous = { curves: { m0: [compactFile(own)] } };
    const w = prepared(1, previous);
    try {
      const before = readFileSync(w.outPath, 'utf8');
      const options = { outPath: w.outPath, sleep: noSleep, log: quiet, fetchImpl: answer(() => [own, conflict]) };
      const got = await fetchCurves(w.motors, { ...options, previous });
      expect.soft(got.failed).toEqual([expect.stringContaining('Conflicting results for the same motor and simulator-file ID')]);
      expect.soft(curvesDocument(got, 'x', 'y').complete).toBeUndefined();
      expect.soft(await addDigestsMain(options)).toBe(1);
      expect.soft(readFileSync(w.outPath, 'utf8')).toBe(before);
      expect.soft(await main({ ...options, dbPath: w.dbPath, allowPartial: false })).toBe(1);
      expect.soft(await main({ ...options, dbPath: w.dbPath, allowPartial: true })).toBe(1);
      expect(readFileSync(w.outPath, 'utf8')).toBe(before);
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  });

  // Replays the SHIPPED bundle as download.json answers (read-only): an
  // unchanged upstream must never trip the rule. It proves nothing about a
  // changed upstream.
  it('raises no false failure replaying the shipped catalogue and bundle', async () => {
    const data = (name) => JSON.parse(readFileSync(new URL(`../src/data/${name}`, import.meta.url), 'utf8'));
    const db = data('motors.json'), bundle = data('motorCurves.json');
    const replay = answer((ids) => ids.flatMap((motorId) => (bundle.curves[motorId] ?? []).map((f) => ({
      motorId, simfileId: f.simfileId, source: f.source, format: f.format,
      samples: f.samples.map(([time, thrust]) => ({ time, thrust })) }))));
    const got = await fetchCurves(db.motors, { fetchImpl: replay, sleep: noSleep, log: quiet, previous: bundle });
    expect(got.failed).toEqual([]);
    expect(Object.keys(got.curves).sort()).toEqual(Object.keys(bundle.curves).filter((id) => db.motors.some((m) => m.motorId === id)).sort());
    // A motor no bundle holds, so this half runs even if upstream someday files a curve for every motor.
    const curveless = [{ ...db.motors[0], motorId: 'replay-curveless' }, ...db.motors.filter((m) => !bundle.curves[m.motorId])];
    const only = await fetchCurves(curveless, { fetchImpl: replay, sleep: noSleep, log: quiet, previous: bundle });
    expect(only.failed).toEqual([]);
  });
});

it.each([['--re-curate'], ['unexpected'], ['--recurate', '--add-digests'], ['--allow-partial', '--add-digests']])(
  'Dec21:S10c-g9 refuses %j before dispatch', async (...argv) => {
    const actions = { main: vi.fn(), recurate: vi.fn(), addDigestsMain: vi.fn() };
    await expect(cli(argv, actions)).rejects.toThrow();
    for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled();
  },
);

describe('curvesDocument', () => {
  it('counts the motors it holds and records the catalogue it was keyed to', () => {
    const doc = curvesDocument({ curves: { a: [{}], b: [{}, {}] }, files: 3 }, '2026-09-21', '2026-09-22');
    expect(doc).toMatchObject({ generated: '2026-09-22', catalogueGenerated: '2026-09-21', complete: true, motors: 2, files: 3 });
  });
});
