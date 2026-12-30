/**
 * The repo-root eslint.config.mjs refuses three things in browser source, and this
 * pins that it still does. A lint rule's config is easy to break silently: a
 * later block can switch a rule off for a glob that happens to cover src/, a
 * selector can be edited into one that matches nothing, and `npx eslint .` then
 * reports 0 problems — which is exactly what a working guard also reports.
 *
 *   - Node-only globals (`Buffer.from`, `process.env.X`) lint and test clean —
 *     typescript-eslint turns no-undef off for .ts and vitest runs under Node —
 *     even though browser build projects exclude ambient @types/node. The
 *     globals throw or read `undefined` in a user's browser. The tests themselves DO
 *     run under Node, so the rule must stay off there.
 *   - A lone `typeof n[k] === 'number'` passes NaN and Infinity, where
 *     tree/nodeNum.ts is the one reader (audit 2026-09-22). It began as the
 *     private reader FUNCTION alone, then the inline test in the design-file
 *     writers and cut-file exports; since audit row 522 (2026-09-23) it is
 *     refused anywhere in src — a conditional's or an `if`'s test, a value, a
 *     return, an arrow body — and, since that row's review, as one operand of
 *     && or || too, unless the same chain has a bound or a Number.isFinite /
 *     Number.isInteger to refuse NaN.
 *   - A `markSaved` in App.tsx beyond the three reasoned sites (a .ork save, an
 *     import, ✕ New). It clears the unsaved-work guard, and a mark added to an
 *     action no test drives is invisible to every behavioural test (row 477).
 *
 * It also pins that the type-aware rules (no-floating-promises and friends)
 * still resolve for shipped source, its tests and the engine, and that a lint
 * run from the repo root reaches the files CI's does: what .gitignore keeps
 * out of the repo is kept out of the lint (audit 2026-09-30). And it recounts
 * the two figures the config's header gives for the type-aware rules: how many
 * are on, and how many typescript-eslint's recommendedTypeCheckedOnly would add.
 *
 * Each rule is read from the config ESLint actually resolves for a real file,
 * then run on a probe with the typescript-eslint parser alone, so no type
 * program is built. (Named eslint-config.*, not eslint.config.*: the test
 * exclude in vite.config.ts, vitest 2's default list, drops `eslint.config.*`
 * with the other tools' config names, so that name never runs.)
 */
import { describe, expect, it } from 'vitest';
import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import ts from 'typescript';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

it('S5b-b7 excludes ambient Node globals from the engine build', () => {
  const path = fileURLToPath(new URL('../../engine/tsconfig.build.json', import.meta.url));
  const { config, error } = ts.readConfigFile(path, ts.sys.readFile);
  expect(error).toBeUndefined();
  expect(config.compilerOptions.types).toEqual([]);
});

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const eslint = new ESLint({ cwd: ROOT });
const { plugins } = await eslint.calculateConfigForFile('packages/app/src/tree/treeModel.ts');
/** A resolved rule's severity: 2 error, 1 warn, 0 off; 'off' when no block names it. */
const severity = (entry) => (Array.isArray(entry) ? entry[0] : entry);

/** The listed rules exactly as the repo config resolves them for `rel`. */
async function rulesFor(rel, names) {
  const { rules } = await eslint.calculateConfigForFile(rel);
  return Object.fromEntries(names.map((n) => [n, rules[n] ?? 'off']));
}

function lint(code, rules) {
  return new Linter().verify(code, [{
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { mmr: plugins.mmr },
    rules,
  }], 'probe.ts').map((m) => `${m.ruleId}@${m.line}`);
}

const GLOBALS = ['no-restricted-globals'];
const COMPOUND_READER = 'mmr/compound-number-guard';
const READER = ['no-restricted-syntax', COMPOUND_READER];

it.each(['src/services/curveCuration.mjs', 'src/services/nozzleProjection.mjs', 'scripts/aerotech-delay-policy.mjs'])(
  'Dec21:SL-1 SL-2 SL-g3 guards browser module %s', async path => {
    const rules = await rulesFor(`packages/app/${path}`, ['no-restricted-imports', 'no-restricted-syntax']);
    expect(lint([
      "import 'node:path';", "import './x.testSupport.mjs';", "void import('./x.testSupport.mjs');",
      "void import(('saxes'));", 'export default 0;',
    ].join('\n'), rules)).toEqual([
      'no-restricted-imports@1', 'no-restricted-imports@2', 'no-restricted-syntax@3',
      'no-restricted-syntax@4', 'no-restricted-syntax@5',
    ]);
  },
);

it.each(['simfile-identity', 'matcher-engine-name', 'motor-samples', 'manufacturers', 'motor-corrections', 'motor-digest'])(
  'Dec21:SL-g2 refuses Node and coercing globals in %s', async name => {
    const rules = await rulesFor(`packages/app/scripts/${name}.mjs`, GLOBALS);
    expect(lint("Buffer.alloc(0);\nvoid process.env;\nvoid isNaN('');", rules))
      .toEqual(['no-restricted-globals@1', 'no-restricted-globals@2', 'no-restricted-globals@3']);
  },
);

