import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const script = fileURLToPath(new URL('./measure-shard-weights.mjs', import.meta.url));
const dataUrl = code => `data:text/javascript,${encodeURIComponent(code)}`;
const line = (project, path, ms) => `2026-01-01T00:00:00Z  ✓  ${project}  ${path} (12 tests) ${ms}ms`;

function run(args, logs = [], { stall = false, prefix = '', shards = [
  { name: prefix + 'test / app 1/2', databaseId: 11, conclusion: 'success' },
  { name: prefix + 'test / app 2/2', databaseId: 12, conclusion: 'success' },
] } = {}) {
  const modules = {
    'node:child_process': `
      let call = 0;
      export function execFileSync(_command, args, options) {
        console.log('GH_TIMEOUT=' + options.timeout);
        if (args[0] === 'run') return JSON.stringify({ jobs: [
          ...${JSON.stringify(shards)},
          { name: 'test / engine', databaseId: 13 },
        ] });
        if (${stall}) throw Object.assign(new Error('simulated timeout'), { code: 'ETIMEDOUT' });
        return ${JSON.stringify(logs)}[call++] ?? '';
      }`,
    'node:fs': `
      export const existsSync = path => !path.includes('gone.test');
      export function writeFileSync() { throw new Error('unexpected direct write'); }`,
    './atomic-write.mjs': `
      export function atomicWriteFileSync(path, body) {
        console.log('ATOMIC_WRITE=' + path + ' ');
        console.log(body);
      }`,
  };
  const loader = dataUrl(`
    const modules = ${JSON.stringify(modules)};
    export async function resolve(specifier, context, nextResolve) {
      if (context.parentURL?.endsWith('/measure-shard-weights.mjs') && modules[specifier]) {
        return { url: 'data:text/javascript,' + encodeURIComponent(modules[specifier]), shortCircuit: true };
      }
      return nextResolve(specifier, context);
    }`);
  const result = spawnSync(process.execPath, [
    '--import', dataUrl(`import { register } from 'node:module'; register(${JSON.stringify(loader)});`),
    script, ...args,
  ], { encoding: 'utf8', timeout: 20_000 });
  expect(result.error).toBeUndefined();
  return result;
}

it.each([
  ['cancelled', [{ name: 'test / app 2/2', databaseId: 12, conclusion: 'cancelled' }]],
  ['missing', []],
  ['duplicate', [{ name: 'test / app 1/2', databaseId: 12, conclusion: 'success' }]],
])('S10b-3 rejects %s shards before reading timings', (_kind, rest) => {
  const result = run(['101'], [line('app', 'src/a.test.ts', 20000), line('app', 'src/b.test.ts', 20000)], {
    shards: [{ name: 'test / app 1/2', databaseId: 11, conclusion: 'success' }, ...rest],
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('complete set of successful app shard jobs');
  expect(result.stdout.match(/GH_TIMEOUT/g)).toHaveLength(1);
  expect(result.stdout).not.toContain('ATOMIC_WRITE');
});

it.each([['--dryrun'], ['--min='], ['--min'], ['other'], ['--min', '0']])(
  'Dec21:S10b-g8 rejects invalid arguments before gh: %j', (...args) => {
    const result = run(['101', ...args]);
    expect(result.status, result.stderr).toBe(2);
    expect(result.stderr).toMatch(/--min.*--dry-run/);
    expect(result.stdout).not.toContain('GH_TIMEOUT');
  });

it('Dec21:S10b-11, S10b-b12 and S10b-g9 average multi-shard fixtures, format the cutoff and omit missing keys', () => {
  const result = run(['101', '102', '--min=10', '--dry-run'], [
    [line('app', 'src/a.test.ts', 9500), line('jsxml', 'src/gone.test.ts', 14000)].join('\n'),
    '\x1b[32m' + line('jsxml', 'src/b.test.tsx', 12000) + '\x1b[0m',
    line('app', 'src/a.test.ts', 9600),
    line('jsxml', 'src/b.test.tsx', 18000),
  ]);
  expect(result.status, result.stderr).toBe(0);
  expect.soft(result.stdout).toMatch(/round.*whole seconds/i);
  expect.soft(result.stdout).toMatch(/["']jsxml:\/src\/b\.test\.tsx["']: 15/);
  expect.soft(result.stdout).toMatch(/["']app:\/src\/a\.test\.ts["']: 10/);
  expect.soft(result.stdout).not.toContain('gone.test');
  expect.soft(result.stderr).toContain('jsxml:/src/gone.test.ts');
});

it.each([
  ['zero parsed timings', [], /run 102.*job 11.*no.*timings/i],
  ['all filtered', [line('app', 'src/b.test.tsx', 100), line('app', 'src/c.test.ts', 100)], /no.*weights/i],
])('Dec21:S10b-g2 refuses %s before writing', (label, tail, diagnostic) => {
  const ms = label === 'all filtered' ? 100 : 20000;
  const result = run(['101', '102'], [line('app', 'src/a.test.ts', ms), line('app', 'src/a.test.ts', ms), ...tail]);
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(diagnostic);
  expect(result.stdout).not.toContain('ATOMIC_WRITE');
});

it('Dec21:S10b-12 uses the atomic writer and a filesystem path', () => {
  const result = run(['101', '--min=5'], [line('app', 'src/a.test.ts', 5200), line('app', 'src/b.test.ts', 100)]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toMatch(/ATOMIC_WRITE=.*shard-weights\.mjs /);
  expect(result.stdout).toContain('"app:/src/a.test.ts": 5');
});

it('Dec21:S10b-g9 refuses publication when a single shard has no recognized timings', () => {
  const result = run(['101'], [line('app', 'src/a.test.ts', 20000), 'unrecognized log']);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('run 101, job 12 has no file timings');
  expect(result.stdout).not.toContain('ATOMIC_WRITE');
});

it('Dec21:S5b-g5 recognizes Branch tests shard job names', () => {
  const result = run(['101', '--dry-run'], [line('app', 'src/a.test.ts', 20000), line('app', 'src/b.test.ts', 15000)],
    { prefix: 'gate / ' });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain('2 file timings from 2 jobs');
  expect(result.stdout).toContain('"app:/src/b.test.ts": 15');
});

it('Dec21:S11-6 bounds gh calls and identifies a stalled run and job', () => {
  const result = run(['101'], [], { stall: true });
  expect(result.status).toBe(1);
  expect(result.stdout.match(/GH_TIMEOUT=30000/g)).toHaveLength(2);
  expect(result.stderr).toMatch(/run 101.*job 11.*simulated timeout/i);
});
