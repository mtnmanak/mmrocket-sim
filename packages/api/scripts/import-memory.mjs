#!/usr/bin/env node
/**
 * Import-memory measurement for the API's stored-flight omission
 * (xmlParseJs.ts `omitOrkSamples`): generates deterministic stored-flight .ork
 * files from the committed reference.ork, then runs the SAME bytes through a
 * baseline source tree and this one, each request in a fresh Node process.
 *
 *   node packages/api/scripts/import-memory.mjs gen <points> [columns] [out.ork] [shape]
 *       Writes one design and prints its exact size and structure.
 *   node packages/api/scripts/import-memory.mjs measure --baseline <tree> [--changed <tree>]
 *       [--points 1000,4000,16000,40000] [--columns 52] [--reps 3] [--mode import|fly]
 *       [--shape samples|extension|rows|attributes|text]
 *
 * `--shape` (storedFlight.testSupport.ts keptShapeXml): `samples` (the default) is
 * the stored flight the API omits; the others are content the API keeps for the
 * DOM, sized by `--points` (datapoints, nodes or text code units).
 *
 * A <tree> is a checkout root (for the baseline, `git worktree add <dir> <sha>`).
 * In that worktree, first run `npm ci` and `npm run build -w @online-openrocket/engine`.
 * Bundled dependencies must resolve to real paths inside that checkout.
 * Each tree's packages/api/src/index.ts is bundled with esbuild (ESM, minified,
 * the Worker's browser/workerd conditions) and imported by a probe, so the
 * Worker's module-scope parser install is the one measured. `import` runs
 * importOrk with the API's 16 MiB inflated cap; `fly` posts the file to the
 * Worker's fetch handler (import, motors, flight and report).
 *
 * Per design and tree it reports:
 *  - the smallest --max-old-space-size (MiB, 1 MiB resolution) at which the
 *    request still succeeds, found by binary search; the boundary is rerun
 *    `reps` times and must pass every time. Old space only: young generation,
 *    code space and ArrayBuffer backing stores are outside the cap.
 *  - peak RSS (process.resourceUsage().maxRSS) of uncapped runs, and the
 *    largest heap-used figure V8 reports before any GC (--trace-gc): the
 *    import peak, not what is retained after it. RSS includes the Node binary,
 *    code and every buffer, so the three are different populations; never add
 *    them.
 * A refusal (HTTP 413, a thrown budget error) is reported as a refusal, with
 * no memory figure: there is no "before" success to compare.
 *
 * Node figures are a proxy. They are not a Cloudflare 128 MB certificate.
 */
import { isMain } from '../../../scripts/is-main.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import types from '../src/storedFlightTypes.json' with { type: 'json' };

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
/** The CLI's scratch directory, made when the CLI runs: importing this module has no side effects. */
let work;

function inside(root, path) {
  const local = relative(root, path);
  return !isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep);
}

export async function bundle(entry, outfile, root) {
  const checkout = realpathSync(root);
  await build({ entryPoints: [entry], outfile, bundle: true, format: 'esm', platform: 'node', minify: true,
    conditions: ['workerd', 'worker', 'browser'], mainFields: ['browser', 'module', 'main'],
    nodePaths: [join(root, 'node_modules')], logLevel: 'error', charset: 'ascii',
    plugins: [{
      name: 'measured-checkout-dependencies',
      setup(plugin) {
        plugin.onResolve({ filter: /^@online-openrocket\/engine$/ }, () => {
          const engine = join(root, 'packages', 'engine');
          const pkg = JSON.parse(readFileSync(join(engine, 'package.json'), 'utf8'));
          const entry = resolve(engine, pkg.exports?.['.']?.import ?? pkg.main);
          let path;
          try { path = realpathSync(entry); }
          catch (error) { throw new Error(`Build the engine in the measured checkout first: ${entry}`, { cause: error }); }
          if (!inside(join(checkout, 'packages', 'engine'), path)) {
            throw new Error(`Engine entry is outside the measured checkout: ${path}`);
          }
          return { path };
        });
        const checking = Symbol('checking resolution');
        plugin.onResolve({ filter: /.*/, namespace: 'file' }, async args => {
          // The probe entry is generated in scratch space. Validate its imports,
          // using esbuild's own resolution including package exports and conditions.
          if (args.kind === 'entry-point' || args.pluginData === checking) return;
          const { importer, namespace, resolveDir, kind, with: attributes } = args;
          const result = await plugin.resolve(args.path, {
            importer, namespace, resolveDir, kind, with: attributes, pluginData: checking,
          });
          if (result.path && result.namespace === 'file' && !result.external
              && !inside(checkout, realpathSync(result.path))) {
            return { errors: [{ text: `${args.path} resolves outside the measured checkout: ${result.path}` }] };
          }
          return { ...result, pluginData: undefined };
        });
      },
    }],
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });
  return outfile;
}

