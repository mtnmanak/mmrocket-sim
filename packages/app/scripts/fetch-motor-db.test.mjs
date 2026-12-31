import { describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CAP, FIELDS, FULL_FIELDS, cli, catalogueDocument, catalogueIdHash, fetchCatalogue, main } from './fetch-motor-db.mjs';
import { retired } from './motor-corrections.testSupport.mjs';
import { contentHash } from './catalogue-publish.mjs';
import { isHighPower } from '../src/services/motorDb.ts';

/**
 * fetch-motor-db.mjs against a stand-in for thrustcurve.org — never the network.
 *
 * Until 2026-09-22 this script did its work at module top level and exported
 * nothing, so none of it could be tested, and it never compared what came back
 * with the `matches` count every search.json answer carries: a short page would
 * have shipped as the whole catalogue (audit 2026-09-22, Tests row 524).
 */

const CLASSES = ['F', 'G', 'H'];
const required = { commonName: 'Fixture', diameter: 38, length: 100, totImpulseNs: 100, burnTimeS: 1 };

/** A synthetic catalogue: one small maker, and one over the request cap. */
function catalogue() {
  const motors = [];
  for (let i = 0; i < 3; i++) {
    motors.push({ ...required, motorId: `s${i}`, manufacturerAbbrev: 'Small', designation: `F${i}0`, impulseClass: 'F', avgThrustN: 30, extra: 'x' });
  }
  for (let i = 0; i < CAP + 20; i++) {
    const ic = CLASSES[i % 3];
    motors.push({ ...required, motorId: `b${i}`, manufacturerAbbrev: 'Big', designation: `${ic}${100 + i}`, impulseClass: ic, avgThrustN: 100 });
  }
  return motors;
}

/**
 * thrustcurve.org's two endpoints, as far as this script uses them. `tamper`
 * rewrites one search answer, to model an API that misbehaves.
 */
function fakeApi({ motors = catalogue(), manufacturers = ['Small', 'Big'], classes = CLASSES,
  tamper = (_params, body) => body } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    const u = new URL(url);
    let body;
    if (u.pathname.endsWith('/metadata.json')) {
      body = { manufacturers: manufacturers.map((abbrev) => ({ abbrev })), impulseClasses: classes };
    } else if (u.pathname.endsWith('/search.json')) {
      const p = Object.fromEntries(u.searchParams);
      const hits = motors.filter((m) => (!p.manufacturer || m.manufacturerAbbrev === p.manufacturer)
        && (!p.impulseClass || m.impulseClass === p.impulseClass));
      body = tamper(p, { matches: hits.length, results: hits.slice(0, Number(p.maxResults)) });
    } else {
      return { ok: false, status: 404, json: async () => ({}) };
    }
    return { ok: true, status: 200, json: async () => body };
  };
  return { fetchImpl, calls };
}

const quiet = () => {};

/**
 * Fixture corrections with the known-bad figures, under the synthetic small
 * maker. A refresh using these entries expects both motors to be present.
 */
const corrections = [retired('J234-BG'), retired('K62N')];
const correctedRows = () => corrections.map((c) => ({
  ...required, motorId: c.motorId, manufacturerAbbrev: 'Small', designation: c.designation, impulseClass: 'J', avgThrustN: 180,
  ...Object.fromEntries(Object.entries(c.fields).map(([field, { bad }]) => [field, bad])),
}));

