import { describe, expect, it } from 'vitest';
import { bundle, classifyRun, smallestOldSpace, PROBE, measureOptions, generationOptions, summarizeRuns, type MemoryRun } from '../scripts/import-memory.mjs';
import { build } from 'esbuild';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { strFromU8, unzipSync } from 'fflate';
import { keptShapeXml, storedFlightXml, xmlStats } from './storedFlight.testSupport.js';

const script = fileURLToPath(new URL('../scripts/import-memory.mjs', import.meta.url));
const dataUrl = (source: string) => 'data:text/javascript,' + encodeURIComponent(source);

describe('import-memory CLI value options', () => {
  it('Dec21:S8a-6 rejects repeated options', () => {
    expect(() => measureOptions(['--baseline', '.', '--shape', 'rows', '--shape', 'samples']))
      .toThrow('Repeated measurement argument: --shape');
  });
  it.each(['', ' \t '])('S8a-b6 rejects a blank checkout path %j', value => {
    expect(() => measureOptions(['--baseline', value])).toThrow('--baseline requires a value');
    expect(() => measureOptions(['--baseline', '.', '--changed', value])).toThrow('--changed requires a value');
  });
  it.each([[], ['Infinity'], ['-1'], ['1.5'], ['1', '0'], ['1', 'Infinity'], ['1', '52', 'out', 'typo']])(
    'rejects invalid generation domains before creating scratch files: %j', (...args) => {
      expect(() => generationOptions(args)).toThrow('gen');
    });
  it('keeps zero-point generated baselines available', () => {
    expect(generationOptions(['0'])).toEqual({ points: 0, columns: 52, shape: 'samples' });
  });
  it.each([
    ['mode', 'impor'], ['shape', 'invalid'], ['reps', '0'], ['reps', '1.5'],
    ['reps', 'Infinity'], ['columns', '-1'], ['columns', 'NaN'], ['points', '1,,2'],
    ['points', '1,no'], ['points', '1.5'], ['points', 'Infinity'],
  ])('rejects supplied invalid --%s %s', (name, value) => {
    expect(() => measureOptions(['--baseline', '.', `--${name}`, value])).toThrow(`--${name}`);
  });
  it.each([
    [['--mdoe', 'fly'], '--mdoe'],
    [['--mode', 'fly', 'extra'], 'extra'],
  ] as const)('rejects unexpected measurement arguments %j', (args, unexpected) => {
    expect(() => measureOptions(['--baseline', '.', ...args])).toThrow(unexpected);
  });
  it.each(['samples', 'extension'])('limits %s columns to the declared datapoint types', shape => {
    expect(generationOptions(['1', '52', 'out.ork', shape])).toMatchObject({ columns: 52, shape });
    expect(measureOptions(['--baseline', '.', '--columns', '52', '--shape', shape])).toMatchObject({ columns: 52, shape });
    expect(() => generationOptions(['1', '53', 'out.ork', shape])).toThrow(/columns.*52/);
    expect(() => measureOptions(['--baseline', '.', '--columns', '53', '--shape', shape])).toThrow(/--columns.*52/);
  });
  it.each(['rows', 'attributes', 'text'] as const)('generates %s with 53 columns and an empty sample branch', shape => {
    expect(generationOptions(['1', '53', 'out.ork', shape]).columns).toBe(53);
    expect(measureOptions(['--baseline', '.', '--columns', '53', '--shape', shape]).columns).toBe(53);
    const xml = keptShapeXml(shape, 10, 53);
    expect(xml.match(/<databranch [^>]*\btypes="([^"]+)"/)?.[1]?.split(',')).toHaveLength(52);
    expect(xml).not.toContain('<datapoint>');
    expect(xml).toMatch(/<\/flightdata>\s+<x[ >]/);
  });
  it('preserves all columns in kept rows and uses them to fill the text budget', () => {
    const rows = keptShapeXml('rows', 1, 53);
    expect(rows.match(/<x>([^<]+)<\/x>/)?.[1]?.split(',')).toHaveLength(53);
    const points = 512;
    const text = (columns: number) => [...keptShapeXml('text', points, columns).matchAll(/<x>([^<]*)<\/x>/g)]
      .map(match => match[1]).join('');
    expect(text(53)).toHaveLength(points);
    expect(text(53)).not.toBe(text(52));
  });
  it.each([1, 2, 1000, 1001, 1002, 1003, 2003])('Dec21:S8a-b7 adds exactly %s counted XML nodes', points => {
    const baseline = xmlStats(keptShapeXml('attributes', 0)).nodes;
    expect(xmlStats(keptShapeXml('attributes', points)).nodes - baseline).toBe(points);
  });
  it('rejects an oversized sample branch in storedFlightXml', () => {
    expect(() => storedFlightXml({ simulations: [{ points: 1 }] }, 53)).toThrow(RangeError);
  });
  it.each(['samples', 'extension'] as const)('rejects an oversized %s branch in keptShapeXml', shape => {
    expect(() => keptShapeXml(shape, 1, 53)).toThrow(RangeError);
  });
  it('reports the failing repetition after a success', () => {
    expect(summarizeRuns([
      { ok: true, kind: 'ok', status: 200 },
      { ok: false, kind: 'failed', status: 'crashed', error: 'timed out after 600 s' },
    ])).toMatchObject({ outcome: 'crashed', refusal: 'timed out after 600 s', kind: 'failed', maxRssMiB: null });
  });
  const missingValues = ['baseline', 'changed', 'points', 'columns', 'reps', 'mode', 'shape'].flatMap(name =>
    [[], ['--other']].map(next => ({
      args: [...(name === 'baseline' ? [] : ['--baseline', '.']), `--${name}`, ...next],
      diagnostic: `--${name} requires a value`,
    })));
  it.each([
    ...missingValues,
    { args: ['--baseline', '.', '--mdoe', 'fly'], diagnostic: 'Unexpected measurement argument: --mdoe' },
    { args: ['--baseline', '.', '--mode', 'fly', 'extra'], diagnostic: 'Unexpected measurement argument: extra' },
  ])('reports $diagnostic before doing any work ($args)', ({ args, diagnostic }) => {
    // Block writes and external work rather than creating scratch files or probes.
    const preload = `import fs from 'node:fs';
      import cp from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      const blocked = () => { throw new Error('unexpected side effect'); };
      fs.mkdtempSync = fs.writeFileSync = fs.rmSync = cp.spawnSync = blocked;
      globalThis.fetch = blocked;
      syncBuiltinESMExports();`;
    const child = spawnSync(process.execPath, ['--import', dataUrl(preload), script, 'measure', ...args],
      { encoding: 'utf8', timeout: 10_000 });
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(1);
    expect(child.stderr).not.toContain('unexpected side effect');
    expect(child.stderr).toContain(diagnostic);
    expect(child.stdout).toBe('');
  });
});