it.each(['src/releaseLinks.mjs', 'scripts/manufacturers.mjs', 'scripts/motor-corrections.mjs',
  'scripts/motor-digest.mjs', 'scripts/motor-samples.mjs', 'scripts/simfile-identity.mjs', 'scripts/matcher-engine-name.mjs'])('keeps %s safe to ship to browsers', async (path) => {
  const ruleNames = ['no-restricted-imports', 'no-console'];
  const rules = await rulesFor(`packages/app/${path}`, ruleNames);
  for (const specifier of ['node:fs', 'fs', 'saxes', 'saxes/saxes.js', './xmlParseJs.mjs']) {
    expect(lint(`import { readFile } from '${specifier}'; readFile();`, rules), specifier)
      .toEqual(['no-restricted-imports@1']);
  }
  expect(lint('console.log(1);', rules)).toEqual(['no-console@1']);
});

it.each(['curveCuration', 'nozzleProjection'])('Dec21:SL-g3 blocks static XML imports in %s', async name => {
  const rules = await rulesFor(`packages/app/src/services/${name}.mjs`, ['no-restricted-imports']);
  expect(lint("import 'saxes';", rules)).toEqual(['no-restricted-imports@1']);
});

it.each(['src/releaseLinks.mjs', 'scripts/manufacturers.mjs', 'scripts/motor-corrections.mjs',
  'scripts/motor-digest.mjs', 'scripts/motor-samples.mjs', 'scripts/simfile-identity.mjs', 'scripts/matcher-engine-name.mjs'])('blocks restricted literal dynamic imports in %s', async (path) => {
  const rules = await rulesFor(`packages/app/${path}`, ['no-restricted-syntax']);
  for (const specifier of ['node:fs', 'fs', 'fs/promises', './x.testSupport', '../fixtures/x.testSupport.ts']) {
    for (const quote of ["'", '`']) {
      expect(lint(`void import(${quote}${specifier}${quote});`, rules), specifier).toEqual(['no-restricted-syntax@1']);
    }
  }
  for (const source of ["('saxes')", "'saxes/saxes.js'", '`@xmldom/xmldom/lib/dom-parser.js`',
    "'css-select'", "'./xmlParseJs.mjs'", "'../services/xmlParseParity.cjs'", "'./headless/index.js'"]) {
    expect(lint(`void import(${source});`, rules), source).toEqual(['no-restricted-syntax@1']);
  }
  expect(lint("void import(('css-selector-parser'));", rules)).toEqual([]);
  expect(lint("void import('./xmlParse.js');", rules)).toEqual([]);
  expect(lint("void import('./testSupportHelpers.mjs');", rules)).toEqual([]);
  expect(lint('void import(`node:${name}`);', rules)).toEqual([]);
});

const BUILTIN_RULES = ['no-restricted-imports', 'no-restricted-syntax'];
it.each(['packages/api/src/shipped-helper.mjs', 'packages/engine/src/shipped-helper.mjs'])(
  'Dec21:SL-2 refuses test-support imports in %s', async file => {
    const rules = await rulesFor(file, ['no-restricted-imports']);
    expect(lint("import './x.testSupport.mjs';", rules)).toEqual(['no-restricted-imports@1']);
  },
);

const BUILTIN_IMPORTS = [
  "import { readFile } from 'node:fs/promises';",
  "export { readFileSync } from 'fs';",
  "void import('node:fs');",
  "void import('fs/promises');",
  "void import('path');",
  "void import('./browser.js');",
  'void import(`node:fs/promises`);',
  'void import(`fs/promises`);',
  'void import(`node\\u003afs`);',
  'void import(`./browser.js`);',
  'void import(`./${moduleName}.js`);',
].join('\n');

it.each([
  'packages/api/src/index.ts',
  'packages/engine/src/index.ts',
  'packages/api/src/shipped-helper.mjs',
  'packages/engine/src/shipped-helper.mjs',
  'packages/app/src/App.tsx',
  'packages/app/src/services/simulateFile.ts',
  'packages/app/src/headless/index.ts',
  'packages/app/src/services/xmlParseJs.setup.ts',
  'packages/app/src/releaseLinks.mjs',
])('refuses Node builtins in shipped source (%s)', async file => {
  expect(lint(BUILTIN_IMPORTS, await rulesFor(file, BUILTIN_RULES))).toEqual([
    'no-restricted-imports@1', 'no-restricted-imports@2',
    'no-restricted-syntax@3', 'no-restricted-syntax@4', 'no-restricted-syntax@5',
    'no-restricted-syntax@7', 'no-restricted-syntax@8', 'no-restricted-syntax@9',
  ]);
});

it.each([
  'packages/api/src/importMemory.test.ts',
  'packages/api/src/storedFlight.testSupport.ts',
  'packages/engine/src/hybridAero.test.ts',
  'packages/engine/src/fixture.testSupport.ts',
  'packages/app/src/startupFailure.test.ts',
  'packages/app/src/services/rocksimCorpusPath.testSupport.mjs',
])('permits Node builtins in tests and fixtures (%s)', async file => {
  expect(lint(BUILTIN_IMPORTS, await rulesFor(file, BUILTIN_RULES))).toEqual([]);
});

it('protocol scripts have service-worker globals and still refuse DOM and Node globals', async () => {
  const [result] = await eslint.lintText(`
    self.addEventListener('install', event => event.waitUntil(Promise.resolve()));
    const channel = new MessageChannel();
    setTimeout(() => { clearTimeout(0); channel.port1.close(); self.skipWaiting(); }, 3000);
    window.location.reload();
    process.cwd();
  `, { filePath: 'packages/app/public/sw-update-protocol-v1.js' });
  expect(result.messages.map(message => message.message)).toEqual([
    "'window' is not defined.", "'process' is not defined.",
  ]);
  // Cold ESLint config initialization exceeded the default timeout under full-suite load.
}, 30_000);