describe('fetchCatalogue', () => {
  it.each([null, 'false', 0])('refuses a non-boolean delayAdjustable (%j) before projection', async delayAdjustable => {
    const motors = catalogue();
    motors[0] = { ...motors[0], delayAdjustable };
    const { fetchImpl } = fakeApi({ motors });
    await expect(fetchCatalogue({ fetchImpl, log: quiet })).rejects.toThrow(/delayAdjustable/);
  });
  it.each([{ avgThrustN: -100 }, { avgThrustN: 0 }, { avgThrustN: undefined },
    { avgThrustN: Infinity }, { maxThrustN: -1 }, { maxThrustN: NaN }])('rejects invalid thrust %j before projection', async patch => {
    const motors = [{ ...catalogue()[0], ...patch }];
    await expect(fetchCatalogue({ ...fakeApi({ motors, manufacturers: ['Small'] }), log: quiet }))
      .rejects.toThrow(/(?:avg|max)ThrustN/);
  });

  it('keeps classification at the average thrust boundary when peak thrust is absent', async () => {
    const base = { ...catalogue()[0], totImpulseNs: 150 };
    const motors = [{ ...base, avgThrustN: 80 }, { ...base, motorId: 'above', avgThrustN: 81 }];
    const rows = await fetchCatalogue({ ...fakeApi({ motors, manufacturers: ['Small'] }), log: quiet });
    expect(Object.fromEntries(rows.map(row => [row.motorId, isHighPower(row)]))).toEqual({ s0: false, above: true });
  });

  it.each([{ fields: FIELDS }, { fields: FULL_FIELDS }])('orders same-maker same-designation rows by ID for the publication hash', async ({ fields }) => {
    const base = { ...catalogue()[0], avgThrustN: 80 };
    const rows = [{ ...base, motorId: 'z' }, { ...base, motorId: 'a' }];
    const fetch = motors => fetchCatalogue({ ...fakeApi({ motors, manufacturers: ['Small'] }), log: quiet, fields });
    const forward = await fetch(rows);
    const reverse = await fetch(rows.toReversed());
    expect(forward.map(row => row.motorId)).toEqual(['a', 'z']);
    const hash = motors => contentHash(Buffer.from(JSON.stringify({ motors })));
    expect(hash(forward)).toBe(hash(reverse));
  });
  it.each([null, { manufacturers: [null] }, { manufacturers: [{ abbrev: 42 }] },
    { manufacturers: [{ abbrev: 'A' }], impulseClasses: [null] }])('rejects invalid metadata: %j', async body => {
    let calls = 0;
    await expect(fetchCatalogue({ fetchImpl: async () => {
      calls++; return { ok: true, json: async () => body };
    }, log: quiet })).rejects.toThrow(/metadata.*(shape|manufacturers|impulseClasses)/);
    expect(calls).toBe(1);
  });

  it.each([null, { matches: 1, results: [null] }, { matches: 1, results: {} }])('rejects invalid search: %j', async body => {
    const api = fakeApi({ tamper: () => body });
    await expect(fetchCatalogue({ fetchImpl: api.fetchImpl, log: quiet })).rejects.toThrow(/search.*(shape|results)/);
  });
  it('pages a maker over the cap by impulse class and returns the whole catalogue', async () => {
    const { fetchImpl, calls } = fakeApi();
    const motors = await fetchCatalogue({ fetchImpl, log: quiet });
    expect(motors).toHaveLength(3 + CAP + 20);
    // Projected to exactly the bundled fields, sorted by maker then designation.
    expect(Object.keys(motors[0])).toEqual(FIELDS);
    expect(motors[0].manufacturerAbbrev).toBe('Big');
    expect(motors.at(-1).manufacturerAbbrev).toBe('Small');
    // Every request names itself to the volunteer-run service.
    expect(calls.every((c) => c.opts.headers['user-agent'] === 'mmrocket-sim-upstream-check')).toBe(true);
  });

  it('refuses a short page on a maker under the cap', async () => {
    const { fetchImpl } = fakeApi({
      tamper: (p, b) => (p.manufacturer === 'Small' ? { ...b, results: b.results.slice(0, 2) } : b),
    });
    await expect(fetchCatalogue({ fetchImpl, log: quiet })).rejects.toThrow(/returned 2 of its 3 matches/);
  });

  it('refuses a short page inside a subdivided maker', async () => {
    const { fetchImpl } = fakeApi({
      tamper: (p, b) => (p.impulseClass === 'G' ? { ...b, results: b.results.slice(1) } : b),
    });
    await expect(fetchCatalogue({ fetchImpl, log: quiet })).rejects.toThrow(/impulseClass=G.*a short page/);
  });

  it('refuses a maker whose classes do not add up to its own count', async () => {
    // metadata.json names two of the three classes the maker's motors are in.
    const { fetchImpl } = fakeApi({ classes: ['F', 'G'] });
    await expect(fetchCatalogue({ fetchImpl, log: quiet }))
      .rejects.toThrow(/Big: its impulse classes add up to \d+ motors, thrustcurve\.org lists 520/);
  });

  it('refuses a catalogue short of the API\'s own population', async () => {
    // A maker metadata.json does not name: its motors are in the population
    // and in no per-maker query.
    const motors = [...catalogue(), { motorId: 'x1', manufacturerAbbrev: 'Unlisted', designation: 'K1', impulseClass: 'K' }];
    const { fetchImpl } = fakeApi({ motors });
    await expect(fetchCatalogue({ fetchImpl, log: quiet }))
      .rejects.toThrow(/add up to 523 motors, thrustcurve\.org lists 524/);
  });

  it('refuses an answer with no usable `matches`, since completeness cannot then be shown', async () => {
    const { fetchImpl } = fakeApi({ tamper: (_p, b) => ({ results: b.results }) });
    await expect(fetchCatalogue({ fetchImpl, log: quiet })).rejects.toThrow(/no usable `matches`/);
  });
});