it('Dec21:S8a-b5 uses the measured checkout engine even without workspace links', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'import-memory-engine-'));
  try {
    const checkout = join(scratch, 'measured');
    const engine = join(checkout, 'packages', 'engine');
    mkdirSync(engine, { recursive: true });
    writeFileSync(join(engine, 'package.json'), JSON.stringify({ main: './index.mjs', type: 'module' }));
    const entry = join(checkout, 'probe.mjs');
    const output = join(scratch, 'bundle.mjs');
    writeFileSync(entry, "import * as engine from '@online-openrocket/engine'; export { engine };");
    await expect(bundle(entry, output, checkout)).rejects.toThrow('Build the engine in the measured checkout first');
    writeFileSync(join(engine, 'index.mjs'), "export const marker = 'measured-engine-marker';");
    await bundle(entry, output, checkout);
    expect(readFileSync(output, 'utf8')).toContain('measured-engine-marker');
    writeFileSync(join(scratch, 'outside.mjs'), "export const marker = 'outside-engine-marker';");
    writeFileSync(join(engine, 'package.json'), JSON.stringify({ main: '../../../outside.mjs', type: 'module' }));
    await expect(bundle(entry, output, checkout)).rejects.toThrow('outside the measured checkout');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

it('S8a-b5 resolves probe dependencies from the measured checkout only', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'import-memory-deps-'));
  try {
    const checkout = join(parent, 'measured');
    mkdirSync(checkout);
    const entry = join(checkout, 'probe.mjs');
    const output = join(checkout, 'bundle.mjs');
    writeFileSync(entry, "export { strToU8 } from 'fflate';");
    await expect(bundle(entry, output, checkout)).rejects.toThrow('Could not resolve "fflate"');

    const inherited = join(parent, 'node_modules', 'fflate');
    mkdirSync(inherited, { recursive: true });
    writeFileSync(join(inherited, 'index.js'), "export const strToU8 = 'parent-fflate-marker';");
    await expect(bundle(entry, output, checkout)).rejects.toThrow(/fflate.*outside the measured checkout/);

    const dependency = join(checkout, 'node_modules', 'fflate');
    mkdirSync(dependency, { recursive: true });
    writeFileSync(join(dependency, 'index.js'), "export const strToU8 = 'measured-fflate-marker';");
    await bundle(entry, output, checkout);
    expect(readFileSync(output, 'utf8')).toContain('measured-fflate-marker');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

it('loads the generator bundle and writes one datapoint with all 52 declared types', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'api-gen-test-'));
  const outfile = join(scratch, 'generated.ork');
  // Check the actual specifier, including on POSIX where an absolute path would also load.
  const loader = dataUrl(`export function resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('/generator.mjs') || specifier.endsWith('\\\\generator.mjs')) {
      if (!specifier.startsWith('file:')) throw new Error('Generator must be imported by file URL');
    }
    return nextResolve(specifier, context);
  }`);
  const preload = dataUrl(`import { register } from 'node:module'; register(${JSON.stringify(loader)});`);
  try {
    const child = spawnSync(process.execPath, ['--import', preload, script, 'gen', '1', '52', outfile],
      { encoding: 'utf8', timeout: 10_000 });
    expect(child.error).toBeUndefined();
    expect(child.status, child.stderr).toBe(0);
    const xml = strFromU8(unzipSync(new Uint8Array(readFileSync(outfile)))['rocket.ork']!);
    expect(xml.match(/<databranch [^>]*\btypes="([^"]+)"/)?.[1]?.split(',')).toHaveLength(52);
    expect(xml.match(/<datapoint>([^<]+)<\/datapoint>/)?.[1]?.split(',')).toHaveLength(52);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

it('the real fly probe reaches a flight result with local synthetic credentials', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'api-probe-test-'));
  const root = fileURLToPath(new URL('../../../', import.meta.url)).replaceAll('\\', '/');
  try {
    const outfile = join(scratch, 'probe.mjs');
    await build({ stdin: { contents: PROBE.replaceAll('@tree/', root), resolveDir: root }, outfile,
      bundle: true, format: 'esm', platform: 'node', logLevel: 'silent',
      conditions: ['workerd', 'worker', 'browser'], mainFields: ['browser', 'module', 'main'],
      banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });
    const child = spawnSync(process.execPath, [outfile, 'fly', root + 'packages/app/src/services/__fixtures__/reference.ork'],
      { encoding: 'utf8', timeout: 60_000 });
    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(child.stdout.trim())).toMatchObject({ ok: true, status: 200, apogeeM: expect.any(Number) });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}, 60_000);

