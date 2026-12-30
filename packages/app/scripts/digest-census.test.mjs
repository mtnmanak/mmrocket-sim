import { afterEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { downloadRawFiles } from './fetch-motor-curves.mjs';

vi.mock('node:fs', async original => {
  const fs = await original();
  return { ...fs, statSync: (path, options) => {
    if (String(path).endsWith(join('blocked-reference-fixture', 'User files'))) {
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    }
    return fs.statSync(path, options);
  }, readdirSync: (path, options) => {
    if (String(path).endsWith('unreadable-census-fixture')) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    return fs.readdirSync(path, options);
  } };
});

/**
 * digest-census.mjs's raw-file cache against a stand-in for thrustcurve.org —
 * never the network, and only in its own temp folder. Until 2026-10-28 the
 * script did all its work at import and cached whatever came back, so an empty
 * 200 batch left a short cache that read as withdrawn files on every later run.
 */

// Every case injects its download; a reach for the real network fails loudly.
vi.stubGlobal('fetch', async () => { throw new Error('global fetch called'); });

const DEFAULT_OUT = join(tmpdir(), 'mmrsim-digest-census');
const hadDefaultOut = existsSync(DEFAULT_OUT);
const { cachedRawFiles, localDesignPaths, uniqueByPath, main, writeCensusManifest } = await import('./digest-census.mjs');

const dirs = [];
afterEach(() => {
  vi.unstubAllEnvs();
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

it.each(['absent.ork', '.'])('Dec21:S10c-b14 rejects an explicit non-file %s before creating output', async (entry) => {
  const dir = mkdtempSync(join(tmpdir(), 'digest-list-')); dirs.push(dir);
  const list = join(dir, 'list.txt'), out = join(dir, 'out');
  const invalid = join(dir, entry);
  writeFileSync(list, invalid);
  await expect(main(['--list', list, '--no-dropbox', '--out', out])).rejects.toThrow(invalid);
  expect(existsSync(out)).toBe(false);
});

it('S10c-12 refuses and names an unreadable discovered subtree', () => {
  const dir = mkdtempSync(join(tmpdir(), 'digest-unreadable-')); dirs.push(dir);
  const child = join(dir, 'docs', 'unreadable-census-fixture');
  mkdirSync(child, { recursive: true });
  expect(() => localDesignPaths(dir)).toThrow(/unreadable-census-fixture.*permission denied/s);
});

it('S10c-12 refuses an inaccessible configured reference folder before writing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'digest-configured-')); dirs.push(dir);
  const reference = join(dir, 'blocked-reference-fixture');
  const out = join(dir, 'out');
  vi.stubEnv('MMRSIM_REFERENCE_ROOT', reference);
  await expect(main(['--no-dropbox', '--out', out])).rejects.toThrow(/blocked-reference-fixture.*User files.*permission denied/);
  expect(existsSync(out)).toBe(false);
});

it.each(['missing', 'file'])('S10c-b13 refuses a Dropbox root that is %s before creating output', async kind => {
  const dir = mkdtempSync(join(tmpdir(), 'digest-root-')); dirs.push(dir);
  const dropbox = join(dir, kind);
  if (kind === 'file') writeFileSync(dropbox, 'not a root');
  const out = join(dir, 'out');
  const result = await main(['--dropbox', dropbox, '--out', out]).catch(error => error);
  expect(String(result)).toMatch(/Dropbox corpus root.*directory/);
  expect(existsSync(out)).toBe(false);
});

it('Dec21:S10c-b15 keeps two runs separate under a shared raw cache', () => {
  const dir = mkdtempSync(join(tmpdir(), 'digest-manifest-')); dirs.push(dir);
  const raw = join(dir, 'raw-test.json');
  const one = writeCensusManifest(dir, [{ path: 'one.ork' }], raw);
  const two = writeCensusManifest(dir, [{ path: 'two.ork' }], raw);
  expect(one.results).not.toBe(two.results);
  expect(JSON.parse(readFileSync(one.manifest, 'utf8'))).toEqual({ files: [{ path: 'one.ork' }], raw, results: one.results });
  expect(JSON.parse(readFileSync(two.manifest, 'utf8'))).toEqual({ files: [{ path: 'two.ork' }], raw, results: two.results });
});

it('finds relocated static designs and living docs, counting overlapping paths once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'digest-references-')); dirs.push(dir);
  const repo = join(dir, 'repo');
  const referenceRoot = join(dir, 'references');
  vi.stubEnv('MMRSIM_REFERENCE_ROOT', referenceRoot);
  vi.stubEnv('MACHINE_PROFILE', join(dir, 'absent.json'));
  const files = [join(repo, 'docs', 'testing', 'living.ork'),
    join(repo, 'docs', 'Flight Data', 'old.ork'),
    join(referenceRoot, 'User files', 'moved.ork'),
    join(referenceRoot, 'research', 'Boat-tails', 'anchor.ork')];
  for (const path of files) { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, 'fixture'); }
  expect(localDesignPaths(repo).sort()).toEqual(files.sort());
});