describe('main', () => {
  const tmp = () => mkdtempSync(join(tmpdir(), 'motor-db-'));

  it.each([false, true])('refuses a directory alias before fetching or writing (existing file: %s)', async existing => {
    const dir = tmp();
    const real = join(dir, 'real'), alias = join(dir, 'alias');
    const outPath = join(real, 'motors.json'), aliasPath = join(alias, 'motors.json');
    const native = realpathSync.native;
    const realpath = vi.spyOn(realpathSync, 'native').mockImplementation(path => {
      if (path === alias) return native(real);
      if (path === aliasPath) return native(outPath);
      return native(path);
    });
    try {
      mkdirSync(real);
      if (existing) writeFileSync(outPath, 'bundle');
      const fetchImpl = vi.fn(fakeApi({ motors: [...catalogue(), ...correctedRows()] }).fetchImpl);
      await expect(main({ outPath, fullOutPath: aliasPath, fetchImpl, log: quiet })).rejects.toThrow(/must differ/);
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(existsSync(outPath)).toBe(existing);
      if (existing) expect(readFileSync(outPath, 'utf8')).toBe('bundle');
    } finally {
      realpath.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes the 25-field superset from one fetch without changing one byte of the app output', async () => {
    const dir = tmp();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-22T12:00:00Z'));
    try {
      const extras = { manufacturer: 'Small Motors', certOrg: 'TRA', dataFiles: 2,
        infoUrl: 'https://example.invalid/motor', sparky: false, updatedOn: '2026-10-01' };
      const motors = [...catalogue(), ...correctedRows()].map((m, i) => ({ ...m, ...extras,
        ...(i % 3 === 0 ? { delayAdjustable: true } : i % 3 === 1 ? { delayAdjustable: false } : {}),
      }));
      const without = fakeApi({ motors }), withFull = fakeApi({ motors });
      const outPath = join(dir, 'motors.json'), fullOutPath = join(dir, 'nested', 'full.json');
      expect(await main({ outPath, fetchImpl: without.fetchImpl, log: quiet, corrections })).toBe(0);
      const baseline = readFileSync(outPath, 'utf8');
      expect(await main({ outPath, fullOutPath, fetchImpl: withFull.fetchImpl, log: quiet, corrections })).toBe(0);
      expect(readFileSync(outPath, 'utf8')).toBe(baseline);
      const full = JSON.parse(readFileSync(fullOutPath, 'utf8'));
      const app = JSON.parse(baseline);
      expect(FIELDS).toHaveLength(19);
      expect(app.motors.some(m => m.delayAdjustable === true)).toBe(true);
      expect(app.motors.some(m => m.delayAdjustable === false)).toBe(true);
      expect(app.motors.some(m => !Object.hasOwn(m, 'delayAdjustable'))).toBe(true);
      expect(full.fields).toEqual([...FIELDS, ...Object.keys(extras)]);
      expect(FULL_FIELDS).toHaveLength(25);
      expect(full.generated).toBe(app.generated);
      expect(full.source).toBe(app.source);
      expect(full.count).toBe(app.count);
      expect(full.motors.map((m) => m.motorId)).toEqual(app.motors.map((m) => m.motorId));
      expect(full.motors.every((m) => Object.entries(extras).every(([k, v]) => m[k] === v))).toBe(true);
      expect(full.motors.map((m) => Object.fromEntries(FIELDS.filter((f) => f in m).map((f) => [f, m[f]]))))
        .toEqual(app.motors);
      for (const correction of corrections) {
        for (const doc of [full, app]) {
          const row = doc.motors.find((m) => m.motorId === correction.motorId);
          for (const [field, { good }] of Object.entries(correction.fields)) expect(row[field]).toBe(good);
        }
      }
      expect(withFull.calls.map((c) => c.url)).toEqual(without.calls.map((c) => c.url));
      // Check both the projection and the refresh metadata shared with the curve fetch.
      const expectedRows = motors.map((m) => {
        const correction = corrections.find((c) => c.motorId === m.motorId);
        const corrected = { ...m, ...Object.fromEntries(Object.entries(correction?.fields ?? {}).map(([f, c]) => [f, c.good])) };
        return Object.fromEntries(FIELDS.map((f) => [f, corrected[f]]));
      }).sort((a, b) => String(a.manufacturerAbbrev).localeCompare(String(b.manufacturerAbbrev), 'en')
        || String(a.designation).localeCompare(String(b.designation), 'en'));
      expect(app).toEqual(JSON.parse(JSON.stringify({ generated: '2026-10-22', source: 'thrustcurve.org API v1',
        count: motors.length, motors: expectedRows, catalogueIdSha256: catalogueIdHash(expectedRows),
        advertisedSimulatorFiles: Object.fromEntries(motors.map(m => [m.motorId, 2])) })));
      expect(full.catalogueIdSha256).toBe(app.catalogueIdSha256);
    } finally {
      vi.useRealTimers();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Dec21:S10c-4 leaves both outputs in place when a corrected row lacks burn time', async () => {
    const dir = tmp();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const motors = [...catalogue(), ...correctedRows()];
      const corrected = motors.find((m) => m.motorId === corrections[0].motorId);
      delete corrected.burnTimeS;
      corrected.designation += '\u202e';
      const outPath = join(dir, 'app.json'), fullOutPath = join(dir, 'full.json');
      writeFileSync(outPath, 'old app');
      writeFileSync(fullOutPath, 'old full');
      expect(await main({ outPath, fullOutPath, fetchImpl: fakeApi({ motors }).fetchImpl, log: quiet, corrections })).toBe(1);
      expect(error).toHaveBeenCalledWith(expect.stringMatching(/Small J234-BG\[U\+202E\].*burnTimeS/));
      expect(readFileSync(outPath, 'utf8')).toBe('old app');
      expect(readFileSync(fullOutPath, 'utf8')).toBe('old full');
    } finally {
      error.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Dec21:S10c-b9 leaves the bundled output in place when the full export cannot replace its destination', async () => {
    const dir = tmp();
    try {
      const outPath = join(dir, 'app.json'), fullOutPath = join(dir, 'full');
      mkdirSync(fullOutPath);
      writeFileSync(outPath, 'old app');
      const motors = [...catalogue(), ...correctedRows()];
      await expect(main({ outPath, fullOutPath, fetchImpl: fakeApi({ motors }).fetchImpl, log: quiet, corrections })).rejects.toThrow();
      expect(readFileSync(outPath, 'utf8')).toBe('old app');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes neither output for incomplete or unreviewed corrected rows', async () => {
    const dir = tmp();
    try {
      for (const motors of [catalogue(), [...catalogue(), ...correctedRows().map((m) => ({ ...m, length: -123 }))]]) {
        const outPath = join(dir, 'app.json'), fullOutPath = join(dir, 'full.json');
        expect(await main({ outPath, fullOutPath, fetchImpl: fakeApi({ motors }).fetchImpl, log: quiet, corrections })).toBe(1);
        expect(existsSync(outPath)).toBe(false);
        expect(existsSync(fullOutPath)).toBe(false);
      }
      const api = fakeApi({ tamper: (p, b) => p.manufacturer === 'Small' ? { ...b, results: [] } : b });
      const outPath = join(dir, 'app.json'), fullOutPath = join(dir, 'full.json');
      expect(await main({ outPath, fullOutPath, fetchImpl: api.fetchImpl, log: quiet })).toBe(1);
      expect(existsSync(outPath)).toBe(false);
      expect(existsSync(fullOutPath)).toBe(false);
      await expect(main({ outPath, fullOutPath: outPath })).rejects.toThrow(/must differ/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes a complete catalogue with an empty corrections table', async () => {
    const dir = tmp();
    try {
      const outPath = join(dir, 'motors.json');
      const motors = catalogue();
      expect(await main({ outPath, fetchImpl: fakeApi({ motors }).fetchImpl, log: quiet, corrections: [] })).toBe(0);
      const doc = JSON.parse(readFileSync(outPath, 'utf8'));
      expect(doc.count).toBe(3 + CAP + 20);
      expect(doc.motors).toHaveLength(doc.count);
      expect(doc.generated).toMatch(/^\d{4}-\d\d-\d\d$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves motors.json alone and exits non-zero on a short page', async () => {
    const dir = tmp();
    try {
      const outPath = join(dir, 'motors.json');
      const { fetchImpl } = fakeApi({
        tamper: (p, b) => (p.manufacturer === 'Small' ? { ...b, results: [] } : b),
      });
      expect(await main({ outPath, fetchImpl, log: quiet })).toBe(1);
      expect(existsSync(outPath)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * THE SOURCED CORRECTIONS SURVIVE A REFRESH (board Tier 1 rows 6 and 37).
 * motors.json ships some of thrustcurve.org's rows corrected from the
 * manufacturer's and the certifying body's data (motor-corrections.mjs); a refresh that wrote
 * thrustcurve.org's figures back over them would undo that every Monday.
 */
describe('main, with the rows motor-corrections.mjs corrects', () => {
  const tmp = () => mkdtempSync(join(tmpdir(), 'motor-db-'));
  const [FIRST] = corrections;
  const [FIELD, { bad: BAD, good: GOOD }] = Object.entries(FIRST.fields)[0];
  /** The synthetic catalogue plus the corrected rows, as thrustcurve.org serves them but for the first one's figure. */
  const withFigure = (figure) => [...catalogue(), ...correctedRows().map((r) => (r.motorId === FIRST.motorId ? { ...r, [FIELD]: figure } : r))];
  async function run(motors) {
    const dir = tmp();
    const outPath = join(dir, 'motors.json');
    const said = [];
    const error = vi.spyOn(console, 'error').mockImplementation((m) => { said.push(String(m)); });
    try {
      const code = await main({ outPath, fetchImpl: fakeApi({ motors }).fetchImpl, log: quiet, corrections });
      const doc = existsSync(outPath) ? JSON.parse(readFileSync(outPath, 'utf8')) : null;
      return { code, row: doc?.motors.find((m) => m.motorId === FIRST.motorId) ?? null, doc, said: said.join('\n') };
    } finally {
      error.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("writes the correction over thrustcurve.org's known-bad figure", async () => {
    const { code, row } = await run(withFigure(BAD));
    expect(code).toBe(0);
    expect(row[FIELD]).toBe(GOOD);
  });

  it('refuses to write when the row holds a third figure, so neither ships unexamined', async () => {
    const { code, doc, said } = await run(withFigure(GOOD + 1));
    expect(code).toBe(1);
    expect(doc).toBeNull();
    expect(said).toContain(`expected the known-bad ${BAD} or the corrected ${GOOD}`);
  });

  it('writes a row thrustcurve.org has fixed as it is', async () => {
    expect((await run(withFigure(GOOD))).row[FIELD]).toBe(GOOD);
  });

  it('refuses to write when a motor it corrects is no longer catalogued, and names the entry to retire', async () => {
    // A withdrawal used to be logged and written, and the deploy gate then failed
    // the weekly refresh on motor-corrections.test.mjs, one step later and less
    // plainly. It is decided here, before the write, as a short page is.
    const withdrawn = await run([...catalogue(), ...correctedRows().filter((r) => r.motorId !== FIRST.motorId)]);
    expect(withdrawn.code).toBe(1);
    expect(withdrawn.doc).toBeNull();
    expect(withdrawn.said).toContain(`no longer in thrustcurve.org's catalogue:\n  ${FIRST.manufacturer} ${FIRST.designation} (${FIRST.motorId})`);
    expect(withdrawn.said).toMatch(/retire its entry from motor-corrections\.mjs/);
  });
});

describe('catalogueDocument', () => {
  it('is the shape the app and the refresh diff read', () => {
    expect(catalogueDocument([{ motorId: 'a' }], '2026-09-22')).toEqual({
      generated: '2026-09-22', source: 'thrustcurve.org API v1', count: 1, motors: [{ motorId: 'a' }],
    });
  });
});


describe('fetch CLI full-out parsing', () => {
  it.each(['', '  '])('Dec21:S10c-g10 refuses an empty full output %j before main', async (value) => {
    const runMain = vi.fn();
    await expect(cli(['--full-out', value], runMain)).rejects.toThrow(/full-out/);
    expect(runMain).not.toHaveBeenCalled();
    const fetchImpl = vi.fn();
    await expect(main({ fullOutPath: value, fetchImpl })).rejects.toThrow(/full-out requires a nonempty path/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('passes --full-out through to main and refuses a missing value before main', async () => {
    const runMain = vi.fn().mockResolvedValue(17);
    expect(await cli(['--full-out', 'output/full.json'], runMain)).toBe(17);
    expect(runMain).toHaveBeenLastCalledWith({ fullOutPath: 'output/full.json' });
    expect(await cli([], runMain)).toBe(17);
    expect(runMain).toHaveBeenLastCalledWith({ fullOutPath: undefined });
    runMain.mockClear();
    await expect(cli(['--full-out'], runMain)).rejects.toThrow();
    expect(runMain).not.toHaveBeenCalled();
  });
});