/**
 * The measurement script's bisection, with a stub runner and no child process
 * (audit S1-4). `passesFrom` is the smallest old space that passes; below it a
 * run fails as `below` says. After `limit` calls the stub throws, so a loop that
 * never ends fails the test instead of hanging it.
 */
function stub(passesFrom: number, below: MemoryRun, at?: (mib: number, call: number) => MemoryRun | undefined, limit = 5_000) {
  const calls: number[] = [];
  const run = (_probe: string, _mode: string, _file: string, mib?: number): MemoryRun => {
    calls.push(mib!);
    if (calls.length > limit) throw new Error(`runaway bisection: ${limit} runs`);
    return at?.(mib!, calls.length) ?? (mib! >= passesFrom ? { ok: true, status: 200, kind: 'ok' } : below);
  };
  return { run, calls };
}
const OOM: MemoryRun = { ok: false, status: 'crashed', kind: 'oom' };
const TIMEOUT: MemoryRun = { ok: false, status: 'crashed', kind: 'failed', error: 'timed out after 600 s' };
const REFUSED: MemoryRun = { ok: false, status: 413, kind: 'refused', error: 'XML element limit is 20,000.' };

describe('import-memory bisection', () => {
  it('finds the smallest passing old space when every failure is out of memory', async () => {
    const { run } = stub(37, OOM);
    expect(await smallestOldSpace(run, 'p', 'fly', 'f', 3)).toEqual({ mib: 37, failedAt: 36 });
  });

  it('requires a fresh consecutive-pass streak after raising a flaky boundary', async () => {
    let reruns = false;
    const boundary: number[] = [];
    const { run } = stub(37, OOM, mib => {
      if (mib === 36) reruns = true;
      if (!reruns || mib < 37) return undefined;
      boundary.push(mib);
      return boundary.length === 3 ? OOM : undefined;
    });
    const result = await smallestOldSpace(run, 'p', 'fly', 'f', 3);
    expect(boundary).toEqual([37, 37, 37, 38, 38, 38]);
    expect(result).toEqual({ mib: 38, failedAt: 37 });
  });

  it('stops, with the reason, when a run near the boundary fails for another reason', async () => {
    // Every boundary rerun times out: the uncapped loop raised `high` without end.
    const { run, calls } = stub(37, OOM, (mib, call) => (call > 12 && mib >= 37 ? TIMEOUT : undefined));
    expect(await smallestOldSpace(run, 'p', 'fly', 'f', 3)).toEqual({ mib: null, stopped: 'failed: timed out after 600 s' });
    expect(calls.length).toBeLessThan(20);
  });

  it('stops on a refusal: a 413 or 400 is not out of memory', async () => {
    const { run } = stub(37, REFUSED);
    expect(await smallestOldSpace(run, 'p', 'fly', 'f', 3)).toEqual({ mib: null, stopped: 'refused: 413 XML element limit is 20,000.' });
  });

  it('caps the search at 1,024 MiB and reports no passing cap', async () => {
    const { run, calls } = stub(Infinity, OOM);
    expect(await smallestOldSpace(run, 'p', 'fly', 'f', 3)).toEqual({ mib: null, stopped: 'no passing cap up to 1,024 MiB' });
    expect(Math.max(...calls)).toBe(1_024);
  });

  it('caps the boundary reruns too: a pass that never repeats stops at 1,024 MiB', async () => {
    const seen = new Set<number>();
    const { run, calls } = stub(37, OOM, (mib, call) => {
      if (mib < 37) return undefined;
      // One 512 check and nine bisection steps; every boundary rerun after them runs out of memory.
      if (call > 10 || seen.has(mib)) return OOM;
      seen.add(mib);
      return { ok: true, status: 200, kind: 'ok' };
    });
    expect(await smallestOldSpace(run, 'p', 'fly', 'f', 3)).toEqual({ mib: null, stopped: 'no passing cap up to 1,024 MiB' });
    expect(Math.max(...calls)).toBe(1_024);
  });
});