describe('eslint.config.mjs — app accessibility guards', () => {
  const deferred = [
    'jsx-a11y/click-events-have-key-events',
    'jsx-a11y/no-noninteractive-element-interactions',
    'jsx-a11y/no-noninteractive-tabindex',
    'jsx-a11y/no-static-element-interactions',
  ];
  const recommended = Object.entries(jsxA11y.configs.recommended.rules)
    .filter(([, entry]) => ![0, 'off'].includes(severity(entry))).map(([name]) => name);
  const enabled = recommended.filter((name) => !deferred.includes(name));

  it('enforces all 27 adopted rules as errors across app TS/TSX, including tests', async () => {
    expect(enabled).toHaveLength(27);
    for (const rel of ['packages/app/src/App.tsx', 'packages/app/src/components/LaunchPanel.test.tsx',
      'packages/app/src/services/shareLink.ts', 'packages/app/vite.config.ts']) {
      const rules = await rulesFor(rel, recommended);
      expect(enabled.map((name) => severity(rules[name])), rel).toEqual(enabled.map(() => 2));
      expect(deferred.map((name) => severity(rules[name])), rel).toEqual(deferred.map(() => 0));
    }
    const engine = await rulesFor('packages/engine/src/index.ts', enabled);
    expect(enabled.map((name) => engine[name])).toEqual(enabled.map(() => 'off'));
  }, 30_000);

  it('rejects missing associations, alt text and invalid ARIA while accepting real labels and NumField', async () => {
    const names = ['jsx-a11y/label-has-associated-control', 'jsx-a11y/alt-text', 'jsx-a11y/aria-props'];
    const rules = await rulesFor('packages/app/src/components/LaunchPanel.tsx', names);
    const messages = new Linter().verify([
      'const brokenLabel = <label>Altitude</label>;',
      'const brokenImage = <img src="rocket.png" />;',
      'const brokenAria = <button aria-labl="Launch">Launch</button>;',
      'const native = <label>Altitude<input /></label>;',
      'const numeric = <label>Altitude<NumField /></label>;',
      'const output = <><label htmlFor="density">Density altitude</label><output id="density">0</output></>;',
      'const unrelated = <label>Altitude<UnrelatedComponent /></label>;',
    ].join('\n'), [{
      files: ['**/*.tsx'],
      languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
      plugins: { 'jsx-a11y': jsxA11y },
      rules,
    }], 'probe.tsx');
    expect(messages.map((m) => `${m.ruleId}@${m.line}`)).toEqual([
      'jsx-a11y/label-has-associated-control@1', 'jsx-a11y/alt-text@2', 'jsx-a11y/aria-props@3',
      'jsx-a11y/label-has-associated-control@7',
    ]);
  });
});