it.skipIf(process.platform !== 'win32')('counts local overlaps once when the reference root differs in case', () => {
  const dir = mkdtempSync(join(tmpdir(), 'digest-case-')); dirs.push(dir);
  const repo = join(dir, 'repo');
  const file = join(repo, 'docs', 'User files', 'case.ork');
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, 'fixture');
  vi.stubEnv('MMRSIM_REFERENCE_ROOT', join(repo, 'docs').toUpperCase());
  vi.stubEnv('MACHINE_PROFILE', join(dir, 'absent.json'));
  expect(localDesignPaths(repo)).toEqual([file]);
});

const bundle = { generated: '2026-09-21', curves: {
  a: [{ simfileId: 'f-a', samples: [[0, 0]] }], b: [{ simfileId: 'f-b', samples: [[0, 0]] }],
} };
const raw = (motorId) => ({ motorId, simfileId: `f-${motorId}`, format: 'RASP', data: 'cmF3' });
/** A download through the real downloadRawFiles, answering `pick(motorIds)`. */
function stand(pick) {
  const calls = [];
  const download = (ids, options) => {
    calls.push({ ids, options });
    return downloadRawFiles(ids, { ...options, sleep: async () => {},
      fetchImpl: async (_url, opts) => ({ ok: true, status: 200, json: async () => ({ results: pick(JSON.parse(opts.body).motorIds) }) }) });
  };
  return { download, calls };
}
const cacheFiles = (dir) => readdirSync(dir).filter((name) => /^raw-.*\.json$/.test(name));
const cachePath = (dir, value) => join(dir, `raw-${value.generated}-${createHash('sha256').update(JSON.stringify(value)).digest('hex')}.json`);

it('keeps a relocated file once when the Dropbox walk finds it again, the docs entry first', () => {
  const docs = { path: 'C:/Dropbox/ref/docs/User files/a.ork', corpus: 'docs' };
  const again = { path: 'c:/dropbox/REF/docs/User files/a.ork', corpus: 'dropbox' };
  const other = { path: 'C:/Dropbox/Rocksim Designs/b.ork', corpus: 'dropbox' };
  expect(uniqueByPath([docs, again, other], 'win32')).toEqual([docs, other]);
  expect(uniqueByPath([docs, { ...docs, corpus: 'dropbox' }], 'linux')).toEqual([docs]);
  expect(uniqueByPath([{ path: '/x/A.ork' }, { path: '/x/a.ork' }], 'linux')).toHaveLength(2);
});

it('imports without creating its output folder or downloading', () => {
  if (!hadDefaultOut) expect(existsSync(DEFAULT_OUT)).toBe(false);
  expect(typeof cachedRawFiles).toBe('function');
});

it('rejects a mistyped list flag before opening output or walking a valid Dropbox root', () => {
  const dir = mkdtempSync(join(tmpdir(), 'digest-cli-')); dirs.push(dir);
  const marker = join(dir, 'marker');
  writeFileSync(marker, 'untouched');
  const out = join(marker, 'out');
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('./digest-census.mjs', import.meta.url)),
    '--dropbox', dir, '--out', out, '--lsit', 'wanted.txt'], { cwd: dir, encoding: 'utf8' });
  if (run.error) throw run.error;
  expect(run.status).toBe(1);
  expect(run.stderr).toMatch(/Unknown option '--lsit'/);
  expect(run.stdout).toBe('');
  expect(readdirSync(dir)).toEqual(['marker']);
  expect(readFileSync(marker, 'utf8')).toBe('untouched');
});

it('writes no cache after an empty batch, so a later call downloads again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'digest-census-')); dirs.push(dir);
  const empty = stand(() => []);
  await expect(cachedRawFiles(bundle, dir, { download: empty.download, log: () => {} })).rejects.toThrow(/no usable raw file/);
  expect(empty.calls[0].options.previous).toBe(bundle);
  expect(cacheFiles(dir)).toEqual([]);
  const good = stand((ids) => ids.map(raw));
  await cachedRawFiles(bundle, dir, { download: good.download, log: () => {} });
  expect(good.calls).toHaveLength(1);
  expect(cacheFiles(dir)).toEqual([cachePath(dir, bundle).split(/[\\/]/).at(-1)]);
});

it('writes a good batch once, and a later call reads the cache without downloading', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'digest-census-')); dirs.push(dir);
  const good = stand((ids) => ids.map(raw));
  const rawPath = await cachedRawFiles(bundle, dir, { download: good.download, log: () => {} });
  expect(rawPath).toBe(cachePath(dir, bundle));
  expect(Object.keys(JSON.parse(readFileSync(rawPath, 'utf8')))).toEqual(['f-a', 'f-b']);
  expect(good.calls).toHaveLength(1);
  expect(good.calls[0].ids).toEqual(['a', 'b']);
  const again = stand(() => { throw new Error('downloaded again'); });
  expect(await cachedRawFiles(bundle, dir, { download: again.download, log: () => {} })).toBe(rawPath);
  expect(again.calls).toHaveLength(0);
});