let generator;
async function storedFlight() {
  if (!generator) {
    const out = await bundle(join(repo, 'packages/api/src/storedFlight.testSupport.ts'), join(work, 'generator.mjs'), repo);
    // The bundle reads reference.ork relative to its source; point it back at the repository.
    writeFileSync(out, readFileSync(out, 'utf8').replace(/new URL\("\.\.\/\.\.\/app\/src\/services\/__fixtures__\/reference\.ork",import\.meta\.url\)/,
      JSON.stringify(join(repo, 'packages/app/src/services/__fixtures__/reference.ork'))));
    generator = await import(pathToFileURL(out).href);
  }
  return generator;
}

async function generate(points, columns, shape = 'samples') {
  const { keptShapeXml, xmlStats } = await storedFlight();
  const { zipSync, strToU8 } = await import('fflate');
  const xml = keptShapeXml(shape, points, columns);
  const zip = zipSync({ 'rocket.ork': strToU8(xml) });
  return { xml, zip, stats: { ...xmlStats(xml), zipBytes: zip.byteLength } };
}

export const PROBE = `
import { readFileSync } from 'node:fs';
import worker from '@tree/packages/api/src/index.ts';
import { importOrk } from '@tree/packages/app/src/services/orkFile.ts';
const [mode, file] = process.argv.slice(2);
const bytes = new Uint8Array(readFileSync(file));
let outcome;
if (mode === 'import') {
  try {
    const out = importOrk(bytes.buffer, { maxInflatedBytes: 16 * 1024 * 1024 });
    outcome = { ok: true, status: 200, components: out.tree.components.length };
  } catch (e) { outcome = { ok: false, status: e?.name === 'XmlBudgetExceededError' || e?.name === 'InflatedFileTooLargeError' ? 413 : 400, error: String(e?.message ?? e) }; }
} else {
  // Fixed synthetic credentials are local to the probe, never production keys.
  const credential = 'mmrsim-local-memory-probe';
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(credential))),
    byte => byte.toString(16).padStart(2, '0')).join('');
  const response = await worker.fetch(new Request('http://local/experimental/fly?filename=stored.ork', {
    method: 'POST', body: bytes, headers: { Authorization: 'Bearer ' + credential },
  }), { API_KEYS: 'memory-probe:' + hash, RATE_LIMITER: { async limit() { return { success: true }; } } }, { waitUntil() {} });
  const json = await response.json();
  outcome = { ok: response.status === 200, status: response.status, apogeeM: json.apogeeM, error: json.error?.message };
}
const usage = process.memoryUsage();
console.log(JSON.stringify({ ...outcome, maxRssKiB: process.resourceUsage().maxRSS,
  after: { heapUsed: usage.heapUsed, external: usage.external, arrayBuffers: usage.arrayBuffers } }));
`;

async function probeFor(root, name) {
  const entry = join(work, `${name}-probe.ts`);
  writeFileSync(entry, PROBE.replaceAll('@tree/', root.replaceAll('\\', '/') + '/'));
  return bundle(entry, join(work, `${name}-probe.mjs`), root);
}