describe('eslint.config.mjs — the browser-source guards resolve and fire', () => {
  it('refuses Node imports in the browser-bundled motor sample validator', async () => {
    const motorRules = await rulesFor('packages/app/scripts/motor-samples.mjs', ['no-restricted-imports']);
    expect(lint("import { readFileSync } from 'node:fs';", motorRules)).toEqual(['no-restricted-imports@1']);
  });

  it('refuses all-inline type imports but permits erased and mixed imports', async () => {
    const rule = '@typescript-eslint/no-import-type-side-effects';
    for (const rel of ['packages/app/src/App.tsx', 'packages/app/src/App.session.test.tsx',
      'packages/engine/src/index.ts', 'packages/app/vite.config.ts']) {
      const rules = await rulesFor(rel, [rule]);
      const messages = new Linter().verify([
        "import { type ComponentNode, type RocketTree } from '@online-openrocket/engine';",
        "import type { MotorSpec } from '@online-openrocket/engine';",
        "import { lazy, type ReactNode } from 'react';",
      ].join('\n'), [{
        files: ['**/*.ts'],
        languageOptions: { parser: tseslint.parser },
        plugins: { '@typescript-eslint': tseslint.plugin },
        rules,
      }], 'probe.ts');
      expect(messages.map((m) => `${m.ruleId}@${m.line}`), rel).toEqual([`${rule}@1`]);
    }
  });

  it('refuses Node-only and coercing globals in shipped source', async () => {
    const rules = await rulesFor('packages/app/src/services/shareLink.ts', GLOBALS);
    expect(lint([
      "export const a = Buffer.from('x');",
      'export const b = process.env.X;',
      'export const c = isNaN(Number(a));',
      'export const d = Number.isNaN(1) || Number.isFinite(2);',
      "export const e = globalThis.crypto?.randomUUID?.();",
    ].join('\n'), rules)).toEqual([
      'no-restricted-globals@1', 'no-restricted-globals@2', 'no-restricted-globals@3',
    ]);
    // The engine package ships to the browser too.
    expect((await rulesFor('packages/engine/src/index.ts', GLOBALS))['no-restricted-globals'][0]).toBe(2);
  });

  it('leaves them to the tests, which run under Node', async () => {
    const rules = await rulesFor('packages/app/src/services/shareLink.test.ts', GLOBALS);
    expect(lint('export const cwd = process.cwd();', rules)).toEqual([]);
  });

  it('refuses a private NaN-passing number reader, in both shapes', async () => {
    const rules = await rulesFor('packages/app/src/tree/treeModel.ts', READER);
    expect(lint([
      "type N = { [k: string]: unknown };",
      'export const r1 = (n: N, k: string, fb: number): number =>',
      "  typeof n[k] === 'number' ? (n[k] as number) : fb;",
      'export function r2(n: N): number {',
      "  return typeof n['length'] === 'number' ? (n['length'] as number) : 0;",
      '}',
    ].join('\n'), rules)).toEqual(['no-restricted-syntax@3', 'no-restricted-syntax@5']);
  });

  it('refuses the inline test everywhere in src, tests and the engine included (audit row 522)', async () => {
    // Until row 522 this fired inline only in the five design-file writers and
    // cut-file exports, and elsewhere only on the reader shape (line 4).
    const probe = [
      "type N = { [k: string]: unknown };",
      'export const cd = (node: N): string =>',
      "  `<cd>${typeof node['cd'] === 'number' ? node['cd'] : 'auto'}</cd>`;",
      "export const r = (n: N, k: string, fb: number): number => typeof n[k] === 'number' ? (n[k] as number) : fb;",
      "export const ok = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);",
      'export function om(node: N, out: string[]): void {',
      "  if (typeof node['overrideMass'] === 'number') out.push(`<overridemass>${node['overrideMass']}</overridemass>`);",
      "  if (typeof node['d'] === 'number' && (node['d'] as number) > 0) out.push('d');",
      '}',
    ].join('\n');
    const HITS = ['no-restricted-syntax@3', 'no-restricted-syntax@4', 'no-restricted-syntax@7'];
    for (const rel of [
      ...['orkFile', 'rocksimFile', 'rasaeroFile', 'finTemplate', 'dxfExport'].map((f) => `app/src/services/${f}.ts`),
      'app/src/tree/treeModel.ts', 'app/src/services/recoverySizing.ts', 'app/src/components/PropertyPanel.tsx',
      'app/src/services/orkFile.test.ts', 'app/src/tree/canopyVent.test.ts', 'engine/src/orkEngine.ts',
    ]) {
      expect(lint(probe, await rulesFor(`packages/${rel}`, READER)), rel).toEqual(HITS);
    }
  });

  it('refuses the lone test in every other position too: a value, a !== test, an optional chain', async () => {
    // Each read a NaN field as present before row 522. Line 3 is the shape
    // the writer block's condition-only selector missed in rocksimFile, which
    // then wrote <KnownMass>NaN</KnownMass> from it.
    const rules = await rulesFor('packages/app/src/services/rocksimFile.ts', READER);
    expect(lint([
      "type N = { [k: string]: unknown };",
      'export function f(n: N, p: N | null, xs: N[]): unknown[] {',
      "  const hasMass = typeof n['overrideMass'] === 'number';",
      "  if (typeof n['overrideCGX'] !== 'number') xs.pop();",
      "  const len = typeof p?.['length'] === 'number' ? (p['length'] as number) : 0;",
      "  const o = { hadMass: typeof n['m'] === 'number' };",
      "  return [hasMass, len, o, xs.filter((x) => typeof x['cd'] !== 'number')];",
      '}',
    ].join('\n'), rules)).toEqual([
      'no-restricted-syntax@3', 'no-restricted-syntax@4', 'no-restricted-syntax@5',
      'no-restricted-syntax@6', 'no-restricted-syntax@7',
    ]);
  });

  it('refuses a markSaved in App.tsx without a reasoned disable, and still refuses the reader there', async () => {
    // AUDIT row 477: where App may clear the unsaved-work guard is held here,
    // not by a count over App.tsx's text. The block REPLACES the reader
    // options for App.tsx, so the reader shape must still fire there (line 11).
    const rules = await rulesFor('packages/app/src/App.tsx', READER);
    expect(lint([
      'declare const useDesignDirty: () => Record<string, (m?: string) => void>;',
      'const { markSaved, markFlown } = useDesignDirty(); // where App takes it: not a site',
      "export const onLaunch = () => { markFlown(); markSaved('m'); };",
      'export const sinks = { mark: markSaved };',
      'const { markSaved: ms } = useDesignDirty();',
      'export const onSaveOrk = () => {',
      '  // eslint-disable-next-line no-restricted-syntax -- a .ork is the one format that round-trips everything',
      "  markSaved('m');",
      "  ms('m');",
      '};',
      "export const r = (n: { [k: string]: unknown }, k: string): number => typeof n[k] === 'number' ? (n[k] as number) : 0;",
    ].join('\n'), rules)).toEqual([
      'no-restricted-syntax@3', 'no-restricted-syntax@4', 'no-restricted-syntax@5', 'no-restricted-syntax@11',
    ]);
    // App.tsx only: the hook that defines it, and the tests, are not sites App decides.
    const elsewhere = "export const f = (markSaved: (m: string) => void) => markSaved('m');";
    for (const rel of ['packages/app/src/hooks/useDesignDirty.ts', 'packages/app/src/App.save.test.tsx']) {
      expect(lint(elsewhere, await rulesFor(rel, READER)), rel).toEqual([]);
    }
  });

  it('keeps flyLaunch and buildSimRun out of App.tsx: the Launch is flyBuiltDesign, one path (2026-10-01)', async () => {
    // The button and the headless Launch share services/simulateDesign.ts's
    // flyBuiltDesign, and App.simulate.test.tsx holds them to the same bytes —
    // a second copy of the Launch inside App would be invisible to it. The
    // re-fly paths are not the Launch: reflyRun stays importable.
    const IMPORTS = ['no-restricted-imports'];
    const rules = await rulesFor('packages/app/src/App.tsx', IMPORTS);
    expect(lint([
      "import { flyLaunch, installedMounts, reflyRun } from './services/flightRunner.js';",
      "import { buildSimRun, changedSinceRun } from './services/simReport.js';",
      "import { installedMounts as kept, reflyRun as refly } from './services/flightRunner.js';",
      "import * as runner from './services/flightRunner.js';",
      "import { flyBuiltDesign } from './services/simulateDesign.js';",
      'export const all = [kept, refly, runner, flyBuiltDesign, flyLaunch, installedMounts, reflyRun, buildSimRun, changedSinceRun];',
    ].join('\n'), rules)).toEqual(['no-restricted-imports@1', 'no-restricted-imports@2', 'no-restricted-imports@4']);
    // App.tsx only: the module that IS the Launch, and its tests, import both.
    const inside = "import { flyLaunch } from './flightRunner.js';\nimport { buildSimRun } from './simReport.js';\nexport const x = [flyLaunch, buildSimRun];";
    for (const rel of ['packages/app/src/services/simulateDesign.ts', 'packages/app/src/App.flight.test.tsx']) {
      expect(lint(inside.replaceAll("'./", "'./services/"), await rulesFor(rel, IMPORTS)), rel).toEqual([]);
    }
  });

  it('keeps the JS XML parser out of App.tsx AND every other shipped file, both rules at once (2026-10-01)', async () => {
    // A flat config's later no-restricted-imports REPLACES an earlier one for
    // the same file. When the two headless lanes met, the src/** parser block
    // switched App.tsx's Launch rule off; App now carries both, and this pins
    // the other direction: App must not lose the parser rule either.
    const IMPORTS = ['no-restricted-imports'];
    const src = [
      "import { flyLaunch } from './services/flightRunner.js';",
      "import { jsXmlParser } from './services/xmlParseJs.js';",
      "import { DOMParser } from '@xmldom/xmldom';",
      'export const all = [flyLaunch, jsXmlParser, DOMParser];',
    ].join('\n');
    expect(lint(src, await rulesFor('packages/app/src/App.tsx', IMPORTS)))
      .toEqual(['no-restricted-imports@1', 'no-restricted-imports@2', 'no-restricted-imports@3']);
    // Any other shipped file: the parser lines only (flyLaunch is App's rule).
    expect(lint(src.replaceAll("'./services/", "'./"), await rulesFor('packages/app/src/services/presets.ts', IMPORTS)))
      .toEqual(['no-restricted-imports@2', 'no-restricted-imports@3']);
  });

  it('turns the type-aware rules on for shipped source, its tests and the engine', async () => {
    // Resolution only: the rules themselves need a type program, which the
    // lint run builds. A files glob that stopped covering one of these would
    // switch no-floating-promises off there with 0 problems reported.
    const TYPED = ['@typescript-eslint/no-floating-promises', '@typescript-eslint/no-misused-promises'];
    for (const rel of ['packages/app/src/App.tsx', 'packages/app/src/App.session.test.tsx',
      'packages/engine/src/index.ts']) {
      const rules = await rulesFor(rel, TYPED);
      expect(TYPED.map((r) => rules[r][0]), rel).toEqual([2, 2]);
    }
  });

  it('refuses the headless entry from browser source and allows its parser re-export', async () => {
    const IMPORTS = ['no-restricted-imports'];
    const probe = [
      "import { simulateFile } from './headless/index.js';",
      "export { simulateFile as fly } from '../headless';",
      "import { simulateFile as fileFly } from '../headless.js';",
    ].join('\n');
    for (const rel of ['packages/app/src/App.tsx', 'packages/app/src/services/presets.ts']) {
      expect(lint(probe, await rulesFor(rel, IMPORTS)), rel)
        .toEqual(['no-restricted-imports@1', 'no-restricted-imports@2', 'no-restricted-imports@3']);
    }
    expect(lint("export { jsXmlParser } from '../services/xmlParseJs.js';",
      await rulesFor('packages/app/src/headless/index.ts', IMPORTS))).toEqual([]);
  });

  it('turns the six zero-hit type-aware rules on for shipped source, require-await off in tests (audit Step A)', async () => {
    // Each measured at 0 hits in packages/app/src and packages/engine/src on
    // 2026-09-30, so each refuses the next instance at no cost. require-await
    // had 289 hits in tests, which is why the tests block turns it off.
    const STEP_A = ['@typescript-eslint/no-array-delete', '@typescript-eslint/no-for-in-array',
      '@typescript-eslint/prefer-promise-reject-errors', '@typescript-eslint/no-meaningless-void-operator',
      '@typescript-eslint/no-duplicate-type-constituents', '@typescript-eslint/require-await'];
    // A test helper that is not itself a *.test.* file is shipped-source rules.
    for (const rel of ['packages/app/src/App.tsx', 'packages/app/src/services/autoDelay.testSupport.ts',
      'packages/engine/src/index.ts']) {
      const rules = await rulesFor(rel, STEP_A);
      expect(STEP_A.map((r) => severity(rules[r])), rel).toEqual([2, 2, 2, 2, 2, 2]);
    }
    for (const rel of ['packages/app/src/App.session.test.tsx', 'packages/engine/src/orkEngine.test.ts']) {
      const rules = await rulesFor(rel, STEP_A);
      expect(STEP_A.map((r) => severity(rules[r])), rel).toEqual([2, 2, 2, 2, 2, 0]);
    }
  });

  it('turns no-redundant-type-constituents on for shipped source and its tests (audit Step B)', async () => {
    // 9 hits on 2026-10-01, 2 of them in tests, all fixed before it went on.
    // The header's count reads App.tsx's rules alone, so a tests-block edit
    // that switched it off there would leave the count right and lint green.
    const STEP_B = ['@typescript-eslint/no-redundant-type-constituents'];
    for (const rel of ['packages/app/src/App.tsx', 'packages/app/src/App.session.test.tsx',
      'packages/engine/src/index.ts', 'packages/engine/src/orkEngine.test.ts']) {
      const rules = await rulesFor(rel, STEP_B);
      expect(STEP_B.map((r) => severity(rules[r])), rel).toEqual([2]);
    }
  });

  it('turns restrict-template-expressions on for shipped source, refusing nullish, and off in tests (audit Step B)', async () => {
    // typescript-eslint merges given options over the rule's defaults, which
    // allow any, boolean, nullish and RegExp: written `{ allowNumber: true }`,
    // the rule is its default and passes `${maybeUndefined}`, the case it is
    // on for (a motor card's delay box once read "Ejection delay for
    // undefined"). The tests' 53 hits are why the tests block turns it off.
    const RULE = '@typescript-eslint/restrict-template-expressions';
    for (const rel of ['packages/app/src/App.tsx', 'packages/app/src/services/autoDelay.testSupport.ts',
      'packages/engine/src/index.ts']) {
      const entry = (await rulesFor(rel, [RULE]))[RULE];
      expect(severity(entry), rel).toBe(2);
      expect(entry[1], rel).toEqual(expect.objectContaining({
        allowAny: false, allowBoolean: false, allowNullish: false, allowRegExp: false, allowNumber: true,
      }));
    }
    for (const rel of ['packages/app/src/App.session.test.tsx', 'packages/engine/src/orkEngine.test.ts']) {
      expect(severity((await rulesFor(rel, [RULE]))[RULE]), rel).toBe(0);
    }
  });

  it('leaves ordinary type narrowing, and a compound test that refuses NaN, alone', async () => {
    // A plain variable is as often a union discriminator as a field read, and
    // an operand of && / || beside a bound or Number.isFinite has a partner
    // that refuses NaN: eslint.config.mjs says why neither is matched.
    const rules = await rulesFor('packages/app/src/tree/treeModel.ts', READER);
    expect(lint([
      'export function f(v: unknown, t: number | string, n: { [k: string]: unknown }): number {',
      "  if (typeof v === 'number' && v > 0) return v;",
      "  const u = typeof t === 'number' ? t : t.length;",
      "  const w = typeof n['w'] === 'number' && Number.isFinite(n['w']) ? (n['w'] as number) * 2 : 0;",
      "  if (typeof n['x'] !== 'number' || !Number.isFinite(n['x'])) return 0;",
      "  if (n['a'] && n['b'] && n['c'] && n['e'] && typeof n['g'] === 'number' && (n['g'] as number) > 1) return 1;",
      "  if (typeof n['y'] !== 'number' || !((n['y'] as number) > 0)) return 0;",
      "  return typeof n['d'] === 'number' && (n['d'] as number) > 0 ? u + w : w;",
      '}',
    ].join('\n'), rules)).toEqual([]);
  });

  it('refuses a compound test with nothing in its chain to refuse NaN (review of audit row 522)', async () => {
    // 15 of main's compound reads were this defect, converted by hand in row
    // 522, and a revert of any of them passed lint while the rule exempted
    // every && / || operand. Lines 2-3 are the review's reproductions; line 5
    // is suppressingAncestor's own shape. Line 6: a bound in an OUTER chain
    // does not cover a test inside a callback, and line 7: a bound inside a
    // callback does not cover the chain around it.
    const rules = await rulesFor('packages/app/src/services/buildAllowance.ts', READER);
    expect(lint([
      'export function f(n: { [k: string]: unknown } | null, xs: { [k: string]: unknown }[]): unknown[] {',
      "  const a = n && typeof n['k'] === 'number' ? (n['k'] as number) : 0.2;",
      "  const b = n?.['t'] !== 'x' && typeof n?.['k'] === 'number';",
      "  const c = typeof n?.['m'] === 'number' || typeof n?.['g'] === 'number';",
      "  const d = xs.find((x) => x['f'] === true && typeof x['v'] === 'number');",
      "  const e = xs.length > 0 && xs.some((x) => x['f'] && typeof x['v'] === 'number');",
      "  const g = typeof n?.['k'] === 'number' && xs.some((x) => (x['v'] as number) > 0);",
      '  return [a, b, c, d, e, g];',
      '}',
    ].join('\n'), rules)).toEqual([
      ...[2, 3, 4, 4, 5, 6, 7].map(line => `${COMPOUND_READER}@${line}`),
    ]);
  });

  it('requires the right logical operator and a check on the same field', async () => {
    const rules = await rulesFor('packages/app/src/tree/treeModel.ts', READER);
    const leaking = [
      "typeof n.a === 'number' || Number.isFinite(n.a)",
      "typeof n.a === 'number' && Number.isFinite(n.b)",
      "typeof n.a !== 'number' && !Number.isFinite(n.a)",
      "typeof n.a !== 'number' || !Number.isInteger(n.b)",
      "typeof n.a === 'number' && (ready || Number.isFinite(n.a))",
      "(typeof n.a === 'number' && Number.isFinite(n.a)) || ready",
      "typeof n.a === 'number' && n.b > 0",
    ];
    for (const expression of leaking) expect(lint(expression, rules), expression).toHaveLength(1);
    for (const expression of [
      "typeof n.a === 'number' && (ready && Number.isFinite(n['a']))",
      "typeof n.a !== 'number' || (ready || !Number.isInteger(n.a))",
      "typeof n.a === 'number' && (Number.isFinite(n.a) || Number.isInteger(n.a))",
    ]) expect(lint(expression, rules), expression).toEqual([]);
  });

  it('does not credit a shadowed Number binding as a finite or integer guard', async () => {
    const rules = await rulesFor('packages/app/src/tree/treeModel.ts', READER);
    expect(lint([
      'function finite(n: { a: unknown }, Number: { isFinite: (value: unknown) => boolean }) {',
      "  return typeof n.a === 'number' && Number.isFinite(n.a);",
      '}',
      'function integer(n: { a: unknown }) {',
      '  const Number = { isInteger: () => true };',
      '  {',
      "    return typeof n.a === 'number' && Number.isInteger(n.a);",
      '  }',
      '}',
    ].join('\n'), rules)).toEqual([`${COMPOUND_READER}@2`, `${COMPOUND_READER}@7`]);
  });

  it.each([
    "!((typeof n.a !== 'number' || !Number.isFinite(n.a))) || ready",
    "!(typeof n.a === 'number' && Number.isFinite(n.a)) && ready",
    "'number' === typeof n.a || Number.isFinite(n.a)",
    "'number' !== typeof n.a && !Number.isFinite(n.a)",
  ])('refuses a NaN leak in %s', async (expression) => {
    const rules = await rulesFor('packages/app/src/tree/treeModel.ts', READER);
    expect(lint(expression, rules)).toEqual([`${COMPOUND_READER}@1`]);
  });

  it('accepts safe guards with negation or reversed operands', async () => {
    const rules = await rulesFor('packages/app/src/tree/treeModel.ts', READER);
    for (const expression of [
      "!(typeof n.a !== 'number' || !Number.isFinite(n.a)) && ready",
      "!(typeof n.a === 'number' && Number.isFinite(n.a)) || ready",
      "'number' === typeof n.a && Number.isFinite(n.a)",
      "'number' !== typeof n.a || !Number.isFinite(n.a)",
    ]) expect(lint(expression, rules), expression).toEqual([]);
  });

  it('refuses a partner that points the wrong way (re-verification of audit row 522)', async () => {
    // A reject test needs a partner that is TRUE for NaN, an accept test one
    // that is FALSE for it. Each line here hands a NaN through: a bare bound
    // beside a reject test (2, 4), a negated one beside an accept test (3), a
    // negated Number.isFinite beside an accept test (5) and a bare one beside
    // a reject test (6). Line 2 is the shape re-verification put into App.tsx,
    // where it passed the whole gate.
    const rules = await rulesFor('packages/app/src/services/buildAllowance.ts', READER);
    expect(lint([
      'export function f(n: { [k: string]: unknown }): unknown[] {',
      "  const a = typeof n['a'] !== 'number' || (n['a'] as number) <= 0 ? 0.02 : n['a'];",
      "  const b = typeof n['b'] === 'number' && !((n['b'] as number) <= 0);",
      "  const c = typeof n['c'] !== 'number' || (n['c'] as number) < 0 ? 2 : n['c'];",
      "  const d = typeof n['d'] === 'number' && !Number.isFinite(n['d']);",
      "  const e = typeof n['e'] !== 'number' || Number.isFinite(n['e']) ? 1 : n['e'];",
      '  return [a, b, c, d, e];',
      '}',
    ].join('\n'), rules)).toEqual([
      ...[2, 3, 4, 5, 6].map(line => `${COMPOUND_READER}@${line}`),
    ]);
  });
});