it('rejects a cached or freshly downloaded missing sibling, even with one file for every motor', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'digest-census-')); dirs.push(dir);
  const withSibling = structuredClone(bundle);
  withSibling.curves.a.push({ simfileId: 'a-sibling', samples: [[0, 0]] });
  const rawPath = cachePath(dir, withSibling);
  const short = JSON.stringify({ 'f-a': raw('a'), 'f-b': raw('b') });
  writeFileSync(rawPath, short);

  const missing = stand(ids => [...ids.map(raw), { ...raw('b'), simfileId: 'a-sibling' }]);
  await expect(cachedRawFiles(withSibling, dir, { download: missing.download, log: () => {} }))
    .rejects.toThrow(/unavailable.*1 bundled simulator file/i);
  expect(missing.calls).toHaveLength(1);
  expect(readFileSync(rawPath, 'utf8')).toBe(short);

  const complete = stand(ids => [...ids.map(raw), { ...raw('a'), simfileId: 'a-sibling' },
    { ...raw('a'), simfileId: 'not-bundled' }]);
  await expect(cachedRawFiles(withSibling, dir, { download: complete.download, log: () => {} })).resolves.toBe(rawPath);
  expect(Object.keys(JSON.parse(readFileSync(rawPath, 'utf8'))).sort()).toEqual(['a-sibling', 'f-a', 'f-b']);
});

it.each([
  ['short (a motor with curves has no raw file)', JSON.stringify({ 'f-a': { motorId: 'a', format: 'RASP', data: 'cmF3' } })],
  ['corrupt (not JSON)', '{"f-a": '],
  ['not a file map', '[]'],
  ['a map of something else', JSON.stringify({ 'f-a': 'cmF3', 'f-b': null })],
])('downloads again once, and replaces the cache, when an existing one is %s', async (_what, held) => {
  const dir = mkdtempSync(join(tmpdir(), 'digest-census-')); dirs.push(dir);
  const rawPath = cachePath(dir, bundle);
  writeFileSync(rawPath, held);
  const lines = [];
  const good = stand((ids) => ids.map(raw));
  expect(await cachedRawFiles(bundle, dir, { download: good.download, log: (s) => lines.push(s) })).toBe(rawPath);
  expect(good.calls).toHaveLength(1);
  expect(Object.keys(JSON.parse(readFileSync(rawPath, 'utf8')))).toEqual(['f-a', 'f-b']);
  expect(lines.join('')).toMatch(/^ {2}cached raw files at .* are (?:unreadable|incomplete).*; downloading again\n/);
  // A failed download leaves the bad cache as it was, and the next run tries again.
  writeFileSync(rawPath, held);
  const empty = stand(() => []);
  await expect(cachedRawFiles(bundle, dir, { download: empty.download, log: () => {} })).rejects.toThrow(/no usable raw file/);
  expect(readFileSync(rawPath, 'utf8')).toBe(held);
});

it('reads a complete cache without downloading, even when a curveless motor has no raw file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'digest-census-')); dirs.push(dir);
  const withCurveless = { ...bundle, curves: { ...bundle.curves, c: [] } };
  const rawPath = cachePath(dir, withCurveless);
  const held = JSON.stringify(Object.fromEntries(['a', 'b'].map((id) => [`f-${id}`, raw(id)])));
  writeFileSync(rawPath, held);
  const again = stand(() => { throw new Error('downloaded again'); });
  expect(await cachedRawFiles(withCurveless, dir, { download: again.download, log: () => {} })).toBe(rawPath);
  expect(again.calls).toHaveLength(0);
  expect(readFileSync(rawPath, 'utf8')).toBe(held);
});

it('downloads fresh raw files for changed content on the same date', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'digest-census-')); dirs.push(dir);
  let payload = 'cmF3';
  const good = stand(ids => ids.map(id => ({ ...raw(id), data: payload })));
  const first = await cachedRawFiles(bundle, dir, { download: good.download, log: () => {} });
  const held = readFileSync(first, 'utf8');
  payload = 'bmV3';
  const changed = structuredClone(bundle);
  changed.curves.a[0].samples.push([1, 9]);
  const second = await cachedRawFiles(changed, dir, { download: good.download, log: () => {} });
  expect(second).not.toBe(first);
  expect(good.calls).toHaveLength(2);
  expect(readFileSync(first, 'utf8')).toBe(held);
  expect(Object.values(JSON.parse(held)).map(file => file.data)).toEqual(['cmF3', 'cmF3']);
  expect(Object.values(JSON.parse(readFileSync(second, 'utf8'))).map(file => file.data)).toEqual(['bmV3', 'bmV3']);
});