function run(probe, mode, file, oldSpaceMiB) {
  const args = ['--trace-gc', ...(oldSpaceMiB ? [`--max-old-space-size=${oldSpaceMiB}`] : []), probe, mode, file];
  const child = spawnSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 600_000 });
  const line = child.stdout.split('\n').reverse().find(l => l.startsWith('{'));
  // "[pid:addr] 123 ms: Mark-Compact 45.2 (60.1) -> 30.0 (50.1) MB": heap used before each GC.
  const beforeGc = [...child.stdout.matchAll(/: (?:Scavenge|Mark-Compact|Mark-sweep|Minor Mark-Sweep)[^\d]*([\d.]+) \(/g)].map(m => Number(m[1]));
  return { ...classifyRun(child, line), peakHeapBeforeGcMB: beforeGc.length ? Math.max(...beforeGc) : null };
}

/**
 * One probe run, classified: `ok`; `oom` when V8 ran out of old space (its
 * fatal message, or the abort it ends with); `refused` when the probe answered
 * 413 or 400; `failed` for anything else (a timeout, another crash, another
 * status). Only `oom` says the cap was too small.
 */
export function classifyRun(child, line) {
  const result = line ? JSON.parse(line) : { ok: false, status: 'crashed', signal: child.signal, code: child.status };
  if (result.ok) return { ...result, kind: 'ok' };
  if (child.error?.code === 'ETIMEDOUT') return { ...result, kind: 'failed', error: 'timed out after 600 s' };
  if (/heap out of memory|Reached heap limit/.test(child.stderr ?? '') || (!line && child.signal === 'SIGABRT')) {
    return { ...result, kind: 'oom' };
  }
  if (result.status === 413 || result.status === 400) return { ...result, kind: 'refused' };
  return { ...result, kind: 'failed', error: result.error ?? `exited with ${child.signal ?? `code ${child.status}`}` };
}

/** The largest old space the bisection tries, in MiB. */
export const MAX_OLD_SPACE_MIB = 1024;

/**
 * The bisection, with the runner passed in (`run` above for the CLI; a stub for
 * its tests). Only an out-of-memory run moves it; a refusal or another failure
 * stops it with the reason, and nothing above MAX_OLD_SPACE_MIB is tried.
 */
export async function smallestOldSpace(run, probe, mode, file, reps) {
  const noCap = { mib: null, stopped: `no passing cap up to ${MAX_OLD_SPACE_MIB.toLocaleString('en-US')} MiB` };
  /** true: passed; false: out of memory; otherwise the result that stops the search. */
  const passes = (mib) => {
    const r = run(probe, mode, file, mib);
    if (r.ok) return true;
    if (r.kind === 'oom') return false;
    return { mib: null, stopped: r.kind === 'refused' ? `refused: ${r.status} ${r.error}` : `failed: ${r.error ?? r.status}` };
  };
  let low = 4, high = 512; // high must pass; low must fail.
  let top = passes(high);
  if (top === false) { low = high; high = MAX_OLD_SPACE_MIB; top = passes(high); }
  if (top === false) return noCap;
  if (top !== true) return top;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    const at = passes(mid);
    if (at === true) high = mid; else if (at === false) low = mid; else return at;
  }
  // Repeat the boundary: a flaky pass at `high` would understate the cap.
  for (let streak = 0; streak < reps;) {
    const at = passes(high);
    if (at === true) { streak++; continue; }
    if (at !== false) return at;
    low = high;
    if (++high > MAX_OLD_SPACE_MIB) return noCap;
    streak = 0;
  }
  return { mib: high, failedAt: high - 1 >= low ? low : null };
}

function validateColumns(columns, shape, label) {
  if (!Number.isSafeInteger(columns) || columns <= 0) throw new Error(`${label} must be a positive integer`);
  if ((shape === 'samples' || shape === 'extension') && columns > types.length) {
    throw new Error(`${label} must be at most ${types.length} for ${shape}`);
  }
}

