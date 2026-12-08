import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const eslint = new ESLint({ cwd: root });
const probe = async (path, rule, code) => {
  const { rules } = await eslint.calculateConfigForFile(path);
  return new Linter().verify(code, [{ files: ['**/*.ts'], languageOptions: { parser: tseslint.parser },
    rules: { [rule]: rules[rule] ?? 'off' } }], 'probe.ts').filter((m) => m.ruleId === rule);
};

function suppressionDirectives(source, path) {
  if (!/eslint-disable\b/.test(source)) return [];
  // The parser distinguishes directive comments from JSX text and string literals.
  const { ast } = tseslint.parser.parseForESLint(source, { filePath: path, comment: true, loc: true });
  return ast.comments
    .map(comment => ({ text: comment.value.trim(), line: comment.loc.start.line }))
    .filter(({ text }) => /^eslint-disable\b/.test(text))
    .map(({ text, line }) => ({
      line,
      valid: /^eslint-disable-next-line\s+[\w@][\w@/.-]*(?:\s*,\s*[\w@][\w@/.-]*)*\s+--\s+\S/.test(text),
    }));
}

// Each config is resolved independently: App replaces the shared rule options.
describe('audit 2026-10-11 lint delta', () => {
  it.each(['packages/api/scripts/import-memory.mjs', 'packages/app/vitest.config.ts', 'packages/api/vitest.config.ts'])(
    'S5-g4 supplies Node globals and console policy to %s', async path => {
      const config = await eslint.calculateConfigForFile(path);
      expect(config.languageOptions.globals).toHaveProperty('setImmediate');
      expect(config.rules['no-console'][0]).toBe(0);
    }, 30_000);
  it.each(['packages/app/src/App.tsx', 'packages/app/src/services/motorDb.ts', 'packages/engine/src/index.ts',
    'packages/app/src/releaseLinks.mjs', 'packages/app/scripts/manufacturers.mjs',
    'packages/app/scripts/motor-corrections.mjs', 'packages/app/scripts/motor-digest.mjs',
    'packages/app/scripts/motor-samples.mjs'])(
    'item 1: %s refuses default exports', async (path) => {
      expect(await probe(path, 'no-restricted-syntax', 'export default function sample() {}')).toHaveLength(1);
      expect(await probe(path, 'no-restricted-syntax', 'export function sample() {}')).toHaveLength(0);
    }, 30_000);

  it.each(['packages/app/src/App.tsx', 'packages/app/src/services/motorDb.ts', 'packages/engine/src/index.ts',
    'packages/app/src/headless/index.ts', 'packages/app/src/services/xmlParseJs.ts', 'packages/api/src/index.ts',
    'packages/app/src/releaseLinks.mjs', 'packages/app/scripts/manufacturers.mjs',
    'packages/app/scripts/motor-corrections.mjs', 'packages/app/scripts/motor-digest.mjs',
    'packages/app/scripts/motor-samples.mjs'])(
    'SL-g4 / item 2: %s refuses test-support imports', async (path) => {
      for (const name of ['./sample.testSupport', './sample.testSupport.js', '../services/sample.testSupport.ts']) {
        expect(await probe(path, 'no-restricted-imports', `import { sample } from '${name}';`)).toHaveLength(1);
      }
    }, 30_000);

  it('item 2: test files may still import test support', async () => {
    expect(await probe('packages/app/src/services/simulateFile.test.ts', 'no-restricted-imports',
      "import { sample } from './sample.testSupport.js';")).toHaveLength(0);
  });

  it('item 3: every suppression under packages and scripts is next-line with a reason', () => {
    const paths = execFileSync('git', ['ls-files', '-z', '--', 'packages', 'scripts'], { cwd: root, encoding: 'utf8' }).split('\0');
    const sources = paths.filter(p => /\.(?:[cm]?[jt]sx?)$/.test(p));
    expect([...new Set(sources.map(p => p.split('/')[0]))].sort()).toEqual(['packages', 'scripts']);
    const bad = [];
    let count = 0;
    for (const path of sources) {
      const source = readFileSync(join(root, path), 'utf8');
      for (const { line, valid } of suppressionDirectives(source, path)) {
        count++;
        if (!valid) bad.push(`${path}:${line}`);
      }
    }
    expect(count).toBeGreaterThan(0);
    expect(bad).toEqual([]);
  });

  it('checks actual directive comments in JSX and after code, and ignores strings', () => {
    const source = [
      "const text = '// eslint-disable-next-line fixture-rule';",
      'const view = <>',
      '  {/* eslint-disable-next-line jsx-a11y/no-redundant-roles -- Safari list semantics */}',
      '  <ul role="list" />',
      '  {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}',
      '  <ul role="list" />',
      '  {/* eslint-disable-next-line -- missing rule */}',
      '  <ul />',
      '</>;',
      'void view; // eslint-disable-next-line fixture-rule -- valid trailing directive',
      'void view; // eslint-disable-next-line fixture-rule',
      'void view; // eslint-disable-next-line -- -- missing rule',
    ].join('\n');
    expect(suppressionDirectives(source, 'probe.tsx')).toEqual([
      { line: 3, valid: true }, { line: 5, valid: false }, { line: 7, valid: false },
      { line: 10, valid: true }, { line: 11, valid: false },
      { line: 12, valid: false },
    ]);
  });
});

it.each([
  ['guards', 'protocol scripts have service-worker globals and still refuse DOM and Node globals'],
  ['conventions', 'S5-g4 supplies Node globals and console policy to %s'],
])('allows the %s ESLint config probe 30 seconds', (suite, name) => {
  const source = readFileSync(new URL(`./eslint-config.${suite}.test.mjs`, import.meta.url), 'utf8');
  const probes = source.matchAll(/^([ ]*)it(?:\.each)?\([\s\S]*?^\1(?: {2})?\}(?:, [\d_]+)?\);/gm);
  const probe = Array.from(probes, ([match]) => match).find(match => match.includes(`'${name}'`));
  expect(probe).toMatch(/\}, 30_000\);$/);
});
