/**
 * Digest census — a MEASUREMENT, not part of npm test (board Tier 3, the
 * thrust-curve picker's first step; Eric 2026-10-01).
 *
 * Question: how many desktop .ork designs fly a DIFFERENT thrust-curve file
 * here than the one their stored `<digest>` names? Desktop writes the MD5
 * digest of the data file it loaded (services/motorDigest.ts is the port);
 * this app uses that digest to select the file when a usable sibling in the
 * shipped bundle carries it.
 *
 *   node packages/app/scripts/digest-census.mjs [--out DIR] [--no-dropbox]
 *        [--dropbox DIR] [--list FILE]
 *
 * Read-only over its inputs: every .ork under docs/ (local-only, gitignored)
 * and, unless --no-dropbox, every .ork under the owner's Dropbox
 * (--dropbox or profile dropbox; required unless --no-dropbox or --list; the OpenRocket reference source
 * tree is skipped). Relative --list entries use --dropbox, an available valid
 * profile dropbox, or the current directory, in that order.
 * --list FILE adds paths from a file, one per line, instead
 * of walking the Dropbox (a walk of a large Dropbox is slow).
 *
 * It downloads the RAW data for every simulator file in the shipped bundle
 * (src/data/motorCurves.json) from thrustcurve.org once — the bundle keeps
 * samples rounded to 0.01 N and no raw text, and the digest reads mN — and
 * caches it in DIR (default: the OS temp folder, never the repository). Then
 * it runs the census itself as a vitest file
 * (src/services/motorDigest.census.test.ts), which imports each design with
 * the app's own importer and matcher and writes results.json in a run-specific
 * subdirectory of DIR.
 */
import { isMain } from '../../../scripts/is-main.mjs';
import { resolveSetting } from '../../../scripts/machine-profile.mjs';
import { REFERENCE_FOLDERS, referenceDir } from '../../../scripts/reference-docs.mjs';
import { atomicWriteFileSync } from './atomic-write.mjs';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { downloadRawFiles } from './fetch-motor-curves.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '..');
const ROOT = join(APP, '..', '..');
const CURVES = join(APP, 'src', 'data', 'motorCurves.json');

/** Every *.ork under `dir`, skipping the reference source and tool folders. */
function walk(dir, unreadable, found = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch (error) {
    unreadable.push(`${dir}: ${error.message}`);
    return found;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (['Open_Rocket_Source_Code', 'node_modules', '.git'].includes(e.name)) continue;
      walk(p, unreadable, found);
    } else if (/\.ork$/i.test(e.name)) {
      found.push(p);
    }
  }
  return found;
}

const pathKey = (path, platform) => platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);

/**
 * Keep each file once, the first entry winning (docs before Dropbox): a relocated static folder can sit inside the
 * Dropbox root that the census also walks. Windows paths compare case-insensitively.
 */