describe('eslint.config.mjs — a lint from the repo root reaches what CI’s does', () => {
  it('keeps every folder .gitignore keeps out of the repo out of the lint, and nothing tracked', async () => {
    // Flat config does not read .gitignore. On 2026-09-30 docs/, .claude/ and
    // .playwright-mcp/ held 51 local-only scripts, and the pre-push
    // `npm run lint -- --max-warnings 0` exited 1 with 239 errors in them while
    // CI, a fresh clone without them, passed — so the local gate always failed.
    // Every directory entry is probed, so a folder added to .gitignore later is
    // covered the day it is added. An entry with no slash but its last matches
    // at any depth, as git reads it: `vitest --coverage` run in packages/app
    // writes packages/app/coverage/, which a root-anchored 'coverage/**' lints.
    const dirs = readFileSync(new URL('../../../.gitignore', import.meta.url), 'utf8')
      .split(/\r?\n/).map((l) => l.trim())
      .filter((l) => l.endsWith('/') && !l.startsWith('#') && !l.startsWith('!'));
    expect(dirs).toEqual(expect.arrayContaining(['docs/', '.claude/', '.playwright-mcp/', '.gemini-inputs/']));
    for (const dir of dirs) {
      const bases = dir.slice(0, -1).includes('/') ? [''] : ['', 'packages/app/'];
      for (const probe of bases.flatMap((b) => [`${b}${dir}probe.mjs`, `${b}${dir}nested/probe.ts`])) {
        expect(await eslint.isPathIgnored(probe), probe).toBe(true);
      }
    }
    // .git/info/exclude is read too, when there is one (audit 2026-10-17, O-1): the laptop's .b10/ is listed there,
    // not in .gitignore, and its 30 no-undef errors made the local gate red while CI was green. A worktree's .git is
    // a file and CI's exclude holds only comments, so the probe runs only where the file lists a folder.
    const exclude = resolve(execFileSync('git', ['rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' }).trim());
    const excluded = existsSync(exclude) && statSync(exclude).isFile()
      ? readFileSync(exclude, 'utf8').split(/\r?\n/).map((l) => l.trim())
        .filter((l) => l.endsWith('/') && !l.startsWith('#') && !l.startsWith('!') && !l.includes('*'))
      : [];
    for (const dir of excluded) {
      for (const probe of [`${dir.replace(/^\//, '')}probe.mjs`, `${dir.replace(/^\//, '')}nested/probe.ts`]) {
        expect(await eslint.isPathIgnored(probe), probe).toBe(true);
      }
    }
    // The tracked source the gate exists for is still linted.
    for (const rel of ['packages/app/src/App.tsx', 'packages/app/src/services/shareLink.test.ts',
      'packages/engine/src/index.ts', 'packages/app/scripts/manufacturers.mjs', 'scripts/build-user-guide.mjs',
      'eslint.config.mjs', 'packages/app/vite.config.ts']) {
      expect(await eslint.isPathIgnored(rel), rel).toBe(false);
    }
  });

  it('builds the engine before running the same zero-warning lint gate as CI', () => {
    // packages/app reads the engine's types from packages/engine/dist, a build
    // output. Linted cold, every engine import is an error type and the
    // type-aware rules check less, so a local lint could pass where CI's, run
    // after typecheck has built dist, fails (audit 2026-09-30). eslint comes
    // last, so the `--max-warnings 0` in `npm run lint -- --max-warnings 0`
    // reaches it and not the build.
    const { scripts } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
    expect(scripts.lint).toBe('node scripts/check-workspace-links.mjs && npm run build -w @online-openrocket/engine && node --max-old-space-size=8192 node_modules/eslint/bin/eslint.js . --max-warnings 0');
  });
});