export function measureOptions(argv) {
  const flags = new Set(['--baseline', '--changed', '--points', '--columns', '--reps', '--mode', '--shape']);
  const options = new Map();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i], value = argv[i + 1];
    if (!flags.has(flag)) throw new Error(`Unexpected measurement argument: ${flag}`);
    if (!value?.trim() || value.startsWith('--')) throw new Error(`${flag} requires a value`);
    if (options.has(flag)) throw new Error(`Repeated measurement argument: ${flag}`);
    options.set(flag, value);
  }
  const baseline = options.get('--baseline');
  if (baseline === undefined) throw new Error('--baseline requires a value');
  const trees = { baseline: resolve(baseline), changed: resolve(options.get('--changed') ?? repo) };
  const points = (options.get('--points') ?? '1000,4000,16000,40000').split(',').map(Number);
  const columns = Number(options.get('--columns') ?? types.length);
  const reps = Number(options.get('--reps') ?? '3');
  const mode = options.get('--mode') ?? 'import';
  const shape = options.get('--shape') ?? 'samples';
  if (!['import', 'fly'].includes(mode)) throw new Error('--mode must be import or fly');
  if (!['samples', 'extension', 'rows', 'attributes', 'text'].includes(shape)) throw new Error('--shape is invalid');
  const validInteger = value => Number.isSafeInteger(value) && value > 0;
  if (!validInteger(reps)) throw new Error('--reps must be a positive integer');
  validateColumns(columns, shape, '--columns');
  if (!points.length || !points.every(validInteger)) throw new Error('--points must be a list of positive integers');
  return { trees, points, columns, reps, mode, shape };
}

export function generationOptions(rest) {
  const points = Number(rest[0]), columns = Number(rest[1] ?? types.length), shape = rest[3] ?? 'samples';
  if (!Number.isSafeInteger(points) || points < 0 || !rest[0]?.trim()) throw new Error('gen points must be a nonnegative integer');
  if (!['samples', 'extension', 'rows', 'attributes', 'text'].includes(shape)) throw new Error('gen shape is invalid');
  validateColumns(columns, shape, 'gen columns');
  return { points, columns, shape };
}

/** Keep the diagnostic of the repetition that invalidated the measurement. */
export function summarizeRuns(uncapped) {
  const failed = uncapped.find(r => !r.ok);
  if (failed) return { outcome: failed.status, kind: failed.kind, refusal: failed.error,
    maxRssMiB: null, peakHeapBeforeGcMB: null, afterMiB: null };
  return { outcome: 'ok',
    maxRssMiB: uncapped.map(r => +(r.maxRssKiB / 1024).toFixed(1)),
    peakHeapBeforeGcMB: uncapped.map(r => r.peakHeapBeforeGcMB),
    afterMiB: Object.fromEntries(Object.entries(uncapped[0].after).map(([k, v]) => [k, +(v / 2 ** 20).toFixed(1)])) };
}

async function measure({ trees, points, columns, reps, mode, shape }) {
  const probes = { baseline: await probeFor(trees.baseline, 'baseline'), changed: await probeFor(trees.changed, 'changed') };
  const git = root => spawnSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  const rows = [];
  for (const n of points) {
    const { zip, stats } = await generate(n, columns, shape);
    const file = join(work, `${shape}-${n}.ork`);
    writeFileSync(file, zip);
    for (const which of ['baseline', 'changed']) {
      const uncapped = Array.from({ length: reps }, () => run(probes[which], mode, file));
      const ok = uncapped.every(r => r.ok);
      const cap = ok ? await smallestOldSpace(run, probes[which], mode, file, reps) : null;
      rows.push({ shape, points: n, ...stats, tree: which, sha: git(trees[which]), mode, ...summarizeRuns(uncapped),
        minOldSpaceMiB: cap?.mib ?? null, bisection: cap?.stopped });
      console.error(JSON.stringify(rows.at(-1)));
    }
  }
  console.log(JSON.stringify({ node: process.version, reps, columns, mode, shape, trees, rows }, null, 2));
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  // Validate every measurement option before creating scratch files or probes.
  const options = command === 'measure' ? measureOptions(rest) : undefined;
  const generation = command === 'gen' ? generationOptions(rest) : undefined;
  work = mkdtempSync(join(tmpdir(), 'import-memory-'));
  try {
    if (command === 'gen') {
      const { zip, stats } = await generate(generation.points, generation.columns, generation.shape);
      if (rest[2]) writeFileSync(rest[2], zip);
      console.log(JSON.stringify(stats));
    } else if (command === 'measure') await measure(options);
    else throw new Error('Usage: import-memory.mjs gen <points> [columns] [out.ork] | measure --baseline <tree> [...]');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) await main();
