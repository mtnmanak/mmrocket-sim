// Usage (repository root): node packages/app/scripts/matcher-sweep.mjs --manifest FILE
// Optional: --baseline 01d6bee --out .matcher-sweep --batch 6 --limit 12
// Local corpus required; deliberately not part of npm test. One bounded child
// at a time, JSONL flushed after each file, explicit per-batch completion.
import { readFileSync, mkdirSync, appendFileSync, readdirSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { atomicWriteFileSync as writeFileSync } from './atomic-write.mjs';
import { spawnSync } from 'node:child_process';
import { resolveMatcherCommit } from './matcher-sweep.revision.mjs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { freemem } from 'node:os';
import { parseArgs } from 'node:util';
import { isMain } from '../../../scripts/is-main.mjs';
const sha = data => createHash('sha256').update(data).digest('hex');
const SOURCE_TREES = ['packages/app/src', 'packages/app/scripts', 'scripts', 'packages/engine/dist', 'packages/engine/vendor'];

function containsPath(dir, path) {
  const rel = relative(dir, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
}

// The output need not exist yet, but an existing parent may be a link or junction.
function resolveFromExistingParent(path) {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : resolve(resolveFromExistingParent(parent), basename(path));
}

export function sourceHash(root = process.cwd()) {
  // Batch workers start afresh. Include the trees that supply their runtime
  // imports, including JS helpers outside src and the built engine they load.
  const files = SOURCE_TREES.flatMap(tree => {
    const dir = resolve(root, tree);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter(entry => (entry.isFile() || entry.isSymbolicLink()) && /\.(?:[cm]?[jt]sx?|json|wasm)$/.test(entry.name))
      .map(entry => relative(root, resolve(entry.parentPath, entry.name)).replaceAll('\\', '/'));
  });
  const enginePackage = 'packages/engine/package.json';
  if (existsSync(resolve(root, enginePackage))) files.push(enginePackage);
  return sha(files.sort().map(p => `${p}:${sha(readFileSync(resolve(root, p)))}`).join('\n'));
}

export function sweepCompletion(metaBytes, resultsBytes) {
  return { metaSha256: sha(metaBytes), resultsSha256: sha(resultsBytes) };
}

export function resetSweepOutput(out, meta) {
  mkdirSync(out, { recursive: true });
  rmSync(`${out}/complete.json`, { force: true });
  rmSync(`${out}/classification.json`, { force: true });
  writeFileSync(`${out}/meta.json`, JSON.stringify(meta, null, 2));
  writeFileSync(`${out}/results.jsonl`, '');
  writeFileSync(`${out}/batches.jsonl`, '');
}

export function main(argv = process.argv.slice(2), {
  cwd = process.cwd(), resolveCommit = resolveMatcherCommit, spawn = spawnSync, freeMemory = freemem,
} = {}) {
  const names = ['manifest', 'baseline', 'out', 'batch', 'limit'];
  for (const [i, flag] of argv.entries()) {
    if (names.some(name => flag === `--${name}`) && (!argv[i + 1] || argv[i + 1].startsWith('--'))) {
      throw new Error(`${flag} requires a value`);
    }
  }
  const { values: args } = parseArgs({ args: argv, options: Object.fromEntries(
    names.map(name => [name, { type: 'string' }]),
  ) });
  if (!args.manifest) throw new Error('--manifest required');
  const root = resolve(cwd).replaceAll('\\', '/');
  const out = resolve(root, args.out ?? '.matcher-sweep');
  const resolvedOut = resolveFromExistingParent(out);
  for (const tree of SOURCE_TREES) {
    const source = resolve(root, tree);
    const resolvedSource = resolveFromExistingParent(source);
    if (containsPath(source, out) || containsPath(out, source)
      || containsPath(resolvedSource, resolvedOut) || containsPath(resolvedOut, resolvedSource)) {
      throw new Error(`--out overlaps a hashed source tree (${tree}); use .matcher-sweep at the worktree root`);
    }
  }
  if (!containsPath(root, out) || !containsPath(realpathSync(root), resolvedOut)) {
    throw new Error('Output must be inside worktree');
  }
  if (freeMemory() < 18 * 2 ** 30) throw new Error('Need 18 GiB free (2 GiB child, 16 GiB reserve)');
  const baseline = resolveCommit(args.baseline ?? '01d6bee');
  const manifest = readFileSync(resolve(root, args.manifest), 'utf8');
  const files = manifest.trim().split(/\r?\n/).map(line => { const [key, path] = line.split('\t'); return { key, path: path.replace('{ROOT}', root) }; });
  if (!files.some(f => f.key === 'fx:first-sim-unloadable.rkt')) files.push({ key: 'fx:first-sim-unloadable.rkt', path: `${root}/packages/app/src/services/__fixtures__/first-sim-unloadable.rkt` });
  for (const name of readdirSync(resolve(root, 'packages/app/src/services/__fixtures__')).filter(p => /\.(rkt|ork|cdx1)$/i.test(p))) {
    if (!files.some(f => f.key === `fx:${name}`)) throw new Error(`Manifest omits fixture ${name}`);
  }
  const selected = args.limit ? files.slice(0, Number(args.limit)) : files;
  // Read every input before starting: a missing file cannot silently shrink the denominator.
  for (const f of selected) f.sha256 = sha(readFileSync(resolve(root, f.path)));
  const meta = { baseline, node: process.version, currentSourcesSha256: sourceHash(root), manifest: args.manifest, manifestSha256: sha(manifest), expectedFiles: files.length,
    selectedFiles: selected.length, uniqueFileHashes: new Set(selected.map(f => f.sha256)).size,
    catalogueSha256: sha(readFileSync(resolve(root, 'packages/app/src/data/motors.json'))), curvesSha256: sha(readFileSync(resolve(root, 'packages/app/src/data/motorCurves.json'))) };
  const batch = Number(args.batch ?? 6);
  if (!Number.isInteger(batch) || batch < 1 || batch > 12) throw new Error('batch must be 1..12');
  resetSweepOutput(out, meta);
  const assertStableSources = () => {
    if (sourceHash(root) !== meta.currentSourcesSha256) throw new Error('Working sources changed during sweep; rerun against stable sources');
  };
  for (let start = 0; start < selected.length; start += batch) {
    assertStableSources();
    const list = `${out}/batch.json`;
    writeFileSync(list, JSON.stringify(selected.slice(start, start + batch)));
    const p = spawn(process.execPath, ['--max-old-space-size=1536', '--no-warnings', '--experimental-loader', './packages/app/scripts/matcher-sweep.loader.mjs', './packages/app/scripts/matcher-sweep.worker.mjs'], {
      cwd: root,
      env: { ...process.env, MATCHER_BASELINE: baseline, MATCHER_LIST: list, MATCHER_OUT: `${out}/results.jsonl`, MATCHER_CACHE: `${out}/cache` }, encoding: 'utf8', timeout: 180000,
    });
    if (p.status !== 0) { process.stderr.write(p.stderr ?? ''); throw new Error(`batch ${start}: exit ${p.status}, ${p.error ?? ''}`); }
    appendFileSync(`${out}/batches.jsonl`, JSON.stringify({ start, count: Math.min(batch, selected.length - start), exit: p.status }) + '\n');
    console.log(`${Math.min(start + batch, selected.length)}/${selected.length}`);
  }
  assertStableSources();
  const completion = sweepCompletion(readFileSync(`${out}/meta.json`), readFileSync(`${out}/results.jsonl`));
  writeFileSync(`${out}/complete.json`, JSON.stringify(completion));
  console.log(`Complete: ${out}/results.jsonl (classify separately with reviewed oracle).`);
}

if (isMain(import.meta.url)) main();