describe('eslint.config.mjs — its header counts what is on', () => {
  it('states how many type-aware rules are on and how many recommendedTypeCheckedOnly would add', async () => {
    // The header sizes the move to typescript-eslint's type-aware presets, and
    // its "would add" figure was wrong twice: "22 more" with six type-aware
    // rules on, where 18 was right, then "17 more" with twelve, where 13 is
    // (ten of the twelve are in the preset's 23; switch-exhaustiveness-check
    // and no-meaningless-void-operator are not). Both figures are counted here
    // from the installed typescript-eslint and the rules ESLint resolves for
    // shipped source, so a rule turned on in the type-aware block, or a
    // typescript-eslint bump that changes the preset, fails until the header
    // says so. A figure may be written in digits or as a word.
    const WORDS = ('zero one two three four five six seven eight nine ten eleven twelve thirteen '
      + 'fourteen fifteen sixteen seventeen eighteen nineteen twenty').split(' ');
    const text = readFileSync(new URL('../../../eslint.config.mjs', import.meta.url), 'utf8');
    const header = text.slice(0, text.indexOf('\nimport ')).replace(/^\s*\/\/ ?/gm, '').replace(/\s+/g, ' ');
    const stated = (re) => {
      const m = header.match(re);
      if (!m) return `no "${re.source}" in the header`;
      return /^\d+$/.test(m[1]) ? Number(m[1]) : WORDS.indexOf(m[1].toLowerCase());
    };
    const { rules } = await eslint.calculateConfigForFile('packages/app/src/App.tsx');
    const isOn = (entry) => ![undefined, 0, 'off'].includes(severity(entry));
    const PREFIX = '@typescript-eslint/';
    const needsTypes = (name) => name.startsWith(PREFIX)
      && tseslint.plugin.rules[name.slice(PREFIX.length)]?.meta.docs?.requiresTypeChecking === true;
    // The preset's own block. Its array also carries typescript-eslint's
    // eslint-recommended block (no-var, prefer-const, prefer-rest-params,
    // prefer-spread), which tseslint.configs.recommended already brings in
    // here, prefer-const switched off on purpose: counted too, it reads 14.
    const preset = tseslint.configs.recommendedTypeCheckedOnly
      .find((c) => c.name === 'typescript-eslint/recommended-type-checked-only')?.rules ?? {};
    const presetOn = Object.keys(preset).filter((name) => isOn(preset[name]));
    expect(presetOn.length, 'rules typescript-eslint/recommended-type-checked-only turns on').toBeGreaterThan(0);
    expect({
      on: stated(/(\w+) type-aware RULES are on/),
      adds: stated(/recommendedTypeCheckedOnly would add (\w+) more/),
    }).toEqual({
      on: Object.keys(rules).filter((name) => isOn(rules[name]) && needsTypes(name)).length,
      adds: presetOn.filter((name) => !isOn(rules[name])).length,
    });
  });
});
