import { afterEach, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Invalid arguments must be rejected before corpus reads, downloads or writes.
vi.mock('node:fs', async (original) => {
  const real = await original();
  const blocked = () => { throw new Error('unexpected filesystem access'); };
  return { ...real, mkdirSync: blocked, readFileSync: blocked, existsSync: blocked };
});

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

const commands = [
  ['digest-census', ['--dropbox', '--out', '--list']],
  ['merge-rocksim-parts', ['--json', '--csv-dir']],
  ['build-nozzle-db', ['--loki', '--source']],
  ['motor-diff-summary', ['--before', '--after', '--markdown', '--title', '--commit-message', '--github-output']],
  ['matcher-sweep', ['--manifest', '--baseline', '--out', '--batch', '--limit']],
];
const load = {
  'digest-census': () => import('./digest-census.mjs'),
  'merge-rocksim-parts': () => import('./merge-rocksim-parts.mjs'),
  'build-nozzle-db': () => import('./build-nozzle-db.mjs'),
  'motor-diff-summary': () => import('./motor-diff-summary.mjs'),
  'matcher-sweep': () => import('./matcher-sweep.mjs'),
  'apply-preset-corrections': () => import('./apply-preset-corrections.mjs'),
  'merge-cw-tubes': () => import('./merge-cw-tubes.mjs'),
  'canonicalize-manufacturers': () => import('./canonicalize-manufacturers.mjs'),
  'dedupe-presets': () => import('./dedupe-presets.mjs'),
};

it.each(['apply-preset-corrections', 'merge-cw-tubes', 'canonicalize-manufacturers'])(
  'S10b-g8 %s refuses a dry-run flag before accessing the catalogue', async name => {
    const argv = ['node', fileURLToPath(new URL(`./${name}.mjs`, import.meta.url)), '--dry-run'];
    vi.stubGlobal('process', { ...process, argv, exitCode: undefined });
    await load[name]();
    expect(process.exitCode).toBe(4);
  });

it('S10b-g8 dedupe refuses unknown arguments even with --write', async () => {
  const argv = ['node', fileURLToPath(new URL('./dedupe-presets.mjs', import.meta.url)), '--write', '--dry-run'];
  vi.stubGlobal('process', { ...process, argv, exitCode: undefined });
  await load['dedupe-presets']();
  expect(process.exitCode).toBe(4);
});

it('S10b-g8 guide generation refuses unknown arguments before reading the guide', async () => {
  const argv = ['node', fileURLToPath(new URL('../../../scripts/build-user-guide.mjs', import.meta.url)), '--dry-run'];
  vi.stubGlobal('process', { ...process, argv, exitCode: undefined });
  await import('../../../scripts/build-user-guide.mjs');
  expect(process.exitCode).toBe(4);
});

it('S10b-g8 nozzle generation refuses unknown arguments before resolving a source', async () => {
  const { main } = await load['build-nozzle-db']();
  expect(() => main({ argv: ['--dry-run'] })).toThrow("Unknown option '--dry-run'");
});

for (const [script, flags] of commands) {
  for (const flag of flags) {
    for (const tail of [[], ['--dry-run'], ['', flag]]) {
      it(`${script} refuses a missing ${flag} value (${JSON.stringify(tail)}) before IO`, async () => {
        // Entry-point execution also covers default option expressions and
        // optional output flags that would otherwise be read only after work.
        const argv = ['node', fileURLToPath(new URL(`./${script}.mjs`, import.meta.url)), flag, ...tail];
        const exit = vi.fn(() => { throw new Error('exit requested'); });
        vi.stubGlobal('process', { ...process, argv, exit });
        if (script === 'motor-diff-summary') {
          await expect(load[script]()).rejects.toThrow('exit requested');
          expect(exit).toHaveBeenCalledWith(2);
        } else if (script === 'merge-rocksim-parts') {
          await load[script]();
          expect(process.exitCode).toBe(4);
        } else {
          await expect(load[script]()).rejects.toThrow(`${flag} requires a value`);
        }
      });
    }
  }
}

it.each([
  ['fetch-component-presets', ['--allow-partial', '--allow-loss']],
  ['merge-fruity-chutes', ['--write']],
  ['curate-presets', ['--write']],
])('Dec21:S10b-g10 rejects an unknown %s option', (name, flags) => {
  const script = fileURLToPath(new URL(`./${name}.mjs`, import.meta.url));
  const preload = 'data:text/javascript,' + encodeURIComponent(`
    globalThis.fetch = () => { throw new Error('unexpected network access'); };
    globalThis.setTimeout = callback => setImmediate(callback);
  `);
  const startup = name === 'fetch-component-presets' ? ['--import', preload] : [];
  const run = spawnSync(process.execPath, [...startup, script, '--not-a-flag'],
    { encoding: 'utf8', timeout: 20_000 });
  if (run.error) throw run.error;
  expect(run.status, run.stderr).toBe(4);
  expect(run.stderr).toContain("Unknown option '--not-a-flag'");
  for (const flag of flags) expect(run.stderr).toContain(flag);
}, 30_000);