export function uniqueByPath(entries, platform = process.platform) {
  const seen = new Set();
  return entries.filter((entry) => {
    const key = pathKey(entry.path, platform);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Living docs plus relocated static folders, without counting a path twice. */
export function localDesignPaths(repoRoot = ROOT, unreadable) {
  const docs = join(repoRoot, 'docs');
  const failures = unreadable ?? [];
  const onReadError = (path, error) => failures.push(`${path}: ${error.message}`);
  const roots = REFERENCE_FOLDERS.map(name => referenceDir(name, { repoRoot, onReadError })).filter(Boolean);
  // docs/ can be absent from a worktree. An existing root must be readable.
  try {
    if (statSync(docs, { throwIfNoEntry: false })) roots.unshift(docs);
  } catch (error) { onReadError(docs, error); }
  const paths = roots.flatMap(root => walk(root, failures));
  if (!unreadable) refuseUnreadable(failures);
  return uniqueByPath(paths.map(path => ({ path: resolve(path) })))
    .map(entry => entry.path);
}

function refuseUnreadable(paths) {
  if (paths.length) throw new Error(`Cannot enumerate these corpus directories:\n${[...new Set(paths)].join('\n')}`);
}

function isRawMap(held) {
  return held && typeof held === 'object' && !Array.isArray(held);
}

function missingRawFiles(held, expected) {
  return expected.filter(([simfileId, motorId]) => {
    const f = held[simfileId];
    return f?.motorId !== motorId || typeof f.data !== 'string' || !f.data.trim();
  });
}

/** Check simulator-file identity and ownership, including siblings of the same motor. */
function cacheProblem(rawPath, expected) {
  let held;
  try { held = JSON.parse(readFileSync(rawPath, 'utf8')); } catch (error) { return `unreadable (${error.message})`; }
  if (!isRawMap(held)) return 'unreadable (not a map of raw files)';
  const missing = missingRawFiles(held, expected);
  if (missing.length) return `incomplete (${missing.length} bundled simulator files missing raw evidence)`;
  return Object.keys(held).length === expected.length ? null : 'incomplete match (contains unbundled simulator files)';
}

/**
 * The raw files, once per bundle content, cached as DIR/raw-<generated>-<sha256>.json.
 * Same-day refreshes can change files without changing the generation date.
 * The cache is written only after every bundled simulator file is accounted
 * for. An incomplete download leaves the census without evidence for a NONE
 * verdict, so stop and name the missing files.
 * An existing cache is read, not trusted: one written before that rule, or one
 * that cannot be read, is downloaded again (and replaced only on success).
 */
export async function cachedRawFiles(bundle, out, { download = downloadRawFiles, log = (s) => process.stdout.write(s) } = {}) {
  const expected = Object.entries(bundle.curves)
    .flatMap(([motorId, files]) => files.map(file => [file.simfileId, motorId]));
  if (expected.some(([simfileId]) => !simfileId) || new Set(expected.map(([id]) => id)).size !== expected.length) {
    throw new Error('Raw digest evidence unavailable: bundled simulator file IDs must be present and unique.');
  }
  const key = createHash('sha256').update(JSON.stringify(bundle)).digest('hex');
  const rawPath = join(out, `raw-${bundle.generated}-${key}.json`);
  const problem = existsSync(rawPath) ? cacheProblem(rawPath, expected) : 'absent';
  if (problem) {
    if (problem !== 'absent') log(`  cached raw files at ${rawPath} are ${problem}; downloading again\n`);
    const raw = await download(Object.keys(bundle.curves), { previous: bundle, log });
    log('\n');
    if (!isRawMap(raw)) throw new Error('Raw digest evidence unavailable: invalid simulator file map.');
    const missing = missingRawFiles(raw, expected);
    if (missing.length) {
      const examples = missing.slice(0, 10).map(([file, motor]) => `${motor}/${file}`).join(', ');
      throw new Error(`Raw digest evidence unavailable for ${missing.length} bundled simulator file(s): ${examples}`);
    }
    atomicWriteFileSync(rawPath, JSON.stringify(Object.fromEntries(expected.map(([id]) => [id, raw[id]]))));
  }
  return rawPath;
}

export function listedDesignPaths(list, base) {
  return readFileSync(list, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const path = resolve(base, line);
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error(`--list entry is not a file: ${path}`);
    return { path, corpus: 'dropbox' };
  });
}

export function writeCensusManifest(out, files, raw) {
  const runDir = mkdtempSync(join(out, 'run-'));
  const manifest = join(runDir, 'manifest.json'), results = join(runDir, 'results.json');
  atomicWriteFileSync(manifest, JSON.stringify({ files, raw, results }));
  return { manifest, results };
}

export async function main(argv = process.argv.slice(2)) {
  const options = { out: { type: 'string' }, dropbox: { type: 'string' }, list: { type: 'string' }, 'no-dropbox': { type: 'boolean' } };
  for (const [i, flag] of argv.entries()) {
    if (flag.startsWith('--') && options[flag.slice(2)]?.type === 'string'
      && (!argv[i + 1] || argv[i + 1].startsWith('--'))) throw new Error(`${flag} requires a value`);
  }
  const { values } = parseArgs({ args: argv, options });
  for (const [flag, value] of Object.entries(values)) {
    if (typeof value === 'string' && !value.trim()) throw new Error(`--${flag} requires a value`);
  }
  if (values.dropbox && values['no-dropbox']) throw new Error('Use only one of --dropbox and --no-dropbox');
  const out = resolve(values.out ?? join(tmpdir(), 'mmrsim-digest-census'));
  const list = values.list;
  let dropbox = null;
  if (!values['no-dropbox']) {
    const settings = { key: 'dropbox', flag: values.dropbox, isPath: true };
    if (list) {
      // A profile is optional for lists, including when stale or foreign.
      try { dropbox = resolveSetting(settings).value; } catch { /* use cwd */ }
    } else {
      dropbox = resolveSetting({ ...settings, required: true }).value;
      if (!statSync(dropbox, { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error(`Dropbox corpus root must be a directory: ${resolve(dropbox)}`);
      }
    }
  }
  const listed = list ? listedDesignPaths(list, dropbox ?? '.') : [];
  const unreadable = [];
  const paths = localDesignPaths(ROOT, unreadable).map((p) => ({ path: p, corpus: 'docs' }));
  if (list) {
    paths.push(...listed);
  } else if (dropbox) {
    paths.push(...walk(dropbox, unreadable).map((p) => ({ path: p, corpus: 'dropbox' })));
  }
  refuseUnreadable(unreadable);
  // Keep explicit paths through to the read, which reports a concurrent removal.
  const explicit = new Set(listed.map(f => pathKey(f.path, process.platform)));
  const files = uniqueByPath(paths)
    .filter(f => explicit.has(pathKey(f.path, process.platform)) || statSync(f.path, { throwIfNoEntry: false })?.isFile())
    .map((f) => ({ ...f, sha256: createHash('sha256').update(readFileSync(f.path)).digest('hex') }));
  console.log(`${files.length} .ork files (${new Set(files.map((f) => f.sha256)).size} distinct by content)`);

  mkdirSync(out, { recursive: true });
  const rawPath = await cachedRawFiles(JSON.parse(readFileSync(CURVES, 'utf8')), out);

  const { manifest, results } = writeCensusManifest(out, files, rawPath);
  const vitest = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
  const run = spawnSync(process.execPath, [vitest, 'run', 'src/services/motorDigest.census.test.ts', '--project', 'app'], {
    cwd: APP, stdio: 'inherit', env: { ...process.env, DIGEST_CENSUS: manifest },
  });
  if (run.status === 0) console.log(`Census results: ${results}`);
  return run.status ?? 1;
}

if (isMain(import.meta.url)) process.exitCode = await main();