describe('import-memory run classification', () => {
  const line = (json: object) => JSON.stringify(json);
  it.each([
    ['a passing run', { status: 0, signal: null }, line({ ok: true, status: 200 }), 'ok'],
    ['V8\'s fatal heap message', { status: null, signal: 'SIGABRT', stderr: 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory' }, undefined, 'oom'],
    ['an abort with no output', { status: null, signal: 'SIGABRT', stderr: '' }, undefined, 'oom'],
    ['a 413 refusal', { status: 0, signal: null }, line({ ok: false, status: 413, error: 'XML element limit is 20,000.' }), 'refused'],
    ['a 400 refusal', { status: 0, signal: null }, line({ ok: false, status: 400, error: 'Not a valid .ork file' }), 'refused'],
    ['a timeout', { status: null, signal: 'SIGTERM', error: { code: 'ETIMEDOUT' } }, undefined, 'failed'],
    ['another crash', { status: 1, signal: null, stderr: 'TypeError: x is not a function' }, undefined, 'failed'],
    ['a 500', { status: 0, signal: null }, line({ ok: false, status: 500, error: 'The design could not be simulated.' }), 'failed'],
  ] as const)('classifies %s', (_label, child, out, kind) => {
    expect(classifyRun(child, out).kind).toBe(kind);
  });
});
